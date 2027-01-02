//! Fixed sentences for shortcuts, the video, WindAI's own timer and tasks, and the PC itself.
//! A sentence has to fit as a whole: when in doubt the answer is nothing.

use windows::Win32::UI::Input::KeyboardAndMouse::*;

use crate::voice_match::{encode, number, ordinal, squeeze, Click, Command, To, WindowAct, FILLER};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum More {
    Daily(crate::voice_daily::Daily),
    Keys(&'static Shortcut),
    Snap { left: bool },
    FullScreen { on: bool },
    /// Seconds, back if below zero.
    Skip(i32),
    FromStart,
    Captions,
    Speed(Speed),
    Song,
    /// Seconds. None: how long was not said.
    Timer(Option<u32>),
    /// "pause", "resume" or "stop".
    TimerDo(&'static str),
    Task { title: String, when: When },
    /// A tab of the island.
    Show(&'static str),
    Weather,
    Rain { tomorrow: bool },
    Battery,
    Time,
    Date,
    Dark(bool),
    /// A page of Windows' settings: its name and address.
    Settings(&'static str, &'static str),
    OwnSettings,
    Sleep,
    ShutDown,
    Restart,
    FindHere(String),
    /// In whatever plays now.
    Shuffle(bool),
    /// One song, again and again.
    Repeat(bool),
    HideIsland,
    /// Ends open voice mode.
    StopListening,
    /// All but the current one.
    CloseOtherTabs,
    /// Every window of every app.
    CloseAll,
    /// What is in the search field.
    ClearSearch,
    /// Words, else letters, before the cursor.
    Erase { words: bool, times: u8 },
    /// Writes along, see `dictate`.
    Typing,
    /// With one of the files the island shows: 1 is the first, 0 the one that is selected.
    Found(FileAct, u8),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileAct {
    Open,
    /// In its folder.
    Show,
    Copy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Speed {
    /// Quarters: 4 is normal.
    To(u8),
    Faster,
    Slower,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum When {
    Never,
    /// "Remind me" without a time that is understood.
    NotSaid,
    /// Seconds from now.
    In(u32),
    /// Minutes since midnight.
    At { minute: u32, tomorrow: bool },
    /// Before or after noon, whichever comes first.
    Next { minute: u32 },
    /// 0 is Sunday.
    On { day: u32, minute: u32 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    /// Windows itself takes the keys.
    Anywhere,
    Window,
    Browser,
    /// The player on YouTube takes the keys.
    YouTube,
    PowerPoint,
    Word,
    Excel,
    /// The file manager.
    Files,
    /// Only while a text has the cursor.
    Text,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Shortcut {
    /// See `fits`.
    says: &'static [&'static str],
    pub place: Place,
    /// One after the other.
    pub keys: &'static [&'static [VIRTUAL_KEY]],
    pub icon: &'static str,
    /// What the pill says after it.
    pub shown: &'static str,
}

const fn shortcut(
    shown: &'static str,
    icon: &'static str,
    place: Place,
    keys: &'static [&'static [VIRTUAL_KEY]],
    says: &'static [&'static str],
) -> Shortcut {
    Shortcut { says, place, keys, icon, shown }
}

static SHORTCUTS: &[Shortcut] = {
    use Place::*;
    &[
        // Not Win+D, which brings everything back the second time.
        shortcut("Desktop", "window", Anywhere, &[&[VK_LWIN, VK_M]], &[
            "show|see desktop", "minimize|hide all|everything", "minimize|hide all windows|apps",
        ]),
        shortcut("Hid the others", "window", Anywhere, &[&[VK_LWIN, VK_HOME]], &["minimize|hide everything|all else", "minimize|hide all? other|others windows|apps?", "minimize|hide everything|all except|but this window|one|app?"]),
        shortcut("Open windows", "window", Anywhere, &[&[VK_LWIN, VK_TAB]], &["show|see all? open? windows|apps", "open|show task view"]),
        shortcut("Last app", "window", Anywhere, &[&[VK_MENU, VK_TAB]], &[
            "switch|go|change back? to? last|previous|other app|window|program", "switch|change apps|windows|app|window", "last|previous app|window",
        ]),
        shortcut("New desktop", "window", Anywhere, &[&[VK_LWIN, VK_CONTROL, VK_D]], &["open|make|create|add? new|another virtual? desktop"]),
        shortcut("Next desktop", "window", Anywhere, &[&[VK_LWIN, VK_CONTROL, VK_RIGHT]], &["go|switch? to? next virtual? desktop"]),
        shortcut("Previous desktop", "window", Anywhere, &[&[VK_LWIN, VK_CONTROL, VK_LEFT]], &["go|switch? back? to? previous|last virtual? desktop"]),
        shortcut("Clipboard history", "keyboard", Anywhere, &[&[VK_LWIN, VK_V]], &["open|show clipboard history"]),
        shortcut("Emoji", "keyboard", Anywhere, &[&[VK_LWIN, VK_OEM_PERIOD]], &["open|show|insert|add emoji|emojis|smiley|smileys panel|picker|keyboard?"]),
        shortcut("Pick an area", "camera", Anywhere, &[&[VK_LWIN, VK_SHIFT, VK_R]], &[
            "start? recording|record this? screen", "start|begin|make|take screen recording", "record video of screen",
        ]),
        shortcut("Moved to the other screen", "window", Window, &[&[VK_LWIN, VK_SHIFT, VK_RIGHT]], &[
            "move|put|send|throw this|it|window window|app? to|on other|second|next monitor|screen|display",
        ]),
        shortcut("Zoomed in", "zoom-in", Window, &[&[VK_CONTROL, VK_OEM_PLUS]], &[
            "zoom in more|bit|little? more?", "zoom closer", "make this? text|page|everything|website|site bit|little? bigger|larger",
        ]),
        shortcut("Zoomed out", "zoom-out", Window, &[&[VK_CONTROL, VK_OEM_MINUS]], &[
            "zoom out more|bit|little? more?", "make this? text|page|everything|website|site bit|little? smaller",
        ]),
        shortcut("Normal size", "zoom-in", Window, &[&[VK_CONTROL, VK_0]], &["reset zoom level?", "zoom reset|normal", "zoom back? to normal", "normal zoom|size"]),
        shortcut("Print", "print", Window, &[&[VK_CONTROL, VK_P]], &["print", "print this|it", "print this? page|document|file|tab|email|article", "save|export this|it? page|document|file? as|to|into pdf", "make|create pdf of|from? this page|document|file?"]),
        shortcut("New file", "folder", Window, &[&[VK_CONTROL, VK_N]], &["create|start|make new|blank|empty blank|empty? document|file|note|spreadsheet|workbook|project"]),
        shortcut("Pick a file", "folder", Window, &[&[VK_CONTROL, VK_O]], &["open file", "open file dialog", "browse for? files|file", "open existing|another|saved file|document"]),
        shortcut("New window", "window", Window, &[&[VK_CONTROL, VK_N]], &["open|start|make|give? new|another window"]),
        shortcut("Bookmark", "bookmark", Browser, &[&[VK_CONTROL, VK_D]], &[
            "bookmark this|it", "bookmark this? page|site|website|tab|video|article", "add|save this|it? page|site|website|tab? to|in bookmarks|favorites|favourites",
        ]),
        shortcut("History", "history", Browser, &[&[VK_CONTROL, VK_H]], &["open|show|see browser|browsing|web? history", "go to browser|browsing? history"]),
        shortcut("Downloads", "download", Browser, &[&[VK_CONTROL, VK_J]], &["open|show browser|chrome downloads"]),
        shortcut("Private window", "window", Browser, &[&[VK_CONTROL, VK_SHIFT, VK_N]], &[
            "open|start|make? new? incognito|private|inprivate window|tab|mode", "go|browse incognito|private", "open|start incognito",
        ]),
        shortcut("Address bar", "search", Browser, &[&[VK_CONTROL, VK_L]], &["go to address bar", "select|focus address bar"]),
        // Not Enter alone: that sends in a chat.
        shortcut("New line", "keyboard", Text, &[&[VK_SHIFT, VK_RETURN]], &["start|insert|add|make|begin? new line", "go to new|next line"]),
        shortcut("New paragraph", "keyboard", Text, &[&[VK_SHIFT, VK_RETURN], &[VK_SHIFT, VK_RETURN]], &["start|insert|add|make|begin? new paragraph"]),
        shortcut("Word deleted", "keyboard", Text, &[&[VK_CONTROL, VK_BACK]], &["delete|remove|erase|clear last|previous word"]),
        shortcut("Line deleted", "keyboard", Text, &[&[VK_END], &[VK_SHIFT, VK_HOME], &[VK_BACK]], &["delete|remove|erase|clear this|current|whole|last line"]),
        shortcut("Last word selected", "keyboard", Text, &[&[VK_CONTROL, VK_SHIFT, VK_LEFT]], &["select|highlight|mark last|previous word"]),
        shortcut("Word selected", "keyboard", Text, &[&[VK_CONTROL, VK_LEFT], &[VK_CONTROL, VK_SHIFT, VK_RIGHT]], &["select|highlight|mark this|current word"]),
        shortcut("Line selected", "keyboard", Text, &[&[VK_HOME], &[VK_SHIFT, VK_END]], &["select|highlight|mark this|current|whole? line"]),
        shortcut("Last line selected", "keyboard", Text, &[&[VK_CONTROL, VK_END], &[VK_SHIFT, VK_HOME]], &["select|highlight|mark last line"]),
        shortcut("End of the line", "keyboard", Text, &[&[VK_END]], &["go|move|jump|cursor to? end of this? line"]),
        shortcut("Start of the line", "keyboard", Text, &[&[VK_HOME]], &["go|move|jump|cursor back? to? start|beginning|front of this? line"]),
        shortcut("Bold", "keyboard", Text, &[&[VK_CONTROL, VK_B]], &["bold", "bold this|that|it|text", "make|turn this|that|it|text text? bold", "turn on? bold on|off?", "turn off bold"]),
        shortcut("Italic", "keyboard", Text, &[&[VK_CONTROL, VK_I]], &["italic|italics", "make|turn|put this|that|it|text text? in? italic|italics", "italicize this|that|it"]),
        shortcut("Underline", "keyboard", Text, &[&[VK_CONTROL, VK_U]], &["underline", "underline this|that|it|text", "make this|that|it|text underlined"]),
        shortcut("Find and replace", "search", Text, &[&[VK_CONTROL, VK_H]], &["open? find and replace", "open|start replace"]),
        shortcut("Next word", "keyboard", Text, &[&[VK_CONTROL, VK_RIGHT]], &["go|move|jump to? next word"]),
        shortcut("Previous word", "keyboard", Text, &[&[VK_CONTROL, VK_LEFT]], &["go|move|jump back? to? previous|last word"]),
        shortcut("Windows are back", "window", Anywhere, &[&[VK_LWIN, VK_SHIFT, VK_M]], &["bring|get|put|restore all? windows|everything back?", "bring|get back all? windows"]),
        shortcut("Desktop closed", "window", Anywhere, &[&[VK_LWIN, VK_CONTROL, VK_F4]], &["close|remove|delete this? virtual? desktop"]),
        shortcut("Start menu", "app", Anywhere, &[&[VK_LWIN]], &["open|show start menu", "start menu", "press|hit windows key|button"]),
        shortcut("Task Manager", "app", Anywhere, &[&[VK_CONTROL, VK_SHIFT, VK_ESCAPE]], &["open|show|start|launch task manager", "task manager", "what is slowing down? computer|pc|laptop down?"]),
        shortcut("Files", "folder", Anywhere, &[&[VK_LWIN, VK_E]], &["open|show file explorer|manager", "open|show files", "open this pc"]),
        shortcut("Quick settings", "settings", Anywhere, &[&[VK_LWIN, VK_A]], &["open|show quick settings", "open|show action center"]),
        shortcut("Notification center", "calendar", Anywhere, &[&[VK_LWIN, VK_N]], &["open|show windows? notification center|centre", "open|show windows notifications", "clear|dismiss|delete|remove all? notifications"]),
        shortcut("Widgets", "app", Anywhere, &[&[VK_LWIN, VK_W]], &["open|show widgets"]),
        shortcut("Second screen", "window", Anywhere, &[&[VK_LWIN, VK_P]], &[
            "open|show projector|projection settings|menu|options", "extend|duplicate|mirror screen|display", "use|connect|set second|external|another screen|monitor|display|projector up?",
        ]),
        shortcut("Cast", "window", Anywhere, &[&[VK_LWIN, VK_K]], &["cast|mirror this|it|screen|video? to|on tv|television|screen", "connect to tv|television|wireless display", "open|show cast menu|settings?"]),
        shortcut("Sound output", "volume", Anywhere, &[&[VK_LWIN, VK_CONTROL, VK_V]], &[
            "change|switch|choose|pick audio|sound|speaker output|device|devices", "switch|change|move|play|put|send audio|sound|music to|on|through headphones|speakers|speaker|headset|tv|earbuds", "open|show volume|sound mixer",
        ]),
        shortcut("Live captions", "captions", Anywhere, &[&[VK_LWIN, VK_CONTROL, VK_L]], &["turn|switch on|off live captions|caption", "turn|switch live captions on|off", "open|start|show|stop live captions"]),
        shortcut("Magnifier", "zoom-in", Anywhere, &[&[VK_LWIN, VK_OEM_PLUS]], &["open|start|show magnifier|magnifying", "turn on magnifier", "turn magnifier on", "magnify screen"]),
        shortcut("Magnifier is off", "zoom-out", Anywhere, &[&[VK_LWIN, VK_ESCAPE]], &["close|stop|exit|hide magnifier", "turn off magnifier", "turn magnifier off"]),
        shortcut("Keyboard on screen", "keyboard", Anywhere, &[&[VK_LWIN, VK_CONTROL, VK_O]], &["open|show|hide|close on-screen|onscreen|virtual|touch keyboard", "open|show|put keyboard on screen", "open|show|hide|close on screen keyboard"]),
        shortcut("Pick an area to copy", "camera", Anywhere, &[&[VK_LWIN, VK_SHIFT, VK_S]], &[
            "take|make? screenshot of area|part|region|piece|section of? this? screen?", "screenshot part|area|region|section of screen", "snip this|screen|it?", "open|start snipping tool", "take snip",
        ]),
        shortcut("Tab duplicated", "tab", Browser, &[&[VK_CONTROL, VK_L], &[VK_MENU, VK_RETURN]], &["duplicate|copy|clone|double this? tab", "open this|same page|tab|site again|twice in? new|another? tab?"]),
        shortcut("Link copied", "keyboard", Browser, &[&[VK_CONTROL, VK_L], &[VK_CONTROL, VK_C], &[VK_ESCAPE]], &[
            "copy this? link|address|url", "copy link|address|url of|to|from this? page|site|website|video|tab|article",
        ]),
        shortcut("Home page", "tab", Browser, &[&[VK_MENU, VK_HOME]], &["go|navigate|take|back? back? to? home page|homepage", "open|show home page|homepage"]),
        shortcut("Bookmarks", "bookmark", Browser, &[&[VK_CONTROL, VK_SHIFT, VK_O]], &["open|show|see|manage all? bookmarks|favorites|favourites manager|list?", "where are bookmarks|favorites"]),
        shortcut("Bookmarks bar", "bookmark", Browser, &[&[VK_CONTROL, VK_SHIFT, VK_B]], &["show|hide|toggle|open|close bookmarks|bookmark|favorites bar", "turn on|off bookmarks|favorites bar"]),
        shortcut("Clear browsing data", "history", Browser, &[&[VK_CONTROL, VK_SHIFT, VK_DELETE]], &[
            "clear|delete|remove|erase|wipe browser|browsing|web|search|internet history|cache|cookies|data", "clear|delete|remove cache|cookies", "clear|delete browser? cookies|cache and cache|cookies",
        ]),
        shortcut("Developer tools", "app", Browser, &[&[VK_F12]], &["open|show|close developer|dev tools|console", "inspect this? page"]),
        shortcut("Loaded afresh", "tab", Browser, &[&[VK_CONTROL, VK_SHIFT, VK_R]], &["hard refresh|reload this? page?", "force refresh|reload this? page?", "reload|refresh this? page? without cache"]),
        shortcut("Search in tabs", "tab", Browser, &[&[VK_CONTROL, VK_SHIFT, VK_A]], &["search|find in? open? tabs", "show|list|see all open? tabs", "what|which tabs are|do open|i have? open?"]),
        shortcut("Next match", "search", Window, &[&[VK_F3]], &["find|go|show|jump to? next match|one|occurrence", "find next", "next match|occurrence"]),
        shortcut("Previous match", "search", Window, &[&[VK_SHIFT, VK_F3]], &["find|go|show|jump back? to? previous|last match|occurrence", "find previous", "previous match|occurrence"]),
        shortcut("Next slide", "next", Window, &[&[VK_NEXT]], &["go|move|show? to? next slide", "slide forward"]),
        shortcut("Previous slide", "previous", Window, &[&[VK_PRIOR]], &["go|move|show? back? to? previous|last slide", "back|go one? back? one slide"]),
        shortcut("Slideshow", "play", PowerPoint, &[&[VK_F5]], &["start|begin|play|run|open slideshow|presentation", "start|begin|play|run|open slide show", "start presenting", "present this?"]),
        shortcut("Slideshow ended", "window", PowerPoint, &[&[VK_ESCAPE]], &["stop|end|exit|close|quit|leave slideshow|presentation|presenting", "stop|end|exit|close|quit|leave slide show"]),
        shortcut("Wide view", "expand", YouTube, &[&[VK_T]], &["turn|switch|go|put? on|off|to|in|into? theater|theatre|cinema mode|view on|off?", "exit|leave theater|theatre|cinema mode"]),
        shortcut("Small player", "window", YouTube, &[&[VK_I]], &["open|show|close|use? mini|small|miniplayer player?", "put|keep|play video in|on corner", "make video small in corner"]),
        shortcut("Next word deleted", "keyboard", Text, &[&[VK_CONTROL, VK_DELETE]], &["delete|remove|erase|clear next word"]),
        shortcut("Paragraph selected", "keyboard", Text, &[&[VK_CONTROL, VK_UP], &[VK_CONTROL, VK_SHIFT, VK_DOWN]], &["select|highlight|mark this|current|whole? paragraph"]),
        shortcut("Paragraph deleted", "keyboard", Text, &[&[VK_CONTROL, VK_UP], &[VK_CONTROL, VK_SHIFT, VK_DOWN], &[VK_BACK]], &["delete|remove|erase|clear this|current|whole paragraph"]),
        shortcut("Start of the text", "keyboard", Text, &[&[VK_CONTROL, VK_HOME]], &["go|move|jump|put cursor? back? to|at start|beginning|top of this? text|document|file", "cursor to start|beginning"]),
        shortcut("End of the text", "keyboard", Text, &[&[VK_CONTROL, VK_END]], &["go|move|jump|put cursor? to|at end|bottom of this? text|document|file", "cursor to end"]),
        shortcut("Selected to the end", "keyboard", Text, &[&[VK_CONTROL, VK_SHIFT, VK_END]], &["select|highlight|mark everything|all|text? after|below this|here|cursor", "select|highlight|mark from here? to end", "select rest of? text?"]),
        shortcut("Selected to the start", "keyboard", Text, &[&[VK_CONTROL, VK_SHIFT, VK_HOME]], &["select|highlight|mark everything|all|text? before|above this|here|cursor", "select|highlight|mark from here? to start|beginning"]),
        shortcut("Pasted as plain text", "keyboard", Text, &[&[VK_CONTROL, VK_SHIFT, VK_V]], &["paste this|it|that? without formatting|format|style|styles", "paste this|it|that? as? plain|only text?"]),
        shortcut("Link", "keyboard", Text, &[&[VK_CONTROL, VK_K]], &["insert|add|make|put link|hyperlink here?", "make|turn this|it|that into? link"]),
        shortcut("Bigger letters", "zoom-in", Text, &[&[VK_CONTROL, VK_SHIFT, VK_OEM_PERIOD]], &["increase|raise font size", "make letters|font bigger|larger", "bigger|larger font|letters"]),
        shortcut("Smaller letters", "zoom-out", Text, &[&[VK_CONTROL, VK_SHIFT, VK_OEM_COMMA]], &["decrease|reduce|lower font size", "make letters|font smaller", "smaller font|letters"]),
        shortcut("Next word selected", "keyboard", Text, &[&[VK_CONTROL, VK_SHIFT, VK_RIGHT]], &["select|highlight|mark next word"]),
        shortcut("Next line selected", "keyboard", Text, &[&[VK_SHIFT, VK_DOWN]], &["select|highlight|mark next line"]),
        shortcut("Line above selected", "keyboard", Text, &[&[VK_SHIFT, VK_UP]], &["select|highlight|mark previous line", "select|highlight|mark line above"]),
        shortcut("Properties", "folder", Files, &[&[VK_MENU, VK_RETURN]], &["open|show|see file|files? properties of? this? file|folder?", "show|see details of this? file|folder", "how big is this file|folder"]),
        shortcut("One folder up", "folder", Files, &[&[VK_MENU, VK_UP]], &["go|move back? up one? folder|level|directory?", "go|move to? parent folder|directory", "one folder|level up"]),
        shortcut("Duplicated", "folder", Files, &[&[VK_CONTROL, VK_C], &[VK_CONTROL, VK_V]], &["duplicate|clone this|selected? file|folder|files|it|this", "make copy of this|selected? file|folder"]),
        shortcut("File copied", "folder", Files, &[&[VK_CONTROL, VK_C]], &["copy this|selected|these file|files|folder|folders|picture|photo|document"]),
        shortcut("File cut", "folder", Files, &[&[VK_CONTROL, VK_X]], &["cut this|selected|these file|files|folder|folders|picture|photo|document"]),
        shortcut("Large icons", "folder", Files, &[&[VK_CONTROL, VK_SHIFT, VK_2]], &["show|view|use|make|switch? to? files|them? in|as? large|big|bigger icons"]),
        shortcut("Huge icons", "folder", Files, &[&[VK_CONTROL, VK_SHIFT, VK_1]], &["show|view|use? extra large|big icons", "show|view|use? huge icons"]),
        shortcut("Small icons", "folder", Files, &[&[VK_CONTROL, VK_SHIFT, VK_4]], &["show|view|use|make|switch? to? files|them? in|as? small|smaller icons"]),
        shortcut("List view", "folder", Files, &[&[VK_CONTROL, VK_SHIFT, VK_5]], &["show|view|switch|change files|it|them? to|in|as list view?", "list view"]),
        shortcut("Details view", "folder", Files, &[&[VK_CONTROL, VK_SHIFT, VK_6]], &["show|view|switch|change files|it|them|file? to|in|as? details view?", "details|detail view"]),
        shortcut("Preview pane", "folder", Files, &[&[VK_MENU, VK_P]], &["show|hide|open|close preview pane|panel"]),
        shortcut("New Explorer window", "folder", Anywhere, &[&[VK_LWIN, VK_E]], &["open new file explorer window?", "open|show files", "open new explorer window"]),
        shortcut("Last tab", "tab", Browser, &[&[VK_CONTROL, VK_9]], &["go|switch|jump to? very? last|final tab"]),
        shortcut("Source of the page", "app", Browser, &[&[VK_CONTROL, VK_U]], &["open|show|view page|website? source of? page|website? code?", "show|view html|code of? this? page|website?"]),
        shortcut("Save the page", "folder", Browser, &[&[VK_CONTROL, VK_S]], &["save|download this page|website|site|webpage|article as? file?"]),
        shortcut("Tab moved right", "tab", Browser, &[&[VK_CONTROL, VK_SHIFT, VK_NEXT]], &["move this? tab to? right"]),
        shortcut("Tab moved left", "tab", Browser, &[&[VK_CONTROL, VK_SHIFT, VK_PRIOR]], &["move this? tab to? left"]),
        shortcut("Reading list", "bookmark", Browser, &[&[VK_CONTROL, VK_D]], &["add|save this? page|website|site|article to|for reading|later list?"]),
        shortcut("Picture of the screen saved", "camera", Anywhere, &[&[VK_LWIN, VK_SNAPSHOT]], &["take|make? screenshot of whole|entire|full screen", "take|make? full|whole screen|page? screenshot", "save screenshot", "take|make screenshot and save it?"]),
        shortcut("Picture of the window copied", "camera", Window, &[&[VK_MENU, VK_SNAPSHOT]], &["take|make? screenshot of this|current|active? window|app", "screenshot this? window|app", "capture this? window"]),
        shortcut("Caps Lock", "keyboard", Anywhere, &[&[VK_CAPITAL]], &["turn|switch on|off caps|capslock lock?", "turn|switch caps|capslock lock? on|off", "caps lock|log", "toggle caps lock"]),
        shortcut("Run", "app", Anywhere, &[&[VK_LWIN, VK_R]], &["open|show run box|dialog|window|command", "open run|runbox"]),
        shortcut("Projection", "window", Anywhere, &[&[VK_LWIN, VK_P]], &["duplicate|extend|mirror this? screen|display|screens|displays", "project screen?", "connect to? projector", "second screen only", "open|show projection options|settings?"]),
        shortcut("Bullets", "keyboard", Word, &[&[VK_CONTROL, VK_SHIFT, VK_L]], &["start|make|add|insert|create|turn? on|into? bullet|bulleted points|point|list", "add|insert bullets|bullet"]),
        shortcut("Centered", "keyboard", Word, &[&[VK_CONTROL, VK_E]], &["center|centre|align this|it|that|text text|paragraph? center|middle?", "align this|it|that|text? text? in|to center|centre|middle"]),
        shortcut("Aligned left", "keyboard", Word, &[&[VK_CONTROL, VK_L]], &["align|move this|it|that|text? text? to? left"]),
        shortcut("Aligned right", "keyboard", Word, &[&[VK_CONTROL, VK_R]], &["align|move this|it|that|text text? to? right", "align right"]),
        shortcut("Justified", "keyboard", Word, &[&[VK_CONTROL, VK_J]], &["justify this|it|that|text? text|paragraph?"]),
        shortcut("Heading", "keyboard", Word, &[&[VK_CONTROL, VK_MENU, VK_1]], &["make|turn|format this|it|that into|to|as? heading|title one?", "heading one?"]),
        shortcut("Double spacing", "keyboard", Word, &[&[VK_CONTROL, VK_2]], &["double|two line? spacing|space", "make line? spacing double", "double space this?"]),
        shortcut("Page break", "keyboard", Word, &[&[VK_CONTROL, VK_RETURN]], &["insert|add|make page break", "start|insert|add new page"]),
        shortcut("Save as", "folder", Window, &[&[VK_CONTROL, VK_SHIFT, VK_S]], &["save this|it|file|document as|under another|new|different? name|file?", "save copy"]),
        shortcut("Row added", "keyboard", Excel, &[&[VK_SHIFT, VK_SPACE], &[VK_CONTROL, VK_SHIFT, VK_OEM_PLUS]], &["insert|add|make new? row above|here?"]),
        shortcut("Column added", "keyboard", Excel, &[&[VK_CONTROL, VK_SPACE], &[VK_CONTROL, VK_SHIFT, VK_OEM_PLUS]], &["insert|add|make new? column left|here?"]),
        shortcut("Row deleted", "keyboard", Excel, &[&[VK_SHIFT, VK_SPACE], &[VK_CONTROL, VK_OEM_MINUS]], &["delete|remove this|current? row"]),
        shortcut("Column deleted", "keyboard", Excel, &[&[VK_CONTROL, VK_SPACE], &[VK_CONTROL, VK_OEM_MINUS]], &["delete|remove this|current? column"]),
        shortcut("Sum", "keyboard", Excel, &[&[VK_MENU, VK_OEM_PLUS]], &["sum|total|add this|these|column|row|up column|row|cells|numbers|up?", "autosum", "add up these numbers|cells?"]),
        shortcut("Next sheet", "keyboard", Excel, &[&[VK_CONTROL, VK_NEXT]], &["go|switch|move? to? next sheet"]),
        shortcut("Previous sheet", "keyboard", Excel, &[&[VK_CONTROL, VK_PRIOR]], &["go|switch|move? back? to? previous|last sheet"]),
        shortcut("New sheet", "keyboard", Excel, &[&[VK_SHIFT, VK_F11]], &["insert|add|make|create new? sheet|worksheet"]),
        shortcut("Filter", "keyboard", Excel, &[&[VK_CONTROL, VK_SHIFT, VK_L]], &["add|turn|put? on|off? filter|filters to|on? this|columns|table?"]),
        shortcut("New slide", "keyboard", PowerPoint, &[&[VK_CONTROL, VK_M]], &["insert|add|make|create|start|new new|another? slide"]),
    ]
};

/// The other sentences without a number, time or name in them.
const PLAIN: &[(More, &[&str])] = {
    use More::*;
    &[
        (Snap { left: true }, &["snap|move|put|dock|push this|it|window window|app? to|on? left side|half?", "window left", "snap left"]),
        (Snap { left: false }, &["snap|move|put|dock|push this|it|window window|app? to|on? right side|half?", "window right", "snap right"]),
        (FullScreen { on: true }, &[
            "make|put|show|open|play|watch this? video|movie|film in|on|to? full screen", "full screen video|movie", "play|watch this|it? in full screen",
        ]),
        (FullScreen { on: false }, &["exit|leave|close|quit|stop|end full screen mode?", "get|go|come out of full screen", "make video small|smaller again?", "turn off full screen"]),
        (Skip(10), &["skip|jump ahead|forward|forwards bit|little?", "fast forward bit|little?", "forward this? video", "skip|go bit|little ahead|forward", "skip|go forward|ahead bit|little"]),
        (Skip(-10), &["rewind bit|little?", "rewind this? video|song|it bit|little?", "skip|jump back|backward|backwards bit|little?", "go back bit|little in? video?"]),
        (FromStart, &[
            "restart|replay|rewatch this? video|song|track|movie|film|episode|music", "start this? video|song|track|movie|film|episode over|again",
            "play|start this|it|video|song|track|movie|film video|song|track|movie|film? from beginning|start|top", "start this? video|song|movie from beginning",
            "go|jump back? to beginning|start of video|song|movie|film",
        ]),
        (Captions, &[
            "turn|switch|put on|off? captions|subtitles|caption|subtitle|cc on|off?", "show|hide|enable|disable captions|subtitles", "captions|subtitles on|off?",
            "toggle captions|subtitles",
        ]),
        (Speed(self::Speed::Faster), &["speed up", "speed up this|it|video|playback video?", "speed this|it|video video? up", "play|make this|it|video video? bit? faster"]),
        (Speed(self::Speed::Slower), &["slow down video|playback|this|it video?", "slow this|it|video|playback video? down", "play|make this|it|video video? bit? slower"]),
        (Song, &["what|which song|music|track is|was this|that|it|playing playing?", "whats playing now?", "whats this|that song|track|music", "whats song called", "whats this|that song|track called", "what is playing", "who sings|sang this|that song?", "name of this song"]),
        (TimerDo("pause"), &["pause timer|countdown", "pause focus session|timer"]),
        (TimerDo("resume"), &["resume|continue|unpause timer|countdown", "resume|continue focus session|timer"]),
        (TimerDo("stop"), &["stop|cancel|end|clear|remove|delete|kill timer|countdown", "stop|cancel|end focus session|timer|mode", "turn off timer", "turn timer off"]),
        (Show("todos"), &[
            "show|open|check|see|read|view tasks|reminders|to-do-list|task-list", "whats on to-do-list|task-list", "what is|are on? to-do-list|tasks|reminders",
            "what do i have|need to do today?", "whats left to do",
        ]),
        (Show("inbox"), &[
            "show|open|check|see|read|view all? new|unread|last|latest? notifications", "any|are|do there|i|have|got? have|any? any? new|unread? notifications", "any new messages",
            "do i have any? new messages|notifications", "what did i miss",
        ]),
        (Weather, &[
            "whats|hows weather like|now|today|outside? today|outside|now?", "what|how is weather like|now|today|outside? today|outside|now?", "show|check|tell? todays? weather",
            "whats temperature now|outside|today|here?", "what is temperature now|outside|today|here?", "whats current temperature", "how cold|hot|warm is it outside|today|now?", "is it cold|hot|warm|raining outside",
        ]),
        (Rain { tomorrow: false }, &["will it rain today|later?", "is it going to rain today|later?", "do i need umbrella today?", "whats chance of rain today?"]),
        (Rain { tomorrow: true }, &["will it rain tomorrow", "is it going to rain tomorrow", "do i need umbrella tomorrow", "whats chance of rain tomorrow"]),
        (Battery, &[
            "how much battery|charge|power do i have|is? left?", "how much battery|charge|power is? left?", "show|check|tell? battery level|percentage|status|life|percent?", "whats battery level|percentage|percent|at?",
            "is laptop|computer|pc|battery charging", "how is battery",
        ]),
        (Time, &["what time is it right? now?", "whats time right|currently? now?", "what is time right|currently? now?", "whats current time", "what is current time", "tell|show time", "do you have time"]),
        (Date, &["whats date|day today?", "what is date|day today?", "what day|date is it|today today?", "whats todays date", "what is todays date", "tell|show date", "todays date"]),
        (Dark(true), &["dark mode|theme on?", "turn|switch|go|put|use|change|set|make? on|to|in|into? dark mode|theme", "turn|switch dark mode|theme on", "enable|activate dark mode|theme", "turn|switch off light mode|theme", "make windows|everything dark"]),
        (Dark(false), &["light mode|theme on?", "turn|switch|go|put|use|change|set|make? on|to|in|into? light mode|theme", "turn|switch light mode|theme on", "enable|activate light mode|theme", "turn|switch off dark mode|theme", "turn|switch dark mode|theme off", "disable dark mode|theme", "dark mode off"]),
        (OwnSettings, &["open|show|go to? windai|winday|windy|wind|window ai|eye|i? settings", "open windais|your settings"]),
        (Sleep, &["put|send this? computer|pc|laptop to sleep", "sleep computer|pc|laptop", "make computer|pc|laptop sleep", "sleep mode", "turn on sleep mode"]),
        (ShutDown, &[
            "shut|power|turn|switch down|off this? computer|pc|laptop|windows|system", "shut|power|turn|switch this? computer|pc|laptop|windows|system down|off", "shut down", "shutdown computer|pc|laptop?",
        ]),
        (Shuffle(true), &["shuffle", "shuffle this|it|music|songs|playlist|playback|album playlist|music|songs?", "turn|switch|put on shuffle mode?", "turn|switch|put shuffle mode? on", "play this|it|playlist|songs in|on random|shuffle order?", "mix up? songs|playlist"]),
        (Shuffle(false), &["turn|switch off shuffle mode?", "turn|switch shuffle mode? off", "stop shuffling|shuffle", "play this|it|playlist|songs in order"]),
        (Repeat(true), &["repeat|loop this|current? song|track|it|music|one", "put|play|keep this|it|song|track song|track? on|playing? repeat|loop?", "turn|switch on repeat|loop", "turn|switch repeat|loop on"]),
        (Repeat(false), &["turn|switch off repeat|loop", "turn|switch repeat|loop off", "stop repeating|looping this|it|song? song?"]),
        (HideIsland, &["hide island|yourself|windai|winday", "go away", "make island go away"]),
        (StopListening, &["stop listening to? me?", "exit|close|end|stop|leave|turn voice|listening mode|control|commands? off?", "turn off voice mode|control|commands?", "turn off microphone", "thats all", "im done talking"]),
        (Typing, &[
            "start|open|begin|turn|switch on? voice? dictation|dictating|typing mode?", "turn|switch dictation|typing mode? on", "dictation|typing mode on?", "go to|into? dictation|typing mode",
            "enable|activate voice? typing|dictation mode?", "i will|shall talk|speak and? you will? write|type it? down?", "ill talk|speak and? you will? write|type it? down?",
            "type|write what|whatever|everything|as|while i say|speak|talk|am? speaking|talking?", "take dictation", "dictate", "live typing", "start live typing",
        ]),
        (CloseAll, &["close|quit|exit everything", "close|quit|exit all|every open? windows|window|apps|app|programs|program"]),
        (ClearSearch, &[
            "clear|empty|delete|remove|erase search bar|box|field|text?", "clear|empty|delete|remove|erase search bar|box|field|text? text|words?",
            "clear|empty|delete|remove|erase text|words|everything in|from search bar|box|field?",
        ]),
        (CloseOtherTabs, &[
            "close others",
            "close all? other tabs", "close all of? others tabs", "get rid of all? other tabs", "close|remove every|all tab|tabs but|except this|current? one|tab?",
            "get rid of all|every tabs|tab but|except this|current? one|tab?", "close everything but|except this|current tab", "keep only|just this tab", "only keep this tab",
        ]),
        (Restart, &["restart|reboot this? computer|pc|laptop|windows|system", "reboot"]),
    ]
};

/// Pages of Windows' settings, in the words they are asked for with. What Windows lets no program
/// switch is here as well: from there it is one click.
const PAGES: &[(&str, &str, &str)] = &[
    ("Display", "ms-settings:display", "display|screen|monitor|resolution|screen resolution"),
    ("Night light", "ms-settings:nightlight", "night light|nightlight|blue light|blue light filter"),
    ("Sound", "ms-settings:sound", "sound|audio|speaker|speakers|volume"),
    ("Bluetooth", "ms-settings:bluetooth", "bluetooth|devices|bluetooth and devices"),
    ("Wi-Fi", "ms-settings:network-wifi", "wifi"),
    ("Network", "ms-settings:network-status", "network|internet|ethernet"),
    ("Airplane mode", "ms-settings:network-airplanemode", "airplane mode|flight mode|aeroplane mode"),
    ("Hotspot", "ms-settings:network-mobilehotspot", "hotspot|mobile hotspot|hot spot"),
    ("VPN", "ms-settings:network-vpn", "vpn"),
    ("Battery", "ms-settings:powersleep", "battery|power|sleep|power and battery"),
    ("Battery saver", "ms-settings:powersleep", "battery saver|energy saver|power saver|battery saving mode"),
    ("Do not disturb", "ms-settings:notifications", "do not disturb|dont disturb|not disturb"),
    ("Notifications", "ms-settings:notifications", "notification|notifications"),
    ("Windows Update", "ms-settings:windowsupdate", "windows update|windows updates|update|updates"),
    ("Privacy", "ms-settings:privacy", "privacy|privacy and security"),
    ("Microphone", "ms-settings:privacy-microphone", "microphone|mic"),
    ("Camera", "ms-settings:privacy-webcam", "camera|webcam"),
    ("Apps", "ms-settings:appsfeatures", "app|apps|installed apps"),
    ("Default apps", "ms-settings:defaultapps", "default apps|default app|default browser"),
    ("Startup apps", "ms-settings:startupapps", "startup apps|startup|start up apps"),
    ("Storage", "ms-settings:storagesense", "storage|disk space"),
    ("Background", "ms-settings:personalization-background", "background|wallpaper|desktop background|desktop wallpaper"),
    ("Personalization", "ms-settings:personalization", "personalization|personalisation|customization"),
    ("Colors", "ms-settings:colors", "color|colors|theme|themes"),
    ("Taskbar", "ms-settings:taskbar", "taskbar|task bar"),
    ("Lock screen", "ms-settings:lockscreen", "lock screen|lockscreen"),
    ("Mouse", "ms-settings:mousetouchpad", "mouse|cursor"),
    ("Touchpad", "ms-settings:devices-touchpad", "touchpad|touch pad|trackpad"),
    ("Keyboard", "ms-settings:typing", "keyboard|typing"),
    ("Language", "ms-settings:regionlanguage", "language|languages|language and region"),
    ("Printers", "ms-settings:printers", "printer|printers"),
    ("Date and time", "ms-settings:dateandtime", "date|time|date and time|clock|time zone"),
    // Not a page of the settings, but asked for in the same way.
    ("Alarms", "ms-clock:", "alarm|alarms"),
    ("About this PC", "ms-settings:about", "about|system|computer|pc|laptop"),
    ("Sign-in", "ms-settings:signinoptions", "sign in|signin|login|password|pin|fingerprint|face recognition"),
    ("Your account", "ms-settings:yourinfo", "account|profile|profile picture"),
    ("Mail and accounts", "ms-settings:emailandaccounts", "email|mail|accounts"),
    ("Fonts", "ms-settings:fonts", "font|fonts"),
    ("Text size", "ms-settings:easeofaccess-display", "text size|accessibility|ease of access"),
    ("Color filters", "ms-settings:easeofaccess-colorfilter", "color filter|color filters|grayscale|black and white|color blind"),
    ("Contrast", "ms-settings:easeofaccess-highcontrast", "contrast|high contrast|contrast themes"),
    ("Narrator", "ms-settings:easeofaccess-narrator", "narrator|screen reader"),
    ("Speech", "ms-settings:speech", "speech|voice"),
    ("Game mode", "ms-settings:gaming-gamemode", "game mode|gaming|gaming mode|game"),
    ("Game Bar", "ms-settings:gaming-gamebar", "game bar|xbox game bar"),
    ("Multitasking", "ms-settings:multitasking", "multitasking|snap|snap windows"),
    ("Recovery", "ms-settings:recovery", "recovery|reset|factory reset"),
    ("Troubleshooting", "ms-settings:troubleshoot", "troubleshoot|troubleshooting|troubleshooter"),
    ("Activation", "ms-settings:activation", "activation|license|product key"),
    ("Location", "ms-settings:privacy-location", "location|location services|gps"),
    ("Projecting", "ms-settings:project", "projecting|projection"),
    ("Remote desktop", "ms-settings:remotedesktop", "remote desktop|remote access"),
    ("Clipboard", "ms-settings:clipboard", "clipboard"),
    ("Graphics", "ms-settings:display-advancedgraphics", "graphics|graphics card|gpu"),
    ("Volume mixer", "ms-settings:apps-volume", "volume mixer|app volume"),
    ("Proxy", "ms-settings:network-proxy", "proxy"),
    ("Data usage", "ms-settings:datausage", "data usage|data"),
    ("Start", "ms-settings:personalization-start", "start|start menu"),
    ("Phone Link", "ms-settings:mobile-devices", "phone|mobile|phone link|mobile devices"),
    ("Optional features", "ms-settings:optionalfeatures", "optional features|features"),
    ("Encryption", "ms-settings:deviceencryption", "encryption|device encryption|bitlocker"),
    ("USB", "ms-settings:usb", "usb"),
];

/// These can only be switched in the settings.
const SWITCHED_THERE: [&str; 14] = [
    "Night light", "Airplane mode", "Hotspot", "Battery saver", "Do not disturb", "Notifications", "Location", "Game mode", "Color filters", "Contrast",
    "Narrator", "Remote desktop", "VPN", "Alarms",
];

impl More {
    /// The model can make names and numbers up. `heard`: the words of the sentence.
    pub fn was_said(&self, heard: &[&str]) -> bool {
        let all = |text: &str| crate::voice_match::words(text).iter().all(|word| heard.contains(&word.as_str()));
        let any = |some: &[&str]| heard.iter().any(|word| some.contains(word));
        let one_of = |some: &[u32]| {
            let numbers: Vec<u32> = (0..heard.len()).flat_map(|i| [heard.get(i..i + 1), heard.get(i..i + 2)]).flatten().filter_map(number).collect();
            numbers.is_empty() || some.iter().any(|n| numbers.contains(n))
        };
        // Whatever unit it was said in.
        let long = |seconds: u32| one_of(&[seconds, seconds / 60, seconds / 3600, seconds % 3600 / 60, seconds % 60]);
        match self {
            Self::Task { title, when } => all(title) && match when {
                When::Never | When::NotSaid => true,
                When::In(seconds) => long(*seconds),
                When::At { minute, .. } | When::Next { minute } | When::On { minute, .. } => one_of(&[minute / 60, (minute / 60 + 11) % 12 + 1, minute % 60]),
            },
            Self::FindHere(words) => all(words) && any(&["find", "search", "look", "looking", "where", "wheres", "say", "says", "mention", "mentions", "anything", "anywhere", "highlight", "take", "scan"]),
            // "Good night" is not only said to the computer.
            Self::Sleep | Self::ShutDown | Self::Restart => {
                any(&["computer", "pc", "laptop", "machine", "system", "windows", "sleep", "power", "restart", "reboot"])
            }
            Self::Keys(shortcut) => NEEDS.iter().find(|(shown, _)| *shown == shortcut.shown).is_none_or(|(_, some)| any(some)),
            Self::Timer(Some(seconds)) => long(*seconds),
            Self::Skip(seconds) => seconds.unsigned_abs() == 10 && one_of(&[10]) || long(seconds.unsigned_abs()),
            // The model knows no languages, only "translate this page".
            Self::Daily(crate::voice_daily::Daily::Translate(Some(language))) => {
                let named = crate::voice_translate::named(heard);
                named.is_empty() || named.contains(language)
            }
            _ => true,
        }
    }
}

/// The model takes these for whatever is a little like them, so one of the words has to be there.
const NEEDS: [(&str, &[&str]); 6] = [
    ("Bold", &["bold", "thick", "thicker"]),
    ("Live captions", &["caption", "captions", "subtitles", "hear", "hearing", "say", "saying"]),
    ("Link copied", &["link", "address", "url"]),
    ("Pick an area to copy", &["area", "part", "region", "corner", "piece", "section", "select", "crop", "clip", "bit", "just", "only"]),
    ("Link", &["insert", "add", "put", "make", "turn", "hyperlink", "text"]),
    ("Word deleted", &["word"]),
];

/// The one that the pill calls `shown`.
pub fn shortcut_called(shown: &str) -> Option<&'static Shortcut> {
    SHORTCUTS.iter().find(|shortcut| shortcut.shown == shown)
}

/// "play|start this? video": one word out of each part, those with a ? may be missing.
fn fits(pattern: &[&str], words: &[&str]) -> bool {
    let Some((part, rest)) = pattern.split_first() else { return words.is_empty() };
    let (part, may_miss) = part.strip_suffix('?').map_or((*part, false), |part| (part, true));
    let is_there = words.first().is_some_and(|word| part.split('|').any(|one| one == *word));
    (is_there && fits(rest, &words[1..])) || (may_miss && fits(rest, words))
}

pub(crate) fn says(patterns: &[&str], words: &[&str]) -> bool {
    patterns.iter().any(|pattern| fits(&pattern.split(' ').collect::<Vec<_>>(), words))
}

/// `heard` is the sentence as it was heard, `all` its words, politeness already gone.
pub fn understand(heard: &str, all: &[&str]) -> Option<Command> {
    let plain: Vec<&str> = all.iter().copied().filter(|word| !FILLER.contains(word)).collect();
    // One word for what the speech model writes in several ways.
    let joined = [("to do list", "to-do-list"), ("todo list", "to-do-list"), ("task list", "task-list"), ("tasks list", "task-list"), ("fullscreen", "full screen")]
        .iter()
        .fold(format!(" {} ", plain.join(" ")), |text, (from, to)| text.replace(&format!(" {from} "), &format!(" {to} ")));
    let words: Vec<&str> = joined.split_whitespace().collect();
    if let ["go" | "switch" | "jump", "to", "tab", n] | ["go" | "switch" | "jump", "to", "tab", "number", n] = words[..] {
        return number(&[n]).map(|n| Command::Press { name: "tab".into(), how: Click::Left, nth: Some(n as u8) });
    }
    if let ["go" | "switch" | "jump", "to", nth, "tab"] = words[..] {
        return ordinal(nth).map(|nth| Command::Press { name: "tab".into(), how: Click::Left, nth: Some(nth) });
    }
    if says(&["make this? window bigger|larger|big|huge", "make this? window as big|large as possible", "make|let this? window fill everything|whole|entire? screen?"], &words) {
        return Some(Command::Window(WindowAct::Maximize));
    }
    if let Some(daily) = crate::voice_daily::hear(heard, all, &words) {
        return Some(daily);
    }
    PLAIN
        .iter()
        .find(|(_, patterns)| says(patterns, &words))
        .map(|(more, _)| more.clone())
        .or_else(|| SHORTCUTS.iter().find(|s| says(s.says, &words)).map(More::Keys))
        .or_else(|| settings(&words))
        .or_else(|| skip(&words))
        .or_else(|| speed(&words))
        .or_else(|| timer(&words))
        .or_else(|| crate::voice_daily::alarm(all))
        .or_else(|| find_here(&words))
        .or_else(|| task(heard, all))
        .or_else(|| erase(&words))
        .map(Command::More)
        .or_else(|| play(&words))
        .or_else(|| ask_the_web(&words))
}

/// "Play lofi beats on YouTube", "play some jazz". It is looked for where it was said, else in Spotify.
fn play(words: &[&str]) -> Option<Command> {
    let ["play", rest @ ..] = words else { return None };
    let (what, on_youtube, named) = match rest {
        [what @ .., "on" | "in" | "from", "youtube"] | [what @ .., "on" | "in" | "from", "you", "tube"] => (what, true, true),
        [what @ .., "on" | "in" | "from", "spotify"] => (what, false, true),
        what => (what, false, false),
    };
    let (what, is_music) = match what {
        ["some" | "song" | "songs" | "album" | "artist" | "playlist", "by" | "from" | "called", what @ ..] => (what, true),
        ["music" | "songs" | "something", "by" | "from" | "like", what @ ..] => (what, true),
        ["some" | "song" | "album" | "artist" | "playlist", what @ ..] => (what, true),
        what => (what, what.iter().skip(1).any(|word| *word == "by") || what.last().is_some_and(|word| ["songs", "playlist", "album"].contains(word))),
    };
    // "Play some music" goes on with what there is, "play this video" is the one on the page.
    const NOTHING_NEW: [&str; 14] = ["music", "song", "songs", "video", "this", "that", "it", "something", "one", "next", "last", "previous", "more", "game"];
    let is_new = (1..=8).contains(&what.len()) && !NOTHING_NEW.contains(&what[0]);
    // "Play Shape of You", but not "Play with the dog"
    let is_title = what.len() >= 2 && ordinal(what[0]).is_none() && !["with", "around", "along", "outside", "together", "hide", "chess", "cards", "cricket", "football", "games", "at", "in", "on", "for"].contains(&what[0]) && !what.iter().any(|word| ["game", "games"].contains(word));
    (is_new && (named || is_music || is_title)).then(|| {
        let words = what.join(" ");
        if on_youtube {
            let address = "https://www.youtube.com/results?search_query=".to_owned() + &encode(&words, "+");
            Command::Web { app: None, to: To::Page(address) }
        } else {
            Command::SearchIn { app: "Spotify".into(), words }
        }
    })
}

/// What a search engine answers at once. Not if it is about something on the screen.
fn ask_the_web(words: &[&str]) -> Option<Command> {
    // "Divide 14 by 6", in the order that `voice_answer` reads.
    if let [verb @ ("divide" | "divides" | "multiply" | "subtract" | "add"), rest @ ..] = words {
        let at = rest.iter().position(|word| ["by", "with", "from", "and", "to", "plus"].contains(word))?;
        let (a, b) = (&rest[..at], &rest[at + 1..]);
        number(a).and(number(b))?;
        let (a, b) = (a.join(" "), b.join(" "));
        let sum = match (*verb, rest[at]) {
            ("divide" | "divides", "by") => format!("{a} divided by {b}"),
            ("multiply", "by" | "with" | "and") => format!("{a} times {b}"),
            ("subtract", "from") => format!("{b} minus {a}"),
            ("add", "and" | "to" | "plus" | "with") => format!("{a} plus {b}"),
            _ => return None,
        };
        return Some(Command::Web { app: None, to: To::Words(sum) });
    }
    const HERE: [&str; 21] = [
        "this", "that", "it", "these", "them", "page", "file", "files", "document", "video", "image", "picture", "email", "article", "text", "website", "you", "he", "she", "him", "her",
    ];
    let asks = match words {
        ["convert" | "translate" | "calculate", _, _, ..] | ["define", _, ..] => true,
        ["how", "do" | "would", "you", "spell" | "pronounce" | "say", ..] => words.len() > 4,
        ["how", "many", _, "in" | "until" | "till" | "are", ..] => words.len() > 4,
        ["whats" | "what", rest @ ..] => {
            let rest = if let ["is", rest @ ..] = rest { rest } else { rest };
            matches!(rest, ["capital" | "population" | "meaning" | "definition" | "currency", "of", _, ..] | [_, "times" | "plus" | "minus" | "percent", ..] | [_, "divided", "by", ..])
        }
        ["flip" | "toss", "coin"] | ["roll", "dice" | "die"] | ["start" | "open", "stopwatch"] => true,
        _ => false,
    };
    // "How do you spell" is asked with a "you" that means nobody.
    let about = if let ["how", "do" | "would", "you", _, about @ ..] = words { about } else { words };
    (asks && words.len() <= 12 && !about.iter().any(|word| HERE.contains(word))).then(|| Command::Web { app: None, to: To::Words(words.join(" ")) })
}

fn settings(words: &[&str]) -> Option<More> {
    let page = |name: &[&str]| PAGES.iter().find(|(.., names)| names.split('|').any(|one| one == name.join(" ")));
    let (name, switch) = match words {
        ["turn" | "switch", "on" | "off", name @ ..] | ["turn" | "switch", name @ .., "on" | "off"] | ["enable" | "disable" | "activate", name @ ..] => (name, true),
        ["change", name @ .., "settings" | "setting"] | ["change", name @ ..] => (name, false),
        ["set" | "add" | "create" | "show" | "open" | "check" | "make", rest @ ..] if matches!(rest, ["alarm" | "alarms", ..]) => (&rest[..1], true),
        ["check", "for", name @ ..] if name.last() == Some(&"updates") => (name, false),
        ["open" | "show", name @ .., "settings" | "setting"] | ["go", "to", name @ .., "settings" | "setting"] => (name, false),
        _ => return None,
    };
    let (shown, address, _) = page(name)?;
    // "Change the volume" and "change the time" are not about a page, "change my wallpaper" is.
    let may_change = words[0] != "change" || words.last().is_some_and(|w| w.starts_with("setting")) || ["Background", "Default apps", "Language", "Lock screen", "Sign-in", "Volume mixer"].contains(shown);
    ((!switch || SWITCHED_THERE.contains(shown)) && may_change).then_some(More::Settings(shown, address))
}

/// Seconds. "Ten minutes", "one hour and thirty minutes", "half hour".
pub(crate) fn duration(words: &[&str]) -> Option<u32> {
    if let ["half", "hour"] | ["half", "of", "hour"] = words {
        return Some(1800);
    }
    if let ["half", "minute"] | ["half", "of", "minute"] = words {
        return Some(30);
    }
    if let [first @ .., "and", "half"] = words {
        let unit = if first.last()?.starts_with("hour") { 1800 } else { 30 };
        return duration(first).map(|seconds| seconds + unit);
    }
    let at = words.iter().position(|w| ["second", "seconds", "minute", "minutes", "hour", "hours"].contains(w))?;
    let unit = match words[at].as_bytes()[0] {
        b's' => 1,
        b'm' => 60,
        _ => 3600,
    };
    let count = match &words[..at] {
        // "An hour"
        [] | ["one"] => 1,
        ["couple"] | ["couple", "of"] => 2,
        said => number(said)?,
    };
    let rest = match &words[at + 1..] {
        [] => 0,
        ["and", rest @ ..] | rest => duration(rest).filter(|rest| *rest < unit)?,
    };
    count.checked_mul(unit)?.checked_add(rest).filter(|all| (1..100 * 3600).contains(all))
}

fn skip(words: &[&str]) -> Option<More> {
    let (back, long) = match words {
        ["skip" | "go" | "jump" | "move" | "fast" | "seek", "ahead" | "forward" | "forwards", long @ ..] => (false, long),
        ["skip" | "jump" | "go", long @ .., "ahead" | "forward" | "forwards"] => (false, long),
        ["skip" | "go" | "jump" | "move" | "seek", "back" | "backward" | "backwards", long @ ..] => (true, long),
        ["skip" | "jump" | "go", long @ .., "back" | "backward" | "backwards"] => (true, long),
        ["skip", long @ ..] => (false, long),
        ["rewind", "video" | "it" | "this" | "song", long @ ..] | ["rewind", long @ ..] => (true, long),
        _ => return None,
    };
    let long = if let ["by", long @ ..] = long { long } else { long };
    let long = if let [long @ .., "in", "video"] = long { long } else { long };
    let seconds = duration(long)? as i32;
    Some(More::Skip(if back { -seconds } else { seconds }))
}

fn speed(words: &[&str]) -> Option<More> {
    const AROUND: [&str; 22] = [
        "set", "change", "put", "make", "play", "playing", "watch", "video", "it", "this", "playback", "back", "to", "at", "in", "on", "speed", "of", "times",
        "song", "x", "go",
    ];
    // "How fast" and "at speed" say nothing about how much.
    if !words.contains(&"speed") {
        return None;
    }
    let said: Vec<&str> = words.iter().copied().filter(|word| !AROUND.contains(word)).collect();
    Some(More::Speed(Speed::To(match said[..] {
        ["normal" | "regular" | "one" | "1" | "1x" | "original"] => 4,
        ["double" | "twice" | "two" | "2" | "2x"] => 8,
        ["half"] => 2,
        ["1", "25" | "25x"] | ["one", "point", "two", "five"] => 5,
        ["1", "5" | "5x"] | ["one", "point", "five"] | ["one", "and", "half"] => 6,
        ["1", "75" | "75x"] | ["one", "point", "seven", "five"] => 7,
        ["up" | "faster"] => return Some(More::Speed(Speed::Faster)),
        ["down" | "slower"] => return Some(More::Speed(Speed::Slower)),
        _ => return None,
    })))
}

/// "Backspace ten characters", "remove the last five words", "press backspace 20 times".
fn erase(words: &[&str]) -> Option<More> {
    const MOST: u32 = 100;
    let (presses, rest) = match words {
        ["backspace", rest @ ..] | ["press" | "hit" | "do", "backspace", rest @ ..] => (true, rest),
        ["delete" | "remove" | "erase" | "clear", rest @ ..] => (false, rest),
        _ => return None,
    };
    let rest = if let ["last" | "previous" | "for", rest @ ..] = rest { rest } else { rest };
    let (said, unit) = match rest {
        [] if presses => return Some(More::Erase { words: false, times: 1 }),
        [said @ .., unit] => (said, *unit),
        [] => return None,
    };
    let by_word = match unit {
        "word" | "words" => true,
        "character" | "characters" | "letter" | "letters" => false,
        "time" | "times" if presses => false,
        _ => return None,
    };
    let times = match said {
        // "Delete this word" is another one.
        [] => return None,
        ["to" | "too"] => 2,
        ["for"] => 4,
        ["few" | "couple"] | ["couple", "of"] => 3,
        said => number(said).filter(|n| (1..=MOST).contains(n))?,
    };
    Some(More::Erase { words: by_word, times: times as u8 })
}

/// How long a focus session is when that is not said.
const FOCUS: u32 = 25 * 60;

fn timer(words: &[&str]) -> Option<More> {
    let words = if let ["set" | "start" | "create" | "begin" | "make" | "put" | "give" | "need", rest @ ..] = words { rest } else { words };
    let words = if let ["on" | "new", rest @ ..] = words { rest } else { words };
    match words {
        ["timer" | "countdown"] => Some(More::Timer(None)),
        ["timer" | "countdown", "for" | "of" | "to", long @ ..] | ["timer" | "countdown", long @ ..] | [long @ .., "timer" | "countdown"] if duration(long).is_some() => {
            Some(More::Timer(duration(long)))
        }
        ["focus", "session" | "timer" | "time" | "mode"] => Some(More::Timer(Some(FOCUS))),
        ["focus", "session" | "timer" | "time" | "mode", "for" | "of", long @ ..] | ["focus", "for", long @ ..] | [long @ .., "focus", "session" | "timer"] => {
            duration(long).map(|long| More::Timer(Some(long)))
        }
        _ => None,
    }
}

/// About the files that the island shows, without the filler: "open it", "click on show in folder", "open the second one".
pub fn found(words: &[&str]) -> Option<More> {
    let words = match words {
        ["click" | "press" | "tap" | "hit", "on", rest @ ..] | ["click" | "press" | "tap" | "hit", rest @ ..] => rest,
        words => words,
    };
    let is_file = |word: &str| ["it", "this", "that", "one", "file", "folder", "document", "result"].contains(&word);
    let nth = |word: &str| ordinal(word).filter(|n| *n > 0);
    Some(match words {
        ["open"] | ["open", "this" | "that", "one" | "file"] => More::Found(FileAct::Open, 0),
        ["show" | "open", "in", "folder"] | ["show" | "open", _, "in", "folder"] => More::Found(FileAct::Show, 0),
        ["open", what] if is_file(what) => More::Found(FileAct::Open, 0),
        ["copy"] => More::Found(FileAct::Copy, 0),
        ["copy", what] if is_file(what) => More::Found(FileAct::Copy, 0),
        ["open" | "choose" | "pick", which, what] if is_file(what) => More::Found(FileAct::Open, nth(which)?),
        ["open", which] | [which, "one"] => More::Found(FileAct::Open, nth(which)?),
        _ => return None,
    })
}

fn find_here(words: &[&str]) -> Option<More> {
    let page = |word: &&str| ["page", "document", "article", "pdf"].contains(word);
    let what = match words {
        ["find" | "search", what @ .., "on" | "in", "this", place] if page(place) => what,
        ["find" | "search", what @ .., "on" | "in", place] if page(place) => what,
        ["search", "this", place, "for", what @ ..] | ["search" | "find", "on" | "in", "this", place, what @ ..] if page(place) => what,
        ["search", place, "for", what @ ..] if page(place) => what,
        _ => return None,
    };
    let what = if let ["for", what @ ..] = what { what } else { what };
    let what = if let ["anything" | "something", "about", what @ ..] = what { what } else { what };
    let what = if let ["word" | "words" | "text", what @ ..] = what { what } else { what };
    (1..=6).contains(&what.len()).then(|| More::FindHere(what.join(" ")))
}

/// A longer one was hardly meant for the list.
const LONGEST_TITLE: usize = 14;

fn task(heard: &str, all: &[&str]) -> Option<More> {
    let (title, when) = match all {
        ["remind", "me", rest @ ..] | ["set" | "create" | "add" | "make", "a" | "new", "reminder", rest @ ..] => match rest {
            ["to" | "about" | "that" | "for", rest @ ..] if !matches!(rest, ["later" | "tomorrow"]) => match at_end(rest) {
                (title, When::Never) => (title, When::NotSaid),
                found => found,
            },
            // "In twenty minutes to check the oven"
            _ => (2..rest.len()).rev().chain(1..2).find_map(|n| match (time(rest.get(..n)?), &rest[n..]) {
                (Some(when), ["to" | "about" | "that", title @ ..]) => Some((title, when)),
                _ => None,
            })?,
        },
        ["add" | "put", rest @ ..] if ends_with_list(rest).is_some() => (ends_with_list(rest)?, When::Never),
        ["add" | "create" | "make" | "new", rest @ ..] => {
            let rest = if let ["a" | "an" | "the", rest @ ..] = rest { rest } else { rest };
            let rest = if let ["new", rest @ ..] = rest { rest } else { rest };
            let ["task" | "todo", rest @ ..] = rest else { return None };
            at_end(if let ["to" | "called" | "for" | "named" | "saying", rest @ ..] = rest { rest } else { rest })
        }
        _ => return None,
    };
    (1..=LONGEST_TITLE).contains(&title.len()).then(|| More::Task { title: as_said(heard, title), when })
}

/// "Milk to my to do list"
fn ends_with_list<'a, 'b>(words: &'a [&'b str]) -> Option<&'a [&'b str]> {
    let rest = match words {
        [rest @ .., "to", "do", "list"] | [rest @ .., "todo" | "task" | "tasks", "list"] | [rest @ .., "tasks" | "reminders" | "todos"] => rest,
        _ => return None,
    };
    match rest {
        [rest @ .., "to" | "on" | "in", "my" | "the" | "our"] | [rest @ .., "to" | "on"] => Some(rest),
        _ => None,
    }
}

/// "Call mom tomorrow at six"
pub(crate) fn at_end<'a, 'b>(words: &'a [&'b str]) -> (&'a [&'b str], When) {
    (1..words.len()).find_map(|n| Some((&words[..n], time(&words[n..])?))).unwrap_or((words, When::Never))
}

