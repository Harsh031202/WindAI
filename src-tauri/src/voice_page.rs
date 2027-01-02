//! On a website, the names on the page decide what was meant: "Subscribe" is enough when there is such a button.

use windows::Win32::Foundation::HWND;

use crate::voice_match::{MAIN_RESULT, number, ordinal, which, words, Click, Command, Media, Tab, To, WindowAct};
use crate::voice_daily::Daily;
use crate::voice_more::More;
use crate::voice_screen::{self as screen, surrounds, Choice, Kind, Thing};

/// These change nothing: "add it to the cart", "like this video".
const DROP: [&str; 13] = ["the", "a", "an", "my", "your", "me", "it", "this", "that", "these", "those", "please", "some"];
/// Before the name of something on the page.
const VERBS: [&str; 16] = [
    "open", "go to", "take to", "show", "play", "watch", "read", "view", "see", "choose", "pick", "select", "click", "press", "sort by", "filter by",
];
/// What a thing on a page is called without its name.
const NOUNS: [&str; 31] = [
    "one", "video", "article", "post", "story", "song", "result", "item", "product", "link", "button", "page", "section", "channel", "photo",
    "picture", "comment", "chat", "conversation", "thread", "email", "message", "icon", "option", "issue",
    "question", "recipe", "movie", "game", "book", "playlist",
];
/// Those of them that a list has many of, each with a title.
const TITLED: [&str; 9] = ["one", "video", "article", "post", "story", "song", "result", "item", "product"];
/// "The video about cooking"
const ABOUT: [&str; 6] = ["about", "called", "named", "titled", "with", "from"];
/// A button that begins like this does the opposite of what the rest of its name says.
const OPPOSITE: [&str; 13] =
    ["exit", "remove", "hide", "close", "cancel", "delete", "stop", "dislike", "dont", "not", "no", "never", "without"];
const POPUPS: [&str; 6] = ["popup", "dialog", "banner", "message", "notification", "overlay"];
/// Said in passing, or what the speech model writes for a noise.
const IN_PASSING: [&str; 10] = ["you", "ok", "okay", "yes", "no", "so", "bye", "thanks", "hello", "hi"];
/// Two of these on a page lead to the same place.
const SAME_PLACE: [&str; 3] = ["sign in", "sign up", "home"];

/// What shops call the place for what you want to buy.
const CARTS: [&str; 3] = ["cart", "basket", "bag"];
/// The ways to sort a list. Said as these, and found under whatever name the site has for them.
const LOW_FIRST: &str = "price low to high";
const HIGH_FIRST: &str = "price high to low";
pub const SORT_BY: &str = "sort by";
pub const ADD_TO_CART: &str = "add to cart";
/// In the cart. With the name of what goes after it.
const REMOVE: &str = "remove from cart";

/// How well a name fits, the best first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Fit {
    Exact,
    /// "Subscribe" for "Subscribe to Blender"
    Begins,
    /// "Orders" for "Returns & Orders"
    Within,
    /// "Cooking pasta" for "How to cook the best pasta"
    AllWords,
    /// "Sort by price" for the menu "Sort by"
    Opens,
}

/// What can be clicked on the website in `front`, without the browser around it. Empty for any other app.
pub fn read(front: HWND) -> Vec<Thing> {
    if crate::voice_actions::browser_of(front).is_none() {
        return Vec::new();
    }
    let things = screen::read(front);
    only_page(front, things)
}

/// Out of everything in the window.
pub fn only_page(front: HWND, things: Vec<Thing>) -> Vec<Thing> {
    let Some(page) = screen::page_area(front) else { return Vec::new() };
    let mut things: Vec<Thing> = things.into_iter().map(|thing| screen::cut(thing, &page)).collect();
    things.retain(|thing| {
        let (x, y) = thing.middle();
        (page.left..page.right).contains(&x) && (page.top..page.bottom).contains(&y)
    });
    things
}

/// Short names to expect.
pub fn likely_names(page: &[Thing], most: usize) -> Vec<&str> {
    let mut names: Vec<&str> = Vec::new();
    // On a music site its songs come first: "Play Diamonds - Rihanna" is called Diamonds.
    let songs = playable(page).into_iter().filter_map(|i| page[i].name.split_once(' ')?.1.split(" - ").next());
    for name in songs.take(most / 2).chain(page.iter().filter(|t| t.kind != Kind::Text).map(|t| t.name.as_str())) {
        let name = name.split(" (").next().unwrap_or_default();
        let is_short = name.chars().any(char::is_alphabetic) && name.split_whitespace().count() <= 3 && name.len() <= 24;
        if is_short && !names.contains(&name) {
            names.push(name);
        }
    }
    names.truncate(most);
    names
}

/// What `heard` is about on this page, when the rules alone do not know. The text is a question to ask first.
/// `careful`: voice mode is open and hears everything, so a name alone has to be the whole name.
pub fn understand(heard: &str, rules: &[Command], page: &[Thing], careful: bool) -> Option<(Vec<Command>, Option<String>)> {
    if page.is_empty() {
        return None;
    }
    // Which button that is, the page knows better.
    let rules = if matches!(rules, [Command::More(More::Daily(Daily::Click(..)))]) { &[] } else { rules };
    let said = tokens(&words(heard).join(" "));
    if let Some(step) = sort_or_cart(&said, page).or_else(|| add_to_cart(&said, page)).or_else(|| in_cart(&said, page)) {
        return Some((vec![step], None));
    }
    if let Some(all) = several_to_cart(&said).filter(|_| is_shop(page)) {
        return Some((vec![Command::More(More::Daily(Daily::AddToCart(all)))], None));
    }
    // This always asks first.
    if empties_cart(&said, page) {
        return Some((vec![Command::More(More::Daily(Daily::EmptyCart))], None));
    }
    if let Some(found) = by_place(&said, page) {
        return Some(found);
    }
    let plain: Vec<&str> = said.iter().map(String::as_str).collect();
    let is_chat = page.iter().any(|t| t.kind == Kind::Field && tokens(&t.name).iter().any(|word| word == "message") || t.name.starts_with("Search or start a new chat"));
    if let Some((who, text)) = message(heard).filter(|_| is_chat) {
        return Some((send_to(who, text), None));
    }
    // "Choose the first account" is heard as "who's the first account".
    if let ["whos" | "who" | "choose" | "chose" | "use", nth, "account"] | ["choose" | "click" | "select" | "pick", "on", nth, "account"] = plain[..] {
        let mut accounts: Vec<&str> = page.iter().filter(|t| t.kind != Kind::Text && t.name.contains('@') && t.name.contains('.')).map(|t| t.name.as_str()).collect();
        // Some are in the list twice, as an item and as its link.
        accounts.dedup();
        if let Some(account) = ordinal(nth).and_then(|nth| accounts.get(usize::from(nth) - 1)) {
            return Some((vec![Command::Press { name: account.to_lowercase(), how: Click::Left, nth: None }], None));
        }
    }
    // "Mag the second product to guard"
    if let [_, nth, "product" | "item", "to" | "in" | "into", cart] = plain[..] {
        let is_cart = is_cart_word(cart);
        if let Some(nth) = ordinal(nth).filter(|_| is_cart && is_shop(page)) {
            let step = Command::Press { name: ADD_TO_CART.into(), how: Click::Left, nth: Some(nth) };
            return Some((vec![step], Some(format!("Add the {} product to cart", plain[1]))));
        }
    }
    // "Click on the link": which one?
    if let ["click" | "press" | "tap", "on", what] | ["click" | "press" | "tap", what] = plain[..] {
        if ["link", "button", "product", "video", "picture", "photo", "image", "song"].contains(&what) && find(page, &tokens(what), None).is_none() {
            return Some((vec![Command::Numbers(true)], None));
        }
    }
    // "Song" is heard as "zone".
    if let ["play", nth, "zone" | "sung" | "son" | "sun" | "songs" | "skin"] = plain[..] {
        return Some((vec![Command::Press { name: "song".into(), how: Click::Left, nth: Some(ordinal(nth)?) }], None));
    }
    // What plays all of it, when the page shows that.
    if let ["play", "radio" | "playlist" | "album" | "mix"] = plain[..] {
        for name in ["play all", "play"] {
            if let Some((Fit::Exact, _)) = find(page, &tokens(name), None) {
                return Some((vec![Command::Press { name: name.into(), how: Click::Left, nth: None }], None));
            }
        }
    }
    // "They read the second product": whatever the verb was, a product can be opened.
    if let [before @ .., nth, noun] = said.as_slice() {
        let is_verb = !before.is_empty() && before.len() <= 2 && !before.iter().any(|w| ["on", "of", "in", "is", "add", "remove", "delete", "i", "we", "buy"].contains(&w.as_str()));
        if rules.is_empty() && is_verb && ["product", "result", "item"].contains(&noun.as_str()) && is_shop(page) {
            if let Some(nth) = ordinal(nth).filter(|nth| find(page, std::slice::from_ref(noun), Some(*nth)).is_some()) {
                let step = Command::Press { name: noun.clone(), how: Click::Left, nth: Some(nth) };
                return Some((vec![step], Some(format!("Click on {} {noun}", said[said.len() - 2]))));
            }
        }
    }
    // "Click on" is heard as "live on" and "leak on".
    if let [verb, on, rest @ ..] = said.as_slice() {
        if ["lead", "leak", "like", "live", "lick", "quick", "clip"].contains(&verb.as_str()) && on == "on" && !rest.is_empty() {
            let click = tokens("click").into_iter().chain(rest.iter().cloned()).collect::<Vec<_>>();
            let step = nth_title(&click).or_else(|| {
                find(page, rest, None).filter(|(fit, _)| *fit <= Fit::Begins).map(|_| Command::Press { name: rest.join(" "), how: Click::Left, nth: None })
            });
            if let Some(step) = step {
                return Some((vec![step], Some(format!("Click on {}", rest.join(" ")))));
            }
        }
    }
    on_page(heard, rules, page, careful).or_else(|| {
        // Further down, where the page was not read yet.
        matches!(rules, [] | [Command::Find(_)]).then(|| nth_title(&said)).flatten().map(|step| (vec![step], None))
    })
}

/// "Send hello to Mia", "message Mia saying hello" and "click on the Mia chat and send hello": to whom, and what.
pub fn message(heard: &str) -> Option<(String, String)> {
    let all = words(heard);
    let all: Vec<&str> = all.iter().map(String::as_str).collect();
    let all = if let [rest @ .., "on" | "in", "whatsapp"] = &all[..] { rest } else { &all[..] };
    let (who, text) = match all {
        ["send" | "write" | "text", rest @ ..] if rest.contains(&"to") => {
            let at = rest.iter().rposition(|word| *word == "to")?;
            (&rest[at + 1..], &rest[..at])
        }
        ["message" | "text" | "tell", rest @ ..] => {
            let at = rest.iter().position(|word| ["saying", "that"].contains(word))?;
            (&rest[..at], &rest[at + 1..])
        }
        ["click" | "open" | "press" | "go", rest @ ..] => {
            let at = rest.windows(2).position(|two| ["and", "then"].contains(&two[0]) && ["send", "say", "write", "type"].contains(&two[1]))?;
            (&rest[..at], &rest[at + 2..])
        }
        _ => return None,
    };
    let who: Vec<&str> = who.iter().copied().filter(|word| !["on", "to", "the", "my", "chat", "chats"].contains(word)).collect();
    let text = if let ["message" | "text", text @ ..] | ["a", "message" | "text", text @ ..] = text { text } else { text };
    let is_thing = matches!(text, [] | ["this" | "that" | "it" | "them", ..] | ["the" | "my", ..]);
    let is_person = (1..=3).contains(&who.len()) && !who.iter().any(|word| ["me", "trash", "bin", "back", "everyone", "file", "box", "message", "button", "field"].contains(word));
    (is_person && !is_thing).then(|| (who.join(" "), text.join(" ")))
}

/// The last step asks first, as every "Send" does.
pub fn send_to(who: String, text: String) -> Vec<Command> {
    let press = |name: String| Command::Press { name, how: Click::Left, nth: None };
    vec![press(who), Command::Type(text), press("send".into())]
}

/// "Open the second product"
pub fn nth_title(said: &[String]) -> Option<Command> {
    let (_, name) = without_verb(said)?;
    let (nth, noun) = which(&name.iter().map(String::as_str).collect::<Vec<_>>())?;
    let [noun] = noun[..] else { return None };
    TITLED.contains(&noun).then(|| Command::Press { name: noun.into(), how: Click::Left, nth: Some(nth) })
}

