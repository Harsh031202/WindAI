<div align="center">
  <img src="resources/icon.png" width="104" alt="WindAI icon">
  <h1>WindAI</h1>
  <p><b>A Dynamic Island for Windows 11.</b><br>
  Music, messages, controls and your voice, in one small pill at the top of your screen.</p>
  <p>
    <a href="https://github.com/Harsh031202/WindAI/releases/latest"><b>Download</b></a>
    &nbsp;&nbsp;
    <a href="#what-it-does">What it does</a>
    &nbsp;&nbsp;
    <a href="#voice-commands">Voice commands</a>
    &nbsp;&nbsp;
    <a href="#install">Install</a>
    &nbsp;&nbsp;
    <a href="#privacy">Privacy</a>
  </p>
  <img src="docs/images/hero.jpg" width="860" alt="The open island in Liquid Glass over a lavender field, playing a song from Spotify">
</div>

## What it does

WindAI sits at the top of your screen as a small pill. It grows when something happens, and opens when you click it or press <kbd>Alt</kbd> + <kbd>Space</kbd>.

<img src="docs/images/pill.jpg" width="560" alt="The small pill with the Spotify icon and the time">

### Music

Play, pause, skip, seek and like, with lyrics that follow the song. It works with Spotify, YouTube Music, YouTube, VLC and most other players. The island can bounce to the beat, glow in the colours of the cover, or both.

<img src="docs/images/music.jpg" width="760" alt="The Media tab, glowing in the colours of the album cover">

### Messages

Messages slide out of the pill. Answer WhatsApp, Instagram and Telegram chats from Chrome without opening the tab, and copy the code from an email with one click.

<img src="docs/images/message.jpg" width="560" alt="A WhatsApp message with the buttons Reply and Mark as read">

### Inbox and tasks

What you missed waits in the Inbox, and leaves it once you have read it, in the tab or on your phone. Write down what you need to do, add a time, and the island reminds you.

<p>
  <img src="docs/images/inbox.jpg" width="49%" alt="The Inbox with two messages">
  <img src="docs/images/tasks.jpg" width="49%" alt="The Tasks tab with three tasks for today">
</p>

### Controls and calendar

Wi-Fi, Bluetooth, brightness, sound, and 42 tiles to choose from. Click the pencil to move, resize, add or remove them. The calendar shows your events from Google Calendar or any other calendar with an iCal link.

<p>
  <img src="docs/images/controls.jpg" width="49%" alt="Controls with Wi-Fi, Bluetooth, brightness, sound and the weather">
  <img src="docs/images/calendar.jpg" width="49%" alt="The calendar with this week and today's event">
</p>

<details>
<summary>Connect Google Calendar</summary>

1. Add the calendar tile with the pencil, open it, and choose **Connect Google**, then **Open settings**.
2. In Google Calendar, click your calendar on the left, then **Integrate calendar**, and copy the **Secret address in iCal format**.
3. Paste it into WindAI and choose **Add**.

WindAI can only read a calendar this way. Google decides how soon a change shows up.
</details>

### Search

Find any file or folder by its name while you type. The best match is already open beside the list: a PDF, a Word document, a spreadsheet, a photo, or what a folder holds.

<img src="docs/images/search.jpg" width="760" alt="A search for trip, with a preview of the first document">

### Clipboard

Everything you copy is kept in the Clipboard tab until you sign out. Pin what should stay. You can also drag text, links, pictures and files onto the pill.

### Downloads

Follow Chrome downloads, File Explorer copies, 7-Zip and WinRAR at a glance.

<img src="docs/images/download.jpg" width="560" alt="The pill while Chrome downloads a file">

### Coding agents

See what Claude Code or Google Antigravity is working on, step by step, without switching windows. Other agents can use the included MCP server, [`resources/island-mcp.mjs`](resources/island-mcp.mjs).

<img src="docs/images/agent.jpg" width="760" alt="The Build tab with four steps, two of them done">

### Your look

