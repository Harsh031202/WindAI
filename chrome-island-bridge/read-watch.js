// Tells WindAI when a chat becomes unread and when it is read, in this tab or on the phone.
// Works on what the open WhatsApp / Instagram / Telegram page shows; asks the sites for nothing.
(() => {
  'use strict';

  if (window !== window.top || window.__windaiReadWatch) return;
  window.__windaiReadWatch = true;

  const host = window.location.hostname;
  const site = ['instagram', 'telegram', 'whatsapp'].find((name) => host.includes(name));
  const isInstagram = site === 'instagram';
  const VISIBLE_SCAN_MS = 400;

  const unread = new Map(); // chat name -> its last message
  let rowsShowUnread = false; // whether the marks in the chat list can be read at all
  let totalBefore = 0;
  let lastScan = 0;
  let timer = 0;
  let lastLog = '';
  let lastRead = '';
  let lastUsed = 0;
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

  function telegramRows() {
    return Array.from(document.querySelectorAll('#column-left a.chatlist-chat[data-peer-id]'), (row) => ({
      name: row.dataset.peerId,
      text: '',
      threadId: row.dataset.peerId,
      isUnread: Boolean(row.querySelector('.dialog-subtitle-badge.unread')),
    }));
  }

  const rowsOf = { instagram: instagramRows, telegram: telegramRows, whatsapp: whatsAppRows }[site];

  // Unread chats as the page counts them, or null while it does not show a count yet.
  function unreadTotal() {
    if (site === 'telegram') return null;
    if (!isInstagram) return Number(/^\((\d+)\)/.exec(document.title)?.[1] || 0);
    const link = document.querySelector('a[href^="/direct/inbox"]');
    if (!link) return null;
    const label = `${link.getAttribute('aria-label') || ''} ${link.textContent || ''}`;
    return Number(/\d+/.exec(label)?.[0] || 0);
  }

  function report(type, chat) {
    send({ type, site, ...chat });
  }

  function chatOf(row, texts) {
    return { name: row.name, threadId: row.threadId || '', texts };
  }

  function scan() {
    lastScan = Date.now();
    if (document.hasFocus()) lastUsed = lastScan;
    // Read in this tab, not on the phone. Telegram does not take part in "quiet while I chat on my phone".
    const here = site === 'telegram' || lastScan - lastUsed < 1000;
    const rows = rowsOf().filter((row) => row.name);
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
        report('chat-read', { ...chatOf(row, [before, row.text]), here });
      }
    }

    const total = unreadTotal();
    if (total !== null) {
      // Without a readable list (Instagram's home page) only "nothing is unread any more" is known.
      if (totalBefore > 0 && total === 0 && !(rows.length && rowsShowUnread)) report('chat-read', { all: true, here });
      totalBefore = total;
    }

    // Also everything the list shows as read, for what was read while nobody could see it happen.
    // Only once it is sure that an unread chat would be recognised.
    if (rowsShowUnread || (site === 'whatsapp' && total === 0)) {
      const waiting = new Set(rows.filter((row) => row.isUnread).map((row) => row.name));
      const chats = rows
        .filter((row) => !waiting.has(row.name))
        .map((row) => ({ name: row.name, threadId: row.threadId || '' }));
      const key = JSON.stringify(chats);
      if (chats.length > 0 && key !== lastRead) {
        lastRead = key;
        report('chats-read', { chats });
      }
    }

    const line = `read-watch ${site} rows=${rows.length} unread=${count} total=${total}`;
    if (line !== lastLog) {
      lastLog = line;
      send({ type: 'insta-passive-log', line });
    }
  }

  function changed() {
    // Chrome slows down timers in hidden tabs to one a minute, so those are looked at right away.
    // WhatsApp's list is quick to read, and a chat open on the phone is unread for an instant only.
    const quick = document.hidden || (site === 'whatsapp' && !document.hasFocus());
    if (quick || Date.now() - lastScan >= VISIBLE_SCAN_MS) {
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
  window.addEventListener('blur', () => {
    lastUsed = Date.now(); // what was read just before
    scan();
  });
  window.addEventListener('focus', scan);
  document.addEventListener('visibilitychange', scan);
  scan();
})();