/// "Add to cart", "add this to my basket" and "add the second product to cart".
fn add_to_cart(said: &[String], page: &[Thing]) -> Option<Command> {
    let words: Vec<&str> = said.iter().map(String::as_str).collect();
    let words = match &words[..] {
        ["click" | "press" | "tap", "on", rest @ ..] | ["click" | "press" | "tap", rest @ ..] => rest,
        words => words,
    };
    let (["add" | "put", what @ .., "to" | "two" | "too" | "in" | "into", cart] | ["add" | "put", what @ .., cart]) = words else { return None };
    let is_cart = is_cart_word(cart);
    if !is_cart || !is_shop(page) {
        return None;
    }
    let what = if let [what @ .., "to" | "two" | "too"] = what { what } else { what };
    let nth = match what {
        [] => None,
        // "This" is gone already.
        [one] if ["product", "item", "one"].contains(one) => None,
        [nth] => Some(ordinal(nth)?),
        what => Some(which(what).filter(|(_, noun)| matches!(noun[..], ["product" | "item" | "one" | "result"]))?.0),
    };
    Some(Command::Press { name: ADD_TO_CART.into(), how: Click::Left, nth })
}

/// Also what the speech model hears instead of "cart".
fn is_cart_word(word: &str) -> bool {
    CARTS.contains(&word) || ["card", "cards", "kart", "guard"].contains(&word)
}

/// "Add the first, second and third product to cart" and "add the first two products to cart".
fn several_to_cart(said: &[String]) -> Option<Vec<u8>> {
    let words: Vec<&str> = said.iter().map(String::as_str).filter(|word| *word != "and").collect();
    let ["add" | "put", what @ .., "product" | "products" | "item" | "items" | "ones" | "result" | "results", "to" | "two" | "too" | "in" | "into", cart] = &words[..] else { return None };
    let all = match *what {
        ["first", count] if ordinal(count).is_none() => (1..=u8::try_from(number(&[count])?).ok()?).collect(),
        _ => what.iter().map(|word| ordinal(word)).collect::<Option<Vec<u8>>>()?,
    };
    (is_cart_word(cart) && (2..=10).contains(&all.len())).then_some(all)
}

/// "Empty the cart", "remove all items" and "delete the products".
fn empties_cart(said: &[String], page: &[Thing]) -> bool {
    let words: Vec<&str> = said.iter().map(String::as_str).collect();
    let [verb, rest @ .., last] = &words[..] else { return false };
    let has_items = || !cart_items(page).is_empty();
    let to_cart = is_cart_word(last);
    // "Me and the sobbing guard", "we are the stopping cart"
    let misheard = to_cart && rest.len() <= 4 && rest.last().is_some_and(|word| ["sobbing", "stopping", "shopping"].contains(word))
        && !words.iter().any(|word| ["add", "put", "open", "go", "show", "view", "to", "on", "in", "see", "click"].contains(word));
    let all = ["all", "every", "everything", "whole", "entire", "out", "of", "from", "in", "shopping", "items", "products", "things"];
    let is_all = ["all", "everything", "items", "products", "things"].contains(last);
    let empties = ["empty", "clear", "clean", "remove", "delete", "erase"].contains(verb) && rest.iter().all(|word| all.contains(word));
    // "Remove the cart", "clear everything" and "clear all" are about something else.
    let is_sure = match *verb {
        "empty" => true,
        "clear" | "clean" => to_cart || !["all", "everything"].contains(last),
        _ => is_all || rest.iter().any(|word| ["all", "everything", "items", "products"].contains(word)),
    };
    is_shop(page) && (empties && is_sure && (to_cart || is_all && has_items()) || misheard && has_items())
}

/// What takes each thing out of the cart. Not what is saved for later, which is below it.
pub fn cart_items(page: &[Thing]) -> Vec<usize> {
    let is_later = |t: &&Thing| {
        let name = tokens(&t.name);
        name.starts_with(&tokens("saved for later")) || t.kind != Kind::Text && name.starts_with(&tokens("move to cart"))
    };
    let later = page.iter().filter(is_later).map(|t| t.at.top).min().unwrap_or(i32::MAX);
    let all: Vec<usize> = removers(page).into_iter().map(|(i, _)| i).filter(|i| page[*i].at.bottom <= later).collect();
    all.iter().copied().filter(|i| !all.iter().any(|j| surrounds(page, *i, *j))).collect()
}

/// The names of these products, counted from where the page is scrolled to.
pub fn product_names(page: &[Thing], all: &[u8]) -> Vec<String> {
    let name = |nth: &u8| match choose(page, "product", Some(*nth)) {
        Choice::One(i) => Some(page[i].name.clone()),
        _ => None,
    };
    all.iter().filter_map(name).collect()
}

/// The button that buys the product with this name.
pub fn buys_called(page: &[Thing], name: &str) -> Option<usize> {
    (1..=u8::MAX).map_while(|nth| match choose(page, "product", Some(nth)) {
        Choice::One(i) => Some((nth, i)),
        _ => None,
    }).find(|(_, i)| page[*i].name == name).and_then(|(nth, _)| buys(page, nth))
}

/// "Remove this item" and "remove Surf Excel", where there is a button for it in the cart.
fn in_cart(said: &[String], page: &[Thing]) -> Option<Command> {
    let [verb, what @ ..] = said else { return None };
    let removes = ["remove", "delete"].contains(&verb.as_str());
    // "Remove this from card" and "remove Surf Excel from my cart"
    let what = match what {
        [what @ .., from, cart] if ["from", "in"].contains(&from.as_str()) && is_cart_word(cart) => what,
        what => what,
    };
    let item = tokens("item");
    let what = if what.is_empty() && said.len() > 2 { &item[..] } else { what };
    let (name, nth) = match what {
        _ if !removes || what.is_empty() || what.len() > 6 => return None,
        [one] if ["item", "product"].contains(&one.as_str()) => (REMOVE.to_string(), None),
        what => {
            let what: Vec<&str> = what.iter().map(String::as_str).collect();
            match which(&what) {
                Some((nth, noun)) if matches!(noun[..], ["item" | "product" | "one"]) => (REMOVE.to_string(), Some(nth)),
                _ => (format!("{REMOVE} {}", what.join(" ")), None),
            }
        }
    };
    find(page, &tokens(&name), nth)?;
    Some(Command::Press { name, how: Click::Left, nth })
}

/// "Click on back" where the page has no such button, and "click on the top right button", which asks.
fn by_place(said: &[String], page: &[Thing]) -> Option<(Vec<Command>, Option<String>)> {
    let said: Vec<&str> = said.iter().map(String::as_str).collect();
    let (["click" | "press" | "tap", "on", name @ ..] | ["click" | "press" | "tap", name @ ..]) = &said[..] else { return None };
    let name = if let [name @ .., "button" | "icon"] = name { name } else { name };
    let (up, right) = match name {
        ["refresh" | "reload"] | ["refresh" | "reload", "again"] => {
            let none = find(page, &tokens(name[0]), None).is_none_or(|(_, found)| found.is_empty());
            let step = if none { Command::Tab(Tab::Reload) } else { Command::Press { name: name[0].into(), how: Click::Left, nth: None } };
            return Some((vec![step], None));
        }
        ["back"] | ["forward"] => {
            let way = if name == ["back"] { Tab::Back } else { Tab::Forward };
            let none = find(page, &tokens(name[0]), None).is_none_or(|(_, found)| found.is_empty());
            return none.then(|| (vec![Command::Tab(way)], None));
        }
        ["top" | "upper", side @ ("right" | "left")] => (true, *side == "right"),
        ["bottom" | "lower", side @ ("right" | "left")] => (false, *side == "right"),
        _ => return None,
    };
    let buttons = page.iter().filter(|t| matches!(t.kind, Kind::Button | Kind::Link) && !t.name.trim().is_empty());
    let (x, y) = (if right { 1 } else { -1 }, if up { -1 } else { 1 });
    let found = buttons.max_by_key(|t| t.middle().0 * x + t.middle().1 * y)?;
    Some((vec![Command::Press { name: tokens(&found.name).join(" "), how: Click::Left, nth: None }], Some(format!("Click on {}", found.name.trim()))))
}

/// The buttons that take something out of the cart, each with the words of its name.
fn removers(page: &[Thing]) -> Vec<(usize, Vec<String>)> {
    let button = |i: usize| {
        let name = tokens(&page[i].name);
        let removes = name.first().is_some_and(|word| ["remove", "delete"].contains(&word.as_str()));
        (removes && matches!(page[i].kind, Kind::Button | Kind::Link)).then_some((i, name))
    };
    let all: Vec<(usize, Vec<String>)> = (0..page.len()).filter_map(button).collect();
    // Amazon has two for each product, with the same long name.
    let again = |i: usize| all[i].1.len() > 2 && all[i + 1..].iter().any(|(_, name)| *name == all[i].1);
    (0..all.len()).filter(|i| !again(*i)).map(|i| all[i].clone()).collect()
}

/// The button that buys the `nth` product: the closest one below its title.
fn buys(page: &[Thing], nth: u8) -> Option<usize> {
    let Choice::One(title) = choose(page, "product", Some(nth)) else { return None };
    let titles: Vec<usize> = (1..=u8::MAX).map_while(|nth| match choose(page, "product", Some(nth)) {
        Choice::One(i) => Some(i),
        _ => None,
    }).collect();
    let column = |i: usize| page[title].at.left < page[i].at.right && page[i].at.left < page[title].at.right;
    let below = |i: &usize| column(*i) && page[*i].at.top >= page[title].at.top && *i != title;
    let next = titles.into_iter().filter(below).map(|i| page[i].at.top).filter(|top| *top > page[title].at.top).min().unwrap_or(i32::MAX);
    let adds = |i: &usize| page[*i].kind != Kind::Text && matches!(tokens(&page[*i].name).as_slice(), [add, to, cart, ..] if add == "add" && to == "to" && CARTS.contains(&cart.as_str()));
    (0..page.len()).filter(adds).filter(below).filter(|i| page[*i].at.top < next).min_by_key(|i| page[*i].at.top)
}

/// Whether something can be bought here.
pub fn is_shop(page: &[Thing]) -> bool {
    page.iter().any(|t| t.kind != Kind::Text && tokens(&t.name).iter().any(|word| CARTS.contains(&word.as_str())))
}

/// "Open my cart" and "sort by price, low to high". Both can be out of sight. `page`: to know what was misheard.
pub fn sort_or_cart(said: &[String], page: &[Thing]) -> Option<Command> {
    let press = |name: &str| Command::Press { name: name.into(), how: Click::Left, nth: None };
    if let Some((_, name)) = without_verb(said) {
        let extra = |word: &String| ["on", "shopping", "icon", "button", "page"].contains(&word.as_str());
        let name: Vec<&String> = name.iter().filter(|word| !extra(word)).collect();
        let is_card = |word: &str| ["card", "kart"].contains(&word) && is_shop(page) && !page.iter().any(|t| t.kind != Kind::Text && tokens(&t.name) == [word]);
        if matches!(name[..], [one] if CARTS.contains(&one.as_str()) || is_card(one)) {
            return Some(press("cart"));
        }
    }
    let by = match said {
        [sort, rest @ ..] if ["sort", "arrange", "order"].contains(&sort.as_str()) => match rest.iter().position(|word| word == "by") {
            Some(by) => &rest[by + 1..],
            // "Sort from price high to low"
            None if sort != "order" && rest.iter().any(|word| ["price", "prices", "cheapest", "expensive"].contains(&word.as_str())) => rest,
            None => return None,
        },
        [sort, by, rest @ ..] if by == "by" && !page.is_empty() && ["sard", "sarred", "sorted", "sorting", "short", "start", "sought", "salt", "sword", "sorts"].contains(&sort.as_str()) => rest,
        [rest @ .., first] if first == "first" => without_verb(rest).map_or(rest, |(_, rest)| rest),
        _ => return None,
    };
    if by.len() > 6 || by.iter().any(|word| ["and", "then"].contains(&word.as_str())) {
        return None;
    }
    // "No too high" and "high too law"
    let by: Vec<String> = by.iter().map(|word| if ["no", "lo", "law", "know", "slow"].contains(&word.as_str()) { "low".into() } else { word.clone() }).collect();
    let by = by.as_slice();
    // Without a direction, most people want the cheapest first.
    Some(press(if matches!(by, [one] if one == "price") { LOW_FIRST } else { order_of(by)? }))
}

