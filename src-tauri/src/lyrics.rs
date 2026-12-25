//! Song lyrics from LRCLIB. The title, artist and length of the song leave this PC, nothing else.

use serde::Serialize;
use serde_json::Value;

use crate::weather::fetch;

/// How far a version's length may be from the playing song, in seconds. Remixes sing at other times.
const TOLERANCE: f64 = 2.0;

#[derive(Debug, Serialize, PartialEq)]
pub struct Lyrics {
    /// Lines like "[01:02.30] words".
    synced: Option<String>,
    plain: Option<String>,
}

/// None when LRCLIB has no words for this song; an error when it could not be asked.
#[tauri::command]
pub async fn get_lyrics(title: String, artist: String, duration: f64) -> Result<Option<Lyrics>, String> {
    let song = [("track_name", title.as_str()), ("artist_name", &artist)];
    let found = fetch("https://lrclib.net/api/search", &song).await?;
    let best = pick(found.as_array().into_iter().flatten(), duration);
    if best.as_ref().is_some_and(|b| b.synced.is_some()) {
        return Ok(best);
    }
    // A search stops at 20 versions, which can leave out the right one; this asks for the length.
    let seconds = duration.round().to_string();
    let exact = [&song[..], &[("duration", seconds.as_str())]].concat();
    let exact = fetch("https://lrclib.net/api/get", &exact).await.unwrap_or_default();
    let exact = pick([&exact], duration);
    Ok(if best.is_none() || exact.as_ref().is_some_and(|e| e.synced.is_some()) { exact } else { best })
}

/// The version closest in length, one with timed lines first.
fn pick<'a>(versions: impl IntoIterator<Item = &'a Value>, duration: f64) -> Option<Lyrics> {
    let read = |v: &Value| {
        let text = |key: &str| v[key].as_str().filter(|t| !t.trim().is_empty()).map(String::from);
        let off = (v["duration"].as_f64()? - duration).abs();
        let lyrics = Lyrics { synced: text("syncedLyrics"), plain: text("plainLyrics") };
        let any = lyrics.synced.is_some() || lyrics.plain.is_some();
        (any && off <= TOLERANCE).then_some((lyrics.synced.is_none(), off, lyrics))
    };
    versions
        .into_iter()
        .filter_map(read)
        .min_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)))
        .map(|(.., lyrics)| lyrics)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn picks_timed_lines_of_the_right_length() {
        let versions = [
            json!({"duration": 200.0, "syncedLyrics": null, "plainLyrics": "plain"}),
            json!({"duration": 230.0, "syncedLyrics": "[00:01.00] remix", "plainLyrics": "remix"}),
            json!({"duration": 201.6, "syncedLyrics": "[00:01.00] near", "plainLyrics": "near"}),
            json!({"duration": 200.9, "syncedLyrics": "[00:01.00] nearest", "plainLyrics": "nearest"}),
            json!({"duration": 200.0, "syncedLyrics": null, "plainLyrics": null, "instrumental": true}),
        ];
        let synced = |at: f64| pick(&versions, at).and_then(|l| l.synced);
        assert_eq!(synced(200.4).as_deref(), Some("[00:01.00] nearest"));
        // Only the untimed version is close enough here.
        let plain = pick(&versions, 198.5).unwrap();
        assert_eq!((plain.synced, plain.plain.as_deref()), (None, Some("plain")));
        assert_eq!(pick(&versions, 300.0), None);
        assert_eq!(pick(&versions[4..], 200.0), None);
        // An error page has no length.
        assert_eq!(pick([&json!({"statusCode": 404}), &Value::Null], 0.0), None);
    }

    /// Asks the real service: `cargo test --lib real_lyrics -- --ignored --nocapture`.
    #[tokio::test]
    #[ignore]
    async fn real_lyrics() {
        let ask = |title: &str, length| get_lyrics(title.into(), "Coldplay".into(), length);
        let found = ask("Yellow", 267.0).await.unwrap().unwrap();
        println!("{} timed lines", found.synced.unwrap().lines().count());
        assert_eq!(ask("zzqxv nothing like this", 100.0).await, Ok(None));
    }
}
