//! "Did you mean …?" for a sentence that came to nothing because something in it was misheard.

use crate::voice_match::{distance, squeeze, understand_all, words, Command, Waiting, FILLER, MEANINGS};

/// 0 is the same, 1 has nothing in common.
const CLOSE: f32 = 0.4;
/// For several words that were one: any three make something.
const CLOSE_TOGETHER: f32 = 0.29;
/// The same for the name of an app or website, which has to come after a verb.
const CLOSE_NAME: f32 = 0.35;
/// For "click", "type" and "search", because everything fits after those.
const CLOSE_BEFORE_ANYTHING: f32 = 0.25;
/// Another guess has to be this much further off, else neither is asked for.
const CLEARLY: f32 = 0.08;
/// Shorter words are close to too many others.
const SHORTEST: usize = 4;
/// Nobody says more in one command that has only one word wrong.
const LONGEST: usize = 12;

/// Besides those in `MEANINGS`.
const VERBS: &str = "open find search type click press select copy paste undo redo save delete remove erase clear everything numbers left right";

/// As the question shows them. The speech model hears most as other words: "red it".
const SITES: [&str; 55] = [
    "YouTube", "YouTube Music", "Gmail", "Google", "Google Maps", "Google Drive", "Google Docs", "Google Translate", "GitHub", "Reddit",
    "Wikipedia", "Amazon", "Flipkart", "Twitter", "Instagram", "Facebook", "LinkedIn", "Netflix", "Twitch", "ChatGPT", "WhatsApp",
    "Hotstar", "Prime Video", "Zomato", "Swiggy", "Blinkit", "Zepto", "Myntra", "Meesho", "Nykaa", "Stack Overflow", "Google Calendar",
    "Google Photos", "Google Meet", "Google Sheets", "Google Slides", "Play Store", "Pinterest", "Quora", "Canva", "Notion", "Telegram", "Snapchat",
    "Outlook", "Cricbuzz", "LeetCode", "Udemy", "Coursera", "Duolingo", "Perplexity", "Gemini", "BookMyShow", "MakeMyTrip", "SoundCloud", "Kaggle",
];

/// The sentence that was probably meant, and what it asks for. None unless one guess is clearly the best.
pub fn guess(heard: &str, apps: &[String]) -> Option<(String, Vec<Command>)> {
    let said: Vec<&str> = heard.split_whitespace().map(|word| word.trim_matches(|c: char| !c.is_alphanumeric())).collect();
    if said.len() > LONGEST {
        return None;
    }
    let verbs = MEANINGS.iter().filter(|(meaning, _)| !meaning.is_empty()).flat_map(|(_, words)| words.split(' ')).chain(VERBS.split(' '));
    // "Chrome" is enough for Google Chrome.
    let names = apps.iter().flat_map(|app| std::iter::once(app.as_str()).chain(app.split_whitespace())).chain(SITES);
    let known: Vec<(&str, String)> =
        verbs.chain(names).map(|name| (name, squeeze(name))).filter(|(_, short)| short.chars().count() >= SHORTEST).collect();
    let is_known = |word: &str| {
        let word = word.to_lowercase();
        words(&word).is_empty() || crate::voice_match::ordinal(&word).is_some() || FILLER.contains(&word.as_str()) || MEANINGS.iter().any(|(_, all)| all.split(' ').any(|w| w == word)) || known.iter().any(|(_, name)| *name == word)
    };

    let mut close = Vec::new();
    for from in 0..said.len() {
        for to in from + 1..=said.len().min(from + 3) {
            // What it knows was heard right, but "red it" has one of those in it.
            if said[from..to].iter().all(|word| is_known(word)) {
                continue;
            }
            let part = squeeze(&said[from..to].concat());
            // "Let me" is not "loud me".
            if part.chars().count() < SHORTEST {
                continue;
            }
            let most = |name: &str| match to - from {
                1 => CLOSE,
                // Names are the ones with a capital.
                _ if name.starts_with(char::is_uppercase) => CLOSE_NAME,
                _ => CLOSE_TOGETHER,
            };
            // "He types with two fingers" tells about it.
            let tells = |short: &str| part.strip_prefix(short).is_some_and(|end| ["s", "d", "ed", "ing"].contains(&end));
            let fits = known.iter().filter(|(_, short)| !tells(short)).map(|(name, short)| (unlike(&part, short), from, to, *name));
            close.extend(fits.filter(|(far, .., name)| *far <= most(name)));
        }
    }
    close.sort_by(|a, b| a.0.total_cmp(&b.0));

    let mut best: Option<(f32, String, Vec<Command>)> = None;
    for (far, from, to, name) in close {
        if best.as_ref().is_some_and(|(least, ..)| far > least + CLEARLY) {
            break;
        }
        let meant = replaced(heard, from, to, name);
        let steps = understand_all(&meant, apps, Waiting::Nothing);
        // A search for files is what is left when nothing else fits.
        let anything = steps.iter().any(|step| matches!(step, Command::Press { .. } | Command::Type(_) | Command::Search(_)));
        let is_verb = VERBS.split(' ').any(|verb| verb == name);
        if steps.is_empty() || steps.iter().any(|step| matches!(step, Command::Find(_))) || (anything && is_verb && far > CLOSE_BEFORE_ANYTHING) {
            continue;
        }
        match &best {
            Some((_, _, same)) if *same == steps => {}
            Some(_) => return None,
            None => best = Some((far, meant, steps)),
        }
    }
    best.map(|(_, meant, steps)| (meant, steps))
}

