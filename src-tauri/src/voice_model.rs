//! Gets the model for commands in free wording, while voice already works with the rules.

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use reqwest::header::RANGE;
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::paths;

/// shortcut: whoever has a model keeps it, give a new round its own file name so that it is fetched
const RELEASES: &str = "https://github.com/Harsh031202/WindAI/releases/download/";
/// Names the model that everyone gets. To change it: publish the model, then replace this file with its `url`, `bytes` and `sha256`.
/// A model that needs a newer WindAI needs another pointer, because older versions follow this one.
const POINTER: &str = "https://github.com/Harsh031202/WindAI/releases/download/voice-model/voice-model.json";
const LARGEST: u64 = 2_000_000_000;

/// The one this version came with, for when there is no pointer.
fn first() -> Model {
    Model {
        url: format!("{RELEASES}voice-model-4/windai-commands.gguf"),
        bytes: 291_558_784,
        sha256: "fa3a4ab6bbd2ca7829c989079896b10b1131659dd59256c9ff78ff1b2455daa4".into(),
    }
}

#[derive(Debug, PartialEq, Deserialize)]
struct Model {
    url: String,
    bytes: u64,
    sha256: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Missing,
    Loading,
    /// Goes on by itself when the internet is back.
    Waiting,
    Ready,
    Failed,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Status {
    state: State,
    /// Of the file, 0 to 100.
    percent: u64,
}

#[derive(Debug, PartialEq)]
enum Trouble {
    /// No connection, or it broke off.
    Later,
    /// Trying again would not help.
    Final(String),
    /// Voice was turned off.
    Stopped,
}

static NOW: Mutex<State> = Mutex::new(State::Missing);
static DONE: AtomicU64 = AtomicU64::new(0);
static SIZE: AtomicU64 = AtomicU64::new(u64::MAX);
static WANTED: AtomicBool = AtomicBool::new(false);
static RUNNING: AtomicBool = AtomicBool::new(false);

fn path() -> PathBuf {
    paths::windai_appdata_dir().join("windai-commands.gguf")
}

pub fn ready() -> Option<PathBuf> {
    Some(path()).filter(|path| path.is_file())
}

pub fn status() -> Status {
    let state = if ready().is_some() { State::Ready } else { NOW.lock().map_or(State::Failed, |now| *now) };
    Status { state, percent: DONE.load(SeqCst) * 100 / SIZE.load(SeqCst) }
}

/// What was fetched so far stays for the next time.
pub fn stop() {
    WANTED.store(false, SeqCst);
}

/// `tell` is called whenever `status` changes, and `put` gets each new model, to use it instead of the one that is there.
/// Also looks for a newer one when there is one already, each time voice is turned on or WindAI starts.
pub fn fetch(tell: impl Fn() + Send + Sync + 'static, put: impl Fn(&Path) -> Result<(), String> + Send + Sync + 'static) {
    WANTED.store(true, SeqCst);
    if RUNNING.swap(true, SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let set = |state| {
            if let Ok(mut now) = NOW.lock() {
                *now = state;
            }
            tell();
        };
        let put = Arc::new(put);
        let mut pause = 5;
        let end = loop {
            set(State::Loading);
            let before = DONE.load(SeqCst);
            match renew(&path(), POINTER, &tell, put.clone()).await {
                Err(Trouble::Later) => {}
                // Off and on again in the meantime.
                Err(Trouble::Stopped) if WANTED.load(SeqCst) => continue,
                end => break end,
            }
            pause = if DONE.load(SeqCst) > before { 5 } else { (pause * 2).min(300) };
            set(State::Waiting);
            for _ in 0..pause {
                if WANTED.load(SeqCst) {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
            }
        };
        RUNNING.store(false, SeqCst);
        set(match end {
            Ok(()) => State::Ready,
            Err(Trouble::Final(why)) => {
                crate::log_perf_metric(format!("voice model: {why}"));
                State::Failed
            }
            Err(_) => State::Missing,
        });
    });
}

/// Gets what `pointer` names, unless `place` has it.
async fn renew(place: &Path, pointer: &str, tell: &(dyn Fn() + Sync), put: Arc<impl Fn(&Path) -> Result<(), String> + Send + Sync + 'static>) -> Result<(), Trouble> {
    let model = published(pointer).await?;
    let (at, sum) = (place.to_path_buf(), model.sha256.clone());
    let blocking = |why: tauri::Error| Trouble::Final(why.to_string());
    if tauri::async_runtime::spawn_blocking(move || has(&at, &sum)).await.map_err(blocking)? {
        return Ok(());
    }
    SIZE.store(model.bytes, SeqCst);
    let progress = |bytes: u64| {
        let percent = |bytes: u64| bytes * 100 / model.bytes;
        if percent(DONE.swap(bytes, SeqCst)) != percent(bytes) {
            tell();
        }
    };
    let new = place.with_extension("new");
    get(&model, &new, &|| WANTED.load(SeqCst), &progress).await?;
    let at = place.to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        put(&new).inspect_err(|_| {
            // Complete already: the next time only has to put it in place.
            let _ = fs::rename(&new, at.with_extension("part"));
        })?;
        let _ = fs::write(at.with_extension("sum"), &model.sha256);
        Ok(())
    })
    .await
    .map_err(blocking)?
    .map_err(Trouble::Final)
}

