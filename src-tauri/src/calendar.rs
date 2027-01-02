//! Calendars by their iCal link, such as Google's "Secret address in iCal format". Whoever has such
//! a link can read the calendar, so links and events are saved encrypted by Windows, and no error
//! or log line may carry a link.

use std::collections::HashSet;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use chrono::{DateTime, Days, Local, NaiveDate, NaiveDateTime, TimeDelta, TimeZone};
use rrule::{RRule, RRuleSet, Tz, Unvalidated};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;
use windows::core::PCSTR;
use windows::Win32::Globalization::{ucal_getTimeZoneIDForWindowsID, UErrorCode};

use crate::paths::{load_private, now_ms, save_private, windai_appdata_dir};
use crate::quick_controls::off_main;

/// Today and the days after it. `DAYS` in calendar.ts is the same number.
const DAYS: u64 = 60;
const BIGGEST_FILE: usize = 20 * 1024 * 1024;
/// Of one repeating event, in case it repeats every minute.
const MOST_REPEATS: u16 = 500;

const NEW_EVENT: &str = "https://calendar.google.com/calendar/render?action=TEMPLATE&dates=";
const GOOGLE_SETTINGS: &str = "https://calendar.google.com/calendar/r/settings";

// ---------- Saved calendars ----------

#[derive(Serialize, Deserialize, Clone)]
struct Saved {
    id: String,
    link: String,
    /// The calendar file as it last came in.
    text: String,
    /// When that was.
    at: i64,
    problem: Option<Problem>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Problem {
    /// Not a web address that WindAI may ask.
    BadLink,
    /// No connection, or the other side has trouble.
    Offline,
    /// The link was reset or was never right.
    Gone,
    /// Something else than a calendar came back.
    NotCalendar,
    /// This PC could not write it down.
    NotSaved,
}

#[derive(Serialize)]
pub struct Calendar {
    id: String,
    name: String,
    problem: Option<Problem>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Agenda {
    calendars: Vec<Calendar>,
    events: Vec<Event>,
    /// Of the calendar that has waited longest.
    updated_at: Option<i64>,
}

/// Held from reading the file to writing it back.
static FILE: Mutex<()> = Mutex::new(());

fn file_path() -> PathBuf {
    windai_appdata_dir().join("calendar.dat")
}

fn load(path: &Path) -> Vec<Saved> {
    load_private(path).unwrap_or_default()
}

fn save(path: &Path, all: &[Saved]) -> Option<()> {
    if all.is_empty() {
        return match fs::remove_file(path) {
            Err(e) if e.kind() != ErrorKind::NotFound => None,
            _ => Some(()),
        };
    }
    save_private(path, all)
}

fn events_between(all: &[Saved], from: i64, to: i64) -> Vec<Event> {
    let mut events: Vec<Event> =
        all.iter().flat_map(|c| read_events(&c.text, &c.id, from, to, Tz::LOCAL)).collect();
    events.sort_by(|a, b| (a.start, &a.title).cmp(&(b.start, &b.title)));
    events
}

fn agenda(all: &[Saved]) -> Agenda {
    let today = Local::now().date_naive();
    let from = to_ms(today.into(), Tz::LOCAL);
    let to = to_ms((today + Days::new(DAYS)).into(), Tz::LOCAL);
    Agenda {
        calendars: all
            .iter()
            .map(|c| Calendar { id: c.id.clone(), name: name_of(&c.text), problem: c.problem })
            .collect(),
        events: events_between(all, from, to),
        updated_at: all.iter().map(|c| c.at).min(),
    }
}

/// Changes the saved calendars and tells what is in them now.
async fn change(edit: impl FnOnce(&mut Vec<Saved>) + Send + 'static) -> Result<Agenda, String> {
    off_main(move || {
        let _one = FILE.lock().unwrap_or_else(|e| e.into_inner());
        let mut all = load(&file_path());
        edit(&mut all);
        save(&file_path(), &all).map(|()| agenda(&all)).ok_or_else(|| "could not save".to_string())
    })
    .await?
}

// ---------- Commands ----------

/// What was saved last, without going online.
#[tauri::command]
pub async fn get_calendar() -> Result<Agenda, String> {
    off_main(|| agenda(&load(&file_path()))).await
}

/// The events of any other days, such as an earlier month. Does not go online either.
#[tauri::command]
pub async fn get_calendar_days(from: i64, to: i64) -> Result<Vec<Event>, String> {
    off_main(move || events_between(&load(&file_path()), from, to)).await
}

#[tauri::command]
pub async fn sync_calendar() -> Result<Agenda, String> {
    let all = off_main(|| load(&file_path())).await?;
    if all.is_empty() {
        return Ok(agenda(&all));
    }
    let asked = all.into_iter().map(|c| async move { (download(client(), &c.link).await, c.id) });
    let answers = futures_util::future::join_all(asked).await;
    change(move |all| {
        for (answer, id) in answers {
            // It may have been removed in the meantime.
            let Some(calendar) = all.iter_mut().find(|c| c.id == id) else { continue };
            calendar.problem = answer.as_ref().err().copied();
            if let Ok(text) = answer {
                calendar.text = text;
                calendar.at = now_ms();
            }
        }
    })
    .await
}

#[tauri::command]
pub async fn add_calendar(link: String) -> Result<Agenda, Problem> {
    let link = clean_link(&link).ok_or(Problem::BadLink)?;
    let text = download(client(), &link).await?;
    change(move |all| {
        all.retain(|c| c.link != link);
        let id = Uuid::new_v4().to_string();
        all.push(Saved { id, link, text, at: now_ms(), problem: None });
    })
    .await
    .map_err(|_| Problem::NotSaved)
}

#[tauri::command]
pub async fn remove_calendar(id: String) -> Result<Agenda, String> {
    change(move |all| all.retain(|c| c.id != id)).await
}

/// Google's page for a new event at that time, or its settings with the link to copy.
#[tauri::command]
pub fn open_google_calendar(app: AppHandle, at: Option<i64>) -> bool {
    let page = match at {
        Some(at) => new_event_page(at, Tz::LOCAL),
        None => Some(GOOGLE_SETTINGS.to_string()),
    };
    page.is_some_and(|page| app.opener().open_url(page, None::<&str>).is_ok())
}

/// One hour long. Without a time zone Google takes the one of the calendar.
fn new_event_page(at: i64, local: Tz) -> Option<String> {
    let start = local.timestamp_millis_opt(at).single()?;
    let end = start + TimeDelta::hours(1);
    let time = "%Y%m%dT%H%M%S";
    Some(format!("{NEW_EVENT}{}/{}", start.format(time), end.format(time)))
}

// ---------- Going online ----------

fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .https_only(true)
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap_or_default()
    })
}

