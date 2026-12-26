<div align="center">
  <img src="resources/icon.png" width="96" alt="WindAI icon">
  <h1>WindAI</h1>
  <p><b>A Dynamic Island for Windows 11.</b><br>
  Music, messages, tasks and downloads in one small pill at the top of your screen.</p>
  <p>
    <a href="https://github.com/Harsh031202/WindAI/releases/latest"><b>Download for Windows</b></a>
    ·
    <a href="#features">Features</a>
    ·
    <a href="#build-it-yourself">Build it yourself</a>
  </p>
  <img src="docs/images/media-glass.png" width="760" alt="The open island in Liquid Glass, playing a song">
</div>

## Features

### Music that moves

Play, pause, skip, seek and like from the island. It works with Spotify, YouTube Music, YouTube, VLC and most other players. The island can bounce to the beat, glow in the colours of the cover, or do both.

<img src="docs/images/media.png" width="640" alt="The Media tab with the Waves effect glowing in the cover's colours">

When it is closed, it shrinks to a small pill:

<img src="docs/images/pill.png" width="640" alt="The small pill while music plays">

### Notifications you can answer

New messages slide out of the pill. Reply to WhatsApp, Instagram and Telegram chats from Chrome without opening the tab, mark them as read (WhatsApp and Instagram), copy the code from an email with one click, and find everything you missed in the Inbox.

<img src="docs/images/notification.png" width="640" alt="A message from Mia with a Reply button">

<img src="docs/images/inbox.png" width="640" alt="The Inbox tab with three notifications">

### Tasks and reminders

Write down what you need to do, add a time, and the island reminds you.

<img src="docs/images/tasks.png" width="640" alt="The Tasks tab">

### Clipboard

Whatever you copy in any program lands in the Clipboard tab. You can also start dragging a text, a link, a picture or a file, and the pill opens into a square to drop it on. Everything waits there until you sign out, restart or shut down the PC, and pinned things stay after that too. Click one to copy it again, or add a text yourself with +.

### Search

The magnifier in the island finds any file or folder on your PC by its name while you type. The best match is already open next to the list: the pages of a PDF, the text of a Word document, the cells of a spreadsheet, a photo, or what a folder holds. Use the arrow keys to look through the results and Enter to open one. You can also show it in its folder or copy it.

### Downloads and file copies

Follow Chrome downloads, File Explorer copies, 7-Zip and WinRAR at a glance.

<img src="docs/images/download.png" width="640" alt="The pill showing a download at 65 percent">

### Live progress from your coding agent

The Build tab shows what an AI coding agent is working on, step by step. Google Antigravity and Claude Code can be connected during setup, and Claude Code also in Settings, under Connections. For Claude Code this adds hooks to `~/.claude/settings.json` that report its task list and current step to WindAI on this PC (Claude Code 2.1.335 or newer). Disconnecting there or uninstalling takes them out again. Other agents can use the included MCP server, [`resources/island-mcp.mjs`](resources/island-mcp.mjs).

<img src="docs/images/build.png" width="640" alt="The Build tab with four steps, two of them done">

### Make it yours

Pick **Lite**, **Balanced** or **Extreme**, or set every effect yourself. Extreme adds Liquid Glass, which bends whatever is behind the island.

<img src="docs/images/settings.png" width="640" alt="The Appearance page in Settings">

## Install

You need Windows 11 (64-bit).

1. Download `WindAI-Setup.exe` from the [latest release](https://github.com/Harsh031202/WindAI/releases/latest) and run it.
2. Windows may show a blue "Windows protected your PC" window, because the setup file has no paid publisher certificate. Choose **More info**, then **Run anyway**.
3. Tell WindAI your name, choose how lively it should be, and you are done.

<img src="docs/images/welcome.png" width="640" alt="The first launch, asking for your name">

### Connect Chrome

The extension adds Chrome downloads, web messages, quick replies and better media controls. The setup program walks you through it, or you can do it later:

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Choose **Load unpacked** and select the `chrome-island-bridge` folder inside your WindAI install folder.

### Using it

| Do this | To |
| --- | --- |
| Press <kbd>Alt</kbd> + <kbd>Space</kbd>, or click the pill | Open or close the island |
| Hover over the pill | Take a quick look |
| Move the mouse to the top centre of the screen | Bring back a hidden pill |
| Right-click the tray icon | Open Settings, restart or quit |

While WindAI runs, it replaces the notification banners in the corner of Windows. You can turn that off under **Settings → Notifications → Only in WindAI**.

### Updates

WindAI looks for new releases by itself and tells you when one is ready. Install it under **Settings → General**. Every update is signed, and WindAI refuses any that is not.

## Privacy

WindAI has no account, no ads and no analytics. Your tasks, clipboard, settings and notifications stay on your PC. Tasks, the clipboard and settings are saved in `%APPDATA%\WindAI`. The clipboard keeps what you copy, drop or type there. It leaves out whatever a password manager or browser marks as private.

- The Chrome extension can read the pages you visit, because it has to find media and messages. It sends what it finds only to WindAI on the same PC (`127.0.0.1`).
- When a new Gmail message arrives, the extension reads it inside Chrome to find a one-time code or a sign-in link. It stays unread, and only its sender, subject, preview, code and link reach WindAI.
- Search keeps the names of your files in memory only, and reads a file only to show you its preview. Neither leaves your PC.
- WindAI goes online to check GitHub for updates and to load website icons and cover art. Icons can come from the website itself, Google or DuckDuckGo, so those services see which site an icon is for.
- When you open the Media tab while a music service plays, WindAI looks up the lyrics at [LRCLIB](https://lrclib.net). It sends the song's title, artist and length, nothing else. You can turn this off under **Settings → Music**.
- The weather comes from [Open-Meteo](https://open-meteo.com). It gets the name you type when you look for a city, and the position of the city you choose.

## Build it yourself

You need [Node.js](https://nodejs.org) 22.12 or newer, [Rust](https://rustup.rs) with the MSVC toolchain, and the [Tauri requirements for Windows](https://v2.tauri.app/start/prerequisites/#windows).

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

`npm run release` also signs the setup program for automatic updates, so it needs the project's private key. If you publish your own version, create a key with `npx tauri signer generate` and change the public key and address in `src-tauri/tauri.conf.json`, and the address in `scripts/release.mjs`.

### Where things are

| Folder | Contents |
| --- | --- |
| `src/renderer` | The island and Settings (React, TypeScript, Tailwind) |
| `src-tauri` | The Windows app (Rust, Tauri 2) |
| `chrome-island-bridge` | The Chrome extension |
| `installer` | The setup program (C# with a React interface) |
| `resources` | Icons, greetings and the MCP server |
| `src/main`, `src/preload` | The earlier Electron version, no longer used |

## License

[MIT](LICENSE)
