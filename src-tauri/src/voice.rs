//! Hold Ctrl+Shift+Space, speak, let go. Or tap it, and voice mode stays open until the next tap.
//! The microphone and the models only run in between.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};
use windows::core::PWSTR;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
use windows::Win32::System::RemoteDesktop::{
    WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx, WTSINFOEXW, WTS_CURRENT_SESSION, WTS_SESSIONSTATE_LOCK,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{VK_BACK, VK_CONTROL, VK_SHIFT, VK_SPACE};

use crate::file_search::FileSearch;
use crate::gemma::Gemma;
use crate::listen::{in_another_voice, Listener, RATE};
use crate::microphone::{self, MicError};
use crate::voice_actions::{self, is_down, App};
use crate::voice_answer::{self, Answer};
use crate::voice_daily::Daily;
use crate::{voice_daily, voice_daily_actions};
use crate::voice_guess::{guess, on_screen, sentence};
use crate::voice_match::{from_model, needs_model, prefer_model, question, understand_all, words, Click, Command, Tab, To, Waiting, WindowAct, FILLER};
use crate::voice_more::{found, More};
use crate::voice_screen::{Kind, Thing};
use crate::voice_touch::{self, Question, Reply};
use crate::{dictate, tray, voice_missed, voice_model, voice_numbers, voice_page, voice_scroll, window_focus, AppState};

/// Shorter is a tap, which keeps voice mode open.
const TAP: Duration = Duration::from_millis(350);
/// Open voice mode closes when there was no command for so long.
const FORGOTTEN: Duration = Duration::from_secs(120);
/// The models are loaded again while the user speaks, so their memory need not wait long.
const UNLOAD_AFTER: Duration = Duration::from_secs(60);
const SHOW_DONE: Duration = Duration::from_millis(1500);
const SHOW_REST: Duration = Duration::from_millis(2500);
/// To read an answer: this long, and more for each letter.
const SHOW_ANSWER: Duration = Duration::from_millis(3500);
const READ_LETTER: Duration = Duration::from_millis(45);
/// How many names from the page and of apps to expect.
const NAMES: usize = 23;
/// "Close Spotify", of the apps that are open.
const CLOSING: usize = 4;

#[derive(Default)]
pub struct Voice {
    busy: AtomicBool,
    /// Voice mode stays open after a tap.
    open: AtomicBool,
    /// Counts the holds, so that a timer from an earlier one does nothing.
    holds: AtomicU64,
    /// The island was hidden before, and goes back to that.
    hide_after: AtomicBool,
    loaded: Mutex<Option<Loaded>>,
    /// Another program has the shortcut.
    taken: AtomicBool,
    question: Mutex<Option<Question>>,
    /// What "do that again" repeats.
    last: Mutex<Vec<Command>>,
    /// The files the island shows, the selected one, and since when.
    files: Mutex<Option<(Vec<String>, usize, Instant)>>,
}

/// "Open it" is about them for this long.
const FILES_COUNT: Duration = Duration::from_secs(120);

/// The search shows other files, or another one is selected.
#[tauri::command]
pub fn voice_files_shown(voice: tauri::State<'_, Voice>, paths: Vec<String>, selected: usize) {
    voice.show_files(paths, selected);
}

struct Loaded {
    listener: Listener,
    gemma: Option<Gemma>,
    apps: Vec<App>,
}

#[derive(Clone, Serialize)]
pub struct VoiceStatus {
    supported: bool,
    taken: bool,
    model: voice_model::Status,
}

/// What the pill shows.
#[derive(Clone, Default, Serialize)]
struct Shown {
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    icon: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<String>,
}

/// How a hold ended, and for how long to show it.
enum End {
    Close,
    /// The island shows the result itself.
    Leave,
    Show(Shown, Duration),
    /// Goes on with typing mode, and then back to open voice mode or not.
    Type { back: bool },
}

fn problem(icon: &'static str, text: impl Into<String>) -> End {
    End::Show(Shown { kind: "problem", icon: Some(icon), text: Some(text.into()), value: None }, SHOW_REST)
}

/// Without Alt, which closes an open menu that the user may want to click in.
pub fn shortcut() -> Shortcut {
    Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::Space)
}

/// Not Esc, which opens the Task Manager together with the other two.
fn cancel_key() -> Shortcut {
    Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::Backspace)
}

pub fn turn_on(app: &AppHandle) {
    if !Listener::is_supported() {
        return;
    }
    let taken = app.global_shortcut().register(shortcut()).is_err();
    app.state::<Voice>().taken.store(taken, SeqCst);
    fetch_model(app);
    tell(app);
}

/// Voice works without it from the start, and uses it as soon as it is there.
fn fetch_model(app: &AppHandle) {
    let (teller, user) = (app.clone(), app.clone());
    voice_model::fetch(move || tell(&teller), move |new| {
        // Not a good one for one that can't be used.
        drop(Gemma::load(new)?);
        let voice = user.state::<Voice>();
        let mut loaded = voice.loaded.lock().map_err(|why| why.to_string())?;
        // The file can't be replaced while it is open.
        if let Some(loaded) = loaded.as_mut() {
            loaded.gemma = None;
        }
        let put = voice_model::replace(new);
        if let Some(loaded) = loaded.as_mut() {
            loaded.gemma = voice_model::ready().and_then(|path| Gemma::load(&path).ok());
        }
        put
    });
}

