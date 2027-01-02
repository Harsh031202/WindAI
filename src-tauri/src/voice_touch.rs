//! Commands about what is on the screen: finds the thing that was meant, asks where it matters, then acts.

use std::time::{Duration, Instant};

use tauri::AppHandle;
use windows::Win32::Foundation::HWND;

use crate::voice_actions::{bring_forward, browser_of, reach, Done};
use crate::voice_guess::closest;
use crate::voice_match::{MAIN_RESULT, squeeze, Click, Command, Key, Tab, To, Waiting, WindowAct};
use crate::voice_daily::{self, AppAct, Daily};
use crate::voice_more::More;
use crate::voice_numbers as numbers;
use crate::voice_page as page;
use crate::voice_press::{click, focus, key_needs_yes, needs_yes, press_key, type_text, Focus, NO_PASSWORDS};
use crate::voice_screen::{choose, phrases, read, read_text, under, without_doubles, Choice, Kind, Thing};

/// How long "yes" counts.
pub const ANSWER: Duration = Duration::from_secs(8);

/// Something that waits for a "yes".
pub struct Question {
    pub asked: Instant,
    front: isize,
    about: About,
    /// What was asked for after it, and whether the language model understood that: "remove 1 and 2".
    pub then: (Vec<Command>, bool),
}

enum About {
    Click(Thing, Click),
    /// With the mark of what had the cursor.
    Key(Key, Vec<i32>),
    /// Understood by the language model, which can be wrong, or a guess at what was misheard.
    Steps(Vec<Command>),
}

impl Question {
    /// What to do after a "yes", when that is more than a click or a key.
    pub fn into_steps(self, front: HWND) -> Result<Vec<Command>, Self> {
        match self.about {
            About::Steps(steps) if front.0 as isize == self.front => Ok(steps),
            _ => Err(self),
        }
    }
}

/// Asks before `steps` if the first one closes something. `sure`: the rules understood it, and they don't guess.
pub fn ask_before_closing(front: HWND, steps: &[Command], sure: bool) -> Option<Reply> {
    let text = match steps.first()? {
        Command::More(More::ShutDown) => "Shut down the PC".into(),
        Command::More(More::Restart) => "Restart the PC".into(),
        Command::More(More::CloseOtherTabs) => "Close all other tabs".into(),
        Command::More(More::CloseAll) => "Close all windows".into(),
        Command::More(More::Daily(daily)) => asks(daily)?,
        _ if sure => return None,
        Command::More(More::Sleep) => "Put the PC to sleep".into(),
        Command::CloseApp(name) => format!("Close {}", short_name(name)),
        Command::Window(WindowAct::Close) => "Close this window".into(),
        Command::Tab(Tab::Close) => "Close this tab".into(),
        _ => return None,
    };
    Some(ask(About::Steps(steps.to_vec()), text, front))
}

fn asks(daily: &Daily) -> Option<String> {
    Some(match daily {
        Daily::EmptyBin => "Delete everything in the Recycle Bin for good".into(),
        Daily::DeleteFile => "Move what is selected to the Recycle Bin".into(),
        Daily::CloseOthers => "Close all other windows".into(),
        Daily::EmptyCart => "Remove everything from the cart".into(),
        Daily::App(AppAct::Kill, name) => format!("End {} without saving", short_name(name)),
        Daily::LogOut => "Sign out of Windows".into(),
        Daily::Hibernate => "Hibernate the PC".into(),
        Daily::Later { restart, seconds } => {
            format!("{} the PC in {}", if *restart { "Restart" } else { "Shut down" }, crate::voice_more_actions::spoken(*seconds))
        }
        Daily::TabMenu("Closed them", _) => "Close the tabs on the right".into(),
        Daily::Call("leave") => "Leave the call".into(),
        Daily::TaskGone(title) => format!("Delete the task “{title}”"),
        Daily::Combo(keys) if voice_daily::needs_yes(keys) => format!("Press {}", keys.join(" + ")),
        _ => return None,
    })
}

/// Asks whether the sentence `meant` was said, which stands for `steps`.
pub fn did_you_mean(front: HWND, meant: &str, steps: Vec<Command>) -> Reply {
    ask(About::Steps(steps), format!("Did you mean “{}”", short_name(meant)), front)
}

