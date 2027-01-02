//! Questions with an answer of one line. The facts come from Wikidata, Wikipedia and Wiktionary, sums are done here.

use std::time::Duration;

use serde_json::Value;

use crate::voice_guess::unlike;
use crate::voice_match::{number, words};
use crate::weather::fetch;

/// Longer than this goes to the browser.
const LONGEST: usize = 110;
const PATIENCE: Duration = Duration::from_millis(4500);
const MONTHS: [&str; 12] =
    ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

#[derive(Debug, Clone, PartialEq)]
pub struct Answer {
    pub about: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq)]
enum Ask {
    /// The first of these Wikidata properties that is known.
    Fact { props: &'static [&'static str], of: String },
    Age(String),
    /// "What does CPU stand for"
    Full(String),
    Meaning(String),
    About(String),
    Sum { asked: String, is: f64 },
}

/// Who or what somebody or something has, as in "the capital of France".
const HAS: [(&[&str], &[&str]); 25] = [
    (&["prime minister", "chief minister", "mayor", "chancellor", "head of government"], &["P6"]),
    (&["president", "king", "queen", "monarch", "emperor", "head of state"], &["P35"]),
    (&["ceo", "chief executive", "chief executive officer"], &["P169"]),
    (&["founder", "founders", "creator"], &["P112", "P170", "P178"]),
    (&["owner"], &["P127"]),
    (&["capital", "capital city"], &["P36"]),
    (&["currency"], &["P38"]),
    (&["population"], &["P1082"]),
    (&["official language", "official languages", "language", "languages", "national language"], &["P37"]),
    (&["author", "writer"], &["P50"]),
    (&["director"], &["P57"]),
    (&["singer"], &["P175"]),
    (&["composer"], &["P86"]),
    (&["painter"], &["P170"]),
    (&["inventor", "discoverer"], &["P61"]),
    (&["height", "elevation"], &["P2048", "P2044"]),
    (&["length"], &["P2043"]),
    (&["area", "size"], &["P2046"]),
    (&["wife", "husband", "spouse", "partner"], &["P26"]),
    (&["father"], &["P22"]),
    (&["mother"], &["P25"]),
    (&["birthday", "date of birth", "birth date"], &["P569"]),
    (&["birthplace", "place of birth"], &["P19"]),
    (&["chemical symbol", "symbol"], &["P246"]),
    (&["atomic number"], &["P1086"]),
];