pub fn turn_off(app: &AppHandle) {
    voice_model::stop();
    let _ = app.global_shortcut().unregister(shortcut());
    app.state::<Voice>().taken.store(false, SeqCst);
    app.state::<Voice>().open.store(false, SeqCst);
    voice_numbers::hide();
}

/// The keys went down.
pub fn start(app: &AppHandle) {
    let voice = app.state::<Voice>();
    if voice.busy.swap(true, SeqCst) {
        voice.open.store(false, SeqCst);
        return;
    }
    // The microphone would hear it.
    voice_daily_actions::be_quiet();
    let hold = voice.holds.fetch_add(1, SeqCst) + 1;
    let (island, visible) =
        app.state::<AppState>().hitbox.lock().map(|h| (h.hwnd_raw, h.visible)).unwrap_or((0, true));
    if !visible {
        voice.hide_after.store(true, SeqCst);
        tray::ensure_visible_and_wake(app);
    }
    let front = voice_actions::front_window(HWND(island as *mut _)).0 as isize;
    let _ = app.emit_to("main", "voice:state", Shown { kind: "listening", ..Default::default() });
    let app = app.clone();
    let _ = thread::Builder::new().name("windai-voice".into()).spawn(move || {
        let end = with_com(|| {
            let mut end = listen(&app, HWND(front as *mut _));
            while let End::Type { back } = end {
                end = type_along(&app, back);
            }
            end
        });
        let shown_for = match end {
            End::Close | End::Leave | End::Type { .. } => Duration::ZERO,
            End::Show(shown, time) => {
                let _ = app.emit_to("main", "voice:state", shown);
                time
            }
        };
        app.state::<Voice>().busy.store(false, SeqCst);
        tauri::async_runtime::spawn(tidy_up(app, hold, shown_for));
    });
}

pub(crate) fn with_com<T>(work: impl FnOnce() -> T) -> T {
    let com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    let done = work();
    if com.is_ok() {
        unsafe { CoUninitialize() };
    }
    done
}

/// Typing mode. A tap ends it, and "stop typing" goes `back` to voice mode if it was open before.
fn type_along(app: &AppHandle, back: bool) -> End {
    let voice = app.state::<Voice>();
    voice.open.store(true, SeqCst);
    let (send, blocks) = mpsc::channel();
    let Ok(loaded) = voice.loaded.lock() else { return End::Close };
    let Some(Loaded { listener, .. }) = loaded.as_ref() else { return End::Close };
    let (ended, microphone) = thread::scope(|scope| {
        let microphone = scope.spawn(move || {
            let voice = app.state::<Voice>();
            let level = |level| _ = app.emit_to("main", "voice:level", level);
            with_com(|| microphone::blocks(|| voice.open.load(SeqCst), level, |block| _ = send.send(block)))
        });
        let ended = dictate::run(
            listener,
            &blocks,
            &voice.open,
            FORGOTTEN,
            is_locked,
            || voice_actions::front_window(HWND(app.state::<AppState>().hitbox.lock().map(|h| h.hwnd_raw).unwrap_or(0) as *mut _)),
            |trouble| {
                let shown = match trouble {
                    None => Shown { kind: "typing", icon: Some("keyboard"), text: Some("Typing".into()), value: Some("say “stop typing”".into()) },
                    Some(why) => Shown { kind: "problem", icon: Some("keyboard"), text: Some(why.into()), value: None },
                };
                let _ = app.emit_to("main", "voice:state", shown);
            },
        );
        voice.open.store(false, SeqCst);
        (ended, microphone.join())
    });
    drop(loaded);
    if let Ok(Err(why)) = microphone {
        return microphone_problem(why);
    }
    match ended {
        Err(why) => problem("warning", why),
        Ok(true) if back => {
            let _ = app.emit_to("main", "voice:state", Shown { kind: "listening", ..Default::default() });
            stay_open(app, None)
        }
        Ok(_) => End::Show(Shown { kind: "done", icon: Some("keyboard"), text: Some("Typing is off".into()), value: None }, SHOW_DONE),
    }
}

async fn tidy_up(app: AppHandle, hold: u64, shown_for: Duration) {
    let voice = app.state::<Voice>();
    tokio::time::sleep(shown_for).await;
    if voice.holds.load(SeqCst) != hold {
        return;
    }
    let _ = app.emit_to("main", "voice:state", Shown { kind: "closed", ..Default::default() });
    if voice.hide_after.swap(false, SeqCst) {
        tokio::time::sleep(Duration::from_millis(300)).await;
        // Not if the user has opened it since.
        let resting = app.state::<AppState>().hitbox.lock().is_ok_and(|h| h.visible && !h.focusable);
        if resting && voice.holds.load(SeqCst) == hold {
            tray::toggle_island_visibility(&app);
        }
    }
    tokio::time::sleep(UNLOAD_AFTER).await;
    if voice.holds.load(SeqCst) == hold {
        unload(&voice);
    }
}