fn clean_link(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let link = match raw.get(..9) {
        Some(start) if start.eq_ignore_ascii_case("webcal://") => format!("https://{}", &raw[9..]),
        _ => raw.to_string(),
    };
    let url = reqwest::Url::parse(&link).ok()?;
    (url.scheme() == "https").then(|| url.to_string())
}

async fn download(client: &reqwest::Client, link: &str) -> Result<String, Problem> {
    let mut answer = client.get(link).send().await.map_err(|_| Problem::Offline)?;
    match answer.status().as_u16() {
        200..=299 => {}
        401 | 403 | 404 | 410 => return Err(Problem::Gone),
        _ => return Err(Problem::Offline),
    }
    let mut bytes = Vec::new();
    while let Some(part) = answer.chunk().await.map_err(|_| Problem::Offline)? {
        bytes.extend_from_slice(&part);
        if bytes.len() > BIGGEST_FILE {
            return Err(Problem::NotCalendar);
        }
    }
    let text = String::from_utf8_lossy(&bytes);
    let text = text.trim_start_matches('\u{feff}').trim_start();
    if text.starts_with("BEGIN:VCALENDAR") {
        Ok(text.to_string())
    } else {
        Err(Problem::NotCalendar)
    }
}

// ---------- Reading a calendar file (RFC 5545) ----------

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    id: String,
    /// The calendar it is in.
    calendar: String,
    title: String,
    start: i64,
    /// Not part of the event any more. For whole days this is a midnight.
    end: i64,
    all_day: bool,
}

struct Line<'a> {
    name: &'a str,
    zone: Option<&'a str>,
    value: &'a str,
}

fn read_line(line: &str) -> Option<Line<'_>> {
    let mut quoted = false;
    let colon = line.find(|c| {
        quoted ^= c == '"';
        c == ':' && !quoted
    })?;
    let mut parts = line[..colon].split(';');
    Some(Line {
        name: parts.next()?,
        zone: parts.find_map(|p| p.strip_prefix("TZID=")).map(|z| z.trim_matches('"')),
        value: &line[colon + 1..],
    })
}

