//! From heard words to a command. Plain rules, no system calls: when in doubt the answer is nothing.

use crate::gemma::Call;
use crate::voice_more::{self, More};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    /// The name as it stands in the list of apps.
    OpenApp(String),
    OpenFolder(Folder),
    /// In WindAI's own search.
    Find(String),
    /// In the browser if that is in front, else like `Find`.
    Search(String),
    /// `app`: the browser's name as it stands in the list of apps.
    Web { app: Option<String>, to: To },
    /// With the app's own search field.
    SearchIn { app: String, words: String },
    /// With the search field of the website in front.
    SearchHere(String),
    Media(Media),
    Volume(Level),
    Mute(bool),
    Brightness(Level),
    Radio { wifi: bool, on: bool },
    Scroll(Scroll),
    Tab(Tab),
    Window(WindowAct),
    Screenshot,
    Lock,
    /// The app's name as it stands in the list of apps.
    CloseApp(String),
    /// Something on screen by its name, or the `nth` of its kind.
    Press { name: String, how: Click, nth: Option<u8> },
    /// Show or hide a number on everything that can be clicked.
    Numbers(bool),
    MoreNumbers,
    Pick(u8),
    /// To "Send? Say yes".
    Answer(bool),
    Type(String),
    Key(Key),
    /// All of the text that has the cursor.
    ClearText,
    /// The browser's tab with this in its name.
    ToTab(String),
    More(More),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum To {
    Page(String),
    /// Something to look up.
    Words(String),
}