/// Whether `place` has this model, or one that somebody put there by hand since it was the newest.
fn has(place: &Path, sum: &str) -> bool {
    if !place.is_file() {
        return false;
    }
    let note = place.with_extension("sum");
    if let Ok(last) = fs::read_to_string(&note) {
        return last == sum;
    }
    let same = sum_of(place).is_ok_and(|found| found == sum);
    if same {
        let _ = fs::write(note, sum);
    }
    same
}

/// Nobody may have the old one open.
pub fn replace(new: &Path) -> Result<(), String> {
    fs::rename(new, path()).map_err(|why| format!("can't be saved: {why}"))
}

async fn published(pointer: &str) -> Result<Model, Trouble> {
    let answer = client()?.get(pointer).send().await.map_err(|_| Trouble::Later)?;
    match answer.status() {
        found if found.is_success() => {}
        StatusCode::NOT_FOUND => return Ok(first()),
        _ => return Err(Trouble::Later),
    }
    let text = answer.text().await.map_err(|_| Trouble::Later)?;
    Ok(named_in(&text).unwrap_or_else(|| {
        crate::log_perf_metric("voice model: the file that names it can't be read".into());
        first()
    }))
}

/// Only what was published for WindAI.
fn named_in(text: &str) -> Option<Model> {
    let model: Model = serde_json::from_str(text).ok()?;
    let is_sum = model.sha256.len() == 64 && model.sha256.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    (model.url.starts_with(RELEASES) && !model.url.contains("..") && is_sum && (1..=LARGEST).contains(&model.bytes)).then_some(model)
}