impl Voice {
    /// Ends voice mode after this sentence.
    pub fn close(&self) {
        self.open.store(false, SeqCst);
    }

    fn show_files(&self, paths: Vec<String>, selected: usize) {
        if let Ok(mut files) = self.files.lock() {
            *files = (!paths.is_empty()).then(|| (paths, selected, Instant::now()));
        }
    }

    fn has_files(&self) -> bool {
        self.files.lock().is_ok_and(|files| files.as_ref().is_some_and(|(.., since)| since.elapsed() < FILES_COUNT))
    }

    /// See `More::Found`.
    pub fn file(&self, nth: u8) -> Result<String, String> {
        let files = self.files.lock().ok().and_then(|mut files| files.take()).ok_or("Find a file first")?;
        let at = usize::from(nth).checked_sub(1).unwrap_or(files.1);
        files.0.get(at).cloned().ok_or_else(|| "There aren't that many".into())
    }

    pub fn is_busy(&self) -> bool {
        self.busy.load(SeqCst)
    }
}

fn unload(voice: &Voice) {
    if let Ok(mut loaded) = voice.loaded.lock() {
        *loaded = None;
    }
}

fn listen(app: &AppHandle, front: HWND) -> End {
    let voice = app.state::<Voice>();
    // Whatever is said now, the question is over. Also if nothing is.
    let mut question = voice.question.lock().ok().and_then(|mut question| question.take());
    let began = Instant::now();
    let (mut released, mut cancelled) = (None, false);
    let window = front.0 as isize;
    let heard = thread::scope(|scope| {
        // While the user speaks, because a browser begins to list its page only when someone asks.
        let page = scope.spawn(move || {
            let com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            let page = voice_page::read(HWND(window as *mut _));
            if com.is_ok() {
                unsafe { CoUninitialize() };
            }
            page
        });
        let loading = scope.spawn(|| {
            // Only so that the app in front does not get it; the loop below looks for the key.
            let _ = app.global_shortcut().register(cancel_key());
            load(&voice)
        });
        let held = || {
            cancelled |= is_down(VK_BACK);
            let held = !cancelled && [VK_CONTROL, VK_SHIFT, VK_SPACE].into_iter().all(is_down);
            if !held {
                released = Some(Instant::now());
            }
            held
        };
        let level = |level: f32| {
            let _ = app.emit_to("main", "voice:level", level);
        };
        let sound = microphone::record(held, level);
        if sound.is_ok() && !cancelled && is_tap(began, released) {
            return Err(stay_open(app, question.take()));
        }
        // Not only after the models have loaded.
        if let Ok(sound) = &sound {
            let nothing = cancelled || microphone::is_silent(sound);
            let kind = if nothing { "closed" } else { "working" };
            let _ = app.emit_to("main", "voice:state", Shown { kind, ..Default::default() });
        }
        let loaded = loading.join().unwrap_or_else(|_| Err("Voice could not start".into()));
        Ok((sound, loaded, page.join().unwrap_or_default()))
    });
    let _ = app.global_shortcut().unregister(cancel_key());
    let (sound, loaded, page) = match heard {
        Ok(heard) => heard,
        Err(end) => return end,
    };

    let sound = match sound {
        Ok(sound) => sound,
        Err(why) => return microphone_problem(why),
    };
    if cancelled || microphone::is_silent(&sound) {
        return End::Close;
    }
    if let Err(why) = loaded {
        return problem("warning", why);
    }
    let released = released.unwrap_or_else(Instant::now);
    let Ok(mut loaded) = voice.loaded.lock() else { return End::Close };
    let Some(loaded) = loaded.as_mut() else { return End::Close };
    act(app, front, loaded, &sound, (began, released), question, &page)
}

/// One step after the other. The first that fails, or that needs an answer, ends it.
/// None: the island shows the result itself.
fn carry_out(
    app: &AppHandle,
    mut front: HWND,
    apps: &[App],
    (mut steps, mut by_model): (Vec<Command>, bool),
    mut question: Option<Question>,
    again: &mut dyn FnMut(&[String], usize) -> Option<Command>,
) -> Result<Option<Reply>, String> {
    let voice = app.state::<Voice>();
    let was_open = voice.open.load(SeqCst);
    let mut last: Option<Command> = None;
    let mut reply = Reply::Nothing;
    let mut answered = false;
    if steps == [Command::Answer(true)] {
        let (rest, rest_by_model) = question.as_mut().map(|question| std::mem::take(&mut question.then)).unwrap_or_default();
        match question.take().map(|question| question.into_steps(front)) {
            Some(Ok(asked)) => (steps, by_model, answered) = (asked, false, true),
            other => question = other.and_then(Result::err),
        }
        by_model |= rest_by_model;
        steps.extend(rest);
    }
    for i in 0..steps.len() {
        // One "yes" is for one step: "close this window and shut down the PC" asks twice.
        let asked = answered && i == 0;
        if let Some(ask) = voice_touch::ask_before_closing(front, &steps[i..], !by_model).filter(|_| !asked) {
            return Ok(Some(ask));
        }
        // "Find my resume and open it"
        if let (Command::Find(words), Some(Command::More(More::Found(..)))) = (&steps[i], steps.get(i + 1)) {
            voice.show_files(app.state::<Arc<FileSearch>>().paths(words), 0);
            if !voice.has_files() {
                return Err(format!("No file called “{words}”"));
            }
            continue;
        }
        let step = steps[i].clone();
        for step in voice_touch::parts(front, step) {
            let mut step = step;
            if let Some(last) = &last {
                front = after(app, front, apps, last)?;
                // Closed with a tap, or the PC was locked in the meantime.
                if was_open && !voice.open.load(SeqCst) || is_locked() {
                    return Ok(Some(Reply::Nothing));
                }
                step = voice_touch::get_ready(front, last, step);
            }
            reply = match &step {
                Command::SearchIn { app: name, words } if name != "Spotify" => {
                    let open = Command::OpenApp(name.clone());
                    voice_actions::run(app, front, apps, open.clone())?;
                    front = after(app, front, apps, &open)?;
                    voice_touch::search_in(front, words)?
                }
                _ => match voice_touch::run(app, front, &step, question.take(), &mut |names| again(names, i)) {
                    Some(reply) => reply?,
                    None => match voice_actions::run(app, front, apps, step.clone())? {
                        Some(done) => Reply::Done(done),
                        None => return Ok(None),
                    },
                },
            };
            if let Reply::Ask(_, question) = &mut reply {
                question.then = (steps[i + 1..].to_vec(), by_model);
            }
            if !matches!(reply, Reply::Done(_)) {
                return Ok(Some(reply));
            }
            last = Some(step);
        }
    }
    Ok(Some(reply))
}

