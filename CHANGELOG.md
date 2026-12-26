# Changelog

## Not released yet

### New

**Size and shape of the island**
- A slider in Settings, Island makes everything smaller or larger, from 80 % to 130 %: the small pill, the pop-ups and the open island.
- Choose between two shapes. **Height** is the island as it was. **Length** is lower and wider, with every tab, search and pop-up laid out for it.

**See changes before you save them**
- Settings opens on the left of the screen, with the open island beside it. Every change to its look shows there right away: a new size grows and shrinks smoothly, everything else fades over. Music settings play a silent example song when no music is on.
- Nothing is kept until you press Save. When you close Settings, the island comes back in from the top.

### Changed

- When you close Settings with unsaved changes, Cancel now takes you back to them. **Don't save** closes Settings without keeping them.

## WindAI 1.2 (25 December 2026)

The second update : a control center, a clipboard, file search, lyrics, Claude Code support and tidier settings.

### New

**Control center**
- Opening the island now shows a control center with switches for Wi-Fi and Bluetooth and sliders for brightness and volume.
- See the Wi-Fi networks around you and join one, with its password if it needs one.
- Find, pair, connect and disconnect Bluetooth devices.
- Choose where the sound comes out, and set the volume of each app.
- A big tile of your choice:
  - **Weather** for your city, with the next 24 hours, in Celsius or Fahrenheit.
  - **Focus timer**, which keeps notifications quiet until it ends.
  - **PC status**, with battery, memory, processor and graphics use.

**Clipboard**
- Texts, links, pictures and files you copy in any program are collected in the Clipboard tab. Click one to copy it again, or add a text yourself with +.
- Start dragging something and the pill opens into a square to drop it on.
- Things stay until you sign out, restart or shut down the PC. Pinned things stay after that too.
- Whatever a password manager or browser marks as private is left out.

**Search**
- The magnifier finds any file or folder on your PC by its name while you type. Your own documents and photos come before program and project files.
- The best match is already open beside the list: PDF pages, Word documents, spreadsheets, photos, text files and folders.
- Use the arrow keys to look through the results and Enter to open one. You can also show it in its folder or copy it.

**Lyrics**
- The Media tab shows the lyrics of the song, one line at a time, for music services such as YouTube Music and Spotify. You can turn this off under Settings → Music.

**Claude Code**
- The Build tab follows Claude Code step by step, just like Google Antigravity, and shows when it needs an answer from you.
- With several sessions running, you can switch between them.
- Connect it during setup, or later under Settings → Connections. It needs Claude Code 2.1.335 or newer.

**Charging**
- Plugging in the charger shows the battery level in the pill. Balanced adds a small ripple around the pill, and Extreme lets it run across the whole screen.

### Improved

- **Icon dock:** the text tabs are now icons, and the open one shows its name.
- **Settings:** sorted into six tabs: General, Island, Appearance, Music, Notifications and Connections. Related options sit together and have simpler names.
- **Notification icons:** notifications show the icon of the app that sent them, including Windows' own, such as Windows Security, instead of a plain bell.
- **Starting with Windows:** WindAI gets ready while Windows signs you in and greets you once you are really in, not behind the lock screen.
- **Opening the island:** with "Open what just happened" on, only something from the last few seconds opens its own tab. Otherwise you get the control center.
- **Tray menu:** only Settings, Restart and Quit are left. A left click on the icon still shows or hides the island.
- **First launch:** the welcome is clearer and points you to the settings.
- **Setup:** you can choose whether to add a Start menu shortcut, and connect Claude Code.
- **New app icon**, and the real Google Antigravity logo.

### Privacy

- Search keeps file names in memory only and reads a file only to show its preview. The clipboard is saved on your PC. Nothing from either leaves it.
- Lyrics come from [LRCLIB](https://lrclib.net), which gets the song's title, artist and length.
- Weather comes from [Open-Meteo](https://open-meteo.com), which gets the city name you search for and the position of the city you choose.

### Updating

WindAI 1.0 and 1.1 find this update by themselves. In 1.1 you can also use Settings → General → Check for updates. Your name, tasks and settings are kept.