pub(crate) fn time(words: &[&str]) -> Option<When> {
    let at = |minute, tomorrow| Some(When::At { minute, tomorrow });
    const DAYS: [&str; 7] = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
    let weekday = |word: &str| DAYS.iter().position(|day| *day == word).map(|day| day as u32);
    let on = match words {
        ["on", "next" | "this", day, rest @ ..] | ["on" | "for" | "next" | "this", day, rest @ ..] | [rest @ .., "on", day] => weekday(day).zip(Some(rest)),
        _ => None,
    };
    let on = on.or_else(|| words.split_first().and_then(|(day, rest)| weekday(day).zip(Some(rest))));
    if let Some((day, rest)) = on {
        let minute = match rest {
            [] | ["morning"] => 9 * 60,
            ["afternoon"] => 15 * 60,
            ["evening" | "night"] => 19 * 60,
            rest => match time(rest)? {
                When::At { minute, .. } => minute,
                When::Next { minute } if minute < 7 * 60 => minute + 12 * 60,
                When::Next { minute } => minute,
                _ => return None,
            },
        };
        return Some(When::On { day, minute });
    }
    Some(match words {
        ["in", "a" | "an", long @ ..] | ["in", long @ ..] => {
            let long: Vec<&str> = long.iter().copied().filter(|word| !FILLER.contains(word)).collect();
            When::In(duration(&long)?)
        }
        ["tonight"] => return at(20 * 60, false),
        ["at", "noon"] => return at(12 * 60, false),
        ["at", "midnight"] => return at(0, true),
        ["this", "evening"] => return at(18 * 60, false),
        ["this", "afternoon"] => return at(15 * 60, false),
        ["tomorrow"] | ["tomorrow", "morning"] => return at(9 * 60, true),
        ["tomorrow", "afternoon"] => return at(15 * 60, true),
        ["tomorrow", "evening" | "night"] => return at(19 * 60, true),
        ["tomorrow", rest @ ..] | [rest @ .., "tomorrow"] => match time(rest)? {
            When::At { minute, .. } => return at(minute, true),
            // Nobody means six in the morning without saying so.
            When::Next { minute } => return at(if minute < 7 * 60 { minute + 12 * 60 } else { minute }, true),
            _ => return None,
        },
        ["tonight" | "today", rest @ ..] | [rest @ .., "tonight" | "today"] => match (time(rest)?, words.contains(&"tonight")) {
            (When::Next { minute }, true) => return at(minute % (12 * 60) + 12 * 60, false),
            (found, _) => found,
        },
        ["at", rest @ ..] => clock(rest, false)?,
        rest => clock(rest, true)?,
    })
}