/// The window to work in once `last` is done.
fn after(app: &AppHandle, front: HWND, apps: &[App], last: &Command) -> Result<HWND, String> {
    match last {
        Command::OpenApp(name) => {
            voice_actions::wait_until_open(front, apps, last).ok_or_else(|| format!("{name} isn't ready"))
        }
        Command::Web { .. } | Command::Search(_) => {
            voice_actions::wait_until_open(front, apps, last).ok_or_else(|| "The browser isn't ready".into())
        }
        Command::OpenFolder(_) => {
            voice_actions::wait_until_open(front, apps, last).ok_or_else(|| "The folder isn't ready".into())
        }
        _ => {
            // A click or key may have opened a window of its own.
            thread::sleep(Duration::from_millis(80));
            let island = app.state::<AppState>().hitbox.lock().map(|h| h.hwnd_raw).unwrap_or(0);
            Ok(voice_actions::front_window(HWND(island as *mut _)))
        }
    }
}

fn is_tap(began: Instant, released: Option<Instant>) -> bool {
    released.is_some_and(|at| at - began < TAP)
}

/// One command after the other, until the next tap. The models are still loading at the start.
fn stay_open(app: &AppHandle, mut question: Option<Question>) -> End {
    let _ = app.global_shortcut().unregister(cancel_key());
    let voice = app.state::<Voice>();
    voice.open.store(true, SeqCst);
    let (send, sentences) = mpsc::channel();
    thread::scope(|scope| {
        let microphone = scope.spawn(move || {
            let com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            let voice = app.state::<Voice>();
            let level = |level: f32| {
                let _ = app.emit_to("main", "voice:level", level);
            };
            let ended = microphone::sentences(
                || voice.open.load(SeqCst),
                level,
                |sound| _ = send.send((sound, Instant::now())),
            );
            if com.is_ok() {
                unsafe { CoUninitialize() };
            }
            ended
        });
        let mut last_command = Instant::now();
        // When the last result has been read.
        let mut until: Option<Instant> = None;
        let mut end = End::Close;
        // The island shows what was found, and voice mode goes on behind it.
        let mut behind = false;
        let rest = |behind: bool| {
            let kind = if behind { "behind" } else { "listening" };
            let _ = app.emit_to("main", "voice:state", Shown { kind, ..Default::default() });
        };
        loop {
            let wait = until.map_or(Duration::from_secs(1), |until| until.saturating_duration_since(Instant::now()));
            let sentence = sentences.recv_timeout(wait.min(Duration::from_secs(1)));
            // Nobody may command a locked PC.
            if !voice.open.load(SeqCst) || is_locked() {
                break;
            }
            let (sound, ended) = match sentence {
                Ok(sentence) => sentence,
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if until.is_some_and(|until| until <= Instant::now()) {
                        until = None;
                        rest(behind);
                    }
                    if last_command.elapsed() > FORGOTTEN {
                        break;
                    }
                    continue;
                }
            };
            if !behind {
                let _ = app.emit_to("main", "voice:state", Shown { kind: "working", ..Default::default() });
            }
            let question = question.take().or_else(|| voice.question.lock().ok()?.take());
            let island = app.state::<AppState>().hitbox.lock().map(|h| h.hwnd_raw).unwrap_or(0);
            let front = voice_actions::front_window(HWND(island as *mut _));
            let began = ended.checked_sub(Duration::from_secs_f32(sound.len() as f32 / RATE as f32)).unwrap_or(ended);
            let Ok(mut loaded) = voice.loaded.lock() else { break };
            let Some(ready) = loaded.as_mut() else {
                end = problem("warning", "The voice model could not be loaded");
                break;
            };
            let result = act(app, front, ready, &sound, (began, ended), question, &voice_page::read(front));
            drop(loaded);
            match result {
                End::Leave => {
                    last_command = Instant::now();
                    (until, behind) = (None, true);
                    rest(behind);
                }
                End::Show(shown, time) => {
                    if shown.kind != "unsure" {
                        last_command = Instant::now();
                        behind = false;
                    }
                    until = Some(Instant::now() + time);
                    let _ = app.emit_to("main", "voice:state", shown);
                }
                End::Close => {
                    until = None;
                    rest(behind);
                }
                End::Type { .. } => {
                    end = End::Type { back: true };
                    break;
                }
            }
        }
        voice.open.store(false, SeqCst);
        match microphone.join() {
            Ok(Err(why)) => microphone_problem(why),
            _ => end,
        }
    })
}