/// What a question is about. None for what takes more than a line, or can't be looked up.
fn read(heard: &str) -> Option<Ask> {
    // "India's prime minister" is the prime minister of India. In "what's", the end is a word of its own.
    let mut plain = heard.to_lowercase().replace('’', "'");
    if let Some((owner, thing)) = plain.clone().split_once("'s ") {
        let (before, name) = match owner.rfind(" is ").or_else(|| owner.rfind("'s ")) {
            Some(at) => owner.split_at(at + if owner[at..].starts_with(" is ") { 4 } else { 3 }),
            None => ("", owner),
        };
        if !["what", "who", "where", "when", "how", "it", "that", "there"].contains(&name.trim()) {
            plain = format!("{before}{} of {name}", thing.trim_end_matches(['?', '.', '!', ' ']));
        } else if let Some((owner, more)) = thing.split_once("'s ") {
            plain = format!("{name} is {} of {owner}", more.trim_end_matches(['?', '.', '!', ' ']));
        }
    }
    let all = words(&plain);
    let mut said: Vec<&str> = Vec::new();
    for word in &all {
        match word.as_str() {
            "whats" => said.extend(["what", "is"]),
            "whos" => said.extend(["who", "is"]),
            "wheres" => said.extend(["where", "is"]),
            "whens" => said.extend(["when", "is"]),
            "the" | "current" | "currently" | "exactly" | "actually" => {}
            word => said.push(word),
        }
    }
    for lead in [&["do", "you", "know"][..], &["can", "you", "tell", "me"], &["tell", "me"]] {
        if said.starts_with(lead) {
            said.drain(..lead.len());
        }
    }
    // `words` has already dropped the "now" of "right now".
    while said.last().is_some_and(|last| ["now", "right", "today"].contains(last)) {
        said.pop();
    }
    if let Some(is) = sum(&said) {
        return Some(is);
    }
    let name = |of: &[&str]| -> Option<String> {
        let of = if matches!(of, ["a" | "an", _, ..]) { &of[1..] } else { of };
        const NOBODY: [&str; 24] = [
            "i", "me", "my", "you", "your", "he", "him", "his", "she", "her", "it", "its", "they", "them", "their", "we", "us", "our", "this", "that", "these",
            "those", "there", "here",
        ];
        ((1..=6).contains(&of.len()) && !of.iter().any(|word| NOBODY.contains(word))).then(|| of.join(" "))
    };
    let fact = |props: &'static [&'static str], of: &[&str]| Some(Ask::Fact { props, of: name(of)? });
    match said.as_slice() {
        ["what", "is", "full", "form" | "name" | "meaning", "of", of @ ..] | ["full", "form", "of", of @ ..] | ["what", "does", of @ .., "stand", "for"]
        | ["what", "is", of @ .., "short", "for"] | ["what", "is", of @ .., "full", "form"] => return Some(Ask::Full(name(of)?)),
        ["what", "does", of @ .., "mean"] | ["what", "is", "meaning" | "definition", "of", of @ ..] | ["define", of @ ..]
        | ["what", "is", of @ .., "meaning"] => return Some(Ask::Meaning(name(of)?)),
        ["how", "old", "is" | "was", of @ ..] | ["what", "is", "age", "of", of @ ..] => return Some(Ask::Age(name(of)?)),
        ["how", "tall" | "high", "is" | "was", of @ ..] => return fact(&["P2048", "P2044"], of),
        ["how", "long", "is", of @ ..] => return fact(&["P2043"], of),
        ["how", "big" | "large", "is", of @ ..] => return fact(&["P2046"], of),
        ["how", "many", "people", "live" | "are" | "are there", "in", of @ ..] | ["how", "many", "people", "are", "there", "in", of @ ..]
        | ["how", "many", "people", "are", "living", "in", of @ ..] | ["how", "many", "people", "in", of @ ..] => return fact(&["P1082"], of),
        ["when", "was" | "is", of @ .., "born"] | ["when", "is", of @ .., "birthday"] => return fact(&["P569"], of),
        ["when", "did", of @ .., "die"] => return fact(&["P570"], of),
        ["where", "was" | "is", of @ .., "born"] => return fact(&["P19"], of),
        ["when", "was", of @ .., "released" | "published"] | ["when", "did", of @ .., "come", "out"] => return fact(&["P577", "P571"], of),
        ["when", "was", of @ .., "founded" | "built" | "created" | "established" | "invented" | "discovered" | "made" | "formed"] => {
            return fact(&["P571", "P575"], of)
        }
        ["when", "did", of @ .., "start" | "begin"] => return fact(&["P580"], of),
        ["when", "did", of @ .., "end"] => return fact(&["P582"], of),
        ["who", "wrote", of @ ..] => return fact(&["P50", "P676"], of),
        ["who", "directed", of @ ..] => return fact(&["P57"], of),
        ["who", "invented" | "discovered", of @ ..] => return fact(&["P61"], of),
        ["who", "founded" | "started" | "created", of @ ..] => return fact(&["P112", "P170", "P178"], of),
        ["who", "painted", of @ ..] => return fact(&["P170"], of),
        ["who", "sang" | "sings", of @ ..] => return fact(&["P175"], of),
        ["who", "composed", of @ ..] => return fact(&["P86"], of),
        ["who", "owns", of @ ..] => return fact(&["P127"], of),
        ["who", "is", of @ .., "married", "to"] => return fact(&["P26"], of),
        ["what", "language" | "languages", "do", "people" | "they", "speak", "in", of @ ..] | ["what", "language", "is", "spoken", "in", of @ ..]
        | ["which", "language", "is", "spoken", "in", of @ ..] => return fact(&["P37"], of),
        _ => {}
    }
    let asked = match said.as_slice() {
        ["who" | "what" | "where", "is" | "are" | "was" | "were", rest @ ..] => rest,
        rest if rest.iter().any(|word| ["of", "in"].contains(word)) => rest,
        _ => return None,
    };
    if let Some(at) = asked.iter().position(|word| ["of", "in"].contains(word)) {
        let has = asked[..at].join(" ");
        if let Some((_, props)) = HAS.iter().find(|(names, _)| names.contains(&has.as_str())) {
            return fact(props, &asked[at + 1..]);
        }
        // "The place of birth of Einstein"
        if let Some(second) = asked[at + 1..].iter().position(|word| *word == "of").map(|n| n + at + 1) {
            let has = asked[..second].join(" ");
            if let Some((_, props)) = HAS.iter().find(|(names, _)| names.contains(&has.as_str())) {
                return fact(props, &asked[second + 1..]);
            }
        }
    }
    if asked.len() == said.len() || !can_be_described(asked) {
        return None;
    }
    Some(Ask::About(name(asked)?))
}