pub enum Reply {
    Done(Done),
    Ask(String, Question),
    /// Numbers are on the screen, and the user has to say one.
    Pick(&'static str),
    Nothing,
}

/// `began` is when the user pressed the keys, so nothing runs out while they speak.
pub fn waiting(asked: Option<Instant>, numbers: bool, began: Instant) -> Waiting {
    if asked.is_some_and(|at| began.saturating_duration_since(at) < ANSWER) {
        Waiting::Yes
    } else if numbers {
        Waiting::Numbers
    } else {
        Waiting::Nothing
    }
}

/// `again` listens once more to the same words, with these names to expect.
/// None: the command is not about the screen.
pub fn run(
    app: &AppHandle,
    front: HWND,
    command: &Command,
    question: Option<Question>,
    again: &mut dyn FnMut(&[String]) -> Option<Command>,
) -> Option<Result<Reply, String>> {
    Some(match command {
        Command::Press { name, how, nth } => press(app, front, name, *how, *nth, again),
        Command::Numbers(true) => show_numbers(app, front),
        // Hidden already, like before every command.
        Command::Numbers(false) => Ok(Reply::Nothing),
        Command::MoreNumbers if numbers::more(app) => Ok(Reply::Pick("Say a number")),
        Command::MoreNumbers => Err("No more numbers".into()),
        Command::Pick(number) => match numbers::pick(*number) {
            Some((front, thing, how)) => still_there(front, &thing).and_then(|thing| ask_or_click(front, thing, how, *number)),
            None => Err(format!("There is no {number}")),
        },
        Command::Answer(true) => answer(front, question?),
        Command::Answer(false) => Ok(Reply::Nothing),
        Command::SearchHere(words) => match reach_search(front) {
            // "Search Kaggle" on a page whose own search does not open can still be searched on the web.
            Err(_) if browser_of(front).is_some() => crate::voice_actions::browse(front, &[], None, To::Words(words.clone())).map(Reply::Done),
            Err(why) => Err(why),
            Ok(()) => search_for(front, words),
        },
        Command::Type(text) => type_text(front, text).map(|()| done("keyboard", "Typed", None)),
        Command::Key(key) => key_or_ask(front, *key),
        Command::ClearText => clear_text(front),
        _ => return None,
    })
}

/// Before a step that follows another one: waits for the menu, page or text field that the last one opened.
/// Gives back what to do instead, when the screen shows a better way.
pub fn get_ready(front: HWND, last: &Command, next: Command) -> Command {
    let wait = |most: u64, there: &mut dyn FnMut() -> bool| {
        let began = Instant::now();
        while !there() && began.elapsed() < Duration::from_millis(most) {
            std::thread::sleep(Duration::from_millis(30));
        }
    };
    match (&next, last) {
        // The page before can look the same, and has to be gone first.
        (Command::Press { name, nth, .. }, Command::Web { to, .. }) => {
            let address = to.address();
            let name = if name == "link" && nth.is_some() && matches!(to, To::Words(_)) { "result" } else { name };
            let (host, path) = address.trim_start_matches("https://").split_once('/').unwrap_or((&address, ""));
            let site = host.trim_start_matches("www.").split('.').next().unwrap_or_default();
            wait(8000, &mut || crate::voice_screen::page_address(front).is_some_and(|now| now.contains(site) && now.contains(path)));
            // Twice in a row: what loads late moves the rest.
            let mut before = false;
            // What is further down is not seen here, and found later.
            wait(if page::is_anywhere(name, *nth) { 2500 } else { 5000 }, &mut || {
                let now = page::is_ready(&page::read(front), name, *nth);
                let stays = before && now;
                before = now;
                std::thread::sleep(Duration::from_millis(250));
                stays
            });
        }
        // The first product is another one once the list is sorted.
        (Command::Press { .. }, Command::Press { name, .. }) if page::is_order(name) => {
            let unsorted = page::titles(front);
            let mut before = Vec::new();
            wait(4000, &mut || {
                std::thread::sleep(Duration::from_millis(250));
                let now = page::titles(front);
                let stays = !now.is_empty() && now != unsorted && now == before;
                before = now;
                stays
            });
        }
        // What the click opened has to be there, or the page before is loaded again.
        (Command::Tab(Tab::Reload), Command::Press { .. }) => {
            let before = crate::voice_screen::page_address(front);
            wait(2500, &mut || crate::voice_screen::page_address(front).is_some_and(|now| Some(&now) != before.as_ref()));
        }
        (Command::Press { name, nth, .. }, _) => {
            // WhatsApp takes long to begin.
            wait(if matches!(last, Command::ToTab(_)) { 6000 } else { 1500 }, &mut || {
                let listed = read(front);
                choose(&listed, name, *nth) != Choice::Nothing || page::is_ready(&listed, name, *nth)
            });
        }
        (Command::Type(_), _) => wait(1500, &mut || !matches!(focus().0, Focus::Control { .. } | Focus::Unknown)),
        // "Click File and save this": the open menu swallows Ctrl+S, but it has a "Save" itself.
        (Command::Key(key), Command::Press { .. }) => {
            if let Some(name) = in_menus(*key) {
                let mut found = false;
                wait(500, &mut || {
                    found = read(front).iter().any(|t| t.kind == Kind::Item && squeeze(&t.name) == squeeze(name));
                    found
                });
                if found {
                    return Command::Press { name: name.into(), how: Click::Left, nth: None };
                }
            }
        }
        _ => {}
    }
    next
}

/// "Click File and Save as": two things, unless one is called that.
pub fn parts(front: HWND, command: Command) -> Vec<Command> {
    if let Command::Press { name, how: Click::Left, nth: None } = &command {
        if let Some((first, second)) = name.split_once(" and ") {
            let listed = read(front);
            let is_there = |name: &str| choose(&listed, name, None) != Choice::Nothing;
            if !is_there(name) && is_there(first) {
                let press = |name: &str| Command::Press { name: name.into(), how: Click::Left, nth: None };
                return vec![press(first), press(second)];
            }
        }
    }
    vec![command]
}

fn in_menus(key: Key) -> Option<&'static str> {
    Some(match key {
        Key::Save => "Save",
        Key::Copy => "Copy",
        Key::Cut => "Cut",
        Key::Paste => "Paste",
        Key::Undo => "Undo",
        Key::Redo => "Redo",
        Key::SelectAll => "Select all",
        _ => return None,
    })
}

