//! Typing mode: writes what is said while it is said, until "stop typing" or a tap.
//! It never takes anything back, because the cursor could be somewhere else by then. So a word is only written once
//! two readings in a row agree on it.

use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

use tinyasr::{Event, Word};
use windows::Win32::Foundation::HWND;

use crate::listen::Listener;
use crate::voice_match::Key;
use crate::voice_more::shortcut_called;
use crate::voice_more_actions::keys;
use crate::voice_press::{press_key, type_text};

/// "Open Notepad and start typing": the text may take a moment to be there. What is said later without one is not kept,
/// so that a whole talk does not land in the next field that gets the cursor.
const PATIENCE: Duration = Duration::from_secs(5);

/// `blocks` is the sound as it comes in. Goes on until `open` is false, nobody has spoken for `forgotten`, or "stop typing". True after the last.
/// `show` gets what is wrong, or None when all is well. COM has to be ready on this thread.
pub fn run(
    listener: &Listener,
    blocks: &Receiver<Vec<f32>>,
    open: &AtomicBool,
    forgotten: Duration,
    is_locked: impl Fn() -> bool,
    front: impl Fn() -> HWND,
    show: impl Fn(Option<&str>),
) -> Result<bool, String> {
    let mut session = listener.live()?;
    let mut writer = Writer::default();
    let mut last_word = Instant::now();
    // Not written yet, and since when.
    let mut waiting: Vec<Act> = Vec::new();
    let mut since = Instant::now();
    let mut trouble = false;
    let mut stopped = false;
    show(None);
    while !stopped {
        let heard = blocks.recv_timeout(Duration::from_secs(1));
        // What was said before the tap is still written.
        let is_over = !open.load(SeqCst) || heard == Err(RecvTimeoutError::Disconnected);
        let mut sound = heard.unwrap_or_default();
        sound.extend(blocks.try_iter().flatten());
        if is_locked() || last_word.elapsed() > forgotten {
            break;
        }
        let mut events = session.push(&sound);
        if is_over {
            events.extend(session.finish());
        }
        for event in events {
            let texts = |words: Vec<Word>| words.into_iter().map(|word| word.text).collect::<Vec<_>>();
            let acts = match event {
                Event::Partial { open, .. } => writer.hear(texts(open)).into_iter().collect(),
                Event::Commit(words) => writer.end(&texts(words)),
                _ => Vec::new(),
            };
            if !acts.is_empty() {
                last_word = Instant::now();
            }
            if waiting.is_empty() {
                since = Instant::now();
            }
            waiting.extend(acts);
        }
        while let Some(act) = waiting.first() {
            let done = match act {
                Act::Do(Order::Stop) => {
                    stopped = true;
                    break;
                }
                Act::Write(text) => type_text(front(), text),
                Act::Do(Order::Undo) => press_key(front(), Key::Undo),
                Act::Do(Order::Line) => shortcut_called("New line").map_or(Ok(()), |line| keys(front(), line).map(drop)),
                Act::Do(Order::Paragraph) => shortcut_called("New paragraph").map_or(Ok(()), |line| keys(front(), line).map(drop)),
            };
            match done {
                Ok(()) => {
                    waiting.remove(0);
                    since = Instant::now();
                    if std::mem::take(&mut trouble) {
                        show(None);
                    }
                }
                Err(why) => {
                    // "Stop typing" does not wait for a text to write in.
                    if since.elapsed() > PATIENCE || is_over || waiting.contains(&Act::Do(Order::Stop)) {
                        waiting.retain(|act| *act == Act::Do(Order::Stop));
                    }
                    if !std::mem::replace(&mut trouble, true) {
                        show(Some(&why));
                    }
                    if !waiting.is_empty() {
                        break;
                    }
                }
            }
        }
        if is_over {
            break;
        }
    }
    Ok(stopped)
}