/// Long lines go on in the next one, after a space or a tab.
fn unfold(text: &str) -> String {
    text.replace("\r\n", "\n").replace("\n ", "").replace("\n\t", "")
}

fn plain(value: &str) -> String {
    let mut out = String::new();
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => match chars.next() {
                Some('n' | 'N') => out.push(' '),
                Some(other) => out.push(other),
                None => {}
            },
            c => out.push(c),
        }
    }
    out.trim().to_string()
}

fn name_of(text: &str) -> String {
    // The head of the file is enough.
    let head = text.split("BEGIN:VEVENT").next().unwrap_or_default();
    unfold(head)
        .lines()
        .filter_map(read_line)
        .find(|line| line.name == "X-WR-CALNAME")
        .map(|line| plain(line.value))
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "Calendar".to_string())
}

#[derive(Clone, Copy, PartialEq)]
enum Zone {
    /// A whole day, wherever you are.
    Day,
    /// The time on the clock here.
    Here,
    Named(Tz),
}

#[derive(Clone, Copy)]
struct When {
    wall: NaiveDateTime,
    zone: Zone,
}

impl When {
    fn read(value: &str, zone: Option<&str>) -> Option<Self> {
        let value = value.trim();
        if value.len() == 8 {
            let wall = NaiveDate::parse_from_str(value, "%Y%m%d").ok()?.into();
            return Some(Self { wall, zone: Zone::Day });
        }
        let utc = value.strip_suffix('Z');
        let wall = NaiveDateTime::parse_from_str(utc.unwrap_or(value), "%Y%m%dT%H%M%S").ok()?;
        let zone = match (utc, zone.and_then(find_zone)) {
            (Some(_), _) => Zone::Named(Tz::UTC),
            (None, Some(tz)) => Zone::Named(tz),
            (None, None) => Zone::Here,
        };
        Some(Self { wall, zone })
    }

    /// Repeats are counted here. Days and local times count in UTC, which has no clock changes.
    fn counted(self) -> DateTime<Tz> {
        match self.zone {
            Zone::Named(tz) => in_zone(self.wall, tz),
            Zone::Day | Zone::Here => Tz::UTC.from_utc_datetime(&self.wall),
        }
    }

    fn ms(self, local: Tz) -> i64 {
        from_counted(self.counted(), self.zone, local)
    }
}

fn from_counted(at: DateTime<Tz>, zone: Zone, local: Tz) -> i64 {
    match zone {
        Zone::Named(_) => at.timestamp_millis(),
        Zone::Day | Zone::Here => to_ms(at.naive_utc(), local),
    }
}

fn to_ms(wall: NaiveDateTime, zone: Tz) -> i64 {
    in_zone(wall, zone).timestamp_millis()
}

/// A time that a clock change skips counts as an hour later.
fn in_zone(wall: NaiveDateTime, zone: Tz) -> DateTime<Tz> {
    let find = |wall| zone.from_local_datetime(&wall).earliest();
    find(wall)
        .or_else(|| find(wall + TimeDelta::hours(1)))
        .unwrap_or_else(|| zone.from_utc_datetime(&wall))
}

/// By its usual name, or by the one Windows and Outlook have for it.
fn find_zone(name: &str) -> Option<Tz> {
    if let Ok(zone) = name.parse::<chrono_tz::Tz>() {
        return Some(zone.into());
    }
    let wide: Vec<u16> = name.encode_utf16().collect();
    let mut id = [0u16; 64];
    let mut status = UErrorCode(0);
    // SAFETY: both lengths are the real ones.
    let length = unsafe {
        ucal_getTimeZoneIDForWindowsID(
            wide.as_ptr(),
            wide.len() as i32,
            PCSTR::null(),
            id.as_mut_ptr(),
            id.len() as i32,
            &mut status,
        )
    };
    let id = String::from_utf16_lossy(id.get(..usize::try_from(length).ok()?)?);
    id.parse::<chrono_tz::Tz>().ok().map(Into::into)
}

#[derive(Default)]
struct Entry {
    uid: String,
    title: String,
    start: Option<When>,
    end: Option<When>,
    duration: Option<TimeDelta>,
    rule: Option<String>,
    more: Vec<When>,
    except: Vec<When>,
    /// The repeat that this entry takes the place of.
    instead: Option<When>,
    cancelled: bool,
}