/// Whether this is a way to sort, which can be in a list that has to be opened first.
pub fn is_order(name: &str) -> bool {
    order_of(&tokens(name)) == Some(name)
}

/// The verb before the name of something, and the name.
fn without_verb(said: &[String]) -> Option<(&[String], &[String])> {
    (1..=2).rev().find(|n| said.len() > *n && is_verb(&said[..*n])).map(|n| said.split_at(n))
}

/// What a list is sorted by, in the words of people and of websites.
fn order_of(name: &[String]) -> Option<&'static str> {
    let at = |any: &[&str]| name.iter().position(|word| any.contains(&word.as_str()));
    let has = |any: &[&str]| at(any).is_some();
    if has(&["rating", "ratings", "rated", "review", "reviews"]) {
        return Some("customer rating");
    }
    if let (Some(cheap), Some(dear)) = (at(&["cheapest", "cheaper", "cheap"]), at(&["expensive", "costliest"])) {
        return Some(if cheap < dear { LOW_FIRST } else { HIGH_FIRST });
    }
    if has(&["cheapest", "cheaper"]) {
        return Some(LOW_FIRST);
    }
    if has(&["expensive", "costliest"]) {
        return Some(HIGH_FIRST);
    }
    let (low, high) = (at(&["low", "lowest", "ascending"]), at(&["high", "highest", "descending"]));
    match (low, high) {
        (Some(low), Some(high)) => return Some(if low < high { LOW_FIRST } else { HIGH_FIRST }),
        (Some(_), None) if has(&["price"]) => return Some(LOW_FIRST),
        (None, Some(_)) if has(&["price"]) => return Some(HIGH_FIRST),
        _ => {}
    }
    // The names from here have to lead to themselves, see `is_order`.
    for (words, order) in [
        (&["newest", "latest", "arrivals", "recent"][..], "newest"),
        (&["popularity", "popular", "bestselling", "bestsellers", "sellers"], "popularity"),
        (&["discount", "discounts"], "discount"),
        (&["relevance", "featured", "recommended"], "relevance"),
    ] {
        if has(words) {
            return Some(order);
        }
    }
    None
}

/// The ways to sort that can be seen: an open list, or a row of them. Empty without one for the price, because
/// "Customer reviews" and "Bestsellers" alone are something else.
fn orders(page: &[Thing]) -> Vec<(usize, &'static str)> {
    let found = all_orders(page);
    if found.iter().any(|(_, order)| [LOW_FIRST, HIGH_FIRST].contains(order)) { found } else { Vec::new() }
}

/// The way to sort in a list that was just opened, where `before` is what was there already. Comments have no price.
pub fn in_list<'a>(now: &'a [Thing], before: &[Thing], order: &str) -> Option<&'a Thing> {
    let is_new = |i: usize| !before.iter().any(|old| old.name == now[i].name);
    all_orders(now).into_iter().find(|(i, found)| *found == order && is_new(*i)).map(|(i, _)| &now[i])
}

fn all_orders(page: &[Thing]) -> Vec<(usize, &'static str)> {
    let of = |thing: &Thing| {
        let name = tokens(&thing.name);
        let is_number = |word: &String| word.chars().all(|c| c.is_numeric());
        let fits = !thing.heading && name.len() <= 7 && name[..name.len().min(1)] != ["sort"] && !name.iter().any(is_number);
        fits.then(|| order_of(&name)).flatten()
    };
    (0..page.len()).filter_map(|i| Some((i, of(&page[i])?))).collect()
}

/// "Cart", "0 items in cart" and "Shopping Basket (3)", but not "Add to cart".
fn is_cart(thing: &Thing) -> bool {
    const AROUND: [&str; 12] = ["item", "items", "in", "shopping", "view", "go", "to", "open", "show", "with", "total", "empty"];
    let name = tokens(&thing.name);
    let known = |word: &String| CARTS.contains(&word.as_str()) || AROUND.contains(&word.as_str()) || word.chars().all(|c| c.is_numeric());
    thing.kind != Kind::Text && name.iter().any(|word| CARTS.contains(&word.as_str())) && name.iter().all(known)
}

/// The long links of a page, to notice when a list has changed.
pub fn titles(front: HWND) -> Vec<String> {
    read(front).into_iter().filter(|t| t.kind == Kind::Link && tokens(&t.name).len() >= 4).map(|t| t.name).collect()
}

/// Whether the page shows this already, or the list it is in.
pub fn is_ready(page: &[Thing], name: &str, nth: Option<u8>) -> bool {
    name == MAIN_RESULT && main_result(page, "").is_some() || choose(page, name, nth) != Choice::Nothing || is_order(name) && choose(page, SORT_BY, None) != Choice::Nothing
}

/// The result about `searched`: best from the site that is called so, then by how its title begins.
pub fn main_result(page: &[Thing], searched: &str) -> Option<usize> {
    // By number, because "result" alone is also the name of "About this result".
    let results = (1..=30).map_while(|nth| match screen::choose(page, "result", Some(nth)) {
        Choice::One(one) => Some(one),
        _ => None,
    });
    // "Caggle" is known to be Kaggle, and the search engine has found that.
    let site = match crate::voice_match::page_of(&searched.to_lowercase()) {
        Some(To::Page(address)) => address.trim_start_matches("https://").trim_start_matches("www.").split('.').next().unwrap_or_default().to_string(),
        _ => crate::voice_match::squeeze(searched),
    };
    let said = tokens(searched);
    let far = |i: &usize| {
        let title = tokens(&page[*i].name);
        let link = page.iter().find(|t| t.kind == Kind::Link && screen::encloses(&t.at, &page[*i].at)).map_or(String::new(), |t| t.name.to_lowercase());
        let is_site = !site.is_empty() && ["://", "www."].iter().any(|before| link.contains(&format!("{before}{site}.")));
        match () {
            _ if is_site => 0,
            _ if title.starts_with(&said) => 1,
            _ if said.iter().all(|word| title.contains(word)) => 2,
            _ => 3,
        }
    };
    // The first of the best.
    results.min_by_key(far)
}

/// What was searched, if this is the address of a search engine's results.
pub fn searched(address: &str) -> Option<String> {
    let address = tauri::Url::parse(address).ok()?;
    let is_search = ["google.", "bing.", "duckduckgo.", "search.brave.", "yahoo.", "ecosia.", "startpage."].iter().any(|name| address.host_str().is_some_and(|host| host.contains(name)));
    let words = address.query_pairs().find(|(key, _)| ["q", "p", "query"].contains(&key.as_ref())).map(|(_, words)| words.into_owned());
    words.filter(|words| is_search && !words.trim().is_empty())
}

/// Whether these can be anywhere on a page, and not only where it is scrolled to.
pub fn is_anywhere(name: &str, nth: Option<u8>) -> bool {
    nth.is_some() && (TITLED.contains(&name) || name == ADD_TO_CART) || name == "cart" || name == MAIN_RESULT || is_order(name)
}

/// On the part of the page that is out of sight. Scrolls there.
pub fn elsewhere(front: HWND, name: &str, nth: Option<u8>) -> Option<Thing> {
    screen::scroll_to(front, nth.is_some(), |page| match choose(page, name, nth) {
        Choice::One(i) => Some(i),
        _ => None,
    })
}

fn on_page(heard: &str, rules: &[Command], page: &[Thing], careful: bool) -> Option<(Vec<Command>, Option<String>)> {
    let press = |name: &[String], nth| Command::Press { name: name.join(" "), how: Click::Left, nth };
    let said = tokens(&words(heard).join(" "));
    let is = |some: &[&str]| said.iter().map(String::as_str).eq(some.iter().copied());
    match rules {
        [Command::Search(what)] => return search_here(what, page).map(|step| (vec![step], None)),
        [Command::Find(name), rest @ ..] if !rest.is_empty() => {
            let name = tokens(name);
            find(page, &name, None)?;
            return Some(([&[press(&name, None)], rest].concat(), None));
        }
        // "Play the first playlist"
        [Command::SearchIn { words, .. }] => {
            let words = tokens(words);
            let (nth, name) = words.split_first()?;
            let name = [&tokens("play"), name].concat();
            let nth = ordinal(nth)?;
            music(page, &name, nth)?;
            return Some((vec![press(&name, Some(nth))], None));
        }
        [] | [Command::Find(_)] | [Command::More(More::FullScreen { on: true })] => {}
        // While an ad runs, that is what to skip.
        [Command::Media(Media::Next)] if is(&["skip"]) => {
            let name = tokens("skip ad");
            return find(page, &name, None).map(|_| (vec![press(&name, None)], None));
        }
        [Command::Window(WindowAct::Maximize)] if is(&["full", "screen"]) => {}
        // A button, if there is one that is called only that.
        [Command::Media(Media::Play)] if is(&["continue"]) => {
            return find(page, &said, None).filter(|(fit, _)| *fit == Fit::Exact).map(|_| (vec![press(&said, None)], None));
        }
        _ => return None,
    }

    let first = said.first()?.as_str();
    if said.windows(2).any(|two| two == ["full", "screen"]) && ["full", "make", "put", "go", "enter", "exit"].contains(&first) {
        let name = tokens(if first == "exit" { "exit full screen" } else { "full screen" });
        return find(page, &name, None).map(|_| (vec![press(&name, None)], None));
    }
    // Also when there is none, so that the island says so.
    if is(&["next", "page"]) || is(&["go", "to", "next", "page"]) {
        return Some((vec![press(&tokens("next page"), None)], None));
    }
    if ["close", "dismiss"].contains(&first) && said.len() == 2 && POPUPS.contains(&said[1].as_str()) {
        return Some((vec![press(&tokens("close popup"), None)], None));
    }
    // "Reply to the first comment"
    if let [name @ .., to, nth, noun] = said.as_slice() {
        if ["to", "on", "of"].contains(&to.as_str()) && NOUNS.contains(&noun.as_str()) && !name.is_empty() && !is_verb(name) {
            if let Some(nth) = ordinal(nth).filter(|nth| find(page, name, Some(*nth)).is_some()) {
                return Some((vec![press(name, Some(nth))], None));
            }
        }
    }
    let (name, led) = match (2..=3).rev().find(|n| said.len() >= *n && is_verb(&said[..n - 1])) {
        Some(n) => (&said[n - 1..], true),
        None => (said.as_slice(), false),
    };
    let nth = ordinal(&name[0]).filter(|_| name.len() > 1);
    let name = if nth.is_some() { &name[1..] } else { name };
    // A button can be called "Go to channel" or "View history".
    let whole = led.then(|| find(page, &said, None)).flatten();
    let (name, nth, (fit, found)) = match (whole, find(page, name, nth)) {
        (Some(whole), part) if whole.0 <= Fit::Begins || part.is_none() => (said.as_slice(), None, whole),
        (_, part) => (name, nth, part?),
    };
    let steps = vec![press(name, nth)];
    // "See you"
    if careful && name.iter().all(|word| IN_PASSING.contains(&word.as_str())) {
        return None;
    }
    if led || !careful && fit <= Fit::Within {
        return Some((steps, None));
    }
    match (fit, found.as_slice()) {
        _ if !careful => None,
        (Fit::Exact, _) if nth.is_none() => Some((steps, None)),
        // "New notebook" for "add New Notebook", where "add" is its picture.
        (Fit::Within, [one]) if name.len() > 1 && tokens(&page[*one].name).len() <= name.len() + 1 => {
            Some((steps, Some(page[*one].name.clone())))
        }
        (Fit::Exact | Fit::Begins, [one]) if name.concat().len() >= 4 => {
            Some((steps, Some(page[*one].name.trim_end_matches('.').to_string())))
        }
        _ => None,
    }
}

fn is_verb(said: &[String]) -> bool {
    VERBS.contains(&said.join(" ").as_str())
}

/// "Search for shoes" and "search this site for shoes". Only the second one can't be about the whole web.
fn search_here(what: &str, page: &[Thing]) -> Option<Command> {
    const HERE: [&str; 7] = ["this site", "this website", "this page", "this tab", "site", "page", "here"];
    let place = |at: &str| {
        let at = at.strip_prefix("on ").or_else(|| at.strip_prefix("in ")).unwrap_or(at);
        HERE.contains(&at)
    };
    let before = what.split_once(" for ").filter(|(at, _)| place(at)).map(|(_, words)| words);
    let after = || what.rsplit_once(" on ").or_else(|| what.rsplit_once(' ')).filter(|(_, at)| place(at)).map(|(words, _)| words);
    match before.or_else(after) {
        Some(words) => Some(Command::SearchHere(words.into())),
        None => search_field(page).map(|_| Command::SearchHere(what.into())),
    }
}

