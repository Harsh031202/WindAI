//! Weather and city search from Open-Meteo. Only the city's position leaves this PC.

use std::sync::OnceLock;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::settings::City;

#[derive(Debug, Serialize, PartialEq)]
pub struct Hour {
    /// Local time in the city, like "2026-12-24T18:00".
    time: String,
    /// In °C, like every temperature here.
    temperature: f64,
    /// WMO weather code.
    code: u64,
    day: bool,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Weather {
    pub temperature: f64,
    pub code: u64,
    day: bool,
    hours: Vec<Hour>,
    /// Chance of rain today in percent.
    pub rain: Option<u64>,
    #[serde(skip)]
    pub rain_tomorrow: Option<u64>,
    /// US air quality index.
    aqi: Option<u64>,
}

pub(crate) async fn fetch(url: &str, query: &[(&str, &str)]) -> Result<Value, String> {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    let client = CLIENT.get_or_init(|| {
        // Wikipedia answers only programs that say who they are.
        reqwest::Client::builder().user_agent(concat!("WindAI/", env!("CARGO_PKG_VERSION"))).timeout(Duration::from_secs(10)).build().unwrap_or_default()
    });
    let ask = || async {
        client.get(url).query(query).send().await?.error_for_status()?.text().await
    };
    let text = match ask().await {
        Ok(text) => text,
        // Asked too often: asking again only makes it worse.
        Err(e) if e.status() == Some(reqwest::StatusCode::TOO_MANY_REQUESTS) => return Err(e.to_string()),
        // One lost connection is no reason to say there is none.
        Err(_) => {
            tokio::time::sleep(Duration::from_millis(400)).await;
            ask().await.map_err(|e| e.to_string())?
        }
    };
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn search_cities(name: String) -> Result<Vec<City>, String> {
    let url = "https://geocoding-api.open-meteo.com/v1/search";
    Ok(read_cities(&fetch(url, &[("name", name.trim()), ("count", "20")]).await?))
}

fn read_cities(found: &Value) -> Vec<City> {
    let city = |c: &Value| {
        let text = |key: &str| c[key].as_str().unwrap_or_default().to_string();
        Some(City {
            name: c["name"].as_str()?.to_string(),
            region: text("admin1"),
            country: text("country"),
            latitude: c["latitude"].as_f64()?,
            longitude: c["longitude"].as_f64()?,
        })
    };
    found["results"].as_array().into_iter().flatten().filter_map(city).collect()
}

#[tauri::command]
pub async fn get_weather(latitude: f64, longitude: f64) -> Result<Weather, String> {
    let (latitude, longitude) = (latitude.to_string(), longitude.to_string());
    let place = [("latitude", latitude.as_str()), ("longitude", &longitude), ("timezone", "auto")];
    let forecast = [
        &place[..],
        &[
            ("current", "temperature_2m,weather_code,is_day"),
            ("hourly", "temperature_2m,weather_code,is_day"),
            ("forecast_hours", "24"),
            ("daily", "precipitation_probability_max"),
            ("forecast_days", "2"),
        ],
    ]
    .concat();
    let air = [&place[..], &[("current", "us_aqi")]].concat();
    let (forecast, air) = tokio::join!(
        fetch("https://api.open-meteo.com/v1/forecast", &forecast),
        fetch("https://air-quality-api.open-meteo.com/v1/air-quality", &air),
    );
    // The forecast is worth showing without the air quality, which some places do not have.
    read_weather(&forecast?, &air.unwrap_or_default()).ok_or_else(|| "unexpected answer".into())
}

fn whole(value: &Value) -> Option<u64> {
    value.as_f64().map(|v| v.round() as u64)
}

fn read_weather(forecast: &Value, air: &Value) -> Option<Weather> {
    let (now, hourly) = (&forecast["current"], &forecast["hourly"]);
    let hour = |(i, time): (usize, &Value)| {
        Some(Hour {
            time: time.as_str()?.to_string(),
            temperature: hourly["temperature_2m"][i].as_f64()?,
            code: hourly["weather_code"][i].as_u64()?,
            day: hourly["is_day"][i] == 1,
        })
    };
    Some(Weather {
        temperature: now["temperature_2m"].as_f64()?,
        code: now["weather_code"].as_u64()?,
        day: now["is_day"] == 1,
        hours: hourly["time"].as_array()?.iter().enumerate().filter_map(hour).collect(),
        rain: whole(&forecast["daily"]["precipitation_probability_max"][0]),
        rain_tomorrow: whole(&forecast["daily"]["precipitation_probability_max"][1]),
        aqi: whole(&air["current"]["us_aqi"]),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_the_forecast_with_and_without_air_quality() {
        let forecast = json!({
            "current": {"temperature_2m": 13.4, "weather_code": 3, "is_day": 0},
            "hourly": {
                "time": ["2026-12-24T18:00", "2026-12-24T19:00"],
                "temperature_2m": [13.4, null], "weather_code": [3, 61], "is_day": [1, 0]
            },
            "daily": {"precipitation_probability_max": [8, 0]}
        });
        let read = read_weather(&forecast, &json!({"current": {"us_aqi": 35.4}})).unwrap();
        assert_eq!((read.temperature, read.code, read.day), (13.4, 3, false));
        assert_eq!((read.rain, read.rain_tomorrow, read.aqi), (Some(8), Some(0), Some(35)));
        // An hour without a temperature is left out.
        assert_eq!(read.hours.len(), 1);
        assert!(read.hours[0].day);
        assert_eq!(read_weather(&forecast, &Value::Null).unwrap().aqi, None);
        assert_eq!(read_weather(&json!({"error": true}), &Value::Null), None);
    }

    #[test]
    fn a_lost_connection_gets_a_second_try() {
        use std::io::{Read, Write};
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", server.local_addr().unwrap());
        std::thread::spawn(move || {
            drop(server.accept());
            let (mut page, _) = server.accept().unwrap();
            let _ = page.read(&mut [0; 1024]);
            let _ = page.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}");
        });
        assert_eq!(tauri::async_runtime::block_on(fetch(&url, &[])), Ok(json!({})));
    }

    #[test]
    fn reads_cities_without_a_region() {
        let found = json!({"results": [
            {"name": "Springfield", "admin1": "Missouri", "country": "United States", "latitude": 37.2, "longitude": -93.3},
            {"name": "Singapore", "country": "Singapore", "latitude": 1.3, "longitude": 103.9},
            {"name": "Nowhere"}
        ]});
        let cities = read_cities(&found);
        assert_eq!(cities.len(), 2);
        assert_eq!((cities[0].region.as_str(), cities[1].region.as_str()), ("Missouri", ""));
        assert!(read_cities(&json!({"generationtime_ms": 0.2})).is_empty());
    }

    /// Asks the real service: `cargo test --lib real_weather -- --ignored --nocapture`.
    #[tokio::test]
    #[ignore]
    async fn real_weather() {
        let city = search_cities("Reykjavik".into()).await.unwrap().remove(0);
        let weather = get_weather(city.latitude, city.longitude).await.unwrap();
        println!("{city:?}\n{:?} {:?} {:?}", weather.temperature, weather.rain, weather.aqi);
        assert_eq!(weather.hours.len(), 24);
    }
}