/// Like "P1DT2H" or "PT45M".
fn read_duration(value: &str) -> Option<TimeDelta> {
    let mut seconds = 0i64;
    let mut number = String::new();
    for c in value.trim().trim_start_matches('+').strip_prefix('P')?.chars() {
        let unit = match c {
            'T' => continue,
            '0'..='9' => {
                number.push(c);
                continue;
            }
            'W' => 604_800,
            'D' => 86_400,
            'H' => 3600,
            'M' => 60,
            'S' => 1,
            _ => return None,
        };
        seconds = seconds.checked_add(number.parse::<i64>().ok()?.checked_mul(unit)?)?;
        number.clear();
    }
    // Dates cannot count much further than this.
    TimeDelta::try_seconds(seconds).filter(|d| d.num_days() < 36_500)
}

fn read_entries(text: &str) -> Vec<Entry> {
    let text = unfold(text);
    let mut entries = Vec::new();
    let mut entry: Option<Entry> = None;
    // An alarm inside an event has a title of its own.
    let mut inside = 0;
    for line in text.lines().filter_map(read_line) {
        match (line.name, line.value) {
            ("BEGIN", "VEVENT") => (entry, inside) = (Some(Entry::default()), 0),
            ("END", "VEVENT") => entries.extend(entry.take()),
            ("BEGIN", _) => inside += 1,
            ("END", _) => inside -= 1,
            _ => {}
        }
        let Some(entry) = entry.as_mut().filter(|_| inside == 0) else { continue };
        let when = || When::read(line.value, line.zone);
        let list = || line.value.split(',').filter_map(|v| When::read(v, line.zone));
        match line.name {
            "UID" => entry.uid = line.value.to_string(),
            "SUMMARY" => entry.title = plain(line.value),
            "DTSTART" => entry.start = when(),
            "DTEND" => entry.end = when(),
            "DURATION" => entry.duration = read_duration(line.value),
            "RRULE" => entry.rule = Some(line.value.to_string()),
            "RDATE" => entry.more.extend(list()),
            "EXDATE" => entry.except.extend(list()),
            "RECURRENCE-ID" => entry.instead = when(),
            "STATUS" => entry.cancelled = line.value == "CANCELLED",
            _ => {}
        }
    }
    entries
}

/// The rule wants its last day as a time in UTC, whatever the calendar wrote.
fn read_rule(rule: &str) -> Option<RRule<Unvalidated>> {
    let parts: Vec<String> = rule
        .split(';')
        .map(|part| match part.strip_prefix("UNTIL=") {
            Some(day) if day.len() == 8 => format!("UNTIL={day}T235959Z"),
            Some(time) if !time.ends_with('Z') => format!("UNTIL={time}Z"),
            _ => part.to_string(),
        })
        .collect();
    parts.join(";").parse().ok()
}

/// Everything that is going on between the two times, in no order.
fn read_events(text: &str, calendar: &str, from: i64, to: i64, local: Tz) -> Vec<Event> {
    let entries = read_entries(text);
    let replaced: HashSet<(&str, i64)> = entries
        .iter()
        .flat_map(|e| e.except.iter().chain(&e.instead).map(|w| (e.uid.as_str(), w.ms(local))))
        .collect();

    let mut events = Vec::new();
    for entry in entries.iter().filter(|e| !e.cancelled) {
        let Some(first) = entry.start else { continue };
        let start = first.counted();
        let whole_day = first.zone == Zone::Day;
        let length = entry
            .duration
            .or_else(|| Some(entry.end?.counted() - start))
            .unwrap_or(if whole_day { TimeDelta::days(1) } else { TimeDelta::zero() })
            .max(TimeDelta::zero());

        let starts = if entry.rule.is_none() && entry.more.is_empty() {
            vec![start]
        } else {
            // A day more on both sides, because local times count in UTC here.
            let edge = |ms| Tz::UTC.timestamp_millis_opt(ms).single().unwrap_or(start);
            let day = TimeDelta::days(1);
            let mut set = match entry.rule.as_deref().and_then(read_rule).map(|r| r.build(start)) {
                Some(Ok(set)) => set,
                _ => RRuleSet::new(start).rdate(start),
            };
            for more in &entry.more {
                set = set.rdate(more.counted());
            }
            set.after(edge(from) - length - day).before(edge(to) + day).all(MOST_REPEATS).dates
        };

        for at in starts {
            let start = from_counted(at, first.zone, local);
            if entry.instead.is_none() && replaced.contains(&(entry.uid.as_str(), start)) {
                continue;
            }
            // A whole day ends at midnight, also when the clocks change on it.
            let end = from_counted(at + length, first.zone, local);
            if start >= to || end.max(start + 1) <= from {
                continue;
            }
            events.push(Event {
                id: format!("{calendar}:{}:{start}", entry.uid),
                calendar: calendar.to_string(),
                title: if entry.title.is_empty() { "No title".into() } else { entry.title.clone() },
                start,
                end,
                all_day: whole_day,
            });
        }
    }
    events
}

