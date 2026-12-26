// Tells WindAI when a chat becomes unread, and when it stops being unread although nobody is using
// this tab: it was read on the phone. Works on what the open WhatsApp / Instagram page shows; asks the sites for nothing.
(() => {
  'use strict';

  if (window !== window.top || window.__windaiReadWatch) return;
  window.__windaiReadWatch = true;

  const isInstagram = window.location.hostname.endsWith('instagram.com');
  const VISIBLE_SCAN_MS = 400;

  const unread = new Map(); // chat name -> its last message
  let rowsShowUnread = false; // whether the marks in the chat list can be read at all
  let totalBefore = 0;
  let lastScan = 0;
  let timer = 0;
  let lastLog = '';
  let askedForReader = false;

  function send(message) {
    try {
      chrome.runtime.sendMessage(message, () => void chrome.runtime.lastError);
    } catch {
      observer.disconnect(); // the extension was reloaded, a newer copy takes over
    }
  }

  function whatsAppRows() {
    // shortcut: "unread" is WhatsApp's English label; other languages fall back to the tab title
    return Array.from(
      document.querySelectorAll('#pane-side [role="listitem"], #pane-side [role="row"]'),
      (row) => {
        const titles = row.querySelectorAll('span[title]');
        return {
          name: titles[0]?.getAttribute('title') || '',
          text: titles[1]?.getAttribute('title') || '',
          isUnread: Boolean(
            row.querySelector('[aria-label*="unread" i], [data-testid="icon-unread-count"]'),
          ),
        };
      },
    );
  }

  function instagramRows() {
    if (!window.location.pathname.startsWith('/direct')) return [];
    if (typeof window.__windaiIgSidebarRows !== 'function') {
      if (!askedForReader) {
        askedForReader = true;
        send({ type: 'insta-load-reader' });
      }
      return [];
    }
    return window.__windaiIgSidebarRows().map((row) => ({
      name: row.senderName,
      text: row.previewText,
      threadId: row.threadId,
      isUnread: row.isUnread,
    }));
  }

  // Unread chats as the page counts them, or null while it does not show a count yet.
  function unreadTotal() {
    if (!isInstagram) return Number(/^\((\d+)\)/.exec(document.title)?.[1] || 0);
    const link = document.querySelector('a[href^="/direct/inbox"]');
    if (!link) return null;
    const label = `${link.getAttribute('aria-label') || ''} ${link.textContent || ''}`;
    return Number(/\d+/.exec(label)?.[0] || 0);
  }

  function report(type, chat) {
    send({ type, site: isInstagram ? 'instagram' : 'whatsapp', ...chat });
  }

  function chatOf(row, texts) {
    return { name: row.name, threadId: row.threadId || '', texts };
  }

  function scan() {
    lastScan = Date.now();
    if (document.hasFocus()) {
      // In use here: what gets read now is read on this computer.
      unread.clear();
      totalBefore = 0;
      return;
    }
    const rows = (isInstagram ? instagramRows() : whatsAppRows()).filter((row) => row.name);
    let count = 0;
    for (const row of rows) {
      if (row.isUnread) {
        count += 1;
        rowsShowUnread = true;
        if (!unread.has(row.name)) report('chat-unread', chatOf(row, [row.text]));
        unread.set(row.name, row.text);
      } else if (unread.has(row.name)) {
        const before = unread.get(row.name);
        unread.delete(row.name);
        report('chat-read', chatOf(row, [before, row.text]));
      }
    }

    const total = unreadTotal();
    if (total !== null) {
      // Without a readable list (Instagram's home page) only "nothing is unread any more" is known.
      if (totalBefore > 0 && total === 0 && !(rows.length && rowsShowUnread)) report('chat-read', { all: true });
      totalBefore = total;
    }

    const line = `read-watch ${isInstagram ? 'ig' : 'wa'} rows=${rows.length} unread=${count} total=${total}`;
    if (line !== lastLog) {
      lastLog = line;
      send({ type: 'insta-passive-log', line });
    }
  }

  function changed() {
    // Chrome slows down timers in hidden tabs to one a minute, so those are looked at right away.
    // WhatsApp's list is quick to read, and a chat open on the phone is unread for an instant only.
    if (document.hidden || !isInstagram || Date.now() - lastScan >= VISIBLE_SCAN_MS) {
      clearTimeout(timer);
      timer = 0;
      scan();
    } else if (!timer) {
      timer = setTimeout(() => {
        timer = 0;
        scan();
      }, VISIBLE_SCAN_MS);
    }
  }

  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['aria-label', 'class', 'title'],
  });
  window.addEventListener('blur', scan);
  window.addEventListener('focus', scan);
  document.addEventListener('visibilitychange', scan);
  scan();
})();