/// The site's own, or the button that opens it.
pub fn search_field(page: &[Thing]) -> Option<&Thing> {
    const OTHER: [&str; 5] = ["voice", "image", "filter", "filters", "clear"];
    let named = |t: &&Thing| {
        let name = tokens(&t.name);
        // Amazon has a list "Search in" next to the field "Search Amazon.in".
        let is_scope = name.windows(2).any(|two| two == ["search", "in"]);
        name.iter().any(|word| word == "search") && !is_scope && !name.iter().any(|word| OTHER.contains(&word.as_str()))
    };
    let of = |kind: Kind| page.iter().filter(named).find(move |t| t.kind == kind);
    of(Kind::Field).or_else(|| of(Kind::Button).filter(|t| t.name.to_lowercase().starts_with("search")))
}

/// Like `voice_screen::choose`, for the long names that websites have.
pub fn choose(page: &[Thing], name: &str, nth: Option<u8>) -> Choice {
    match find(page, &tokens(name), nth).map(|(_, found)| found).as_deref() {
        None | Some([]) => Choice::Nothing,
        Some([one]) => Choice::One(*one),
        Some(several) => Choice::Several(several.to_vec()),
    }
}

/// The best fits. With `nth` only that one of them.
fn find(page: &[Thing], said: &[String], nth: Option<u8>) -> Option<(Fit, Vec<usize>)> {
    let counted = |fit, found: Vec<usize>| match nth {
        Some(nth) => found.get(usize::from(nth) - 1).map(|one| (fit, vec![*one])),
        None => Some((fit, found)),
    };
    let first = |found: Option<usize>| found.map(|one| (Fit::Exact, vec![one]));
    match said.join(" ").as_str() {
        // Never an "Add to cart".
        "cart" if nth.is_none() => return first((0..page.len()).find(|i| is_cart(&page[*i]))),
        ADD_TO_CART if nth.is_some() => return first(nth.and_then(|nth| buys(page, nth))),
        what if what.starts_with(REMOVE) => {
            let what = &said[tokens(REMOVE).len()..];
            let all = removers(page);
            let named: Vec<usize> = all.iter().filter(|(_, name)| what.iter().all(|word| name[1..].contains(word))).map(|(i, _)| *i).collect();
            let inner = named.iter().copied().filter(|i| !named.iter().any(|j| surrounds(page, *i, *j))).collect();
            return counted(Fit::Exact, inner).filter(|(_, found)| !found.is_empty());
        }
        SORT_BY => {
            let sorts = |t: &Thing| t.kind != Kind::Text && matches!(tokens(&t.name).as_slice(), [sort, rest @ ..] if sort == "sort" && rest.len() < 7);
            return first((0..page.len()).find(|i| sorts(&page[*i])));
        }
        order if nth.is_none() => {
            let found = orders(page).into_iter().find(|(_, found)| *found == order);
            if found.is_some() {
                return first(found.map(|(i, _)| i));
            }
        }
        _ => {}
    }
    if let Some(one) = nth.and_then(|nth| music(page, said, nth)) {
        return Some((Fit::Within, vec![one]));
    }
    // Without any, "Search songs, albums, artists" is not the first album.
    if nth.is_some() && matches!(said, [one] if ["album", "playlist"].contains(&one.as_str())) && !playable(page).is_empty() {
        return None;
    }
    if let ([noun], Some(_)) = (said, nth) {
        if TITLED.contains(&noun.as_str()) {
            // "1-48 of over 50,000 results" is a heading too, and the only one while a shop is still loading.
            let leads = |one: usize| page.iter().any(|t| t.kind == Kind::Link && screen::encloses(&t.at, &page[one].at));
            return match screen::choose(page, "result", nth) {
                Choice::One(one) if !["product", "item"].contains(&noun.as_str()) || leads(one) => Some((Fit::Within, vec![one])),
                // A site without headings: there the titles are the long links.
                _ if !page.iter().any(|t| t.heading) => {
                    // Prices, and Chrome's own words for a picture without a name.
                    const NO_TITLE: [&str; 5] = ["To get missing image descriptions", "₹", "$", "€", "£"];
                    let is_title = |t: &Thing| {
                        t.kind == Kind::Link && tokens(&t.name).len() >= 4 && !NO_TITLE.iter().any(|no| t.name.starts_with(no))
                    };
                    // The picture has the whole name, and the title below it only the beginning.
                    let mut seen: Vec<&str> = Vec::new();
                    let titles = (0..page.len()).filter(|i| is_title(&page[*i])).filter(|i| {
                        let name = page[*i].name.trim_end_matches("...").trim_end_matches('…');
                        let again = seen.iter().any(|other| other.starts_with(name));
                        seen.push(&page[*i].name);
                        !again
                    });
                    counted(Fit::Within, titles.collect())
                }
                _ => None,
            };
        }
    }
    let mut ways = vec![said];
    if let Some(at) = said.iter().position(|word| ABOUT.contains(&word.as_str())) {
        if at > 0 && said[..at].iter().all(|word| NOUNS.contains(&word.as_str())) {
            ways.push(&said[at + 1..]);
        }
    }
    // Those two have names of their own, see `fit`: "next" alone can be the next video.
    let mut less = if ["next page", "close popup"].contains(&said.join(" ").as_str()) { &[] } else { said };
    while let [rest @ .., last] = less {
        // "Subscribe to this channel", but "sign in" is no "sign".
        let hangs = less.len() < said.len() && ["to", "on", "in"].contains(&last.as_str());
        if !hangs && !NOUNS.contains(&last.as_str()) {
            break;
        }
        less = rest;
        ways.push(less);
    }
    ways.into_iter().filter(|way| !way.is_empty() && !is_only_noun(way)).find_map(|way| {
        let fits: Vec<(Fit, usize)> =
            (0..page.len()).filter(|i| page[*i].kind != Kind::Text).filter_map(|i| Some((fit(&page[i], way)?, i))).collect();
        let best = fits.iter().map(|(fit, _)| *fit).min()?;
        let found: Vec<usize> = fits.iter().filter(|(fit, _)| *fit == best).map(|(_, i)| *i).collect();
        let is_outer = |i: &usize| found.iter().any(|j| surrounds(page, *i, *j));
        let inner = found.iter().copied().filter(|i| !is_outer(i));
        // A product has its picture and its title as two links to one place.
        let mut seen: Vec<Vec<String>> = Vec::new();
        let once = inner.filter(|i| {
            let name = tokens(&page[*i].name);
            let one_place = name.len() >= 4 || SAME_PLACE.contains(&name.join(" ").as_str());
            let again = one_place && seen.contains(&name);
            seen.push(name);
            !again
        });
        counted(best, once.collect())
    })
}

/// The "Play Diamonds - Rihanna" buttons of a music site, as they are read. Empty for other sites.
pub fn playable(page: &[Thing]) -> Vec<usize> {
    // Of the player, or for a whole list.
    const NO_NAME: [&str; 6] = ["all", "next", "video", "music", "pause", "on"];
    let named = |t: &Thing| {
        let name = tokens(&t.name);
        t.kind == Kind::Button && name.len() > 1 && ["play", "pause"].contains(&name[0].as_str()) && !NO_NAME.contains(&name[1].as_str())
    };
    let found: Vec<usize> = (0..page.len()).filter(|i| named(&page[*i])).collect();
    if found.iter().all(|i| page[*i].name == page[found[0]].name) {
        return Vec::new();
    }
    in_rows(page, found)
}

/// Row by row, also when the pictures in a row are not equally high.
fn in_rows(page: &[Thing], mut all: Vec<usize>) -> Vec<usize> {
    all.sort_by_key(|i| page[*i].at.top);
    let mut rows: Vec<Vec<usize>> = Vec::new();
    for i in all {
        match rows.last_mut().filter(|row| page[i].at.top < page[row[0]].at.bottom) {
            Some(row) => row.push(i),
            None => rows.push(vec![i]),
        }
    }
    rows.iter_mut().for_each(|row| row.sort_by_key(|i| page[*i].at.left));
    rows.concat()
}

/// "The first song" and "the second playlist" on a music site. With "play" before it, what plays it.
fn music(page: &[Thing], said: &[String], nth: u8) -> Option<usize> {
    let (plays, noun) = match said {
        [noun] => (false, noun.as_str()),
        [play, noun] if play == "play" => (true, noun.as_str()),
        _ => return None,
    };
    let songs = playable(page);
    let is = |i: usize, what: &str| page[i].name.trim().eq_ignore_ascii_case(what);
    let new_list = (0..page.len()).find(|i| is(*i, "new playlist") || is(*i, "create playlist")).map(|i| page[i].at);
    // Below "New playlist" is the list of the user's own.
    let is_own = |i: &usize| new_list.is_some_and(|new| page[*i].at.top >= new.bottom && (new.left..new.right).contains(&page[*i].middle().0));
    // A song says "Song" beside or below its button.
    let button_of = |label: usize| {
        let (at, (x, y)) = (&page[label].at, page[label].middle());
        let near = songs.iter().copied().filter(|i| {
            let button = &page[*i].at;
            let beside = button.right <= at.left && (button.top - 30..button.bottom + 30).contains(&y);
            let below = button.bottom <= at.top && at.top - button.bottom < 250 && (at.left - 30..at.left + 250).contains(&page[*i].middle().0);
            beside || below
        });
        near.min_by_key(|i| {
            let (a, b) = page[*i].middle();
            (a - x).pow(2) + (b - y).pow(2)
        })
    };
    let labelled = |what: &[&str]| -> Vec<usize> {
        (0..page.len()).filter(|i| page[*i].kind == Kind::Text && what.iter().any(|what| is(*i, what))).filter_map(button_of).collect()
    };
    // The name of what a button plays.
    let title_of = |button: usize| {
        let plays = tokens(&page[button].name);
        let is_title = |i: &usize| {
            let name = tokens(&page[*i].name);
            page[*i].kind == Kind::Link && !name.is_empty() && plays[1..].starts_with(&name)
        };
        (0..page.len()).find(is_title).unwrap_or(button)
    };
    let found = match noun {
        "one" | "song" | "track" | "result" | "item" | "video" => {
            let lists = labelled(&["playlist", "album", "podcast", "episode", "artist"]);
            let all: Vec<usize> = songs.iter().copied().filter(|i| !is_own(i)).collect();
            let single: Vec<usize> = all.iter().copied().filter(|i| !lists.contains(i)).collect();
            if noun != "one" && noun != "item" && !single.is_empty() { single } else { all }
        }
        "playlist" | "album" => {
            let mut found = in_rows(page, labelled(&[noun]));
            found.dedup();
            if !plays {
                found.iter_mut().for_each(|i| *i = title_of(*i));
            }
            if found.is_empty() && noun == "playlist" {
                let own = |kind: Kind| (0..page.len()).filter(|i| page[*i].kind == kind && !page[*i].name.is_empty() && is_own(i)).collect::<Vec<_>>();
                found = [Kind::Link, Kind::Item, Kind::Button].into_iter().map(own).find(|all| !all.is_empty()).unwrap_or_default();
                found = in_rows(page, found);
            }
            found
        }
        _ => return None,
    };
    found.get(usize::from(nth) - 1).copied()
}

fn is_only_noun(said: &[String]) -> bool {
    is_verb(said) || matches!(said, [one] if NOUNS.contains(&one.as_str()))
}