#[cfg(test)]
mod tests {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use super::*;

    const HOME: Tz = Tz::Asia__Kolkata;

    fn at(day: &str, time: &str, zone: Tz) -> i64 {
        to_ms(NaiveDateTime::parse_from_str(&format!("{day} {time}"), "%Y-%m-%d %H:%M").unwrap(), zone)
    }

    /// Title and start, on the clock at home, of everything from 29 December 2026 to 27 February.
    fn events(body: &str) -> Vec<String> {
        let text = format!("BEGIN:VCALENDAR\r\n{}\r\nEND:VCALENDAR", body.trim().replace('\n', "\r\n"));
        let (from, to) = (at("2026-12-29", "00:00", HOME), at("2027-02-27", "00:00", HOME));
        let mut found = read_events(&text, "c", from, to, HOME);
        found.sort_by_key(|e| e.start);
        let clock = |ms| HOME.timestamp_millis_opt(ms).unwrap();
        found
            .iter()
            .map(|e| {
                let all_day = if e.all_day { " all day" } else { "" };
                let (start, end) = (clock(e.start).format("%m-%d %H:%M"), clock(e.end).format("%m-%d %H:%M"));
                format!("{} {start} to {end}{all_day}", e.title)
            })
            .collect()
    }

    #[test]
    fn reads_every_kind_of_time() {
        let found = events(
            "BEGIN:VEVENT\nUID:1\nDTSTART:20261229T110000Z\nDTEND:20261229T114500Z\nSUMMARY:In UTC\nEND:VEVENT
BEGIN:VEVENT\nUID:2\nDTSTART;TZID=Europe/Berlin:20261230T100000\nDURATION:PT1H30M\nSUMMARY:In Berlin\nEND:VEVENT
BEGIN:VEVENT\nUID:3\nDTSTART;TZID=\"W. Europe Standard Time\":20261230T110000\nSUMMARY:From Outlook\nEND:VEVENT
BEGIN:VEVENT\nUID:4\nDTSTART:20261231T200000\nDTEND:20261231T230000\nSUMMARY:Local\nEND:VEVENT
BEGIN:VEVENT\nUID:5\nDTSTART;VALUE=DATE:20270101\nDTEND;VALUE=DATE:20270103\nSUMMARY:Two days\nEND:VEVENT
BEGIN:VEVENT\nUID:6\nDTSTART;VALUE=DATE:20270104\nEND:VEVENT
BEGIN:VEVENT\nUID:8\nDTSTART:20270105T000000\nDURATION:P9999999999W\nSUMMARY:Endless\nEND:VEVENT
BEGIN:VEVENT\nUID:7\nDTSTART:nonsense\nSUMMARY:Broken\nEND:VEVENT",
        );
        assert_eq!(
            found,
            [
                "In UTC 12-29 16:30 to 12-29 17:15",
                "In Berlin 12-30 14:30 to 12-30 16:00",
                "From Outlook 12-30 15:30 to 12-30 15:30",
                "Local 12-31 20:00 to 12-31 23:00",
                "Two days 01-01 00:00 to 01-03 00:00 all day",
                "No title 01-04 00:00 to 01-05 00:00 all day",
                "Endless 01-05 00:00 to 01-05 00:00",
            ]
        );
    }