/// A description says what something is. "The speed of light" asks for a number instead, and "the tallest building" for a name.
fn can_be_described(asked: &[&str]) -> bool {
    const VALUES: [&str; 44] = [
        "speed", "color", "colour", "price", "cost", "number", "temperature", "weight", "mass", "distance", "name", "names", "date", "result", "results", "score", "value",
        "difference", "reason", "purpose", "use", "time", "weather", "news", "point", "boiling", "melting", "freezing", "cause", "causes", "rate", "salary", "worth",
        "password", "address", "phone", "best", "most", "first", "last", "next", "latest", "worst", "square",
    ];
    // "Tallest", but not "forest" or "Everest".
    let is_most = |word: &str| word.ends_with("est") && !["forest", "everest", "west", "northwest", "southwest", "harvest", "budapest", "test", "chest", "nest"].contains(&word);
    let of_a_value = asked.iter().any(|word| *word == "of") && asked.iter().any(|word| VALUES.contains(word));
    !asked.is_empty() && !VALUES.contains(&asked[0]) && !VALUES.contains(&asked[asked.len() - 1]) && !of_a_value && !asked.iter().any(|word| is_most(word))
}

/// "15 times 7", "20 percent of 500" and "the square root of 81".
fn sum(said: &[&str]) -> Option<Ask> {
    let said = match said {
        ["what" | "how", "is" | "much", "is", rest @ ..] | ["what", "is", rest @ ..] | ["whats", rest @ ..] | ["calculate", rest @ ..] => rest,
        rest => rest,
    };
    let read = |words: &[&str]| -> Option<f64> {
        match words {
            // From "3.5"
            [whole, part] if [whole, part].iter().all(|w| w.chars().all(|c| c.is_ascii_digit())) && part.len() != 3 => format!("{whole}.{part}").parse().ok(),
            // From "1,500"
            [first, rest @ ..] if !rest.is_empty() && first.parse::<u32>().is_ok() && rest.iter().all(|w| w.len() == 3 && w.parse::<u32>().is_ok()) => words.concat().parse().ok(),
            [whole @ .., "point", part] => format!("{}.{}", number(whole)?, number(&[part])?).parse().ok(),
            [one] if one.chars().all(|c| c.is_ascii_digit()) => one.parse().ok(),
            words => number(words).map(f64::from),
        }
    };
    let (asked, is) = if let ["square", "root", "of", of @ ..] = said {
        let of = read(of)?;
        (format!("√{}", plain(of)), of.sqrt())
    } else if let [of @ .., "squared"] = said {
        let of = read(of)?;
        (format!("{}²", plain(of)), of * of)
    } else {
        let is_sign = |word: &&str| ["plus", "minus", "times", "x", "multiplied", "divided", "over", "percent"].contains(word);
        let at = said.iter().position(|word| is_sign(word))?;
        let a = read(&said[..at])?;
        let after = &said[at + 1..];
        let after = if let ["by" | "of", rest @ ..] = after { rest } else { after };
        let b = read(after)?;
        let (sign, is) = match said[at] {
            "plus" => ("+", a + b),
            "minus" => ("−", a - b),
            "times" | "x" | "multiplied" => ("×", a * b),
            "percent" => ("% of", a / 100.0 * b),
            _ => ("÷", a / b),
        };
        let gap = if sign == "% of" { "" } else { " " };
        (format!("{}{gap}{sign} {}", plain(a), plain(b)), is)
    };
    is.is_finite().then_some(Ask::Sum { asked, is })
}

/// "Twenty percent of 350", said without a question around it.
pub(crate) fn told(said: &[&str]) -> Option<(String, String)> {
    match sum(said)? {
        Ask::Sum { asked, is } => Some((format!("{asked} ="), plain(is))),
        _ => None,
    }
}

