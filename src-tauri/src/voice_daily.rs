//! What people do on a PC all day: files, windows, the PC itself, browser pages, calls and notes.
//! Like `voice_more`, a sentence has to fit as a whole.

use crate::voice_match::{encode, number, ordinal, understand, Click, Command, Key, Level, Media, Scroll, Tab, To, Waiting, FILLER, WindowAct};
use crate::voice_more::{as_said, at_end, duration, says, shortcut_called, time, More, When};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Daily {
    /// What is selected in the file manager. None: only opens its name.
    Rename(Option<String>),
    NewFolder(Option<String>),
    /// The files in a folder.
    Sort(&'static str),
    /// To the Recycle Bin.
    DeleteFile,
    /// Hidden files.
    Hidden(bool),
    /// The ".pdf" at the end of names.
    Endings(bool),
    EmptyBin,
    /// What the pill calls it, the program or address, and what comes after it.
    Open(&'static str, &'static str, &'static str),
    Drive(char),
    /// The newest file in "Downloads" or "Screenshots".
    Newest(&'static str),
    /// Every window but the one in front.
    CloseOthers,
    App(AppAct, String),
    /// Which part of the screen: -1 left or top, 0 the middle, 1 right or bottom.
    Place(i8, i8),
    Resize { bigger: bool },
    OnTop(bool),
    /// Neither over the whole screen nor minimized.
    Restore,
    SideBySide(String, String),
    ScreenOff,
    LogOut,
    Hibernate,
    /// In so many seconds.
    Later { restart: bool, seconds: u32 },
    NotLater,
    Tell(Fact),
    ClearClipboard,
    /// Name and address after "chrome://".
    BrowserPage(&'static str, &'static str),
    /// What the pill says, and how the entry in the menu of the tab begins.
    TabMenu(&'static str, &'static [&'static str]),
    /// The same in the menu of the page or file.
    PageMenu(&'static str, &'static [&'static str]),
    /// Names of keys, the last one is not held.
    Combo(Vec<String>),
    /// "mute", "camera", "hand" or "leave".
    Call(&'static str),
    /// Of what is selected.
    Letters(Case),
    /// Types the time, else the date.
    Now { time: bool },
    Event { title: String, when: When },
    Message(Option<String>),
    TaskDone(String),
    TaskGone(String),
    TasksCleared,
    NextTask,
    Joke,
    Say(&'static str, &'static str),
    Weather { city: Option<String>, tomorrow: bool },
    ClockIn(String),
    Read,
    StopReading,
    /// What is selected, in Google.
    LookUp,
    Store(String),
    /// What the pill says, and how the button begins, the best one first.
    Click(&'static str, &'static [&'static str]),
    /// In percent from the top.
    ScrollTo(u8),
    /// Goes on until "stop".
    KeepScrolling { down: bool },
    ScrollPace { faster: bool },
    StopScrolling,
    Sideways { right: bool },
    EmptyCart,
    /// The first and the third product.
    AddToCart(Vec<u8>),
    /// The tab of a website that is no app on this PC.
    CloseSite(String),
    /// From the first to the second.
    Random(u32, u32),
    Coin,
    /// An answer that is already known.
    Told(String, String),
    /// So many days from today.
    Day(i32),
    /// Month, day and name.
    DaysUntil(u8, u8, String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppAct {
    Minimize,
    Maximize,
    Kill,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fact {
    Address,
    Wifi,
    /// Of the drive.
    Space(char),
    Memory,
    Processor,
    Uptime,
    Windows,
    Name,
    /// Of the user, from the settings.
    User,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Case {
    Upper,
    Lower,
    Title,
}

fn page(address: &str) -> Option<Command> {
    Some(Command::Web { app: None, to: To::Page(address.into()) })
}

fn daily(what: Daily) -> Command {
    Command::More(More::Daily(what))
}

/// Without the filler.
const FIXED: &[(Daily, &[&str])] = {
    use Daily::*;
    &[
        (Rename(None), &["rename", "rename this|it|file|folder file|folder|picture|document?", "change file|folder name", "change name of this? file|folder", "give this|it file|folder? new name"]),
        (NewFolder(None), &["make|create|add|open? new folder here?", "make|create|add folder here?", "new folder", "i need|want new folder"]),
        (DeleteFile, &["delete|remove|trash this|that|selected file|folder|files|folders|picture|photo|image|document|video", "get rid of this|that|selected file|folder|files|picture|photo|document", "move|put|send this|that|it|selected file|folder|files? to|in|into recycle|trash bin|can?", "move|put|send this|that|it|selected file|folder|files? to|in|into trash|bin"]),
        (Hidden(true), &["show|see all? hidden files|folders|items", "show files|folders that|which are hidden", "unhide hidden? files|folders"]),
        (Hidden(false), &["hide hidden files|folders|items", "dont show hidden files|folders"]),
        (Endings(true), &["show file extensions|endings|types|extension", "i want|need to see file extensions"]),
        (Endings(false), &["hide file extensions|endings|types|extension"]),
        (EmptyBin, &["empty|clear|clean recycle|recycling bin", "empty|clear trash|bin", "empty|clear trash can"]),
        (Open("Recycle Bin", "shell:RecycleBinFolder", ""), &["open|show recycle|recycling bin", "whats in recycle|recycling bin", "open|show trash|bin", "open|show trash can"]),
        (Open("This PC", "shell:MyComputerFolder", ""), &["open|show this pc|computer", "open|show drives|disks"]),
        (Open("Screenshots", "shell:Screenshots", ""), &["open|show screenshots|screenshot folder?"]),
        (Newest("Downloads"), &[
            "open|show last|latest|newest|recent download", "open|show last|latest|newest|recent downloaded file|thing", "open|show last|latest|newest file|thing that? i downloaded", "open what i just? downloaded",
            "open file i just downloaded", "what|which file did i? download last|just", "whats|show last|latest download",
        ]),
        (Newest("Screenshots"), &["open|show last|latest|newest|recent screenshot|screenshots", "open screenshot i just? took"]),
        (CloseOthers, &[
            "close|quit|shut everything else", "close|quit|shut all? other windows|apps|programs", "close|quit everything|all except|but this|current one|window|app?", "close|quit all windows|apps except|but this|current one|window|app?",
        ]),
        (Place(-1, -1), &["move|put|snap this|it|window window|app? to|in|into|on top|upper left corner|quarter?"]),
        (Place(1, -1), &["move|put|snap this|it|window window|app? to|in|into|on top|upper right corner|quarter?"]),
        (Place(-1, 1), &["move|put|snap this|it|window window|app? to|in|into|on bottom|lower left corner|quarter?"]),
        (Place(1, 1), &["move|put|snap this|it|window window|app? to|in|into|on bottom|lower right corner|quarter?"]),
        (Place(0, 0), &["center|centre this|it|window window|app?", "move|put this|it|window window|app? to|in|into middle|center|centre of? screen?"]),
        (Resize { bigger: false }, &["make|resize this|window|app window|app? bit|little? smaller", "shrink this|window window|app?", "make it smaller"]),
        (Resize { bigger: true }, &["make|resize this|window|app window|app? bit|little larger|bigger|wider", "make this|window window? wider"]),
        (OnTop(true), &["this? window|app should|must stay|be on top", "keep|put|pin this|it|window window|app? always? on top|front always?", "always on top", "pin this? window|app", "keep this? window|app visible"]),
        (OnTop(false), &[
            "stop keeping this|it|window window|app? on top", "unpin this? window|app", "dont keep this|it|window window|app? on top", "turn off always on top", "take this|it|window window? off top",
        ]),
        (Restore, &["restore|unmaximize this? window|app|size", "make this|window window? normal size?", "make this window normal again", "window back? to? normal size"]),
        (ScreenOff, &["make screen|display black|blank|dark", "black screen", "blank screen", "turn|switch off screen|display|monitor|monitors", "turn|switch screen|display|monitor off", "screen|display|monitor off", "make screen|display go off"]),
        (LogOut, &["log|sign off|out of? this? windows|computer|pc|laptop|account?", "logout", "sign me? out of windows|computer|pc|laptop"]),
        (Hibernate, &["hibernate", "hibernate this? computer|pc|laptop", "put this? computer|pc|laptop in|into hibernation"]),
        (NotLater, &["cancel|stop|abort shutdown|restart|shutting|restarting down?", "cancel|stop|abort shut down", "dont shut down", "dont restart"]),
        (Tell(Fact::Address), &["whats|show|tell ip address?", "whats|show|tell i p address?", "whats computers|pcs|laptops ip address?", "whats this computers|pcs|laptops ip address?", "what is ip address", "whats ip"]),
        (Tell(Fact::Wifi), &[
            "what|which wifi|network|internet am i on|using|connected to?", "what|which wifi|network is this|it", "whats name of this? wifi|network", "whats wifi|network called|name", "am i connected to wifi|internet",
            "is wifi|internet connected|working",
        ]),
        (Tell(Fact::Space('C')), &[
            "how much|many disk|drive|storage|free? space|storage do? i? have? is|are? left|free? on|in? c|computer|pc|disk|laptop? drive?", "how full is hard|c? disk|drive|storage|computer|pc", "is disk|drive|storage|computer|pc full",
            "check|show disk|storage|free|drive space|storage", "how many gb|gigabytes|gigs are? free|left", "how much|many storage|space is|do i? have? left|free? on|in? c|computer|pc|disk|laptop? drive?",
        ]),
        (Tell(Fact::Memory), &[
            "how much memory|ram is being? used|free|left|full", "how much memory|ram do|does i|pc|computer|laptop|it have|use free|left?", "whats|show|check memory|ram usage|use", "how full is memory|ram",
        ]),
        (Tell(Fact::Processor), &["whats|show|check cpu|processor usage|use|load", "how much cpu|processor is being? used", "how busy is computer|pc|processor|cpu|laptop"]),
        (Tell(Fact::Uptime), &[
            "how long has|is computer|pc|laptop been? on|running", "when did i last restart|reboot|shutdown this? computer|pc|laptop?", "whats|show uptime", "how long has this computer|pc|laptop been on|running",
        ]),
        (Tell(Fact::Windows), &["what|which version of windows is this|it|installed", "what|which version of windows do|am i have|use|using|on|running", "what|which windows version is this|it?", "what|which windows is this", "whats windows version", "is this windows ten|eleven|10|11"]),
        (Tell(Fact::Name), &["whats name of this? computer|pc|laptop", "whats computer|pc|laptop|pcs name|called", "whats this? computers|pcs|laptops name", "what is computer|pc|laptop called|name", "whats this computer|pc|laptop called"]),
        (Tell(Fact::User), &["who am i", "whats my? name", "what is my? name"]),
        (ClearClipboard, &["clear|empty|wipe clipboard", "delete|clear clipboard history|data|contents?"]),
        (BrowserPage("Extensions", "extensions"), &["open|show|manage browser|chrome|edge? extensions|extension|addons|plugins page?"]),
        (BrowserPage("Settings", "settings"), &["open|show|go to? browser|chrome|edge|chromes settings"]),
        (BrowserPage("Passwords", "password-manager/passwords"), &["open|show|manage saved? passwords|password manager?", "where are saved? passwords", "open|show browser|chrome|edge saved? passwords"]),
        (TabMenu("Tab pinned", &["pin"]), &["pin this|current|it? tab|it?"]),
        (TabMenu("Tab unpinned", &["unpin"]), &["unpin this|current? tab"]),
        (TabMenu("Tab is silent", &["mute site", "mute tab"]), &["mute|silence this|current? tab|page|website|site"]),
        (TabMenu("Tab has sound again", &["unmute site", "unmute tab"]), &["unmute this|current? tab|page|website|site"]),
        (TabMenu("Closed them", &["close tabs to the right"]), &["close all? tabs to|on right side?", "close all? tabs after this one?", "close everything to|on right side?"]),
        (TabMenu("Own window", &["move tab to new window", "move tab to another window", "move tab to"]), &[
            "move|put|open this|current? tab|it to|in|into|as its? own|new|another|separate window", "open tab in new window", "pop this? tab out",
        ]),
        (PageMenu("Translating", &["translate to", "translate"]), &["translate this|whole|entire|current? page|website|site|article to|into|in? english?"]),
        (Call("mute"), &["mute|unmute microphone|mic|myself|me", "mute|unmute myself|microphone|mic in|on this? call|meeting", "turn|switch on|off mic|microphone", "turn|switch mic|microphone on|off"]),
        (Call("camera"), &["turn|switch on|off camera|video|webcam in|for? this? call|meeting?", "turn|switch camera|webcam on|off", "stop|start camera|webcam", "stop|start video in|for call|meeting"]),
        (Call("hand"), &["raise|lower|put hand up|down? in? meeting|call?"]),
        (Call("leave"), &["leave|end|exit|quit this? call|meeting", "hang up", "hang up this? call"]),
        (Letters(Case::Upper), &["make|put|turn|change this|it|that|text text? to|in|into? all? uppercase|caps|capitals|upper|capital letters|case?", "make this|it|that|text all caps|capitals", "uppercase this|it|that", "all caps"]),
        (Letters(Case::Lower), &["make|put|turn|change this|it|that|text text? to|in|into? all? lowercase|lower|small letters|case?", "lowercase this|it|that"]),
        (Letters(Case::Title), &["capitalize|capitalise this|it|that|text text?", "capitalize|capitalise each|every|first word|words|letter|letters", "make this|it|that|text title case"]),
        (Now { time: false }, &["insert|type|write|add|enter|put todays|current? date in|here?", "insert|type|write date of today"]),
        (Now { time: true }, &["insert|type|write|add|enter|put current? time in|here?"]),
        (Message(None), &["send|write|open|new new? whatsapp message|text", "send|write message|text on|in|through|via whatsapp"]),
        (TasksCleared, &["clear|delete|remove all? completed|finished|done tasks|reminders|todos", "clear|delete|remove tasks|reminders that|which? are? done|finished|completed", "clean up tasks|reminders"]),
        (NextTask, &["whats next? reminder|task", "what is next reminder|task", "whats next on list|to-do-list|tasks|agenda", "when is next reminder|task", "what do i have to do next", "what should|do|can i do next"]),
        (Coin, &["flip|toss|throw coin", "heads or tails"]),
        (Random(1, 6), &["roll|throw dice|die"]),
        (Random(2, 12), &["roll|throw two dice"]),
        (Random(1, 100), &["pick|give|choose|tell|generate random number", "random number"]),
        (Day(1), &["what day|date is it? tomorrow", "whats tomorrows date|day", "whats date tomorrow", "what day|date will it be tomorrow"]),
        (Day(-1), &["what day|date was it? yesterday", "what was date|day yesterday", "whats yesterdays date", "what was yesterdays date|day"]),
        (Sideways { right: true }, &["scroll|swipe|move to? right", "scroll sideways"]),
        (Sideways { right: false }, &["scroll|swipe|move to? left"]),
        (ScrollTo(50), &["scroll|go|move|jump down|up? to middle|center|centre|half|halfway of? this? page?", "scroll|go halfway down? page?"]),
        (Click("Skipped", &["skip ad", "skip ads", "skip"]), &["skip this? ad|ads|add|advert|advertisement"]),
        (Click("Closed", &["close ad", "close", "dismiss", "no thanks", "not now", "maybe later"]), &["close|dismiss|hide this? ad|ads|add|ed|popup|advert|banner", "close this? pop up|ad"]),
        (Click("Accepted", &["accept all", "allow all", "accept cookies", "accept", "i agree", "agree", "allow cookies", "got it", "ok"]), &["i? accept|allow|except all? cookies"]),
        (Click("Rejected", &["reject all", "decline all", "reject", "decline", "necessary only", "only necessary", "use necessary"]), &["reject|decline|deny|refuse all? cookies"]),
        (Click("Skipped", &["skip intro", "skip opening", "skip recap", "skip"]), &["skip intro|recap|opening|credits"]),
        (Click("Next episode", &["next episode", "play next episode", "watch next"]), &["play|go|watch|start? to? next episode"]),
        (Click("Liked", &["like this video", "i like this", "like", "add to liked songs", "save to liked songs", "save to your library"]), &["like this|current? video|song|track|post|reel|short|photo", "like it|this", "give this? video|it|song|this? thumbs|like up?"]),
        (Click("Disliked", &["dislike this video", "i dislike this", "dislike"]), &["dislike this|it video|song?"]),
        (Click("Menu", &["more actions", "more options", "action menu", "settings and more", "customize and control", "more", "menu", "open menu", "main menu", "options"]), &["click|press|open|tap on? three dots|dot menu?", "click|press|tap on? menu|hamburger|burger button|icon|menu?", "open menu"]),
        (Joke, &["tell joke|jokes", "tell something funny", "do you know joke|any jokes?", "say something funny", "make laugh", "another joke"]),
        (Say("My name is", "WindAI"), &["who are you", "whats your name", "what are you called", "what is your name", "what are you"]),
        (Say("Try “open Chrome”, “volume 40” or", "“show numbers”"), &["what can you do", "what can windai|window|it do", "what can wind ai do", "how do|can i use you|this|windai", "what can i say|ask you?", "help", "what are you able to do", "show commands", "how do you work", "what do you understand"]),
        (Read, &[
            "read this|it|that aloud|out|loud|to|for? loud?", "read this|it|that|page|article|text|selection", "read this|whole|entire? page|article|text|website|document|email|selection aloud|out|loud|to|for? loud?",
            "read out|aloud this|it|that|page|article|text? text|page|article?", "speak this|selection text?",
        ]),
        (StopReading, &["stop|quit reading this|it|page|aloud|out|to?", "stop speaking"]),
        (LookUp, &[
            "google|search this|that|selected|selection text|word|words|selection?", "google|search for? selected|highlighted text|word|words", "look up this|that|selected word|text?", "look this|that up", "search for? this|that|selection text|word|selection?",
            "search what i selected|highlighted", "search google|web for? this|that|selection",
        ]),
        (Store(String::new()), &["open|show microsoft|windows|app store"]),
        (Open("Updates of apps", "ms-windows-store://downloadsandupdates", ""), &["update apps|programs", "check for app|apps updates", "are apps up to date"]),
        (Open("Camera", "microsoft.windows.camera:", ""), &["open|start camera app?", "take photo|picture|selfie of? me?", "take photo|picture with camera|webcam"]),
        (Open("Sound Recorder", r"shell:AppsFolder\Microsoft.WindowsSoundRecorder_8wekyb3d8bbwe!App", ""), &["record voice|audio|sound|myself", "record voice|audio note|memo|message|recording", "open|start voice|sound recorder|recording", "make|start voice|audio|sound recording|memo|note"]),
        (Open("Wi-Fi networks", "ms-availablenetworks:", ""), &["show|see|list available|nearby? wifi|networks networks?", "connect to another|different|other|new wifi|network", "connect to home|office|work|school|college? wifi|network", "change wifi|network", "which wifi networks are there"]),
        (Open("Bluetooth", "ms-settings:bluetooth", ""), &[
            "connect|pair to|with? new? headphones|earbuds|headset|speaker|airpods|controller|mouse|keyboard|phone|device", "connect|pair to|with? new|bluetooth headphones|earbuds|headset|speaker|controller|mouse|keyboard|phone|device",
        ]),
        (Open("Apps", "ms-settings:appsfeatures", ""), &["uninstall|remove|delete program|programs|app|apps|software", "uninstall something"]),
        (Open("About this PC", "ms-settings:about", ""), &["what|which processor|cpu|graphics|gpu card? do|does i|this|pc|computer|laptop have|use", "show|open pc|computer|system specs|specifications", "what are pc|computer|laptop specs|specifications"]),
        (Open("Date and time", "ms-settings:dateandtime", ""), &["change|set|fix computer|system|windows? time|date|clock zone?"]),
        (Open("Mouse", "ms-settings:mousetouchpad", ""), &["change|set mouse|cursor|pointer|touchpad speed|settings", "make mouse|cursor|pointer faster|slower"]),
        (Open("Display", "ms-settings:display", ""), &["change|set screen|display? resolution|scale|scaling|size"]),
        (Open("Default apps", "ms-settings:defaultapps", ""), &["open|show|change default apps|programs"]),
        (Open("Windows Update", "ms-settings:windowsupdate", ""), &["check|open|show|see windows updates|update", "update windows|computer|pc|laptop"]),
        (Open("Settings", "ms-settings:", ""), &["open|show windows|computer|pc|system settings"]),
        (Open("Clock", "ms-clock:", ""), &["start|open|show stopwatch", "open|show clock|world clock?"]),
        (Open("Device Manager", "devmgmt.msc", ""), &["open|show device manager"]),
        (Open("Disk Management", "diskmgmt.msc", ""), &["open|show disk management|manager"]),
        (Open("Disk Cleanup", "cleanmgr.exe", ""), &["open|start|run disk cleanup", "clean up disk|computer|pc|drive", "free up space|storage|disk space|storage?"]),
        (Open("Services", "services.msc", ""), &["open|show windows? services"]),
        (Open("Event Viewer", "eventvwr.msc", ""), &["open|show event viewer"]),
        (Open("Registry Editor", "regedit.exe", ""), &["open|start registry|regedit editor?"]),
        (Open("Control Panel", "control.exe", ""), &["open|show control panel"]),
        (Open("Command Prompt", "cmd.exe", ""), &["open|start|launch command prompt|line|window", "open|start|launch cmd"]),
        (Open("PowerShell", "powershell.exe", ""), &["open|start|launch powershell", "open|start|launch power shell"]),
        (Open("Terminal", "wt.exe", ""), &["open|start|launch windows? terminal"]),
        (Open("System Information", "msinfo32.exe", ""), &["open|show system information|info"]),
        (Open("Resource Monitor", "resmon.exe", ""), &["open|show resource monitor"]),
        (Open("Volume of every app", "ms-settings:apps-volume", ""), &["change volume of one|each|every app", "open app volume"]),
    ]
};

/// Websites and searches without a name in them.
const PAGES: &[(&str, &[&str])] = &[
    ("https://www.amazon.com/gp/css/order-history", &["show|open|track|check|see amazon orders|order", "show|open|track|check|see orders|order|package on|from|in amazon", "where is amazon order|package"]),
    ("https://www.flipkart.com/account/orders", &["show|open|track|check|see flipkart orders|order", "show|open|track|check|see orders|order|package on|from|in flipkart", "where is flipkart order|package"]),
    ("https://news.google.com/", &["whats|show|read|open|see|check|hear|tell latest|todays|current? news|headlines today?", "whats in|on news today?", "any news today?", "whats happening in world", "what happened in world? today?"]),
    ("https://fast.com/", &["test|check|measure|run internet|connection|wifi|network|speed speed|test? test?", "how fast is internet|connection|wifi|network", "whats internet|connection|wifi|network speed", "is internet|wifi|connection slow|fast", "how good|bad|slow is internet|connection|wifi|network"]),
    ("https://mail.google.com/mail/?view=cm&fs=1&tf=1", &["write|compose|create|start|send new|another? email|mail|gmail", "open new|another email|mail", "new email|mail", "draft new|another? email|mail"]),
    ("https://mail.google.com/", &["check|read|show|see|open new|latest|unread? email|emails|mail|mails|inbox", "do i have any? new? email|emails|mail|mails"]),
    ("https://calendar.google.com/", &["check|show|see|view calendar|schedule|agenda today?", "whats|what on|is calendar|schedule|agenda on? calendar? today|tomorrow|this? week?", "whats schedule|agenda today|tomorrow?", "do i have any? meetings|appointments|events today|tomorrow?", "what|which meetings|appointments|events do i? have today|tomorrow|this? week?"]),
    ("https://calendar.google.com/calendar/render?action=TEMPLATE", &["add|create|make|schedule|new new? event|appointment|meeting to|in|on? calendar?"]),
    ("https://docs.new/", &["create|make|start|open new|blank|empty google doc|document", "new google doc"]),
    ("https://sheets.new/", &["create|make|start|open new google? sheet|spreadsheet|sheets", "new google? sheet|spreadsheet"]),
    ("https://slides.new/", &["create|make|start|open new google? slides|presentation presentation?"]),
];

/// Whichever is open.
pub const BROWSER: &str = "The browser";

/// "Gradually scroll down", "keep scrolling", "scroll down until I say stop". Whether it goes down.
fn keeps_scrolling(words: &[&str]) -> Option<bool> {
    const ON_AND_ON: &str = "gradually|slowly|smoothly|gently|continuously|constantly|automatically|continually|nonstop|forever|gradual|continuous|smooth|slow|automatic|auto";
    let without: Vec<&str> = words.iter().copied().filter(|word| !["down", "up", "downwards", "upwards", "page"].contains(word)).collect();
    let how = |pattern: &str| pattern.replace('*', ON_AND_ON);
    let patterns = ["* scroll|scrolling", "* * scroll|scrolling", "start|begin|do|continue|keep *? *? scroll|scrolling", "start|begin|do|continue|keep scroll|scrolling *", "scroll *", "scroll * *", "scroll in * *? motion|way|movement|animation",
        "scroll and|until|till keep|dont|i going|stop|say stop?", "scroll by|on itself|own", "autoscroll", "scroll non stop", "scroll without stopping", "scroll through it|this|document|doc|dog|article|page|everything|list|whole? page?|thing?"].map(how);
    let patterns: Vec<&str> = patterns.iter().map(String::as_str).collect();
    says(&patterns, &without).then(|| !words.iter().any(|word| ["up", "upwards"].contains(word)))
}

/// The whole sentence as several steps, before it is taken apart at its "and".
pub fn whole(heard: &str, apps: &[String]) -> Option<Vec<Command>> {
    let all = crate::voice_match::words(heard);
    let all: Vec<&str> = all.iter().map(String::as_str).collect();
    let words: Vec<&str> = all.iter().copied().filter(|word| !FILLER.contains(word)).collect();
    if let ["put" | "show" | "place" | "arrange" | "snap" | "open", rest @ ..] = &words[..] {
        if let [names @ .., "side", "by", "side"] | [names @ .., "next", "to", "each", "other"] = rest {
            return side_by_side(names, apps);
        }
    }
    if let ["put" | "show" | "place" | "open", rest @ ..] = &words[..] {
        if let Some(at) = rest.windows(2).position(|pair| pair == ["next", "to"]).filter(|at| *at > 0 && rest.len() > at + 2) {
            return side_by_side(&[&rest[..at], &["and"], &rest[at + 2..]].concat(), apps);
        }
    }
    if let [.., "on" | "in", "whatsapp"] = &all[..] {
        if let Some((who, text)) = crate::voice_page::message(heard) {
            return Some([vec![Command::ToTab("whatsapp".into())], crate::voice_page::send_to(who, text)].concat());
        }
    }
    if let ["close" | "quit" | "exit", "browser" | "brower" | "browsers"] = &words[..] {
        return Some(vec![Command::CloseApp(BROWSER.into())]);
    }
    // "Scroll down fast", which can be heard as "roll down fastly"
    let quick = |word: &&str| ["fast", "fastly", "faster", "quick", "quickly", "quicker", "rapidly"].contains(word);
    let scroll = |word: &&str| ["scroll", "scrolling", "roll", "down", "up", "page", "keep", "start", "very", "really", "more", "much"].contains(word);
    if ["scroll", "scrolling", "roll"].iter().any(|word| words.contains(word)) && words.iter().any(quick) && words.iter().all(|word| quick(&word) || scroll(&word)) {
        let faster = daily(Daily::ScrollPace { faster: true });
        return Some(vec![daily(Daily::KeepScrolling { down: !words.contains(&"up") }), faster.clone(), faster]);
    }
    if let Some(down) = keeps_scrolling(&words) {
        return Some(vec![daily(Daily::KeepScrolling { down })]);
    }
    if let ["close" | "quit" | "exit", name @ .., "tab" | "website" | "site"] | ["close" | "quit" | "exit", name @ ..] = &words[..] {
        let is_app = apps.iter().any(|app| crate::voice_match::squeeze(app) == name.concat());
        if !name.is_empty() && !is_app && crate::voice_match::page_of(&name.join(" ")).is_some() {
            return Some(vec![daily(Daily::CloseSite(name.join(" ")))]);
        }
    }
    // "Create a new tab in Chrome", which is heard as "in comb"
    if let ["open" | "create" | "make" | "add", "new", "tab", "in" | "on", browser] = &words[..] {
        if !["this", "background", "incognito", "private"].contains(browser) {
            return Some(vec![Command::Tab(Tab::New)]);
        }
    }
    if let [verb @ ("open" | "search" | "find" | "play"), what @ .., "in" | "on", "another" | "new" | "different" | "separate", "tab"] = &words[..] {
        if !what.is_empty() && !["this", "it", "that", "link"].iter().any(|word| what.contains(word)) {
            let step = understand(&format!("{verb} {}", what.join(" ")), apps, Waiting::Nothing)?;
            return matches!(step, Command::Web { .. }).then(|| vec![step]);
        }
    }
    // "Minimize this tab", whatever the last word was heard as
    if let ["minimize" | "minimise", "this", _] = &words[..] {
        return Some(vec![Command::Window(WindowAct::Minimize)]);
    }
    if let ["close" | "quit" | "exit", "file", "manager" | "explorer"] | ["close" | "quit" | "exit", "files" | "explorer"] = &words[..] {
        return Some(vec![Command::CloseApp("File Explorer".into())]);
    }
    if let ["play", "this" | "that", "radio" | "playlist" | "album" | "mix" | "station" | "podcast"] = &words[..] {
        return Some(vec![Command::Media(Media::Play)]);
    }
    if let ["undo", "last", count @ .., "things" | "changes" | "steps" | "actions"] = &words[..] {
        return Some(vec![Command::Key(Key::Undo); usize::from(some(count)?)]);
    }
    if let ["split", "screen", "between" | "with", names @ ..] = &words[..] {
        return side_by_side(names, apps);
    }
    if words == ["save", "as"] {
        return Some(vec![Command::More(More::Keys(shortcut_called("Save as")?))]);
    }
    // "Copy this and paste it in Notepad"
    if let [copy @ ("copy" | "cut"), "this" | "it" | "that", "and", "paste", "this" | "it" | "that", "in" | "into" | "to", app @ ..] = &words[..] {
        let Command::OpenApp(app) = understand(&format!("open {}", app.join(" ")), apps, Waiting::Nothing)? else { return None };
        return Some(vec![Command::Key(if *copy == "cut" { Key::Cut } else { Key::Copy }), Command::OpenApp(app), Command::Key(Key::Paste)]);
    }
    if let ["sort" | "order" | "arrange" | "organize" | "organise", rest @ ..] = &words[..] {
        // A shop's own list knows price, rating and the like.
        let at = rest.iter().position(|word| *word == "by").filter(|at| *at <= 3)?;
        let by = &rest[at + 1..];
        let by = match by {
            ["name"] | ["alphabet"] => "name",
            ["date"] | ["date", "modified"] | ["time"] => "date modified",
            ["type"] | ["kind"] => "type",
            ["size"] => "size",
            _ => return None,
        };
        return Some(vec![daily(Daily::Sort(by))]);
    }
    if let ["zoom" | "set", rest @ ..] = &words[..] {
        if let Some(steps) = zoom(rest, words[0] == "set") {
            return Some(steps);
        }
    }
    if let ["select" | "highlight" | "mark", side @ ("next" | "last" | "previous"), count @ .., unit] = &words[..] {
        let back = *side != "next";
        let name = match (*unit, back) {
            ("words", false) => "Next word selected",
            ("words", true) => "Last word selected",
            ("lines", false) => "Next line selected",
            ("lines", true) => "Line above selected",
            _ => return None,
        };
        return Some(vec![Command::More(More::Keys(shortcut_called(name)?)); usize::from(some(count)?)]);
    }
    times(&all, apps)
}

fn side_by_side(names: &[&str], apps: &[String]) -> Option<Vec<Command>> {
    // "Chrome and Notepad" is heard as "Chrome in Notepad".
    let at = names.iter().position(|word| ["and", "with", "in"].contains(word))?;
    let app = |name: &[&str]| match name {
        ["file", "explorer"] | ["explorer"] | ["files"] => Some("File Explorer".to_string()),
        _ => one_app(name, apps),
    };
    Some(vec![daily(Daily::SideBySide(app(&names[..at])?, app(&names[at + 1..])?))])
}

fn one_app(name: &[&str], apps: &[String]) -> Option<String> {
    match understand(&format!("open {}", name.join(" ")), apps, Waiting::Nothing)? {
        Command::OpenApp(app) => Some(app),
        _ => None,
    }
}

/// The steps of Chrome and Edge, from 100 on.
fn zoom(rest: &[&str], is_set: bool) -> Option<Vec<Command>> {
    const BIGGER: [u32; 8] = [110, 125, 150, 175, 200, 250, 300, 400];
    const SMALLER: [u32; 6] = [90, 80, 75, 67, 50, 33];
    let key = |name| Some(Command::More(More::Keys(shortcut_called(name)?)));
    let rest = match rest {
        ["out", "max" | "fully" | "completely"] => return Some(vec![key("Zoomed out")?; 7]),
        ["in", "max" | "fully" | "completely"] => return Some(vec![key("Zoomed in")?; 9]),
        ["zoom", "to", rest @ ..] if is_set => rest,
        ["to" | "at", rest @ ..] | ["in" | "out", "to", rest @ ..] if !is_set => rest,
        _ => return None,
    };
    let rest = if let [rest @ .., "percent"] = rest { rest } else { rest };
    let wanted = number(rest).filter(|n| (25..=500).contains(n))?;
    let nearest = |all: &[u32]| all.iter().enumerate().min_by_key(|(_, one)| one.abs_diff(wanted)).map_or(0, |(i, _)| i + 1);
    let mut steps = vec![key("Normal size")?];
    if wanted > 105 {
        steps.extend(vec![key("Zoomed in")?; nearest(&BIGGER)]);
    } else if wanted < 95 {
        steps.extend(vec![key("Zoomed out")?; nearest(&SMALLER)]);
    }
    Some(steps)
}

/// "Three", "a couple of", "a few".
fn some(words: &[&str]) -> Option<u8> {
    const MOST: u32 = 20;
    match words {
        ["few"] => Some(3),
        ["couple"] | ["couple", "of"] | ["to" | "too"] => Some(2),
        ["for"] => Some(4),
        words => number(words).filter(|n| (1..=MOST).contains(n)).map(|n| n as u8),
    }
}

/// "Scroll down three times", "press tab twice", "go back two pages", "open three new tabs".
fn times(all: &[&str], apps: &[String]) -> Option<Vec<Command>> {
    let plain = |words: &[&str]| -> Vec<String> { words.iter().filter(|word| !FILLER.contains(word)).map(|word| word.to_string()).collect() };
    let (what, count): (String, u8) = match all {
        [what @ .., "twice"] => (what.join(" "), 2),
        [what @ .., "thrice"] => (what.join(" "), 3),
        [what @ .., "times"] => {
            // "Press the down arrow twenty five times"
            (1..=3.min(what.len())).rev().find_map(|n| {
                let (what, count) = what.split_at(what.len() - n);
                let count = plain(count);
                let count = some(&count.iter().map(String::as_str).collect::<Vec<_>>())?;
                let what = if let [what @ .., "for"] = what { what } else { what };
                Some((what.join(" "), count))
            })?
        }
        ["go", way @ ("back" | "forward"), count @ .., "pages"] => (format!("go {way}"), some(count)?),
        ["open" | "create" | "make" | "add", count @ .., "new", "tabs"] | ["open" | "create" | "make" | "add", count @ .., "tabs"] => ("open a new tab".into(), some(count)?),
        ["close", count @ .., "tabs"] => ("close this tab".into(), some(count)?),
        ["skip", count @ .., "songs" | "tracks" | "videos"] => ("next song".into(), some(count)?),
        ["go", "back", count @ .., "songs" | "tracks"] => ("previous song".into(), some(count)?),
        _ => return None,
    };
    let step = understand(&what, apps, Waiting::Nothing)?;
    let is_harmless = match &step {
        Command::Scroll(_) | Command::Volume(Level::By(_)) | Command::Brightness(Level::By(_)) => true,
        Command::Media(what) => matches!(what, Media::Next | Media::Previous),
        Command::Tab(what) => !matches!(what, Tab::Reload),
        Command::Key(key) => !matches!(key, Key::Enter | Key::Delete | Key::SelectAll | Key::Save | Key::Copy | Key::Cut),
        Command::More(More::Keys(_) | More::Skip(_)) => true,
        Command::More(More::Daily(Daily::Combo(keys))) => !needs_yes(keys),
        _ => false,
    };
    is_harmless.then(|| vec![step; usize::from(count)])
}

/// "Press control shift T". The names as in `voice_daily_actions::key`.
fn combo(words: &[&str]) -> Option<Daily> {
    let words: Vec<&str> = words.iter().copied().filter(|word| *word != "the" && *word != "please").collect();
    let words = &words[..];
    let keys = match words {
        ["press" | "hit" | "push" | "do", keys @ ..] => keys,
        ["alt" | "control" | "ctrl", _, ..] if words.len() <= 3 => words,
        _ => return None,
    };
    let keys = if let [keys @ .., "key" | "keys" | "button"] = keys { keys } else { keys };
    let mut held: Vec<String> = Vec::new();
    let mut rest = keys;
    while let [first, more @ ..] = rest {
        let name = match *first {
            "control" | "ctrl" | "controlled" => "ctrl",
            "alt" | "alter" | "old" if !more.is_empty() => "alt",
            "shift" => "shift",
            "windows" | "window" | "win" if !more.is_empty() => "win",
            _ => break,
        };
        held.push(name.into());
        rest = if let ["plus" | "and", more @ ..] = more { if more.is_empty() { &rest[1..] } else { more } } else { more };
    }
    const LONE: [&str; 7] = ["page up", "page down", "home", "end", "insert", "print screen", "caps lock"];
    let last = rest.join(" ");
    let last = match last.as_str() {
        "see" | "sea" => "c", "be" | "bee" => "b", "tea" | "tee" => "t", "why" => "y", "you" => "u", "are" => "r", "oh" => "o", "pee" | "pea" => "p",
        "queue" | "cue" => "q", "double you" | "double u" => "w", "ex" => "x", "zed" | "zee" => "z", "eye" => "i", "jay" => "j", "kay" => "k", "el" => "l",
        "em" => "m", "en" => "n", "es" => "s", "ef" => "f", "gee" => "g", "dee" => "d", "vee" | "we" => "v", "hey" => "a", "return" => "enter",
        "escape" => "esc", "spacebar" | "space bar" => "space", "up arrow" | "arrow up" => "up", "down arrow" | "arrow down" => "down",
        "left arrow" | "arrow left" => "left", "right arrow" | "arrow right" => "right", "capslock" | "caps" => "caps lock", "pageup" => "page up", "pagedown" => "page down",
        other => other,
    };
    // "F 5", "f five"
    let last = match last.strip_prefix('f').map(str::trim).and_then(|n| number(&n.split(' ').collect::<Vec<_>>())) {
        Some(n @ 1..=12) => format!("f{n}"),
        _ => match number(&[last]) {
            Some(digit @ 0..=9) => digit.to_string(),
            _ => last.to_string(),
        },
    };
    let is_key = crate::voice_daily_actions::key(&last).is_some();
    let is_lone = LONE.contains(&last.as_str()) || last.len() > 1 && last.starts_with('f');
    held.push(last);
    (is_key && (held.len() > 1 || is_lone)).then_some(Daily::Combo(held))
}

/// What sends, deletes or closes without a question of its own.
pub fn needs_yes(keys: &[String]) -> bool {
    let has = |name: &str| keys.iter().any(|key| key == name);
    has("enter") || has("delete") || has("alt") && has("f4") || has("ctrl") && (has("w") || has("q"))
}

/// `all`: the words with their filler.
pub fn hear(heard: &str, all: &[&str], words: &[&str]) -> Option<Command> {
    if let Some((what, _)) = FIXED.iter().find(|(_, patterns)| says(patterns, words)) {
        return Some(daily(what.clone()));
    }
    if let Some((address, _)) = PAGES.iter().find(|(_, patterns)| says(patterns, words)) {
        return page(address);
    }
    if let Some(more) = alarm(all) {
        return Some(Command::More(more));
    }
    if says(&["scroll down? more|further", "scroll|go down? to comments|comment section?"], words) {
        return Some(Command::Scroll(Scroll::Down));
    }
    if says(&["close|leave|exit this? site|website|page"], words) {
        return Some(Command::Tab(Tab::Close));
    }
    if let ["press" | "hit" | "push", "space", "bar"] | ["press" | "hit" | "push", "spacebar"] = words {
        return Some(Command::Key(Key::Space));
    }
    if let ["play" | "skip", way @ ("next" | "previous" | "last"), "song" | "track" | "one", "on" | "in", _] = words {
        return Some(Command::Media(if *way == "next" { Media::Next } else { Media::Previous }));
    }
    if let ["search", "computer" | "pc" | "laptop" | "files", "for", what @ ..] | ["find" | "search", "for", what @ .., "on" | "in", "computer" | "pc" | "laptop" | "files"] | ["find", what @ .., "on" | "in", "computer" | "pc" | "laptop" | "files"] = words {
        return (!what.is_empty()).then(|| Command::Find(what.join(" ")));
    }
    if let ["find" | "show", "all", what] = words {
        let kind = what.strip_suffix('s').unwrap_or(what);
        return ["pdf", "excel", "word", "zip", "photo", "video"].contains(&kind).then(|| Command::Find(kind.into()));
    }
    if says(&["pause|stop everything", "pause|stop all music|videos|sound"], words) {
        return Some(Command::Media(Media::Pause));
    }
    if says(&["whats|what on|in|is clipboard on? clipboard?", "open|show clipboard"], words) {
        return shortcut_called("Clipboard history").map(|keys| Command::More(More::Keys(keys)));
    }
    if let ["go" | "open" | "jump" | "show", "to", "page", n] | ["go" | "open" | "jump" | "show", "page", "number", n] | ["go" | "open" | "jump" | "show", "to", "page", "number", n] | ["open" | "show" | "turn", "page", n] | ["turn", "to", "page", n] = words {
        return Some(Command::Press { name: format!("page {}", number(&[n])?), how: Click::Left, nth: None });
    }
    told(all).map(daily).or_else(|| combo(all).map(|keys| if keys == Daily::Combo(vec!["win".into(), "l".into()]) { Command::Lock } else { daily(keys) })).or_else(|| named(heard, all, words).map(daily)).or_else(|| mark(words)).or_else(|| on_the_web(heard, all, words)).or_else(|| crate::voice_answer::told(words).map(|(asked, is)| daily(Daily::Told(asked, is))))
}

/// How many of the first one make the unit that the others are measured in, by what they measure.
const UNITS: &[(u8, f64, &str, &[&str])] = &[
    (0, 0.001, "mm", &["mm", "millimeter", "millimeters", "millimetre", "millimetres"]),
    (0, 0.01, "cm", &["cm", "centimeter", "centimeters", "centimetre", "centimetres"]),
    (0, 1.0, "m", &["m", "meter", "meters", "metre", "metres"]),
    (0, 1000.0, "km", &["km", "kilometer", "kilometers", "kilometre", "kilometres", "kms"]),
    (0, 0.0254, "inches", &["inch", "inches"]),
    (0, 0.3048, "feet", &["foot", "feet", "ft"]),
    (0, 0.9144, "yards", &["yard", "yards"]),
    (0, 1609.344, "miles", &["mile", "miles"]),
    (1, 0.001, "g", &["gram", "grams", "g"]),
    (1, 1.0, "kg", &["kg", "kilo", "kilos", "kilogram", "kilograms", "kgs"]),
    (1, 1000.0, "tons", &["ton", "tons", "tonne", "tonnes"]),
    (1, 0.45359237, "pounds", &["pound", "pounds", "lb", "lbs"]),
    (1, 0.028349523125, "ounces", &["ounce", "ounces", "oz"]),
    (2, 0.001, "ml", &["ml", "milliliter", "milliliters", "millilitre", "millilitres"]),
    (2, 1.0, "liters", &["liter", "liters", "litre", "litres"]),
    (2, 3.785411784, "gallons", &["gallon", "gallons"]),
    (2, 0.2365882365, "cups", &["cup", "cups"]),
    (3, 1.0, "seconds", &["second", "seconds"]),
    (3, 60.0, "minutes", &["minute", "minutes"]),
    (3, 3600.0, "hours", &["hour", "hours"]),
    (3, 86400.0, "days", &["day", "days"]),
    (3, 604800.0, "weeks", &["week", "weeks"]),
    (4, 1.0, "MB", &["mb", "megabyte", "megabytes"]),
    (4, 1024.0, "GB", &["gb", "gigabyte", "gigabytes"]),
    (4, 1048576.0, "TB", &["tb", "terabyte", "terabytes"]),
];

/// Units, days and numbers out of a range.
fn told(all: &[&str]) -> Option<Daily> {
    let bare: Vec<&str> = all.iter().copied().filter(|word| !["degree", "degrees", "please", "the"].contains(word)).collect();
    if let ["pick" | "choose" | "give" | "tell" | "generate", rest @ ..] = &bare[..] {
        let at = rest.iter().position(|word| *word == "between" || *word == "from")?;
        let (between, range) = (rest[..at].contains(&"number"), &rest[at + 1..]);
        let to = range.iter().position(|word| *word == "and" || *word == "to")?;
        let (low, high) = (number(&range[..to])?, number(&range[to + 1..])?);
        return (between && low < high).then_some(Daily::Random(low, high));
    }
    if let ["how", "many", "days", rest @ ..] = &bare[..] {
        if let Some(at) = rest.iter().position(|word| ["until", "till", "to", "before"].contains(word)).filter(|at| *at <= 3) {
            return days_until(&rest[at + 1..]);
        }
    }
    let (from, to) = match &bare[..] {
        ["convert" | "change", from @ .., "to" | "into", to] => (from, *to),
        ["how", "much" | "many", "is" | "are", from @ .., "in" | "to", to] => (from, *to),
        ["how", "many" | "much", to, "are" | "is", "in" | "there", from @ ..] => (if let ["in", from @ ..] = from { from } else { from }, *to),
        ["how", "many" | "much", to, "in" | "is" | "are", from @ ..] => (from, *to),
        ["whats", from @ .., "in" | "to", to] | ["what", "is" | "are", from @ .., "in" | "to", to] | [from @ .., "in" | "to", to] => (from, *to),
        _ => return None,
    };
    let (unit, count) = from.split_last()?;
    let count = match count {
        ["a" | "an"] | ["one"] => 1.0,
        // "3.5"
        [whole, part] if [whole, part].iter().all(|n| n.chars().all(|c| c.is_ascii_digit())) && part.len() < 3 => format!("{whole}.{part}").parse().ok()?,
        ["minus", count @ ..] => -f64::from(number(count)?),
        count => f64::from(number(count)?),
    };
    let heat = |unit: &str| ["celsius", "centigrade", "fahrenheit", "c", "f"].contains(&unit).then(|| unit.starts_with('f'));
    let plain = crate::voice_answer::plain;
    if let (Some(from), Some(to)) = (heat(unit), heat(to)) {
        let is = match (from, to) {
            (false, true) => count * 1.8 + 32.0,
            (true, false) => (count - 32.0) / 1.8,
            _ => return None,
        };
        let sign = |f: bool| if f { "°F" } else { "°C" };
        return Some(Daily::Told(format!("{}{} is", plain(count), sign(from)), format!("{}{}", plain((is * 10.0).round() / 10.0), sign(to))));
    }
    let of = |name: &str| UNITS.iter().find(|(.., names)| names.contains(&name));
    let (kind, one, from, _) = of(unit)?;
    let (other, two, to, _) = of(to)?;
    (kind == other && from != to).then(|| {
        let is = count * one / two;
        let round = if is.abs() >= 10.0 { (is * 100.0).round() / 100.0 } else { is };
        Daily::Told(format!("{} {unit} is", plain(count)), format!("{} {to}", plain(round)))
    })
}

fn days_until(day: &[&str]) -> Option<Daily> {
    const MONTHS: [&str; 12] = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
    let (month, date, name) = match day {
        ["christmas"] => (12, 25, "Christmas"),
        ["christmas", "eve"] => (12, 24, "Christmas Eve"),
        ["new", "year" | "years"] | ["new", "years", "day"] => (1, 1, "New Year"),
        ["halloween"] => (10, 31, "Halloween"),
        ["valentines" | "valentine", "day"] | ["valentines"] => (2, 14, "Valentine’s Day"),
        ["independence", "day"] => (8, 15, "Independence Day"),
        ["republic", "day"] => (1, 26, "Republic Day"),
        [one, rest @ ..] if !rest.is_empty() => {
            // "December 25", "25th of December"
            let (month, date) = if MONTHS.contains(one) { (*one, rest) } else { (*day.last()?, &day[..day.len() - 1]) };
            let date = if let [date @ .., "of"] = date { date } else { date };
            let month = MONTHS.iter().position(|name| *name == month)? as u8 + 1;
            let digits = |word: &str| word.trim_end_matches(['s', 't', 'n', 'd', 'r', 'h']).parse::<u32>().ok();
            let date = number(date).or_else(|| if let [one] = date { ordinal(one).map(u32::from).or_else(|| digits(one)) } else { None }).filter(|date| (1..=31).contains(date))?;
            let name = MONTHS[usize::from(month) - 1];
            return Some(Daily::DaysUntil(month, date as u8, format!("{}{} {date}", name[..1].to_uppercase(), &name[1..])));
        }
        _ => return None,
    };
    Some(Daily::DaysUntil(month, date, name.into()))
}

/// "Comma", "insert a question mark"
fn mark(words: &[&str]) -> Option<Command> {
    let (name, asked) = match words {
        ["insert" | "type" | "add" | "put" | "write" | "press" | "enter", name @ ..] => (name, true),
        name => (name, false),
    };
    let text = match name {
        ["comma"] => ",",
        ["full", "stop"] => ".",
        ["period"] | ["dot"] if asked => ".",
        ["question", "mark"] => "?",
        ["exclamation", "mark" | "point"] => "!",
        ["colon"] if asked => ":",
        ["semicolon"] | ["semi", "colon"] => ";",
        ["hyphen"] | ["dash"] if asked => "-",
        ["hashtag"] | ["hash"] if asked => "#",
        ["at", "sign"] => "@",
        ["percent", "sign"] => "%",
        ["dollar", "sign"] => "$",
        ["rupee", "sign"] => "₹",
        ["euro", "sign"] => "€",
        ["open", "bracket" | "brackets" | "parenthesis"] => "(",
        ["close", "bracket" | "brackets" | "parenthesis"] => ")",
        ["quotation" | "quote", "mark" | "marks"] => "\"",
        ["slash"] if asked => "/",
        _ => return None,
    };
    Some(Command::Type(text.into()))
}

/// With a name, a number or a time in it.
fn named(heard: &str, all: &[&str], words: &[&str]) -> Option<Daily> {
    let title = |said: &[&str]| (1..=10).contains(&said.len()).then(|| as_said(heard, said));
    match words {
        ["rename", "this" | "it" | "file" | "folder", "file" | "folder" | "picture" | "document", "to" | "as", name @ ..] | ["rename", "this" | "it" | "file" | "folder" | "that", "to" | "as", name @ ..] => {
            return Some(Daily::Rename(Some(title(name)?)));
        }
        ["make" | "create" | "add", "new", "folder", "called" | "named" | "with", name @ ..] | ["make" | "create" | "add" | "new", "folder", "called" | "named" | "with", name @ ..] => {
            let name = if let ["name", name @ ..] = name { name } else { name };
            return Some(Daily::NewFolder(Some(title(name)?)));
        }
        ["call" | "name", "this" | "it", "file" | "folder", name @ ..] if !name.is_empty() => return Some(Daily::Rename(Some(title(name)?))),
        ["open" | "show", drive, "drive" | "disk"] | ["open" | "show", "drive" | "disk", drive] => {
            let drive = match *drive { "see" | "sea" => "c", "dee" => "d", "ee" => "e", "ef" => "f", "gee" => "g", drive => drive };
            let letter = drive.chars().next().filter(|letter| drive.len() == 1 && letter.is_ascii_lowercase())?;
            return Some(Daily::Drive(letter.to_ascii_uppercase()));
        }
        ["how", "much", "space" | "storage", .., drive, "drive"] if drive.len() == 1 => {
            return Some(Daily::Tell(Fact::Space(drive.chars().next().filter(char::is_ascii_lowercase)?.to_ascii_uppercase())));
        }
        ["install" | "download", "app" | "program" | "game", name @ ..] | ["install", name @ ..] if name.len() <= 4 && !name.is_empty() && !["update", "updates", "this", "it", "that"].contains(&name[0]) => {
            return Some(Daily::Store(name.join(" ")));
        }
        ["search", "store" | "microsoft", rest @ ..] => {
            let rest = if let ["store", rest @ ..] = rest { rest } else { rest };
            let ["for", name @ ..] = rest else { return None };
            return Some(Daily::Store(name.join(" ")));
        }
        ["download" | "get" | "install", name @ .., "app" | "application" | "program" | "game"] | ["download" | "get" | "install", name @ .., "app" | "application" | "program", "from", "store"]
        | ["download" | "get" | "install", name @ .., "from", "store"] | ["download" | "get" | "install", name @ .., "from", "microsoft" | "windows" | "app", "store"] if (1..=4).contains(&name.len()) => {
            return Some(Daily::Store(name.join(" ")));
        }
        ["uninstall", _, ..] if words.len() <= 4 => return Some(Daily::Open("Apps", "ms-settings:appsfeatures", "")),
        _ => {}
    }
    // "Shut down in half an hour", "restart the computer in ten minutes"
    if let Some(at) = words.iter().position(|word| *word == "in" || *word == "after").filter(|at| *at > 0) {
        let restart = says(&["restart|reboot this? computer|pc|laptop?"], &words[..at]);
        let off = says(&["shut|turn|power down|off this? computer|pc|laptop?", "shut|turn|power this? computer|pc|laptop down|off", "shutdown this? computer|pc|laptop?"], &words[..at]);
        if let Some(seconds) = duration(&words[at + 1..]).filter(|_| restart || off) {
            return Some(Daily::Later { restart, seconds });
        }
    }
    // "Message mom on WhatsApp saying I'm late": the chat is for the user to pick.
    if let ["whatsapp", _, ..] = all {
        let at = all.iter().position(|word| ["saying", "that", "says"].contains(word))?;
        return title(&all[at + 1..]).map(|text| Daily::Message(Some(text)));
    }
    if all.contains(&"whatsapp") && ["send", "message", "text", "write", "tell"].contains(&all[0]) {
        let at = all.iter().position(|word| ["saying", "that", "says"].contains(word));
        return Some(Daily::Message(at.and_then(|at| (at + 1 < all.len()).then(|| as_said(heard, &all[at + 1..])))));
    }
    event(heard, all).or_else(|| alarm_or_task(heard, all)).or_else(|| weather(words))
}

fn event(heard: &str, all: &[&str]) -> Option<Daily> {
    let (["schedule" | "add" | "create" | "make" | "book" | "plan", rest @ ..] | ["set", "up", rest @ ..] | ["put", rest @ ..]) = all else { return None };
    let rest = if let ["a" | "an" | "the", rest @ ..] = rest { rest } else { rest };
    let rest = if let ["new", rest @ ..] = rest { rest } else { rest };
    // "Put lunch on my calendar for Friday"
    let at = rest.windows(3).position(|said| matches!(said, ["to" | "in" | "on", "my" | "the", "calendar"]));
    let (rest, on_calendar) = at.map_or((rest.to_vec(), false), |at| ([&rest[..at], &rest[at + 3..]].concat(), true));
    let rest = &rest[..];
    let is_event = matches!(rest, ["meeting" | "event" | "appointment", _, ..]) || on_calendar && !rest.is_empty();
    if !is_event {
        return None;
    }
    let (title, when) = at_end(rest);
    let title = if let ["event" | "appointment", "called" | "for" | "named", title @ ..] = title { title } else { title };
    (1..=12).contains(&title.len()).then(|| Daily::Event { title: as_said(heard, title), when })
}

fn alarm_or_task(heard: &str, all: &[&str]) -> Option<Daily> {
    let of = |said: &[&str]| (1..=12).contains(&said.len()).then(|| as_said(heard, said));
    match all {
        ["mark" | "set", title @ .., "as" | "is", "done" | "finished" | "completed" | "complete"] | ["tick" | "check" | "cross", "off", title @ ..] => Some(Daily::TaskDone(of(title)?)),
        ["complete" | "finish", "task" | "reminder", title @ ..] | ["complete" | "finish", "the", "task" | "reminder", title @ ..] => Some(Daily::TaskDone(of(title)?)),
        ["delete" | "remove" | "cancel", "task" | "reminder", title @ ..] | ["delete" | "remove" | "cancel", "the" | "my", "task" | "reminder", title @ ..] => {
            Some(Daily::TaskGone(of(if let ["to" | "called" | "about", title @ ..] = title { title } else { title })?))
        }
        [title @ .., "from", "my", "tasks" | "reminders"] if ["delete", "remove"].contains(&title[0]) => Some(Daily::TaskGone(of(&title[1..])?)),
        _ => None,
    }
}

/// "Wake me up at six thirty", "set an alarm for 7 am": a reminder, because no program may set Windows' own alarm.
pub fn alarm(all: &[&str]) -> Option<More> {
    let when = match all {
        ["wake", "me", "up", when @ ..] | ["wake", "me", when @ ..] => when,
        ["set" | "create" | "make" | "add", "an" | "a", "alarm", "for", when @ ..] | ["set" | "create" | "make" | "add", "an" | "a", "alarm", when @ ..] | ["alarm", "for" | "at", when @ ..] => when,
        _ => return None,
    };
    let title = if all[0] == "wake" { "Wake up" } else { "Alarm" };
    let when = time(when).or_else(|| time(&[&["at"], when].concat()))?;
    Some(More::Task { title: title.into(), when })
}

fn weather(words: &[&str]) -> Option<Daily> {
    let (words, tomorrow) = match words {
        [rest @ .., "tomorrow"] => (rest, true),
        ["whats", "tomorrows", rest @ ..] => return says(&["weather like?", "forecast"], rest).then_some(Daily::Weather { city: None, tomorrow: true }),
        [rest @ .., "today" | "now"] => (rest, false),
        rest => (rest, false),
    };
    const ASKS: [&str; 7] = [
        "whats|hows weather|temperature|forecast like?", "what|how is weather|temperature|forecast like?", "show|check|tell weather|temperature|forecast", "weather|temperature",
        "how hot|cold|warm is it", "will it be hot|cold|warm|sunny|cloudy", "whats weather going to be like?",
    ];
    if let Some(at) = words.iter().position(|word| *word == "in" || *word == "at") {
        let city = &words[at + 1..];
        let city = city.strip_suffix(&["right"]).unwrap_or(city);
        let (asked, tomorrow) = if let [asked @ .., "tomorrow"] = &words[..at] { (asked, true) } else { (&words[..at], tomorrow) };
        if (1..=3).contains(&city.len()) && !["here", "morning", "evening", "night", "home"].contains(&city[0]) {
            if says(&ASKS, asked) {
                return Some(Daily::Weather { city: Some(city.join(" ")), tomorrow });
            }
            if says(&["what time is it right? now?", "whats time|current time?", "what is time", "time", "tell time"], asked) {
                return Some(Daily::ClockIn(city.join(" ")));
            }
        }
        return None;
    }
    (tomorrow && says(&ASKS, words)).then_some(Daily::Weather { city: None, tomorrow: true })
}

/// Maps, pictures, videos, news, mails and shows.
fn on_the_web(heard: &str, all: &[&str], words: &[&str]) -> Option<Command> {
    let with = |address: &str, words: &[&str]| (1..=10).contains(&words.len()).then(|| page(&(address.to_owned() + &encode(&words.join(" "), "+")))).flatten();
    const WAY: &str = "https://www.google.com/maps/dir/?api=1&destination=";
    const NEAR: &str = "https://www.google.com/maps/search/";
    match all {
        ["directions", "to", to @ ..] | ["navigate" | "drive", "to", to @ ..] | ["get" | "show" | "give" | "find", "directions", "to", to @ ..] | ["get" | "show" | "give" | "find", "me" | "the", "directions", "to", to @ ..]
        | ["show", "me", "the", "way", "to", to @ ..] | ["how", "do", "i", "get" | "go", "to", to @ ..] | ["how", "can", "i", "get" | "go" | "reach", "to", to @ ..] | ["how", "far", "is", to @ .., "from", "here"] => return with(WAY, to),
        [what @ .., "near", "me" | "here"] | [what @ .., "nearby"] | [what @ .., "around", "me" | "here"] => {
            let skip = what.iter().take_while(|word| ["find", "show", "me", "search", "for", "a", "an", "the", "any", "some", "are", "is", "there", "where", "what", "whats", "which", "good", "best", "nearest"].contains(word)).count();
            let nobody = ["he", "she", "it", "who", "someone", "nobody", "this", "that", "there", "is", "was", "us", "always", "my"];
            let is_bare = what.len() <= 2 && what.last().is_some_and(|word| word.ends_with('s')) && !what.iter().any(|word| nobody.contains(word));
            return if skip > 0 || is_bare { with(NEAR, &all[..all.len() - 1][..].strip_suffix(&["near"]).or_else(|| all[..all.len() - 1].strip_suffix(&["around"])).unwrap_or(&all[..all.len() - 1])[skip..]) } else { None };
        }
        ["navigate", "home"] => return with(WAY, &["home"]),
        ["nearest" | "closest", what @ ..] if what.len() <= 3 => return with(NEAR, what),
        ["where", "is", "the", "nearest" | "closest", what @ ..] | ["find" | "show", "the", "nearest" | "closest", what @ ..] | ["find" | "show", "me", "the", "nearest" | "closest", what @ ..] => return with(NEAR, what),
        _ => {}
    }
    let asks = |verb: &str| ["show", "find", "search", "google", "see", "get"].contains(&verb);
    let words = if let ["videos" | "pictures" | "images" | "photos", "of" | "about", _, ..] = words { &[&["show"], words].concat()[..] } else { words };
    let words = if let [verb, "for" | "some", rest @ ..] = words { &[&[*verb], rest].concat()[..] } else { words };
    match words {
        [verb, "pictures" | "images" | "photos" | "pics" | "picture" | "image" | "photo", "of", what @ ..] if asks(verb) && !["me", "us", "this", "that"].contains(what.first()?) => {
            with("https://www.google.com/search?udm=2&q=", what)
        }
        [verb, "videos" | "video", "of" | "about" | "on", what @ ..] if asks(verb) && !["youtube", "this", "that", "me"].contains(what.first()?) => with("https://www.youtube.com/results?search_query=", what),
        ["whats" | "show" | "read" | "find" | "any", "latest" | "news", rest @ ..] => {
            let rest = if let ["news", rest @ ..] = rest { rest } else { rest };
            let ["about" | "on" | "from", what @ ..] = rest else { return None };
            with("https://news.google.com/search?q=", what)
        }
        ["latest" | "todays" | "recent", what @ .., "news"] => with("https://news.google.com/search?q=", what),
        [what, "price"] | [what, "stock" | "share", "price"] | [what, _, "stock" | "share", "price"] if ["bitcoin", "gold", "silver", "ethereum", "petrol", "diesel"].contains(what) || words.len() > 2 => {
            Some(Command::Web { app: None, to: To::Words(words.join(" ")) })
        }
        ["draft", rest @ ..] => {
            let rest = [&["write"], rest].concat();
            on_the_web(heard, &[&["write"], &all[1..]].concat(), &rest)
        }
        ["write" | "compose" | "send" | "create" | "start", "new", "email" | "mail", rest @ ..] | ["write" | "compose" | "send" | "create" | "start", "email" | "mail", rest @ ..] => {
            // A name is no address, so who gets it is left open. Nothing is sent.
            let about = rest.iter().position(|word| ["about", "saying", "that"].contains(word)).map(|at| &rest[at + 1..]);
            let subject = about.filter(|about| !about.is_empty()).map(|about| as_said(heard, about)).unwrap_or_default();
            let is_mail = about.is_some() || matches!(rest, [] | ["to", ..]);
            is_mail.then(|| page(&format!("https://mail.google.com/mail/?view=cm&fs=1&tf=1&su={}", encode(&subject, "%20")))).flatten()
        }
        ["email" | "mail", who @ .., "about" | "saying", _] | ["email" | "mail", who @ .., "about" | "saying", _, _] | ["email" | "mail", who @ .., "about" | "saying", _, _, _] if (1..=3).contains(&who.len()) => {
            let at = all.iter().position(|word| ["about", "saying"].contains(word))?;
            page(&format!("https://mail.google.com/mail/?view=cm&fs=1&tf=1&su={}", encode(&as_said(heard, &all[at + 1..]), "%20")))
        }
        ["play" | "watch" | "put", what @ .., "on" | "in" | "from", site] => {
            let address = match *site {
                "netflix" => "https://www.netflix.com/search?q=",
                "hotstar" | "disney" => "https://www.hotstar.com/in/search?q=",
                "prime" | "amazon" => "https://www.primevideo.com/search?phrase=",
                "soundcloud" => "https://soundcloud.com/search?q=",
                _ => return None,
            };
            with(address, what)
        }
        _ => None,
    }
}

/// "Minimize Chrome", "force close Notepad". `app`: which one a name means.
pub fn with_app(words: &[&str], app: impl Fn(&[&str]) -> Option<String>) -> Option<Command> {
    let (act, name) = match words {
        ["minimize" | "hide", name @ ..] | ["get" | "move", name @ .., "out", "of", "way"] => (AppAct::Minimize, name),
        ["make", name @ .., "full", "screen" | "size"] if !["video", "this", "it", "window", "screen", "page", "movie", "player"].contains(name.last()?) => (AppAct::Maximize, name),
        ["maximize", name @ ..] => (AppAct::Maximize, name),
        ["force", "close" | "quit" | "stop", name @ ..] | ["kill" | "terminate", name @ ..] => (AppAct::Kill, name),
        _ => return None,
    };
    Some(daily(Daily::App(act, app(name)?)))
}

pub fn is_again(heard: &str) -> bool {
    let said = crate::voice_match::words(heard).join(" ");
    ["again", "do that again", "do it again", "do this again", "one more time", "once more", "repeat that", "same again", "repeat last command", "repeat the last command", "and again", "keep going"].contains(&said.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice_match::understand_all;
    use Daily::*;

    fn hear(text: &str) -> Vec<Command> {
        understand_all(text, &["Spotify", "Google Chrome", "Notepad", "Word"].map(String::from), Waiting::Nothing)
    }

    /// From the list of what did not work.
    #[test]
    fn scrolls_fast_at_once() {
        let fast = |down| vec![daily(Daily::KeepScrolling { down }), daily(Daily::ScrollPace { faster: true }), daily(Daily::ScrollPace { faster: true })];
        let does = |said: &str| crate::voice_match::understand_all(said, &[], crate::voice_match::Waiting::Nothing);
        for said in ["Roll down fastly.", "Scroll down fast", "Scroll down very fast", "Scroll faster", "Quickly scroll down"] {
            assert_eq!(does(said), fast(true), "{said}");
        }
        assert_eq!(does("Scroll up quickly"), fast(false));
        assert_ne!(does("That was a fast roll down the hill"), fast(true));
    }

    /// Heard, but nothing happened.
    #[test]
    fn songs_sites_and_sideways() {
        let does = |said: &str| crate::voice_match::understand_all(said, &["Google Chrome".into(), "Spotify".into()], Waiting::Nothing);
        let site = || Command::Web { app: None, to: To::Page("https://music.youtube.com/".into()) };
        let first = |name: &str| Command::Press { name: name.into(), how: crate::voice_match::Click::Left, nth: Some(1) };
        assert_eq!(does("Open YouTube music on Chrome and play the first song."), [site(), first("song")]);
        assert_eq!(does("Open YouTube music on Chrome"), [site()]);
        assert_eq!(does("Play the first video"), [first("video")]);
        for (said, right) in [("Scroll left", false), ("Scroll right", true), ("Scroll to the right", true)] {
            assert_eq!(does(said), [daily(Daily::Sideways { right })], "{said}");
        }
        for said in ["Leave this site", "Exit this website", "Close this page"] {
            assert_eq!(does(said), [Command::Tab(crate::voice_match::Tab::Close)], "{said}");
        }
        for said in ["Move right along", "I left the site yesterday", "All right", "We leave this page for tomorrow", "She plays the first song"] {
            assert_eq!(does(said), [], "{said}");
        }
    }

    #[test]
    fn heard_a_little_wrong() {
        let all = |said: &str| crate::voice_match::understand_all(said, &[], Waiting::Nothing);
        for (said, want) in [
            ("Gradually scroll down", daily(Daily::KeepScrolling { down: true })),
            ("Scroll down slowly", daily(Daily::KeepScrolling { down: true })),
            ("Scroll down in a smooth motion.", daily(Daily::KeepScrolling { down: true })),
            ("Keep scrolling", daily(Daily::KeepScrolling { down: true })),
            ("Continue scrolling down", daily(Daily::KeepScrolling { down: true })),
            ("Continue gradual scrolling", daily(Daily::KeepScrolling { down: true })),
            ("Scroll down continuously", daily(Daily::KeepScrolling { down: true })),
            ("Scroll down until I say stop", daily(Daily::KeepScrolling { down: true })),
            ("Auto scroll", daily(Daily::KeepScrolling { down: true })),
            ("Start scrolling slowly", daily(Daily::KeepScrolling { down: true })),
            ("Slowly scroll up", daily(Daily::KeepScrolling { down: false })),
            ("Scroll down", Command::Scroll(Scroll::Down)),
            ("Roll down", Command::Scroll(Scroll::Down)),
            ("Scroll through the dog", daily(Daily::KeepScrolling { down: true })),
            ("Close the browser", Command::CloseApp(BROWSER.into())),
            ("Open caggle", Command::Web { app: None, to: To::Page("https://www.kaggle.com/".into()) }),
            ("Close WhatsApp", daily(Daily::CloseSite("whatsapp".into()))),
            ("Close the YouTube tab", daily(Daily::CloseSite("youtube".into()))),
            ("Create a new tab in comb", Command::Tab(Tab::New)),
            ("Minimize this time", Command::Window(WindowAct::Minimize)),
            ("Close File Explorer", Command::CloseApp("File Explorer".into())),
            ("Close file manager.", Command::CloseApp("File Explorer".into())),
            ("Play this radio", Command::Media(Media::Play)),
            ("Who am I?", daily(Daily::Tell(Fact::User))),
            ("What is my name?", daily(Daily::Tell(Fact::User))),
            ("Divides 17 by 4.", Command::Web { app: None, to: To::Words("17 divided by 4".into()) }),
            ("Open YouTube in another tab", Command::Web { app: None, to: To::Page("https://www.youtube.com/".into()) }),
        ] {
            assert_eq!(all(said), [want], "{said}");
        }
        let installed = |said: &str| crate::voice_match::understand_all(said, &["WhatsApp".into()], Waiting::Nothing);
        assert_eq!(installed("Close WhatsApp"), [Command::CloseApp("WhatsApp".into())]);
        for said in ["Open this link in a new tab", "Scroll of honour", "What is your name, bro?", "Who am I to judge"] {
            assert!(!matches!(all(said)[..], [Command::Web { .. } | Command::Scroll(_) | Command::More(More::Daily(_))]), "{said}: {:?}", all(said));
        }
    }

    #[test]
    fn what_people_do_all_day() {
        for (said, want) in [
            ("Rename this to holiday photos", Rename(Some("Holiday photos".into()))),
            ("Create a new folder called projects", NewFolder(Some("Projects".into()))),
            ("Delete this file", DeleteFile),
            ("Sort the files by date", Sort("date modified")),
            ("Show hidden files", Hidden(true)),
            ("Empty the recycle bin", EmptyBin),
            ("Open the C drive", Drive('C')),
            ("Open my latest download", Newest("Downloads")),
            ("Close everything except this", CloseOthers),
            ("Minimize Chrome", App(AppAct::Minimize, "Google Chrome".into())),
            ("Force close Notepad", App(AppAct::Kill, "Notepad".into())),
            ("Put this window in the bottom right", Place(1, 1)),
            ("Make this window smaller", Resize { bigger: false }),
            ("Stop keeping it on top", OnTop(false)),
            ("Put Chrome and Notepad side by side", SideBySide("Google Chrome".into(), "Notepad".into())),
            ("Show Notepad and File Explorer side by side", SideBySide("Notepad".into(), "File Explorer".into())),
            ("Turn the display off", ScreenOff),
            ("Shut down in half an hour", Later { restart: false, seconds: 1800 }),
            ("Restart in ten minutes", Later { restart: true, seconds: 600 }),
            ("Cancel the shutdown", NotLater),
            ("What's my IP address", Tell(Fact::Address)),
            ("How much storage do I have left on the D drive", Tell(Fact::Space('D'))),
            ("Press control shift T", Combo(["ctrl", "shift", "t"].map(String::from).into())),
            ("Press F5", Combo(vec!["f5".into()])),
            ("Turn off my camera", Call("camera")),
            ("Leave the meeting", Call("leave")),
            ("Make this all caps", Letters(Case::Upper)),
            ("Insert today's date", Now { time: false }),
            ("Send a WhatsApp message saying I'm running late", Message(Some("I'm running late".into()))),
            ("Schedule a meeting with Alex tomorrow at five", Event { title: "Meeting with Alex".into(), when: When::At { minute: 17 * 60, tomorrow: true } }),
            ("Schedule a meeting with Alex on Monday at 10 am", Event { title: "Meeting with Alex".into(), when: When::On { day: 1, minute: 600 } }),
            ("Mark buy milk as done", TaskDone("Buy milk".into())),
            ("What's the weather in New Delhi", Weather { city: Some("new delhi".into()), tomorrow: false }),
            ("What time is it in Tokyo right now", ClockIn("tokyo".into())),
            ("Convert 5 kilometers to miles", Told("5 kilometers is".into(), "3.1069 miles".into())),
            ("What is 30 degrees Celsius in Fahrenheit", Told("30°C is".into(), "86°F".into())),
            ("Twenty percent of 350", Told("20% of 350 =".into(), "70".into())),
            ("How many days until the 25th of December", DaysUntil(12, 25, "December 25".into())),
            ("Pick a number between one and ten", Random(1, 10)),
            ("Google this", LookUp),
            ("Install VLC", Store("vlc".into())),
        ] {
            assert_eq!(hear(said), [daily(want)], "{said}");
        }
    }

    #[test]
    fn websites_maps_and_mails() {
        for (said, want) in [
            ("Search for a red dress on Myntra", "https://www.myntra.com/search?q=red+dress"),
            ("Play Stranger Things on Netflix", "https://www.netflix.com/search?q=stranger+things"),
            ("Get directions to India Gate", "https://www.google.com/maps/dir/?api=1&destination=india+gate"),
            ("Take me to India Gate", "https://www.google.com/maps/dir/?api=1&destination=india+gate"),
            ("Take me to Flipkart", "https://www.flipkart.com/"),
            ("Show me restaurants near me", "https://www.google.com/maps/search/restaurants"),
            ("Show me pictures of cats", "https://www.google.com/search?udm=2&q=cats"),
            ("Write an email to Sam about the meeting", "https://mail.google.com/mail/?view=cm&fs=1&tf=1&su=Meeting"),
            ("What's on my calendar today", "https://calendar.google.com/"),
            ("Test my internet speed", "https://fast.com/"),
        ] {
            assert_eq!(hear(said), [page(want).unwrap()], "{said}");
        }
    }

    #[test]
    fn several_times() {
        assert_eq!(hear("Scroll down three times"), vec![Command::Scroll(Scroll::Down); 3]);
        assert_eq!(hear("Create two new tabs"), vec![Command::Tab(Tab::New); 2]);
        assert_eq!(hear("School of Foster."), hear("Scroll faster"));
        assert_eq!(hear("Delete large seven words."), [Command::More(More::Erase { words: true, times: 7 })]);
        assert_eq!(hear("Will you train tomorrow?"), [Command::More(More::Rain { tomorrow: true })]);
        assert_eq!(hear("Undo twice"), vec![Command::Key(Key::Undo); 2]);
        assert_eq!(hear("Open three new tabs"), vec![Command::Tab(Tab::New); 3]);
        assert_eq!(hear("Go back two pages"), vec![Command::Tab(Tab::Back); 2]);
        assert_eq!(hear("Zoom to 150 percent").len(), 4, "100, 110, 125, 150");
        for risky in ["Press delete three times", "Press enter twice", "Press alt F4 three times", "Shut down three times"] {
            assert!(hear(risky).len() < 2, "{risky}");
        }
        assert_eq!(hear("Copy this and paste it in Notepad"), [Command::Key(Key::Copy), Command::OpenApp("Notepad".into()), Command::Key(Key::Paste)]);
    }

    #[test]
    fn keys_that_end_something_ask() {
        let asks = |said: &str| matches!(&hear(said)[..], [Command::More(More::Daily(Combo(keys)))] if needs_yes(keys));
        assert!(asks("Press alt F4") && asks("Press control W") && asks("Press control enter") && asks("Press shift delete"));
        assert_eq!(hear("Press Windows L"), [Command::Lock]);
        assert!(!asks("Press control C") && !asks("Press F5"));
    }

    #[test]
    fn talk_does_nothing() {
        for said in [
            "He lives near me", "I like this song", "I read this article yesterday", "We were on a call", "I have to leave the meeting", "My camera is off",
            "It was in the corner", "I need help with my homework", "The weather was nice", "The center of the city", "She is called Anna", "He told me a joke",
            "Ten times better", "I was there three times", "The box was empty", "He wants to rename it", "My name is Sam", "I work two jobs", "We should restart in March",
            "The file is hidden", "He lives near us", "Control yourself", "I am done with work", "The nearest I have ever been", "Good price", "Two things", "We put it next to the door", "Two days", "Play with the dog", "Play a game with me", "Shut up", "He paid in cash", "My screen is black", "It was on the news",
        ] {
            assert_eq!(hear(said), [], "{said}");
        }
    }
}
