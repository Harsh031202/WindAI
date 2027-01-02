//! What a sentence asks for, from a small Gemma model that was taught WindAI's commands. All on this PC.

use std::collections::{BinaryHeap, HashMap, HashSet};
use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::path::Path;

use serde_json::{Map, Value};

extern "C" {
    fn gemma_load(model: *const c_char) -> *mut c_void;
    fn gemma_words(ctx: *const c_void) -> c_int;
    fn gemma_word(ctx: *const c_void, i: c_int) -> *const c_char;
    fn gemma_scores(ctx: *const c_void) -> *const f32;
    fn gemma_next(
        ctx: *mut c_void,
        tokens: *const c_int,
        count: c_int,
        past: c_int,
        choices: *const c_int,
        choice_count: c_int,
        threads: c_int,
    ) -> c_int;
    fn gemma_free(ctx: *mut c_void);
}

/// More were no faster.
const THREADS: c_int = 3;
/// Tokens. The longest answer in the training had 66.
const LONGEST: usize = 120;
const LONGEST_QUESTION: usize = 160;
const SPACE: &str = "\u{2581}";
const MARKS: [&str; 6] =
    ["<bos>", "<start_of_turn>", "<end_of_turn>", "<start_function_call>", "<end_function_call>", "<escape>"];

/// Everything an answer can have in it besides the user's own words.
const ANSWERS: [&str; 20] = [
    "none{}", "lock{}", "screenshot{}", "clear{}", "tab{name:<escape><escape>}",
    "open{name:<escape><escape>}", "close{name:<escape><escape>}", "find{words:<escape><escape>}", "type{text:<escape><escape>}",
    "search{words:<escape><escape>,where:<escape>web<escape>}",
    "press{name:<escape><escape>,how:<escape>double<escape>,how:<escape>right<escape>,nth:1234567890}",
    "volume{to:1234567890}", "volume{by:-1234567890}", "brightness{to:1234567890}", "brightness{by:-1234567890}",
    "media{do:<escape>play<escape>pause<escape>next<escape>previous<escape>}",
    "mute{on:true}numbers{show:false}radio{what:<escape>wifi<escape>bluetooth<escape>,on:true}on:false}show:true}",
    "scroll{to:<escape>down<escape>up<escape>top<escape>bottom<escape>}",
    "tab{do:<escape>new<escape>close<escape>back<escape>forward<escape>next<escape>previous<escape>reload<escape>reopen<escape>}\
     window{do:<escape>close<escape>minimize<escape>maximize<escape>}",
    "key{name:<escape>enter<escape>escape<escape>tab<escape>space<escape>backspace<escape>delete<escape>up<escape>down<escape>left\
     <escape>right<escape>select all<escape>copy<escape>cut<escape>paste<escape>undo<escape>redo<escape>save<escape>}",
];

/// The left sides are what it learned to say with `do`. The rest is for the training.
const WISHES: &str = include_str!("../../training/wishes.txt");

/// The name of a function and what goes with it: `("volume", {"to": 30})`.
pub type Call = (String, Value);

pub struct Gemma {
    ctx: *mut c_void,
    /// The names are kept by `ctx`.
    tokens: HashMap<&'static [u8], c_int>,
    marks: [c_int; MARKS.len()],
    always: HashSet<c_int>,
}

// Nothing in it is tied to a thread, and `ask` takes `&mut self`, so only one uses it at a time.
unsafe impl Send for Gemma {}

impl Gemma {
    pub fn load(model: &Path) -> Result<Self, String> {
        let path = CString::new(model.to_str().ok_or("unreadable folder name")?).map_err(|e| e.to_string())?;
        let ctx = unsafe { gemma_load(path.as_ptr()) };
        if ctx.is_null() {
            return Err("The language model could not be loaded".into());
        }
        let mut gemma = Self { ctx, tokens: HashMap::new(), marks: [0; MARKS.len()], always: HashSet::new() };
        gemma.tokens = (0..unsafe { gemma_words(ctx) })
            .map(|i| (unsafe { CStr::from_ptr(gemma_word(ctx, i)) }.to_bytes(), i))
            .collect();
        for (i, mark) in MARKS.iter().enumerate() {
            gemma.marks[i] = *gemma.tokens.get(mark.as_bytes()).ok_or("This is another model")?;
        }
        let wishes = WISHES.lines().filter_map(|line| Some(format!("do{{as:<escape>{}<escape>}}", line.split_once(" = ")?.0)));
        let always = ANSWERS.iter().map(|a| a.to_string()).chain(wishes).flat_map(|a| gemma.split(&format!("<start_function_call>call:{a}<end_function_call><end_of_turn>")));
        let always = always.collect();
        gemma.always = always;
        Ok(gemma)
    }