fn client() -> Result<reqwest::Client, Trouble> {
    reqwest::Client::builder()
        .user_agent(concat!("WindAI/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(30))
        .build()
        .map_err(|why| Trouble::Final(why.to_string()))
}

async fn get(model: &Model, to: &Path, wanted: &(dyn Fn() -> bool + Sync), progress: &(dyn Fn(u64) + Sync)) -> Result<(), Trouble> {
    let disk = |why: std::io::Error| Trouble::Final(format!("can't be saved: {why}"));
    let part = to.with_extension("part");
    let mut have = fs::metadata(&part).map_or(0, |about| about.len());
    if have > model.bytes {
        fs::remove_file(&part).map_err(disk)?;
        have = 0;
    }
    if !wanted() {
        return Err(Trouble::Stopped);
    }
    let goes_on = have > 0;
    if have < model.bytes {
        let mut answer = client()?.get(&model.url).header(RANGE, format!("bytes={have}-")).send().await.map_err(|_| Trouble::Later)?;
        match answer.status() {
            StatusCode::PARTIAL_CONTENT => {}
            // From the beginning, whatever was asked for.
            StatusCode::OK => have = 0,
            busy if busy.is_server_error() || busy == StatusCode::TOO_MANY_REQUESTS => return Err(Trouble::Later),
            other => return Err(Trouble::Final(format!("the server says {other}"))),
        }
        if let Some(folder) = to.parent() {
            fs::create_dir_all(folder).map_err(disk)?;
        }
        let mut file = OpenOptions::new().create(true).append(have > 0).write(true).truncate(have == 0).open(&part).map_err(disk)?;
        progress(have);
        while let Some(piece) = answer.chunk().await.map_err(|_| Trouble::Later)? {
            if !wanted() {
                return Err(Trouble::Stopped);
            }
            have += piece.len() as u64;
            if have > model.bytes {
                drop(file);
                let _ = fs::remove_file(&part);
                return Err(Trouble::Final("the file is too long".into()));
            }
            file.write_all(&piece).map_err(disk)?;
            progress(have);
        }
        file.sync_all().map_err(disk)?;
        if have < model.bytes {
            return Err(Trouble::Later);
        }
    }
    let (whole, sum) = (part.clone(), model.sha256.clone());
    let is_right = tauri::async_runtime::spawn_blocking(move || sum_of(&whole).map(|found| found == sum)).await;
    if !is_right.map_err(|why| Trouble::Final(why.to_string()))?.map_err(disk)? {
        let _ = fs::remove_file(&part);
        // It can have begun with another model. From the beginning once more, then.
        return Err(if goes_on { Trouble::Later } else { Trouble::Final("the file is not the right one".into()) });
    }
    fs::rename(&part, to).map_err(disk)
}

fn sum_of(path: &Path) -> std::io::Result<String> {
    let mut file = File::open(path)?;
    let mut sum = Sha256::new();
    let mut piece = vec![0; 1 << 20];
    loop {
        match file.read(&mut piece)? {
            0 => return Ok(sum.finalize().iter().map(|byte| format!("{byte:02x}")).collect()),
            n => sum.update(&piece[..n]),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use tauri::async_runtime::block_on;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// Serves `content`. The first answer breaks off after `cut` bytes. Without `ranges` it always starts over.
    async fn server(content: Vec<u8>, cut: Option<usize>, ranges: bool) -> (String, Arc<Mutex<Vec<usize>>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/model", listener.local_addr().unwrap());
        let starts = Arc::new(Mutex::new(Vec::new()));
        let seen = starts.clone();
        tokio::spawn(async move {
            let count = AtomicUsize::new(0);
            while let Ok((mut stream, _)) = listener.accept().await {
                let mut asked = vec![0; 4096];
                let n = stream.read(&mut asked).await.unwrap_or(0);
                let asked = String::from_utf8_lossy(&asked[..n]).to_lowercase();
                let from: usize = asked.split("range: bytes=").nth(1).and_then(|rest| rest.split('-').next()?.parse().ok()).unwrap_or(0);
                seen.lock().unwrap().push(from);
                let from = if ranges { from } else { 0 };
                let code = if ranges { "206 Partial Content" } else { "200 OK" };
                let head = format!("HTTP/1.1 {code}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", content.len() - from);
                let first = count.fetch_add(1, SeqCst) == 0;
                let end = cut.filter(|_| first).unwrap_or(content.len());
                let _ = stream.write_all(head.as_bytes()).await;
                let _ = stream.write_all(&content[from..end]).await;
                let _ = stream.shutdown().await;
            }
        });
        (url, starts)
    }

    fn content() -> Vec<u8> {
        (0..300_000u32).map(|n| (n * 7 % 251) as u8).collect()
    }

    fn sum(content: &[u8]) -> String {
        Sha256::digest(content).iter().map(|byte| format!("{byte:02x}")).collect()
    }

    fn model(url: &str, content: &[u8]) -> Model {
        Model { url: url.into(), bytes: content.len() as u64, sha256: sum(content) }
    }

    #[test]
    fn only_what_windai_published() {
        let text = |url: &str, sum: &str, bytes: u64| format!(r#"{{"url":"{url}","bytes":{bytes},"sha256":"{sum}"}}"#);
        let (url, sum) = (first().url, first().sha256);
        assert_eq!(named_in(&text(&url, &sum, first().bytes)), Some(first()));
        for bad in [
            text("https://example.com/windai-commands.gguf", &sum, 5), text(&format!("{RELEASES}../../../../other/x"), &sum, 5), text(&url, "abc", 5),
            text(&url, &sum, 0), text(&url, &sum, LARGEST + 1), "<html>".into(), String::new(),
        ] {
            assert_eq!(named_in(&bad), None, "{bad}");
        }
    }

    #[test]
    fn a_new_model_replaces_the_old_one_but_not_my_own() {
        let to = place("has");
        fs::create_dir_all(to.parent().unwrap()).unwrap();
        let (old, new, mine) = (sum(b"old"), sum(b"new"), b"mine");
        assert!(!has(&to, &old), "nothing there");
        fs::write(&to, b"old").unwrap();
        assert!(!has(&to, &new), "from before there was a note");
        assert!(has(&to, &old) && !has(&to, &new));
        fs::write(&to, mine).unwrap();
        assert!(has(&to, &old), "put there by hand");
        assert!(!has(&to, &new), "published since");
        fs::remove_dir_all(to.parent().unwrap()).unwrap();
    }

    #[test]
    fn goes_on_with_another_model() {
        block_on(async {
            let all = content();
            let (url, _) = server(all.clone(), None, true).await;
            let to = place("another");
            fs::create_dir_all(to.parent().unwrap()).unwrap();
            fs::write(to.with_extension("part"), [9; 5000]).unwrap();
            assert_eq!(get(&model(&url, &all), &to, &|| true, &|_| {}).await, Err(Trouble::Later));
            assert_eq!(get(&model(&url, &all), &to, &|| true, &|_| {}).await, Ok(()));
            assert_eq!(fs::read(&to).unwrap(), all);
            fs::remove_dir_all(to.parent().unwrap()).unwrap();
        });
    }

    fn place(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("windai-model-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        folder.join("model.gguf")
    }

    #[test]
    fn goes_on_where_it_broke_off() {
        for ranges in [true, false] {
            block_on(async {
                let all = content();
                let (url, starts) = server(all.clone(), Some(100_000), ranges).await;
                let model = model(&url, &all);
                let to = place(if ranges { "ranges" } else { "whole" });
                let last = AtomicU64::new(0);
                let progress = |bytes| last.store(bytes, SeqCst);
                assert_eq!(get(&model, &to, &|| true, &progress).await, Err(Trouble::Later));
                assert!(!to.exists(), "half a model is no model");
                assert_eq!(get(&model, &to, &|| true, &progress).await, Ok(()));
                assert_eq!(fs::read(&to).unwrap(), all);
                assert_eq!(last.load(SeqCst), all.len() as u64);
                assert!(!to.with_extension("part").exists());
                assert_eq!(*starts.lock().unwrap(), [0, 100_000]);
                fs::remove_dir_all(to.parent().unwrap()).unwrap();
            });
        }
    }

    #[test]
    fn only_the_right_file_counts() {
        block_on(async {
            let all = content();
            let (url, _) = server(all.clone(), None, true).await;
            let to = place("wrong");
            let wrong = Model { sha256: sum(b"another"), ..model(&url, &all) };
            assert!(matches!(get(&wrong, &to, &|| true, &|_| {}).await, Err(Trouble::Final(_))));
            let short = Model { bytes: 1000, ..model(&url, &all) };
            assert!(matches!(get(&short, &to, &|| true, &|_| {}).await, Err(Trouble::Final(_))));
            assert!(!to.exists() && !to.with_extension("part").exists());
            fs::remove_dir_all(to.parent().unwrap()).unwrap();
        });
    }

    #[test]
    fn stops_when_voice_is_turned_off() {
        block_on(async {
            let all = content();
            let (url, _) = server(all.clone(), None, true).await;
            let model = model(&url, &all);
            let to = place("off");
            let some = AtomicU64::new(0);
            let end = get(&model, &to, &|| some.load(SeqCst) < 1, &|bytes| some.store(bytes, SeqCst)).await;
            assert_eq!(end, Err(Trouble::Stopped));
            assert!(!to.exists());
            assert_eq!(get(&model, &to, &|| true, &|_| {}).await, Ok(()));
            fs::remove_dir_all(to.parent().unwrap()).unwrap();
        });
        let nowhere = Model { bytes: 5, ..model("http://127.0.0.1:9/model", b"") };
        assert_eq!(block_on(get(&nowhere, &place("nowhere"), &|| true, &|_| {})), Err(Trouble::Later));
    }

    /// From where everyone gets it. Broken off once on the way.
    #[test]
    #[ignore = "downloads 292 MB"]
    fn from_github() {
        let (to, file) = (place("github"), first());
        let far = AtomicU64::new(0);
        let progress = |bytes| far.store(bytes, SeqCst);
        block_on(async {
            assert_eq!(get(&file, &to, &|| far.load(SeqCst) < file.bytes / 3, &progress).await, Err(Trouble::Stopped));
            println!("stopped at {}", fs::metadata(to.with_extension("part")).unwrap().len());
            assert_eq!(get(&file, &to, &|| true, &progress).await, Ok(()));
        });
        assert!(crate::gemma::Gemma::load(&to).is_ok());
        fs::remove_dir_all(to.parent().unwrap()).unwrap();
    }

    /// Another model is there, as `WINDAI_GEMMA`, and the published one takes its place.
    #[test]
    #[ignore = "downloads 292 MB"]
    fn the_published_one_takes_over() {
        WANTED.store(true, SeqCst);
        let to = place("renew");
        fs::create_dir_all(to.parent().unwrap()).unwrap();
        fs::copy(std::env::var("WINDAI_GEMMA").unwrap(), &to).unwrap();
        let count = Arc::new(AtomicUsize::new(0));
        let (at, times) = (to.clone(), count.clone());
        let put = Arc::new(move |new: &Path| {
            times.fetch_add(1, SeqCst);
            drop(crate::gemma::Gemma::load(new)?);
            fs::rename(new, &at).map_err(|why| why.to_string())
        });
        block_on(async {
            let wanted = published(POINTER).await.unwrap();
            println!("published: {wanted:?}");
            assert_eq!(renew(&to, POINTER, &|| (), put.clone()).await, Ok(()));
            assert_eq!(sum_of(&to).unwrap(), wanted.sha256);
            let began = std::time::Instant::now();
            assert_eq!(renew(&to, POINTER, &|| (), put).await, Ok(()));
            println!("the next look took {} ms", began.elapsed().as_millis());
        });
        assert_eq!(count.load(SeqCst), 1, "only once");
        fs::remove_dir_all(to.parent().unwrap()).unwrap();
    }

    /// The model on this PC is the one others would get. Needs `WINDAI_GEMMA`.
    #[test]
    #[ignore = "needs the model"]
    fn the_real_model() {
        let all = fs::read(std::env::var("WINDAI_GEMMA").unwrap()).unwrap();
        block_on(async {
            let (url, starts) = server(all, Some(150_000_000), true).await;
            let to = place("real");
            let model = Model { url, ..first() };
            assert_eq!(get(&model, &to, &|| true, &|_| {}).await, Err(Trouble::Later));
            assert_eq!(get(&model, &to, &|| true, &|_| {}).await, Ok(()));
            assert_eq!(*starts.lock().unwrap(), [0, 150_000_000]);
            assert!(crate::gemma::Gemma::load(&to).is_ok());
            fs::remove_dir_all(to.parent().unwrap()).unwrap();
        });
    }
}