fn microphone_problem(why: MicError) -> End {
    problem("microphone", match why {
        MicError::Missing => "No microphone found".into(),
        MicError::Blocked => "Windows blocks the microphone".into(),
        MicError::Other(why) => why,
    })
}

fn is_locked() -> bool {
    let mut about = PWSTR::null();
    let mut size = 0;
    unsafe {
        let asked = WTSQuerySessionInformationW(None, WTS_CURRENT_SESSION, WTSSessionInfoEx, &mut about, &mut size);
        if asked.is_err() || about.is_null() {
            return false;
        }
        let info = about.0.cast::<WTSINFOEXW>().read_unaligned();
        WTSFreeMemory(about.0.cast());
        info.Level == 1 && info.Data.WTSInfoExLevel1.SessionFlags == WTS_SESSIONSTATE_LOCK as i32
    }
}

fn load(voice: &Voice) -> Result<(), String> {
    let mut loaded = voice.loaded.lock().map_err(|_| "Voice has to be restarted")?;
    if loaded.is_some() {
        return Ok(());
    }
    let (listener, gemma, apps) = thread::scope(|scope| {
        let gemma = scope.spawn(|| Gemma::load(&voice_model::ready()?).ok());
        let apps = scope.spawn(|| unsafe {
            let com = CoInitializeEx(None, COINIT_MULTITHREADED);
            let apps = voice_actions::installed_apps();
            if com.is_ok() {
                CoUninitialize();
            }
            apps
        });
        (Listener::load(), gemma.join().unwrap_or_default(), apps.join().unwrap_or_default())
    });
    *loaded = Some(Loaded { listener: listener?, gemma, apps });
    Ok(())
}

/// What to expect: commands, then names on the page and of apps.
pub(crate) fn phrases<'a>(page: &'a [Thing], apps: &[&'a str], closing: &'a [String]) -> Vec<&'a str> {
    // Whole sentences: without them "add to cart" is heard as "add two cards".
    const COMMANDS: [&str; 23] = [
        "Scroll down", "Go back", "Close this tab", "Open a new tab", "Take a screenshot", "Pause the video", "Mute the sound",
        "Turn it down a little", "Volume fifty", "Minimize this window", "Show numbers", "Delete this text", "Next page",
        "Close the pop-up", "Play the third video", "Click the button", "Search YouTube for", "Open Notepad and type", "Start typing",
        "Find my file", "Today's weather", "Turn off Wi-Fi", "Turn on Bluetooth",
    ];
    // Said often, and not always among the apps.
    const EXPECTED: [&str; 6] = ["Notepad", "WhatsApp", "YouTube", "Gmail", "Reddit", "Flipkart"];
    // On most sites, but not always among the first names on the page. Without them, these are heard as nothing.
    const ON_SITES: [&str; 8] = ["Subscribe", "Comments", "Skip ad", "Accept cookies", "Add to cart", "Sign in", "Log in", "Menu"];
    let mut names = voice_page::likely_names(page, NAMES / 2);
    if !voice_page::playable(page).is_empty() {
        names.extend(["Play the first song", "Click on the first playlist"]);
    }
    if voice_page::is_shop(page) {
        names.extend(["Open cart", "Sort by price low to high", "Click the first product"]);
    }
    names.extend(apps.iter().take(NAMES - names.len()));
    let closing: Vec<&str> = closing.iter().map(String::as_str).collect();
    [&COMMANDS[..], &closing, &EXPECTED, &ON_SITES, &names].concat()
}

type Sense = (Vec<Command>, bool, Option<String>);

/// What was heard and what it asks for. Listens again if that is nothing: the speech model does not know every
/// kind of voice equally well.
pub(crate) fn hear_out(
    listener: &Listener,
    sound: &[f32],
    expected: &[&str],
    mut sense: impl FnMut(&str) -> Sense,
) -> Result<(String, Sense), String> {
    const HIGHER: [f32; 2] = [1.12, 0.89];
    let heard = listener.hear(sound, expected)?;
    let meant = sense(&heard);
    if !meant.0.is_empty() {
        return Ok((heard, meant));
    }
    for higher in HIGHER {
        let again = listener.hear(&in_another_voice(sound, higher), expected)?;
        let meant = sense(&again);
        if !meant.0.is_empty() {
            return Ok((again, meant));
        }
    }
    Ok((heard, meant))
}