/// With the search field of the app or website that is in front.
pub fn search_in(front: HWND, words: &str) -> Result<Reply, String> {
    reach_search(front)?;
    search_for(front, words)
}

/// The cursor has to be in the search field.
fn search_for(front: HWND, words: &str) -> Result<Reply, String> {
    // What was searched before goes.
    press_key(front, Key::SelectAll)?;
    type_text(front, words)?;
    if let Reply::Ask(what, question) = key_or_ask(front, Key::Enter)? {
        return Ok(Reply::Ask(what, question));
    }
    Ok(done("search", "Searching", Some(short_name(words))))
}

/// Puts the cursor there.
pub fn reach_search(front: HWND) -> Result<(), String> {
    reach(front)?;
    let is_browser = browser_of(front).is_some();
    let (began, mut covered) = (Instant::now(), false);
    let field = loop {
        let on_page = page::read(front);
        if let Some(thing) = page::search_field(&on_page) {
            // A list or menu that is still open goes away with Escape.
            if !covered && under(thing).is_err() {
                covered = true;
                press_key(front, Key::Escape)?;
                std::thread::sleep(Duration::from_millis(200));
                continue;
            }
            break thing.clone();
        }
        // The address bar searches as well, but not here.
        let things = if is_browser { on_page } else { read(front) };
        let called = |t: &&Thing| t.name.to_lowercase().contains("search");
        let field = things.iter().filter(called).find(|t| t.kind == Kind::Field);
        let button = || things.iter().filter(called).find(|t| t.kind == Kind::Button);
        if let Some(thing) = field.or_else(button) {
            break thing.clone();
        }
        if began.elapsed() > Duration::from_secs(4) {
            return Err("No search field here".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    under(&field)?;
    click(front, &field, Click::Left)?;
    let began = Instant::now();
    while !matches!(focus().0, Focus::Text { searches: true }) {
        if began.elapsed() > Duration::from_millis(1500) {
            return Err("Could not reach the search field".into());
        }
        std::thread::sleep(Duration::from_millis(30));
    }
    Ok(())
}

fn done(icon: &'static str, text: &str, value: Option<String>) -> Reply {
    Reply::Done(Done { icon, text: text.into(), value })
}

fn ask(about: About, text: String, front: HWND) -> Reply {
    Reply::Ask(text, Question { asked: Instant::now(), front: front.0 as isize, about, then: Default::default() })
}

/// Everything in the window. A website that is still loading has nothing in it yet, so that waits a little.
fn loaded(front: HWND) -> Vec<Thing> {
    let began = Instant::now();
    loop {
        let things = read(front);
        let is_empty = browser_of(front).is_some() && page::only_page(front, things.clone()).is_empty();
        if !is_empty || began.elapsed() > Duration::from_secs(2) {
            return things;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

/// Without the browser around it.
pub fn loaded_page(front: HWND) -> Vec<Thing> {
    page::only_page(front, loaded(front))
}

fn press(
    app: &AppHandle,
    front: HWND,
    name: &str,
    how: Click,
    nth: Option<u8>,
    again: &mut dyn FnMut(&[String]) -> Option<Command>,
) -> Result<Reply, String> {
    reach(front)?;
    let began = Instant::now();
    let listed = loaded(front);
    let name = in_results(front, name, nth);
    let log = |way: &str| {
        crate::log_perf_metric(format!("voice click by={way} things={} found={}ms", listed.len(), began.elapsed().as_millis()));
    };
    // Tabs are around the page, not in it.
    if browser_of(front).is_some() && name != "tab" {
        let on_page = page::only_page(front, listed.clone());
        let mut choice = page::choose(&on_page, name, nth);
        if page::is_anywhere(name, nth) {
            log("anywhere");
            return press_anywhere(front, &on_page, name, how, nth);
        }
        if choice == Choice::Nothing {
            choice = choose(&on_page, name, nth);
        }
        if choice != Choice::Nothing {
            log("page");
            return pick_or_click(app, front, &on_page, choice, how);
        }
    }
    let mut choice = choose(&listed, name, nth);
    if choice != Choice::Nothing {
        log("list");
        return pick_or_click(app, front, &listed, choice, how);
    }
    let lines = read_text(front);
    let seen = phrases(&lines);
    choice = choose(&seen, name, nth);
    if choice != Choice::Nothing {
        log("text");
        return pick_or_click(app, front, &seen, choice, how);
    }
    // Perhaps the name was misheard, and the speech model knows it when it is expected.
    let short = |name: &String| !name.is_empty() && name.split_whitespace().count() <= 4;
    let mut names: Vec<String> = listed.iter().map(|t| t.name.clone()).filter(short).collect();
    names.extend(lines.iter().map(|words| line(words).name).filter(short));
    names.dedup();
    names.truncate(40);
    if let Some(Command::Press { name, how, nth }) = again(&names) {
        for things in [&listed, &seen] {
            choice = choose(things, &name, nth);
            if choice != Choice::Nothing {
                log("second listening");
                return pick_or_click(app, front, things, choice, how);
            }
        }
    }
    // "The fourth word" of a list of products
    if nth.is_some() && !name.contains(' ') && browser_of(front).is_some() {
        let on_page = page::only_page(front, listed.clone());
        if let Choice::One(i) = page::choose(&on_page, "product", nth) {
            log("guess");
            let text = format!("Did you mean “{}”", short_name(&on_page[i].name));
            return Ok(ask(About::Click(on_page[i].clone(), how), text, front));
        }
    }
    if let Some(thing) = nearly(&listed, &lines, name).filter(|_| nth.is_none()) {
        // The question has to name what the click would really do.
        if under(&thing).is_ok_and(|below| !needs_yes(&below.unwrap_or_default())) {
            log("guess");
            let text = format!("Did you mean “{}”", short_name(if needs_yes(thing.full_name()) { thing.full_name() } else { &thing.name }));
            return Ok(ask(About::Click(thing, how), text, front));
        }
    }
    log("nothing");
    // "Click on Flipkart", which is not on this page.
    if nth.is_none() && crate::voice_match::page_of(name).is_some() {
        return Ok(ask(About::Steps(vec![Command::ToTab(name.into())]), format!("Open {}", short_name(name)), front));
    }
    Err(if nth.is_some() { "There aren't that many".into() } else { format!("“{}” isn't here", short_name(name)) })
}

/// The first link on a page of search results is a result, and not the "Google" at the top.
fn in_results<'a>(front: HWND, name: &'a str, nth: Option<u8>) -> &'a str {
    let is_link = name == "link" && nth.is_some();
    let searched = || crate::voice_screen::page_address(front).is_some_and(|address| page::searched(&address).is_some());
    if is_link && browser_of(front).is_some() && searched() { "result" } else { name }
}

/// A cart, the third product or a way to sort: also where the page is not scrolled to, or in a list that is closed.
fn press_anywhere(front: HWND, on_page: &[Thing], name: &str, how: Click, nth: Option<u8>) -> Result<Reply, String> {
    if name == MAIN_RESULT {
        let searched = crate::voice_screen::page_address(front).and_then(|address| page::searched(&address)).unwrap_or_default();
        let thing = crate::voice_screen::scroll_to(front, false, |page| page::main_result(page, &searched)).ok_or("No results here")?;
        return ask_or_click(front, thing, how, 0);
    }
    let seen = |things: &[Thing], name: &str| match page::choose(things, name, nth) {
        Choice::One(i) => Some(things[i].clone()),
        _ => None,
    };
    if let Some(thing) = seen(on_page, name) {
        return ask_or_click(front, thing, how, 0);
    }
    let list = if page::is_order(name) { seen(on_page, page::SORT_BY) } else { None };
    if list.is_none() {
        if let Some(thing) = page::elsewhere(front, name, nth) {
            return ask_or_click(front, thing, how, 0);
        }
    }
    let missing = || if nth.is_some() { "There aren't that many".into() } else { format!("“{}” isn't here", short_name(name)) };
    if !page::is_order(name) {
        return Err(missing());
    }
    let list = list.or_else(|| page::elsewhere(front, page::SORT_BY, None)).ok_or("Can't find how to sort here")?;
    // Twice: a page that is still loading ignores the first click.
    for _ in 0..2 {
        under(&list)?;
        let before = read(front);
        click(front, &list, Click::Left)?;
        let began = Instant::now();
        while began.elapsed() < Duration::from_millis(1500) {
            std::thread::sleep(Duration::from_millis(50));
            // An open list can be a window of its own, above the page.
            let now = read(front);
            if let Some(thing) = seen(&now, name).or_else(|| page::in_list(&now, &before, name).cloned()) {
                return ask_or_click(front, thing, how, 0);
            }
        }
        press_key(front, Key::Escape)?;
    }
    Err(missing())
}

/// The one thing whose name is closest to what was heard.
fn nearly(listed: &[Thing], lines: &[Vec<Thing>], name: &str) -> Option<Thing> {
    let mut all = listed.to_vec();
    all.extend(lines.iter().map(|words| line(words)));
    let names: Vec<String> = all.iter().map(|thing| thing.name.clone()).collect();
    if let Some(close) = closest(name, &names) {
        return match choose(&all, close, None) {
            Choice::One(i) => Some(all[i].clone()),
            _ => None,
        };
    }
    let part = crate::voice_guess::part_of(name, &names)?;
    all.into_iter().find(|thing| thing.name == part)
}

/// The words of a line as one thing.
fn line(words: &[Thing]) -> Thing {
    let mut whole = words[0].clone();
    for word in &words[1..] {
        whole.name = format!("{} {}", whole.name, word.name);
        whole.at.top = whole.at.top.min(word.at.top);
        whole.at.right = whole.at.right.max(word.at.right);
        whole.at.bottom = whole.at.bottom.max(word.at.bottom);
    }
    whole
}

fn pick_or_click(app: &AppHandle, front: HWND, things: &[Thing], choice: Choice, how: Click) -> Result<Reply, String> {
    match choice {
        Choice::One(i) => ask_or_click(front, things[i].clone(), how, 0),
        Choice::Several(found) => {
            let found = found.into_iter().map(|i| things[i].clone()).collect();
            put_numbers(app, front, found, how, "Which one?")
        }
        Choice::Nothing => Ok(Reply::Nothing),
    }
}

/// `number` stands in for the name of a thing that has none.
fn ask_or_click(front: HWND, thing: Thing, how: Click, number: u8) -> Result<Reply, String> {
    // A right click only opens a menu.
    let pressed = under(&thing)?.unwrap_or_default();
    if how != Click::Right && (needs_yes(thing.full_name()) || needs_yes(&pressed)) {
        let name = short_name(if needs_yes(thing.full_name()) { thing.full_name() } else { &pressed });
        return Ok(ask(About::Click(thing, how), name, front));
    }
    click(front, &thing, how)?;
    let name = if thing.name.is_empty() { number.to_string() } else { short_name(&thing.name) };
    Ok(done("click", "Clicked", Some(name)))
}

fn short_name(name: &str) -> String {
    const MOST: usize = 32;
    if name.chars().count() <= MOST {
        return name.into();
    }
    let start: String = name.chars().take(MOST - 1).collect();
    format!("{}…", start.trim_end())
}

fn show_numbers(app: &AppHandle, front: HWND) -> Result<Reply, String> {
    reach(front)?;
    let mut things: Vec<Thing> = read(front).into_iter().filter(|t| t.kind != Kind::Text).collect();
    // An app that hides what is in it: at least everything with a text.
    if things.len() < 10 {
        things.extend(read_text(front).iter().map(|words| line(words)));
    }
    let things = without_doubles(things);
    if things.is_empty() {
        return Err("Nothing to click here".into());
    }
    put_numbers(app, front, things, Click::Left, "Say a number")
}

fn put_numbers(app: &AppHandle, front: HWND, things: Vec<Thing>, how: Click, text: &'static str) -> Result<Reply, String> {
    if numbers::show(app, front, things, how) { Ok(Reply::Pick(text)) } else { Err("Could not show the numbers".into()) }
}

fn answer(front: HWND, question: Question) -> Result<Reply, String> {
    let asked_in = HWND(question.front as *mut _);
    if front != asked_in {
        return Err("That window changed".into());
    }
    match question.about {
        About::Click(thing, how) => {
            let thing = still_there(front, &thing)?;
            under(&thing)?;
            click(front, &thing, how)?;
            Ok(done("click", "Clicked", Some(short_name(&thing.name))))
        }
        // With another file selected in the meantime, "delete" would be about that one.
        About::Key(_, id) if focus().1 != id => Err("That has changed".into()),
        About::Key(key, _) => press_key(front, key).map(|()| done("keyboard", key_name(key), None)),
        About::Steps(_) => Err("That window changed".into()),
    }
}

/// Seconds have gone by, so the page may have moved under the place we remember.
fn still_there(front: HWND, thing: &Thing) -> Result<Thing, String> {
    let now = same_thing(&read(front), thing);
    let now = if now.is_none() && thing.kind == Kind::Text {
        let lines = read_text(front);
        let whole: Vec<Thing> = lines.iter().map(|words| line(words)).collect();
        if thing.line.is_empty() { same_thing(&whole, thing) } else { same_thing(&phrases(&lines), thing) }
    } else {
        now
    };
    now.ok_or_else(|| "That has changed".into())
}

/// By Windows' mark. What the text reader found has none: then at the same place, or the only one with its name.
fn same_thing(things: &[Thing], thing: &Thing) -> Option<Thing> {
    let alike = |t: &&Thing| t.kind == thing.kind && t.name == thing.name && t.line == thing.line && t.id == thing.id;
    let same: Vec<&Thing> = things.iter().filter(alike).collect();
    if !thing.id.is_empty() {
        return same.first().map(|t| (*t).clone());
    }
    // A list that moved by a row has another "Delete" at the same place.
    if same.len() > 1 && needs_yes(thing.full_name()) {
        return None;
    }
    let ((x, y), near) = (thing.middle(), 6);
    let at_place = same.iter().find(|t| (t.middle().0 - x).abs() <= near && (t.middle().1 - y).abs() <= near);
    let only = (same.len() == 1 && !thing.name.is_empty()).then(|| same.first()).flatten();
    at_place.or(only).map(|t| (*t).clone())
}

/// Only text: in a list of files the same keys would delete all of them.
fn clear_text(front: HWND) -> Result<Reply, String> {
    reach(front)?;
    bring_forward(front)?;
    if !matches!(focus().0, Focus::Text { .. }) {
        return Err("Click into the text first".into());
    }
    press_key(front, Key::SelectAll)?;
    press_key(front, Key::Delete)?;
    Ok(done("keyboard", "Cleared", None))
}

fn key_or_ask(front: HWND, key: Key) -> Result<Reply, String> {
    reach(front)?;
    if matches!(key, Key::Enter | Key::Space | Key::Delete | Key::Paste) {
        bring_forward(front)?;
        let (focus, id) = focus();
        if focus == Focus::Password && matches!(key, Key::Space | Key::Paste) {
            return Err(NO_PASSWORDS.into());
        }
        if key_needs_yes(key, &focus) {
            return Ok(ask(About::Key(key, id), key_name(key).into(), front));
        }
    }
    press_key(front, key).map(|()| done("keyboard", key_name(key), None))
}

fn key_name(key: Key) -> &'static str {
    match key {
        Key::Enter => "Enter",
        Key::Escape => "Escape",
        Key::Tab => "Tab",
        Key::Space => "Space",
        Key::Backspace => "Backspace",
        Key::Delete => "Delete",
        Key::Up => "Up",
        Key::Down => "Down",
        Key::Left => "Left",
        Key::Right => "Right",
        Key::SelectAll => "Selected all",
        Key::Copy => "Copied",
        Key::Cut => "Cut",
        Key::Paste => "Pasted",
        Key::Undo => "Undone",
        Key::Redo => "Redone",
        Key::Save => "Saving",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Foundation::RECT;

    #[test]
    fn yes_counts_for_eight_seconds() {
        let began = Instant::now() + Duration::from_secs(60);
        let ago = |seconds| Some(began - Duration::from_secs(seconds));
        assert_eq!(waiting(ago(7), false, began), Waiting::Yes);
        assert_eq!(waiting(ago(7), true, began), Waiting::Yes);
        assert_eq!(waiting(ago(9), false, began), Waiting::Nothing);
        assert_eq!(waiting(ago(9), true, began), Waiting::Numbers);
        assert_eq!(waiting(None, false, began), Waiting::Nothing);
    }

    #[test]
    fn a_thing_is_found_again_only_when_it_is_certain() {
        let thing = |name: &str, top| Thing {
            name: name.into(),
            kind: Kind::Button,
            at: RECT { left: 0, top, right: 50, bottom: top + 20 },
            heading: false,
            id: Vec::new(),
            line: String::new(),
        };
        let open = thing("Open", 100);
        let send = thing("Send", 100);
        // Still there, or scrolled.
        assert_eq!(same_thing(&[thing("Open", 102), thing("Open", 300)], &open), Some(thing("Open", 102)));
        // Not if it deletes, because the list may have moved by a row.
        assert_eq!(same_thing(&[thing("Send", 102), thing("Send", 300)], &send), None);
        let marked = |top, id| Thing { id: vec![id], ..thing("Send", top) };
        assert_eq!(same_thing(&[marked(100, 2), marked(130, 1)], &marked(100, 1)), Some(marked(130, 1)));
        assert_eq!(same_thing(&[marked(100, 2)], &marked(100, 1)), None);
        assert_eq!(same_thing(&[thing("Save", 100), thing("Send", 40)], &send), Some(thing("Send", 40)));
        // Two others with the name, something else at the place, or an icon that moved.
        assert_eq!(same_thing(&[thing("Open", 40), thing("Open", 300)], &open), None);
        assert_eq!(same_thing(&[thing("Delete", 100)], &send), None);
        assert_eq!(same_thing(&[thing("", 40)], &thing("", 100)), None);
    }

    #[test]
    fn closing_waits_for_a_yes_and_then_goes_on() {
        let (front, other) = (HWND(1 as _), HWND(2 as _));
        let steps = [Command::CloseApp("Word".into()), Command::OpenApp("Excel".into())];
        let asked = || match ask_before_closing(front, &steps, false) {
            Some(Reply::Ask(text, question)) => (text, question),
            _ => panic!(),
        };
        assert_eq!(asked().0, "Close Word");
        assert_eq!(asked().1.into_steps(front).ok().unwrap(), steps);
        assert!(asked().1.into_steps(other).is_err(), "another window is in front");
        assert!(ask_before_closing(front, &steps[1..], false).is_none());
        assert!(ask_before_closing(front, &steps, true).is_none());
        for off in [More::ShutDown, More::Restart, More::CloseOtherTabs, More::CloseAll] {
            assert!(ask_before_closing(front, &[Command::More(off)], true).is_some(), "always asks");
        }
    }

    #[test]
    fn a_guess_waits_for_a_yes() {
        let front = HWND(1 as _);
        let steps = vec![Command::CloseApp("Spotify".into())];
        let Reply::Ask(text, question) = did_you_mean(front, "Close Spotify", steps.clone()) else { panic!() };
        assert_eq!(text, "Did you mean “Close Spotify”");
        assert_eq!(question.into_steps(front).ok().unwrap(), steps);
    }

    #[test]
    fn the_nearest_thing_is_a_real_one() {
        let thing = |name: &str, kind, top| Thing {
            name: name.into(),
            kind,
            at: RECT { left: 0, top, right: 50, bottom: top + 20 },
            heading: false,
            id: Vec::new(),
            line: String::new(),
        };
        let listed = [thing("Subscribe", Kind::Button, 0), thing("Settings", Kind::Button, 30), thing("Reply", Kind::Button, 60), thing("Reply", Kind::Link, 90)];
        let lines = [vec![thing("Learn", Kind::Text, 120), thing("more", Kind::Text, 120)]];
        assert_eq!(nearly(&listed, &lines, "subs crab").unwrap().name, "Subscribe");
        assert_eq!(nearly(&listed, &lines, "lorn more").unwrap().name, "Learn more");
        assert_eq!(nearly(&listed, &lines, "replay"), None, "there are two");
        assert_eq!(nearly(&listed, &lines, "banana"), None);
    }

    #[test]
    fn long_names_are_cut() {
        assert_eq!(short_name("Send"), "Send");
        assert_eq!(short_name(&"ä".repeat(40)).chars().count(), 32);
    }

    /// Does what `heard` asks for on a website, and says what was clicked.
    fn say(window: HWND, heard: &str) -> Result<String, String> {
        let page = page::only_page(window, loaded(window));
        let rules = crate::voice_match::understand_all(heard, &[], Waiting::Nothing);
        run_all(window, page::understand(heard, &rules, &page, false).map_or(rules, |(steps, _)| steps))
    }

    fn run_all(window: HWND, steps: Vec<Command>) -> Result<String, String> {
        let (mut did, mut last) = (Vec::new(), None);
        for mut step in steps {
            if let Some(last) = &last {
                step = get_ready(window, last, step);
            }
            let searched = match &step {
                Command::Web { to: to @ To::Words(_), .. } => Some(to.clone()),
                Command::Search(words) => Some(To::Words(words.clone())),
                _ => None,
            };
            if let (Some(to), Ok(profile)) = (searched, std::env::var("WINDAI_PROFILE")) {
                // What `browse` does, in the browser that is there for tests.
                let exe = browser_of(window).unwrap();
                std::process::Command::new(exe).arg(format!("--user-data-dir={profile}")).arg(to.address()).spawn().unwrap();
                std::thread::sleep(Duration::from_millis(1500));
                did.push("searched".into());
            } else if let Command::More(More::Daily(what)) = &step {
                did.push(crate::voice_daily_actions::on_pc(window, &[], what.clone())?.text);
            } else if let Command::OpenApp(_) = &step {
                bring_forward(window)?;
            } else if let Command::CloseApp(_) = &step {
                crate::voice_actions::close(window)?;
                did.push("closed".into());
            } else if let Command::Web { to: To::Page(address), .. } = &step {
                did.push(format!("searched here {}", crate::voice_actions::search_open_site(window, address)?));
            } else if step == Command::More(More::ClearSearch) {
                crate::voice_more_actions::clear_search(window)?;
            } else if let Command::More(More::Erase { words, times }) = &step {
                crate::voice_more_actions::erase(window, *words, *times)?;
            } else if let Command::SearchHere(words) = &step {
                search_in(window, words)?;
            } else if let Command::Type(text) = &step {
                type_text(window, text)?;
            } else if matches!(step, Command::Scroll(to) if crate::voice_daily_actions::scroll_page(window, to)) {
                did.push("scrolled".into());
            } else if let Some(keys) = crate::voice_actions::keys_for(&step) {
                crate::voice_actions::send(window, keys, true)?;
            } else if let Command::Press { name, how, nth } = &step {
                let things = page::read(window);
                let name = in_results(window, name, *nth);
                let reply = if page::is_anywhere(name, *nth) {
                    press_anywhere(window, &things, name, *how, *nth)?
                } else {
                    match page::choose(&things, name, *nth) {
                        Choice::One(i) => ask_or_click(window, things[i].clone(), *how, 0)?,
                        Choice::Nothing => return Err(format!("no {name}")),
                        Choice::Several(all) => return Err(format!("{} times {name}", all.len())),
                    }
                };
                match reply {
                    Reply::Done(done) => did.extend(done.value),
                    Reply::Ask(what, _) => return Err(format!("asks {what}")),
                    _ => {}
                }
            } else {
                return Err(format!("{step:?}"));
            }
            last = Some(step);
        }
        Ok(did.join(", then "))
    }

    /// Needs `WINDAI_WINDOW`, part of a browser window's title, and `WINDAI_DO` such as "search white holes|press talk|say open cart". Prints the title after each.
    #[test]
    #[ignore = "takes the mouse and the keyboard"]
    fn on_a_real_website() {
        use windows::Win32::UI::WindowsAndMessaging::{GetTopWindow, GetWindow, GW_HWNDNEXT};
        crate::voice_screen::stand_in::get_ready();
        let title = |window| crate::window_focus::get_window_text(window);
        let mut window = unsafe { GetTopWindow(None).unwrap() };
        while !title(window).contains(&std::env::var("WINDAI_WINDOW").unwrap()) || std::env::var("WINDAI_PROCESS").is_ok_and(|id| id != unsafe { crate::voice_actions::process_of(window) }.to_string()) {
            window = unsafe { GetWindow(window, GW_HWNDNEXT).unwrap() };
        }
        bring_forward(window).unwrap();
        for step in std::env::var("WINDAI_DO").unwrap().split('|') {
            let began = Instant::now();
            let (what, name) = step.split_once(' ').unwrap();
            let did = if what == "search" {
                search_in(window, name).map(|_| String::new())
            } else if what == "say" {
                say(window, name)
            } else {
                let on_page = page::read(window);
                let (nth, name) = name.split_once(' ').and_then(|(nth, rest)| Some((Some(crate::voice_match::ordinal(nth)?), rest))).unwrap_or((None, name));
                match page::choose(&on_page, name, nth) {
                    Choice::One(i) => under(&on_page[i]).and_then(|_| click(window, &on_page[i], Click::Left)).map(|()| on_page[i].name.clone()),
                    other => Err(format!("{other:?}")),
                }
            };
            let took = began.elapsed().as_millis();
            std::thread::sleep(Duration::from_secs(if what == "say" && took < 400 { 2 } else { 4 }));
            let over = unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
            let over = if over == window { String::new() } else { format!(" BEHIND {:?} {}", title(over), unsafe { crate::wifi::class_of(over) }) };
            let scrolled = crate::voice_daily_actions::scrollable(window).map(|it| unsafe { it.CurrentVerticalScrollPercent() }.unwrap_or(-9.0).round());
            println!("{step}: {did:?} in {took} ms, at {scrolled:?} %, now {:?} {:?}{over}", title(window), crate::voice_screen::page_address(window));
        }
    }

    /// From the spoken words to what the browser does. Needs `WINDAI_GEMMA`, `WINDAI_WINDOW`, part of the title of a browser window that is there
    /// for tests, `WINDAI_PROFILE`, its folder, and `WINDAI_TYPING`, a folder with what is said (16 kHz, mono, 16 bit), in order.
    #[test]
    #[ignore = "takes the mouse and the keyboard"]
    fn a_visit_by_voice() {
        use windows::Win32::UI::WindowsAndMessaging::{GetTopWindow, GetWindow, IsWindow, GW_HWNDNEXT};
        crate::voice_screen::stand_in::get_ready();
        let title = |window| crate::window_focus::get_window_text(window);
        let mut window = unsafe { GetTopWindow(None).unwrap() };
        while !title(window).contains(&std::env::var("WINDAI_WINDOW").unwrap()) || std::env::var("WINDAI_PROCESS").is_ok_and(|id| id != unsafe { crate::voice_actions::process_of(window) }.to_string()) {
            window = unsafe { GetWindow(window, GW_HWNDNEXT).unwrap() };
        }
        bring_forward(window).unwrap();
        let listener = crate::listen::Listener::load().unwrap();
        let mut gemma = Some(crate::gemma::Gemma::load(std::env::var("WINDAI_GEMMA").unwrap().as_ref()).unwrap());
        let mut files: Vec<_> = std::fs::read_dir(std::env::var("WINDAI_TYPING").unwrap()).unwrap().flatten().map(|f| f.path()).collect();
        files.retain(|file| file.extension().is_some_and(|e| e == "wav"));
        files.sort();
        for file in files {
            let bytes = std::fs::read(&file).unwrap();
            let start = bytes.windows(4).position(|w| w == b"data").unwrap() + 8;
            let sound: Vec<f32> = bytes[start..].chunks_exact(2).map(|s| i16::from_le_bytes([s[0], s[1]]) as f32 / 32768.0).collect();
            let page = loaded_page(window);
            let names = ["Google Chrome".to_string()];
            let closing = ["Close Chrome".to_string()];
            let expected = crate::voice::phrases(&page, &["Google Chrome"], &closing);
            let sense = |heard: &str| crate::voice::make_sense(heard, &names, Waiting::Nothing, &mut gemma, &page, true);
            let (heard, (steps, _, question)) = crate::voice::hear_out(&listener, &sound, &expected, sense).unwrap();
            let did = run_all(window, steps.clone());
            std::thread::sleep(Duration::from_secs(3));
            let now = if unsafe { IsWindow(Some(window)) }.as_bool() { format!("{:?} {:?}", title(window), crate::voice_screen::page_address(window)) } else { "no window".into() };
            println!("{heard:?} {steps:?} {question:?}\n    {did:?}, now {now}");
        }
    }

    #[test]
    #[ignore = "takes the mouse and the keyboard"]
    fn steps_wait_for_what_the_last_one_opened() {
        let it = crate::voice_screen::stand_in::StandIn::open(&[]);
        let left = |name: &str| Command::Press { name: name.into(), how: Click::Left, nth: None };
        let press = |command: &Command| {
            let Command::Press { name, how, nth } = command else { panic!("{command:?}") };
            let things = read(it.window);
            let Choice::One(i) = choose(&things, name, *nth) else { panic!("{name}") };
            click(it.window, &things[i], *how).unwrap();
        };
        assert_eq!(parts(it.window, left("file and save as")), [left("file"), left("save as")]);
        assert_eq!(parts(it.window, left("remember me")), [left("remember me")]);

        // Only the Save in the open menu will do, not the button and not Ctrl+S.
        press(&left("file"));
        assert_eq!(get_ready(it.window, &left("file"), Command::Key(Key::Save)), left("Save"));
        let things = read(it.window);
        let item = things.iter().find(|t| t.kind == Kind::Item && t.name == "Save").unwrap();
        click(it.window, item, Click::Left).unwrap();
        it.wait_for("click menu Save");
        assert_eq!(get_ready(it.window, &left("file"), Command::Key(Key::Save)), Command::Key(Key::Save));

        assert!(matches!(search_in(it.window, "lofi beats"), Ok(Reply::Done(_))));
        it.wait_for("text Search lofi beats");
        it.wait_for("key Search Return");
    }
}
