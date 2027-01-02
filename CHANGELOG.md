# Changelog

## WindAI 2.0 (January 2027)

Talk to your PC, arrange your own controls, and see your calendar in the island.

### New

**Voice commands**
- Hold Ctrl + Shift + Space and say what you want in English, or tap the keys and WindAI keeps listening.
- **Apps and the PC:** open and close apps, switch Wi-Fi or Bluetooth, set the volume and brightness, arrange windows, find files, set timers and reminders.
- **Websites:** "search for shoes on Flipkart", "click the first product", "sort by price low to high", "open the cart", "scroll down".
- **Translate:** "translate this page into Hindi", or into any of the 133 languages Chrome knows. This works in Chrome.
- **Write:** say "start typing", and WindAI writes as you speak.
- **Ask:** questions with a short answer are answered right in the island. Longer ones open in your browser.
- If WindAI is not sure, it asks "Did you mean …?". Before it sends, deletes, pays or shuts down, it waits for your "yes".
- Your voice is turned into text on your PC, and never saved or sent.
- Off until you turn it on, during setup or in Settings, General. It then downloads a model of 292 MB. It needs a processor with AVX2, which most PCs of the past ten years have.

**A new setup**
- It sits at the top of the screen like the island, and asks one thing at a time.
- Choose the folder, the shortcuts, what to connect and whether you want voice commands. Connecting Chrome is explained step by step.

**Controls the way you want them**
- Click the pencil under the tiles, then drag a tile anywhere, resize it by its corner or remove it with the minus; the others then close up. Undo takes back the last change, and the round arrow brings back the original layout.
- **Add** has 42 tiles, 26 of them new: more switches, tools, sleep, restart and shut down, a Now playing tile, and any app on your PC.
- Weather, Calendar, Focus timer, PC status and Now playing come in several sizes, and you can have them all at once.
- There are as many pages as your tiles need. Scroll over the tiles, or click the arrows or dots under them.
- The big tile is no longer picked in Settings. The one you had stays where it was.
- Quiet holds back notification pop-ups, those of Windows too, until you switch it off or WindAI closes. They still land in the Inbox.
- Stay awake keeps the screen on and the PC from going to sleep. It ends when WindAI closes.
- Screenshot and Record open the Windows Snipping Tool.

**A calendar in Controls**
- Add it with the pencil. It shows today's page and your next event.
- Click it for the coming 60 days and what is planned on them, or switch from Days to Month: dots mark the days with events, and the arrows lead to any other month. It remembers which one you used last.
- The + opens a new event for that day in Google Calendar, in your browser.
- Connect Google Calendar, or another calendar, by pasting its secret iCal link. WindAI can only read it. The link and your events are saved encrypted on your PC.

**An Inbox that keeps itself tidy**
- What you open from the island leaves the Inbox, together with the other messages of that chat.
- A WhatsApp, Instagram or Telegram chat leaves too once you read it in its tab or on your phone, and an email once you read or delete it anywhere. For chats, the site has to be open in a Chrome tab. For Telegram that is the web.telegram.org/k version.
- The clock button in the Inbox shows every notification of the past 48 hours. Click one to open it. The list is saved encrypted on your PC, and you can clear it.

### Improved

- The like button now also shows for Instagram reels and posts opened from a profile, and on more music and video sites, where the page has one clear like button for what is playing.
- Wi-Fi and Bluetooth can now be switched on PCs where Windows wants to be asked first, and on PCs with a second adapter.
- WindAI uses less memory while the island is idle.

### Updating

- WindAI 1.0 and newer find this update by themselves, or use Settings, General, Check for updates. Your name, tasks and settings are kept.
- The download is larger than before, about 42 MB, because it brings the speech recognition along.
- **Reload the Chrome extension once afterwards:** open `chrome://extensions` and press the reload arrow on WindAI Dynamic Island Bridge. Without it, the Inbox does not notice what you read in Chrome or on your phone.

## WindAI 1.2.1 (26 December 2026)

Pick the size and shape of the island, keep it quiet in fullscreen or while you chat on your phone, and deal with messages and emails right from the pop-up.

### New

**Size and shape of the island**
- A slider in Settings, Island makes everything smaller or larger, from 80 % to 130 %: the small pill, the pop-ups and the open island.
- Choose between two shapes. **Height** is the island as it was. **Length** is lower and wider, with every tab, search and pop-up laid out for it.

**See changes before you save them**
- Settings opens on the left of the screen, with the open island beside it. Every change to its look shows there right away: a new size grows and shrinks smoothly, everything else fades over. Music settings play a silent example song when no music is on.
- Nothing is kept until you press Save. When you close Settings, the island comes back in from the top.

**No interruptions in fullscreen**
- A switch in Settings, Notifications for games and movies. While something fills the screen, the small pill hides, nothing pops up and no sound plays.
- Messages wait in the Inbox, and a reminder that came due shows as soon as you leave fullscreen. The keyboard shortcut still opens the island.

**Quiet while you chat on your phone**
- A switch in Settings, Notifications for WhatsApp and Instagram. When you read a chat on your phone, its pop-up goes away, and what you go on reading there no longer pops up. A message you leave unread still shows after 10 seconds, so nothing gets lost. Everyone else pops up at once.
- WhatsApp or Instagram has to be open in a Chrome tab.

**Buttons on messages and emails**
- **Mark as read** next to Reply, for WhatsApp and Instagram. The other person sees it as read, as if you had opened the chat. On Instagram this opens the chat in your Instagram tab, so it can take a few seconds.
- An email with a one-time code gets a button that copies it, with the code on it. IDs, order numbers and amounts are left alone, and the code is not kept in the Clipboard tab.
- An email that asks you to verify, confirm, reset or sign in gets a button that opens that page, with the real site on it.
- For this, the extension reads new emails inside Chrome. They stay unread, and of their full text only the code and the link reach WindAI. Codes and links are found in English emails for now.

### Changed

- When you close Settings with unsaved changes, Cancel now takes you back to them. **Don't save** closes Settings without keeping them.
- Reloading the Chrome extension no longer silences WhatsApp and other pages that are already open until they are refreshed.

### Updating

- WindAI 1.0 and newer find this update by themselves, or use Settings → General → Check for updates. Your name, tasks and settings are kept.
- **Reload the Chrome extension once afterwards:** open `chrome://extensions` and press the reload arrow on WindAI Dynamic Island Bridge. Without it, the new message and email buttons and the quiet while you chat on your phone do not work.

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