/// What was meant, when what was heard makes no sense: by one word, by what is on the page, or by the whole sentence.
pub(crate) fn probably(heard: &str, names: &[String], page: &[Thing]) -> Option<(String, Vec<Command>)> {
    if let Some(found) = guess(heard, names) {
        return Some(found);
    }
    // "Switch to YouTube" is heard as "fish to YouTube".
    let said = words(heard);
    if let Some(name) = said.split_first().filter(|(first, _)| ["fish", "which", "witch", "stitch", "swish", "ditch", "twitch"].contains(&first.as_str())).and_then(|(_, rest)| rest.split_first()).filter(|(to, _)| *to == "to").map(|(_, name)| name.join(" ")) {
        let steps = understand_all(&format!("switch to {name}"), names, Waiting::Nothing);
        if matches!(steps[..], [Command::ToTab(_) | Command::OpenApp(_)]) {
            return Some((format!("Switch to {name}"), steps));
        }
    }
    // "Remove the last seven words" is heard as "it removed last seven words".
    if let ["it", "removed", last @ ..] = &said.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        let meant = format!("Remove {}", last.join(" "));
        let steps = understand_all(&meant, names, Waiting::Nothing);
        if matches!(steps[..], [Command::More(More::Erase { .. })]) {
            return Some((meant, steps));
        }
    }
    let on_page: Vec<String> = page.iter().filter(|t| t.kind != Kind::Text && t.name.split_whitespace().count() <= 4).map(|t| t.name.clone()).collect();
    if let Some(name) = on_screen(heard, &on_page) {
        return Some((name.into(), vec![Command::Press { name: name.to_lowercase(), how: Click::Left, nth: None }]));
    }
    let meant = sentence(heard)?;
    let (steps, _, question) = make_sense(meant, names, Waiting::Nothing, &mut None, page, false);
    (question.is_none() && !steps.is_empty()).then(|| (meant.to_string(), steps))
}

/// The steps, whether they come from the language model, and what to ask before them.
pub(crate) fn make_sense(
    text: &str,
    names: &[String],
    waiting: Waiting,
    gemma: &mut Option<Gemma>,
    page: &[Thing],
    careful: bool,
) -> (Vec<Command>, bool, Option<String>) {
    let rules = understand_all(text, names, waiting);
    if let Some((steps, question)) = voice_page::understand(text, &rules, page, careful).filter(|_| !is_noise(text)) {
        return (steps, false, question);
    }
    if let Some(gemma) = gemma.as_mut().filter(|_| needs_model(text, &rules) && !is_noise(text)) {
        let model = from_model(text, &gemma.ask(text).unwrap_or_default(), names);
        if prefer_model(&rules, &model) {
            return (model, true, None);
        }
    }
    if rules.is_empty() {
        if let Some(search) = question(text) {
            // With voice mode open, somebody else can be asked.
            return (vec![search], false, careful.then(|| format!("Google: {}", text.trim())));
        }
        // "Close browser", cut off: this asks first too.
        if words(text).join(" ") == "close bro" {
            return (vec![Command::CloseApp(voice_daily::BROWSER.into())], true, None);
        }
        if matches!(words(text).join(" ").as_str(), "close it" | "close this" | "close that") {
            let close = if page.is_empty() { Command::Window(WindowAct::Close) } else { Command::Tab(Tab::Close) };
            // As if the model said it: that asks first.
            return (vec![close], true, None);
        }
    }
    (rules, false, None)
}

/// For a question that would open the browser. "Google who is …" asks for the browser itself.
fn short_answer(heard: &str, steps: &[Command]) -> Option<Answer> {
    let [Command::Web { app: None, to: To::Words(question) }] = steps else { return None };
    let wants_browser = words(heard).iter().any(|word| ["google", "search", "look", "browser", "chrome", "web"].contains(&word.as_str()));
    if wants_browser { None } else { voice_answer::answer(question) }
}

fn found_in(heard: &str) -> Option<More> {
    let words = words(heard);
    found(&words.iter().map(String::as_str).filter(|word| !FILLER.contains(word)).collect::<Vec<_>>())
}

