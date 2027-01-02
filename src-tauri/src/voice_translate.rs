//! "Translate this page into Hindi", with Chrome's own translation. Its buttons are pressed by their name and class,
//! not with the mouse: the page can't be mixed up with them, and nothing can be in the way.

use std::time::Duration;

use windows::core::Result as Win;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::Input::KeyboardAndMouse::{VK_ESCAPE, VK_F10, VK_SHIFT, VK_SPACE};

use crate::voice_actions::{bring_forward, browser_of, reach, send, soon_in};
use crate::voice_more_actions::pick_item;
use crate::voice_guess::closest;

/// As Chrome calls them, then other names for them.
#[rustfmt::skip]
const LANGUAGES: [&str; 133] = [
    "Afrikaans", "Akan", "Albanian", "Amharic", "Arabic", "Armenian", "Assamese", "Aymara", "Azerbaijani", "Bambara", "Bangla|bengali", "Basque",
    "Belarusian", "Bhojpuri", "Bosnian", "Bulgarian", "Burmese|myanmar", "Catalan", "Cebuano", "Central Kurdish|sorani",
    "Chinese (Simplified)|chinese|mandarin|simplified chinese", "Chinese (Traditional)|traditional chinese", "Corsican", "Croatian", "Czech", "Danish",
    "Divehi|dhivehi", "Dogri", "Dutch", "English", "Esperanto", "Estonian", "Ewe", "Filipino|tagalog", "Finnish", "French", "Galician", "Ganda|luganda",
    "Georgian", "German", "Greek", "Guarani", "Gujarati", "Haitian Creole|haitian|creole", "Hausa", "Hawaiian", "Hebrew", "Hindi", "Hmong", "Hungarian",
    "Icelandic", "Igbo", "Iloko|ilocano", "Indonesian", "Irish", "Italian", "Japanese", "Javanese", "Kannada", "Kazakh", "Khmer|cambodian", "Kinyarwanda",
    "Konkani", "Korean", "Krio", "Kurdish", "Kyrgyz", "Lao", "Latin", "Latvian", "Lingala", "Lithuanian", "Luxembourgish", "Macedonian", "Maithili",
    "Malagasy", "Malay", "Malayalam", "Maltese", "Manipuri (Meitei Mayek)|manipuri|meitei", "Maori", "Marathi", "Mizo", "Mongolian", "Nepali",
    "Northern Sotho|sepedi", "Norwegian", "Nyanja|chichewa", "Odia|oriya", "Oromo", "Pashto", "Persian|farsi", "Polish", "Portuguese", "Punjabi", "Quechua",
    "Romanian", "Russian", "Samoan", "Sanskrit", "Scottish Gaelic|gaelic", "Serbian", "Shona", "Sindhi", "Sinhala|sinhalese", "Slovak", "Slovenian", "Somali",
    "Southern Sotho|sesotho", "Spanish", "Sundanese", "Swahili", "Swedish", "Tajik", "Tamil", "Tatar", "Telugu", "Thai", "Tigrinya", "Tsonga", "Turkish",
    "Turkmen", "Ukrainian", "Urdu", "Uyghur|uighur", "Uzbek", "Vietnamese", "Welsh", "Western Frisian|frisian", "Xhosa", "Yiddish", "Yoruba", "Zulu",
];

fn names() -> impl Iterator<Item = (&'static str, &'static str)> {
    LANGUAGES.iter().flat_map(|all| all.split('|').map(|name| (name, all.split('|').next().unwrap_or(name))))
}

fn language(words: &[&str]) -> Option<&'static str> {
    let said = words.join(" ");
    names().find(|(name, _)| name.eq_ignore_ascii_case(&said)).map(|(_, language)| language)
}

/// Languages that are named somewhere in the sentence.
pub fn named(words: &[&str]) -> Vec<&'static str> {
    (0..words.len()).flat_map(|i| [words.get(i..i + 1), words.get(i..i + 2)]).flatten().filter_map(language).collect()
}