    /// None when it lost its way.
    pub fn ask(&mut self, heard: &str) -> Option<Vec<Call>> {
        let mut tokens = vec![self.marks[0], self.marks[1]];
        self.pieces(&format!("user\n{heard}"), &mut tokens);
        tokens.extend(self.split("<end_of_turn>\n<start_of_turn>model\n"));
        if tokens.len() > LONGEST_QUESTION {
            return None;
        }
        // Only the user's own words can be copied, so it can't make any up.
        let mut choices = self.always.clone();
        for word in heard.split_whitespace() {
            for word in [word, word.trim_matches(|c: char| !c.is_alphanumeric())] {
                for word in [word.to_string(), word.to_lowercase()] {
                    let mut found = Vec::new();
                    self.pieces(&word, &mut found);
                    self.pieces(&format!(" {word}"), &mut found);
                    choices.extend(found);
                }
            }
        }
        let choices: Vec<c_int> = choices.into_iter().collect();
        let (mut past, mut said) = (0, Vec::new());
        for _ in 0..LONGEST {
            let next = unsafe {
                gemma_next(
                    self.ctx,
                    tokens.as_ptr(),
                    tokens.len() as c_int,
                    past,
                    choices.as_ptr(),
                    choices.len() as c_int,
                    THREADS,
                )
            };
            let next = *choices.get(usize::try_from(next).ok()?)?;
            if next == self.marks[2] {
                return calls(&String::from_utf8_lossy(&said).replace(SPACE, " "));
            }
            past += tokens.len() as c_int;
            tokens = vec![next];
            let name = unsafe { CStr::from_ptr(gemma_word(self.ctx, next)) }.to_bytes();
            match name.strip_prefix(b"<0x").and_then(|hex| u8::from_str_radix(std::str::from_utf8(hex.get(..2)?).ok()?, 16).ok()) {
                Some(byte) => said.push(byte),
                None => said.extend(name),
            }
        }
        None
    }

    /// Text with marks in it.
    fn split(&self, mut text: &str) -> Vec<c_int> {
        let mut found = Vec::new();
        while !text.is_empty() {
            let mark = MARKS.iter().enumerate().filter_map(|(i, mark)| Some((text.find(mark)?, i))).min();
            let (end, next) = mark.map_or((text.len(), text.len()), |(at, i)| (at, at + MARKS[i].len()));
            self.pieces(&text[..end], &mut found);
            found.extend(mark.map(|(_, i)| self.marks[i]));
            text = &text[next..];
        }
        found
    }

    /// Joins the two neighbours that belong together most, again and again, as in the training.
    fn pieces(&self, text: &str, found: &mut Vec<c_int>) {
        let text = text.replace(' ', SPACE);
        let scores = unsafe { std::slice::from_raw_parts(gemma_scores(self.ctx), self.tokens.len()) };
        // Where each piece ends, 0 once it is part of the one before.
        let mut ends = vec![0; text.len()];
        let mut before = vec![usize::MAX; text.len() + 1];
        let mut last = usize::MAX;
        for (i, c) in text.char_indices() {
            ends[i] = i + c.len_utf8();
            before[i] = last;
            last = i;
        }
        #[derive(PartialEq)]
        struct Pair(f32, usize, usize, usize);
        impl Eq for Pair {}
        impl Ord for Pair {
            fn cmp(&self, other: &Self) -> std::cmp::Ordering {
                self.0.total_cmp(&other.0).then(other.1.cmp(&self.1))
            }
        }
        impl PartialOrd for Pair {
            fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
                Some(self.cmp(other))
            }
        }
        let pair = |ends: &[usize], left: usize| {
            let middle = *ends.get(left)?;
            let end = *ends.get(middle)?;
            let token = *self.tokens.get(&text.as_bytes()[left..end])?;
            Some(Pair(scores[token as usize], left, middle, end))
        };
        let mut pairs: BinaryHeap<Pair> =
            text.char_indices().filter_map(|(i, _)| pair(&ends, i)).collect();
        while let Some(Pair(_, left, middle, end)) = pairs.pop() {
            if ends[left] != middle || ends[middle] != end {
                continue;
            }
            ends[left] = end;
            ends[middle] = 0;
            before[end] = left;
            pairs.extend(pair(&ends, left));
            pairs.extend((before[left] != usize::MAX).then(|| pair(&ends, before[left])).flatten());
        }
        let mut at = 0;
        while at < text.len() {
            let piece = &text.as_bytes()[at..ends[at]];
            match self.tokens.get(piece) {
                Some(token) => found.push(*token),
                None => found.extend(piece.iter().filter_map(|b| self.tokens.get(format!("<0x{b:02X}>").as_bytes()))),
            }
            at = ends[at];
        }
    }
}