fn fit(thing: &Thing, said: &[String]) -> Option<Fit> {
    let is_cross = ["×", "✕", "✖", "x", "X"].contains(&thing.name.trim());
    let mut name = tokens(&thing.name);
    let mut said = said.to_vec();
    let has_shortcut = thing.name.trim_end().ends_with(')');
    let list = |some: &[String]| some.join(" ");
    let named = list(&name);
    match list(&said).as_str() {
        "next page" => {
            return match named.as_str() {
                _ if holds(&name, &said) => Some(Fit::Exact),
                // The "Next (Shift+N)" of a player is another video.
                "next" if !has_shortcut => Some(Fit::Begins),
                "older posts" => Some(Fit::Within),
                _ => None,
            }
        }
        "close popup" => {
            let closes = name.len() <= 2 && name.first().is_some_and(|word| ["close", "dismiss"].contains(&word.as_str()));
            return match named.as_str() {
                _ if is_cross || closes => Some(Fit::Exact),
                "no thanks" | "not now" | "maybe later" => Some(Fit::Begins),
                _ => None,
            };
        }
        "search bar" | "search box" | "search field" | "search" if thing.kind == Kind::Field => {
            return search_field(std::slice::from_ref(thing)).map(|_| Fit::Exact);
        }
        _ => {}
    }
    if name.is_empty() {
        return None;
    }
    if let [page, number] = said.as_slice() {
        if page == "page" && number.parse::<u32>().is_ok() && name == [number.clone()] {
            return Some(Fit::Begins);
        }
    }
    // "Accept the cookies" is "Accept all", and "skip the ad", which the speech model also writes as "add", is "Skip".
    for (verbs, more) in [(&["accept", "allow", "reject", "decline"][..], &["all", "cookie", "cookies"][..]), (&["skip"], &["ad", "ads", "add"])] {
        if said.len() > 1 && verbs.contains(&said[0].as_str()) && said[1..].iter().all(|word| more.contains(&word.as_str())) {
            name.retain(|word| !more.contains(&word.as_str()));
            said.truncate(1);
            let fits = name == said || (said[0] != "skip" && name.starts_with(&said));
            return fits.then_some(Fit::Exact);
        }
    }
    if name == said {
        return Some(Fit::Exact);
    }
    let opposite = |all: &[String]| all.iter().any(|word| OPPOSITE.contains(&word.as_str()));
    if opposite(&name[..name.len().min(2)]) && !opposite(&said) {
        return None;
    }
    if name.starts_with(&said) {
        return Some(Fit::Begins);
    }
    if holds(&name, &said) {
        return Some(Fit::Within);
    }
    if said.iter().all(|word| name.iter().any(|other| same_stem(word, other))) {
        return Some(Fit::AllWords);
    }
    let opens = name.len() > 1 && matches!(thing.kind, Kind::Button | Kind::Field) && said.starts_with(&name);
    opens.then_some(Fit::Opens)
}

fn holds(name: &[String], said: &[String]) -> bool {
    name.windows(said.len()).any(|part| part == said)
}

/// "Cook" and "cooking"
fn same_stem(a: &str, b: &str) -> bool {
    const ENDS: [&str; 7] = ["", "s", "es", "ed", "er", "ing", "e"];
    let stem: String = a.chars().zip(b.chars()).take_while(|(x, y)| x == y).map(|(x, _)| x).collect();
    a == b || stem.chars().count() >= 4 && ENDS.contains(&&a[stem.len()..]) && ENDS.contains(&&b[stem.len()..])
}