/// What people say a lot, for when the whole sentence sounds like one of them: "Tell me today's brothers".
const SENTENCES: [&str; 82] = [
    "Add to cart", "Open cart", "Sort by price low to high", "Sort by price high to low", "Sort by newest", "Click the first product",
    "Scroll down", "Scroll up", "Scroll to the top", "Scroll to the bottom", "Go back", "Go forward", "Next page", "Close this tab", "Open a new tab",
    "Close other tabs", "Reload the page", "Take a screenshot", "Pause the video", "Pause the music", "Play the music", "Next song", "Previous song",
    "Play the first song", "Play the first video", "Mute the sound", "Turn up the volume", "Turn down the volume", "Make the screen brighter",
    "Minimize this window", "Maximize this window", "Close this window", "Show numbers", "Start typing", "Clear the search", "Delete the last word",
    "Delete this text", "Turn off Wi-Fi", "Turn on Wi-Fi", "Turn off Bluetooth", "Turn on Bluetooth", "Tell me today's weather", "What's the weather",
    "What time is it", "Lock the computer", "Full screen",
    "Rename this file", "Delete this file", "Make a new folder", "Show hidden files", "Empty the recycle bin", "Open my latest download",
    "Close everything except this", "Center this window", "Make this window smaller", "Keep this window on top", "Turn off the screen", "Cancel the shutdown",
    "How much space is left", "Mute my microphone", "Turn off my camera", "Leave the meeting", "Pin this tab", "Mute this tab",
    "Close the tabs to the right", "Translate this page", "Read this page", "Scroll to the middle", "Google this", "Make this uppercase",
    "Insert today's date", "Clear my clipboard", "Like this video", "Skip the intro", "Tell me a joke", "What can you do",
    "Check my email", "Show my calendar", "Accept the cookies", "Take a photo",
    "Test my internet speed", "What's my next reminder",
];
/// For those. In ordinary talk, the closest is 0.29 away.
const CLOSE_SENTENCE: f32 = 0.27;

pub fn sentence(heard: &str) -> Option<&'static str> {
    let names = SENTENCES.map(String::from);
    let found = closest_within(heard, &names, CLOSE_SENTENCE)?;
    // "Stop typing" is no misheard "start typing": a word that belongs in another command was heard right.
    let known = |word: &String| *word == "stop" || SENTENCES.iter().any(|sentence| words(sentence).contains(word));
    let meant = words(found);
    let differs = words(heard).iter().any(|word| !FILLER.contains(&word.as_str()) && !meant.contains(word) && known(word));
    SENTENCES.into_iter().find(|sentence| sentence == &found).filter(|_| !differs)
}

/// Something on the screen that the whole sentence is the name of: "Add to guard" where there is an "Add to cart".
pub fn on_screen<'a>(heard: &str, names: &'a [String]) -> Option<&'a str> {
    let is_long = squeeze(heard).chars().count() >= 6 && (2..=5).contains(&heard.split_whitespace().count());
    closest_within(heard, names, CLOSE_TOGETHER).filter(|name| is_long && name.contains(' '))
}

/// Which of these names was probably meant.
pub fn closest<'a>(said: &str, names: &'a [String]) -> Option<&'a str> {
    closest_within(said, names, CLOSE)
}