/// What the speech so far leads to.
#[derive(Debug, PartialEq, Eq)]
pub enum Act {
    /// Words with the space in front of them.
    Write(String),
    Do(Order),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Order {
    Stop,
    Line,
    Paragraph,
    Undo,
}

/// Said on their own, these are not written.
const ORDERS: [(&str, Order); 17] = [
    ("stop typing", Order::Stop),
    ("stop writing", Order::Stop),
    ("stop dictation", Order::Stop),
    ("stop dictating", Order::Stop),
    ("stop listening", Order::Stop),
    ("end dictation", Order::Stop),
    ("end typing mode", Order::Stop),
    ("exit typing mode", Order::Stop),
    ("new line", Order::Line),
    ("newline", Order::Line),
    ("next line", Order::Line),
    ("new paragraph", Order::Paragraph),
    ("next paragraph", Order::Paragraph),
    ("undo that", Order::Undo),
    ("undo this", Order::Undo),
    ("scratch that", Order::Undo),
    ("delete that", Order::Undo),
];

/// So many of the newest words wait for one more reading: the last one is often only half said.
const WAITS: usize = 1;

#[derive(Default)]
pub struct Writer {
    /// Words of the open sentence that are written already.
    written: Vec<String>,
    /// The open sentence as it was read last.
    last: Vec<String>,
    /// Something is in front of the cursor that needs a space.
    needs_space: bool,
}

impl Writer {
    /// The sentence so far, which can still change.
    pub fn hear(&mut self, words: Vec<String>) -> Option<Act> {
        let sure = words.iter().zip(&self.last).take_while(|(a, b)| a == b).count().min(words.len().saturating_sub(WAITS));
        let from = after(&self.written, &words[..sure]).1;
        // "Stop" can become "stop typing".
        let until = sure - waits_for_more(&words[..sure], from);
        self.last = words;
        let words = std::mem::take(&mut self.last);
        let act = if from < until { self.write(&words, from, until) } else { None };
        self.last = words;
        act
    }

    /// The sentence as it stays, or the first part of it.
    pub fn end(&mut self, words: &[String]) -> Vec<Act> {
        self.last.clear();
        let plain: Vec<String> = words.iter().map(|word| bare(word)).filter(|word| !word.is_empty()).collect();
        if self.written.is_empty() {
            if let Some((_, order)) = ORDERS.iter().find(|(said, _)| *said == plain.join(" ")) {
                self.needs_space &= *order == Order::Stop || *order == Order::Undo;
                return vec![Act::Do(*order)];
            }
        }
        let (done, mut from) = after(&self.written, words);
        let last = self.written.drain(..done).last().filter(|_| self.written.is_empty());
        from = from.min(words.len());
        // "... and that is all. Stop typing."
        let stops = ORDERS.iter().filter(|(_, order)| *order == Order::Stop).map(|(said, _)| said.split(' ').collect::<Vec<_>>());
        let stop = stops.map(|said| said.len()).find(|n| {
            let last: Vec<String> = words[from..].iter().rev().take(*n).rev().map(|word| bare(word)).collect();
            ORDERS.iter().any(|(said, order)| *order == Order::Stop && *said == last.join(" "))
        });
        let until = words.len() - stop.unwrap_or(0);
        // Without the ones that are done, their last one is only there for its full stop.
        let kept = std::mem::take(&mut self.written);
        self.written.extend(last);
        let mut acts: Vec<Act> = self.write(words, from, until).into_iter().collect();
        self.written = kept;
        acts.extend(stop.map(|_| Act::Do(Order::Stop)));
        acts
    }