fn act(
    app: &AppHandle,
    front: HWND,
    Loaded { listener, gemma, apps }: &mut Loaded,
    sound: &[f32],
    (began, released): (Instant, Instant),
    question: Option<Question>,
    page: &[Thing],
) -> End {
    let careful = app.state::<Voice>().open.load(SeqCst);
    let waiting = voice_touch::waiting(question.as_ref().map(|q| q.asked), voice_numbers::are_shown(), began);
    let names: Vec<String> = apps.iter().map(|a| a.name.clone()).collect();
    let mut passes = 1;
    let closing = voice_actions::likely_to_close(apps, CLOSING);
    let expected = phrases(page, &voice_actions::likely_names(apps, NAMES), &closing);
    let has_files = app.state::<Voice>().has_files();
    let last = app.state::<Voice>().last.lock().map(|last| last.clone()).unwrap_or_default();
    let scrolls = voice_scroll::is_on();
    let sense = |heard: &str| match found_in(heard).filter(|_| has_files) {
        Some(found) => (vec![Command::More(found)], false, None),
        None if scrolls && voice_scroll::hear(heard).is_some() => (voice_scroll::hear(heard).map(|what| Command::More(More::Daily(what))).into_iter().collect(), false, None),
        None if voice_daily::is_again(heard) && !last.is_empty() => (last.clone(), false, None),
        None => make_sense(heard, &names, waiting, gemma, page, careful),
    };
    let (heard, (mut steps, mut by_model, mut ask)) = match hear_out(listener, sound, &expected, sense) {
        Ok(heard) => heard,
        Err(why) => return problem("warning", why),
    };
    // A page that was still loading had nothing in it when the sentence ended.
    let mut loaded = Vec::new();
    if steps.is_empty() && page.is_empty() && !is_noise(&heard) && voice_actions::browser_of(front).is_some() {
        loaded = voice_touch::loaded_page(front);
        (steps, by_model, ask) = make_sense(&heard, &names, waiting, gemma, &loaded, careful);
    }
    let page = if loaded.is_empty() { page } else { &loaded };
    let voice = app.state::<Voice>();
    let about_files = has_files && found_in(&heard).is_some();
    if !about_files && !steps.is_empty() {
        voice.show_files(Vec::new(), 0);
    }
    let understood = released.elapsed();
    if !matches!(steps.first(), None | Some(Command::More(More::Daily(Daily::ScrollPace { .. })))) {
        voice_scroll::stop();
    }
    // After anything else, such as scrolling, they would be in the wrong places.
    if !matches!(steps.first(), None | Some(Command::Pick(_) | Command::MoreNumbers)) {
        voice_numbers::hide();
    }
    let count = steps.len();
    let types = ask.is_none() && steps.last() == Some(&Command::More(More::Typing));
    if types {
        steps.pop();
        if steps.is_empty() {
            return End::Type { back: false };
        }
    }
    if let Some(answer) = short_answer(&heard, &steps) {
        let time = SHOW_ANSWER + READ_LETTER * answer.text.chars().count() as u32;
        crate::log_perf_metric(format!("voice answer understood={}ms finished={}ms", understood.as_millis(), released.elapsed().as_millis()));
        return End::Show(Shown { kind: "answer", icon: None, text: Some(answer.about), value: Some(answer.text) }, time);
    }
    let can_repeat = ask.is_none() && !steps.is_empty() && !steps.iter().any(|step| matches!(step, Command::Answer(_) | Command::Pick(_) | Command::MoreNumbers));
    if can_repeat {
        if let Ok(mut last) = voice.last.lock() {
            last.clone_from(&steps);
        }
    }
    let typed = steps.iter().any(|step| matches!(step, Command::Type(_)));
    // "Open red it" becomes a search for a file, and there is none.
    let nothing = |step: &Command| match step {
        Command::Find(words) => !app.state::<Arc<FileSearch>>().may_have(words),
        // "Switch to Groom": the model takes every name for that of a tab.
        Command::ToTab(_) => by_model,
        _ => false,
    };
    let guessed = (steps.iter().all(nothing) && !is_noise(&heard)).then(|| probably(&heard, &names, page)).flatten();
    let end = if let Some(meant) = ask {
        show(app, voice_touch::did_you_mean(front, &meant, steps))
    } else if let Some((meant, steps)) = guessed {
        show(app, voice_touch::did_you_mean(front, &meant, steps))
    } else if steps.is_empty() {
        if is_noise(&heard) && careful {
            End::Close
        } else if is_noise(&heard) {
            problem("microphone", "I didn’t catch that")
        } else {
            End::Show(Shown { kind: "unsure", text: Some(heard.clone()), ..Default::default() }, SHOW_REST)
        }
    } else {
        let mut again = |on_screen: &[String], step: usize| {
            passes += 1;
            let on_screen: Vec<&str> = on_screen.iter().map(String::as_str).collect();
            let text = listener.hear(sound, &on_screen).ok()?;
            let (mut heard, ..) = make_sense(&text, &names, waiting, gemma, page, careful);
            (heard.len() == count).then(|| heard.swap_remove(step))
        };
        match carry_out(app, front, apps, (steps, by_model), question, &mut again) {
            Ok(Some(Reply::Done(_))) if types => End::Type { back: false },
            Ok(Some(reply)) => show(app, reply),
            Ok(None) => {
                app.state::<Voice>().hide_after.store(false, SeqCst);
                End::Leave
            }
            Err(why) => problem("warning", why),
        }
    };
    // What was typed can be private.
    if let End::Show(Shown { kind: kind @ ("unsure" | "ask" | "problem"), text, .. }, _) = &end {
        if !is_noise(&heard) && !typed {
            let why = if *kind == "unsure" { "unknown" } else { text.as_deref().unwrap_or(kind) };
            let place = voice_actions::program_of(front).map_or("nothing".into(), |(_, name)| name);
            let no_page = if page.is_empty() && voice_actions::browser_of(front).is_some() { ", page not read" } else { "" };
            voice_missed::note(&voice_missed::list(), &heard, &format!("{why}\tin {place}{no_page}"));
        }
    }
    crate::log_perf_metric(format!(
        "voice sound={}ms loud={:.3} words={} understood={}ms steps={count} model={by_model} passes={passes} finished={}ms",
        sound.len() * 1000 / RATE,
        sound.chunks(512).map(microphone::loudness).fold(0.0, f32::max),
        heard.split_whitespace().count(),
        understood.as_millis(),
        released.elapsed().as_millis(),
    ));
    end
}

