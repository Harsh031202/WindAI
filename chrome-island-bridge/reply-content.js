(() => {
  'use strict';

  // Single global registration guard — never double-install or run inside iframes.
  if (window !== window.top) return;
  if (window.__windaiReplyInstalled) return;
  window.__windaiReplyInstalled = true;

  const REQUEST_TTL_MS = 60_000;
  const handledRequestIds = new Map();

  function pruneHandledIds() {
    const now = Date.now();
    for (const [id, ts] of handledRequestIds.entries()) {
      if (now - ts > REQUEST_TTL_MS) {
        handledRequestIds.delete(id);
      }
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function extractTextWithEmojiAlt(node) {
    if (!node) return '';
    if (node.nodeType === Node.TEXT_NODE) {
      return node.nodeValue || '';
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return '';
    }
    const tag = (node.tagName || '').toUpperCase();
    if (tag === 'IMG') {
      return node.getAttribute('alt') || '';
    }
    if (tag === 'SCRIPT' || tag === 'STYLE') {
      return '';
    }
    let out = '';
    const children = node.childNodes || [];
    for (let i = 0; i < children.length; i += 1) {
      out += extractTextWithEmojiAlt(children[i]);
    }
    return out;
  }

  function normName(raw) {
    return String(raw || '')
      .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
      .replace(/\s*\(\d+\s+messages?\)\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function buildTargetCandidates(rawSenderName) {
    const cleaned = String(rawSenderName || '')
      .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
      .replace(/\s*\(\d+\s+messages?\)\s*$/i, '')
      .trim();
    const out = new Set();
    const full = normName(cleaned);
    if (full) out.add(full);

    // Handle "GroupName: SenderName"
    const colonIdx = cleaned.indexOf(':');
    if (colonIdx > 0) {
      const grp = normName(cleaned.slice(0, colonIdx));
      if (grp) out.add(grp);
    }
    // Handle "SenderName @ GroupName"
    const atIdx = cleaned.indexOf(' @ ');
    if (atIdx > 0) {
      const grp = normName(cleaned.slice(atIdx + 3));
      const sender = normName(cleaned.slice(0, atIdx));
      if (grp) out.add(grp);
      if (sender) out.add(sender);
    }
    return { cleaned, set: out };
  }

  const STATUS_EXCLUDE_RE =
    /^(online|typing\.\.\.|typing|recording audio\.\.\.|recording audio|last seen|click here for|business account|select messages|muted|contact info|group info|tap here for)/i;

  function collectWhatsAppHeaderInfo() {
    const main = document.querySelector('#main');
    if (!main) return { name: '', candidates: [] };
    const header = main.querySelector('header');
    if (!header) return { name: '', candidates: [] };

    const els = [
      ...Array.from(header.querySelectorAll('h1, h2, [role="button"] span[title], span[title], [data-testid="conversation-info-header-chat-title"]')),
      ...Array.from(header.querySelectorAll('span[dir="auto"]')),
    ];
    const seen = new Set();
    const candidates = [];
    for (const el of els) {
      if (!el || seen.has(el)) continue;
      seen.add(el);
      const rawTitle = el.getAttribute('title');
      const text = rawTitle && rawTitle.trim() ? rawTitle : extractTextWithEmojiAlt(el);
      const cleaned = String(text || '')
        .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!cleaned) continue;
      if (STATUS_EXCLUDE_RE.test(cleaned)) continue;
      const n = normName(cleaned);
      if (!n || STATUS_EXCLUDE_RE.test(n)) continue;
      if (!candidates.includes(cleaned)) {
        candidates.push(cleaned);
      }
    }
    return { name: candidates[0] || '', candidates };
  }

  function headerMatchesTarget(candidates, targetSet) {
    if (!candidates || candidates.length === 0 || targetSet.size === 0) return false;
    for (const c of candidates) {
      const n = normName(c);
      if (n && targetSet.has(n)) return true;
    }
    return false;
  }

  function dispatchSingleClickSequence(el) {
    if (!el) return;
    try {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
    } catch {
      try {
        el.scrollIntoView({ block: 'center' });
      } catch {
        // ignore
      }
    }
    const opts = { bubbles: true, cancelable: true, view: window, buttons: 1 };
    try { el.dispatchEvent(new PointerEvent('pointerdown', opts)); } catch { /* ignore */ }
    try { el.dispatchEvent(new MouseEvent('mousedown', opts)); } catch { /* ignore */ }
    try { el.dispatchEvent(new PointerEvent('pointerup', opts)); } catch { /* ignore */ }
    try { el.dispatchEvent(new MouseEvent('mouseup', opts)); } catch { /* ignore */ }
    try { el.dispatchEvent(new MouseEvent('click', opts)); } catch { /* ignore */ }
  }

  function isElementVisible(el) {
    if (!el) return false;
    try {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const cs = window.getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
    } catch {
      return false;
    }
  }

  function readComposerText(el) {
    if (!el) return '';
    if (el.value !== undefined && typeof el.value === 'string') {
      return el.value.trim();
    }
    return String(el.innerText || el.textContent || '').trim();
  }

  // Single-method Lexical insertion — never stack execCommand + paste together!
  async function insertIntoComposerSafely(el, value) {
    try {
      el.click();
    } catch {
      // ignore
    }
    el.focus();
    await sleep(30);
    if (document.activeElement !== el) {
      el.focus();
    }

    // Attempt 1: Single execCommand('insertText')
    try {
      document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, value);
    } catch {
      // ignore
    }
    await sleep(100);
    if (readComposerText(el).length > 0) {
      return 'execCommand';
    }

    // Attempt 2 (ONLY if composer stayed empty after 100ms): synthetic beforeinput / paste
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', value);
      el.dispatchEvent(
        new ClipboardEvent('paste', {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
    } catch {
      try {
        el.dispatchEvent(
          new InputEvent('beforeinput', {
            bubbles: true,
            cancelable: true,
            inputType: 'insertText',
            data: value,
          }),
        );
      } catch {
        // ignore
      }
    }
    await sleep(80);
    return readComposerText(el).length > 0 ? 'paste' : 'empty';
  }

  function clearSearchEditable(el) {
    if (!el) return;
    el.focus();
    try {
      document.execCommand('selectAll', false, null);
      document.execCommand('delete', false, null);
    } catch {
      el.textContent = '';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  function dispatchSingleEnter(el) {
    el.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true,
      }),
    );
  }

  function findWhatsAppSendButton() {
    const candidates = [
      document.querySelector('#main footer button[aria-label="Send"]'),
      document.querySelector('#main footer [data-testid="send"]'),
      document.querySelector('#main footer span[data-icon="send"]')?.closest('button'),
    ];
    for (const c of candidates) {
      if (c && isElementVisible(c) && !c.disabled && c.getAttribute('aria-disabled') !== 'true') {
        return c;
      }
    }
    return null;
  }

  // Strictly ONE send action; wait 450ms; try alternate action AT MOST ONCE if exact text still sits there.
  async function performSingleFireSend(composer, getSendBtn, expectedText) {
    const expectedNorm = expectedText.trim();
    const firstBtn = getSendBtn();
    let sendMethod = 'none';
    let firstWasButton = false;

    if (firstBtn) {
      firstWasButton = true;
      sendMethod = 'button';
      firstBtn.click();
    } else {
      sendMethod = 'enter';
      dispatchSingleEnter(composer);
    }

    await sleep(450);
    let remaining = readComposerText(composer);
    if (remaining.length === 0) {
      return { sendMethod, composerCleared: true };
    }

    // Only retry ONCE if the exact text is STILL sitting in the composer
    if (remaining === expectedNorm) {
      if (firstWasButton) {
        sendMethod = 'button->enter';
        dispatchSingleEnter(composer);
      } else {
        const retryBtn = getSendBtn();
        if (retryBtn) {
          sendMethod = 'enter->button';
          retryBtn.click();
        }
      }
      await sleep(450);
      remaining = readComposerText(composer);
    }

    return { sendMethod, composerCleared: remaining.length === 0 };
  }

  function emitReplyDebug(parts) {
    try {
      chrome.runtime.sendMessage(
        {
          type: 'reply-debug-log',
          line: parts,
        },
        () => {
          void chrome.runtime.lastError;
        },
      );
    } catch {
      // ignore
    }
  }

  async function waitForWhatsAppReadyAndStable(targetSet, maxMs = 3500) {
    const deadline = Date.now() + maxMs;
    let lastComposer = null;
    let stableSince = 0;

    while (Date.now() < deadline) {
      const hdr = collectWhatsAppHeaderInfo();
      const composer = document.querySelector(
        '#main footer div[contenteditable="true"][role="textbox"]',
      );
      const matched = headerMatchesTarget(hdr.candidates, targetSet);
      const composerOk = Boolean(composer && isElementVisible(composer));

      if (matched && composerOk) {
        if (composer === lastComposer) {
          if (Date.now() - stableSince >= 250) {
            return { ok: true, composer, hdr };
          }
        } else {
          lastComposer = composer;
          stableSince = Date.now();
        }
      } else {
        lastComposer = null;
        stableSince = 0;
      }
      await sleep(100);
    }
    return { ok: false, composer: null, hdr: collectWhatsAppHeaderInfo() };
  }

  function findExactWhatsAppSidebarRow(targetSet) {
    const titleSpans = Array.from(document.querySelectorAll('#pane-side span[title]'));
    for (const sp of titleSpans) {
      const t = sp.getAttribute('title') || extractTextWithEmojiAlt(sp);
      if (targetSet.has(normName(t))) {
        return sp.closest('[role="listitem"], [role="row"], [data-testid="cell-frame-container"]') || sp;
      }
    }
    const rows = Array.from(
      document.querySelectorAll('#pane-side [role="listitem"], #pane-side [role="row"]'),
    );
    for (const row of rows) {
      const spans = Array.from(row.querySelectorAll('span[dir="auto"], span[title]'));
      if (
        spans.some((s) =>
          targetSet.has(normName(s.getAttribute('title') || extractTextWithEmojiAlt(s))),
        )
      ) {
        return row;
      }
    }
    return null;
  }

  function cancelWhatsAppSearch() {
    const cancelBtn =
      document.querySelector('#side button[aria-label="Cancel search"]') ||
      document.querySelector('button[aria-label="Cancel search"]') ||
      document.querySelector('#side button[aria-label="Back"]');
    if (cancelBtn) {
      try {
        cancelBtn.click();
      } catch {
        // ignore
      }
      return;
    }
    const sb = document.querySelector('#side div[contenteditable="true"][role="textbox"]');
    if (sb) {
      try {
        sb.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      } catch {
        // ignore
      }
    }
  }

  async function executeWhatsAppReply(requestId, senderName, text, tag) {
    const { cleaned, set: targetSet } = buildTargetCandidates(senderName);
    let matchedMethod = 'none';
    let usedSearch = false;

    const initialHdr = collectWhatsAppHeaderInfo();
    let readyState = { ok: false, composer: null, hdr: initialHdr };

    if (headerMatchesTarget(initialHdr.candidates, targetSet)) {
      matchedMethod = 'already-open';
      readyState = await waitForWhatsAppReadyAndStable(targetSet, 1500);
    } else {
      // Method 1: Instant WhatsApp native notification onclick handler
      window.postMessage(
        {
          source: 'windai-reply',
          action: 'open-via-native-notif',
          senderName: cleaned,
          tag: tag || '',
        },
        window.location.origin || '*',
      );
      readyState = await waitForWhatsAppReadyAndStable(targetSet, 1200);
      if (readyState.ok) {
        matchedMethod = 'native-notif';
      }

      // Method 2: Direct sidebar row click (single click sequence on row container)
      if (!readyState.ok) {
        const row = findExactWhatsAppSidebarRow(targetSet);
        if (row) {
          dispatchSingleClickSequence(row);
          readyState = await waitForWhatsAppReadyAndStable(targetSet, 3500);
          if (readyState.ok) {
            matchedMethod = 'sidebar';
          }
        }
      }

      // Method 3: Sidebar search bar automation
      if (!readyState.ok) {
        const searchBox =
          document.querySelector('#side [data-testid="chat-list-search"]') ||
          document.querySelector('#side div[contenteditable="true"][role="textbox"]') ||
          document.querySelector('#side div[aria-label*="Search" i][contenteditable="true"]');
        if (searchBox) {
          usedSearch = true;
          const query = cleaned.includes(':') ? cleaned.split(':')[0].trim() : cleaned;
          clearSearchEditable(searchBox);
          await insertIntoComposerSafely(searchBox, query);
          await sleep(700);
          const row = findExactWhatsAppSidebarRow(targetSet);
          if (row) {
            dispatchSingleClickSequence(row);
            readyState = await waitForWhatsAppReadyAndStable(targetSet, 3500);
            if (readyState.ok) {
              matchedMethod = 'search';
            }
          }
        }
      }
    }

    // Hard Abort Gate #1: strictly re-verify #main header before typing
    const gate1 = collectWhatsAppHeaderInfo();
    if (!readyState.ok || !readyState.composer || !headerMatchesTarget(gate1.candidates, targetSet)) {
      if (usedSearch) cancelWhatsAppSearch();
      emitReplyDebug(
        `req=${requestId} plat=wa target=${JSON.stringify(cleaned)} headers=${JSON.stringify(gate1.candidates)} method=${matchedMethod} send=none cleared=false result=abort-gate1`,
      );
      return {
        ok: false,
        reason: 'wrong-chat-guard',
        error: `Could not switch to ${senderName}`,
      };
    }

    const insertMode = await insertIntoComposerSafely(readyState.composer, text);

    // Hard Abort Gate #2: strictly re-verify #main header right before Send
    const gate2 = collectWhatsAppHeaderInfo();
    if (!headerMatchesTarget(gate2.candidates, targetSet)) {
      if (usedSearch) cancelWhatsAppSearch();
      emitReplyDebug(
        `req=${requestId} plat=wa target=${JSON.stringify(cleaned)} headers=${JSON.stringify(gate2.candidates)} method=${matchedMethod} send=none cleared=false result=abort-gate2`,
      );
      return {
        ok: false,
        reason: 'wrong-chat-guard',
        error: `Chat changed before sending to ${senderName}`,
      };
    }

    if (insertMode === 'empty') {
      if (usedSearch) cancelWhatsAppSearch();
      emitReplyDebug(
        `req=${requestId} plat=wa target=${JSON.stringify(cleaned)} headers=${JSON.stringify(gate2.candidates)} method=${matchedMethod} send=none cleared=false result=insert-failed`,
      );
      return { ok: false, reason: 'insert-failed', error: 'Could not insert reply text' };
    }

    const { sendMethod, composerCleared } = await performSingleFireSend(
      readyState.composer,
      findWhatsAppSendButton,
      text,
    );
    if (usedSearch) cancelWhatsAppSearch();

    emitReplyDebug(
      `req=${requestId} plat=wa target=${JSON.stringify(cleaned)} headers=${JSON.stringify(gate2.candidates)} method=${matchedMethod} insert=${insertMode} send=${sendMethod} cleared=${composerCleared} result=${composerCleared ? 'ok' : 'not-cleared'}`,
    );
    return {
      ok: composerCleared,
      ...(!composerCleared ? { error: 'Message did not clear' } : {}),
    };
  }

  async function executeInstagramReply(requestId, senderName, text, threadId) {
    const { cleaned, set: targetSet } = buildTargetCandidates(senderName);
    if (!window.location.pathname.startsWith('/direct/')) {
      emitReplyDebug(
        `req=${requestId} plat=ig target=${JSON.stringify(cleaned)} headers=[] method=none send=none cleared=false result=not-on-direct`,
      );
      return { ok: false, reason: 'not-on-direct', error: 'Open Instagram DMs to reply' };
    }

    const readIgHeaderCandidates = () => {
      const els = Array.from(
        document.querySelectorAll(
          'div[role="main"] header a, div[role="main"] header span[dir="auto"], div[role="main"] header h1, div[role="main"] header h2',
        ),
      );
      const out = [];
      for (const el of els) {
        const val = extractTextWithEmojiAlt(el).replace(/\s+/g, ' ').trim();
        const n = normName(val);
        if (!n || /^(active|online|verified|audio call|video call|conversation information|back)$/.test(n)) {
          continue;
        }
        if (!out.includes(val)) out.push(val);
      }
      return out;
    };

    const urlMatchesThread = () =>
      Boolean(threadId && window.location.pathname.includes(`/direct/t/${threadId}`));
    let matchedMethod = 'already-open';
    let hdrCands = readIgHeaderCandidates();

    if (!urlMatchesThread() && !headerMatchesTarget(hdrCands, targetSet)) {
      let row = threadId ? document.querySelector(`a[href*="/direct/t/${threadId}"]`) : null;
      if (!row) {
        const rows = Array.from(
          document.querySelectorAll(
            'div[role="list"] [role="button"], nav [role="button"], div[role="navigation"] [role="button"], a[href*="/direct/t/"]',
          ),
        );
        row =
          rows.find((r) =>
            Array.from(r.querySelectorAll('span[dir="auto"], span')).some((s) =>
              targetSet.has(normName(extractTextWithEmojiAlt(s))),
            ),
          ) || null;
      }
      if (!row) {
        emitReplyDebug(
          `req=${requestId} plat=ig target=${JSON.stringify(cleaned)} headers=${JSON.stringify(hdrCands)} method=none send=none cleared=false result=chat-not-found`,
        );
        return { ok: false, reason: 'chat-not-found', error: `Could not switch to ${senderName}` };
      }
      dispatchSingleClickSequence(row);
      matchedMethod = 'sidebar';
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        hdrCands = readIgHeaderCandidates();
        if (urlMatchesThread() || headerMatchesTarget(hdrCands, targetSet)) break;
        await sleep(100);
      }
    }

    hdrCands = readIgHeaderCandidates();
    if (!urlMatchesThread() && !headerMatchesTarget(hdrCands, targetSet)) {
      emitReplyDebug(
        `req=${requestId} plat=ig target=${JSON.stringify(cleaned)} headers=${JSON.stringify(hdrCands)} method=${matchedMethod} send=none cleared=false result=abort-gate1`,
      );
      return { ok: false, reason: 'wrong-chat-guard', error: `Could not switch to ${senderName}` };
    }

    const composer =
      document.querySelector('div[role="textbox"][contenteditable="true"]') ||
      document.querySelector('textarea[placeholder*="Message" i]');
    if (!composer) {
      return { ok: false, reason: 'composer-not-found', error: 'Open chat to reply' };
    }
    const insertMode = await insertIntoComposerSafely(composer, text);
    if (insertMode === 'empty') {
      return { ok: false, reason: 'insert-failed', error: 'Could not insert reply text' };
    }
    const getIgSendBtn = () =>
      Array.from(document.querySelectorAll('div[role="button"], button')).find(
        (b) =>
          isElementVisible(b) &&
          (normName(b.textContent) === 'send' || normName(b.getAttribute('aria-label')) === 'send'),
      ) || null;
    const { sendMethod, composerCleared } = await performSingleFireSend(composer, getIgSendBtn, text);
    emitReplyDebug(
      `req=${requestId} plat=ig target=${JSON.stringify(cleaned)} headers=${JSON.stringify(hdrCands)} method=${matchedMethod} send=${sendMethod} cleared=${composerCleared} result=${composerCleared ? 'ok' : 'not-cleared'}`,
    );
    return {
      ok: composerCleared,
      ...(!composerCleared ? { error: 'Message did not clear' } : {}),
    };
  }

  // Timers in a hidden tab can be as slow as one a minute, changes of the page are told at once.
  function waitUntil(check, maxMs) {
    return new Promise((resolve) => {
      const finish = (value) => {
        observer.disconnect();
        clearTimeout(timer);
        resolve(value);
      };
      const look = () => {
        const value = check();
        if (value) finish(value);
      };
      const observer = new MutationObserver(look);
      const timer = setTimeout(() => finish(check() || null), maxMs);
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-label', 'class', 'title'],
      });
      look();
    });
  }

  // Instagram has no command for it: a chat is read by opening it while the tab is looked at, which
  // background.js makes the page believe. The reason says in the log which step did it.
  async function markInstagramRead(requestId, senderName, threadId) {
    if (typeof window.__windaiIgSidebarRows !== 'function') {
      chrome.runtime.sendMessage({ type: 'insta-load-reader' }, () => void chrome.runtime.lastError);
    }
    const { set: names } = buildTargetCandidates(senderName);
    const isOpen = () => Boolean(threadId && window.location.pathname.includes(`/direct/t/${threadId}`));
    const findRow = () => {
      const rows = window.__windaiIgSidebarRows?.() || [];
      const byId = threadId ? rows.filter((r) => r.threadId === threadId) : [];
      // The list can show a nickname; the open chat's header shows the same one.
      const nickname = isOpen() ? normName(window.__windaiIgOpenChatName?.() || '') : '';
      const hits =
        byId.length > 0
          ? byId
          : rows.filter((r) => names.has(normName(r.senderName)) || (nickname && normName(r.senderName) === nickname));
      return hits.length === 1 ? hits[0] : null;
    };
    const isRead = () => {
      const now = findRow();
      return now && !now.isUnread;
    };
    const run = async () => {
      const row = await waitUntil(findRow, 2500);
      if (!row) return { ok: false, reason: 'chat-not-found' };
      if (!row.isUnread) return { ok: true, reason: 'already-read' };
      // The row can be a wrapper that ignores clicks. One on the name reaches whatever around it listens.
      const name = Array.from(row.rowEl.querySelectorAll('span, div'))
        .reverse()
        .find((el) => normName(el.textContent) === normName(row.senderName));
      const pathBefore = window.location.pathname;
      dispatchSingleClickSequence(name || row.rowEl);
      if (await waitUntil(isRead, 2500)) return { ok: true, reason: 'opened' };
      const opened =
        isOpen() ||
        window.location.pathname !== pathBefore ||
        normName(window.__windaiIgOpenChatName?.() || '') === normName(row.senderName);
      if (!opened) return { ok: false, reason: 'chat-did-not-open' };
      const composer = document.querySelector('div[role="textbox"][contenteditable="true"]');
      if (composer) {
        // focus() alone tells the page nothing while the window is not in front.
        dispatchSingleClickSequence(composer);
        composer.dispatchEvent(new FocusEvent('focus'));
        composer.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        if (await waitUntil(isRead, 2000)) return { ok: true, reason: 'text-field' };
      }
      return { ok: false, reason: 'still-unread', error: `field=${Boolean(composer)}` };
    };
    const res = await run();
    emitReplyDebug(`req=${requestId} plat=instagram mark-read ok=${res.ok} reason=${res.reason} ${res.error || ''}`);
    return res;
  }

  async function executeTelegramReply(requestId, senderName, text) {
    const { cleaned, set: targetSet } = buildTargetCandidates(senderName);
    const readTgHeaderCandidates = () =>
      Array.from(
        document.querySelectorAll('.chat-info .peer-title, .top .peer-title, .MiddleHeader .fullName'),
      )
        .map((el) => extractTextWithEmojiAlt(el).replace(/\s+/g, ' ').trim())
        .filter(Boolean);

    let matchedMethod = 'already-open';
    let hdrCands = readTgHeaderCandidates();
    if (!headerMatchesTarget(hdrCands, targetSet)) {
      const items = Array.from(document.querySelectorAll('.chatlist .peer-title, .ListItem-button .fullName'));
      const hit = items.find((el) => targetSet.has(normName(extractTextWithEmojiAlt(el))));
      if (!hit) {
        return { ok: false, reason: 'chat-not-found', error: `Could not switch to ${senderName}` };
      }
      dispatchSingleClickSequence(hit.closest('a, .ListItem-button, .row') || hit);
      matchedMethod = 'sidebar';
      const deadline = Date.now() + 2500;
      while (Date.now() < deadline) {
        hdrCands = readTgHeaderCandidates();
        if (headerMatchesTarget(hdrCands, targetSet)) break;
        await sleep(100);
      }
    }
    if (!headerMatchesTarget(readTgHeaderCandidates(), targetSet)) {
      return { ok: false, reason: 'wrong-chat-guard', error: `Could not switch to ${senderName}` };
    }
    const composer =
      document.querySelector('.input-message-input[contenteditable="true"]') ||
      document.querySelector('#editable-message-text');
    if (!composer) return { ok: false, reason: 'composer-not-found', error: 'Open chat to reply' };
    const insertMode = await insertIntoComposerSafely(composer, text);
    if (insertMode === 'empty') {
      return { ok: false, reason: 'insert-failed', error: 'Could not insert reply text' };
    }
    const getTgSendBtn = () => {
      const btn = document.querySelector('.btn-send, button.send, button[aria-label*="Send" i]');
      return btn && isElementVisible(btn) ? btn : null;
    };
    const { sendMethod, composerCleared } = await performSingleFireSend(composer, getTgSendBtn, text);
    emitReplyDebug(
      `req=${requestId} plat=tg target=${JSON.stringify(cleaned)} headers=${JSON.stringify(hdrCands)} method=${matchedMethod} send=${sendMethod} cleared=${composerCleared} result=${composerCleared ? 'ok' : 'not-cleared'}`,
    );
    return {
      ok: composerCleared,
      ...(!composerCleared ? { error: 'Message did not clear' } : {}),
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return false;
    if (msg.type !== 'windai-quick-reply') return false;

    pruneHandledIds();
    const requestId = typeof msg.requestId === 'string' ? msg.requestId : '';
    if (!requestId) {
      sendResponse({ ok: false, error: 'Missing requestId' });
      return false;
    }
    if (handledRequestIds.has(requestId)) {
      emitReplyDebug(`req=${requestId} duplicate-ignored-in-tab`);
      sendResponse({ ok: true, duplicateIgnored: true });
      return false;
    }
    handledRequestIds.set(requestId, Date.now());

    const platform = String(msg.platform || '');
    const senderName = String(msg.senderName || '');
    const text = String(msg.text || '');
    const threadId = typeof msg.threadId === 'string' ? msg.threadId : '';
    const tag = typeof msg.tag === 'string' ? msg.tag : '';

    void (async () => {
      try {
        let res;
        if (msg.markRead === true) {
          res = await markInstagramRead(requestId, senderName, threadId);
        } else if (platform === 'whatsapp') {
          res = await executeWhatsAppReply(requestId, senderName, text, tag);
        } else if (platform === 'instagram') {
          res = await executeInstagramReply(requestId, senderName, text, threadId);
        } else if (platform === 'telegram') {
          res = await executeTelegramReply(requestId, senderName, text);
        } else {
          res = { ok: false, reason: 'unsupported-platform', error: 'Unsupported platform' };
        }
        sendResponse(res);
      } catch (err) {
        emitReplyDebug(`req=${requestId} plat=${platform} error=${String(err || 'unknown')}`);
        sendResponse({ ok: false, error: 'Reply script error' });
      }
    })();

    return true;
  });
})();