/// The long name that these words are a part of, though some were misheard: "the world ci" in "Kaggle: The World's AI Proving Ground".
pub fn part_of<'a>(said: &str, names: &'a [String]) -> Option<&'a str> {
    let split = |text: &str| -> Vec<String> { crate::voice_page::tokens(text) };
    let said = split(said);
    if said.len() < 3 || said.concat().len() < 8 {
        return None;
    }
    let far = |name: &str| {
        let name = split(name);
        let way = |part: &[String]| {
            let all: Vec<f32> = part.iter().zip(&said).map(|(a, b)| if a == b { 0.0 } else { unlike(a, b) }).collect();
            let right = all.iter().filter(|far| **far < 0.2).count();
            (right * 2 > said.len() && all.iter().all(|far| *far <= 0.8)).then(|| all.iter().sum::<f32>() / said.len() as f32)
        };
        name.windows(said.len()).filter_map(way).min_by(f32::total_cmp)
    };
    let mut close: Vec<(f32, &str)> = names.iter().filter_map(|name| Some((far(name)?, name.as_str()))).collect();
    close.sort_by(|a, b| a.0.total_cmp(&b.0));
    close.first().map(|(_, name)| *name)
}

fn closest_within<'a>(said: &str, names: &'a [String], most: f32) -> Option<&'a str> {
    let said = squeeze(said);
    let mut close: Vec<(f32, String, &str)> = names
        .iter()
        .map(|name| (squeeze(name), name))
        .filter(|(short, _)| short.chars().count() >= SHORTEST && said.chars().count() >= SHORTEST)
        .map(|(short, name)| (unlike(&said, &short), short, name.as_str()))
        .filter(|(far, ..)| *far <= most)
        .collect();
    close.sort_by(|a, b| a.0.total_cmp(&b.0));
    let (least, short, name) = close.first()?;
    let is_clear = close.iter().all(|(far, other, _)| other == short || *far > least + CLEARLY);
    is_clear.then_some(*name)
}

/// The sentence with `name` in the place of some words, the way the question shows it.
fn replaced(heard: &str, from: usize, to: usize, name: &str) -> String {
    let all: Vec<&str> = heard.split_whitespace().collect();
    // The comma after it still belongs there.
    let end = all[to - 1].trim_start_matches(|c: char| !c.is_alphanumeric()).trim_start_matches(char::is_alphanumeric);
    let end = if end.chars().all(|c| !c.is_alphanumeric()) { end } else { "" };
    let name = format!("{name}{end}");
    let text = [&all[..from], &[name.as_str()], &all[to..]].concat().join(" ");
    let text = text.trim_end_matches(['.', ',', '!', '?']);
    let mut letters = text.chars();
    letters.next().map(|first| first.to_uppercase().chain(letters).collect()).unwrap_or_default()
}

/// Half by letters and half by sound, because the speech model writes a word that sounds the same: "paws" for "pause".
pub(crate) fn unlike(a: &str, b: &str) -> f32 {
    let part = |a: &str, b: &str| distance(a, b) as f32 / a.chars().count().max(b.chars().count()).max(1) as f32;
    (part(a, b) + part(&sound(a), &sound(b))) / 2.0
}