fn show(app: &AppHandle, reply: Reply) -> End {
    let shown = |kind, icon, text: String, value| Shown { kind, icon: Some(icon), text: Some(text), value };
    match reply {
        Reply::Done(done) => End::Show(shown("done", done.icon, done.text, done.value), SHOW_DONE),
        Reply::Pick(text) => End::Show(shown("done", "numbers", text.into(), None), SHOW_REST),
        Reply::Ask(what, question) => {
            if let Ok(mut open) = app.state::<Voice>().question.lock() {
                *open = Some(question);
            }
            End::Show(shown("ask", "ask", format!("{what}?"), Some("Say “yes”".into())), voice_touch::ANSWER)
        }
        Reply::Nothing => End::Close,
    }
}

/// Nothing came out of the sound.
fn is_noise(heard: &str) -> bool {
    !heard.contains(char::is_alphanumeric)
}

fn status(app: &AppHandle) -> VoiceStatus {
    let voice = app.state::<Voice>();
    VoiceStatus { supported: Listener::is_supported(), taken: voice.taken.load(SeqCst), model: voice_model::status() }
}

fn tell(app: &AppHandle) {
    let _ = app.emit("voice:status", status(app));
}

#[tauri::command]
pub fn get_voice_status(app: AppHandle) -> VoiceStatus {
    status(&app)
}

/// "Try again" in the settings.
#[tauri::command]
pub fn get_voice_model(app: AppHandle) {
    fetch_model(&app);
}

#[tauri::command]
pub fn open_microphone_settings() {
    window_focus::shell_open("ms-settings:privacy-microphone");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_short_press_is_a_tap() {
        let began = Instant::now();
        assert!(is_tap(began, Some(began + Duration::from_millis(349))));
        assert!(!is_tap(began, Some(began + TAP)));
        assert!(!is_tap(began, None), "still held after 10 s");
    }

    #[test]
    fn all_phrases_fit() {
        let apps = ["Word"; 2 * NAMES];
        let closing = vec!["Close Word".to_string(); CLOSING];
        assert!(phrases(&[], &apps, &closing).len() <= 64, "TinyASR leaves out the rest");
    }

    #[test]
    fn what_can_be_meant_for_somebody_else_is_asked_first() {
        let sense = |heard: &str, careful| make_sense(heard, &[], Waiting::Nothing, &mut None, &[], careful);
        let (steps, _, ask) = sense("Who is Narendra Modi?", true);
        assert_eq!((steps.len(), ask.as_deref()), (1, Some("Google: Who is Narendra Modi?")));
        assert_eq!(sense("Who is Narendra Modi?", false).2, None);
        // `by_model` makes it ask.
        assert_eq!(sense("Close it.", false), (vec![Command::Window(WindowAct::Close)], true, None));
        assert_eq!(sense("What is your name, bro?", true).0, []);
    }

    /// Prints what open voice mode makes of each line in `WINDAI_TALK`. Also needs `WINDAI_GEMMA`.
    #[test]
    #[ignore = "a comparison, not a check"]
    fn as_in_voice_mode() {
        let mut gemma = Some(Gemma::load(std::env::var("WINDAI_GEMMA").unwrap().as_ref()).unwrap());
        let apps = ["Google Chrome", "Spotify", "Notepad", "Word", "WhatsApp"].map(String::from);
        let (mut does, mut asks) = (0, 0);
        for heard in std::fs::read_to_string(std::env::var("WINDAI_TALK").unwrap()).unwrap().lines() {
            let (mut steps, by_model, mut ask) = make_sense(heard, &apps, Waiting::Nothing, &mut gemma, &[], true);
            if steps.is_empty() {
                if let Some((meant, guessed)) = probably(heard, &apps, &[]) {
                    (steps, ask) = (guessed, Some(format!("Did you mean {meant}")));
                }
            }
            if !steps.is_empty() {
                *(if ask.is_some() { &mut asks } else { &mut does }) += 1;
                println!("{heard}\n    {ask:?} model {by_model} {steps:?}");
            }
        }
        println!("does {does}, asks {asks}");
    }

    #[test]
    fn a_found_file_is_used_once() {
        let voice = Voice::default();
        assert!(voice.file(0).is_err());
        voice.show_files(vec!["a".into(), "b".into(), "c".into()], 1);
        assert!(voice.has_files());
        assert_eq!(voice.file(0).as_deref(), Ok("b"));
        assert!(!voice.has_files());
        voice.show_files(vec!["a".into(), "b".into()], 1);
        assert_eq!(voice.file(1).as_deref(), Ok("a"));
        voice.show_files(vec!["a".into()], 0);
        assert!(voice.file(4).is_err());
    }

    #[test]
    fn sounds_are_not_words() {
        assert!(["", " ."].into_iter().all(is_noise));
        assert!(!is_noise("Volume 40."));
    }

    #[test]
    fn whoever_runs_this_is_not_locked_out() {
        assert!(!is_locked());
    }
}