/// "Six", "6 30", "six pm", "half past six". `alone`: without "at" it has to say more than a number.
fn clock(words: &[&str], alone: bool) -> Option<When> {
    let (words, half) = match words {
        [rest @ .., "am"] | [rest @ .., "a", "m"] | [rest @ .., "in", "the", "morning"] => (rest, Some(0)),
        [rest @ .., "pm"] | [rest @ .., "p", "m"] | [rest @ .., "in", "the", "afternoon" | "evening"] | [rest @ .., "at", "night"] => (rest, Some(12)),
        [rest @ .., "oclock"] => (rest, None),
        _ if alone => return None,
        rest => (rest, None),
    };
    let short = |word: &str| -> Option<(u32, Option<u32>)> {
        // "6pm"
        let digits = word.trim_end_matches(['a', 'p', 'm']);
        let half = match &word[digits.len()..] {
            "" => None,
            "am" => Some(0),
            "pm" => Some(12),
            _ => return None,
        };
        Some((number(&[digits])?, half))
    };
    let (hour, minute, half) = match words {
        [hour] => {
            let (hour, said) = short(hour)?;
            (hour, 0, half.or(said))
        }
        ["half", "past", hour] => (number(&[hour])?, 30, half),
        ["quarter", "past", hour] => (number(&[hour])?, 15, half),
        ["quarter", "to", hour] => ((number(&[hour])? + 11) % 12, 45, half),
        [hour, rest @ ..] => {
            let last = rest.len() - 1;
            let (end, said) = if rest[last].starts_with(|c: char| c.is_ascii_digit()) { short(rest[last]).map(|(_, said)| (rest[last].trim_end_matches(['a', 'p', 'm']), said))? } else { (rest[last], None) };
            let minutes = [&rest[..last], &[end]].concat();
            let minutes = if let ["oh" | "o", one] = minutes[..] { number(&[one])? } else { number(&minutes)? };
            (number(&[hour])?, minutes, half.or(said))
        }
        [] => return None,
    };
    if hour > 23 || minute > 59 || (half.is_some() && hour > 12) {
        return None;
    }
    Some(match half {
        Some(half) => When::At { minute: (hour % 12 + half) * 60 + minute, tomorrow: false },
        None if hour > 12 || hour == 0 => When::At { minute: hour * 60 + minute, tomorrow: false },
        None => When::Next { minute: hour % 12 * 60 + minute },
    })
}