impl Drop for Gemma {
    fn drop(&mut self) {
        unsafe { gemma_free(self.ctx) }
    }
}

/// `<start_function_call>call:open{name:<escape>word<escape>}<end_function_call>`, any number of times.
fn calls(mut text: &str) -> Option<Vec<Call>> {
    let mut all = Vec::new();
    while !text.is_empty() {
        let (call, rest) = text.strip_prefix("<start_function_call>call:")?.split_once("<end_function_call>")?;
        let (name, mut about) = call.strip_suffix('}')?.split_once('{')?;
        let mut values = Map::new();
        while !about.is_empty() {
            let (key, value) = about.split_once(':')?;
            let (value, after) = match value.strip_prefix("<escape>") {
                Some(value) => value.split_once("<escape>").map(|(text, after)| (text.trim().into(), after))?,
                None => {
                    let end = value.find(',').unwrap_or(value.len());
                    (serde_json::from_str(&value[..end]).ok()?, &value[end..])
                }
            };
            values.insert(key.into(), value);
            about = after.strip_prefix(',').unwrap_or(after);
        }
        if name != "none" {
            all.push((name.into(), Value::Object(values)));
        }
        text = rest;
    }
    Some(all)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn answers_become_calls() {
        let one = "<start_function_call>call:open{name:<escape>epic games<escape>}<end_function_call>";
        let two = "<start_function_call>call:press{name:<escape>link<escape>,nth:3}<end_function_call>";
        assert_eq!(
            calls(&format!("{one}{two}")).unwrap(),
            [("open".into(), json!({"name": "epic games"})), ("press".into(), json!({"name": "link", "nth": 3}))]
        );
        assert_eq!(calls("<start_function_call>call:volume{by:-10}<end_function_call>").unwrap(), [("volume".into(), json!({"by": -10}))]);
        assert_eq!(calls("<start_function_call>call:none{}<end_function_call>"), Some(vec![]));
        assert_eq!(calls("<start_function_call>call:open{name"), None);
        assert_eq!(calls("Sure!"), None);
    }

    #[test]
    fn a_missing_model_is_an_error() {
        assert!(Gemma::load(Path::new("nowhere.gguf")).is_err());
    }

    /// Needs `WINDAI_GEMMA`, the model, and `WINDAI_ANSWERS`, what the same model said on Colab.
    #[test]
    #[ignore = "needs the model"]
    fn answers_as_it_did_after_the_training() {
        let began = std::time::Instant::now();
        let mut gemma = Gemma::load(Path::new(&std::env::var("WINDAI_GEMMA").unwrap())).unwrap();
        println!("loaded in {} ms, {} fixed choices", began.elapsed().as_millis(), gemma.always.len());
        let answers = std::fs::read_to_string(std::env::var("WINDAI_ANSWERS").unwrap()).unwrap();
        let answers: Vec<Value> = serde_json::from_str(&answers).unwrap();
        let (mut times, mut same) = (Vec::new(), 0);
        for answer in &answers {
            let said = answer["say"].as_str().unwrap();
            let began = std::time::Instant::now();
            let found = gemma.ask(said);
            times.push(began.elapsed().as_millis());
            let found = json!(found);
            if found.to_string().to_lowercase() == answer["do"].to_string().to_lowercase() {
                same += 1;
            } else {
                println!("{said}\n    here  {found}\n    there {}", answer["do"]);
            }
        }
        times.sort_unstable();
        println!("{same} of {} the same, median {} ms, slowest {} ms", answers.len(), times[times.len() / 2], times[times.len() - 1]);
        assert!(same * 100 >= answers.len() * 95);
    }
}