/// The words that count, with one spelling for what sites write in several. Without the key in "Full screen (f)".
pub fn tokens(text: &str) -> Vec<String> {
    let text = match text.trim_end().strip_suffix(')').and_then(|t| t.rsplit_once('(')) {
        Some((name, _)) if !name.trim().is_empty() => name,
        _ => text,
    };
    let plain = text.to_lowercase().replace(['\'', '’'], "");
    let plain: String = plain.chars().map(|c| if c.is_alphanumeric() { c } else { ' ' }).collect();
    let mut plain = format!(" {} ", plain.split_whitespace().filter(|word| !DROP.contains(word)).collect::<Vec<_>>().join(" "));
    for (from, to) in [("log in", "sign in"), ("login", "sign in"), ("signin", "sign in"), ("fullscreen", "full screen"), ("pop up", "popup")] {
        plain = plain.replace(&format!(" {from} "), &format!(" {to} "));
    }
    let mut all: Vec<String> = plain.split_whitespace().map(String::from).collect();
    if let [.., page, last] = all.as_mut_slice() {
        if let Some(number) = number(&[last.as_str()]).filter(|_| page == "page") {
            *last = number.to_string();
        }
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gemma::Gemma;
    use crate::voice_match::{Scroll, To};
    use windows::Win32::Foundation::RECT;

    /// One below the other, the way real sites name things. `*` is a title: a link with a heading in it.
    fn page(names: &[&str]) -> Vec<Thing> {
        let mut all = Vec::new();
        for (i, name) in names.iter().enumerate() {
            let at = |inset: i32| RECT { left: inset, top: i as i32 * 40 + inset, right: 300 - inset, bottom: i as i32 * 40 + 30 - inset };
            let mut add = |name: &str, kind, heading, inset| {
                all.push(Thing { name: name.into(), kind, at: at(inset), heading, id: vec![i as i32, inset], line: String::new() });
            };
            match name.split_at(1) {
                ("*", name) => {
                    add(name, Kind::Link, false, 0);
                    add(name, Kind::Text, true, 2);
                }
                ("#", name) => add(name, Kind::Field, false, 0),
                (">", name) => {
                    add(name, Kind::Item, false, 0);
                    add(name, Kind::Link, false, 2);
                }
                _ => add(name, Kind::Button, false, 0),
            }
        }
        all
    }

    fn results() -> Vec<Thing> {
        page(&[
            "Guide", ">Video Home", "Clear search query", "#Search", "Search", "Search with your voice", ">Sign in", "Videos", "Search filters", "Newest",
            "*Street food tour of Naples by Anna Eats 212K views", "Action menu", "*How to cook the best pasta by Marco 1M views", "Action menu",
            "*Ten knife skills by Chef Lee", "Action menu",
        ])
    }

    fn video() -> Vec<Thing> {
        page(&[
            "Guide", "#Search", "Search", ">Sign in", "Pause (k)", "Next (SHIFT+n)", "Mute (m)", "Skip Ad", "Subtitles/closed captions (c)", "Settings",
            "Full screen (f)", "Subscribe to Chef Lee.", "like this video along with 1,164 other people", "Dislike this video", "Share",
            "Comments", "Reply", "Reply", "Account profile picture", ">Your profile",
        ])
    }

    fn shop() -> Vec<Thing> {
        page(&[
            "Open All Categories Menu", "#Search in", "#Search Shop", "Go", ">Hello, sign in Account & Lists", ">Returns & Orders", ">0 items in cart",
            "#Sort by:", "Newest", "*Quiet One headphones, over ear, black", "Add to cart", ">Midnight Blue", ">Sand Pink", "Small", "Medium", "Large",
            ">212 reviews", "Accept all", "Reject all", "Close", ">Go to next page, page 2", ">2", ">3",
        ])
    }

    fn chat() -> Vec<Thing> {
        page(&["#Search chats", ">Alex Kim See you at 8", ">Mum Call me", "#Type a message", "Send", "Main menu", ">Log in"])
    }

    enum Want {
        /// Clicks the things with these names, or shows numbers on them.
        Press(&'static [&'static str]),
        Do(Command),
        /// Not part of this yet, so it must do nothing.
        Nothing,
        /// Known to be wrong, and harmless.
        Later,
    }

    #[test]
    fn finds_the_search_field_of_amazon() {
        let page = page(&["#Search in", "#Search Amazon.in"]);
        assert_eq!(search_field(&page).map(|field| field.name.as_str()), Some("Search Amazon.in"));
        assert_eq!(search_field(&page[..1]).map(|field| &field.name), None);
    }

    fn sentences() -> Vec<(&'static str, Vec<Thing>, Want)> {
        use Want::*;
        const NAPLES: &[&str] = &["Street food tour of Naples by Anna Eats 212K views"];
        const PASTA: &[&str] = &["How to cook the best pasta by Marco 1M views"];
        const LIKE: &[&str] = &["like this video along with 1,164 other people"];
        const NEXT: &[&str] = &["Go to next page, page 2"];
        let web = |address: &str| Do(Command::Web { app: None, to: To::Page(address.into()) });
        let here = |words: &str| Do(Command::SearchHere(words.into()));
        vec![
            ("Play the first video", results(), Press(NAPLES)),
            ("Open the first video", results(), Press(NAPLES)),
            ("Play the second one", results(), Press(PASTA)),
            ("First video", results(), Press(NAPLES)),
            ("Click on the video about cooking pasta", results(), Press(PASTA)),
            ("Play the one about cooking pasta", results(), Press(PASTA)),
            ("Open the comments", video(), Press(&["Comments"])),
            ("Show me the comments", video(), Press(&["Comments"])),
            ("Comments", video(), Press(&["Comments"])),
            ("Subscribe", video(), Press(&["Subscribe to Chef Lee."])),
            ("Like this video", video(), Press(LIKE)),
            ("Skip the ad", video(), Press(&["Skip Ad"])),
            ("Skip ad", video(), Press(&["Skip Ad"])),
            ("Make the video full screen", video(), Press(&["Full screen (f)"])),
            ("Full screen", video(), Press(&["Full screen (f)"])),
            ("Go forward ten seconds", video(), Do(Command::More(More::Skip(10)))),
            ("Skip ahead 10 seconds", video(), Do(Command::More(More::Skip(10)))),
            ("Turn on captions", video(), Do(Command::More(More::Captions))),
            ("Search for lofi beats", results(), here("lofi beats")),
            ("Search lofi beats on YouTube", results(), web("https://www.youtube.com/results?search_query=lofi+beats")),
            ("Search this site for headphones", shop(), here("headphones")),
            ("Click the search bar", shop(), Press(&["Search Shop"])),
            ("Type headphones in the search bar", shop(), Later),
            ("Type headphones and press enter", shop(), Do(Command::Type("headphones".into()))),
            ("Add it to the cart", shop(), Press(&["Add to cart"])),
            ("Add to cart", shop(), Press(&["Add to cart"])),
            ("Go to my orders", shop(), Press(&["Returns & Orders"])),
            ("Open the menu", chat(), Press(&["Main menu"])),
            ("Close the pop-up", shop(), Press(&["Close"])),
            ("Close this pop-up", shop(), Press(&["Close"])),
            ("Accept the cookies", shop(), Press(&["Accept all"])),
            ("Accept all cookies", shop(), Press(&["Accept all"])),
            ("Sign in", results(), Press(&["Sign in"])),
            ("Log in", results(), Press(&["Sign in"])),
            ("Next page", shop(), Press(NEXT)),
            ("Go to page two", shop(), Press(&["2"])),
            ("Go to the next page", shop(), Press(NEXT)),
            ("Scroll down a little", shop(), Do(Command::Scroll(Scroll::Down))),
            ("Scroll down to the reviews", shop(), Later),
            ("Go to the reviews", shop(), Press(&["212 reviews"])),
            ("Sort by price", shop(), Do(Command::Press { name: LOW_FIRST.into(), how: Click::Left, nth: None })),
            ("Filter by newest", results(), Press(&["Newest"])),
            ("Select medium", shop(), Press(&["Medium"])),
            ("Choose the blue one", shop(), Press(&["Midnight Blue"])),
            ("Open the first link in a new tab", shop(), Later),
            ("Open that link", shop(), Nothing),
            ("Click the profile picture", video(), Press(&["Account profile picture"])),
            ("Go to my profile", video(), Press(&["Your profile"])),
            ("Reply to the first comment", video(), Press(&["Reply"])),
            ("Open the chat with Alex", chat(), Press(&["Alex Kim See you at 8"])),
            ("Send it", chat(), Press(&["Send"])),
            ("Send a message to Alex saying hello", chat(), Later),
            ("Read this article", shop(), Do(Command::More(crate::voice_more::More::Daily(crate::voice_daily::Daily::Read)))),
            ("Zoom in", shop(), Later),
            ("Go back", shop(), Do(Command::Tab(Tab::Back))),
            ("Stop the video", video(), Do(Command::Media(Media::Pause))),
            ("Mute the video", video(), Do(Command::Mute(true))),
        ]
    }

    /// What it does, and whether that is what was wanted.
    fn score(heard: &str, page: &[Thing], want: &Want, gemma: &mut Option<Gemma>) -> (String, bool) {
        let (steps, _, question) = crate::voice::make_sense(heard, &["Spotify".into(), "Google Chrome".into()], crate::voice_match::Waiting::Nothing, gemma, page, false);
        let pressed = match steps.first() {
            Some(Command::Press { name, nth, .. }) => match choose(page, name, *nth) {
                Choice::One(i) => vec![page[i].name.as_str()],
                Choice::Several(all) => all.iter().map(|i| page[*i].name.as_str()).collect(),
                Choice::Nothing => Vec::new(),
            },
            _ => Vec::new(),
        };
        let right = question.is_none()
            && match want {
                Want::Press(names) => pressed == *names,
                Want::Do(step) => steps.first() == Some(step),
                Want::Nothing => steps.is_empty(),
                Want::Later => false,
            };
        (format!("{steps:?} {pressed:?}"), right)
    }

    #[test]
    fn what_is_said_on_websites() {
        let wrong: Vec<String> = sentences()
            .iter()
            .filter(|(.., want)| !matches!(want, Want::Later))
            .map(|(heard, page, want)| (heard, score(heard, page, want, &mut None)))
            .filter(|(_, (_, right))| !right)
            .map(|(heard, (did, _))| format!("{heard}: {did}"))
            .collect();
        assert!(wrong.is_empty(), "{wrong:#?}");
    }

    /// With the language model behind the rules. Needs `WINDAI_GEMMA`.
    #[test]
    #[ignore = "needs the model"]
    fn websites_with_the_model() {
        let mut gemma = Some(Gemma::load(std::env::var("WINDAI_GEMMA").unwrap().as_ref()).unwrap());
        let mut right = 0;
        let all = sentences();
        for (heard, page, want) in &all {
            let (did, is_right) = score(heard, page, want, &mut gemma);
            right += usize::from(is_right);
            println!("{} {heard:42} {did}", if is_right { "ok   " } else { "WRONG" });
        }
        println!("{right} of {}", all.len());
    }

    /// The same from sound. Needs `WINDAI_GEMMA` and `WINDAI_TYPING`, a folder with 001.wav and so on (16 kHz, mono, 16 bit).
    #[test]
    #[ignore = "needs the models and recordings"]
    fn websites_by_voice() {
        use crate::listen::Listener;
        let path = |name: &str| std::path::PathBuf::from(std::env::var(name).unwrap());
        let mut gemma = Some(Gemma::load(&path("WINDAI_GEMMA")).unwrap());
        let listener = Listener::load().unwrap();
        const APPS: [&str; 10] = ["Google Chrome", "Discord", "Spotify", "Steam", "Settings", "Word", "Excel", "Paint", "Calculator", "Blender"];
        let (mut right, mut time) = (0, 0);
        for (i, (said, page, want)) in sentences().iter().enumerate() {
            let bytes = std::fs::read(path("WINDAI_TYPING").join(format!("{:03}.wav", i + 1))).unwrap();
            let start = bytes.windows(4).position(|w| w == b"data").unwrap() + 8;
            let sound: Vec<f32> =
                bytes[start..].chunks_exact(2).map(|s| i16::from_le_bytes([s[0], s[1]]) as f32 / 32768.0).collect();
            let began = std::time::Instant::now();
            let heard = listener.hear(&sound, &crate::voice::phrases(page, &APPS, &[])).unwrap();
            time += began.elapsed().as_millis();
            let (did, is_right) = score(&heard, page, want, &mut gemma);
            right += usize::from(is_right);
            if !is_right {
                println!("WRONG {said}: {heard:?} {did}");
            }
        }
        println!("{right} right, {} ms each", time / 57);
    }

    /// "loud 0.1", "pitch 1.2" (higher and faster), "noise 0.01": any of them, with commas.
    fn vary(sound: &[f32], how: &str) -> Vec<f32> {
        let mut sound = sound.to_vec();
        for (what, by) in how.split(',').filter_map(|one| one.trim().split_once(' ')) {
            let by: f32 = by.parse().unwrap();
            sound = match what {
                "loud" => sound.iter().map(|s| ((s * by).clamp(-1.0, 1.0) * 32767.0).round() / 32768.0).collect(),
                "pitch" => (0..((sound.len() - 1) as f32 / by) as usize)
                    .map(|i| {
                        let at = i as f32 * by;
                        let (from, part) = (at as usize, at.fract());
                        sound[from] * (1.0 - part) + sound[from + 1] * part
                    })
                    .collect(),
                "noise" => {
                    let mut seed = 1u32;
                    let mut random = || {
                        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                        seed as f32 / u32::MAX as f32 * 2.0 - 1.0
                    };
                    // Even noise of this width is `by` loud.
                    sound.iter().map(|s| s + random() * by * 3f32.sqrt()).collect()
                }
                _ => panic!("{what}"),
            };
        }
        sound
    }

    /// Whether recordings lead to what their words would. Needs `WINDAI_GEMMA` and `WINDAI_TYPING`, a folder
    /// with `<n>.wav` (16 kHz, mono, 16 bit) and `<n>.txt`. `WINDAI_VARY` makes other voices of them, see `vary`.
    #[test]
    #[ignore = "needs the models and recordings"]
    fn recordings_do_what_was_said() {
        use crate::listen::Listener;
        let path = |name: &str| std::path::PathBuf::from(std::env::var(name).unwrap());
        let mut gemma = Some(Gemma::load(&path("WINDAI_GEMMA")).unwrap());
        let listener = Listener::load().unwrap();
        const APPS: [&str; 10] = ["Google Chrome", "Claude", "Discord", "Spotify", "Steam", "Settings", "Word", "Excel", "Calculator", "Blender"];
        let names: Vec<String> = APPS.iter().chain(&["Notepad", "WhatsApp"]).map(|name| name.to_string()).collect();
        let page = [video(), results(), shop(), chat()].concat().into_iter().enumerate().map(|(i, mut thing)| {
            thing.at.top = i as i32 * 40;
            thing.at.bottom = thing.at.top + 30;
            thing
        });
        let page: Vec<Thing> = page.collect();
        let mut files: Vec<_> = std::fs::read_dir(path("WINDAI_TYPING")).unwrap().flatten().map(|f| f.path()).collect();
        files.retain(|f| f.extension().is_some_and(|e| e == "wav"));
        files.sort();
        let (mut right, mut time) = (0, 0);
        for file in &files {
            let bytes = std::fs::read(file).unwrap();
            let start = bytes.windows(4).position(|w| w == b"data").unwrap() + 8;
            let sound: Vec<f32> = bytes[start..].chunks_exact(2).map(|s| i16::from_le_bytes([s[0], s[1]]) as f32 / 32768.0).collect();
            let sound = vary(&sound, &std::env::var("WINDAI_VARY").unwrap_or_default());
            let mut does = |heard: &str| crate::voice::make_sense(heard, &names, crate::voice_match::Waiting::Nothing, &mut gemma, &page, true);
            let said = std::fs::read_to_string(file.with_extension("txt")).unwrap();
            let wanted = does(&said);
            let began = std::time::Instant::now();
            let closing = ["Chrome", "Claude", "Discord", "Spotify"].map(|name| format!("Close {name}"));
            let expected = crate::voice::phrases(&page, &APPS, &closing);
            let silent = crate::microphone::is_silent(&sound);
            let (heard, did) = if silent { Default::default() } else { crate::voice::hear_out(&listener, &sound, &expected, &mut does).unwrap() };
            time += began.elapsed().as_millis();
            if did.0 == wanted.0 && did.2 == wanted.2 {
                right += 1;
            } else {
                println!("WRONG {said}  {heard:?} {:?}", did.0);
            }
        }
        println!("{right} of {}, {} ms each", files.len(), time as usize / files.len());
    }

    /// From the list of what did not work.
    #[test]
    fn heard_a_little_wrong_on_a_page() {
        let press = |name: &str, nth| Command::Press { name: name.into(), how: Click::Left, nth };
        let does = |said: &str, page: &[Thing]| understand(said, &crate::voice_match::understand_all(said, &[], crate::voice_match::Waiting::Nothing), page, true);
        let cart = page(&["Delete Surf Excel Easy Wash from cart", "Save for later", ">Cart"]);
        for said in ["Remove this from card", "Remove this item from card.", "Remove this item"] {
            assert_eq!(does(said, &cart), Some((vec![press(REMOVE, None)], None)), "{said}");
        }
        assert_eq!(does("Remove Surf Excel from my cart", &cart), Some((vec![press(&format!("{REMOVE} surf excel"), None)], None)));
        assert_eq!(does("Mag the second product to guard.", &cart), Some((vec![press(ADD_TO_CART, Some(2))], Some("Add the second product to cart".into()))));
        assert_eq!(does("Click on refresh again.", &cart), Some((vec![Command::Tab(Tab::Reload)], None)));
        assert_eq!(does("Click on the link", &cart), Some((vec![Command::Numbers(true)], None)));
        assert_eq!(does("Play the third zone", &cart), Some((vec![press("song", Some(3))], None)));
        assert_eq!(does("Play this radio", &page(&["Play all", "Shuffle"])), Some((vec![press("play all", None)], None)));
        assert_eq!(does("Play this radio", &cart), None, "the rules know what to do");
    }

    #[test]
    fn the_cart_has_many_names() {
        for (names, cart) in [
            (&["Add to cart", "Add to cart", ">0 items in cart"][..], ">0 items in cart"),
            (&["Add to Basket", ">Shopping Basket (3)"], ">Shopping Basket (3)"),
            (&["Add to bag", ">Bag", "Travel bag"], ">Bag"),
        ] {
            let page = page(names);
            for say in ["Open cart", "Open my cart", "Go to the cart", "Show the shopping cart", "Click on the cart icon", "Open my basket"] {
                let (steps, question) = hear(say, &page, true).unwrap_or_else(|| panic!("{say}"));
                let [Command::Press { name, nth, .. }] = steps.as_slice() else { panic!("{say}: {steps:?}") };
                assert!(matches!(choose(&page, name, *nth), Choice::One(i) if page[i].name == cart[1..]) && question.is_none(), "{say}");
            }
        }
        // The header can be out of sight.
        let far = page(&["Add to cart", "Add to cart"]);
        assert!(matches!(&hear("Open cart", &far, false).unwrap().0[..], [Command::Press { name, .. }] if name == "cart"));
        assert_eq!(choose(&far, "cart", None), Choice::Nothing);
        assert!(hear("Put the cat in the cart", &far, true).is_none());
    }

    #[test]
    fn sorting_opens_the_list_first() {
        let names = |heard: &str, page: &[Thing]| -> Vec<String> {
            let steps = hear(heard, page, false).map(|(steps, _)| steps).unwrap_or_default();
            steps.iter().map(|step| match step { Command::Press { name, .. } => name.clone(), other => format!("{other:?}") }).collect()
        };
        let closed = page(&["#Sort by:", ">Customer Reviews", ">Bestsellers", ">907 ratings"]);
        let open = page(&["Featured", "Price: Low to High", "Price: High to Low", "Avg. Customer Review", "Newest Arrivals", "Best Sellers"]);
        for (say, order, option) in [
            ("Sort by price low to high", LOW_FIRST, "Price: Low to High"),
            ("Sort by price, low to high.", LOW_FIRST, "Price: Low to High"),
            ("Sort by low to high", LOW_FIRST, "Price: Low to High"),
            ("Sort by lowest price", LOW_FIRST, "Price: Low to High"),
            ("Sort by price", LOW_FIRST, "Price: Low to High"),
            ("Sort the products by price low to high", LOW_FIRST, "Price: Low to High"),
            ("Show the cheapest first", LOW_FIRST, "Price: Low to High"),
            ("Sort by price high to low", HIGH_FIRST, "Price: High to Low"),
            ("Most expensive first", HIGH_FIRST, "Price: High to Low"),
            ("Sort from price high to low.", HIGH_FIRST, "Price: High to Low"),
            ("Sort from high to low price", HIGH_FIRST, "Price: High to Low"),
            ("Sort price from low to high", LOW_FIRST, "Price: Low to High"),
            ("Sort from cheapest to most expensive", LOW_FIRST, "Price: Low to High"),
            ("Sort from most expensive to cheapest", HIGH_FIRST, "Price: High to Low"),
            ("Sort by newest first", "newest", "Newest Arrivals"),
            ("Sort by customer reviews", "customer rating", "Avg. Customer Review"),
            ("Sort by highest rated", "customer rating", "Avg. Customer Review"),
            ("Sort by popularity", "popularity", "Best Sellers"),
            ("Sort by relevance", "relevance", "Featured"),
        ] {
            assert_eq!(names(say, &closed), [order], "{say}");
            assert!(is_order(order));
            assert!(matches!(choose(&open, order, None), Choice::One(i) if open[i].name == option), "{say}");
            assert_eq!(choose(&closed, order, None), Choice::Nothing, "{say}");
            assert!(matches!(choose(&closed, SORT_BY, None), Choice::One(0)));
        }
        let comments = page(&["Sort by", ">Customer Reviews"]);
        let opened = page(&["Sort by", ">Customer Reviews", ">Top comments", ">Newest first"]);
        assert!(in_list(&opened, &comments, "newest").is_some_and(|thing| thing.name == "Newest first"));
        assert!(in_list(&opened, &comments, "customer rating").is_none());
        for (misheard, name) in [
            ("Sort by price, no too high.", LOW_FIRST), ("Sought by price high too low", HIGH_FIRST), ("Start by price low to high", LOW_FIRST), ("Sard by newest", "newest"), ("Open card.", "cart"), ("Open my card", "cart"),
        ] {
            assert_eq!(names(misheard, &page(&["#Sort by:", ">0 items in cart"])), [name], "{misheard}");
        }
        // "Get 5% back with the bank's card" is on many of those pages.
        assert_eq!(names("Open card", &page(&["Add to cart", ">Get 5% back with your bank card"])), ["cart"]);
        assert_ne!(names("Open card", &page(&["Add to cart", ">Card"])), ["cart"]);
        assert_ne!(names("Open gift card", &page(&["Add to cart", ">Gift card"])), ["cart"]);
        for talk in ["Safety first", "You go first", "I sort of like it", "Ladies first"] {
            assert!(hear(talk, &open, true).is_none(), "{talk}");
        }
    }

    #[test]
    fn a_button_half_beside_the_window_can_be_clicked() {
        let area = RECT { left: 0, top: 0, right: 1318, bottom: 900 };
        let at = |left, right| Thing { at: RECT { left, top: 121, right, bottom: 191 }, ..page(&["Cart"])[0].clone() };
        assert_eq!(screen::cut(at(1285, 1366), &area).middle().0, 1301);
        // Too little of it to hit, or nothing.
        assert!(screen::cut(at(1310, 1366), &area).middle().0 > 1318);
        assert!(screen::cut(at(1400, 1500), &area).middle().0 > 1318);
    }

    #[test]
    fn products_are_bought_and_taken_out_again() {
        let shop = page(&["0 items in cart", "*Red shoes", "Add to cart", "*Blue shoes", "Add to cart", "*Green shoes"]);
        let pressed = |heard: &str, page: &[Thing]| -> Vec<usize> {
            let steps = hear(heard, page, false).map(|(steps, _)| steps).unwrap_or_else(|| crate::voice_match::understand_all(heard, &[], crate::voice_match::Waiting::Nothing));
            let [Command::Press { name, nth, .. }] = &steps[..] else { panic!("{heard}: {steps:?}") };
            match choose(page, name, *nth) {
                Choice::One(i) => vec![i],
                Choice::Several(all) => all,
                Choice::Nothing => vec![],
            }
        };
        let row = |found: Vec<usize>, page: &[Thing]| found.into_iter().map(|i| page[i].at.top / 40).collect::<Vec<_>>();
        for (heard, rows) in [
            ("Add the second product to cart", &[4][..]), ("Add the second product to card.", &[4]), ("Add the first two card.", &[2]),
            ("Add number 2 to my cart", &[4]), ("Add to cart", &[2, 4]), ("Add two cards", &[2, 4]), ("Click on Add to guard.", &[2, 4]), ("Add this to the basket", &[2, 4]),
            // It has no button, and the one of another product is not meant.
            ("Add the third product to cart", &[]),
            ("Click on number 3 product.", &[5]), ("Click on product number two", &[3]), ("Open number 2", &[3]),
        ] {
            let heard = heard.replace("cards", "card");
            assert_eq!(row(pressed(&heard, &shop), &shop), rows, "{heard}");
        }
        let cart = page(&["Delete Surf Excel powder 1 kg", "Delete Red shoes", "Proceed to buy"]);
        for (heard, rows) in [("Remove Surf Excel.", &[0][..]), ("Remove this item.", &[0, 1]), ("Delete the second item", &[1]), ("Remove the red shoes", &[1])] {
            assert_eq!(row(pressed(heard, &cart), &cart), rows, "{heard}");
        }
        assert!(hear("Remove the blue hat", &cart, false).is_none());
        let twice = page(&["Delete Red shoes", "Delete Red shoes", "Delete Blue hat"]);
        assert_eq!(row(pressed("Delete the second item", &twice), &twice), [2]);
        assert_eq!(hear("They read the second product.", &shop, true).unwrap().1.as_deref(), Some("Click on second product"));
        assert_eq!(hear("Click on back.", &shop, false).unwrap().0, [Command::Tab(Tab::Back)]);
        assert!(!matches!(hear("Click on back", &page(&["Back"]), false), Some((steps, _)) if steps == [Command::Tab(Tab::Back)]));
        assert!(hear("Click on the top right button", &shop, false).unwrap().1.is_some());
        let asked = hear("Live on first product.", &shop, true).unwrap();
        assert_eq!(asked.1.as_deref(), Some("Click on first product"));
        for talk in ["Live on your own", "Like on the first day", "Based on the first product", "I bought the second product", "Add two spoons of sugar", "Remove your shoes"] {
            assert!(hear(talk, &shop, true).is_none(), "{talk}");
        }
    }

    #[test]
    fn a_shop_is_searched_and_then_used() {
        let all = |heard: &str| crate::voice_match::understand_all(heard, &[], crate::voice_match::Waiting::Nothing);
        for (and_then, name, nth) in [("sort by price low to high", LOW_FIRST, None), ("open cart", "cart", None), ("click the first product", "product", Some(1))] {
            for start in ["Search for shoes on Amazon", "Open Flipkart"] {
                let steps = all(&format!("{start} and {and_then}"));
                let press = Command::Press { name: name.into(), how: Click::Left, nth };
                assert!(matches!(&steps[..], [Command::Web { .. }, next] if *next == press), "{start} and {and_then}: {steps:?}");
            }
        }
        let both = "Sort by price low to high and open the first product";
        let steps = hear(both, &shop(), false).map_or_else(|| all(both), |(steps, _)| steps);
        assert!(matches!(&steps[..], [Command::Press { name, .. }, Command::Press { nth: Some(1), .. }] if name == LOW_FIRST), "{steps:?}");
    }

    #[test]
    fn products_further_down_count_too() {
        let top = page(&[">Home", "Menu"]);
        for (say, noun, at) in [("Open the second product", "product", 2), ("Click the first product", "product", 1), ("Open the first result", "result", 1)] {
            let rules = crate::voice_match::understand_all(say, &[], crate::voice_match::Waiting::Nothing);
            let steps = understand(say, &rules, &top, false).map_or(rules, |(steps, _)| steps);
            assert_eq!(steps, [Command::Press { name: noun.into(), how: Click::Left, nth: Some(at) }], "{say}");
            assert!(is_anywhere(noun, Some(at)));
        }
        let mut loading = page(&["*1-48 of over 50,000 results", ">Apply the filter Sony to narrow results"]);
        loading.retain(|thing| thing.kind != Kind::Link || !thing.name.starts_with('1'));
        assert_eq!(choose(&loading, "product", Some(1)), Choice::Nothing);
        // The title and its link can be equally large.
        let mut equal = page(&["*Desk lamp"]);
        equal[1].at = equal[0].at;
        assert!(matches!(choose(&equal, "product", Some(1)), Choice::One(_)));
        // Flipkart: the picture, its shortened title and the price are links.
        let mut shop = page(&[">Red shoes for running and walking", ">Blue shoes for running and walking", ">Red shoes for running...", ">₹295 ₹1,199 75% off"]);
        shop.retain(|thing| thing.kind == Kind::Link);
        assert!(matches!(choose(&shop, "product", Some(2)), Choice::One(1)));
        assert_eq!(choose(&shop, "product", Some(3)), Choice::Nothing);
    }

    fn hear(heard: &str, page: &[Thing], careful: bool) -> Option<(Vec<Command>, Option<String>)> {
        let rules = crate::voice_match::understand_all(heard, &[], crate::voice_match::Waiting::Nothing);
        understand(heard, &rules, page, careful)
    }

    #[test]
    fn open_voice_mode_is_careful() {
        let clicks = |heard: &str| matches!(hear(heard, &video(), true), Some((_, None)));
        let asks = |heard: &str| hear(heard, &video(), true).and_then(|(_, question)| question);
        assert!(clicks("Share") && clicks("Skip ad") && clicks("Open the comments"));
        assert_eq!(asks("Subscribe").as_deref(), Some("Subscribe to Chef Lee"));
        for talk in ["I will share it with you", "You", "Thank you", "See you", "Go to", "People", "I like this video", "Did you read the comments", "Next to me"] {
            assert_eq!(hear(talk, &video(), true), None, "{talk}");
        }
    }

    #[test]
    fn never_the_opposite_or_something_else() {
        let nothing = |heard: &str, names: &[&str]| assert_eq!(choose(&page(names), heard, None), Choice::Nothing, "{heard}");
        nothing("like", &["Dislike this video"]);
        nothing("full screen", &["Exit full screen (f)"]);
        nothing("cart", &["Remove from cart"]);
        nothing("skip ad", &["Skip to content"]);
        nothing("next page", &["Next (SHIFT+n)"]);
        nothing("subscribe", &["Unsubscribe"]);
        nothing("sign in", &["Sign out"]);
        nothing("go to", &["Go to next page"]);
    }

    #[test]
    fn without_a_page_nothing_changes() {
        assert_eq!(hear("Subscribe", &[], false), None);
        assert_eq!(hear("Volume up", &video(), false), None);
        assert_eq!(hear("Open the comments and scroll down", &video(), false).unwrap().0.len(), 2);
        assert_eq!(hear("Skip Add", &video(), false), hear("Skip ad", &video(), false).map(|_| {
            (vec![Command::Press { name: "skip add".into(), how: Click::Left, nth: None }], None)
        }));
        assert_eq!(hear("Skip that.", &video(), false), hear("Skip ad", &video(), false));
        assert_eq!(hear("Skip this song", &video(), false), None);
        let once = Some((vec![Command::SearchHere("lofi beats".into())], None));
        assert_eq!(hear("Search for Lofi Beats. Search for Lofi Beats.", &results(), false), once);
        assert_eq!(hear("Search the web for shoes", &shop(), false), None);
        assert_eq!(hear("Search for shoes", &page(&["Home"]), false), None, "no search field, so on the web");
    }

    #[test]
    fn a_list_without_headings() {
        let news = page(&["Search", ">Why the Moon's radio is so quiet", ">3 hours ago", ">12 comments", ">Issue: server stops after an hour"]);
        let titles = |heard: &str| match &hear(heard, &news, true).unwrap().0[0] {
            Command::Press { name, nth, .. } => choose(&news, name, *nth),
            step => panic!("{step:?}"),
        };
        let one = |start: &str| Choice::One(news.iter().position(|t| t.kind == Kind::Link && t.name.starts_with(start)).unwrap());
        assert_eq!(titles("Open the first story"), one("Why"));
        assert_eq!(titles("Open the one about the moon"), one("Why"));
        assert_eq!(titles("Open the second story"), one("Issue"));
        assert_eq!(titles("Open the issue about the server"), one("Issue"));
    }

    #[test]
    fn two_that_fit_are_shown_and_one_place_counts_once() {
        let shop = page(&["Add to cart", "Add to cart", ">Quiet One headphones over ear", ">Quiet One headphones over ear", ">Sign in", ">Sign in"]);
        assert!(matches!(choose(&shop, "add to cart", None), Choice::Several(all) if all.len() == 2));
        assert!(matches!(choose(&shop, "quiet one", None), Choice::One(_)));
        assert!(matches!(choose(&shop, "sign in", None), Choice::One(_)));
    }

    /// Prints what normal talk would click on a page. Needs `WINDAI_TALK`, and `WINDAI_PAGE` from `saves_a_page`, else the ones above.
    #[test]
    #[ignore = "a look at real sentences, not a check"]
    fn normal_talk_on_a_page() {
        let talk = std::fs::read_to_string(std::env::var("WINDAI_TALK").unwrap()).unwrap();
        let mut pages = vec![results(), video(), shop(), chat()];
        if let Ok(file) = std::env::var("WINDAI_PAGE") {
            pages = vec![saved(&file)];
        }
        for page in &pages {
            let (mut clicks, mut asks) = (0, 0);
            for heard in talk.lines() {
                match hear(heard, page, true) {
                    Some((steps, None)) if matches!(steps[0], Command::Press { .. }) => {
                        clicks += 1;
                        println!("clicks  {heard}  {steps:?}");
                    }
                    Some((_, Some(question))) => {
                        asks += 1;
                        println!("asks  {heard}  {question}");
                    }
                    _ => {}
                }
            }
            println!("{} sentences, {clicks} clicks, {asks} questions", talk.lines().count());
        }
    }

    /// As YouTube Music lists it: the pictures are not equally high, and the heading is a link too.
    #[test]
    fn the_main_result_is_what_was_searched() {
        // As Google lists it: a video first, and the site itself below.
        let found = page(&[
            "*End-To-End Data Science with Kaggle | Competition speed run? YouTube", "About this result", "*Kaggle - Wikipedia https://en.wikipedia.org", "*Kaggle: The World's AI Proving Ground Kaggle https://www.kaggle.com",
            "*How to use Kaggle https://www.coursera.org",
        ]);
        let main = |page: &[Thing], said| main_result(page, said).map(|i| page[i].name.clone()).unwrap_or_default();
        assert!(main(&found, "kaggle").contains("www.kaggle.com"));
        assert!(main(&found, "caggle").contains("www.kaggle.com"));
        assert!(main(&found[..6], "kaggle").starts_with("Kaggle - Wiki"));
        assert!(main(&found, "something else").starts_with("End-To-End"));
        assert!(main(&found, "").starts_with("End-To-End"));
        let mut dotted = found.clone();
        let mut dot = dotted.iter().find(|t| t.heading && t.name.contains("www.kaggle.com")).unwrap().clone();
        (dot.name, dot.at.right, dot.at.bottom) = ("Web result with site links".into(), dot.at.left + 2, dot.at.top + 2);
        dotted.insert(0, dot);
        assert!(main(&dotted, "kaggle").contains("www.kaggle.com"));
        assert_eq!(main_result(&chat(), "kaggle"), None);
        assert_eq!(searched("https://www.google.com/search?q=kaggle+titanic&oq=x").as_deref(), Some("kaggle titanic"));
        assert_eq!(searched("https://www.bing.com/search?q=caf%C3%A9").as_deref(), Some("café"));
        for no in ["https://www.google.com/", "https://www.kaggle.com/search?q=titanic", "https://mail.google.com/mail/u/0/#inbox", "chrome://newtab/", ""] {
            assert_eq!(searched(no), None, "{no}");
        }
        let names = ["Kaggle: The World's AI Proving Ground", "Learn more", "Competitions"].map(String::from);
        for said in ["kaggle the world ci", "ai proving round", "the worlds ai proving ground"] {
            assert_eq!(crate::voice_guess::part_of(said, &names), Some(names[0].as_str()), "{said}");
        }
        for said in ["open the door now", "learn to cook well", "what a lovely day"] {
            assert_eq!(crate::voice_guess::part_of(said, &names), None, "{said}");
        }
    }

    #[test]
    fn a_whole_cart() {
        let daily = |what| Some((vec![Command::More(More::Daily(what))], None));
        let cart = page(&[">2 items in cart", "Delete Surf Excel Easy Wash 1 kg", "Save for later", "Delete Drools Kitten Wet Mousse", "Proceed to Buy", "Saved for later (1 item)", "Delete Old Lamp", "Move to cart"]);
        assert_eq!(cart_items(&cart).iter().map(|i| cart[*i].name.as_str()).collect::<Vec<_>>(), ["Delete Surf Excel Easy Wash 1 kg", "Delete Drools Kitten Wet Mousse"]);
        for said in [
            "Empty the cart", "Empty the guard", "Empty my cart", "Clear the shopping cart", "Remove everything", "Remove all items.", "Delete items.", "Delete the products.", "Clear the items.",
            "Remove all items from the cart", "Remove everything from my cart", "Me and the sobbing guard", "We are the stopping cart",
        ] {
            assert_eq!(hear(said, &cart, true), daily(Daily::EmptyCart), "{said}");
            assert_ne!(hear(said, &chat(), true), daily(Daily::EmptyCart), "{said}");
        }
        for said in ["Remove this item", "Delete the first item", "Open the shopping cart", "Clear everything", "Remove the second product", "Go to the shopping cart", "This cart is empty", "Empty the recycle bin", "Delete Surf Excel"] {
            assert_ne!(hear(said, &cart, true), daily(Daily::EmptyCart), "{said}");
        }
        for (said, all) in [("Add the first, second, and third product to guard.", vec![1, 2, 3]), ("Add the first and second product to cart", vec![1, 2]), ("Add the first and second result to card.", vec![1, 2]), ("Put the first three items in my basket", vec![1, 2, 3])] {
            assert_eq!(hear(said, &shop(), true), daily(Daily::AddToCart(all.clone())), "{said}");
            assert_ne!(hear(said, &chat(), true), daily(Daily::AddToCart(all)), "{said}");
        }
        assert_ne!(hear("Add the first product to cart", &shop(), true), daily(Daily::AddToCart(vec![1])));
    }

    #[test]
    fn a_message_to_someone() {
        let steps = |who: &str, text: &str| send_to(who.into(), text.into());
        for (said, who, text) in [("Send hello to Mum", "mum", "hello"), ("Send I am on my way to Alex Kim", "alex kim", "i am on my way"), ("Click on Mum chat and send hi", "mum", "hi"), ("Message Mum saying see you soon", "mum", "see you soon")] {
            assert_eq!(hear(said, &chat(), true), Some((steps(who, text), None)), "{said}");
            assert!(hear(said, &shop(), true).is_none_or(|(all, _)| all != steps(who, text)), "{said}");
        }
        for said in ["Send it to Mum", "Send this to the trash", "Send", "Send it", "Click on Mum", "Send the file to Alex"] {
            assert_eq!(message(said), None, "{said}");
        }
    }

    #[test]
    fn buttons_by_their_name_alone() {
        let kaggle = page(&["add New Notebook", "Save Version", "Continue", ">Alex me@mail.com", ">Second you@mail.com"]);
        let press = |name: &str| vec![Command::Press { name: name.into(), how: Click::Left, nth: None }];
        assert_eq!(hear("New notebook", &kaggle, true), Some((press("new notebook"), Some("add New Notebook".into()))));
        assert_eq!(hear("Continue", &kaggle, true), Some((press("continue"), None)));
        assert_eq!(hear("Continue", &video(), true), None);
        assert_eq!(hear("Who's the first account?", &kaggle, true), Some((press("alex me@mail.com"), None)));
        assert_eq!(hear("Choose the second account", &kaggle, true), Some((press("second you@mail.com"), None)));
    }

    #[test]
    fn the_first_song_is_no_heading() {
        let mut page = Vec::new();
        let mut add = |name: &str, kind, heading, [left, top, right, bottom]: [i32; 4]| {
            page.push(Thing { name: name.into(), kind, at: RECT { left, top, right, bottom }, heading, id: Vec::new(), line: String::new() });
        };
        add("New playlist", Kind::Button, false, [25, 542, 275, 587]);
        add("Liked Music", Kind::Link, false, [30, 610, 270, 670]);
        add("exercise", Kind::Link, false, [30, 680, 270, 740]);
        add("Play Liked Music", Kind::Button, false, [230, 620, 260, 650]);
        add("Listen again", Kind::Text, true, [425, 250, 1777, 300]);
        add("Listen again", Kind::Link, false, [425, 250, 1777, 300]);
        add("Play Tu Aake Dekhle - King", Kind::Button, false, [1077, 377, 1127, 427]);
        add("Tu Aake Dekhle", Kind::Link, false, [1017, 505, 1140, 528]);
        add("Song", Kind::Text, false, [1017, 532, 1050, 552]);
        add("Play Amor Na Praia (SLOWED + REVERB) - Felax", Kind::Button, false, [483, 341, 533, 391]);
        add("Amor Na Praia (SLOWED + REVERB)", Kind::Link, false, [425, 432, 590, 476]);
        add("Play Chill mix", Kind::Button, false, [880, 341, 930, 391]);
        add("Chill mix", Kind::Link, false, [820, 432, 985, 476]);
        add("Playlist", Kind::Text, false, [820, 480, 870, 500]);
        add("Play Space Traveler - Lowx", Kind::Button, false, [483, 681, 533, 731]);
        add("Pause", Kind::Button, false, [930, 1004, 990, 1064]);
        let named = |name: &str, nth| match choose(&page, name, Some(nth)) {
            Choice::One(i) => page[i].name.as_str(),
            _ => "",
        };
        assert_eq!(named("song", 1), "Play Amor Na Praia (SLOWED + REVERB) - Felax");
        assert_eq!(named("song", 2), "Play Tu Aake Dekhle - King");
        assert_eq!(named("song", 3), "Play Space Traveler - Lowx");
        assert_eq!(named("song", 4), "");
        assert_eq!(named("playlist", 1), "Chill mix");
        assert_eq!(named("play playlist", 1), "Play Chill mix");
        let meant = |heard: &str| {
            let rules = crate::voice_match::understand_all(heard, &[], crate::voice_match::Waiting::Nothing);
            understand(heard, &rules, &page, false).map_or(rules, |(steps, _)| steps)
        };
        let press = |name: &str| vec![Command::Press { name: name.into(), how: Click::Left, nth: Some(1) }];
        assert_eq!(meant("Play the first song."), press("song"));
        assert_eq!(meant("Click on the first song."), press("song"));
        assert_eq!(meant("Play the first playlist."), press("play playlist"));
        assert_eq!(meant("Open the first playlist."), press("playlist"));
        assert!(likely_names(&page, 12).starts_with(&["Amor Na Praia", "Chill mix", "Tu Aake Dekhle"]));

        // Without one in the middle of the page, the own ones on the left count.
        page.retain(|thing| thing.name != "Playlist");
        assert!(matches!(choose(&page, "playlist", Some(1)), Choice::One(i) if page[i].name == "Liked Music"));
        assert!(matches!(choose(&page, "playlist", Some(2)), Choice::One(i) if page[i].name == "exercise"));
    }

    /// Prints what is meant on a real page. Needs `WINDAI_PAGE` from `saves_a_page`, and `WINDAI_TALK`.
    #[test]
    #[ignore = "a look at a real page, not a check"]
    fn on_a_real_page() {
        let page = saved(&std::env::var("WINDAI_PAGE").unwrap());
        for heard in std::fs::read_to_string(std::env::var("WINDAI_TALK").unwrap()).unwrap().lines() {
            let rules = crate::voice_match::understand_all(heard, &[], crate::voice_match::Waiting::Nothing);
            let found = understand(heard, &rules, &page, false).map(|(steps, _)| steps).or((!rules.is_empty()).then_some(rules));
            let found = found.map(|steps| match &steps[0] {
                Command::Press { name, nth, .. } => match choose(&page, name, *nth) {
                    Choice::One(i) => page[i].name.clone(),
                    Choice::Several(all) => format!("{} of them: {:?}", all.len(), all.iter().take(4).map(|i| &page[*i].name).collect::<Vec<_>>()),
                    Choice::Nothing => "not here".into(),
                },
                step => format!("{step:?}"),
            });
            println!("{heard:40} {}", found.unwrap_or_else(|| "-".into()));
        }
    }

    /// Prints for each sentence what the model alone says, and what happens in the end. Needs `WINDAI_GEMMA`, `WINDAI_TALK`
    /// and, for a page in front, `WINDAI_PAGE`.
    #[test]
    #[ignore = "a look at the model, not a check"]
    fn what_the_model_says() {
        let mut gemma = Some(Gemma::load(std::env::var("WINDAI_GEMMA").unwrap().as_ref()).unwrap());
        let page = std::env::var("WINDAI_PAGE").map(|file| saved(&file)).unwrap_or_default();
        let apps = ["Google Chrome", "Spotify", "Notepad", "Word", "WhatsApp", "Steam", "Epic Games Launcher"].map(String::from);
        for heard in std::fs::read_to_string(std::env::var("WINDAI_TALK").unwrap()).unwrap().lines() {
            let raw = gemma.as_mut().unwrap().ask(heard).unwrap_or_default();
            let kept = crate::voice_match::from_model(heard, &raw, &apps);
            let (mut steps, by_model, mut ask) = crate::voice::make_sense(heard, &apps, crate::voice_match::Waiting::Nothing, &mut gemma, &page, false);
            if steps.iter().all(|step| matches!(step, Command::Find(_))) {
                if let Some((meant, guessed)) = crate::voice::probably(heard, &apps, &page) {
                    (steps, ask) = (guessed, Some(format!("  ASKS {meant}?")));
                }
            }
            println!("{heard}\t{}\t{kept:?}\t{}{steps:?}{}", serde_json::json!(raw), if by_model { "MODEL " } else { "" }, ask.unwrap_or_default());
        }
    }

    fn saved(file: &str) -> Vec<Thing> {
        let all: Vec<(String, String, bool, [i32; 4])> = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
        let kinds = [Kind::Button, Kind::Link, Kind::Field, Kind::Tab, Kind::Box, Kind::Item, Kind::Text];
        all.into_iter()
            .map(|(name, kind, heading, [left, top, right, bottom])| Thing {
                name,
                kind: *kinds.iter().find(|k| format!("{k:?}") == kind).unwrap(),
                at: RECT { left, top, right, bottom },
                heading,
                id: Vec::new(),
                line: String::new(),
            })
            .collect()
    }
}