/// When it is due, from now and the minute of the day that is. All in milliseconds since 1970.
/// shortcut: an hour off across the change to summer time, ask Windows for the date if that is missed
pub fn due(when: When, now: i64, minute_now: u32, today: u32) -> Option<i64> {
    const DAY: u32 = 24 * 60;
    let started = now - now.rem_euclid(60_000);
    let ahead = |minute: u32, days: u32| Some(started + i64::from(minute + days * DAY).saturating_sub(i64::from(minute_now)) * 60_000);
    match when {
        When::Never | When::NotSaid => None,
        When::In(seconds) => Some(now + i64::from(seconds) * 1000),
        When::At { minute, tomorrow } => ahead(minute, u32::from(tomorrow || minute <= minute_now)),
        When::On { day, minute } => {
            let days = (day + 7 - today) % 7;
            ahead(minute, if days == 0 && minute <= minute_now { 7 } else { days })
        }
        When::Next { minute } => {
            let next = [minute, minute + DAY / 2, minute + DAY].into_iter().find(|minute| *minute > minute_now)?;
            ahead(next, 0)
        }
    }
}

/// The same words with their capitals and apostrophes, and a capital in front.
pub(crate) fn as_said(heard: &str, title: &[&str]) -> String {
    let said: Vec<&str> = heard.split_whitespace().map(|word| word.trim_matches(|c: char| !c.is_alphanumeric())).collect();
    let short = squeeze(&title.concat());
    let whole = (0..said.len())
        .flat_map(|from| (from + 1..=said.len()).map(move |to| (from, to)))
        .find(|(from, to)| squeeze(&said[*from..*to].concat()) == short)
        .map(|(from, to)| said[from..to].join(" "))
        .unwrap_or_else(|| title.join(" "));
    let mut letters = whole.chars();
    letters.next().map(|first| first.to_uppercase().chain(letters).collect()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice_match::{understand_all, Waiting};
    use More::*;

    fn hear(text: &str) -> Vec<Command> {
        let apps = ["Spotify", "Google Chrome", "Settings", "Notepad", "Clock"].map(String::from);
        understand_all(text, &apps, Waiting::Nothing)
    }

    fn keys(shown: &str) -> More {
        Keys(SHORTCUTS.iter().find(|s| s.shown == shown).unwrap_or_else(|| panic!("{shown}")))
    }

    fn check(sentences: Vec<(&str, More)>) {
        let wrong: Vec<String> = sentences
            .into_iter()
            .filter(|(text, more)| hear(text) != [Command::More(more.clone())])
            .map(|(text, _)| format!("{text}: {:?}", hear(text)))
            .collect();
        assert!(wrong.is_empty(), "{wrong:#?}");
    }

    #[test]
    fn the_video() {
        check(vec![
            ("Skip forward ten seconds.", Skip(10)),
            ("Skip ten seconds", Skip(10)),
            ("Go back thirty seconds", Skip(-30)),
            ("Skip ahead 2 minutes", Skip(120)),
            ("Jump back a minute", Skip(-60)),
            ("Skip back 5 seconds", Skip(-5)),
            ("Rewind a bit", Skip(-10)),
            ("Rewind the video by 20 seconds", Skip(-20)),
            ("Fast forward", Skip(10)),
            ("Restart the video", FromStart),
            ("Play it from the beginning", FromStart),
            ("Start this video over", FromStart),
            ("Turn on captions", Captions),
            ("Turn off subtitles", Captions),
            ("Turn the subtitles off", Captions),
            ("Play it at double speed", Speed(super::Speed::To(8))),
            ("Set the speed to 1.5", Speed(super::Speed::To(6))),
            ("Back to normal speed", Speed(super::Speed::To(4))),
            ("Slow the video down", Speed(super::Speed::Slower)),
            ("Speed it up", Speed(super::Speed::Faster)),
            ("Make the video full screen", FullScreen { on: true }),
            ("Exit full screen", FullScreen { on: false }),
            ("Get out of fullscreen", FullScreen { on: false }),
            ("What song is this", Song),
            ("What's this song called", Song),
        ]);
    }

    #[test]
    fn windows_the_browser_and_writing() {
        check(vec![
            ("Move this window to the left", Snap { left: true }),
            ("Snap this to the right side", Snap { left: false }),
            ("Show the desktop", keys("Desktop")),
            ("Minimize everything", keys("Desktop")),
            ("Switch to the last app", keys("Last app")),
            ("Show all open windows", keys("Open windows")),
            ("Move this to my other monitor", keys("Moved to the other screen")),
            ("Open a new desktop", keys("New desktop")),
            ("Zoom in", keys("Zoomed in")),
            ("Make the text bigger", keys("Zoomed in")),
            ("Zoom out a little", keys("Zoomed out")),
            ("Reset the zoom", keys("Normal size")),
            ("Bookmark this page", keys("Bookmark")),
            ("Add this to my bookmarks", keys("Bookmark")),
            ("Open my browsing history", keys("History")),
            ("Open an incognito window", keys("Private window")),
            ("Print this page", keys("Print")),
            ("Open a new window", keys("New window")),
            ("Find the word price on this page", FindHere("price".into())),
            ("Search this page for refund policy", FindHere("refund policy".into())),
            ("New line", keys("New line")),
            ("New paragraph.", keys("New paragraph")),
            ("Delete the last word", keys("Word deleted")),
            ("Delete this line", keys("Line deleted")),
            ("Select the last line", keys("Last line selected")),
            ("Select this line", keys("Line selected")),
            ("Make this bold", keys("Bold")),
            ("Underline that", keys("Underline")),
            ("Go to the end of the line", keys("End of the line")),
            ("Find and replace", keys("Find and replace")),
            ("What's the time right now", Time),
            ("What's the time currently?", Time),
            ("What's the temperature here?", Weather),
            ("Tell me today's weather", Weather),
            ("Close other tabs", CloseOtherTabs),
            ("Close others", CloseOtherTabs),
            ("Close everything", CloseAll),
            ("Close all windows", CloseAll),
            ("Close all the open apps.", CloseAll),
            ("Clear the search.", ClearSearch),
            ("Clear the search box", ClearSearch),
            ("Backspace 10 characters.", Erase { words: false, times: 10 }),
            ("Press backspace twenty times", Erase { words: false, times: 20 }),
            ("Backspace", Erase { words: false, times: 1 }),
            ("Remove last five words", Erase { words: true, times: 5 }),
            ("Delete the last to words", Erase { words: true, times: 2 }),
            ("Clear five words", Erase { words: true, times: 5 }),
            ("Jump ahead half a minute", Skip(30)),
            ("Close all the other tabs", CloseOtherTabs),
            ("Close every tab except this one", CloseOtherTabs),
            ("Get rid of all tabs but this one", CloseOtherTabs),
            ("Enable typing", Typing),
            ("I will talk and you will write it down", Typing),
            ("I'll talk and you write", Typing),
            ("Start dictation", Typing),
            ("Start typing.", Typing),
            ("Turn on typing mode", Typing),
            ("Type what I say", Typing),
            ("Write everything I say", Typing),
            ("Bring all my windows back", keys("Windows are back")),
            ("Close this desktop", keys("Desktop closed")),
            ("Open the start menu", keys("Start menu")),
            ("Open task manager", keys("Task Manager")),
            ("Open file explorer", keys("Files")),
            ("Open quick settings", keys("Quick settings")),
            ("Open the notification center", keys("Notification center")),
            ("Show the widgets", keys("Widgets")),
            ("Duplicate my screen", keys("Second screen")),
            ("Cast this to the TV", keys("Cast")),
            ("Switch the audio to my headphones", keys("Sound output")),
            ("Turn on live captions", keys("Live captions")),
            ("Turn on the magnifier", keys("Magnifier")),
            ("Close the magnifier", keys("Magnifier is off")),
            ("Show the on-screen keyboard", keys("Keyboard on screen")),
            ("Open the snipping tool", keys("Pick an area to copy")),
            ("Take a screenshot of an area", keys("Pick an area to copy")),
            ("Duplicate this tab", keys("Tab duplicated")),
            ("Copy the link", keys("Link copied")),
            ("Copy the address of this page", keys("Link copied")),
            ("Go to the home page", keys("Home page")),
            ("Show my bookmarks", keys("Bookmarks")),
            ("Hide the bookmarks bar", keys("Bookmarks bar")),
            ("Clear my browser cache", keys("Clear browsing data")),
            ("Clear my browsing history", keys("Clear browsing data")),
            ("Open developer tools", keys("Developer tools")),
            ("Hard refresh", keys("Loaded afresh")),
            ("Show all open tabs", keys("Search in tabs")),
            ("Next match", keys("Next match")),
            ("Previous match", keys("Previous match")),
            ("Next slide", keys("Next slide")),
            ("Go back to the previous slide", keys("Previous slide")),
            ("Start the presentation", keys("Slideshow")),
            ("Stop the slideshow", keys("Slideshow ended")),
            ("Turn on theater mode", keys("Wide view")),
            ("Put the video in the corner", keys("Small player")),
            ("Delete the next word", keys("Next word deleted")),
            ("Select this paragraph", keys("Paragraph selected")),
            ("Delete this paragraph", keys("Paragraph deleted")),
            ("Go to the start of the document", keys("Start of the text")),
            ("Go to the end of the text", keys("End of the text")),
            ("Select everything after this", keys("Selected to the end")),
            ("Select everything before the cursor", keys("Selected to the start")),
            ("Paste it without formatting", keys("Pasted as plain text")),
            ("Insert a link", keys("Link")),
            ("Increase the font size", keys("Bigger letters")),
            ("Make the font smaller", keys("Smaller letters")),
            ("Shuffle my playlist", Shuffle(true)),
            ("Turn on shuffle", Shuffle(true)),
            ("Turn shuffle off", Shuffle(false)),
            ("Repeat this song", Repeat(true)),
            ("Put this song on repeat", Repeat(true)),
            ("Loop this track", Repeat(true)),
            ("Stop repeating this song", Repeat(false)),
            ("Hide the island", HideIsland),
            ("Stop listening", StopListening),
            ("Open the clipboard history", keys("Clipboard history")),
            ("Start recording the screen", keys("Pick an area")),
        ]);
        let first = Command::Press { name: "tab".into(), how: Click::Left, nth: Some(1) };
        assert_eq!(hear("Go to the first tab"), [first]);
    }

    #[test]
    fn timer_questions_and_the_pc() {
        let page = |name: &str| PAGES.iter().find(|(shown, ..)| *shown == name).map(|(shown, address, _)| Settings(shown, address)).unwrap();
        check(vec![
            ("Set a timer for ten minutes", Timer(Some(600))),
            ("Start a 5 minute timer", Timer(Some(300))),
            ("Timer for half an hour", Timer(Some(1800))),
            ("Set a timer for one hour and thirty minutes", Timer(Some(5400))),
            ("Set a timer for an hour and a half", Timer(Some(5400))),
            ("Set a timer", Timer(None)),
            ("Start a focus session", Timer(Some(FOCUS))),
            ("Focus for 45 minutes", Timer(Some(2700))),
            ("Stop the timer", TimerDo("stop")),
            ("Pause the timer", TimerDo("pause")),
            ("What's on my to do list", Show("todos")),
            ("Show my tasks", Show("todos")),
            ("Read my notifications", Show("inbox")),
            ("Any new messages?", Show("inbox")),
            ("What's the weather like", Weather),
            ("How is the weather today", Weather),
            ("Will it rain tomorrow", Rain { tomorrow: true }),
            ("How much battery do I have left", Battery),
            ("What time is it?", Time),
            ("What's the date today", Date),
            ("What day is it", Date),
            ("Turn on dark mode", Dark(true)),
            ("Switch to light mode", Dark(false)),
            ("Turn off dark mode", Dark(false)),
            ("Open display settings", page("Display")),
            ("Open the sound settings", page("Sound")),
            ("Turn on night light", page("Night light")),
            ("Turn on do not disturb", page("Do not disturb")),
            ("Check for updates", page("Windows Update")),
            ("Change my wallpaper", page("Background")),
            ("Open WindAI settings", OwnSettings),
            ("Turn on location", page("Location")),
            ("Turn off notifications", page("Notifications")),
            ("Set an alarm for eight in the morning", More::Task { title: "Alarm".into(), when: When::At { minute: 480, tomorrow: false } }),
            ("Change my password", page("Sign-in")),
            ("Open graphics settings", page("Graphics")),
            ("Put the computer to sleep", Sleep),
            ("Shut down the computer", ShutDown),
            ("Turn off the computer", ShutDown),
            ("Restart my laptop", Restart),
        ]);
    }

    #[test]
    fn tasks_and_when() {
        let task = |title: &str, when| Task { title: title.into(), when };
        let at = |hour: u32, tomorrow| When::At { minute: hour * 60, tomorrow };
        check(vec![
            ("Remind me to call mom at six", task("Call mom", When::Next { minute: 360 })),
            ("Remind me to call Mom's doctor at 6:30 pm.", task("Call Mom's doctor", When::At { minute: 18 * 60 + 30, tomorrow: false })),
            ("Remind me in twenty minutes to check the oven", task("Check the oven", When::In(1200))),
            ("Remind me to check the oven in half an hour", task("Check the oven", When::In(1800))),
            ("Remind me at 9 tomorrow to pay the rent", task("Pay the rent", at(9, true))),
            ("Remind me to pay the rent tomorrow at 5", task("Pay the rent", at(17, true))),
            ("Remind me to lock the door tonight", task("Lock the door", at(20, false))),
            ("Remind me to pay rent on Friday", task("Pay rent", When::On { day: 5, minute: 540 })),
            ("Add milk to my to do list", task("Milk", When::Never)),
            ("Add buy bread and butter to my tasks", task("Buy bread and butter", When::Never)),
            ("Add a task to water the plants", task("Water the plants", When::Never)),
            ("New task call the bank at 10 am", task("Call the bank", at(10, false))),
        ]);
    }

    #[test]
    fn music_by_name_and_questions() {
        let spotify = |words: &str| Command::SearchIn { app: "Spotify".into(), words: words.into() };
        let web = |words: &str| Command::Web { app: None, to: To::Words(words.into()) };
        let youtube = Command::Web { app: None, to: To::Page("https://www.youtube.com/results?search_query=lofi+beats".into()) };
        for (text, step) in [
            ("Play lofi beats on YouTube", youtube),
            ("Play Arijit Singh on Spotify", spotify("arijit singh")),
            ("Play some jazz", spotify("jazz")),
            ("Play Shape of You by Ed Sheeran", spotify("shape of you by ed sheeran")),
            ("Play the song Yellow", spotify("yellow")),
            ("Convert five dollars to euros", web("convert five dollars to euros")),
            ("Translate good morning into Spanish", web("translate good morning into spanish")),
            ("How do you spell necessary", web("how do you spell necessary")),
            ("How many days until Diwali", web("how many days until diwali")),
            ("What's the capital of France", web("whats capital of france")),
        ] {
            assert_eq!(hear(text), [step], "{text}");
        }
        for text in ["Convert this file to PDF", "Play with the dog", "Play a game with me", "What is your plan", "How many of them are in there"] {
            assert_eq!(hear(text), [], "{text}");
        }
    }

    /// The command model answers in these words, so each of them has to mean something here.
    #[test]
    fn what_the_model_learns_to_say() {
        let wishes = include_str!("../../training/wishes.txt");
        let samples = [("{long}", "ten minutes"), ("{skip}", "ten seconds"), ("{when}", "at six"), ("{todo}", "call mom"), ("{music}", "jazz"), ("{words}", "refund"), ("{page}", "display")];
        for line in wishes.lines().filter(|line| !line.starts_with('#') && !line.is_empty()) {
            let say = samples.iter().fold(line.split_once(" = ").unwrap().0.to_string(), |say, (slot, sample)| say.replace(slot, sample));
            assert!(matches!(hear(&say)[..], [Command::More(_) | Command::SearchIn { .. }]), "{say}: {:?}", hear(&say));
        }
    }

    #[test]
    fn about_the_files_that_were_found() {
        for (said, right) in [
            ("open", Some((FileAct::Open, 0))),
            ("open it", Some((FileAct::Open, 0))),
            ("click on open", Some((FileAct::Open, 0))),
            ("open second one", Some((FileAct::Open, 2))),
            ("open third file", Some((FileAct::Open, 3))),
            ("click on show in folder", Some((FileAct::Show, 0))),
            ("show it in folder", Some((FileAct::Show, 0))),
            ("copy it", Some((FileAct::Copy, 0))),
            ("open spotify", None),
            ("open new tab", None),
            ("click on save", None),
            ("one", None),
        ] {
            let words: Vec<&str> = said.split(' ').collect();
            assert_eq!(found(&words), right.map(|(what, nth)| More::Found(what, nth)), "{said}");
        }
    }

    /// What it learned for them has to get through.
    #[test]
    fn the_needed_words_are_in_the_training() {
        let wishes = include_str!("../../training/wishes.txt");
        for line in wishes.lines().filter(|line| line.contains(" = ") && !line.contains('{')) {
            let (say, others) = line.split_once(" = ").unwrap();
            let [Command::More(more)] = &hear(say)[..] else { continue };
            for other in others.split(" | ") {
                let words = crate::voice_match::words(other);
                assert!(more.was_said(&words.iter().map(String::as_str).collect::<Vec<_>>()), "{say}: {other}");
            }
        }
    }

    #[test]
    fn no_shortcut_is_in_the_way_of_another() {
        let mut shown: Vec<&str> = SHORTCUTS.iter().map(|s| s.shown).collect();
        shown.sort_unstable();
        let all = shown.len();
        shown.dedup();
        assert_eq!(shown.len(), all);
    }

    #[test]
    fn six_is_the_next_six() {
        const MINUTE: i64 = 60_000;
        // 12 seconds after 13:00
        let (now, one) = (1_000_000 * MINUTE + 12_000, 13 * 60);
        let in_minutes = |when| due(when, now, one, 3).map(|at| (at - 1_000_000 * MINUTE) / MINUTE);
        assert_eq!(in_minutes(When::Next { minute: 6 * 60 }), Some(5 * 60));
        assert_eq!(in_minutes(When::Next { minute: 0 }), Some(11 * 60));
        assert_eq!(in_minutes(When::Next { minute: 60 }), Some(12 * 60), "one o'clock was just now");
        assert_eq!(in_minutes(When::At { minute: 9 * 60, tomorrow: false }), Some(20 * 60), "nine has gone by");
        assert_eq!(in_minutes(When::At { minute: 15 * 60, tomorrow: true }), Some(26 * 60));
        assert_eq!(in_minutes(When::On { day: 5, minute: 60 }), Some(36 * 60));
        assert_eq!(in_minutes(When::On { day: 3, minute: 60 }), Some(156 * 60), "one in the morning has gone by");
        assert_eq!(due(When::In(90), now, one, 3), Some(now + 90_000));
        assert_eq!(due(When::NotSaid, now, one, 3), None);
    }

    #[test]
    fn with_other_steps() {
        assert_eq!(hear("Pause the music and set a timer for ten minutes").len(), 2);
        assert_eq!(hear("Zoom in and scroll down").len(), 2);
        assert_eq!(hear("Save this and shut down the computer").len(), 2);
    }

    #[test]
    fn talk_does_nothing() {
        for text in [
            "Remind me why we are friends", "That reminds me of him", "Do you think it will rain today", "I need more time", "Time flies",
            "What time is the meeting", "What day is the party", "He is in full screen", "We should restart the project", "Restart",
            "Skip lunch", "Skip the meeting", "Go back home", "I will be back in ten minutes", "Ten minutes", "Print is dead", "The battery died",
            "How much battery does the car have", "The weather is nice", "Shut up", "Turn off the oven", "Go to sleep", "Put the baby to sleep",
            "Turn off the screen door", "Add some salt", "Add him to the group", "Make a new plan", "New line of clothing", "Find him on this street",
            "Change the date of the meeting", "Change the volume", "The speed is too high", "At this speed we will never finish",
            "Set the table", "Move to the left please everybody", "Bold move", "Switch to decaf", "What did you miss", "The last word is mine",
            "Remind me later", "Remind me tomorrow", "Dark mode is better", "Open the window on the left", "Show me your desktop background",
        ] {
            let steps = hear(text);
            assert!(!steps.iter().any(|step| matches!(step, Command::More(_))), "{text}: {steps:?}");
        }
    }
}