    #[test]
    fn keeps_what_is_still_going_on_and_nothing_older_or_later() {
        let found = events(
            "BEGIN:VEVENT\nUID:1\nDTSTART;VALUE=DATE:20261225\nDTEND;VALUE=DATE:20261231\nSUMMARY:Trip\nEND:VEVENT
BEGIN:VEVENT\nUID:2\nDTSTART;VALUE=DATE:20261228\nDTEND;VALUE=DATE:20261229\nSUMMARY:Yesterday\nEND:VEVENT
BEGIN:VEVENT\nUID:3\nDTSTART;VALUE=DATE:20270227\nSUMMARY:Too far\nEND:VEVENT",
        );
        assert_eq!(found, ["Trip 12-25 00:00 to 12-31 00:00 all day"]);
    }

    #[test]
    fn repeats_with_moved_cancelled_and_left_out_days() {
        let found = events(
            "BEGIN:VEVENT\nUID:a\nDTSTART;TZID=Asia/Kolkata:20200107T093000\nDTEND;TZID=Asia/Kolkata:20200107T100000
RRULE:FREQ=WEEKLY;UNTIL=20270203T182959Z;BYDAY=TU\nEXDATE;TZID=Asia/Kolkata:20270105T093000\nSUMMARY:Team\nEND:VEVENT
BEGIN:VEVENT\nUID:a\nRECURRENCE-ID;TZID=Asia/Kolkata:20270112T093000\nDTSTART;TZID=Asia/Kolkata:20270113T150000
DTEND;TZID=Asia/Kolkata:20270113T153000\nSUMMARY:Team moved\nEND:VEVENT
BEGIN:VEVENT\nUID:a\nRECURRENCE-ID:20270119T040000Z\nDTSTART;TZID=Asia/Kolkata:20270119T093000\nSTATUS:CANCELLED\nEND:VEVENT",
        );
        assert_eq!(
            found,
            [
                "Team 12-29 09:30 to 12-29 10:00",
                "Team moved 01-13 15:00 to 01-13 15:30",
                "Team 01-26 09:30 to 01-26 10:00",
                "Team 02-02 09:30 to 02-02 10:00",
            ]
        );
    }

    #[test]
    fn repeats_whole_days_and_local_times() {
        let found = events(
            "BEGIN:VEVENT\nUID:b\nDTSTART;VALUE=DATE:19900115\nRRULE:FREQ=YEARLY\nSUMMARY:Birthday\nEND:VEVENT
BEGIN:VEVENT\nUID:c\nDTSTART;VALUE=DATE:20261201\nRRULE:FREQ=MONTHLY;BYDAY=-1TH;UNTIL=20270128\nSUMMARY:Rent\nEND:VEVENT
BEGIN:VEVENT\nUID:d\nDTSTART:20261201T060000\nRRULE:FREQ=DAILY;INTERVAL=30;UNTIL=20270130\nSUMMARY:Pills\nEND:VEVENT
BEGIN:VEVENT\nUID:e\nDTSTART:20270201T060000\nRRULE:FREQ=SOMETIMES\nSUMMARY:Odd rule\nEND:VEVENT",
        );
        assert_eq!(
            found,
            [
                "Rent 12-31 00:00 to 01-01 00:00 all day",
                "Pills 12-31 06:00 to 12-31 06:00",
                "Birthday 01-15 00:00 to 01-16 00:00 all day",
                "Rent 01-28 00:00 to 01-29 00:00 all day",
                "Pills 01-30 06:00 to 01-30 06:00",
                "Odd rule 02-01 06:00 to 02-01 06:00",
            ]
        );
    }

    #[test]
    fn a_repeat_keeps_its_time_when_the_clocks_change() {
        let text = "BEGIN:VEVENT\nUID:1\nDTSTART;TZID=Europe/Berlin:20270322T090000\nRRULE:FREQ=WEEKLY;COUNT=2\nEND:VEVENT
BEGIN:VEVENT\nUID:2\nDTSTART;VALUE=DATE:20270328\nEND:VEVENT";
        let berlin = Tz::Europe__Berlin;
        let (from, to) = (at("2027-03-01", "00:00", berlin), at("2027-04-30", "00:00", berlin));
        let found = read_events(text, "c", from, to, berlin);
        assert_eq!(found[1].start, at("2027-03-29", "09:00", berlin));
        // Any other month can be asked for too.
        let (from, to) = (at("2027-05-01", "00:00", berlin), at("2027-06-01", "00:00", berlin));
        assert_eq!(read_events(text, "c", from, to, berlin), []);
        // The day the clocks change has 23 hours and still ends at midnight.
        assert_eq!(found[2].end, at("2027-03-29", "00:00", berlin));
    }