/// Some(None): a page is to be translated, but into which language is not clear.
pub fn hear(words: &[&str]) -> Option<Option<&'static str>> {
    const PAGE: [&str; 9] = ["page", "webpage", "website", "site", "article", "tab", "web", "screen", "text"];
    const THIS: [&str; 9] = ["this", "it", "that", "whole", "entire", "current", "complete", "full", "everything"];
    let (verb, rest) = words.split_first()?;
    let rest = if let [rest @ .., "language" | "languages"] = rest { rest } else { rest };
    let at = rest.iter().rposition(|word| ["to", "into", "in"].contains(word));
    let (what, wanted) = at.map_or((rest, &[][..]), |at| (&rest[..at], &rest[at + 1..]));
    // "From Spanish to English", or only "translate to English"
    let what = match what.iter().position(|word| *word == "from") {
        Some(from) if language(&what[from + 1..]).is_some() => &what[..from],
        _ => what,
    };
    let is_here = what.iter().all(|word| PAGE.contains(word) || THIS.contains(word));
    let is_page = what.iter().any(|word| PAGE.contains(word) && *word != "text");
    let means_it = match *verb {
        "translate" => is_here && (!what.is_empty() || language(wanted).is_some()),
        "convert" | "change" | "turn" | "put" | "make" | "show" | "read" | "open" | "see" | "get" => is_here && is_page && language(wanted).is_some(),
        _ => false,
    };
    if !means_it {
        return None;
    }
    if wanted.is_empty() {
        // Nothing was said, or "to" was not.
        return Some(at.is_none().then_some("English"));
    }
    let all: Vec<String> = names().map(|(name, _)| name.to_string()).collect();
    Some(language(wanted).or_else(|| language(&[closest(&wanted.join(" "), &all)?])))
}

struct Part {
    element: IUIAutomationElement,
    name: String,
    class: String,
}

/// What belongs to the browser itself. The website is left out, which also makes this quick.
unsafe fn parts(front: HWND) -> Win<Vec<Part>> {
    let uia: IUIAutomation2 = CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
    uia.SetConnectionTimeout(1000)?;
    uia.SetTransactionTimeout(1000)?;
    let wanted = uia.CreateCacheRequest()?;
    for property in [UIA_NamePropertyId, UIA_ClassNamePropertyId, UIA_ControlTypePropertyId] {
        wanted.AddProperty(property)?;
    }
    let all = uia.CreateTrueCondition()?;
    let mut waiting = vec![uia.ElementFromHandle(front)?];
    let mut found = Vec::new();
    while let Some(parent) = waiting.pop() {
        // One that has just gone must not hide the others.
        let Ok(children) = parent.FindAllBuildCache(TreeScope_Children, &all, &wanted) else { continue };
        for i in 0..children.Length()? {
            let element = children.GetElement(i)?;
            if element.CachedControlType()? == UIA_DocumentControlTypeId {
                continue;
            }
            found.push(Part { name: element.CachedName()?.to_string(), class: element.CachedClassName()?.to_string(), element: element.clone() });
            waiting.push(element);
        }
    }
    Ok(found)
}

fn find(front: HWND, class: &str, start: &str) -> Option<IUIAutomationElement> {
    let all = unsafe { parts(front) }.ok()?;
    all.into_iter().find(|part| part.class == class && part.name.starts_with(start)).map(|part| part.element)
}

/// Waits for it and presses it.
fn press(front: HWND, class: &str, start: &str) -> Result<(), String> {
    let button = soon_in(Duration::from_millis(2500), || find(front, class, start)).ok_or("Chrome can’t translate this page")?;
    // A button that opens a menu is not pressed but unfolded.
    let pressed = unsafe {
        button.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId).and_then(|button| button.Invoke()).or_else(|_| {
            button.GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId).and_then(|button| button.Expand())
        })
    };
    #[cfg(test)]
    println!("{class} {start}: {pressed:?}");
    pressed.map_err(|_| "Chrome can’t translate this page".into())
}