Choose **Lite**, **Balanced** or **Extreme**, or set every effect yourself. Extreme adds Liquid Glass, which bends whatever is behind the island. The size and the shape are yours too.

<img src="docs/images/settings.jpg" width="760" alt="The Appearance page in Settings">

## Voice commands

Hold <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd>, say what you want in English, and let go. Tap the keys instead, and WindAI keeps listening until you tap them again.

<img src="docs/images/voice.jpg" width="560" alt="The pill while it listens">

| For | Say |
| --- | --- |
| Apps and windows | "Open Spotify", "close Notepad", "put Chrome and Notepad side by side" |
| Sound and screen | "Volume 40", "next song", "make it brighter", "turn off Bluetooth" |
| The web | "Search for shoes on Amazon", "translate this page into Hindi", "close the other tabs" |
| The page in front of you | "Click Send", "open the second result", "sort by price low to high", "keep scrolling" |
| Videos | "Skip ahead 30 seconds", "turn on captions", "play the first song" |
| Files | "Find my resume and open it", "create a folder called invoices" |
| Writing | "Start typing", "new line", "make this bold" |
| Your day | "Remind me to call mom at six", "set a timer for ten minutes", "will it rain tomorrow?" |
| Quick questions | "How tall is Mount Everest?", "what is 15 times 7?" |
| Several steps | "Open Chrome, search for Kaggle, click on the first main link" |

Short answers appear right in the island. Longer ones open in your browser.

<img src="docs/images/answer.jpg" width="560" alt="The island answering: Mount Everest is 8,849 metres tall">

- **Use your own words.** "Make it louder" and "volume up by 20" both work. If WindAI is not sure, it asks "Did you mean …?" and waits for your "yes".
- **Can't name a button?** Say "show numbers", then the number on it.
- **It asks first** before a click that sends, deletes or pays, before it deletes a file, and before it shuts down or restarts the PC. It goes by the name of a button, so it can't know this for an icon without a name.
- **It can't** type into password fields, or control apps that run as administrator.

Your voice never leaves your PC. Voice commands are off until you turn them on, during setup or under **Settings → General**. They need a processor with AVX2, which most PCs of the past ten years have.

## Install

You need Windows 11 (64-bit).

> [!NOTE]
> This page describes WindAI 2.0, which is not released yet. The download is still version 1.2.1, without voice commands, the calendar and the new setup. WindAI offers the update by itself when 2.0 is out.