    #[test]
    fn reads_long_and_escaped_lines_but_no_alarm() {
        let found = events(
            "BEGIN:VEVENT\nUID:1\nDTSTART:20261229T110000Z\nSUMMARY:Lunch\\, then a\n  walk\\nwith Mia
BEGIN:VALARM\nSUMMARY:Alarm\nDURATION:PT5H\nEND:VALARM\nEND:VEVENT",
        );
        assert_eq!(found, ["Lunch, then a walk with Mia 12-29 16:30 to 12-29 16:30"]);
        assert_eq!(name_of("BEGIN:VCALENDAR\r\nX-WR-CALNAME:Work\\, Lis\r\n bon\r\nBEGIN:VEVENT"), "Work, Lisbon");
        assert_eq!(name_of("BEGIN:VCALENDAR"), "Calendar");
    }

    #[test]
    fn takes_only_safe_links() {
        let link = "https://calendar.google.com/calendar/ical/sam/private-1/basic.ics";
        assert_eq!(clean_link(&format!("  {link}\n")).as_deref(), Some(link));
        assert_eq!(clean_link(&link.replace("https", "webcal")).as_deref(), Some(link));
        for bad in ["", "basic.ics", "http://example.com/a.ics", "file:///C:/a.ics", "webcal://"] {
            assert_eq!(clean_link(bad), None, "{bad}");
        }
    }

    #[test]
    fn saves_nothing_readable_and_finds_it_again() {
        let path = std::env::temp_dir().join(format!("windai-calendar-{}.dat", Uuid::new_v4()));
        let one = Saved {
            id: "1".into(),
            link: "https://example.com/private-abc".into(),
            text: "BEGIN:VCALENDAR".into(),
            at: 5,
            problem: Some(Problem::Offline),
        };
        save(&path, &[one]).unwrap();
        let raw = STANDARD.decode(fs::read_to_string(&path).unwrap()).unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains("private-abc"));
        let back = load(&path);
        assert_eq!((back[0].link.as_str(), back[0].problem), ("https://example.com/private-abc", Some(Problem::Offline)));
        save(&path, &[]).unwrap();
        assert!(!path.exists());
        save(&path, &[]).unwrap();
        assert!(load(&path).is_empty());
    }

    #[test]
    fn tells_apart_what_can_go_wrong() {
        use std::io::{Read, Write};
        let ask = |answer: &'static str| {
            let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}/", server.local_addr().unwrap());
            std::thread::spawn(move || {
                let (mut page, _) = server.accept().unwrap();
                let _ = page.read(&mut [0; 1024]);
                let _ = page.write_all(format!("HTTP/1.1 {answer}").as_bytes());
            });
            tauri::async_runtime::block_on(download(&reqwest::Client::new(), &url))
        };
        assert_eq!(ask("200 OK\r\ncontent-length: 15\r\n\r\nBEGIN:VCALENDAR"), Ok("BEGIN:VCALENDAR".into()));
        assert_eq!(ask("200 OK\r\ncontent-length: 6\r\n\r\n<html>"), Err(Problem::NotCalendar));
        assert_eq!(ask("404 Not Found\r\ncontent-length: 0\r\n\r\n"), Err(Problem::Gone));
        assert_eq!(ask("503 Busy\r\ncontent-length: 0\r\n\r\n"), Err(Problem::Offline));
        assert_eq!(ask("200 OK\r\ncontent-length: 99\r\n\r\nBEGIN:VCALENDAR"), Err(Problem::Offline));
    }

    #[test]
    fn a_new_event_starts_at_the_time_on_the_clock_here() {
        let page = new_event_page(at("2026-12-30", "23:00", HOME), HOME).unwrap();
        assert!(page.ends_with("&dates=20261230T230000/20261231T000000"), "{page}");
    }

    /// Asks a real calendar: set WINDAI_TEST_ICAL, then
    /// `cargo test --lib real_calendar -- --ignored --nocapture`. Prints counts only.
    #[tokio::test]
    #[ignore]
    async fn real_calendar() {
        let link = clean_link(&std::env::var("WINDAI_TEST_ICAL").unwrap()).unwrap();
        let text = download(client(), &link).await.unwrap();
        let from = now_ms();
        let found = read_events(&text, "c", from, from + 60 * 86_400_000, Tz::LOCAL);
        println!("{} bytes, {} entries, {} coming up", text.len(), read_entries(&text).len(), found.len());
    }
}