/// "1,234.5"
pub(crate) fn plain(n: f64) -> String {
    let rounded = format!("{:.4}", n.abs());
    let (whole, part) = rounded.split_once('.').unwrap_or((&rounded, ""));
    let digits: Vec<char> = whole.chars().collect();
    let mut text = String::new();
    for (i, digit) in digits.iter().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            text.push(',');
        }
        text.push(*digit);
    }
    let part = part.trim_end_matches('0');
    format!("{}{text}{}{part}", if n < 0.0 { "−" } else { "" }, if part.is_empty() { "" } else { "." })
}

/// Whether to look before the browser opens.
pub fn is_short(question: &str) -> bool {
    read(question).is_some()
}

/// One line, or None when there is none in time.
pub fn answer(question: &str) -> Option<Answer> {
    let ask = read(question)?;
    let is_fact = matches!(ask, Ask::Fact { .. } | Ask::Age(_));
    let mut found = tauri::async_runtime::block_on(async { tokio::time::timeout(PATIENCE, look_up(ask)).await.ok()? })?;
    // "Canberra" needs its question. Its name stays when it is not quite what was heard.
    let said = words(question);
    if is_fact && words(&found.about).iter().all(|word| said.iter().any(|s| s == word || *s == format!("{word}s"))) {
        found.about = question.trim().trim_end_matches(['?', '.', '!']).to_string() + "?";
    }
    (!found.text.is_empty() && found.text.chars().count() <= LONGEST).then_some(found)
}