    fn write(&mut self, words: &[String], from: usize, until: usize) -> Option<Act> {
        // A comma or full stop often comes after its word is written.
        let before = from.checked_sub(1).and_then(|i| words[i].strip_prefix(self.written.last()?.as_str()));
        let mut text = before.filter(|mark| !mark.contains(char::is_alphanumeric)).unwrap_or_default().to_string();
        for word in &words[from..until] {
            if std::mem::replace(&mut self.needs_space, true) {
                text.push(' ');
            }
            text += word;
        }
        self.written.extend_from_slice(&words[from..until]);
        (!text.is_empty()).then_some(Act::Write(text))
    }
}

fn bare(word: &str) -> String {
    word.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect()
}

/// How many of the last words could begin an order that is not complete yet.
fn waits_for_more(words: &[String], from: usize) -> usize {
    let rest: Vec<String> = words.get(from..).unwrap_or_default().iter().map(|word| bare(word)).collect();
    (1..=rest.len().min(3))
        .rev()
        .find(|n| {
            let end = rest[rest.len() - n..].join(" ");
            ORDERS.iter().any(|(said, _)| *said == end || said.starts_with(&format!("{end} ")))
        })
        .unwrap_or(0)
}

/// A later reading can have more or fewer words in the part that is written already. Finds where the two are level:
/// all of one, and as much of the other as fits best.
fn after(written: &[String], words: &[String]) -> (usize, usize) {
    let (n, m) = (written.len(), words.len());
    let mut cost = vec![vec![0usize; m + 1]; n + 1];
    for i in 0..=n {
        for j in 0..=m {
            cost[i][j] = match (i, j) {
                (0, _) => j,
                (_, 0) => i,
                _ => (cost[i - 1][j - 1] + usize::from(bare(&written[i - 1]) != bare(&words[j - 1]))).min(cost[i - 1][j] + 1).min(cost[i][j - 1] + 1),
            };
        }
    }
    let ends = (0..=m).map(|j| (n, j)).chain((0..n).map(|i| (i, m)));
    ends.min_by_key(|(i, j)| (cost[*i][*j], i.abs_diff(*j))).unwrap_or((n, m.min(n)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(text: &str) -> Vec<String> {
        text.split_whitespace().map(String::from).collect()
    }

    /// All that is written after these readings and this end.
    fn all(readings: &[&str], end: &str) -> (String, Vec<Order>) {
        let mut writer = Writer::default();
        let mut acts: Vec<Act> = readings.iter().filter_map(|text| writer.hear(words(text))).collect();
        acts.extend(writer.end(&words(end)));
        let (mut text, mut orders) = (String::new(), Vec::new());
        for act in acts {
            match act {
                Act::Write(some) => text += &some,
                Act::Do(order) => orders.push(order),
            }
        }
        (text, orders)
    }

    #[test]
    fn a_word_is_written_when_two_readings_agree() {
        let mut writer = Writer::default();
        assert_eq!(writer.hear(words("Hello")), None);
        assert_eq!(writer.hear(words("Hello there how")), Some(Act::Write("Hello".into())));
        assert_eq!(writer.hear(words("Hello there how are")), Some(Act::Write(" there how".into())), "the last one could still change");
        assert_eq!(writer.hear(words("Hello there who are you")), None);
        assert_eq!(writer.end(&words("Hello there, how are you?")), [Act::Write(" are you?".into())]);
        assert_eq!(writer.end(&words("Fine.")), [Act::Write(" Fine.".into())]);
    }

    #[test]
    fn nothing_twice_and_nothing_lost() {
        for (readings, end, text) in [
            (&["I want", "I want to go", "I want to go home"][..], "I want to go home.", "I want to go home."),
            (&["the cat sat", "the cat sat on"], "The black cat sat on it.", "the cat sat on it."),
            (&["a very big dog", "a very big dog ran"], "A big dog ran away.", "a very big dog ran away."),
            (&[], "One reading only.", "One reading only."),
        ] {
            assert_eq!(all(readings, end), (text.into(), vec![]));
        }
    }

    #[test]
    fn a_part_can_be_ended_while_more_is_said() {
        let mut writer = Writer::default();
        for _ in 0..2 {
            writer.hear(words("It works. Now the next part goes"));
        }
        assert_eq!(writer.end(&words("It works.")), []);
        assert_eq!(writer.end(&words("Now the next part goes on.")), [Act::Write(" goes on.".into())]);
    }

    #[test]
    fn orders() {
        assert_eq!(all(&["Stop", "Stop typing", "Stop typing"], "Stop typing."), (String::new(), vec![Order::Stop]));
        assert_eq!(all(&["New", "New line", "New line"], "New line."), (String::new(), vec![Order::Line]));
        assert_eq!(all(&["That is all stop", "That is all stop typing", "That is all stop typing"], "That is all. Stop typing."), ("That is all.".into(), vec![Order::Stop]));
        assert_eq!(all(&["A new line of", "A new line of clothes"], "A new line of clothes."), ("A new line of clothes.".into(), vec![]));
        assert_eq!(all(&["We start a new", "We start a new line"], "We start a new line."), ("We start a new line.".into(), vec![]));
        assert_eq!(all(&["Stop the car", "Stop the car now"], "Stop the car now."), ("Stop the car now.".into(), vec![]));
    }

    #[test]
    fn a_new_line_begins_without_a_space() {
        let mut writer = Writer::default();
        writer.end(&words("First."));
        assert_eq!(writer.end(&words("New line")), [Act::Do(Order::Line)]);
        assert_eq!(writer.end(&words("Second.")), [Act::Write("Second.".into())]);
    }

    /// How soon and how well it writes. Needs `WINDAI_TYPING`, a folder with 16 kHz mono 16 bit files.
    #[test]
    #[ignore = "needs recordings"]
    fn as_it_is_said() {
        use crate::listen::{Listener, RATE};
        use tinyasr::Event;
        let listener = Listener::load().unwrap();
        let mut files: Vec<_> = std::fs::read_dir(std::env::var("WINDAI_TYPING").unwrap()).unwrap().flatten().map(|f| f.path()).collect();
        files.retain(|f| f.extension().is_some_and(|e| e == "wav"));
        files.sort();
        let (mut busy, mut spoken, mut late, mut count, mut slowest) = (0.0, 0.0, Vec::new(), 0, 0.0f64);
        for file in files {
            let bytes = std::fs::read(&file).unwrap();
            let mut sound: Vec<f32> = bytes[44..].chunks_exact(2).map(|b| f32::from(i16::from_le_bytes([b[0], b[1]])) / 32768.0).collect();
            sound.extend(vec![0.0; RATE]);
            let mut session = listener.live().unwrap();
            let mut writer = Writer::default();
            let (mut written, mut finals) = (String::new(), Vec::new());
            let mut ends: Vec<f32> = Vec::new();
            let mut at = Vec::new();
            for (i, block) in sound.chunks(1600).chain([&[][..]]).enumerate() {
                let began = std::time::Instant::now();
                let events = if block.is_empty() { session.finish() } else { session.push(block) };
                let took = began.elapsed().as_secs_f64();
                (busy, slowest) = (busy + took, slowest.max(took));
                for event in events {
                    let texts = |words: &[tinyasr::Word]| words.iter().map(|w| w.text.clone()).collect::<Vec<_>>();
                    let acts = match &event {
                        Event::Partial { open, .. } => writer.hear(texts(open)).into_iter().collect(),
                        Event::Commit(words) => {
                            finals.extend(texts(words));
                            ends.extend(words.iter().map(|w| w.end));
                            writer.end(&texts(words))
                        }
                        _ => vec![],
                    };
                    for act in acts {
                        if let Act::Write(text) = act {
                            at.extend(text.split_whitespace().map(|_| (i + 1) as f32 * 0.1));
                            written += &text;
                        }
                    }
                }
            }
            spoken += sound.len() as f64 / RATE as f64;
            if at.len() == ends.len() {
                late.extend(at.iter().zip(&ends).map(|(at, end)| at - end));
            }
            count += finals.len();
            let wrong = after_cost(&words(&written), &finals);
            println!("{wrong} | {written}\n    {}", finals.join(" "));
        }
        late.sort_by(f32::total_cmp);
        println!("{count} words, {:.0} % of one second busy, longest step {slowest:.2} s, half of the words within {:.1} s, nine of ten within {:.1} s", 100.0 * busy / spoken, late[late.len() / 2], late[late.len() * 9 / 10]);
    }

    /// Needs `WINDAI_TYPING`, a file that ends with "stop typing".
    #[test]
    #[ignore = "needs a recording"]
    fn stops_without_a_text_to_write_in() {
        let bytes = std::fs::read(std::env::var("WINDAI_TYPING").unwrap()).unwrap();
        let mut sound: Vec<f32> = bytes[44..].chunks_exact(2).map(|b| f32::from(i16::from_le_bytes([b[0], b[1]])) / 32768.0).collect();
        sound.extend(vec![0.0; 4 * crate::listen::RATE]);
        let (send, blocks) = std::sync::mpsc::channel();
        send.send(sound).unwrap();
        let shown = std::cell::RefCell::new(Vec::new());
        let listener = Listener::load().unwrap();
        let ended = run(&listener, &blocks, &AtomicBool::new(true), Duration::from_secs(60), || false, HWND::default, |trouble| shown.borrow_mut().push(trouble.map(String::from)));
        assert_eq!(ended, Ok(true));
        assert_eq!(*shown.borrow(), [None, Some("No window is in front".into())]);
        drop(send);
    }

    /// Spoken sound at its real pace into a real window. Needs `WINDAI_TYPING`, a file that ends with "stop typing".
    #[test]
    #[ignore = "opens a window, takes the mouse and the keyboard"]
    fn types_into_the_stand_in() {
        use crate::listen::RATE;
        use crate::voice_match::Click;
        use crate::voice_screen::{choose, read, stand_in::StandIn, Choice};
        let listener = Listener::load().unwrap();
        let bytes = std::fs::read(std::env::var("WINDAI_TYPING").unwrap()).unwrap();
        let mut sound: Vec<f32> = bytes[44..].chunks_exact(2).map(|b| f32::from(i16::from_le_bytes([b[0], b[1]])) / 32768.0).collect();
        sound.extend(vec![0.0; 4 * RATE]);
        let it = StandIn::open(&[]);
        crate::voice_actions::bring_forward(it.window).unwrap();
        let things = read(it.window);
        let Choice::One(message) = choose(&things, "message", None) else { panic!() };
        crate::voice_press::click(it.window, &things[message], Click::Left).unwrap();
        let (send, blocks) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for block in sound.chunks(512) {
                std::thread::sleep(Duration::from_millis(32));
                if send.send(block.to_vec()).is_err() {
                    break;
                }
            }
        });
        let window = it.window.0 as isize;
        let open = AtomicBool::new(true);
        let by_voice = run(&listener, &blocks, &open, Duration::from_secs(60), || false, || HWND(window as *mut _), |trouble| println!("shown: {trouble:?}"));
        assert_eq!(by_voice, Ok(true));
        for thing in read(it.window) {
            if thing.name.contains("Message") || format!("{thing:?}").contains("explain") {
                println!("{thing:?}");
            }
        }
        it.wait_for(&std::env::var("WINDAI_EXPECTED").unwrap());
    }

    fn after_cost(a: &[String], b: &[String]) -> usize {
        a.iter().zip(b).filter(|(a, b)| a != b).count() + a.len().abs_diff(b.len())
    }
}