/// The consonants, with one letter for those that are easily mixed up.
fn sound(word: &str) -> String {
    let mut word = word.to_string();
    for (from, to) in [("chr", "kr"), ("kn", "n"), ("tch", "s"), ("ch", "s"), ("sh", "s"), ("ph", "f"), ("gh", ""), ("th", "t"), ("ck", "k"), ("x", "ks"), ("rge", "rs"), ("dge", "s"), ("ce", "s"), ("ci", "s")] {
        word = word.replace(from, to);
    }
    let mut found = String::new();
    for (i, c) in word.chars().enumerate() {
        let c = match c {
            'a' | 'e' | 'i' | 'o' | 'u' | 'y' if i == 0 => 'a',
            'a' | 'e' | 'i' | 'o' | 'u' | 'y' | 'h' => continue,
            // "Paws", "window"
            'w' if i > 0 => continue,
            'b' => 'p',
            'd' => 't',
            'g' | 'c' | 'q' => 'k',
            'v' => 'f',
            'z' | 'j' => 's',
            c => c,
        };
        if !found.ends_with(c) {
            found.push(c);
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn apps() -> Vec<String> {
        ["Spotify", "Google Chrome", "Notepad", "Discord", "Word", "WordPad", "Settings", "Visual Studio Code", "Steam", "Blender", "Blunder"]
            .map(String::from)
            .to_vec()
    }

    #[test]
    fn a_misheard_word_is_guessed() {
        for (heard, meant) in [
            ("Clothes Spotify.", "Close Spotify"),
            ("Paws the music", "Pause the music"),
            ("Open red it.", "Open Reddit"),
            ("Open crome", "Open Chrome"),
            ("Open know pad", "Open Notepad"),
            ("open this court", "Open Discord"),
            ("Serge for cats", "Search for cats"),
            ("Turn the volume town", "Turn the volume down"),
            ("Minimize the win though", "Minimize the window"),
            ("Open red it and scroll down", "Open Reddit and scroll down"),
            ("Close Groom", "Close Chrome"),
        ] {
            let found = guess(heard, &apps());
            let steps = understand_all(meant, &apps(), Waiting::Nothing);
            assert!(!steps.is_empty(), "{meant}");
            assert_eq!(found, Some((meant.to_string(), steps)), "{heard}");
        }
    }

    #[test]
    fn it_does_not_guess_at_random() {
        for heard in [
            "", "you", "Thank you.", "Mum, dinner is ready", "What a nice day", "The window is dirty", "Open blorp", "Open my resume",
            "I closed the door behind me", "He types with two fingers", "Sit by me!", "Right.", "Put it on my tab",
            "Can you pass me the salt", "Hold the door please", "He is on the phone", "Lock the door", "Go to bed", "Let me.", "Don't turn up the volume", "Turn left",
            // Two apps are as close.
            "Open blander",
        ] {
            assert_eq!(guess(heard, &apps()), None, "{heard}");
        }
    }

    /// Prints what would be asked. Needs `WINDAI_TALK`, a file with a sentence on each line.
    #[test]
    #[ignore = "a look at real sentences, not a check"]
    fn questions_after_normal_talk() {
        let apps: Vec<String> = unsafe {
            let _ = windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_MULTITHREADED);
            crate::voice_actions::installed_apps().into_iter().map(|app| app.name).collect()
        };
        let talk = std::fs::read_to_string(std::env::var("WINDAI_TALK").unwrap()).unwrap();
        let (mut asked, mut slowest) = (0, std::time::Duration::ZERO);
        for said in talk.lines() {
            let steps = understand_all(said, &apps, Waiting::Nothing);
            if steps.iter().any(|step| !matches!(step, Command::Find(_))) {
                println!("understood  {said}  {steps:?}");
                continue;
            }
            let began = std::time::Instant::now();
            let found = guess(said, &apps);
            slowest = slowest.max(began.elapsed());
            if let Some((meant, steps)) = found {
                asked += 1;
                println!("asks  {said}\n      {meant}  {steps:?}");
            }
        }
        println!("{} sentences, {} apps, {asked} questions, slowest {slowest:?}", talk.lines().count(), apps.len());
    }

    #[test]
    fn a_whole_sentence_is_guessed() {
        for (heard, meant) in [
            ("Tell me today's brothers.", "Tell me today's weather"),
            ("Lead the first song", "Play the first song"),
            ("Sought by price high too low", "Sort by price high to low"),
            ("Close the other tops", "Close other tabs"),
        ] {
            assert_eq!(sentence(heard), Some(meant), "{heard}");
        }
        for heard in ["Close the door", "Open the window", "What a day it is", "Tell me about your brothers", "Turn off the lights", "Go to bed", "Take a seat", "Stop typing", "Turn off the music"] {
            assert_eq!(sentence(heard), None, "{heard}");
        }
        const NEED_A_PAGE: [&str; 4] = ["Add to cart", "Next page", "Play the first song", "Play the first video"];
        for sentence in SENTENCES {
            let known = understand_all(sentence, &[], Waiting::Nothing);
            assert!(!known.is_empty() || NEED_A_PAGE.contains(&sentence), "{sentence}");
        }
        let names = ["Add to cart", "Buy now", "Cart", "Deliver to Mumbai"].map(String::from);
        for heard in ["Add to guard", "Add two cards", "Add two cart."] {
            assert_eq!(on_screen(heard, &names), Some("Add to cart"), "{heard}");
        }
        for heard in ["Guard", "Add to that list of yours", "At the door"] {
            assert_eq!(on_screen(heard, &names), None, "{heard}");
        }
    }

    #[test]
    fn the_closest_name_on_screen() {
        let names = ["Subscribe", "Settings", "Share", "Shore", "OK"].map(String::from);
        assert_eq!(closest("subs crab", &names), Some("Subscribe"));
        assert_eq!(closest("sittings", &names), Some("Settings"));
        assert_eq!(closest("shire", &names), None, "two are as close");
        assert_eq!(closest("banana", &names), None);
        assert_eq!(closest("oh", &names), None);
    }

    #[test]
    fn every_site_is_known() {
        for site in SITES {
            assert!(matches!(understand_all(&format!("Open {site}"), &[], Waiting::Nothing)[..], [Command::Web { .. }]), "{site}");
        }
    }
}