1. Download `WindAI-Setup.exe` from the [latest release](https://github.com/Harsh031202/WindAI/releases/latest) and open it.
2. Windows may say "Windows protected your PC", because the file has no paid publisher certificate. Choose **More info**, then **Run anyway**.
3. Follow the setup. It asks where to install WindAI, what to connect, and whether you want voice commands.

<img src="docs/images/setup.jpg" width="760" alt="The first screen of the WindAI 2.0 setup">

### Connect Chrome

The extension adds web messages, quick replies, Chrome downloads and better music controls.

1. Type `chrome://extensions` into Chrome's address bar and press <kbd>Enter</kbd>.
2. Turn on **Developer mode** at the top right.
3. Choose **Load unpacked** and pick the `chrome-island-bridge` folder inside your WindAI folder.

### Shortcuts

| Do this | To |
| --- | --- |
| <kbd>Alt</kbd> + <kbd>Space</kbd>, or click the pill | Open or close the island |
| Point at the pill | Take a quick look |
| Move the mouse to the top centre of the screen | Bring back a hidden pill |
| Hold <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd> | Say a command |
| Right-click the tray icon | Open Settings, restart or quit |

WindAI replaces the notification banners of Windows while it runs. You can turn that off under **Settings → Notifications → Only in WindAI**.

New versions show up by themselves under **Settings → General**. Every update is signed, and WindAI refuses any that is not.

## Privacy

No account, no ads, no analytics. Your tasks, clipboard, settings and notifications stay on your PC, in `%APPDATA%\WindAI`.

**What stays on your PC**

- **Your voice** is turned into text on your PC and never saved or sent. The microphone is on only while the pill listens.
- **Your screen** is read only to carry out a command, and never saved or sent, unless you ask for it, as with "search for the selected text".
- **Chrome pages:** the extension can read the pages you visit, because it has to find music and messages there. It sends what it finds only to WindAI on the same PC (`127.0.0.1`).
- **Gmail:** the extension reads a new email inside Chrome to find a code or a sign-in link. The email stays unread, and only its sender, subject, preview, code and link reach WindAI.
- **Chats:** to see what you have read, the extension looks at the chat list of an open WhatsApp, Instagram or Telegram tab, and at the unread emails in Gmail.
- **Notifications** of the past 48 hours are saved encrypted by Windows, without pictures. You can clear them in the Inbox.
- **Clipboard:** what a password manager or browser marks as private is left out.
- **Files:** Search keeps the names in memory only, and opens a file only to show its preview.
- **Claude Code**, if you connect it: WindAI adds hooks to `~/.claude/settings.json` that report its steps to WindAI on this PC. Disconnecting or uninstalling removes them. It needs Claude Code 2.1.335 or newer.

**What goes online, and where**

| For | Goes to | What it gets |
| --- | --- | --- |
| Updates, and the voice model (292 MB, only if voice commands are on) | GitHub | A plain download request |
| Spoken web searches | The site you search | Your search words |
| Short questions | Wikipedia, Wikidata or Wiktionary | What the question is about |
| Website icons and cover art | The website, Google or DuckDuckGo | Which site the icon is for |
| Lyrics, which you can turn off | [LRCLIB](https://lrclib.net) | Title, artist and length of the song |
| Weather | [Open-Meteo](https://open-meteo.com) | The city you chose |
| Your calendar, if you connect one | The link you pasted | Nothing about you or your PC |

The calendar link and your events are saved encrypted. Disconnecting a calendar deletes both.

## Build it yourself

You need [Node.js](https://nodejs.org) 22.12 or newer, [Rust](https://rustup.rs) with the MSVC toolchain, and the [Tauri requirements for Windows](https://v2.tauri.app/start/prerequisites/#windows). In the Visual Studio Build Tools, also pick "C++ CMake tools for Windows".

```powershell
git clone https://github.com/Harsh031202/WindAI.git
cd WindAI
npm install
npm run tauri:dev
```

| Command | What it does |
| --- | --- |
| `npm run tauri:dev` | Runs WindAI and reloads the interface as you edit |
| `npm run tauri -- build --no-bundle` | Builds `src-tauri/target/release/windai.exe` |
| `npm run build:setup` | Builds the setup program into `dist-setup/` |
| `npm run typecheck`, `npm test` | Checks the TypeScript code |
| `cargo test --lib` (in `src-tauri`) | Runs the Rust tests |

`npm run release` signs the setup for automatic updates, so it needs the project's private key. To publish your own version, create a key with `npx tauri signer generate`, then change the public key and address in `src-tauri/tauri.conf.json` and the address in `scripts/release.mjs`.

| Folder | Contents |
| --- | --- |
| `src` | The island and Settings (React, TypeScript, Tailwind) |
| `src-tauri` | The Windows app (Rust, Tauri 2), with speech recognition in `tinyasr` and `ggml` |
| `chrome-island-bridge` | The Chrome extension |
| `installer` | The setup program (C# with a React interface) |
| `resources` | Icons, greetings and the MCP server |
| `training` | The wordings the voice model learns from |

What changed in each version is in the [changelog](CHANGELOG.md).

## License

[MIT](LICENSE). Voice commands use [TinyASR](https://github.com/dkaraush/tinyasr) (Apache 2.0), Silero VAD and ggml (both MIT), and a model based on FunctionGemma ([Gemma Terms of Use](https://ai.google.dev/gemma/terms)): [notices](resources/voice-licenses.txt).

The photos in the pictures are public domain (CC0). App names and icons belong to their owners. WindAI is not connected to them.