async fn look_up(ask: Ask) -> Option<Answer> {
    match ask {
        Ask::Sum { asked, is } => Some(Answer { about: asked, text: plain(is) }),
        Ask::Meaning(word) => {
            // One word at a time: that is all a dictionary has.
            let url = format!("https://en.wiktionary.org/api/rest_v1/page/definition/{}", word.replace(' ', "_"));
            let safe = word.chars().all(|c| c.is_alphanumeric() || c == ' ');
            let found = if safe { fetch(&url, &[]).await.ok() } else { None };
            match found.as_ref().and_then(first_meaning) {
                Some(text) => Some(Answer { about: capital(&word), text }),
                None => page(&word).await.and_then(|page| page.described()),
            }
        }
        Ask::Full(short) => {
            let page = page(&short).await?;
            Some(Answer { about: short.to_uppercase(), text: full_form(&short, &page)? })
        }
        Ask::About(name) => page(&name).await?.described(),
        Ask::Age(name) => {
            let page = page(&name).await?;
            let born = claims(&page.item, "P569").await?;
            let died = claims(&page.item, "P570").await?;
            let now = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
            let today = (i32::from(now.wYear), u32::from(now.wMonth), u32::from(now.wDay));
            Some(Answer { about: page.title, text: how_old(&born, &died, today)? })
        }
        Ask::Fact { props, of } => {
            let page = page(&of).await?;
            for prop in props {
                if let Some(text) = values(claims(&page.item, prop).await?).await {
                    return Some(Answer { about: page.title, text });
                }
            }
            None
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
struct Page {
    title: String,
    /// On Wikidata.
    item: String,
    about: String,
    begins: String,
}

impl Page {
    fn described(self) -> Option<Answer> {
        (!self.about.is_empty()).then(|| Answer { about: self.title, text: capital(&self.about) })
    }
}

async fn page(name: &str) -> Option<Page> {
    let query = [
        ("action", "query"), ("format", "json"), ("formatversion", "2"), ("redirects", "1"), ("generator", "prefixsearch"), ("gpssearch", name), ("gpslimit", "1"),
        ("prop", "description|pageprops|extracts"), ("ppprop", "wikibase_item|disambiguation"), ("exintro", "1"), ("explaintext", "1"), ("exsentences", "1"),
    ];
    read_page(&fetch("https://en.wikipedia.org/w/api.php", &query).await.ok()?, name)
}

/// Only when it is really the one that was said: the search also gives what merely begins like it.
fn read_page(found: &Value, name: &str) -> Option<Page> {
    let page = &found["query"]["pages"][0];
    let title = page["title"].as_str()?;
    let names = found["query"]["redirects"].as_array().into_iter().flatten().filter_map(|from| from["from"].as_str()).chain([title]);
    let same = |a: &str| {
        let bare = |text: &str| words(text.split(" (").next().unwrap_or(text)).join(" ").trim_start_matches("the ").to_string();
        let (a, b) = (bare(a), bare(name));
        a == b || a.replace(' ', "") == b.replace(' ', "") || b.contains(' ') && unlike(&a, &b) < 0.25
    };
    let text = |key: &str| page[key].as_str().unwrap_or_default().to_string();
    let is_list = !page["pageprops"]["disambiguation"].is_null() || title.starts_with("List of");
    (names.into_iter().any(same) && !is_list).then(|| Page {
        title: title.split(" (").next().unwrap_or(title).into(),
        item: page["pageprops"]["wikibase_item"].as_str().unwrap_or_default().into(),
        about: text("description"),
        begins: text("extract"),
    })
}

/// The title "Central processing unit", or "National Aeronautics and Space Administration (NASA)" in the first sentence.
fn full_form(short: &str, page: &Page) -> Option<String> {
    let letters: Vec<char> = short.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect();
    let fits = |some: &[&str]| -> bool {
        let small = ["and", "of", "the", "for", "in", "on", "to", "de"];
        let initials = |all: bool| -> Vec<char> {
            let parts = some.iter().flat_map(|word| word.split('-')).filter(|word| all || !small.contains(&word.to_lowercase().as_str()));
            parts.filter_map(|word| word.chars().next()?.to_lowercase().next()).collect()
        };
        initials(false) == letters || initials(true) == letters
    };
    let title: Vec<&str> = page.title.split_whitespace().collect();
    if title.len() > 1 && fits(&title) {
        return Some(page.title.clone());
    }
    let (before, _) = page.begins.split_once('(')?;
    let before: Vec<&str> = before.split_whitespace().map(|word| word.trim_matches([',', '"'])).collect();
    let from = (0..before.len()).rev().find(|from| fits(&before[*from..]) && !["and", "of", "the", "for"].contains(&before[*from]))?;
    Some(capital(&before[from..].join(" ")))
}

/// What Wikidata knows, the preferred ones first, and nothing that is over.
async fn claims(item: &str, prop: &str) -> Option<Vec<Value>> {
    if item.is_empty() {
        return None;
    }
    let query = [("action", "wbgetclaims"), ("format", "json"), ("entity", item), ("property", prop)];
    Some(read_claims(&fetch("https://www.wikidata.org/w/api.php", &query).await.ok()?, prop))
}

fn read_claims(found: &Value, prop: &str) -> Vec<Value> {
    // Without a value it is known to be so, but not when or who: then `null` stays.
    let all: Vec<&Value> = found["claims"][prop].as_array().into_iter().flatten().filter(|claim| claim["mainsnak"]["snaktype"] != "novalue").collect();
    let of_rank = |rank: &str| -> Vec<&Value> { all.iter().copied().filter(|claim| claim["rank"] == rank).collect() };
    let mut best = of_rank("preferred");
    if best.is_empty() {
        best = of_rank("normal");
        best.retain(|claim| claim["qualifiers"]["P582"].is_null());
    }
    if prop == "P1082" {
        // The latest count.
        best.sort_by_key(|claim| std::cmp::Reverse(claim["qualifiers"]["P585"][0]["datavalue"]["value"]["time"].as_str().unwrap_or_default().to_string()));
        best.truncate(1);
    }
    let value = |claim: &Value| {
        let mut value = claim["mainsnak"]["datavalue"]["value"].clone();
        let counted = claim["qualifiers"]["P585"][0]["datavalue"]["value"]["time"].as_str();
        if let (Some(year), true) = (counted.and_then(|time| time.get(1..5)), prop == "P1082" && value.is_object()) {
            value["year"] = year.into();
        }
        value
    };
    best.into_iter().map(value).collect()
}

async fn values(all: Vec<Value>) -> Option<String> {
    let first = all.first()?;
    if let Some(text) = first.as_str() {
        return Some(text.into());
    }
    if first["time"].is_string() {
        return date(first);
    }
    if first["amount"].is_string() {
        return amount(first);
    }
    let ids: Vec<&str> = all.iter().filter_map(|value| value["id"].as_str()).collect();
    // A long list is no short answer.
    if ids.is_empty() || ids.len() > 4 {
        return None;
    }
    let query = [("action", "wbgetentities"), ("format", "json"), ("ids", &ids.join("|")), ("props", "labels"), ("languages", "en|mul")];
    let found = fetch("https://www.wikidata.org/w/api.php", &query).await.ok()?;
    let label = |id: &&str| {
        let labels = &found["entities"][*id]["labels"];
        labels["en"]["value"].as_str().or(labels["mul"]["value"].as_str()).map(capital)
    };
    let names: Vec<String> = ids.iter().map(label).collect::<Option<_>>()?;
    Some(match names.as_slice() {
        [some @ .., last] if !some.is_empty() => format!("{} and {last}", some.join(", ")),
        names => names.concat(),
    })
}

fn amount(value: &Value) -> Option<String> {
    let n: f64 = value["amount"].as_str()?.parse().ok()?;
    let unit = value["unit"].as_str()?;
    let unit = match unit.rsplit('/').next()? {
        "1" => "",
        "Q11573" => " metres",
        "Q174728" => " cm",
        "Q828224" => " km",
        "Q3710" => " feet",
        "Q218593" => " inches",
        "Q253276" => " miles",
        "Q712226" => " km²",
        "Q25343" => " m²",
        "Q232291" => " square miles",
        "Q35852" => " hectares",
        _ => return None,
    };
    let n = match n {
        n if n >= 1e9 => format!("{} billion", plain((n / 1e7).round() / 100.0)),
        n if n >= 1e6 => format!("{} million", plain((n / 1e4).round() / 100.0)),
        n => plain((n * 100.0).round() / 100.0),
    };
    let year = value["year"].as_str().map(|year| format!(" ({year})")).unwrap_or_default();
    Some(format!("{n}{unit}{year}"))
}

/// From "+1950-09-17T00:00:00Z". Zero for a month or day that is not known.
fn date_of(value: &Value) -> Option<(i32, u32, u32)> {
    let time = value["time"].as_str()?;
    let precision = value["precision"].as_u64()?;
    let (sign, rest) = time.split_at(1);
    let mut parts = rest.split('T').next()?.split('-').map(|part| part.parse::<u32>().ok());
    let (year, month, day) = (parts.next()?? as i32, parts.next()??, parts.next()??);
    let year = if sign == "-" { -year } else { year };
    (precision >= 9).then_some((year, if precision >= 10 { month } else { 0 }, if precision >= 11 { day } else { 0 }))
}

fn date(value: &Value) -> Option<String> {
    let (year, month, day) = date_of(value)?;
    let year = if year < 0 { format!("{} BC", -year) } else { year.to_string() };
    Some(match (month, day) {
        (0, _) => year,
        (month, 0) => format!("{} {year}", MONTHS.get(month as usize - 1)?),
        (month, day) => format!("{day} {} {year}", MONTHS.get(month as usize - 1)?),
    })
}

/// None when the dates are not known well enough. Nobody is said to be dead, or alive, without a reason.
fn how_old(born: &[Value], died: &[Value], today: (i32, u32, u32)) -> Option<String> {
    let born = date_of(born.first()?)?;
    match died.first() {
        Some(died) => Some(format!("Died at {}", age(born, date_of(died)?)?)),
        None => Some(format!("{} years old", age(born, today)?)),
    }
}

/// In full years, when both days are known.
fn age(born: (i32, u32, u32), end: (i32, u32, u32)) -> Option<i32> {
    if born.1 == 0 || born.2 == 0 || end.1 == 0 || end.2 == 0 {
        return None;
    }
    let years = end.0 - born.0 - i32::from((end.1, end.2) < (born.1, born.2));
    (0..125).contains(&years).then_some(years)
}

/// The first one in English, without its links.
fn first_meaning(found: &Value) -> Option<String> {
    let all = found["en"].as_array()?.iter().filter_map(|part| part["definitions"].as_array()).flatten();
    let mut texts = all.filter_map(|meaning| {
        let mut text = String::new();
        let mut inside = false;
        for c in meaning["definition"].as_str()?.chars() {
            match c {
                '<' => inside = true,
                '>' => inside = false,
                c if !inside => text.push(c),
                _ => {}
            }
        }
        let text = text.replace("&nbsp;", " ").replace("&amp;", "&").replace("&#39;", "'").replace("&quot;", "\"");
        let text = text.lines().next()?.trim().trim_end_matches('.').to_string();
        (text.chars().count() > 3 && text.chars().count() <= LONGEST).then_some(text)
    });
    texts.next()
}

fn capital(text: &str) -> String {
    let mut letters = text.chars();
    letters.next().map(|first| first.to_uppercase().chain(letters).collect()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn what_a_question_is_about() {
        let fact = |props: &'static [&'static str], of: &str| Some(Ask::Fact { props, of: of.into() });
        let about = |name: &str| Some(Ask::About(name.into()));
        for (heard, ask) in [
            ("Who is the Prime Minister of India?", fact(&["P6"], "india")),
            ("Who's the current prime minister of India right now?", fact(&["P6"], "india")),
            ("Who is India's prime minister?", fact(&["P6"], "india")),
            ("What's France's capital?", fact(&["P36"], "france")),
            ("What is the capital of France?", fact(&["P36"], "france")),
            ("Tell me the capital of France.", fact(&["P36"], "france")),
            ("What is the population of New York City?", fact(&["P1082"], "new york city")),
            ("How many people live in Japan?", fact(&["P1082"], "japan")),
            ("How tall is Mount Everest?", fact(&["P2048", "P2044"], "mount everest")),
            ("When was Albert Einstein born?", fact(&["P569"], "albert einstein")),
            ("What is the date of birth of Albert Einstein?", fact(&["P569"], "albert einstein")),
            ("When did Mahatma Gandhi die?", fact(&["P570"], "mahatma gandhi")),
            ("Who wrote Harry Potter?", fact(&["P50", "P676"], "harry potter")),
            ("Who invented the telephone?", fact(&["P61"], "telephone")),
            ("How old is Elon Musk?", Some(Ask::Age("elon musk".into()))),
            ("What is the full form of CPU?", Some(Ask::Full("cpu".into()))),
            ("What does NASA stand for?", Some(Ask::Full("nasa".into()))),
            ("What does ambiguous mean?", Some(Ask::Meaning("ambiguous".into()))),
            ("Who is Narendra Modi?", about("narendra modi")),
            ("What is photosynthesis?", about("photosynthesis")),
            ("What is a black hole?", about("black hole")),
            ("Where is the Taj Mahal?", about("taj mahal")),
            // These take more than a line, or are about somebody here.
            ("What is the speed of light?", None),
            ("What is the color of C?", None),
            ("What is the tallest building in the world?", None),
            ("What is the difference between a crocodile and an alligator?", None),
            ("What is the weather in London?", None),
            ("Who are you?", None),
            ("What is my name?", None),
            ("How do I tie a tie?", None),
            ("Why is the sky blue?", None),
        ] {
            assert_eq!(read(heard), ask, "{heard}");
        }
    }

    #[test]
    fn sums() {
        for (heard, about, text) in [
            ("What is 15 times 7?", "15 × 7", "105"),
            ("What's twenty percent of 500?", "20% of 500", "100"),
            ("How much is 1,500 plus 250?", "1,500 + 250", "1,750"),
            ("What is 10 divided by 4?", "10 ÷ 4", "2.5"),
            ("What is 5 minus 8?", "5 − 8", "−3"),
            ("What is the square root of 81?", "√81", "9"),
            ("What is 12 squared?", "12²", "144"),
        ] {
            assert_eq!(answer(heard), Some(Answer { about: about.into(), text: text.into() }), "{heard}");
        }
        assert_eq!(answer("What is 5 divided by 0?"), None);
    }

    #[test]
    fn only_the_page_that_was_said() {
        let found = |title: &str, from: Option<&str>, props: Value| {
            let redirects: Vec<Value> = from.iter().map(|from| json!({ "from": from, "to": title })).collect();
            json!({ "query": { "redirects": redirects, "pages": [{ "title": title, "description": "x", "pageprops": props }] } })
        };
        let item = || json!({ "wikibase_item": "Q1" });
        assert!(read_page(&found("Central processing unit", Some("Cpu"), item()), "cpu").is_some());
        assert!(read_page(&found("The Beatles", None, item()), "beatles").is_some());
        assert_eq!(read_page(&found("Narendra Modi", None, item()), "nadindra modi").unwrap().title, "Narendra Modi");
        assert!(read_page(&found("Paris Hilton", None, item()), "paris").is_none());
        assert!(read_page(&found("Colorado", None, item()), "color of c").is_none());
        assert!(read_page(&found("Mercury", None, json!({ "disambiguation": "" })), "mercury").is_none());
        assert!(read_page(&json!({ "batchcomplete": true }), "asdf").is_none());
    }

    #[test]
    fn full_forms() {
        let page = |title: &str, begins: &str| Page { title: title.into(), item: String::new(), about: String::new(), begins: begins.into() };
        let nasa = page("NASA", "The National Aeronautics and Space Administration (NASA ) is an independent agency");
        assert_eq!(full_form("nasa", &nasa).unwrap(), "National Aeronautics and Space Administration");
        assert_eq!(full_form("cpu", &page("Central processing unit", "")).unwrap(), "Central processing unit");
        assert_eq!(full_form("atm", &page("ATM", "An automated teller machine (ATM) is a device")).unwrap(), "Automated teller machine");
        assert_eq!(full_form("ikea", &page("IKEA", "IKEA is a Swedish company")), None);
    }

    #[test]
    fn values_from_wikidata() {
        let time = |time: &str, precision: u8| json!({ "time": time, "precision": precision });
        assert_eq!(date(&time("+1950-09-17T00:00:00Z", 11)).unwrap(), "17 September 1950");
        assert_eq!(date(&time("+1950-09-00T00:00:00Z", 10)).unwrap(), "September 1950");
        assert_eq!(date(&time("-0044-00-00T00:00:00Z", 9)).unwrap(), "44 BC");
        assert_eq!(date(&time("+1900-00-00T00:00:00Z", 7)), None);
        assert_eq!(age((1971, 6, 28), (2026, 6, 27)), Some(54));
        assert_eq!(age((1971, 6, 28), (2026, 6, 28)), Some(55));
        let (born, died) = (time("+1965-11-02T00:00:00Z", 11), time("+2020-11-01T00:00:00Z", 11));
        let today = (2026, 12, 31);
        assert_eq!(how_old(&[born.clone()], &[], today).unwrap(), "61 years old");
        assert_eq!(how_old(&[born.clone()], &[died], today).unwrap(), "Died at 54");
        assert_eq!(how_old(&[born.clone()], &[time("+2020-00-00T00:00:00Z", 9)], today), None);
        assert_eq!(how_old(&[born], &[Value::Null], today), None, "dead, but nobody knows since when");
        let people = json!({ "claims": { "P1082": [
            { "rank": "normal", "mainsnak": { "snaktype": "value", "datavalue": { "value": { "amount": "+100", "unit": "1" } } }, "qualifiers": { "P585": [{ "datavalue": { "value": { "time": "+2001-01-01T00:00:00Z" } } }] } },
            { "rank": "normal", "mainsnak": { "snaktype": "value", "datavalue": { "value": { "amount": "+2500000", "unit": "1" } } }, "qualifiers": { "P585": [{ "datavalue": { "value": { "time": "+2020-01-01T00:00:00Z" } } }] } },
        ] } });
        assert_eq!(amount(&read_claims(&people, "P1082")[0]).unwrap(), "2.5 million (2020)");
        let of = |n: &str, unit: &str| amount(&json!({ "amount": n, "unit": unit }));
        assert_eq!(of("+8848.86", "http://www.wikidata.org/entity/Q11573").unwrap(), "8,848.86 metres");
        assert_eq!(of("+1326093247", "1").unwrap(), "1.33 billion");
        assert_eq!(of("+5", "http://www.wikidata.org/entity/Q999"), None);
        let claim = |id: &str, rank: &str, over: bool| {
            let mut claim = json!({ "rank": rank, "mainsnak": { "snaktype": "value", "datavalue": { "value": { "id": id } } } });
            if over {
                claim["qualifiers"] = json!({ "P582": [] });
            }
            claim
        };
        let read = |claims: Vec<Value>| read_claims(&json!({ "claims": { "P6": claims } }), "P6").iter().map(|v| v["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(read(vec![claim("old", "normal", true), claim("new", "normal", false)]), ["new"]);
        assert_eq!(read(vec![claim("old", "normal", false), claim("new", "preferred", false)]), ["new"]);
    }

    #[test]
    fn meanings_without_links() {
        let found = json!({ "en": [{ "definitions": [{ "definition": "" }, { "definition": "Open to multiple <a href=\"x\">interpretations</a>." }] }] });
        assert_eq!(first_meaning(&found).unwrap(), "Open to multiple interpretations");
    }

    /// Prints the answers to `WINDAI_TALK`, slowly, because Wikipedia turns away who asks too fast.
    #[test]
    #[ignore = "goes online"]
    fn real_answers() {
        for question in std::fs::read_to_string(std::env::var("WINDAI_TALK").unwrap()).unwrap().lines() {
            let began = std::time::Instant::now();
            let found = answer(question).map_or("-> browser".into(), |a| format!("{} | {}", a.about, a.text));
            println!("{:4} ms  {question:48} {found}", began.elapsed().as_millis());
            // It allows ten requests in a minute, and a question can take three.
            std::thread::sleep(Duration::from_secs(17));
        }
    }
}