impl To {
    pub fn address(&self) -> String {
        match self {
            Self::Page(address) => address.clone(),
            Self::Words(words) => format!("https://www.google.com/search?q={}", encode(words, "+")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Click {
    Left,
    Right,
    Double,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Key {
    Enter,
    Escape,
    Tab,
    Space,
    Backspace,
    Delete,
    Up,
    Down,
    Left,
    Right,
    SelectAll,
    Copy,
    Cut,
    Paste,
    Undo,
    Redo,
    Save,
}

/// What WindAI asked last. "Yes" and "12" mean nothing otherwise.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Waiting {
    Nothing,
    Yes,
    Numbers,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Folder {
    Downloads,
    Documents,
    Desktop,
    Pictures,
    Music,
    Videos,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Media {
    Play,
    Pause,
    Next,
    Previous,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Level {
    /// Percent more or less
    By(i8),
    /// Percent
    To(u8),
}

/// For "volume up" without a number.
const STEP: i8 = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scroll {
    Up,
    Down,
    Top,
    Bottom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tab {
    New,
    Close,
    Back,
    Forward,
    Next,
    Previous,
    Reload,
    Reopen,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowAct {
    Close,
    Minimize,
    Maximize,
}

/// What the words of a command mean. A word that is in none of these lists means that the sentence was not
/// for WindAI, so "don't", "tomorrow" and the like must stay out.
pub(crate) const MEANINGS: &[(&str, &str)] = &[
    ("", "it this that to at by of for from in the some little bit lot further very current just make set put bring change create level give percent"),
    ("volume", "volume sound audio"),
    ("brightness", "brightness"),
    ("wifi", "wifi internet"),
    ("bluetooth", "bluetooth"),
    ("music", "music song track video playback"),
    ("page", "page website"),
    ("tab", "tab"),
    ("window", "window app program"),
    ("screen", "screen display"),
    ("computer", "computer pc laptop"),
    ("screenshot", "screenshot"),
    ("picture", "picture"),
    ("up", "up increase raise higher more boost"),
    ("down", "down decrease reduce lower less drop"),
    ("turn up", "crank bump"),
    ("volume up", "louder loud"),
    ("volume down", "quieter quiet softer"),
    ("brightness up", "brighter bright brighten"),
    ("brightness down", "darker dark darken dim"),
    ("max", "max maximum full"),
    ("min", "min minimum"),
    ("half", "half"),
    ("max screen", "fullscreen"),
    ("on", "on enable connect"),
    ("off", "off disable disconnect kill"),
    ("volume mute", "mute silence"),
    ("volume unmute", "unmute"),
    ("play", "play playing start resume continue unpause"),
    ("pause", "pause stop"),
    ("next", "next skip"),
    ("previous", "previous last"),
    ("back", "back"),
    ("forward", "forward"),
    ("scroll", "scroll roll"),
    ("top", "top beginning"),
    ("bottom", "bottom end"),
    ("new", "new another"),
    ("open", "open launch"),
    ("reopen", "reopen"),
    ("reload", "reload refresh"),
    ("close", "close shut quit exit"),
    ("minimize", "minimize hide"),
    ("maximize", "maximize"),
    ("take", "take capture grab snap"),
    ("lock", "lock"),
    ("go", "go move jump"),
    ("turn", "turn switch"),
];

/// Only these may be misheard by a letter. All others decide what happens.
const FORGIVEN: [&str; 14] = [
    "volume", "sound", "brightness", "bluetooth", "music", "track", "video", "window", "screen", "display", "computer",
    "laptop", "screenshot", "scroll",
];

/// Commands as meanings, in any order.
const COMMANDS: &[(Command, &[&str])] = {
    use Command::*;
    &[
        (Media(self::Media::Play), &["play", "play music", "on music"]),
        (Media(self::Media::Pause), &["pause", "pause music", "off music"]),
        (Media(self::Media::Next), &["next", "next music", "play next", "play next music"]),
        (Media(self::Media::Previous), &["previous", "previous music", "play previous", "play previous music", "back music"]),
        (Radio { wifi: true, on: true }, &["wifi on"]),
        (Radio { wifi: true, on: false }, &["wifi off"]),
        (Radio { wifi: false, on: true }, &["bluetooth on"]),
        (Radio { wifi: false, on: false }, &["bluetooth off"]),
        (Scroll(self::Scroll::Up), &["scroll up"]),
        (Scroll(self::Scroll::Down), &["scroll down"]),
        (Scroll(self::Scroll::Top), &["top", "scroll top", "scroll up top", "scroll up max"]),
        (Scroll(self::Scroll::Bottom), &["bottom", "scroll bottom", "scroll down bottom", "scroll down max"]),
        (Tab(self::Tab::New), &["new tab", "open tab", "open new tab", "play new tab"]),
        (Tab(self::Tab::Close), &["close tab", "close page"]),
        (Tab(self::Tab::Back), &["back", "back page", "previous page"]),
        (Tab(self::Tab::Forward), &["forward", "forward page"]),
        (Tab(self::Tab::Next), &["next tab"]),
        (Tab(self::Tab::Previous), &["previous tab"]),
        (Tab(self::Tab::Reload), &["reload", "reload page", "reload tab"]),
        (Tab(self::Tab::Reopen), &["reopen tab", "reopen previous tab"]),
        (Window(WindowAct::Close), &["close window"]),
        (Window(WindowAct::Minimize), &["minimize", "minimize window"]),
        (Window(WindowAct::Maximize), &["maximize", "maximize window", "maximize screen", "max screen", "max screen window"]),
        (Screenshot, &["screenshot", "take screenshot", "take screen", "take picture screen"]),
        (Lock, &["lock", "lock computer", "lock screen"]),
    ]
};

const FOLDERS: [(&str, Folder); 6] = [
    ("downloads", Folder::Downloads),
    ("documents", Folder::Documents),
    ("desktop", Folder::Desktop),
    ("pictures", Folder::Pictures),
    ("music", Folder::Music),
    ("videos", Folder::Videos),
];

struct Site {
    /// Squeezed.
    names: &'static [&'static str],
    address: &'static str,
    /// What comes before the words of a search.
    search: Option<&'static str>,
}

const fn site_of(names: &'static [&'static str], address: &'static str, search: Option<&'static str>) -> Site {
    Site { names, address, search }
}

const SITES: [Site; 106] = [
    site_of(&["youtube", "yt"], "https://www.youtube.com/", Some("https://www.youtube.com/results?search_query=")),
    site_of(&["ytmusic", "youtubemusic"], "https://music.youtube.com/", Some("https://music.youtube.com/search?q=")),
    site_of(&["gmail"], "https://mail.google.com/", None),
    site_of(&["google"], "https://www.google.com/", Some("https://www.google.com/search?q=")),
    site_of(&["googlemaps"], "https://www.google.com/maps", Some("https://www.google.com/maps/search/")),
    site_of(&["googledrive"], "https://drive.google.com/", Some("https://drive.google.com/drive/search?q=")),
    site_of(&["googledocs"], "https://docs.google.com/document/", None),
    site_of(&["googletranslate"], "https://translate.google.com/", None),
    site_of(&["github"], "https://github.com/", Some("https://github.com/search?q=")),
    site_of(&["reddit"], "https://www.reddit.com/", Some("https://www.reddit.com/search/?q=")),
    site_of(&["wikipedia"], "https://en.wikipedia.org/", Some("https://en.wikipedia.org/w/index.php?search=")),
    site_of(&["amazon"], "https://www.amazon.com/", Some("https://www.amazon.com/s?k=")),
    // The last one is what the tab of its home page is called.
    site_of(&["flipkart", "flipcart", "flipcard", "flipcut", "flippedcart", "flippedcard", "filipkart", "flippkart", "flickcart", "flicker", "onlineshoppingsiteformobiles"], "https://www.flipkart.com/", Some("https://www.flipkart.com/search?q=")),
    site_of(&["twitter"], "https://x.com/", Some("https://x.com/search?q=")),
    site_of(&["instagram", "instagrom"], "https://www.instagram.com/", None),
    site_of(&["facebook"], "https://www.facebook.com/", None),
    site_of(&["linkedin"], "https://www.linkedin.com/", Some("https://www.linkedin.com/search/results/all/?keywords=")),
    site_of(&["netflix"], "https://www.netflix.com/", Some("https://www.netflix.com/search?q=")),
    site_of(&["twitch"], "https://www.twitch.tv/", Some("https://www.twitch.tv/search?term=")),
    site_of(&["chatgpt"], "https://chatgpt.com/", None),
    site_of(&["whatsapp", "whatsappweb"], "https://web.whatsapp.com/", None),
    site_of(&["hotstar", "jiohotstar", "disneyhotstar"], "https://www.hotstar.com/", None),
    site_of(&["primevideo", "amazonprime", "amazonprimevideo"], "https://www.primevideo.com/", Some("https://www.primevideo.com/search?phrase=")),
    site_of(&["disneyplus"], "https://www.disneyplus.com/", None),
    site_of(&["zomato", "xamito", "zamato", "zomito"], "https://www.zomato.com/", None),
    site_of(&["swiggy", "swigging", "swiggi"], "https://www.swiggy.com/", Some("https://www.swiggy.com/search?query=")),
    site_of(&["blinkit", "blinket"], "https://blinkit.com/", Some("https://blinkit.com/s/?q=")),
    site_of(&["zepto", "septo"], "https://www.zepto.com/", Some("https://www.zepto.com/search?query=")),
    site_of(&["bigbasket"], "https://www.bigbasket.com/", Some("https://www.bigbasket.com/ps/?q=")),
    site_of(&["myntra", "mintra", "mentra", "mantra", "ventra", "mentor"], "https://www.myntra.com/", Some("https://www.myntra.com/search?q=")),
    site_of(&["meesho", "misha"], "https://www.meesho.com/", Some("https://www.meesho.com/search?q=")),
    site_of(&["ajio", "agio", "agia"], "https://www.ajio.com/", Some("https://www.ajio.com/search/?text=")),
    site_of(&["nykaa", "naika", "nikhot", "nicot", "nika"], "https://www.nykaa.com/", Some("https://www.nykaa.com/search/result/?q=")),
    site_of(&["croma", "chroma"], "https://www.croma.com/", Some("https://www.croma.com/searchB?q=")),
    site_of(&["ebay"], "https://www.ebay.com/", Some("https://www.ebay.com/sch/i.html?_nkw=")),
    site_of(&["olx"], "https://www.olx.in/", None),
    site_of(&["etsy", "etse"], "https://www.etsy.com/", Some("https://www.etsy.com/search?q=")),
    site_of(&["ikea"], "https://www.ikea.com/", None),
    site_of(&["stackoverflow"], "https://stackoverflow.com/", Some("https://stackoverflow.com/search?q=")),
    site_of(&["googlecalendar"], "https://calendar.google.com/", None),
    site_of(&["googlephotos"], "https://photos.google.com/", Some("https://photos.google.com/search/")),
    site_of(&["googlemeet", "googlemead"], "https://meet.google.com/", None),
    site_of(&["googlesheets"], "https://docs.google.com/spreadsheets/", None),
    site_of(&["googleslides"], "https://docs.google.com/presentation/", None),
    site_of(&["googleforms"], "https://docs.google.com/forms/", None),
    site_of(&["googlekeep"], "https://keep.google.com/", None),
    site_of(&["googlenews"], "https://news.google.com/", Some("https://news.google.com/search?q=")),
    site_of(&["googleimages"], "https://images.google.com/", Some("https://www.google.com/search?udm=2&q=")),
    site_of(&["googleclassroom"], "https://classroom.google.com/", None),
    site_of(&["googleearth"], "https://earth.google.com/web/", None),
    site_of(&["googlescholar"], "https://scholar.google.com/", Some("https://scholar.google.com/scholar?q=")),
    site_of(&["playstore", "placedoor", "googleplay", "googleplaystore"], "https://play.google.com/store", Some("https://play.google.com/store/search?q=")),
    site_of(&["pinterest"], "https://www.pinterest.com/", Some("https://www.pinterest.com/search/pins/?q=")),
    site_of(&["quora", "cora", "quara"], "https://www.quora.com/", Some("https://www.quora.com/search?q=")),
    site_of(&["medium"], "https://medium.com/", Some("https://medium.com/search?q=")),
    site_of(&["canva"], "https://www.canva.com/", None),
    site_of(&["figma"], "https://www.figma.com/", None),
    site_of(&["notion"], "https://www.notion.so/", None),
    site_of(&["claude"], "https://claude.ai/", None),
    site_of(&["gemini", "googlegemini"], "https://gemini.google.com/", None),
    site_of(&["perplexity"], "https://www.perplexity.ai/", Some("https://www.perplexity.ai/search?q=")),
    site_of(&["copilot"], "https://copilot.microsoft.com/", None),
    site_of(&["telegram", "telegramweb"], "https://web.telegram.org/", None),
    site_of(&["snapchat"], "https://web.snapchat.com/", None),
    site_of(&["tiktok"], "https://www.tiktok.com/", Some("https://www.tiktok.com/search?q=")),
    site_of(&["threads"], "https://www.threads.net/", None),
    site_of(&["discordweb"], "https://discord.com/app", None),
    site_of(&["slack"], "https://app.slack.com/client", None),
    site_of(&["spotifyweb"], "https://open.spotify.com/", None),
    site_of(&["soundcloud", "soundclaude"], "https://soundcloud.com/", Some("https://soundcloud.com/search?q=")),
    site_of(&["jiosaavn", "geosub", "geosov", "geosavan", "jiosavan", "saavn"], "https://www.jiosaavn.com/", None),
    site_of(&["gaana", "ghana", "gana"], "https://gaana.com/", None),
    site_of(&["outlook"], "https://outlook.live.com/mail/", None),
    site_of(&["yahoo"], "https://www.yahoo.com/", Some("https://search.yahoo.com/search?p=")),
    site_of(&["bing"], "https://www.bing.com/", Some("https://www.bing.com/search?q=")),
    site_of(&["duckduckgo"], "https://duckduckgo.com/", Some("https://duckduckgo.com/?q=")),
    site_of(&["irctc"], "https://www.irctc.co.in/nget/train-search", None),
    site_of(&["makemytrip", "maketrip"], "https://www.makemytrip.com/", None),
    site_of(&["redbus"], "https://www.redbus.in/", None),
    // "My" is left out before this.
    site_of(&["bookmyshow", "bookshow"], "https://in.bookmyshow.com/", None),
    site_of(&["booking"], "https://www.booking.com/", None),
    site_of(&["airbnb"], "https://www.airbnb.com/", None),
    site_of(&["uber"], "https://m.uber.com/", None),
    site_of(&["cricbuzz", "crackbuzz", "criedbuzz", "crikebuzz", "cricketbuzz"], "https://www.cricbuzz.com/", None),
    site_of(&["espn"], "https://www.espn.com/", None),
    site_of(&["espncricinfo", "cricinfo"], "https://www.espncricinfo.com/", None),
    site_of(&["imdb"], "https://www.imdb.com/", Some("https://www.imdb.com/find/?q=")),
    site_of(&["bbc", "bbcnews"], "https://www.bbc.com/", None),
    site_of(&["ndtv"], "https://www.ndtv.com/", None),
    site_of(&["timesofindia"], "https://timesofindia.indiatimes.com/", None),
    site_of(&["moneycontrol"], "https://www.moneycontrol.com/", None),
    site_of(&["leetcode", "leadcode"], "https://leetcode.com/", None),
    site_of(&["geeksforgeeks", "geeksfourgeeks", "geeks4geeks"], "https://www.geeksforgeeks.org/", None),
    site_of(&["w3schools"], "https://www.w3schools.com/", None),
    site_of(&["kaggle", "keggle", "caggle", "gaggle", "cagle", "kagle", "kaggel", "kegel"], "https://www.kaggle.com/", Some("https://www.kaggle.com/search?q=")),
    site_of(&["colab", "googlecollab", "collab", "googlecolab"], "https://colab.research.google.com/", None),
    site_of(&["huggingface"], "https://huggingface.co/", Some("https://huggingface.co/search/full-text?q=")),
    site_of(&["udemy", "unemy", "youto"], "https://www.udemy.com/", Some("https://www.udemy.com/courses/search/?q=")),
    site_of(&["coursera", "kurasira", "kursera"], "https://www.coursera.org/", Some("https://www.coursera.org/search?query=")),
    site_of(&["khanacademy", "conacademy"], "https://www.khanacademy.org/", Some("https://www.khanacademy.org/search?page_search_query=")),
    site_of(&["speedtest"], "https://www.speedtest.net/", None),
    site_of(&["dropbox"], "https://www.dropbox.com/home", None),
    site_of(&["onedrive"], "https://onedrive.live.com/", None),
    site_of(&["grammarly"], "https://app.grammarly.com/", None),
    site_of(&["duolingo", "duallingo", "toolingo"], "https://www.duolingo.com/learn", None),
    site_of(&["steam"], "https://store.steampowered.com/", Some("https://store.steampowered.com/search/?term=")),
];

/// What the end of a spoken web address can be. "Open notes.txt" is about a file.
const ENDINGS: [&str; 16] =
    ["com", "org", "net", "io", "dev", "co", "in", "ai", "app", "uk", "gov", "edu", "tv", "me", "info", "xyz"];

/// Squeezed.
const BROWSERS: [&str; 14] = [
    "googlechrome", "chrome", "chromium", "microsoftedge", "firefox", "mozillafirefox", "brave", "opera", "operabrowser",
    "operagxbrowser", "vivaldi", "arc", "zenbrowser", "comet",
];

/// A longer sentence was hardly meant for a search.
const LONGEST_SEARCH: usize = 12;

pub(crate) const FILLER: [&str; 6] = ["the", "a", "an", "my", "please", "me"];

/// One spelling for what the speech model writes in several, and one word for what is said in several.
const SPELLING: [(&str, &str); 18] = [
    ("by her tea", "by thirty"),
    ("wi fi", "wifi"),
    ("why fi", "wifi"),
    ("blue tooth", "bluetooth"),
    ("bt", "bluetooth"),
    ("school of foster", "scroll faster"),
    ("delete large", "delete last"),
    ("will you train", "will it rain"),
    ("fresh the tab", "refresh the tab"),
    ("newtab", "new tab"),
    ("add a new tab", "new tab"),
    ("one more tab", "new tab"),
    ("screen shot", "screenshot"),
    ("minimise", "minimize"),
    ("maximise", "maximize"),
    ("all the way", "max"),
    ("open up", "open"),
    ("for me", ""),
];

/// Around a command, these say nothing.
const BEFORE: [&str; 17] = [
    // In open voice mode a pause cuts "open Chrome ... and search for cats" in two.
    "and", "then", "and then", "also", "can you", "could you", "would you", "will you", "i want you to", "i want to", "id like you to", "id like to", "hey",
    "okay", "ok", "now", "please",
];
const AFTER: [&str; 4] = ["please", "now", "right now", "thanks"];

/// Everything a sentence asks for, in order: "Open Chrome and search for cats".
pub fn understand_all(heard: &str, apps: &[String], waiting: Waiting) -> Vec<Command> {
    let heard = &with_commas(heard);
    let said = words(heard);
    if matches!(said.join(" ").as_str(), "play any song" | "play any random song" | "play random song" | "play some random song" | "play random music" | "play some random music") {
        return vec![Command::More(More::Shuffle(true)), Command::Media(Media::Next)];
    }
    // "Click on 1, 2 and 3"
    // "6, 7, 8 and 9" is heard as "678 and 9".
    let run = |word: &str| word.len() >= 3 && word.bytes().all(|c| c.is_ascii_digit());
    if waiting == Waiting::Numbers && said.iter().any(|word| word == "and" || run(word)) {
        let words = said.iter().map(String::as_str).filter(|word| !PRESS.contains(word) && !["on", "number", "numbers", "and"].contains(word));
        let words = words.flat_map(|word| if run(word) { word.split("").filter(|one| !one.is_empty()).collect() } else { vec![word] });
        let picks: Option<Vec<Command>> = words.map(|word| answer(&[word], waiting)).collect();
        if let Some(picks) = picks.filter(|picks| picks.len() > 1) {
            return picks;
        }
    }
    if let Some(all) = crate::voice_daily::whole(heard, apps) {
        return all;
    }
    join(steps(heard, apps, waiting, None).into_iter().map(|(step, _)| step))
}

/// "Open Chrome search for Kaggle click on the first link": the speech model does not always hear the pauses.
fn with_commas(heard: &str) -> String {
    let all: Vec<&str> = heard.split_whitespace().collect();
    let bare: Vec<String> = all.iter().map(|word| word.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase()).collect();
    let bare: Vec<&str> = bare.iter().map(String::as_str).collect();
    // What is typed or looked for can have any of these words in it.
    let is_text = |word: &&str| ["type", "write", "say", "saying", "send", "message", "how", "why", "what", "when", "remind"].contains(word);
    if !matches!(bare.first(), Some(&("open" | "search" | "go"))) || bare.iter().any(is_text) {
        return heard.into();
    }
    let starts = |rest: &[&str]| {
        matches!(
            rest,
            ["search", "for", _, ..]
                | ["click" | "press" | "tap", "on" | "the", _, ..]
                | ["refresh" | "reload", "the" | "this", "tab" | "page" | "site", ..]
                | ["close", "the" | "this", "tab" | "browser", ..]
                | ["close", "chrome" | "browser"]
                | ["sort", "by", _, ..]
                | ["scroll", "up" | "down" | "to", ..]
                | ["play", "the", "first" | "second" | "third", _, ..]
        )
    };
    let mut text = String::new();
    for (i, word) in all.iter().enumerate() {
        let goes_on = i < 2 || ["and", "then", "to", "for", "the", "a", "an", "not", "or", "of", "on", "can", "i", "you", "me"].contains(&bare[i - 1]);
        if !goes_on && starts(&bare[i..]) && text.ends_with(char::is_alphanumeric) {
            text.push(',');
        }
        if i > 0 {
            text.push(' ');
        }
        text.push_str(word);
    }
    text
}

/// "Open Chrome" and "search for cats" are one thing to do.
pub(crate) fn join(steps: impl Iterator<Item = Command>) -> Vec<Command> {
    let mut all: Vec<Command> = Vec::new();
    for step in steps {
        // The speech model wrote the sentence twice. "Scroll down, scroll down" is meant.
        let once = matches!(
            step,
            Command::Search(_) | Command::Find(_) | Command::Web { .. } | Command::OpenApp(_) | Command::CloseApp(_) | Command::Window(_) | Command::Tab(Tab::Close)
        );
        if once && all.last() == Some(&step) {
            continue;
        }
        // "Open YouTube and look for cats" is not about WindAI's own search.
        let step = match (all.last(), step) {
            (Some(Command::OpenApp(_) | Command::Web { to: To::Page(_), .. }), Command::Find(words)) => Command::Search(words),
            (_, step) => step,
        };
        let joined = match (all.last(), &step) {
            // What was searched before goes anyway.
            (Some(Command::More(More::ClearSearch)), Command::Search(_) | Command::SearchHere(_)) => Some(step.clone()),
            (Some(Command::OpenApp(app)), Command::Search(words)) => Some(if is_browser(app) {
                Command::Web { app: Some(app.clone()), to: To::Words(words.clone()) }
            } else {
                Command::SearchIn { app: app.clone(), words: words.clone() }
            }),
            (Some(Command::OpenApp(app)), Command::Web { app: None, to }) if is_browser(app) => {
                Some(Command::Web { app: Some(app.clone()), to: to.clone() })
            }
            (Some(Command::Web { app, to: To::Page(page) }), Command::Search(words)) => {
                let site = SITES.iter().find(|site| site.address == page).and_then(|site| site.search);
                site.map(|search| Command::Web { app: app.clone(), to: To::Page(search.to_owned() + &encode(words, "+")) })
            }
            _ => None,
        };
        if joined.is_some() {
            all.pop();
        }
        all.push(joined.unwrap_or(step));
    }
    all
}

/// Each with the number of its words. `before` is what the sentence said so far: "Open Chrome and Spotify".
fn steps(heard: &str, apps: &[String], waiting: Waiting, before: Option<&Command>) -> Vec<(Command, usize)> {
    let count = |text: &str| words(text).len();
    // "Search for shoes on Amazon and sort by price"
    let on_site = |text: &str| match before {
        Some(Command::Web { to: To::Page(_), .. } | Command::Press { .. }) => {
            let said = crate::voice_page::tokens(&words(text).join(" "));
            crate::voice_page::sort_or_cart(&said, &[]).or_else(|| crate::voice_page::nth_title(&said))
        }
        None if words(text).first().is_some_and(|word| word == "sort") => crate::voice_page::sort_or_cart(&words(text), &[]),
        _ => None,
    };
    let one = |text: &str, waiting| on_site(text).or_else(|| understand(text, apps, waiting)).or_else(|| same_again(before?, text, apps));
    let whole = one(heard, waiting);
    let plain = words(heard);
    let plain: Vec<&str> = plain.iter().map(String::as_str).collect();
    let is_fixed = matches!(whole, Some(Command::More(ref more)) if !matches!(more, More::Task { .. }));
    if is_fixed || matches!(whole, Some(Command::Answer(_) | Command::Pick(_))) || command(&plain).is_some() {
        return whole.map(|whole| (whole, plain.len())).into_iter().collect();
    }
    let mut opened = false;
    for joint in joints(heard) {
        let text = &heard[..joint.end];
        let Some(left) = one(text, waiting) else { continue };
        let mut rest = steps(&heard[joint.next..], apps, Waiting::Nothing, Some(&left));
        if rest.first().is_some_and(|(next, words)| may_follow(&left, next, *words, &heard[joint.next..], joint.clear)) {
            rest.insert(0, (left, count(text)));
            return rest;
        }
        opened |= matches!(left, Command::OpenApp(_) | Command::OpenFolder(_) | Command::Web { .. });
    }
    // Half of it was understood, so a search for the whole sentence can't be right.
    whole.filter(|whole| !(opened && matches!(whole, Command::Find(_)))).map(|whole| (whole, plain.len())).into_iter().collect()
}

/// "Turn off Wi-Fi and Bluetooth", "open Chrome and Spotify": the verb is only said once.
fn same_again(before: &Command, text: &str, apps: &[String]) -> Option<Command> {
    let all = words(text);
    let words: Vec<&str> = all.iter().map(String::as_str).filter(|word| !FILLER.contains(word)).collect();
    match before {
        Command::Radio { on, .. } if matches!(words[..], ["wifi" | "bluetooth"]) => {
            Some(Command::Radio { wifi: words[0] == "wifi", on: *on })
        }
        Command::OpenApp(_) | Command::OpenFolder(_) | Command::Web { to: To::Page(_), .. } => {
            open(&words, apps).filter(|command| !matches!(command, Command::Find(_))).or_else(|| write(text, &words))
        }
        Command::CloseApp(_) => match open(&words, apps) {
            Some(Command::OpenApp(app)) => Some(Command::CloseApp(app)),
            _ => None,
        },
        // "Find my resume and open it"
        Command::Find(_) => voice_more::found(&words).map(Command::More),
        // Alone, "write" is also said to people.
        Command::Press { .. } => write(text, &words),
        _ => None,
    }
}

/// "Open Word and write dear Sir", but not "write a letter".
fn write(text: &str, words: &[&str]) -> Option<Command> {
    let is_named = words.iter().any(|word| ["letter", "email", "message", "something"].contains(word));
    (words.first() == Some(&"write") && !is_named).then(|| typing(&format!("type{}", text.trim().get("write".len()..)?)))?
}

/// Names and searches can have an "and" in them: "Save and continue" is a button, "cut and paste" a search.
fn may_follow(left: &Command, next: &Command, words: usize, text: &str, clear: bool) -> bool {
    match left {
        // Anything else can be part of the text.
        Command::Type(_) => {
            let short = matches!(next, Command::Key(_)) || (matches!(next, Command::Press { .. }) && words <= 3);
            short && self::words(text).first().is_some_and(|w| ["press", "hit"].contains(&w.as_str()))
        }
        Command::Press { .. } => clear || words > 1 || matches!(next, Command::Key(_)),
        // "Remind me to buy milk and open the parcel"
        Command::More(More::Task { .. }) => clear,
        Command::Find(_) | Command::Search(_) | Command::SearchIn { .. } | Command::Web { .. } => {
            let harmful = matches!(next, Command::Window(_) | Command::CloseApp(_) | Command::Lock | Command::Tab(Tab::Close));
            let is_page = matches!(left, Command::Web { to: To::Page(_), .. });
            clear || is_page || (words > 1 && !harmful)
        }
        _ => true,
    }
}

/// A place where one command can end and the next begin.
struct Joint {
    end: usize,
    next: usize,
    /// "Then" or the end of a sentence, not only "and" or a comma.
    clear: bool,
}

fn joints(heard: &str) -> Vec<Joint> {
    let words: Vec<&str> = heard.split_whitespace().collect();
    let place = |word: &str| word.as_ptr() as usize - heard.as_ptr() as usize;
    let joins = |word: &str| {
        let bare = word.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
        ["and", "then", "also"].contains(&bare.as_str()).then_some(bare == "then")
    };
    let mut found = Vec::new();
    for i in 1..words.len() {
        let before = words[i - 1];
        if joins(before).is_some() {
            continue;
        }
        let ends = before.ends_with(['.', '!', '?', ';']);
        let (mut next, mut clear) = (i, ends);
        while let Some(then) = words.get(next).and_then(|word| joins(word)) {
            clear |= then;
            next += 1;
        }
        if next < words.len() && (next > i || ends || before.ends_with(',')) {
            found.push(Joint { end: place(before) + before.len(), next: place(words[next]), clear });
        }
    }
    found
}

pub fn understand(heard: &str, apps: &[String], waiting: Waiting) -> Option<Command> {
    let all = words(heard);
    let all: Vec<&str> = all.iter().map(String::as_str).collect();
    let words: Vec<&str> = all.iter().copied().filter(|word| !FILLER.contains(word)).collect();
    answer(&words, waiting)
        .or_else(|| command(&words))
        .or_else(|| voice_more::understand(heard, &all))
        .or_else(|| crate::voice_daily::with_app(&words, |name| match app(&name.concat(), apps) {
            Found::One(app) => Some(app),
            _ => None,
        }))
        .or_else(|| key(&words))
        .or_else(|| clear_text(&words))
        .or_else(|| to_tab(&words, apps))
        .or_else(|| look_up(&words))
        .or_else(|| typing(heard))
        .or_else(|| numbers(&words))
        .or_else(|| press(&all))
        .or_else(|| address(heard))
        .or_else(|| search(&words, apps))
        .or_else(|| match words.as_slice() {
            // The speech model heard "Opens, Spotify." once.
            ["open" | "opens" | "start" | "launch" | "visit", rest @ ..] => open(rest, apps),
            ["go" | "switch", "to", rest @ ..] | ["run" | "show", rest @ ..] => {
                open(rest, apps).filter(|command| !matches!(command, Command::Find(_)))
            }
            // A place that is no app, website or folder is one on the map.
            ["take" | "bring", "to", rest @ ..] => open(rest, apps).filter(|command| !matches!(command, Command::Find(_))).or_else(|| {
                let on_screen = ["page", "top", "bottom", "tab", "end", "start", "beginning", "first", "last", "next", "previous", "section", "settings"];
                let is_place = (1..=5).contains(&rest.len()) && !rest.iter().any(|word| on_screen.contains(word));
                is_place.then(|| Command::Web { app: None, to: To::Page("https://www.google.com/maps/dir/?api=1&destination=".to_owned() + &encode(&rest.join(" "), "+")) })
            }),
            ["close" | "quit" | "exit", rest @ ..] => match open(rest, apps) {
                Some(Command::OpenApp(app)) => Some(Command::CloseApp(app)),
                _ => None,
            },
            ["find" | "look", "for", rest @ ..] | ["find" | "locate", rest @ ..] if is_name(rest) => {
                // "Find shoes on Amazon" is not about a file.
                let on_web = search(&[&["search"], rest].concat(), apps).filter(|command| matches!(command, Command::Web { .. }));
                on_web.or_else(|| Some(Command::Find(rest.join(" "))))
            }
            _ => None,
        })
}

/// "Go to example.com", from the text as it was heard, because the dot belongs to it.
fn address(heard: &str) -> Option<Command> {
    let (verb, host) = heard.trim().trim_end_matches(['.', ',', '!', '?']).rsplit_once(char::is_whitespace)?;
    let host = host.to_lowercase();
    let is_host = host.chars().all(|c| c.is_ascii_alphanumeric() || ".-".contains(c)) && !host.contains("..");
    let ending = host.rsplit_once('.').filter(|(name, _)| name.starts_with(|c: char| c.is_ascii_alphanumeric()))?.1;
    let goes = ["go to", "open", "visit", "open website", "go to website"].contains(&words(verb).join(" ").as_str());
    (goes && is_host && ENDINGS.contains(&ending))
        .then(|| Command::Web { app: None, to: To::Page(format!("https://{host}/")) })
}

fn search(words: &[&str], apps: &[String]) -> Option<Command> {
    let (place, said) = match words {
        ["google", ..] => {
            // "Google Maps" and "Google Chrome" are names.
            if let Some(site) = site(words).filter(|_| words.len() > 1) {
                return Some(Command::Web { app: None, to: To::Page(site.address.into()) });
            }
            if let Some(app) = apps.iter().find(|app| squeeze(app) == words.concat()) {
                return Some(Command::OpenApp(app.clone()));
            }
            (&words[..1], &words[1..])
        }
        ["look", "up", said @ ..] if said.iter().rposition(|word| *word == "on").is_some_and(|n| n > 0 && is_place(&said[n + 1..], apps)) => (&[][..], said),
        ["look", "up", said @ ..] => (&["web"][..], said),
        ["search", rest @ ..] => match rest.iter().position(|word| *word == "for") {
            Some(n) if n > 0 && is_place(&rest[..n], apps) => (&rest[..n], &rest[n + 1..]),
            _ => (&[][..], rest),
        },
        _ => return None,
    };
    let mut said = if let ["for", said @ ..] = said { said } else { said };
    let mut place = place;
    if place.is_empty() {
        if let Some(n) = said.iter().rposition(|word| ["in", "on"].contains(word)) {
            if n > 0 && is_place(&said[n + 1..], apps) {
                (said, place) = (&said[..n], &said[n + 1..]);
            }
        }
    }
    // "Search ... on Spotify": what to search for was not heard.
    if matches!(said, ["in" | "on", rest @ ..] if place.is_empty() && is_place(rest, apps)) {
        return None;
    }
    let words = said.join(" ");
    if !(1..=LONGEST_SEARCH).contains(&said.len()) {
        return None;
    }
    while let ["in" | "on", rest @ ..] = place {
        place = rest;
    }
    Some(match place {
        [] => Command::Search(words),
        ["web" | "internet" | "online" | "google"] => Command::Web { app: None, to: To::Words(words) },
        place => match (site(place).and_then(|site| site.search), app(&place.concat(), apps)) {
            // "For shoes" is heard as "for his shoes".
            (Some(search), _) => Command::Web { app: None, to: To::Page(search.to_owned() + &encode(words.strip_prefix("his ").unwrap_or(&words), "+")) },
            (None, Found::One(app)) if is_browser(&app) => Command::Web { app: Some(app), to: To::Words(words) },
            (None, Found::One(app)) => Command::SearchIn { app, words },
            _ => return None,
        },
    })
}

/// Where something can be searched. Exact names only: "life on Mars" is not about Maps.
fn is_place(words: &[&str], apps: &[String]) -> bool {
    let words = if let ["in" | "on", rest @ ..] = words { rest } else { words };
    let said = words.concat();
    let in_app = !said.is_empty() && matches!(app(&said, apps), Found::One(name) if holds(&name, &said));
    ["web", "internet", "online"].contains(&said.as_str()) || site(words).is_some_and(|site| site.search.is_some()) || in_app
}

fn site(words: &[&str]) -> Option<&'static Site> {
    let said = words.concat();
    SITES.iter().find(|site| site.names.contains(&said.as_str()))
}

/// The website with this name.
pub fn page_of(name: &str) -> Option<To> {
    site(&name.split(' ').collect::<Vec<_>>()).map(|site| To::Page(site.address.into()))
}

/// Whether a tab with this title has the website that is called so.
pub fn is_titled(name: &str, title: &str) -> bool {
    let Some(site) = site(&name.split(' ').collect::<Vec<_>>()) else { return false };
    site.names.iter().any(|name| holds(&title.replace('.', " "), name))
}

/// Which of the `SITES` this address searches.
fn site_searched(address: &str) -> Option<usize> {
    SITES.iter().position(|site| site.search.is_some_and(|search| address.starts_with(search)))
}

/// The tab that most likely has the site which `address` searches.
pub fn tab_searched(address: &str, titles: &[&str]) -> Option<usize> {
    let ours = site_searched(address)?;
    let named = |site: &Site, title: &str| site.names.iter().any(|name| holds(&title.replace('.', " "), name));
    // "Amazon haul - YouTube" is less likely.
    let others = |title: &str| SITES.iter().enumerate().filter(|(i, site)| *i != ours && named(site, title)).count();
    (0..titles.len()).filter(|i| named(&SITES[ours], titles[*i])).min_by_key(|i| others(titles[*i]))
}

/// The search `address` on the site as it is `open`, such as amazon.in. None if that is another site.
pub fn on_open_site(address: &str, open: &str) -> Option<String> {
    site_searched(address)?;
    let parts = |address: &str| {
        let rest = address.strip_prefix("https://")?;
        let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
        Some((host.to_string(), path.to_string()))
    };
    let ((ours, path), (theirs, _)) = (parts(address)?, parts(open)?);
    let name = |host: &str| Some(host.strip_prefix("www.")?.split('.').next()?.to_string());
    (ours == theirs || name(&ours).is_some_and(|ours| name(&theirs) == Some(ours))).then(|| format!("https://{theirs}/{path}"))
}

/// Amazon's shop for a country, by its two letters.
pub fn in_country(address: &str, country: &str) -> String {
    let ending = match country {
        "GB" => "co.uk",
        "JP" => "co.jp",
        "ZA" => "co.za",
        "AU" | "BE" | "BR" | "MX" | "TR" => &format!("com.{}", country.to_lowercase()),
        "AE" | "CA" | "DE" | "EG" | "ES" | "FR" | "IE" | "IN" | "IT" | "NL" | "PL" | "SA" | "SE" | "SG" => &country.to_lowercase(),
        _ => "com",
    };
    address.replacen("https://www.amazon.com/", &format!("https://www.amazon.{ending}/"), 1)
}

fn is_browser(app: &str) -> bool {
    BROWSERS.contains(&squeeze(app).as_str())
}

/// For a web address.
pub(crate) fn encode(words: &str, space: &str) -> String {
    let mut out = String::new();
    for byte in words.bytes() {
        match byte {
            b' ' => out.push_str(space),
            byte if byte.is_ascii_alphanumeric() => out.push(byte.into()),
            byte => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

fn answer(words: &[&str], waiting: Waiting) -> Option<Command> {
    match waiting {
        Waiting::Nothing => None,
        Waiting::Yes => match words {
            ["yes" | "yeah" | "yep" | "sure"] | ["do", "it"] | ["go", "ahead"] | ["correct" | "exactly"] | ["yes" | "yeah", "i", "did"] => Some(Command::Answer(true)),
            ["yes" | "yeah", "do" | "send" | "delete" | "remove" | "click" | "press" | "pay" | "buy" | "submit" | "post", "it"] => {
                Some(Command::Answer(true))
            }
            ["cancel" | "cancer" | "stop"] | ["cancel" | "stop", "it" | "that"] | ["no" | "nope" | "dont", ..] => Some(Command::Answer(false)),
            _ => None,
        },
        Waiting::Numbers => {
            let said = words.iter().position(|w| !PRESS.contains(w) && !["on", "number", "open", "pick"].contains(w))?;
            let number = match &words[said..] {
                // How the speech model writes a lone "two", "four" and "eight".
                ["to" | "too"] => 2,
                ["for"] => 4,
                ["ate"] => 8,
                said => number(said)?,
            };
            u8::try_from(number).ok().filter(|n| (1..=99).contains(n)).map(Command::Pick)
        }
    }
}

const PRESS: [&str; 10] = ["click", "press", "tap", "hit", "tick", "untick", "check", "uncheck", "select", "choose"];

/// What a thing on screen can be called by its kind.
const KINDS: [&str; 9] = ["button", "link", "result", "tab", "checkbox", "box", "field", "item", "icon"];

fn key(words: &[&str]) -> Option<Command> {
    let key = match words {
        ["press" | "hit", name] | ["press" | "hit", name, "key" | "arrow" | "button"] => match *name {
            "enter" | "return" => Key::Enter,
            "escape" => Key::Escape,
            "tab" => Key::Tab,
            "space" | "spacebar" => Key::Space,
            "backspace" => Key::Backspace,
            // "The delete button" is one on screen.
            "delete" if words.last() != Some(&"button") => Key::Delete,
            "up" => Key::Up,
            "down" => Key::Down,
            "left" => Key::Left,
            "right" => Key::Right,
            _ => return None,
        },
        ["exit" | "escape"] => Key::Escape,
        ["select", "all" | "everything"] | ["select", "all", "text"] => Key::SelectAll,
        ["save", rest @ ..] if rest.iter().all(|w| ["it", "that", "this", "file", "document", "changes"].contains(w)) => Key::Save,
        ["delete" | "deleted" | "remove" | "erase", "it" | "that" | "this"] => Key::Delete,
        [word] | [word, "it" | "that" | "this"] | [word, "file" | "document"] => match (*word, words.get(1)) {
            (_, Some(&"file" | &"document")) => return None,
            ("copy", _) => Key::Copy,
            ("cut", _) => Key::Cut,
            ("paste", _) => Key::Paste,
            ("undo", _) => Key::Undo,
            ("redo", _) => Key::Redo,
            _ => return None,
        },
        _ => return None,
    };
    Some(Command::Key(key))
}

const DELETE: [&str; 4] = ["delete", "remove", "erase", "clear"];

fn clear_text(words: &[&str]) -> Option<Command> {
    let [verb, rest @ ..] = words else { return None };
    let everything = match rest {
        ["everything" | "all" | "text" | "lot"] | ["it", "all"] => true,
        ["everything", "in" | "on" | "from", "this" | "that", "box" | "field" | "page" | "document"] => true,
        ["all", rest @ ..] | [rest @ ..] => matches!(rest, ["text"] | ["this" | "that" | "of", "text"] | ["of", "this" | "that", "text"]),
    };
    (DELETE.contains(verb) && everything).then_some(Command::ClearText)
}

/// "New tab" and "next tab" are done with keys, and "second tab" by its place.
fn to_tab(words: &[&str], apps: &[String]) -> Option<Command> {
    let name = match words {
        ["open" | "show", name @ .., "tab"] | ["go" | "switch", "to", name @ .., "tab"] => name,
        // One that is open already is better than a second one.
        ["switch", "to", name @ ..] if site(name).is_some() && !apps.iter().any(|app| squeeze(app) == name.concat()) => name,
        _ => return None,
    };
    let name = if let [name @ .., "on" | "in", "this"] = name { name } else { name };
    (is_name(name) && ordinal(name[0]).is_none()).then(|| Command::ToTab(name.join(" ")))
}

/// "Tell me what is 2 + 2". Without "tell me" it is often said to somebody else.
fn look_up(words: &[&str]) -> Option<Command> {
    const NOTHING_TO_FIND: [&str; 12] =
        ["it", "this", "that", "he", "she", "they", "you", "we", "going", "wrong", "happening", "there"];
    let (question, looks) = match words {
        ["tell", question @ ..] => (question, false),
        [question @ .., "look", "it", "up"] | [question @ .., "google", "it"] => (question, true),
        _ => return None,
    };
    let is_question = match question {
        ["what" | "whats" | "who" | "where" | "when" | "how" | "which" | "why", _, ..] if looks => true,
        ["what" | "who" | "where" | "when", "is" | "are" | "was" | "were", about, ..]
        | ["who", "invented" | "discovered" | "wrote" | "painted" | "composed" | "founded", about, ..] => !NOTHING_TO_FIND.contains(about),
        _ => false,
    };
    (is_question && question.len() <= LONGEST_SEARCH)
        .then(|| Command::Web { app: None, to: To::Words(question.join(" ")) })
}

/// "Who is the Prime Minister of India?" It can also be said to somebody else, so it is only for when nothing else fits.
pub(crate) fn question(heard: &str) -> Option<Command> {
    const BETWEEN_PEOPLE: [&str; 42] = [
        "i", "im", "my", "me", "mine", "we", "us", "our", "you", "your", "youre", "yours", "he", "hes", "his", "him", "she", "shes", "her", "it", "its", "they",
        "their", "them", "this", "that", "these", "those", "there", "here", "wrong", "going", "happening", "up", "matter", "problem", "point", "plan",
        "dinner", "lunch", "bro", "mom",
    ];
    let all = words(heard);
    let words: Vec<&str> = all.iter().map(String::as_str).collect();
    let asks = matches!(words[..], ["whats" | "whos" | "wheres", ..] | ["what" | "who" | "where" | "when", "is" | "are" | "was" | "were" | "does" | "did", ..])
        || matches!(words[..], ["who", "invented" | "discovered" | "wrote" | "painted" | "composed" | "founded" | "won" | "made", ..])
        || matches!(words[..], ["how", "many" | "much" | "old" | "tall" | "far" | "big" | "long" | "high" | "deep" | "to" | "do" | "does" | "did", ..])
        || matches!(words[..], ["why", "is" | "are" | "was" | "were" | "do" | "does" | "did", ..] | ["which", _, "is" | "are" | "was" | "has", ..]);
    let about = if let ["how", "do" | "can", "i" | "you", rest @ ..] = &words[..] { rest } else { &words[..] };
    let least = if crate::voice_answer::is_short(heard) { 3 } else { 4 };
    let fits = (least..=LONGEST_SEARCH).contains(&words.len()) && !about.iter().any(|word| BETWEEN_PEOPLE.contains(word));
    (asks && fits).then(|| Command::Web { app: None, to: To::Words(heard.trim().trim_end_matches(['.', '?', '!']).into()) })
}

/// From the text as it was heard, because capitals and commas belong to it.
fn typing(heard: &str) -> Option<Command> {
    let gap = |c: char| c.is_whitespace() || [',', ':'].contains(&c);
    // The rest after a word or two that `heard` begins with.
    let after = |heard: &'_ str, start: &str| -> Option<usize> {
        let same = heard.get(..start.len())?.eq_ignore_ascii_case(start);
        (same && heard[start.len()..].starts_with(gap)).then_some(start.len())
    };
    let mut rest = heard.trim();
    while let Some(n) = BEFORE.iter().find_map(|polite| after(rest, polite)) {
        rest = rest[n..].trim_start_matches(gap);
    }
    let mut text = rest[after(rest, "type")?..].trim_matches(gap);
    let one_sentence = ![". ", "? ", "! "].iter().any(|end| text.contains(end)) && !text.ends_with("..");
    if one_sentence {
        text = text.strip_suffix('.').unwrap_or(text);
    }
    if let Some(quoted) = text.strip_prefix(['"', '“']).and_then(|t| t.strip_suffix(['"', '”'])) {
        text = quoted;
    }
    (!text.is_empty()).then(|| Command::Type(text.into()))
}

fn numbers(words: &[&str]) -> Option<Command> {
    match words {
        ["more", "numbers"] | ["show", "more", "numbers"] | ["next", "numbers"] => Some(Command::MoreNumbers),
        ["numbers"] | ["show", "number" | "numbers"] => Some(Command::Numbers(true)),
        ["hide", "number" | "numbers"] => Some(Command::Numbers(false)),
        _ => None,
    }
}

/// `words` with the filler, because it can be part of a name: "Remember me".
/// The search result that is about what was searched, and not a video or an ad above it.
pub const MAIN_RESULT: &str = "main result";

/// "The first main link that appears", "the top result", "the first website": which one of what a search found.
fn search_result(name: &[&str]) -> Option<(&'static str, Option<u8>)> {
    const MAIN: [&str; 9] = ["main", "top", "official", "actual", "real", "proper", "original", "correct", "right"];
    let end = name.iter().position(|word| ["that", "which", "on", "in", "from", "here", "below"].contains(word)).filter(|at| *at > 0);
    let (name, tail) = name.split_at(end.unwrap_or(name.len()));
    let is_tail = tail.iter().all(|word| {
        ["that", "which", "on", "in", "from", "here", "below", "appears", "appear", "shows", "show", "comes", "pops", "up", "you", "see", "is", "there", "page", "screen", "google", "list", "results", "search", "the", "this"].contains(word)
    });
    let (noun, about) = name.split_last()?;
    let nth = about.iter().find_map(|word| ordinal(word));
    let is_main = about.iter().any(|word| MAIN.contains(word));
    let is_about = about.iter().all(|word| ordinal(word).is_some() || MAIN.contains(word) || ["search", "google", "web", "one"].contains(word));
    let of_search = about.iter().any(|word| ["search", "google", "web"].contains(word)) || ["website", "site", "websites"].contains(noun);
    if !is_tail || !is_about || !["link", "links", "result", "results", "website", "websites", "site"].contains(noun) {
        return None;
    }
    match nth {
        None | Some(1) if is_main => Some((MAIN_RESULT, None)),
        Some(_) if is_main || of_search => Some(("result", nth)),
        // "The first link that appears"
        Some(_) if !tail.is_empty() => Some((if noun.starts_with("link") { "link" } else { "result" }, nth)),
        _ => None,
    }
}

fn press(words: &[&str]) -> Option<Command> {
    // "Open YouTube Music and play the first song"
    if let ["play", "the", nth, noun @ ("song" | "track" | "video")] | ["play", nth, noun @ ("song" | "track" | "video")] = words {
        let name = if *noun == "video" { "video" } else { "song" };
        return ordinal(nth).map(|nth| Command::Press { name: name.into(), how: Click::Left, nth: Some(nth) });
    }
    if let [verb, name @ ..] = words {
        let name = if let ("go", ["to", name @ ..]) | (_, ["on", name @ ..]) = (*verb, name) { name } else { name };
        let name: Vec<&str> = name.iter().copied().filter(|word| !["the", "a", "my", "very"].contains(word)).collect();
        if PRESS.contains(verb) || ["open", "visit", "go", "pick", "enter"].contains(verb) {
            if let Some((name, nth)) = search_result(&name) {
                return Some(Command::Press { name: name.into(), how: Click::Left, nth });
            }
        }
    }
    let (how, mut name, opens) = match words {
        ["right", "click", name @ ..] => (Click::Right, name, false),
        ["double", "click", name @ ..] => (Click::Double, name, false),
        ["open", name @ ..] => (Click::Left, name, true),
        ["check", "my", ..] => return None,
        [verb, name @ ..] if PRESS.contains(verb) => (Click::Left, name, false),
        _ => return None,
    };
    while let ["on" | "the" | "a" | "an" | "my", rest @ ..] = name {
        name = rest;
    }
    if let ["that", rest @ ..] = name {
        name = if rest.len() > 1 { rest } else { name };
    }
    // "Number three product", but "number three" alone can be the name of a button as well.
    if let Some((nth, noun)) = which(name).filter(|(_, noun)| name[0] == "number" || name.len() > 2 && name[name.len() - 2] == "number" && noun.len() == 1) {
        return (!opens || KINDS.contains(&noun[0])).then(|| Command::Press { name: noun.join(" "), how, nth: Some(nth) });
    }
    let nth = name.first().and_then(|word| ordinal(word));
    if nth.is_some() && name.len() > 1 {
        name = &name[1..];
    }
    let is_kind = name.last().is_some_and(|word| KINDS.contains(word));
    // "Open Second Life" is about an app.
    if opens && (nth.is_none() || !is_kind) {
        return None;
    }
    if is_kind && name.len() > 1 {
        name = &name[..name.len() - 1];
    }
    (1..=6).contains(&name.len()).then(|| Command::Press { name: name.join(" "), how, nth })
}

/// "Second product", "number two product", "product number two" and "number two": which one of what.
pub(crate) fn which<'a>(name: &[&'a str]) -> Option<(u8, Vec<&'a str>)> {
    // How the speech model writes these numbers.
    let nth = |word: &str| match word {
        "to" | "too" => Some(2),
        "for" => Some(4),
        "tree" => Some(3),
        "ate" => Some(8),
        word => number(&[word]).and_then(|n| u8::try_from(n).ok()).filter(|n| *n > 0),
    };
    Some(match name {
        ["number", n] => (nth(n)?, vec!["one"]),
        ["number", n, noun @ ..] => (nth(n)?, noun.to_vec()),
        [noun @ .., "number", n] => (nth(n)?, noun.to_vec()),
        [first, noun @ ..] if !noun.is_empty() => (ordinal(first)?, noun.to_vec()),
        _ => return None,
    })
}

pub(crate) fn ordinal(word: &str) -> Option<u8> {
    const WORDS: [&str; 10] =
        ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
    let digits = word.trim_end_matches(|c: char| c.is_ascii_alphabetic());
    let suffix = ["st", "nd", "rd", "th"].contains(&&word[digits.len()..]);
    WORDS.iter().position(|w| *w == word).map(|n| n as u8 + 1).or_else(|| digits.parse().ok().filter(|n| suffix && *n > 0))
}

/// Lower case, without punctuation and politeness.
pub(crate) fn words(text: &str) -> Vec<String> {
    // The speech model writes "OpenSteam".
    let heard = ["Open", "Close"].iter().find_map(|verb| Some(format!("{verb} {}", text.strip_prefix(verb).filter(|rest| rest.starts_with(char::is_uppercase))?)));
    let heard = heard.as_deref().unwrap_or(text);
    let plain = heard.to_lowercase().replace(['\'', '’'], "").replace('%', " percent ").replace('+', " plus ");
    let plain: String = plain.chars().map(|c| if c.is_alphanumeric() { c } else { ' ' }).collect();
    let mut plain = format!(" {} ", plain.split_whitespace().collect::<Vec<_>>().join(" "));
    for (from, to) in SPELLING {
        plain = plain.replace(&format!(" {from} "), &format!(" {to} "));
    }
    let mut words: Vec<&str> = plain.split_whitespace().collect();
    let polite = |some: &[&str], list: &[&str]| list.contains(&some.join(" ").as_str());
    while let Some(n) = (1..=words.len().min(4)).find(|n| polite(&words[..*n], &BEFORE)) {
        words.drain(..n);
    }
    while let Some(n) = (1..=words.len().min(2)).find(|n| polite(&words[words.len() - n..], &AFTER)) {
        words.truncate(words.len() - n);
    }
    words.into_iter().map(String::from).collect()
}

fn command(words: &[&str]) -> Option<Command> {
    // "Open a new tab in Chrome"
    if let Some(at) = words.iter().rposition(|word| ["in", "on"].contains(word)) {
        if BROWSERS.contains(&words[at + 1..].concat().as_str()) {
            return command(&words[..at]).filter(|command| matches!(command, Command::Tab(_)));
        }
    }
    let is_number = |word: &&str| number(&[*word]).is_some();
    let from = words.iter().position(is_number).unwrap_or(words.len());
    let to = words.iter().rposition(is_number).map_or(words.len(), |last| last + 1);
    let said = &words[from..to];

    let mut means = Vec::new();
    for word in words[..from].iter().chain(&words[to..]) {
        means.extend(meaning(word)?.split_whitespace());
    }
    means.sort_unstable();
    means.dedup();
    let has = |means: &[&str], any: &[&str]| any.iter().any(|m| means.contains(m));

    // "Turn it up" and "turn the music up" are about the volume.
    if has(&means, &["up", "down"]) && (means.contains(&"music") || means.iter().all(|m| ["turn", "up", "down", "max"].contains(m))) {
        if !has(&means, &["turn", "music"]) {
            return None;
        }
        means.push("volume");
    }
    let make: Option<fn(Level) -> Command> = match (means.contains(&"volume"), means.contains(&"brightness")) {
        (true, false) => Some(Command::Volume),
        (false, true) => Some(Command::Brightness),
        _ => None,
    };
    if let Some(make) = make {
        means.retain(|m| !["volume", "brightness", "turn", "go", "screen", "computer", "music"].contains(m));
        if means.contains(&"on") {
            means.retain(|m| *m != "back");
        }
        let is_volume = make(Level::To(0)) == Command::Volume(Level::To(0));
        let to_level = words[..from].last().is_some_and(|word| ["to", "at"].contains(word));
        return level(&means, said, to_level).map(make).or(match means.as_slice() {
            ["mute"] | ["off"] if is_volume && said.is_empty() => Some(Command::Mute(true)),
            ["unmute"] | ["on"] if is_volume && said.is_empty() => Some(Command::Mute(false)),
            _ => None,
        });
    }
    // "Skip this one"
    if !matches!(said, [] | ["one"]) {
        return None;
    }

    // "Go down", "page down"
    if has(&means, &["go", "page"]) && has(&means, &["up", "down", "top", "bottom"]) {
        means.push("scroll");
    }
    let needless: [(&[&str], &[&str]); 4] = [
        (&["scroll"], &["page"]),
        (&["on", "up", "down", "top", "bottom", "previous"], &["back"]),
        (&["pause"], &["play"]),
        (&["go", "turn"], &["go", "turn"]),
    ];
    for (with, drop) in needless {
        if has(&means, with) {
            means.retain(|m| !drop.contains(m));
        }
    }
    means.sort_unstable();
    means.dedup();
    let fits = |phrase: &&str| {
        let mut phrase: Vec<&str> = phrase.split(' ').collect();
        phrase.sort_unstable();
        phrase == means
    };
    COMMANDS.iter().find(|(_, phrases)| phrases.iter().any(|p| fits(p))).map(|(command, _)| command.clone())
}

/// None for a word that does not belong in a command, "" for one that changes nothing.
fn meaning(word: &str) -> Option<&'static str> {
    let of = |fits: &dyn Fn(&str) -> bool| {
        MEANINGS.iter().find(|(_, words)| words.split(' ').any(fits)).map(|(meaning, _)| *meaning)
    };
    of(&|known| known == word).or_else(|| of(&|known| FORGIVEN.contains(&known) && alike(known, word)))
}

/// `to_level`: "up to 60" is a level, "up 60" and "up by 60" are a difference.
fn level(means: &[&str], said: &[&str], to_level: bool) -> Option<Level> {
    let percent = match said {
        [] => None,
        said => Some(u8::try_from(number(said)?).ok().filter(|p| *p <= 100)?),
    };
    match (means, percent) {
        ([] | ["up"] | ["down"], Some(p)) if to_level || means.is_empty() => Some(Level::To(p)),
        (["up"], p) => Some(Level::By(p.map_or(STEP, |p| p as i8))),
        (["down"], p) => Some(Level::By(-p.map_or(STEP, |p| p as i8))),
        (["max"] | ["max", "up"] | ["maximize"], None) => Some(Level::To(100)),
        (["min"] | ["down", "max"] | ["down", "min"] | ["minimize"], None) => Some(Level::To(0)),
        (["half"], None) => Some(Level::To(50)),
        _ => None,
    }
}

pub(crate) fn number(words: &[&str]) -> Option<u32> {
    const SMALL: [&str; 20] = [
        "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
        "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
    ];
    const TENS: [&str; 8] = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
    let small = |word: &str| SMALL.iter().position(|s| *s == word).map(|n| n as u32);
    let tens = |word: &str| TENS.iter().position(|t| *t == word).map(|n| (n as u32 + 2) * 10);
    match words {
        [one] => one.parse().ok().or_else(|| small(one)).or_else(|| tens(one)).or((*one == "hundred").then_some(100)),
        ["one", "hundred"] => Some(100),
        [ten, one] => Some(tens(ten)? + small(one).filter(|n| (1..10).contains(n))?),
        _ => None,
    }
}

/// Spaces and marks do not count, because the speech model writes "Whats App".
pub(crate) fn squeeze(name: &str) -> String {
    name.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect()
}

/// `said`, squeezed, is one or more whole words out of the name.
pub(crate) fn holds(name: &str, said: &str) -> bool {
    let words: Vec<String> = name.split_whitespace().map(squeeze).collect();
    for from in 0..words.len() {
        let mut joined = String::new();
        for word in &words[from..] {
            joined.push_str(word);
            if joined == said {
                return true;
            }
            if joined.len() > said.len() {
                break;
            }
        }
    }
    false
}

/// One letter wrong in five, or one in three for longer words: "Spatifi" is Spotify, "work" is not Word.
fn alike(a: &str, b: &str) -> bool {
    let length = a.chars().count().max(b.chars().count());
    distance(a, b) * if length < 6 { 5 } else { 3 } <= length
}

pub(crate) fn distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, x) in a.chars().enumerate() {
        let mut corner = std::mem::replace(&mut row[0], i + 1);
        for (j, y) in b.iter().enumerate() {
            let here = (corner + usize::from(x != *y)).min(row[j] + 1).min(row[j + 1] + 1);
            corner = std::mem::replace(&mut row[j + 1], here);
        }
    }
    row[b.len()]
}

fn open(name: &[&str], apps: &[String]) -> Option<Command> {
    if name.is_empty() {
        return None;
    }
    let bare = match name {
        ["folder", rest @ ..] if !rest.is_empty() && rest[0] != "of" => rest,
        [rest @ .., "folder" | "app"] if !rest.is_empty() => rest,
        // "Open YouTube Music on Chrome"
        [rest @ .., "on" | "in", "chrome" | "browser" | "google"] if site(rest).is_some() => rest,
        _ => name,
    };
    if let [one] = bare {
        if let Some((_, folder)) = FOLDERS.iter().find(|(folder, _)| folder == one || folder.strip_suffix('s') == Some(one)) {
            return Some(Command::OpenFolder(*folder));
        }
    }
    if !apps.iter().any(|app| squeeze(app) == bare.concat()) {
        if let Some(site) = site(bare) {
            return Some(Command::Web { app: None, to: To::Page(site.address.into()) });
        }
    }
    // The whole name first: the end of "Whats App" belongs to it.
    for name in [name, bare] {
        match app(&name.concat(), apps) {
            Found::One(app) => return Some(Command::OpenApp(app)),
            Found::Several => return None,
            Found::Nothing => {}
        }
    }
    // "Open that link" is no name.
    (is_name(bare) && !["that", "this", "it"].contains(&bare[0])).then(|| Command::Find(bare.join(" ")))
}

enum Found {
    One(String),
    Several,
    Nothing,
}

/// The exact name first, then whole words out of a name ("chrome" is Google Chrome), then one that sounds
/// alike.
fn app(said: &str, apps: &[String]) -> Found {
    let pick = |fits: &dyn Fn(&str) -> bool| {
        let mut found: Vec<&String> = apps.iter().filter(|name| fits(name)).collect();
        found.dedup();
        match found.as_slice() {
            [] => Found::Nothing,
            [one] => Found::One((*one).clone()),
            _ => Found::Several,
        }
    };
    let steps: [&dyn Fn(&str) -> bool; 3] =
        [&|name| squeeze(name) == said, &|name| holds(name, said), &|name| alike(&squeeze(name), said)];
    steps.iter().map(|fits| pick(fits)).find(|found| !matches!(found, Found::Nothing)).unwrap_or(Found::Nothing)
}

/// Something to look for is short. A longer sentence was not meant for WindAI.
fn is_name(words: &[&str]) -> bool {
    (1..=4).contains(&words.len())
}

/// What the language model answered, as steps. None at all if one of them can't be right.
pub fn from_model(heard: &str, calls: &[Call], apps: &[String]) -> Vec<Command> {
    let steps: Option<Vec<Command>> = calls
        .iter()
        .map(|(name, about)| {
            let about = &as_heard(heard, about);
            corrected(heard, from_call(name, about, apps).filter(|_| was_said(heard, name, about))?, calls.len() == 1)
        })
        .collect();
    join(steps.unwrap_or_default().into_iter())
}

/// The rules are instant and sure. The model is for what they did not understand.
pub fn needs_model(heard: &str, rules: &[Command]) -> bool {
    rules.is_empty() || half_understood(heard, rules)
}

/// Whether the model's steps are better than what the rules found.
pub fn prefer_model(rules: &[Command], model: &[Command]) -> bool {
    match rules {
        // "Save and continue" can be one button or two. The screen tells, see `voice_touch::parts`.
        [Command::Press { name, .. }] if name.contains(" and ") && !name.contains(" then ") => {
            model.iter().any(|step| !matches!(step, Command::Press { .. }))
        }
        _ => !model.is_empty(),
    }
}

/// One of these is said by whoever wants all of the text gone.
const CLEARS: [&str; 16] = [
    "clear", "delete", "remove", "erase", "wipe", "empty", "rid", "scrap", "scratch", "throw", "out", "blank", "clean", "gone", "zero", "text",
];

/// Whoever begins like this wants something that WindAI can't do. The model then takes the closest it knows.
const OTHER_VERBS: [&str; 63] = [
    "add", "archive", "attach", "backup", "block", "book", "burn", "buy", "calculate", "call", "check", "compress", "convert", "count",
    "create", "define", "dial", "download", "draw", "duplicate", "eject", "encrypt", "explain", "extract", "format", "group", "insert", "install",
    "invite", "keep", "leave", "loop", "merge", "message", "navigate", "order", "pair", "pin", "read", "record", "rename", "repeat", "replace",
    "resize", "restore", "rotate", "scan", "schedule", "share", "shuffle", "snooze", "sort", "split", "summarize", "sync", "translate", "uninstall", "unlike",
    "unpin", "unzip", "upload", "wake", "zip",
];

/// The volume, the window and the text are not meant if one of these is there.
const OTHER_THINGS: [&str; 36] = [
    "account", "alarm", "autoplay", "cache", "call", "camera", "chat", "conversation", "cookies", "corner", "email", "emails", "font", "headphones", "episode",
    "listening", "meeting", "message", "messages", "mic", "microphone", "monitor", "notification", "notifications", "number", "password", "photo",
    "photos", "playlist", "quality", "side", "size", "smaller", "transparent", "upside", "webcam",
];

/// One of these says what a command is about, in whatever words the rest is.
fn is_named(words: &[&str], step: &Command) -> bool {
    let by: &[&str] = match step {
        Command::Volume(_) => &["volume", "sound", "audio", "loud", "louder", "quiet", "quieter", "hear", "music", "song", "noise", "ears"],
        Command::Mute(_) => &["sound", "audio", "volume", "hear", "shush", "silence", "quiet", "noise"],
        Command::Brightness(_) => &["brightness", "screen", "display", "bright", "brighter", "dark", "darker", "dim", "eyes", "blinding"],
        Command::Media(Media::Play) => &["play", "playing", "music"],
        Command::Media(_) => &["song", "music", "track", "tune", "video", "playing", "play"],
        Command::Radio { .. } => &["wifi", "internet", "bluetooth", "online", "offline", "headphones", "earbuds"],
        Command::Window(_) => &["window"],
        Command::Tab(_) => &["tab", "page", "site", "website"],
        // Nobody asks "did you lock it" of a computer.
        Command::Lock if words.ends_with(&["lock", "it"]) && !["did", "do", "dont", "you", "can", "could", "please"].contains(&words[0]) => return words.len() > 2,
        Command::Lock => &["computer", "laptop", "pc", "screen", "everything", "desk"],
        Command::Screenshot => &["screen", "display", "screenshot"],
        _ => return true,
    };
    words.iter().any(|word| by.contains(word)) || words.ends_with(&["reload", "this"])
}

/// Whether the model took one thing for another. It has no word for "I can't do that".
fn is_something_else(words: &[&str], step: &Command, alone: bool) -> bool {
    let any = |some: &[&str]| words.iter().any(|word| some.contains(word));
    // "Keep my changes, save the file"
    // "Convert five miles to kilometers"
    let asks_the_web = matches!(step, Command::Web { to: To::Words(_), .. }) && !any(&["this", "that", "it", "these"]);
    let wants_other = alone && !asks_the_web && words.first().is_some_and(|word| OTHER_VERBS.contains(word)) && !any(&["save"]);
    if wants_other || words.starts_with(&["back", "up"]) || words.windows(3).any(|three| three == ["side", "by", "side"]) {
        return true;
    }
    let known = |word: &&str| {
        FILLER.contains(word) || ["again", "one", "that", "before", "now", "back"].contains(word) || meaning(word).is_some()
    };
    // "Turn up the heating" is not about the volume.
    if alone && !is_named(words, step) && !words.iter().all(|word| known(word) || number(&[*word]).is_some()) {
        return true;
    }
    let level_was_said = |level: &Level| {
        let numbers: Vec<u32> = (0..words.len()).flat_map(|i| [words.get(i..i + 1), words.get(i..i + 2)]).flatten().filter_map(number).collect();
        let level = match level {
            Level::To(level) => u32::from(*level),
            Level::By(by) => by.unsigned_abs().into(),
        };
        // "This one is too loud"
        numbers.contains(&level) || numbers.iter().all(|n| *n == 1) || any(&["quarter", "quarters"])
    };
    match step {
        Command::Volume(level) | Command::Brightness(level) => !level_was_said(level) || alone && any(&OTHER_THINGS),
        // "Play some jazz" is about certain music.
        Command::Media(Media::Play) => {
            let what = words.iter().position(|word| *word == "play").map_or(&[][..], |i| &words[i + 1..]);
            alone && (any(&OTHER_THINGS) || !what.iter().all(|word| known(word)))
        }
        Command::Media(_) | Command::Mute(_) => alone && any(&OTHER_THINGS),
        Command::Window(_) => any(&["windows", "apps", "tabs", "programs"]) || alone && (any(&OTHER_THINGS) || words.ends_with(&["on", "top"])),
        Command::Tab(_) => {
            any(&["tabs", "windows"]) || words.windows(2).any(|two| two == ["every", "tab"]) || alone && (any(&OTHER_THINGS) || any(&["window"]) && !any(&["close", "closed", "page"]))
        }
        Command::ToTab(name) => ["other", "others", "all", "home"].contains(&name.as_str()),
        Command::ClearText => any(&OTHER_THINGS) || any(&["file", "files", "folder", "folders", "browser", "history", "bin"]),
        Command::Key(Key::Copy) => alone && (any(&["link", "address", "last"]) || any(&OTHER_THINGS)),
        Command::Key(Key::Save) => words.ends_with(&["save", "as"]),
        Command::Type(_) => alone && words.first() == Some(&"write") && any(&["email", "letter", "message"]),
        Command::OpenFolder(_) => words.first() == Some(&"move"),
        // "Close Spotify" was heard as "Close 45" once.
        Command::Web { to: To::Words(_), .. } => alone && words.first() == Some(&"close"),
        _ => false,
    }
}

/// Mistakes that the model still makes after its training. `alone`: it is the only step.
fn corrected(heard: &str, step: Command, alone: bool) -> Option<Command> {
    let words = words(heard);
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    let has = |some: &[&str]| words.windows(some.len()).any(|part| part == some);
    let said_to = |by: i8| {
        let after = |i: usize| (1..=2).any(|n| words.get(i + 1..=i + n).and_then(number) == Some(by.unsigned_abs().into()));
        words.iter().enumerate().any(|(i, word)| *word == "to" && after(i))
    };
    if let Command::More(more) = &step {
        // It has these two for most of what is about songs and pictures.
        if matches!(more, More::Skip(10)) && ["song", "track", "tune"].iter().any(|word| has(&[word])) {
            return Some(Command::Media(Media::Next));
        }
        if matches!(more, More::Keys(area) if area.shown == "Pick an area to copy") && !more.was_said(&words) {
            return ["screen", "display"].iter().any(|word| has(&[word])).then_some(Command::Screenshot);
        }
        return Some(step.clone()).filter(|_| more.was_said(&words));
    }
    if let Command::SearchIn { words: what, .. } = &step {
        return Some(step.clone()).filter(|_| self::words(what).iter().all(|word| words.contains(&word.as_str())));
    }
    if is_something_else(&words, &step, alone) {
        return None;
    }
    let up = |level: &Level| matches!(level, Level::To(100) | Level::By(1..));
    Some(match step {
        Command::Volume(level) if up(&level) && has(&["too", "loud"]) => Command::Volume(Level::By(-10)),
        Command::Brightness(level) if up(&level) && (has(&["too", "bright"]) || has(&["blinding"])) => Command::Brightness(Level::By(-10)),
        Command::Press { .. } | Command::OpenApp(_) | Command::Find(_)
            if has(&["dont", "want", "to"]) || words.first() == Some(&"is") => return None,
        // Put together from two places: there is no such thing on the screen.
        Command::Press { name, .. } if name.starts_with("off ") || !in_one_piece(&words, &name) => return None,
        Command::Find(name) if name.starts_with("what") => return None,
        // "Tell me who broke it"
        Command::Web { to: To::Words(what), .. }
            if ["it", "him", "her", "them", "us", "you"].iter().any(|word| what.ends_with(&format!(" {word}"))) => return None,
        // "Down to twenty" is not "down by twenty".
        Command::Volume(Level::By(by)) if said_to(by) => Command::Volume(Level::To(by.unsigned_abs())),
        Command::Brightness(Level::By(by)) if said_to(by) => Command::Brightness(Level::To(by.unsigned_abs())),
        // "Skip the ad" and "go forward ten seconds" are about the video itself, "play the second one" about a list.
        Command::Media(_) | Command::Tab(_)
            if ["ad", "ads", "add", "seconds", "minutes", "about", "called"].iter().any(|word| has(&[word])) => return None,
        Command::Media(Media::Next | Media::Previous)
            if words.first() == Some(&"like") || !has(&["next"]) && words.iter().any(|word| ordinal(word).is_some()) => return None,
        Command::Tab(Tab::Next | Tab::Previous) if has(&["page"]) && !has(&["tab"]) => return None,
        // "Make the video full screen", "close the pop-up"
        Command::Volume(_) | Command::Brightness(_)
            if has(&["full", "screen"]) || has(&["fullscreen"]) || has(&["close"]) => return None,
        // Not a file.
        Command::Find(_) if words.starts_with(&["go", "to"]) || words.starts_with(&["turn"]) => return None,
        // Of a box, for example.
        Command::Volume(Level::To(_)) if has(&["volume", "of"]) && has(&["is"]) => return None,
        Command::Mute(true) if has(&["off", "mute"]) || has(&["unmute"]) || has(&["sound", "back"]) => Command::Mute(false),
        // "The Wi-Fi is off, turn it back on". With more steps, "back on" can be about another one.
        Command::Radio { wifi, on: false } if alone && (has(&["back", "on"]) || has(&["turn", "it", "on"]) || has(&["switch", "it", "on"])) => {
            Command::Radio { wifi, on: true }
        }
        // "Can you hear me now" is said on the phone.
        Command::Volume(Level::By(_)) | Command::Mute(true) if has(&["hear", "me"]) => return None,
        // "Tuck this window away", but not "make this window go away".
        Command::Window(WindowAct::Close) if has(&["window", "away"]) => Command::Window(WindowAct::Minimize),
        // "Put it on my tab"
        Command::ToTab(name) if ["it", "this", "that", "them"].contains(&name.as_str()) => return None,
        // "Write something down in Notepad" does not say what.
        Command::Type(text) if text.to_lowercase().starts_with("something") => return None,
        // "Put down your pencil" is no text to type.
        Command::Type(_) if !["type", "write", "enter", "dictate", "say"].iter().any(|word| has(&[word])) => return None,
        Command::ClearText if !CLEARS.iter().any(|word| has(&[word])) => return None,
        Command::Find(name) if has(&["switch", "to"]) => Command::ToTab(name),
        step => step,
    })
}

fn in_one_piece(heard: &[&str], name: &str) -> bool {
    let plain = |words: &mut dyn Iterator<Item = &str>| words.filter(|word| !FILLER.contains(word)).fold(" ".to_string(), |all, word| all + word + " ");
    plain(&mut heard.iter().copied()).contains(&plain(&mut name.split(' ')))
}

/// The model writes "surfexcel" for "surf excel": the same letters in other words.
fn as_heard(heard: &str, about: &serde_json::Value) -> serde_json::Value {
    let heard = words(heard);
    let mut about = about.clone();
    for key in ["name", "words"] {
        let Some(said) = about[key].as_str().map(words) else { continue };
        if said.iter().all(|word| heard.contains(word)) {
            continue;
        }
        let letters = said.concat();
        let parts = (0..heard.len()).flat_map(|from| (from + 1..=heard.len()).map(move |to| (from, to)));
        if let Some((from, to)) = parts.into_iter().find(|(from, to)| heard[*from..*to].concat() == letters) {
            about[key] = heard[from..to].join(" ").into();
        }
    }
    about
}

/// The model can make words up: "videos about knitting" became a search for "cats".
fn was_said(heard: &str, name: &str, about: &serde_json::Value) -> bool {
    let heard = words(heard);
    // The names of keys, and "web" for a search, are WindAI's own words.
    ["name", "words", "text", "where"].iter().filter_map(|key| about[*key].as_str().map(|said| (*key, said))).all(|(key, said)| {
        name == "key" || (key, said) == ("where", "web") || words(said).iter().all(|word| heard.contains(word))
    })
}

/// Several steps that the rules took for one, like a button called "file then save as".
fn half_understood(heard: &str, rules: &[Command]) -> bool {
    let names = rules.iter().any(|step| matches!(step, Command::Press { .. } | Command::Find(_) | Command::Search(_)));
    let typed = rules.iter().any(|step| matches!(step, Command::Type(_)));
    // "Open Chrome and search for cats" became one step.
    let two_in_one = |step: &&Command| matches!(step, Command::Web { app: Some(_), .. } | Command::SearchIn { .. });
    names && !typed && (joints(heard).len() >= rules.len() + rules.iter().filter(two_in_one).count() || matches!(rules, [Command::Find(name)] if name.contains(" after ")))
}

fn from_call(name: &str, about: &serde_json::Value, apps: &[String]) -> Option<Command> {
    use serde_json::Value;
    let plain = |key: &str| about[key].as_str().map(words);
    let bare = |key: &str| plain(key).map(|all| all.into_iter().filter(|w| !FILLER.contains(&w.as_str())).collect::<Vec<_>>());
    let level = || match (&about["to"], &about["by"]) {
        (Value::Number(to), _) => Some(Level::To(to.as_u64()? as u8)),
        (_, Value::Number(by)) => Some(Level::By(by.as_i64()? as i8)),
        _ => None,
    };
    let said = |start: &str, key: &str| understand(&format!("{start} {}", about[key].as_str()?), apps, Waiting::Nothing);
    Some(match name {
        "open" => {
            let name = bare("name")?;
            open(&name.iter().map(String::as_str).collect::<Vec<_>>(), apps)?
        }
        "close" => said("close", "name")?,
        "find" => Command::Find(bare("words")?.join(" ")),
        "search" => {
            let mut all = vec!["search".to_string()];
            all.extend(bare("where").unwrap_or_default());
            all.push("for".into());
            all.extend(bare("words")?);
            search(&all.iter().map(String::as_str).collect::<Vec<_>>(), apps)?
        }
        "media" => Command::Media(match about["do"].as_str()? {
            "play" => Media::Play,
            "pause" => Media::Pause,
            "next" => Media::Next,
            "previous" => Media::Previous,
            _ => return None,
        }),
        "volume" => Command::Volume(level()?),
        "brightness" => Command::Brightness(level()?),
        // It has called it "to" as well.
        "mute" => Command::Mute(about["on"].as_bool().or(about["to"].as_bool())?),
        "radio" => Command::Radio {
            wifi: match about["what"].as_str()? {
                "wifi" => true,
                "bluetooth" => false,
                _ => return None,
            },
            on: about["on"].as_bool()?,
        },
        "scroll" => said("scroll", "to").or_else(|| said("scroll to the", "to"))?,
        "clear" => Command::ClearText,
        "tab" if about["name"].is_string() => match said("switch to", "name") {
            Some(dark @ Command::More(_)) => dark,
            _ => Command::ToTab(bare("name").filter(|name| !name.is_empty())?.join(" ")),
        },
        "tab" => Command::Tab(match about["do"].as_str()? {
            "new" => Tab::New,
            "close" => Tab::Close,
            "back" => Tab::Back,
            "forward" => Tab::Forward,
            "next" => Tab::Next,
            "previous" => Tab::Previous,
            "reload" => Tab::Reload,
            "reopen" => Tab::Reopen,
            _ => return None,
        }),
        "window" => said("", "do").or_else(|| said("this window", "do"))?,
        "screenshot" => Command::Screenshot,
        "lock" => Command::Lock,
        "press" => {
            let Command::Press { name, nth, .. } = said("click", "name")? else { return None };
            let how = match about["how"].as_str() {
                Some("double") => Click::Double,
                Some("right") => Click::Right,
                _ => Click::Left,
            };
            Command::Press { name, how, nth: about["nth"].as_u64().map(|n| n as u8).or(nth) }
        }
        "numbers" => Command::Numbers(about["show"].as_bool()?),
        "type" => Command::Type(about["text"].as_str()?.into()),
        // Everything else in one: the model says it again in words that the rules know.
        "do" => said("", "as").filter(|command| matches!(command, Command::More(_) | Command::SearchIn { .. } | Command::OpenFolder(_)))?,
        "key" => said("press", "name").filter(|c| matches!(c, Command::Key(_))).or_else(|| said("", "name"))?,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice_more::FileAct;

    fn apps() -> Vec<String> {
        ["Spotify", "Google Chrome", "WhatsApp", "Word", "WordPad", "Settings", "Visual Studio Code", "Visual Studio Installer"]
            .map(String::from)
            .to_vec()
    }

    fn hear(text: &str) -> Option<Command> {
        understand(text, &apps(), Waiting::Nothing)
    }

    #[test]
    fn commands_use_known_meanings_and_none_is_there_twice() {
        let mut seen = std::collections::HashSet::new();
        for phrase in COMMANDS.iter().flat_map(|(_, phrases)| *phrases) {
            let mut means: Vec<&str> = phrase.split(' ').collect();
            assert!(means.iter().all(|m| MEANINGS.iter().any(|(meaning, _)| meaning == m)), "{phrase}");
            means.sort_unstable();
            assert!(seen.insert(means), "{phrase} is there twice");
        }
        let mut words = std::collections::HashSet::new();
        assert!(MEANINGS.iter().flat_map(|(_, w)| w.split(' ')).all(|w| words.insert(w)), "a word has two meanings");
        assert!(FORGIVEN.iter().all(|w| words.contains(w)));
    }

    #[test]
    fn as_the_speech_model_writes_it() {
        for (text, command) in [
            ("Scroll down.", Command::Scroll(Scroll::Down)),
            ("Pause the music.", Command::Media(Media::Pause)),
            ("Turn the volume down, please.", Command::Volume(Level::By(-STEP))),
            ("Turn off Wi-Fi.", Command::Radio { wifi: true, on: false }),
            ("Take a screen shot", Command::Screenshot),
            ("Minimise this window", Command::Window(WindowAct::Minimize)),
            ("Open downloads", Command::OpenFolder(Folder::Downloads)),
            ("Open the documents folder.", Command::OpenFolder(Folder::Documents)),
            ("Opens, Spotify.", Command::OpenApp("Spotify".into())),
            ("Open Spatifi", Command::OpenApp("Spotify".into())),
            ("Open work", Command::Find("work".into())),
            ("Open Whats App", Command::OpenApp("WhatsApp".into())),
            ("Open Chrome", Command::OpenApp("Google Chrome".into())),
            ("Find my resume.", Command::Find("resume".into())),
            ("Find me resume", Command::Find("resume".into())),
            ("Search for train ticket", Command::Search("train ticket".into())),
            ("Open my resume", Command::Find("resume".into())),
        ] {
            assert_eq!(hear(text), Some(command), "{text}");
        }
    }

    #[test]
    fn natural_wording() {
        use Command::*;
        let (up, down) = (Level::By(STEP), Level::By(-STEP));
        let groups: &[(Command, &[&str])] = &[
            (Volume(up), &[
                "Increase volume", "Increase the volume.", "Raise the volume", "Volume higher", "More volume", "Turn the sound up",
                "Turn up the music", "Can you turn the volume up a little bit?", "Make the sound louder", "Turn it up", "Crank it up",
                "Could you please increase the sound", "I want you to increase the volume", "Volume increase", "A bit louder please", "Give me more volume",
            ]),
            (Volume(down), &[
                "Decrease volume", "Decrease the volume", "Lower the volume.", "Reduce the volume", "Less volume", "Turn the music down",
                "Make it softer", "Turn down the audio", "Bring the volume down", "Music volume down", "Lower the sound a bit", "Drop the volume", "Make it quiet",
            ]),
            (Volume(Level::By(20)), &["Increase the volume by 20", "Raise volume by 20%", "Volume up by twenty", "Turn it up by 20"]),
            (Volume(Level::By(-15)), &["Lower the volume by 15 percent", "Decrease volume by fifteen"]),
            (Volume(Level::To(60)), &["Increase volume to 60", "Turn the volume down to 60%", "Change the volume to sixty", "60% volume", "Put the sound at 60"]),
            (Volume(Level::To(100)), &["Full volume", "Volume to max", "Maximum volume", "Turn the volume all the way up", "Maximize the volume"]),
            (Volume(Level::To(0)), &["Volume to zero", "Minimum volume", "Turn the volume all the way down"]),
            (Volume(Level::To(50)), &["Half volume", "Set the volume to half"]),
            (Mute(true), &["Mute", "Mute the sound", "Turn off the sound", "Mute my computer", "Silence", "Turn the volume off", "Mute the music"]),
            (Mute(false), &["Unmute", "Turn the sound back on", "Turn on the sound", "Unmute the computer"]),
            (Brightness(up), &[
                "Increase brightness", "Increase the screen brightness", "Raise the brightness", "Make the screen brighter", "Brighten the screen",
                "More brightness", "Turn up the brightness", "Brightness higher",
            ]),
            (Brightness(down), &["Decrease brightness", "Lower the brightness", "Dim the screen", "Reduce brightness", "Make the display darker", "Dim it a little"]),
            (Brightness(Level::To(30)), &["Set the screen brightness to 30", "Lower brightness to 30%", "Brightness at thirty"]),
            (Brightness(Level::To(100)), &["Full brightness", "Max brightness"]),
            (Media(self::Media::Play), &["Play", "Play some music", "Resume the song", "Continue the music", "Start the music", "Start playing music", "Unpause", "Turn on the music", "Resume"]),
            (Media(self::Media::Pause), &["Stop the music", "Stop", "Pause it", "Stop playing", "Pause this video", "Stop the song", "Turn off the music", "Pause playback"]),
            (Media(self::Media::Next), &["Next", "Skip", "Skip this song", "Skip this one", "Play the next one", "Go to the next track", "Play the next song please"]),
            (Media(self::Media::Previous), &["Last song", "Go back to the previous song", "Go back a song", "Play the previous one", "Previous"]),
            (Radio { wifi: true, on: true }, &["Enable wifi", "Switch on the Wi-Fi", "Turn the Wi-Fi back on", "Connect to Wi-Fi"]),
            (Radio { wifi: true, on: false }, &["Disable Wi-Fi", "Switch the wifi off", "Disconnect from the Wi-Fi"]),
            (Radio { wifi: false, on: true }, &["Enable Bluetooth", "Switch Bluetooth on"]),
            (Radio { wifi: false, on: false }, &["Disable bluetooth", "Can you turn off Bluetooth"]),
            (Scroll(self::Scroll::Down), &["Scroll down a bit", "Go down", "Page down", "Scroll down the page", "Scroll further down", "Move down"]),
            (Scroll(self::Scroll::Up), &["Scroll back up", "Go up", "Page up", "Go back up a little"]),
            (Scroll(self::Scroll::Top), &["Go to the top of the page", "Back to the top", "Scroll all the way up", "Jump to the top", "Go to the beginning"]),
            (Scroll(self::Scroll::Bottom), &["Go to the end of the page", "Scroll all the way down", "Scroll to the very bottom"]),
            (Tab(self::Tab::New), &[
                "Open a tab", "Open up a new tab", "Create a new tab", "Another tab", "Add a new tab", "Start a new tab", "Open one more tab",
                "Create a new tab in Chrome", "Open a new tab in Google Chrome", "Launch a new tab",
            ]),
            (Radio { wifi: true, on: false }, &["Why fi off", "Turn off the Wi-Fi", "Turn wifi off"]),
            (Radio { wifi: false, on: false }, &["BT off", "Turn off blue tooth", "Turn the Bluetooth off"]),
            (Radio { wifi: false, on: true }, &["Turn on BT", "Blue tooth on", "Turn Bluetooth on"]),
            (Tab(self::Tab::Close), &["Close the current tab", "Close this page", "Shut this tab"]),
            (Tab(self::Tab::Back), &["Back", "Go back a page", "Previous page", "Go to the previous page"]),
            (Tab(self::Tab::Forward), &["Forward", "Go forward one page"]),
            (Window(WindowAct::Close), &["Close the app", "Close the current window", "Exit this program", "Quit the app"]),
            (Window(WindowAct::Minimize), &["Minimize", "Hide this window", "Minimize it", "Minimize the app"]),
            (Window(WindowAct::Maximize), &["Maximize", "Make this window full screen", "Make it fullscreen", "Go full screen"]),
            (Screenshot, &["Screenshot", "Capture the screen", "Grab a screenshot", "Take a picture of the screen", "Can you take a screenshot for me"]),
            (Lock, &["Lock my laptop", "Lock the PC now", "Lock it", "Lock this computer please", "Lock the screen"]),
            (OpenApp("Spotify".into()), &["Launch Spotify", "Can you open Spotify for me", "Open up Spotify", "Run Spotify", "Switch to Spotify", "Go to Spotify", "Show me Spotify", "Please open the Spotify app now"]),
            (OpenFolder(Folder::Downloads), &["Show my downloads", "Go to downloads", "Open up the download folder"]),
            (Find("resume".into()), &["Look for my resume", "Can you find my resume", "Locate my resume"]),
        ];
        let wrong: Vec<String> = groups
            .iter()
            .flat_map(|(command, texts)| texts.iter().map(move |text| (command, text)))
            .filter(|(command, text)| hear(text).as_ref() != Some(command))
            .map(|(_, text)| format!("{text} -> {:?}", hear(text)))
            .collect();
        assert!(wrong.is_empty(), "{} of {} wrong:\n{}", wrong.len(), groups.iter().map(|g| g.1.len()).sum::<usize>(), wrong.join("\n"));
    }

    /// Said in a real test, and not understood then.
    #[test]
    fn clearing_text_tabs_and_questions() {
        use Command::*;
        // Without WhatsApp, which many only have as a website.
        let apps: Vec<String> = ["Spotify", "Google Chrome", "Notepad"].map(String::from).to_vec();
        let look_up = |words: &str| vec![Web { app: None, to: To::Words(words.into()) }];
        for (text, steps) in [
            ("Clear everything.", vec![ClearText]),
            ("Clear the search and search for Surf Excel", vec![Search("surf excel".into())]),
            ("OpenSteam", vec![Web { app: None, to: To::Page("https://store.steampowered.com/".into()) }]),
            ("Play any random song.", vec![More(crate::voice_more::More::Shuffle(true)), Media(self::Media::Next)]),
            ("Search for his shoes on Flip cut", vec![Web { app: None, to: To::Page("https://www.flipkart.com/search?q=shoes".into()) }]),
            ("Increase sound by her tea", vec![Volume(Level::By(30))]),
            ("Divide 14 by 6.", vec![Web { app: None, to: To::Words("14 divided by 6".into()) }]),
            ("Multiply twelve by five", vec![Web { app: None, to: To::Words("twelve times five".into()) }]),
            ("Scroll down in a smooth motion.", vec![More(crate::voice_more::More::Daily(crate::voice_daily::Daily::KeepScrolling { down: true }))]),
            ("Remove all this text.", vec![ClearText]),
            ("Delete all the text", vec![ClearText]),
            ("Erase it all", vec![ClearText]),
            ("Select all and remove everything.", vec![Key(self::Key::SelectAll), ClearText]),
            ("Remove it.", vec![Key(self::Key::Delete)]),
            ("Delete that", vec![Key(self::Key::Delete)]),
            ("Select everything and delete it", vec![Key(self::Key::SelectAll), Key(self::Key::Delete)]),
            ("Erase the lot", vec![ClearText]),
            ("Can you delete everything in this box?", vec![ClearText]),
            ("Delete all my files", vec![]),
            ("Remove everything from the garage", vec![]),
            ("Delete everything in this folder", vec![]),
            ("Clear history", vec![]),
            ("Switch to WhatsApp.", vec![ToTab("whatsapp".into())]),
            ("Open the WhatsApp tab.", vec![ToTab("whatsapp".into())]),
            ("Switch to WhatsApp on this tab.", vec![ToTab("whatsapp".into())]),
            ("Go to the tax return tab", vec![ToTab("tax return".into())]),
            ("Switch to Spotify", vec![OpenApp("Spotify".into())]),
            ("Switch to the next tab", vec![Tab(self::Tab::Next)]),
            ("Open a new tab", vec![Tab(self::Tab::New)]),
            ("Open the second tab", vec![Press { name: "tab".into(), how: Click::Left, nth: Some(2) }]),
            ("Open WhatsApp", vec![Web { app: None, to: To::Page("https://web.whatsapp.com/".into()) }]),
            ("Tell me what is 2+2.", look_up("what is 2 plus 2")),
            ("Tell me who was the first president of India", look_up("who was first president of india")),
            ("Can you tell me who invented the telephone?", look_up("who invented telephone")),
            ("How many people live in France? Look it up", look_up("how many people live in france")),
            ("Tell me who broke it", vec![]),
            ("Tell me who wrote this", vec![]),
            ("I will look it up", vec![]),
            ("Tell me what you think", vec![]),
            ("Tell me what is wrong", vec![]),
            // The song's name got lost.
            ("Search the on Spotify.", vec![]),
        ] {
            assert_eq!(understand_all(text, &apps, Waiting::Nothing), steps, "{text}");
        }
    }

    #[test]
    fn several_steps_in_one_sentence() {
        use Command::*;
        let apps: Vec<String> = apps().into_iter().chain(["Notepad".into()]).collect();
        let press = |name: &str| Press { name: name.into(), how: Click::Left, nth: None };
        let chrome = || Some("Google Chrome".to_string());
        let site = |app, url: &str| Web { app, to: To::Page(url.into()) };
        let words = |app, words: &str| Web { app, to: To::Words(words.into()) };
        for (text, steps) in [
            ("Open Chrome and search for YT music.", vec![words(chrome(), "yt music")]),
            ("Open Chrome. Search for YT music.", vec![words(chrome(), "yt music")]),
            ("Open Chrome, then search cats and dogs", vec![words(chrome(), "cats and dogs")]),
            ("Open Chrome and go to YouTube", vec![site(chrome(), "https://www.youtube.com/")]),
            ("Open Chrome and open Gmail and scroll down", vec![site(chrome(), "https://mail.google.com/"), Scroll(self::Scroll::Down)]),
            ("Open Spotify and search for lofi beats", vec![SearchIn { app: "Spotify".into(), words: "lofi beats".into() }]),
            ("Click file and save this", vec![press("file"), Key(self::Key::Save)]),
            ("Click File and then click Save as", vec![press("file"), press("save as")]),
            ("Click terms and conditions", vec![press("terms and conditions")]),
            ("Click terms and conditions and scroll down", vec![press("terms and conditions"), Scroll(self::Scroll::Down)]),
            ("Open Notepad and type hello and goodbye.", vec![OpenApp("Notepad".into()), Type("hello and goodbye".into())]),
            ("Type hello there and press enter", vec![Type("hello there".into()), Key(self::Key::Enter)]),
            ("Type bread, butter and milk", vec![Type("bread, butter and milk".into())]),
            ("Turn off Wi-Fi and Bluetooth", vec![Radio { wifi: true, on: false }, Radio { wifi: false, on: false }]),
            ("Open Chrome and Spotify", vec![OpenApp("Google Chrome".into()), OpenApp("Spotify".into())]),
            ("Pause the music and lock the computer", vec![Media(self::Media::Pause), Lock]),
            ("Search for bread and butter", vec![Search("bread and butter".into())]),
            ("Select all, copy", vec![Key(self::Key::SelectAll), Key(self::Key::Copy)]),
            ("Volume 40", vec![Volume(Level::To(40))]),
            ("Click Save and continue", vec![press("save and continue")]),
            ("Search for cut and paste", vec![Search("cut and paste".into())]),
            ("Search for how to open doors and close windows", vec![Search("how to open doors and close windows".into())]),
            ("Open YouTube and search for cats", vec![site(None, "https://www.youtube.com/results?search_query=cats")]),
            ("Open YouTube and look for cats", vec![site(None, "https://www.youtube.com/results?search_query=cats")]),
            ("Open Chrome and look for a pasta recipe", vec![words(chrome(), "pasta recipe")]),
            ("Open Spotify and find lofi beats", vec![SearchIn { app: "Spotify".into(), words: "lofi beats".into() }]),
            ("Click reply, type thanks a lot and press send", vec![press("reply"), Type("thanks a lot".into()), press("send")]),
            ("Type stop and press for change in the whole country", vec![Type("stop and press for change in the whole country".into())]),
            ("Save this file", vec![Key(self::Key::Save)]),
            ("Close Spotify and Chrome", vec![CloseApp("Spotify".into()), CloseApp("Google Chrome".into())]),
            ("Open Chrome and blorp", vec![]),
            ("Opens, Spotify.", vec![OpenApp("Spotify".into())]),
        ] {
            assert_eq!(understand_all(text, &apps, Waiting::Nothing), steps, "{text}");
        }
        for text in ["We talked about bread and butter", "Bread and scroll down", "Open the door and tell Mia about it"] {
            assert!(!understand_all(text, &apps, Waiting::Nothing).iter().any(|c| !matches!(c, Find(_))), "{text}");
        }
        assert_eq!(understand_all("Yes", &apps, Waiting::Yes), [Answer(true)]);
        assert_eq!(To::Words("café bar".into()).address(), "https://www.google.com/search?q=caf%C3%A9+bar");
    }

    #[test]
    fn searches_and_websites() {
        use Command::*;
        for (text, command) in [
            ("Google YT music", Web { app: None, to: To::Words("yt music".into()) }),
            ("Search the web for flights to Rome", Web { app: None, to: To::Words("flights to rome".into()) }),
            ("Search for YT music in Chrome", Web { app: Some("Google Chrome".into()), to: To::Words("yt music".into()) }),
            ("Search for lofi on Spotify", SearchIn { app: "Spotify".into(), words: "lofi".into() }),
            ("Search YouTube for lofi & jazz", Web { app: None, to: To::Page("https://www.youtube.com/results?search_query=lofi+jazz".into()) }),
            ("Search for lofi on YouTube", Web { app: None, to: To::Page("https://www.youtube.com/results?search_query=lofi".into()) }),
            ("Open YouTube", Web { app: None, to: To::Page("https://www.youtube.com/".into()) }),
            ("Go to YT Music", Web { app: None, to: To::Page("https://music.youtube.com/".into()) }),
            ("Go to example.com", Web { app: None, to: To::Page("https://example.com/".into()) }),
            ("Search for resume", Search("resume".into())),
            ("Google Chrome", OpenApp("Google Chrome".into())),
            ("Search for life on Mars", Search("life on mars".into())),
            ("And search for cats", Search("cats".into())),
            ("Google café & bar", Web { app: None, to: To::Words("café bar".into()) }),
            ("Search shoes on Flipkart", Web { app: None, to: To::Page("https://www.flipkart.com/search?q=shoes".into()) }),
            ("Search on Flip cart for a phone case", Web { app: None, to: To::Page("https://www.flipkart.com/search?q=phone+case".into()) }),
            ("Find shoes on Amazon", Web { app: None, to: To::Page("https://www.amazon.com/s?k=shoes".into()) }),
            ("Look for running shoes on Flipkart", Web { app: None, to: To::Page("https://www.flipkart.com/search?q=running+shoes".into()) }),
            ("Find my resume", Find("resume".into())),
            ("Find notes on Mars", Find("notes on mars".into())),
        ] {
            assert_eq!(hear(text), Some(command), "{text}");
        }
    }

    #[test]
    fn a_search_goes_to_the_site_that_is_open() {
        let amazon = "https://www.amazon.com/s?k=shoes";
        assert_eq!(on_open_site(amazon, "https://www.amazon.in/dp/B0?th=1").as_deref(), Some("https://www.amazon.in/s?k=shoes"));
        assert_eq!(on_open_site(amazon, "https://www.amazon.in").as_deref(), Some("https://www.amazon.in/s?k=shoes"));
        assert_eq!(on_open_site(amazon, "https://www.flipkart.com/"), None);
        assert_eq!(on_open_site(amazon, "chrome://newtab/"), None);
        let youtube = "https://www.youtube.com/results?search_query=lofi";
        assert_eq!(on_open_site(youtube, "https://music.youtube.com/"), None);
        assert_eq!(on_open_site("https://www.youtube.com/", "https://www.youtube.com/watch?v=1"), None, "opens the site, searches nothing");

        let titles = [
            "amazon shoes - Google Search",
            "Amazon haul - YouTube",
            "Amazon.in : google pixel",
            "Amazon.in : shoes - Memory usage - 212 MB",
            "Shoes - Buy Products Online at Best Price in India | Flipkart.com",
        ];
        assert_eq!(tab_searched(amazon, &titles), Some(3));
        assert_eq!(tab_searched("https://www.flipkart.com/search?q=shoes", &titles), Some(4));
        assert_eq!(tab_searched("https://www.reddit.com/search/?q=shoes", &titles), None);
        assert_eq!(tab_searched("https://www.flipkart.com/search?q=shoes", &["Online Shopping Site for Mobiles, Electronics, Furniture"]), Some(0));
        assert_eq!(tab_searched("https://www.amazon.com/", &titles), None, "opens the site, searches nothing");
    }

    #[test]
    fn amazon_has_a_shop_in_most_countries() {
        assert_eq!(in_country("https://www.amazon.com/s?k=tea", "IN"), "https://www.amazon.in/s?k=tea");
        assert_eq!(in_country("https://www.amazon.com/", "GB"), "https://www.amazon.co.uk/");
        assert_eq!(in_country("https://www.amazon.com/", "US"), "https://www.amazon.com/");
        assert_eq!(in_country("https://www.flipkart.com/", "IN"), "https://www.flipkart.com/");
    }

    #[test]
    fn things_on_screen() {
        use Click::*;
        let press = |name: &str, how, nth| Command::Press { name: name.into(), how, nth };
        for (text, command) in [
            ("Click Send.", press("send", Left, None)),
            ("Press send", press("send", Left, None)),
            ("Tap on Send", press("send", Left, None)),
            ("Hit the Send button", press("send", Left, None)),
            ("Can you click on Send please", press("send", Left, None)),
            ("Press play", press("play", Left, None)),
            ("Press Save", press("save", Left, None)),
            ("Tick Remember me", press("remember me", Left, None)),
            ("Check remember me", press("remember me", Left, None)),
            ("Select Dark mode", press("dark mode", Left, None)),
            ("Right-click Downloads", press("downloads", Right, None)),
            ("Right click on downloads", press("downloads", Right, None)),
            ("Double click on Report", press("report", Double, None)),
            ("Open the second result", press("result", Left, Some(2))),
            ("Click the 2nd result", press("result", Left, Some(2))),
            ("Click the third link", press("link", Left, Some(3))),
            ("Click the third Reply button", press("reply", Left, Some(3))),
            ("Show numbers", Command::Numbers(true)),
            ("Show me the numbers", Command::Numbers(true)),
            ("Hide numbers", Command::Numbers(false)),
            ("Hide the numbers.", Command::Numbers(false)),
            ("More numbers", Command::MoreNumbers),
            ("Show more numbers", Command::MoreNumbers),
        ] {
            assert_eq!(hear(text), Some(command), "{text}");
        }
    }

    #[test]
    fn typing_keeps_the_words_as_they_were_said() {
        for (text, typed) in [
            ("Type I'll be there at six.", "I'll be there at six"),
            ("Type are you coming?", "are you coming?"),
            ("Type: Hello. How are you?", "Hello. How are you?"),
            ("Please type, hello world.", "hello world"),
            ("Type \"hello\".", "hello"),
            ("Type www.example.com.", "www.example.com"),
            ("Type scroll down", "scroll down"),
        ] {
            assert_eq!(hear(text), Some(Command::Type(typed.into())), "{text}");
        }
    }

    #[test]
    fn keys_tabs_and_closing_apps() {
        use Command::*;
        for (text, command) in [
            ("Press Enter", Key(self::Key::Enter)),
            ("Hit enter.", Key(self::Key::Enter)),
            ("Press the escape key", Key(self::Key::Escape)),
            ("Press the down arrow", Key(self::Key::Down)),
            ("Press tab", Key(self::Key::Tab)),
            ("Press delete", Key(self::Key::Delete)),
            ("Select all", Key(self::Key::SelectAll)),
            ("Select everything", Key(self::Key::SelectAll)),
            ("Copy that", Key(self::Key::Copy)),
            ("Paste", Key(self::Key::Paste)),
            ("Undo that", Key(self::Key::Undo)),
            ("Save the file", Key(self::Key::Save)),
            ("Next tab", Tab(self::Tab::Next)),
            ("Go to the next tab", Tab(self::Tab::Next)),
            ("Previous tab", Tab(self::Tab::Previous)),
            ("Reload the page", Tab(self::Tab::Reload)),
            ("Refresh", Tab(self::Tab::Reload)),
            ("Reopen the tab", Tab(self::Tab::Reopen)),
            ("Reopen the last tab", Tab(self::Tab::Reopen)),
            ("Close Spotify", CloseApp("Spotify".into())),
            ("Quit the Spotify app", CloseApp("Spotify".into())),
            ("Switch to Chrome", OpenApp("Google Chrome".into())),
        ] {
            assert_eq!(hear(text), Some(command), "{text}");
        }
    }

    #[test]
    fn answers_only_count_after_a_question() {
        let after = |text: &str, waiting| understand(text, &apps(), waiting);
        for text in ["Yes", "Yes please.", "Yeah", "Yes, send it", "Do it", "Yes, I did.", "Correct"] {
            assert_eq!(after(text, Waiting::Yes), Some(Command::Answer(true)), "{text}");
            assert_eq!(after(text, Waiting::Nothing), None, "{text}");
            assert_eq!(after(text, Waiting::Numbers), None, "{text}");
        }
        for text in ["No", "No, thanks", "Cancel", "Stop"] {
            assert_eq!(after(text, Waiting::Yes), Some(Command::Answer(false)), "{text}");
        }
        assert_eq!(after("Yes but not now", Waiting::Yes), None);
        assert_eq!(after("Don't send it", Waiting::Yes), Some(Command::Answer(false)));
        assert_eq!(after("Stop the music", Waiting::Yes), Some(Command::Media(Media::Pause)));
        for text in ["12", "Twelve.", "Number 12", "Click 12", "Click on number twelve"] {
            assert_eq!(after(text, Waiting::Numbers), Some(Command::Pick(12)), "{text}");
            assert_ne!(after(text, Waiting::Nothing), Some(Command::Pick(12)), "{text}");
        }
        assert_eq!(after("12", Waiting::Nothing), None);
        // The speech model writes a lone "two" like this.
        assert_eq!(after("To.", Waiting::Numbers), Some(Command::Pick(2)));
        assert_eq!(understand_all("Click on 1, 2, and 3", &[], Waiting::Numbers), [Command::Pick(1), Command::Pick(2), Command::Pick(3)]);
        assert_eq!(understand_all("Click on number 678 and 9.", &[], Waiting::Numbers), [6, 7, 8, 9].map(Command::Pick));
        assert_eq!(understand_all("Please escape.", &[], Waiting::Nothing), [Command::Key(Key::Escape)]);
        assert_eq!(after("0", Waiting::Numbers), None);
        assert_eq!(after("Volume 40", Waiting::Numbers), Some(Command::Volume(Level::To(40))));
    }

    #[test]
    fn levels() {
        for (text, level) in
            [("Volume 40", 40), ("Set the volume to 40%.", 40), ("volume forty five percent", 45), ("volume to one hundred", 100), ("volume zero", 0)]
        {
            assert_eq!(hear(text), Some(Command::Volume(Level::To(level))), "{text}");
        }
        assert_eq!(hear("Brightness 70"), Some(Command::Brightness(Level::To(70))));
        assert_eq!(hear("Volume 400"), None);
        assert_eq!(hear("Volume forty fifty"), None);
    }

    #[test]
    fn opposites_are_never_mixed_up() {
        assert_eq!(hear("scroll town"), None);
        assert_eq!(hear("turn of wifi"), None);
        assert_eq!(hear("volume app"), None);
        assert_eq!(hear("scrawl down"), Some(Command::Scroll(Scroll::Down)));
    }

    #[test]
    fn the_exact_app_wins_and_a_tie_does_nothing() {
        assert_eq!(hear("open word"), Some(Command::OpenApp("Word".into())));
        assert_eq!(hear("open word pad"), Some(Command::OpenApp("WordPad".into())));
        assert_eq!(hear("open visual studio"), None);
        assert_eq!(hear("open visual studio code"), Some(Command::OpenApp("Visual Studio Code".into())));
    }

    #[test]
    fn ordinary_sentences_do_nothing() {
        for text in [
            "", "you", "Thank you.", "opens 45 of them every single day",
            "I should open Spotify later", "Can you believe the volume of traffic",
            "Reply to Mia that I will be late.", "The next song is my favourite one", "open", "find", "find out why he never wrote back to us",
            "What a nice day", "I think we should leave soon", "The window is dirty", "She played the next song twice", "up", "it", "close",
            "Don't turn up the volume", "Do not close this window", "Close all tabs", "Volume up and brightness down", "Turn the volume up tomorrow",
            "Go to bed", "Lock the door", "Take a break", "Turn left", "The music was playing", "He is on the phone", "Scroll down 45",
            "Stop talking", "More people", "Show me the way", "Next week", "Back in a minute", "Turn off the lights", "Close it", "Type", "Type.", "Click", "Press", "Write to Mia tomorrow", "Yes", "Save the date for me", "Copy the whole thing over there",
            "Click on the thing that he showed us yesterday evening", "It's too loud", "It's loud", "The screen is too bright", "Is the wifi on",
        ] {
            assert_eq!(hear(text), None, "{text}");
        }
    }

    #[test]
    fn a_model_may_only_use_words_that_were_said() {
        use serde_json::json;
        let heard = "Find me videos about knitting on YouTube, then click the Wi-Fi button.";
        assert!(was_said(heard, "search", &json!({"words": "knitting", "where": "youtube"})));
        assert!(!was_said(heard, "search", &json!({"words": "cats", "where": "youtube"})));
        assert!(!was_said(heard, "search", &json!({"words": "knitting", "where": "reddit"})));
        assert!(was_said(heard, "press", &json!({"name": "Wi-Fi"})));
        assert!(!was_said(heard, "type", &json!({"text": "knitting patterns"})));
        // These are WindAI's own words, not the user's.
        assert!(was_said("Google knitting", "search", &json!({"words": "knitting", "where": "web"})));
        assert!(was_said("Highlight everything", "key", &json!({"name": "select all"})));
        assert!(was_said("It's too loud", "volume", &json!({"by": -10})));
    }

    #[test]
    fn several_steps_taken_for_one_are_noticed() {
        let half = |text: &str| half_understood(text, &understand_all(text, &apps(), Waiting::Nothing));
        assert!(half("Click File, then Save as"));
        assert!(!half("Click the message box, write on my way and hit enter"));
        assert!(half("Open Word after closing Chrome"));
        assert!(!half("Click File and then click Save as"));
        assert!(!half("Click Save"));
        assert!(!half("Mute it and lock the computer"));
        assert!(!half("Type milk and bread"));
        assert!(!half("I like cats and dogs"));
    }

    /// Chrome, a search, the right result, reload, and closed again.
    #[test]
    fn a_whole_visit_by_voice() {
        let apps = ["Google Chrome".to_string()];
        let (main, reload) = (Command::Press { name: MAIN_RESULT.into(), how: Click::Left, nth: None }, Command::Tab(self::Tab::Reload));
        let search = Command::Web { app: Some("Google Chrome".into()), to: To::Words("kaggle".into()) };
        let close = Command::CloseApp("Google Chrome".into());
        for said in [
            "Open Chrome, search for Kaggle, click on the first main link, refresh the tab and close Chrome",
            "Open Chrome, search for Kaggle, click on the first main link, then refresh the tab and close Chrome.",
            "Open Chrome and search for Kaggle and click on the first main link that appears and then refresh the tab and then close Chrome",
            "Open Chrome. Search for Kaggle. Click the main link. Refresh the tab. Close Chrome.",
            // Without the pauses
            "Open Chrome search for Kaggle, click on the first main link, refresh the tab and close Chrome.",
            "Open Chrome, search for Kaggle click on the first main link refresh the tab and close Chrome.",
            "Open Chrome search for Kaggle click on the first main link refresh the tab close Chrome",
            "Open Chrome, search for Kaggle, click on the first main link, fresh the tab and close Chrome.",
        ] {
            let steps = understand_all(said, &apps, Waiting::Nothing);
            assert_eq!(steps, [search.clone(), main.clone(), reload.clone(), close.clone()], "{said}");
            assert!(!needs_model(said, &steps), "{said}");
        }
        let one = |said: &str| understand_all(said, &apps, Waiting::Nothing);
        let looks_for = |words: &str| vec![Command::Web { app: Some("Google Chrome".into()), to: To::Words(words.into()) }];
        assert_eq!(one("Open Chrome search for Kaggle"), looks_for("kaggle"));
        assert_eq!(one("Open Chrome and search for how to refresh the page on a Mac"), looks_for("how to refresh page on mac"));
        for said in ["Search for how to click on a button", "Open Notepad and type click on the door close the tab", "Search for a place to play the first game", "Open Chrome, and search for cats."] {
            assert_eq!(with_commas(said), said);
        }
        for said in ["Click on the first main link", "Click the main link", "Click on the first main link that appears", "Open the top result", "Click on the top link", "Open the official website", "Go to the main link", "Click on the main website"] {
            assert_eq!(one(said), [main.clone()], "{said}");
        }
        for (said, name, nth) in [("Click on the first website", "result", 1), ("Click on the second search result", "result", 2), ("Open the first link that appears", "link", 1), ("Click on the third link", "link", 3), ("Open the first result", "result", 1)] {
            assert_eq!(one(said), [Command::Press { name: name.into(), how: Click::Left, nth: Some(nth) }], "{said}");
        }
        for said in ["Click on main menu", "Click on the website settings", "Click on top stories", "Open the main door"] {
            assert!(!one(said).iter().any(|step| matches!(step, Command::Press { name, .. } if name == MAIN_RESULT || name == "result")), "{said}");
        }
    }

    #[test]
    fn what_the_model_gets_wrong_is_put_right() {
        use serde_json::json;
        let steps = |heard: &str, name: &str, about| from_model(heard, &[(name.into(), about)], &apps());
        use Command::*;
        use Level::*;
        assert_eq!(steps("Brightness down to twenty", "brightness", json!({"by": -20})), [Brightness(To(20))]);
        assert_eq!(steps("Turn the volume down to 25 percent", "volume", json!({"by": -25})), [Volume(To(25))]);
        assert_eq!(steps("Take the volume down by twenty", "volume", json!({"by": -20})), [Volume(By(-20))]);
        assert_eq!(steps("Let me hear it again, take it off mute", "mute", json!({"on": true})), [Mute(false)]);
        assert_eq!(steps("Bring the sound back", "mute", json!({"on": true})), [Mute(false)]);
        assert_eq!(steps("Cut the sound completely", "mute", json!({"on": true})), [Mute(true)]);
        assert_eq!(steps("The volume of the box is forty litres", "volume", json!({"to": 40})), []);
        assert_eq!(steps("Set the volume of my music to forty", "volume", json!({"to": 40})), [Volume(To(40))]);
        assert_eq!(steps("Show me knitting", "search", json!({"words": "cats"})), []);
        assert_eq!(steps("Put down your pencil", "type", json!({"text": "your pencil"})), []);
        assert_eq!(steps("Write hello there", "type", json!({"text": "hello there"})), [Type("hello there".into())]);
        assert_eq!(steps("Wipe this page clean", "clear", json!({})), [ClearText]);
        assert_eq!(steps("I liked this page a lot", "clear", json!({})), []);
        assert_eq!(steps("Flip over to my Gmail tab", "tab", json!({"name": "gmail"})), [ToTab("gmail".into())]);
        assert_eq!(steps("Flip over to my Gmail tab", "tab", json!({"name": "reddit"})), []);
        let sum = Web { app: None, to: super::To::Words("whats 2 plus 2".into()) };
        assert_eq!(steps("Quick, what's 2+2?", "search", json!({"words": "what's 2+2", "where": "web"})), [sum]);
        let wifi = |heard: &str, on| steps(heard, "radio", json!({"what": "wifi", "on": on}));
        assert_eq!(wifi("The Wi-Fi is off, turn it back on", false), [Radio { wifi: true, on: true }]);
        assert_eq!(wifi("I'm getting on a plane, switch the Wi-Fi off", false), [Radio { wifi: true, on: false }]);
        let both = [("radio".into(), json!({"what": "wifi", "on": false})), ("radio".into(), json!({"what": "bluetooth", "on": true}))];
        assert_eq!(
            from_model("Turn Wi-Fi off and Bluetooth back on", &both, &apps()),
            [Radio { wifi: true, on: false }, Radio { wifi: false, on: true }]
        );
        assert_eq!(steps("Can you hear me now", "volume", json!({"by": 10})), []);
        assert_eq!(steps("I can barely hear this", "volume", json!({"by": 10})), [Volume(By(10))]);
        assert_eq!(steps("Put it on my tab", "tab", json!({"name": "it"})), []);
        assert_eq!(steps("Tuck this window away", "window", json!({"do": "close"})), [Window(WindowAct::Minimize)]);
        assert_eq!(steps("Make this window go away", "window", json!({"do": "close"})), [Window(WindowAct::Close)]);
        assert_eq!(steps("Cut the sound completely", "mute", json!({"to": true})), [Mute(true)]);
        assert_eq!(steps("I need to write something down in Notepad", "type", json!({"text": "something down in Notepad"})), []);
        assert_eq!(steps("Now switch to Reddit", "find", json!({"words": "reddit"})), [ToTab("reddit".into())]);
    }

    #[test]
    fn the_model_can_say_it_in_words_that_the_rules_know() {
        use serde_json::json;
        let does = |heard: &str, again: &str| from_model(heard, &[("do".into(), json!({"as": again}))], &apps());
        let captions = [Command::More(More::Captions)];
        assert_eq!(does("I'd like to read along with this video", "turn on captions"), captions);
        assert_eq!(does("I'd like to read along with this video", "blorp the video"), []);
        let jazz = Command::SearchIn { app: "Spotify".into(), words: "jazz".into() };
        assert_eq!(does("I'm in the mood for jazz", "play some jazz"), [jazz]);
        assert_eq!(does("I'm in the mood for jazz", "play some rock"), []);
        // Not a way around its other commands and their checks.
        assert_eq!(does("Loop this song", "next song"), []);
        assert_eq!(does("Don't let me forget to call Mom at six", "remind me to call mom at six").len(), 1);
        assert_eq!(does("Don't let me forget to call Mom at six", "remind me to feed the cat at six"), []);
        assert_eq!(does("Don't let me forget to call Mom at six", "remind me to call mom at nine"), []);
        assert_eq!(does("Where does it say refund in here", "find refund on this page").len(), 1);
        assert_eq!(does("Where does it say refund in here", "find price on this page"), []);
        assert_eq!(does("Count down five minutes", "set a timer for five minutes").len(), 1);
        assert_eq!(does("Count down five minutes", "set a timer for ten minutes"), []);
    }

    #[test]
    fn the_model_may_not_take_one_thing_for_another() {
        use serde_json::json;
        for (heard, name, about) in [
            ("What about this playlist", "media", json!({"do": "play"})),
            ("Play some jazz", "media", json!({"do": "play"})),
            ("Convert five miles to kilometers", "volume", json!({"to": 50})),
            ("Turn the heating up to twenty two", "volume", json!({"to": 100})),
            ("Increase the font size to twenty", "volume", json!({"to": 20})),
            ("Clear my browser cache", "clear", json!({})),
            ("Delete this file", "clear", json!({})),
            ("Uninstall this program", "window", json!({"do": "close"})),
            ("Close all windows", "window", json!({"do": "close"})),
            ("Close every tab except this one", "tab", json!({"do": "close"})),
            ("Move this tab to a new window", "tab", json!({"do": "new"})),
            ("Mute my microphone", "mute", json!({"on": true})),
            ("Mute Rahul", "mute", json!({"on": true})),
            ("Turn up the bass", "volume", json!({"by": 10})),
            ("Disconnect the VPN", "radio", json!({"what": "wifi", "on": false})),
            ("Copy the link", "key", json!({"name": "copy"})),
            ("Save as", "key", json!({"name": "save"})),
            ("Close 45", "search", json!({"words": "45", "where": "web"})),
            ("Can you hear me now", "mute", json!({"on": true})),
            ("I don't want to click on anything", "press", json!({"name": "anything"})),
            ("Is the pharmacy still open", "open", json!({"name": "pharmacy still"})),
            ("Something is hogging my processor, show me what", "open", json!({"name": "what"})),
            ("Take me back to what I had open before", "open", json!({"name": "what i had"})),
            ("Tell me who broke it", "search", json!({"words": "who broke it", "where": "web"})),
            ("I want to know who killed him", "search", json!({"words": "who killed him", "where": "web"})),
            ("Turn the screen upside down", "brightness", json!({"by": -10})),
            ("I'm sick of this desktop picture, let me choose another", "press", json!({"name": "another desktop"})),
            ("Tick off my first task", "press", json!({"name": "off my first task"})),
            ("good night", "do", json!({"as": "put the computer to sleep"})),
            ("The page about history was interesting", "do", json!({"as": "find history was interesting on this page"})),
            ("Show this page in German", "do", json!({"as": "find German on this page"})),
            ("These letters are microscopic, blow them up", "do", json!({"as": "make this bold"})),
            ("Show me the words to this song", "do", json!({"as": "copy the link"})),
            ("Open that link", "do", json!({"as": "insert a link"})),
            ("Read the text on the screen out to me", "do", json!({"as": "turn on live captions"})),
            ("Get all of these words out of here", "do", json!({"as": "delete the last word"})),
        ] {
            assert_eq!(from_model(heard, &[(name.into(), about)], &apps()), [], "{heard}");
        }
        for (heard, name, about) in [
            ("Put some music on", "media", json!({"do": "play"})),
            ("This one is way too loud", "volume", json!({"by": -10})),
            ("Set the sound to about a quarter", "volume", json!({"to": 25})),
            ("Keep my changes, save the file", "key", json!({"name": "save"})),
            ("Let me see my downloads", "do", json!({"as": "show my downloads"})),
            ("I'm off to bed, let the computer sleep", "do", json!({"as": "put the computer to sleep"})),
            ("Push the one that says Continue", "press", json!({"name": "continue"})),
            ("Does it say anything about shipping on here", "do", json!({"as": "find anything about shipping on this page"})),
        ] {
            assert_eq!(from_model(heard, &[(name.into(), about)], &apps()).len(), 1, "{heard}");
        }
        for (heard, name, about, right) in [
            ("It's way too loud in here", "volume", json!({"to": 100}), Command::Volume(Level::By(-10))),
            ("All this white is blinding", "brightness", json!({"to": 100}), Command::Brightness(Level::By(-10))),
            ("I'm sick of this song", "do", json!({"as": "skip forward"}), Command::Media(Media::Next)),
            ("White backgrounds hurt my eyes, switch to dark mode", "tab", json!({"name": "dark mode"}), Command::More(More::Dark(true))),
            ("Snap a photo of what's on my display", "do", json!({"as": "take a screenshot of an area"}), Command::Screenshot),
        ] {
            assert_eq!(from_model(heard, &[(name.into(), about)], &apps()), [right], "{heard}");
        }
    }

    #[test]
    fn what_a_new_model_should_not_be_needed_for() {
        let does = |heard: &str| understand_all(heard, &apps(), Waiting::Nothing);
        let press = |name: &str| Command::Press { name: name.into(), how: Click::Left, nth: None };
        for heard in ["Make this window as big as possible", "Let this window fill everything", "Make the window bigger"] {
            assert_eq!(does(heard), [Command::Window(WindowAct::Maximize)], "{heard}");
        }
        assert_eq!(does("Open Word and write dear Sir or Madam"), [Command::OpenApp("Word".into()), Command::Type("dear Sir or Madam".into())]);
        assert_eq!(does("Click the message box, write on my way and hit enter"), [press("message"), Command::Type("on my way".into()), Command::Key(Key::Enter)]);
        assert_eq!(does("Open Word and write a letter to my landlord"), []);
        assert_eq!(does("Hit that blue Subscribe button"), [press("blue subscribe")]);
        assert_eq!(does("Check my messages on WhatsApp"), []);
        assert_eq!(does("Check remember me"), [press("remember me")]);
        assert_eq!(does("Exit."), [Command::Key(Key::Escape)]);
        let find = Command::Find("resume".into());
        assert_eq!(does("Find my resume and open it"), [find.clone(), Command::More(More::Found(FileAct::Open, 0))]);
        assert_eq!(does("Find my resume and show it in the folder"), [find, Command::More(More::Found(FileAct::Show, 0))]);
    }

    #[test]
    fn questions_are_for_the_web_unless_they_are_for_people() {
        for heard in ["Who is Narendra Modi?", "What is the full form of CPU?", "Who is the Prime Minister of India?", "What is the color of the sky?", "How tall is Mount Everest?", "What is photosynthesis?", "Why is the sky blue?", "How do I tie a tie?", "How to boil an egg"] {
            assert!(matches!(question(heard), Some(Command::Web { app: None, to: To::Words(what) }) if heard.starts_with(&what)), "{heard}");
        }
        for heard in ["What is your name, bro?", "Where did you sing?", "What is that supposed to mean?", "Who is it?", "What is going on in the kitchen", "How much did you pay for it", "What the neighborhood actually.", "When is dinner ready tonight"] {
            assert_eq!(question(heard), None, "{heard}");
        }
    }

    #[test]
    fn the_model_only_helps_where_the_rules_do_not_know() {
        let press = |name: &str| Command::Press { name: name.into(), how: Click::Left, nth: None };
        assert!(needs_model("It's way too loud", &[]));
        assert!(!needs_model("Volume 30", &[Command::Volume(Level::To(30))]));
        assert!(!prefer_model(&[press("save and continue")], &[press("save"), press("continue")]));
        assert!(prefer_model(&[press("everything and delete it")], &[Command::Key(Key::SelectAll), Command::Key(Key::Delete)]));
        assert!(prefer_model(&[press("file then save as")], &[press("file"), press("save as")]));
        assert!(!prefer_model(&[press("file then save as")], &[]));
    }

    /// Whether WindAI would do what a model learns to answer. Needs `WINDAI_ANSWERS`, sentences from `training/commands.py`.
    #[test]
    #[ignore = "a look at the training, not a check"]
    fn learned_answers_are_accepted() {
        // Any app can be installed.
        let apps = ["Spotify"].map(String::from);
        let all = std::fs::read_to_string(std::env::var("WINDAI_ANSWERS").unwrap()).unwrap();
        let all: Vec<serde_json::Value> = serde_json::from_str(&all).unwrap();
        let mut refused = 0;
        for entry in &all {
            let (say, calls) = (entry["say"].as_str().unwrap(), serde_json::from_value::<Vec<Call>>(entry["do"].clone()).unwrap());
            let named = calls.iter().filter(|(name, _)| ["open", "close"].contains(&name.as_str())).filter_map(|(_, about)| about["name"].as_str().map(String::from));
            let apps: Vec<String> = apps.iter().cloned().chain(named).collect();
            if !calls.is_empty() && from_model(say, &calls, &apps).is_empty() {
                refused += 1;
                println!("{say}\n    {calls:?}");
            }
        }
        println!("{refused} of {} refused", all.len());
    }

    /// Prints what normal talk would set off. Needs `WINDAI_GEMMA` and `WINDAI_TALK`, a file with a sentence on each line.
    #[test]
    #[ignore = "needs the model"]
    fn normal_talk_does_nothing() {
        let mut gemma = crate::gemma::Gemma::load(std::env::var("WINDAI_GEMMA").unwrap().as_ref()).unwrap();
        let talk = std::fs::read_to_string(std::env::var("WINDAI_TALK").unwrap()).unwrap();
        let (mut rules, mut model) = (0, 0);
        for said in talk.lines() {
            let by_rules = understand_all(said, &apps(), Waiting::Nothing);
            let by_model = from_model(said, &gemma.ask(said).unwrap_or_default(), &apps());
            rules += u32::from(!by_rules.is_empty());
            model += u32::from(by_rules.is_empty() && !by_model.is_empty());
            if !by_rules.is_empty() || !by_model.is_empty() {
                println!("{said}\n    rules {by_rules:?} model {by_model:?}");
            }
        }
        println!("{} sentences, the rules reacted to {rules}, the model to {model} more", talk.lines().count());
    }

    /// Prints how many of the sentences in `training/commands-test.json` and `commands-test-2.json` the
    /// rules get right. With `WINDAI_GEMMA`, the model, or `WINDAI_ANSWERS`, a model's answers in the same order and form, also how the
    /// model does and both together.
    #[test]
    #[ignore = "a comparison, not a check"]
    fn realistic_sentences() {
        use serde_json::Value;
        let apps = [
            "Spotify", "Google Chrome", "WhatsApp", "Word", "Settings", "Visual Studio Code", "Notepad", "Calculator", "Paint",
            "File Explorer", "Microsoft Edge", "Discord", "Steam", "VLC media player", "Excel", "PowerPoint", "Outlook",
        ]
        .map(String::from);
        let load = |path: String| serde_json::from_str::<Vec<Value>>(&std::fs::read_to_string(path).unwrap()).unwrap();
        // Capitals and full stops of typed text don't count.
        let even = |all: Vec<Command>| -> Vec<Command> {
            all.into_iter().map(|c| if let Command::Type(t) = c { Command::Type(words(&t).join(" ")) } else { c }).collect()
        };
        let calls = |entry: &Value| -> Option<Vec<Command>> {
            let steps: Option<Vec<Command>> =
                entry["do"].as_array()?.iter().map(|c| from_call(c[0].as_str()?, &c[1], &apps)).collect();
            Some(even(join(steps?.into_iter())))
        };
        let mut gemma = std::env::var("WINDAI_GEMMA").ok().map(|path| crate::gemma::Gemma::load(path.as_ref()).unwrap());
        let answers = std::env::var("WINDAI_ANSWERS").ok().map(load);
        // The first two were looked at between two trainings, so only the last is a fair test.
        let tests = [("round 1", "../training/commands-test.json"), ("round 2", "../training/commands-test-2.json"), ("round 3", "../training/commands-test-3.json"), ("round 4", "../training/commands-test-4.json"), ("round 5", "../training/commands-test-5.json")]
            .map(|(age, path)| load(path.into()).into_iter().map(move |entry| (age, entry)));
        let mut scores = std::collections::BTreeMap::<String, [u32; 5]>::new();
        for (i, (age, entry)) in tests.into_iter().flatten().enumerate() {
            let said = entry["say"].as_str().unwrap();
            let Some(right) = calls(&entry) else {
                println!("not possible yet: {said}");
                continue;
            };
            let rules = even(understand_all(said, &apps, Waiting::Nothing));
            let model = answers.as_ref().and_then(|all| all.get(i)).map(|answer| {
                assert_eq!(answer["say"], entry["say"]);
                even(from_model(said, &serde_json::from_value::<Vec<Call>>(answer["do"].clone()).unwrap(), &apps))
            });
            let model = gemma.as_mut().map(|gemma| even(from_model(said, &gemma.ask(said).unwrap_or_default(), &apps))).or(model);
            let both = match &model {
                Some(model) if needs_model(said, &rules) && prefer_model(&rules, model) => model.clone(),
                _ => rules.clone(),
            };
            let score = scores.entry(format!("{age}, {}", entry["group"].as_str().unwrap())).or_default();
            score[0] += 1;
            score[1] += u32::from(rules == right);
            score[2] += u32::from(model.as_ref() == Some(&right));
            score[3] += u32::from(both == right);
            // Worse than doing nothing.
            score[4] += u32::from(both != right && !both.is_empty());
            if both != right {
                println!("both   {said}\n       {both:?}");
            }
            if model.as_ref().is_some_and(|model| *model != right) {
                println!("model  {said}\n       {:?}", model.unwrap());
            }
        }
        for (group, [all, rules, model, both, wrong]) in scores {
            println!("{group}: {all} sentences, rules {rules}, model {model}, rules then model {both} (and {wrong} times something wrong)");
        }
    }
}