pub fn translate(front: HWND, language: &str) -> Result<(), String> {
    let browser = browser_of(front).ok_or("Open a browser first")?.to_lowercase();
    reach(front)?;
    bring_forward(front)?;
    if !["chrome.exe", "chromium.exe", "brave.exe"].iter().any(|name| browser.ends_with(name)) {
        send(front, &[VK_SHIFT, VK_F10], true)?;
        return pick_item(front, &[&format!("translate to {}", language.to_lowercase())]);
    }
    in_chrome(front, language).inspect_err(|_| {
        if find(front, "MenuItemView", "").is_some() {
            let _ = send(front, &[VK_ESCAPE], false);
        }
    })
}

fn in_chrome(front: HWND, language: &str) -> Result<(), String> {
    const OPTIONS: (&str, &str) = ("ImageButton", "Translate options");
    let options = |ms| soon_in(Duration::from_millis(ms), || find(front, OPTIONS.0, OPTIONS.1)).is_some();
    // The one from the last time closes as soon as the page is in front again.
    let is_open = soon_in(Duration::from_millis(400), || find(front, OPTIONS.0, OPTIONS.1).is_none().then_some(())).is_none();
    if !is_open {
        // In the address bar only while the page is in a foreign language.
        if find(front, "PageActionView", "Translate").is_some() {
            press(front, "PageActionView", "Translate")?;
            // Chrome ignores it right after that window has closed.
            if !options(700) {
                press(front, "PageActionView", "Translate")?;
            }
        } else {
            press(front, "BrowserAppMenuButton", "")?;
            press(front, "MenuItemView", "Translate")?;
        }
    }
    press(front, OPTIONS.0, OPTIONS.1)?;
    press(front, "MenuItemView", "Choose another language")?;
    let list = soon_in(Duration::from_millis(2500), || find(front, "Combobox", "Choose the language to")).ok_or("Chrome can’t translate this page")?;
    let chosen = || unsafe {
        let value = list.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId).and_then(|list| list.CurrentValue());
        value.is_ok_and(|value| value.to_string() == language)
    };
    if !chosen() {
        let has_focus = || unsafe { list.CurrentHasKeyboardFocus().is_ok_and(|yes| yes.as_bool()) };
        let _ = unsafe { list.SetFocus() };
        // Elsewhere, this key would scroll the page or pause a video.
        soon_in(Duration::from_millis(500), || has_focus().then_some(())).ok_or("Chrome can’t translate this page")?;
        send(front, &[VK_SPACE], false)?;
        press(front, "MenuItemView", language)?;
        soon_in(Duration::from_millis(1000), || chosen().then_some(())).ok_or_else(|| format!("Chrome has no {language}"))?;
    }
    press(front, "MdTextButton", "Translate")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(text: &str) -> Option<Option<&'static str>> {
        let words = crate::voice_match::words(text);
        let words: Vec<&str> = words.iter().map(String::as_str).filter(|word| !crate::voice_match::FILLER.contains(word)).collect();
        hear(&words)
    }

    #[test]
    fn any_language_in_many_ways() {
        // The first ones are from the list of what did not work.
        for (text, language) in [
            ("Translate this page into Hindi", "Hindi"),
            ("Translate it into Hindi", "Hindi"),
            ("Translate this web page into Hindi", "Hindi"),
            ("Translate it to English.", "English"),
            ("Translate this into English.", "English"),
            ("Translate this page", "English"),
            ("Translate the page to Hindi language", "Hindi"),
            ("Translate this page from Spanish to French", "French"),
            ("Translate to German", "German"),
            ("Change this page to Bengali", "Bangla"),
            ("Show this website in Chinese", "Chinese (Simplified)"),
            ("Translate this page to traditional Chinese", "Chinese (Traditional)"),
            ("Translate the whole website into Farsi", "Persian"),
            ("Translate this page into Portugese", "Portuguese"),
        ] {
            assert_eq!(said(text), Some(Some(language)), "{text}");
        }
        for text in ["Translate this page into another language", "Translate this page to a different language", "Translate this page into Klingon"] {
            assert_eq!(said(text), Some(None), "{text}");
        }
        for text in ["Translate good morning into Spanish", "Translate hello to French", "Open Google Translate", "Show this page in full screen", "Put this page in the background", "Translate", "Change the language", "Read this page"] {
            assert_eq!(said(text), None, "{text}");
        }
    }
}
