(() => {
  'use strict';

  // Layer 1 local Instagram /direct/ DOM reader — zero API calls, zero tokens.
  const CONTACTS_STORAGE_KEY = 'windai_ig_contacts_v1';
  const CONTACT_TTL_MS = 24 * 60 * 60 * 1000;
  const MAX_STORED_CONTACTS = 50;

  const IGNORED_HEADER_TEXT_RE =
    /^(audio call|video call|conversation information|active now|active|online|verified|back|details|flag|instagram|messages|details and settings|voice call|mute|unmute|search|new message|requests|primary|general|notes|your note|note\.\.\.)$/i;
  const IGNORED_ROW_TEXT_RE =
    /^(active|active now|online|verified|unread|you:|note\.\.\.|your note|notes|primary|general|requests|messages|search|instagram|new message|sent|seen|liked a message|·|•)$/i;
  const TIMESTAMP_RE =
    /^(?:now|just now|\d+\s*[smhdwy](?:\s+ago)?|active\s+\d+\s*[smhdw]\s+ago|active\s+today|active\s+yesterday|yesterday)$/i;
  const MEDIA_ALERT_RE =
    /(sent a reel|sent a post|sent an attachment|sent a photo|sent a video|sent a voice message|sent you a message|liked a message|shared a reel|shared a post|reacted to)/i;

  function normText(raw) {
    return String(raw || '')
      .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normLower(raw) {
    return normText(raw).toLowerCase();
  }

  function isBadAvatarUrl(url) {
    if (typeof url !== 'string') return true;
    const trimmed = url.trim();
    if (!/^https:\/\//i.test(trimmed)) return true;
    const lower = trimmed.toLowerCase();
    return (
      lower.includes('static.cdninstagram.com') ||
      lower.includes('instagram.com/static') ||
      lower.includes('/favicon') ||
      lower.includes('favicon.') ||
      lower.includes('apple-touch-icon') ||
      lower.includes('placeholder') ||
      lower.includes('anonymous')
    );
  }

  function isGenericSenderName(name) {
    const n = normLower(name);
    if (!n || n.length > 80) return true;
    if (IGNORED_HEADER_TEXT_RE.test(n) || IGNORED_ROW_TEXT_RE.test(n) || TIMESTAMP_RE.test(n)) {
      return true;
    }
    return false;
  }

  function stripTrailingRowTimestamp(text) {
    return normText(text)
      .replace(/\s*[·•]\s*(?:now|\d+\s*[smhdwy]|yesterday)$/i, '')
      .trim();
  }

  function textMatchesBody(candidateRaw, targetBodyNorm) {
    const cand = normLower(stripTrailingRowTimestamp(candidateRaw));
    const target = normLower(targetBodyNorm);
    if (!cand || !target || target.length < 1) return false;
    if (cand === target) return true;
    // Allow short messages (1-3 chars like "Yu", "Yai"): exact word/substring match
    if (target.length <= 3) {
      const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const wordRe = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i');
      return wordRe.test(cand) || cand.includes(target);
    }
    return cand.includes(target) || (cand.length >= 3 && target.includes(cand));
  }

  function isMediaAlertBody(targetBodyNorm) {
    if (!targetBodyNorm) return true;
    return MEDIA_ALERT_RE.test(targetBodyNorm);
  }

  function pickProfileImg(root, minSize, maxSize) {
    if (!root || !root.querySelectorAll) return '';
    const imgs = Array.from(root.querySelectorAll('img[src]'));
    let bestSrc = '';
    let bestScore = -1;

    for (const img of imgs) {
      const src = (img.getAttribute('src') || img.currentSrc || '').trim();
      if (isBadAvatarUrl(src)) continue;
      let w = 0;
      let h = 0;
      try {
        const r = img.getBoundingClientRect();
        w = r.width;
        h = r.height;
      } catch {
        // ignore
      }
      if (w <= 0 || h <= 0) {
        w = img.width || img.naturalWidth || 0;
        h = img.height || img.naturalHeight || 0;
      }
      // Skip wide post/reel media thumbnails
      if (w > 0 && h > 0) {
        const ratio = Math.max(w / h, h / w);
        if (ratio > 1.35) continue;
      }

      const alt = String(img.getAttribute('alt') || '').toLowerCase();
      let score = 0;
      if (alt.includes('profile picture') || alt.includes('avatar')) score += 60;
      if (w >= minSize && w <= maxSize && h >= minSize && h <= maxSize) {
        score += 40;
      } else if (w >= Math.max(20, minSize - 8) && w <= maxSize + 12 && h >= Math.max(20, minSize - 8) && h <= maxSize + 12) {
        score += 20;
      } else if (w >= 32 && h >= 32 && w <= 96 && h <= 96) {
        score += 10;
      } else {
        continue;
      }
      try {
        const br = window.getComputedStyle(img).borderRadius || '';
        if (br.includes('50%') || br.includes('9999') || parseFloat(br) >= Math.min(w, h) * 0.4) {
          score += 15;
        }
      } catch {
        // ignore
      }
      if (score > bestScore) {
        bestScore = score;
        bestSrc = src;
      }
    }
    return bestSrc;
  }

  function extractThreadIdFromHref(el) {
    if (!el) return '';
    const rawHref =
      el.getAttribute?.('href') ||
      el.querySelector?.('a[href*="/direct/t/"]')?.getAttribute?.('href') ||
      el.closest?.('a[href*="/direct/t/"]')?.getAttribute?.('href') ||
      '';
    const match = String(rawHref).match(/\/direct\/t\/(\d+)/i);
    return match ? match[1] : '';
  }

  function extractActiveThreadId() {
    const match = String(window.location.pathname || '').match(/\/direct\/t\/(\d+)/i);
    return match ? match[1] : '';
  }

  function isBlueUnreadColor(colorStr) {
    if (!colorStr) return false;
    const m = String(colorStr).match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/i);
    if (!m) return false;
    const r = Number(m[1]);
    const g = Number(m[2]);
    const b = Number(m[3]);
    const a = m[4] !== undefined ? Number(m[4]) : 1;
    if (a < 0.5) return false;
    // Instagram unread blue dot (#0095f6 / #3797f0 / #0a84ff family)
    return b >= 200 && g >= 110 && r <= 100;
  }

  function rowLooksUnread(row) {
    if (!row) return false;
    try {
      const aria = String(row.getAttribute('aria-label') || '').toLowerCase();
      if (aria.includes('unread')) return true;
      if (row.querySelector('[aria-label*="unread" i]')) return true;

      // Check bold text on primary/preview span
      const textSpans = row.querySelectorAll('span[dir="auto"], span');
      let checked = 0;
      for (const sp of textSpans) {
        const txt = normText(sp.textContent);
        if (!txt || txt.length < 2) continue;
        checked += 1;
        const fw = Number.parseInt(window.getComputedStyle(sp).fontWeight || '400', 10);
        if (fw >= 600 && checked >= 2) return true;
        if (checked >= 4) break;
      }

      // Check small blue unread indicator dot
      const dots = row.querySelectorAll('div, span');
      for (let i = 0; i < Math.min(dots.length, 40); i += 1) {
        const el = dots[i];
        const r = el.getBoundingClientRect();
        if (r.width >= 5 && r.width <= 12 && r.height >= 5 && r.height <= 12) {
          const cs = window.getComputedStyle(el);
          if (isBlueUnreadColor(cs.backgroundColor)) return true;
        }
      }
    } catch {
      // ignore
    }
    return false;
  }

  function readActiveChatHeader(threadId) {
    const mainPane =
      document.querySelector('div[role="main"]') ||
      document.querySelector('main') ||
      document.body;

    // Candidate header bars in the right-hand conversation pane
    const headerCandidates = [];
    const directHeaders = mainPane.querySelectorAll('header');
    for (const h of directHeaders) {
      try {
        const r = h.getBoundingClientRect();
        if (r.width >= 200 && r.height >= 40 && r.height <= 140 && r.top >= 0 && r.top <= 160) {
          headerCandidates.push(h);
        }
      } catch {
        // ignore
      }
    }
    // Fallback: look near any top bar profile image inside the right-hand conversation pane
    if (headerCandidates.length === 0) {
      const imgs = Array.from(mainPane.querySelectorAll('img[src]'));
      for (const img of imgs) {
        try {
          const r = img.getBoundingClientRect();
          if (r.left >= 240 && r.top >= 0 && r.bottom <= 180 && r.width >= 24 && r.width <= 56) {
            const bar =
              img.closest('header') ||
              img.parentElement?.parentElement?.parentElement?.parentElement ||
              img.parentElement?.parentElement;
            if (bar && !headerCandidates.includes(bar)) {
              headerCandidates.push(bar);
              break;
            }
          }
        } catch {
          // ignore
        }
      }
    }

    for (const header of headerCandidates) {
      const avatarUrl = pickProfileImg(header, 24, 56);
      const nameEls = header.querySelectorAll('h1, h2, a, span[dir="auto"], div[role="button"] span');
      let senderName = '';
      for (const el of nameEls) {
        const raw = normText(el.textContent);
        if (!raw || isGenericSenderName(raw)) continue;
        // Skip full-sentence status lines like "Active 5m ago"
        if (/^active\b/i.test(raw) || /^last seen\b/i.test(raw)) continue;
        senderName = raw;
        break;
      }
      if (senderName || avatarUrl) {
        return {
          senderName: senderName || '',
          avatarUrl: avatarUrl || '',
          threadId: threadId || '',
        };
      }
    }
    return null;
  }

  // Active chat bubble seen-time tracking (prevents old chat history from falsely matching)
  if (!window.__windaiIgBubbleNodeSeenAt) {
    window.__windaiIgBubbleNodeSeenAt = new WeakMap();
    window.__windaiIgBubbleObsTid = '';
  }
  function getBubbleSeenAt(el) {
    const wm = window.__windaiIgBubbleNodeSeenAt;
    return wm && el ? wm.get(el) || 0 : 0;
  }
  function seedActivePaneNodes(mainPane, activeThreadId) {
    const wm = window.__windaiIgBubbleNodeSeenAt;
    if (!mainPane || !wm) return;
    if (window.__windaiIgBubbleObsTid !== (activeThreadId || '')) {
      window.__windaiIgBubbleObsTid = activeThreadId || '';
      const existing = mainPane.querySelectorAll('[role="grid"] [role="row"], [role="grid"] [dir="auto"], [role="row"] [dir="auto"], [dir="auto"]');
      for (const el of existing) {
        wm.set(el, 0);
      }
    }
    if (!window.__windaiIgBubbleObsActive) {
      window.__windaiIgBubbleObsActive = true;
      try {
        const obs = new MutationObserver((muts) => {
          const nowTs = Date.now();
          for (const m of muts) {
            for (const n of m.addedNodes || []) {
              if (!n || n.nodeType !== 1) continue;
              if (!wm.has(n)) wm.set(n, nowTs);
              if (n.querySelectorAll) {
                const kids = n.querySelectorAll('[dir="auto"]');
                for (const k of kids) {
                  if (!wm.has(k)) wm.set(k, nowTs);
                }
              }
            }
          }
        });
        obs.observe(mainPane, { childList: true, subtree: true });
      } catch {
        // ignore
      }
    }
  }

  function scanActiveChatBubbles(targetBodyNorm, activeThreadId) {
    const mainPane =
      document.querySelector('div[role="main"]') ||
      document.querySelector('main') ||
      document;
    seedActivePaneNodes(mainPane, activeThreadId);

    // Skip dom-active completely if recentWsMsgs received a message within last 5s for a DIFFERENT thread
    const now = Date.now();
    const wsList = Array.isArray(window.__windaiIgRecentMsgs) ? window.__windaiIgRecentMsgs : [];
    for (let i = wsList.length - 1; i >= 0; i -= 1) {
      const m = wsList[i];
      if (!m) continue;
      const age = now - (Number(m.receivedAt || m.ts) || 0);
      if (age > 5000) break;
      const mTid = m.threadV2Id || m.threadId || '';
      if (mTid && activeThreadId && mTid !== activeThreadId) {
        return { matched: false, count: 0, newBubbleRecent: false };
      }
    }

    let paneRect = null;
    try {
      paneRect = mainPane.getBoundingClientRect();
    } catch {
      paneRect = null;
    }
    const paneMidX = paneRect && paneRect.width > 0 ? paneRect.left + paneRect.width * 0.52 : 0;

    const nodes = Array.from(
      mainPane.querySelectorAll('[role="grid"] [role="row"], [role="grid"] [dir="auto"], [role="row"] [dir="auto"], [dir="auto"]'),
    );
    const seen = new Set();
    const bubbles = [];
    for (let i = nodes.length - 1; i >= 0 && bubbles.length < 6; i -= 1) {
      const el = nodes[i];
      if (!el) continue;
      // Only consider newly added incoming bubbles (seenAt > 0 and within 15s)
      const seenAt = getBubbleSeenAt(el);
      if (seenAt <= 0 || now - seenAt > 15000) continue;
      // Ignore header / composer areas
      if (el.closest('header') || el.closest('[contenteditable="true"]') || el.closest('nav')) {
        continue;
      }
      let r;
      try {
        r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0 || r.top < 70 || r.left < 200) continue;
      } catch {
        continue;
      }
      // Ignore outgoing (right-aligned) bubbles sent by the user
      if (paneMidX > 0 && r.left > paneMidX) continue;
      if (paneRect && paneRect.width > 200 && r.right >= paneRect.right - 64 && r.left > paneRect.left + paneRect.width * 0.4) {
        continue;
      }
      const txt = normText(el.textContent);
      if (!txt || txt.length > 500) continue;
      if (/^(seen|sent|delivered|you sent|replying to|active|typing\.\.\.|today|yesterday|\d+:\d+\s*(am|pm)?)$/i.test(txt)) {
        continue;
      }
      if (seen.has(txt)) continue;
      seen.add(txt);
      bubbles.push(txt);
    }

    // Track whether a new incoming bubble appeared within the last 5 seconds
    if (!window.__windaiIgBubbleSeen) {
      window.__windaiIgBubbleSeen = { tid: '', signature: '', lastChangedAt: 0 };
    }
    const sig = bubbles.slice(0, 3).join('\n');
    const prevState = window.__windaiIgBubbleSeen;
    let newBubbleRecent = false;
    if (sig) {
      if (prevState.tid !== (activeThreadId || '')) {
        // First time observing this thread — record baseline
        prevState.tid = activeThreadId || '';
        prevState.signature = sig;
        prevState.lastChangedAt = 0;
      } else if (prevState.signature !== sig) {
        prevState.signature = sig;
        prevState.lastChangedAt = now;
        newBubbleRecent = true;
      } else if (prevState.lastChangedAt > 0 && now - prevState.lastChangedAt <= 5000) {
        newBubbleRecent = true;
      }
    }

    if (!targetBodyNorm) {
      return { matched: false, count: bubbles.length, newBubbleRecent };
    }
    for (const text of bubbles) {
      const cand = normLower(stripTrailingRowTimestamp(text));
      if (!cand) continue;
      if (targetBodyNorm.length <= 4 ? cand === targetBodyNorm : textMatchesBody(text, targetBodyNorm)) {
        return { matched: true, count: bubbles.length, newBubbleRecent };
      }
    }
    return { matched: false, count: bubbles.length, newBubbleRecent };
  }

  function rowHasFreshHint(row) {
    if (!row) return false;
    if (row.isUnread) return true;
    const combined = normLower(`${row.previewText || ''} ${row.allPreviewText || ''}`);
    return /\b(new message|new messages|now|just now|1m)\b/i.test(combined);
  }

  function collectSidebarRows() {
    const selectors = [
      'a[href*="/direct/t/"]',
      'div[role="list"] [role="listitem"]',
      'div[role="list"] [role="button"]',
      'div[role="navigation"] [role="button"]',
      'nav [role="button"]',
    ];
    const raw = [];
    const seenEls = new Set();
    for (const sel of selectors) {
      const found = document.querySelectorAll(sel);
      for (const el of found) {
        if (!el || seenEls.has(el)) continue;
        seenEls.add(el);
        raw.push(el);
      }
    }

    // Fallback: left-column row containers holding a circular 36-64px profile image
    if (raw.length === 0) {
      const imgs = document.querySelectorAll('img[src]');
      for (const img of imgs) {
        try {
          const r = img.getBoundingClientRect();
          if (r.left < 420 && r.top >= 60 && r.width >= 36 && r.width <= 64 && r.height >= 36 && r.height <= 64) {
            const row =
              img.closest('[role="button"], [role="listitem"], a') ||
              img.parentElement?.parentElement?.parentElement;
            if (row && !seenEls.has(row)) {
              seenEls.add(row);
              raw.push(row);
            }
          }
        } catch {
          // ignore
        }
      }
    }

    const rows = [];
    const seenKey = new Set();
    for (const row of raw) {
      if (rows.length >= 30) break;
      try {
        const rr = row.getBoundingClientRect();
        if (rr.width < 120 || rr.height < 42 || rr.height > 150 || rr.left > 480) continue;
      } catch {
        continue;
      }
      const avatarUrl = pickProfileImg(row, 36, 64);
      if (!avatarUrl && !extractThreadIdFromHref(row)) continue;

      const textEls = Array.from(row.querySelectorAll('span[dir="auto"], span, div[dir="auto"]'));
      const lines = [];
      for (const el of textEls) {
        if (el.children && el.children.length > 2) continue;
        const txt = normText(el.textContent);
        if (!txt || txt.length > 140) continue;
        if (IGNORED_ROW_TEXT_RE.test(txt) || TIMESTAMP_RE.test(txt)) continue;
        if (lines[lines.length - 1] !== txt && !lines.includes(txt)) {
          lines.push(txt);
        }
        if (lines.length >= 4) break;
      }

      const senderName = lines.find((l) => !isGenericSenderName(l)) || '';
      if (!senderName) continue;
      const previewParts = lines.filter((l) => l !== senderName);
      const previewText = stripTrailingRowTimestamp(previewParts[0] || '');
      const threadId = extractThreadIdFromHref(row);
      const dedupKey = threadId || `${normLower(senderName)}|${avatarUrl}`;
      if (seenKey.has(dedupKey)) continue;
      seenKey.add(dedupKey);

      rows.push({
        senderName,
        avatarUrl,
        threadId,
        previewText,
        allPreviewText: previewParts.join(' '),
        isUnread: rowLooksUnread(row),
        rowEl: row,
      });
    }
    return rows;
  }

  window.__windaiIgSidebarRows = collectSidebarRows; // for read-watch.js
  window.__windaiIgOpenChatName = () => readActiveChatHeader('')?.senderName || ''; // for reply-content.js

  function persistSeenContacts(rows, headerInfo) {
    try {
      if (!chrome?.storage?.local) return;
      const now = Date.now();
      const incoming = [];
      if (headerInfo && headerInfo.senderName) {
        incoming.push({
          senderName: headerInfo.senderName,
          avatarUrl: headerInfo.avatarUrl || '',
          threadId: headerInfo.threadId || '',
          updatedAt: now,
        });
      }
      for (const row of rows) {
        incoming.push({
          senderName: row.senderName,
          avatarUrl: row.avatarUrl || '',
          threadId: row.threadId || '',
          updatedAt: now,
        });
      }
      if (incoming.length === 0) return;

      chrome.storage.local.get([CONTACTS_STORAGE_KEY], (data) => {
        if (chrome.runtime.lastError) return;
        const map = new Map();
        const prev = Array.isArray(data?.[CONTACTS_STORAGE_KEY]) ? data[CONTACTS_STORAGE_KEY] : [];
        for (const item of prev) {
          if (!item || !item.senderName) continue;
          if (now - Number(item.updatedAt || 0) > CONTACT_TTL_MS) continue;
          const k = item.threadId || normLower(item.senderName);
          map.set(k, item);
        }
        for (const item of incoming) {
          const k = item.threadId || normLower(item.senderName);
          const old = map.get(k);
          map.set(k, {
            senderName: item.senderName || old?.senderName || '',
            avatarUrl: item.avatarUrl || old?.avatarUrl || '',
            threadId: item.threadId || old?.threadId || '',
            updatedAt: now,
          });
        }
        const trimmed = Array.from(map.values())
          .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))
          .slice(0, MAX_STORED_CONTACTS);
        chrome.storage.local.set({ [CONTACTS_STORAGE_KEY]: trimmed }, () => {
          void chrome.runtime.lastError;
        });
      });
    } catch {
      // ignore storage failure
    }
  }

  // Bonus cache source: passively scan Homepage bottom-right floating Messages drawer/popover
  function scanFloatingMessagesDrawer() {
    if (String(window.location.pathname || '').startsWith('/direct')) return 0;
    const containers = Array.from(
      document.querySelectorAll('[role="dialog"], [aria-label*="Messages" i]'),
    );
    const seenEl = new Set();
    const candidateRows = [];
    for (const c of containers) {
      const items = c.querySelectorAll('a[href*="/direct/t/"], [role="listitem"], [role="button"]');
      for (const el of items) {
        if (!el || seenEl.has(el)) continue;
        seenEl.add(el);
        candidateRows.push(el);
      }
    }
    // Also check direct thread links anywhere in the floating drawer
    const directLinks = document.querySelectorAll('a[href*="/direct/t/"]');
    for (const el of directLinks) {
      if (!el || seenEl.has(el)) continue;
      seenEl.add(el);
      candidateRows.push(el);
    }
    if (candidateRows.length === 0) return 0;

    const drawerRows = [];
    const seenKey = new Set();
    for (const row of candidateRows) {
      if (drawerRows.length >= 25) break;
      try {
        const rr = row.getBoundingClientRect();
        if (rr.width < 100 || rr.height < 36 || rr.height > 150) continue;
      } catch {
        continue;
      }
      const avatarUrl = pickProfileImg(row, 28, 64);
      const threadId = extractThreadIdFromHref(row);
      if (!avatarUrl && !threadId) continue;

      const textEls = Array.from(row.querySelectorAll('span[dir="auto"], span, div[dir="auto"]'));
      const lines = [];
      for (const el of textEls) {
        if (el.children && el.children.length > 2) continue;
        const txt = normText(el.textContent);
        if (!txt || txt.length > 140) continue;
        if (IGNORED_ROW_TEXT_RE.test(txt) || TIMESTAMP_RE.test(txt)) continue;
        if (lines[lines.length - 1] !== txt && !lines.includes(txt)) {
          lines.push(txt);
        }
        if (lines.length >= 3) break;
      }
      const senderName = lines.find((l) => !isGenericSenderName(l)) || '';
      if (!senderName) continue;
      const previewText = stripTrailingRowTimestamp(lines.find((l) => l !== senderName) || '');
      const dedupKey = threadId || `${normLower(senderName)}|${avatarUrl}`;
      if (seenKey.has(dedupKey)) continue;
      seenKey.add(dedupKey);
      drawerRows.push({
        senderName,
        avatarUrl,
        threadId,
        previewText,
        allPreviewText: previewText,
        isUnread: rowLooksUnread(row),
      });
    }
    if (drawerRows.length > 0) {
      persistSeenContacts(drawerRows, null);
    }
    return drawerRows.length;
  }

  if (!window.__windaiIgDrawerObsStarted && !String(window.location.pathname || '').startsWith('/direct')) {
    window.__windaiIgDrawerObsStarted = true;
    let drawerScanTimer = null;
    const scheduleDrawerScan = () => {
      if (drawerScanTimer !== null) return;
      drawerScanTimer = setTimeout(() => {
        drawerScanTimer = null;
        scanFloatingMessagesDrawer();
      }, 1200);
    };
    const startDrawerObs = () => {
      if (!document.body) return;
      scheduleDrawerScan();
      try {
        const obs = new MutationObserver(scheduleDrawerScan);
        obs.observe(document.body, { childList: true, subtree: true });
      } catch {
        // ignore
      }
    };
    if (document.body) startDrawerObs();
    else document.addEventListener('DOMContentLoaded', startDrawerObs, { once: true });
  }

  function emitThreadMapPair(threadId, senderName, avatarUrl) {
    if (!threadId || !/^\d{10,25}$/.test(String(threadId)) || !senderName) return;
    try {
      window.postMessage(
        {
          source: 'windai-ig-threads',
          entries: [
            {
              threadId: String(threadId),
              names: [String(senderName)],
              avatarUrl: avatarUrl || '',
            },
          ],
        },
        window.location.origin || '*',
      );
    } catch {
      // ignore
    }
  }

  function probeRowThreadId(rowEl) {
    if (!rowEl) return Promise.resolve('');
    const requestId = `probe-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return new Promise((resolve) => {
      let done = false;
      const cleanup = (tid) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        try {
          rowEl.removeAttribute('data-windai-probe');
        } catch {
          // ignore
        }
        resolve(tid && /^\d{10,25}$/.test(String(tid)) ? String(tid) : '');
      };
      const onMsg = (ev) => {
        if (ev.source !== window) return;
        const d = ev.data;
        if (d && d.source === 'windai-ig-probe-row-result' && d.requestId === requestId) {
          cleanup(d.threadId || '');
        }
      };
      const timer = setTimeout(() => cleanup(''), 120);
      window.addEventListener('message', onMsg);
      try {
        rowEl.setAttribute('data-windai-probe', '1');
        window.postMessage(
          { source: 'windai-ig-probe-row', requestId },
          window.location.origin || '*',
        );
      } catch {
        cleanup('');
      }
    });
  }

  // Dead /api/v1/direct_v2/inbox/ (404 HTML) removed — replaced by Lightspeed WS + /api/graphql decoding.

  // Single-step scroll-peek snapshot (NO chained setTimeout inside hidden tab!)
  window.__windaiInstaScrollPeekStep = async function windaiInstaScrollPeekStep(bodyHint, phase) {
    const sidebarRows = collectSidebarRows();
    const listEl = findScrollableSidebarList(sidebarRows);
    if (!listEl || !(document.hidden || !document.hasFocus())) {
      return { matched: false, source: 'dom-none', scrolled: false, savedTop: 0 };
    }
    if (!window.__windaiIgScrollPeekState) {
      window.__windaiIgScrollPeekState = { active: false, savedTop: 0 };
    }
    const peek = window.__windaiIgScrollPeekState;
    const targetBodyNorm = normLower(bodyHint);

    if (phase === 'start') {
      const curTop = Math.round(listEl.scrollTop || 0);
      if (curTop <= 40) return { matched: false, source: 'dom-none', scrolled: false, savedTop: curTop };
      if (!peek.active) {
        peek.active = true;
        peek.savedTop = curTop;
      }
      try {
        listEl.scrollTop = 0;
        listEl.dispatchEvent(new Event('scroll', { bubbles: false }));
      } catch {
        // ignore
      }
      return { matched: false, source: 'dom-none', scrolled: true, savedTop: peek.savedTop };
    }

    if (phase === 'restore') {
      if (peek.active) {
        try {
          listEl.scrollTop = peek.savedTop;
          listEl.dispatchEvent(new Event('scroll', { bubbles: false }));
        } catch {
          // ignore
        }
        peek.active = false;
      }
      return { matched: false, source: 'dom-none', scrolled: true, savedTop: peek.savedTop };
    }

    const topRows = collectSidebarRows();
    let hit = null;
    if (targetBodyNorm && !isMediaAlertBody(targetBodyNorm)) {
      hit = topRows.find(
        (r) =>
          textMatchesBody(r.previewText, targetBodyNorm) ||
          textMatchesBody(r.allPreviewText, targetBodyNorm),
      );
    }
    if (!hit && phase === 'check-final') {
      const topTwoPeek = topRows.slice(0, 2).filter((r) => rowHasFreshHint(r));
      if (topTwoPeek.length === 1) hit = topTwoPeek[0];
    }
    if (hit) {
      let tid = hit.threadId || '';
      if (!tid && hit.rowEl) {
        tid = await probeRowThreadId(hit.rowEl);
      }
      if (tid && hit.senderName) {
        emitThreadMapPair(tid, hit.senderName, hit.avatarUrl || '');
      }
      if (peek.active) {
        try {
          listEl.scrollTop = peek.savedTop;
          listEl.dispatchEvent(new Event('scroll', { bubbles: false }));
        } catch {
          // ignore
        }
        peek.active = false;
      }
      return {
        matched: true,
        source: 'scroll-peek',
        senderName: hit.senderName,
        avatarUrl: hit.avatarUrl || null,
        threadId: tid || null,
        sidebarRowCount: topRows.length,
        scrolled: true,
        savedTop: peek.savedTop,
      };
    }
    return {
      matched: false,
      source: 'dom-none',
      sidebarRowCount: topRows.length,
      scrolled: true,
      savedTop: peek.savedTop,
    };
  };

  // Persistent igLookupCache (byThreadId, byUserId, byName — capped at 400 entries)
  const IG_LOOKUP_KEY = 'igLookupCache';
  if (!window.__windaiIgLookupCache) {
    window.__windaiIgLookupCache = { byThreadId: {}, byUserId: {}, byName: {} };
    try {
      chrome?.storage?.local?.get?.([IG_LOOKUP_KEY], (data) => {
        if (chrome.runtime.lastError) return;
        const stored = data?.[IG_LOOKUP_KEY];
        if (stored && typeof stored === 'object') {
          Object.assign(window.__windaiIgLookupCache.byThreadId, stored.byThreadId || {});
          Object.assign(window.__windaiIgLookupCache.byUserId, stored.byUserId || {});
          Object.assign(window.__windaiIgLookupCache.byName, stored.byName || {});
        }
      });
    } catch {
      // ignore
    }
  }
  let lookupPersistTimer = null;
  function scheduleLookupPersist() {
    if (lookupPersistTimer !== null) return;
    lookupPersistTimer = setTimeout(() => {
      lookupPersistTimer = null;
      try {
        const cap = (obj) => {
          const keys = Object.keys(obj);
          if (keys.length <= 400) return;
          for (let i = 0; i < keys.length - 400; i += 1) {
            delete obj[keys[i]];
          }
        };
        const cache = window.__windaiIgLookupCache;
        cap(cache.byThreadId);
        cap(cache.byUserId);
        cap(cache.byName);
        chrome?.storage?.local?.set?.({ [IG_LOOKUP_KEY]: cache }, () => {
          void chrome.runtime.lastError;
        });
      } catch {
        // ignore
      }
    }, 600);
  }
  function upsertLookupCache(users, threads) {
    const cache = window.__windaiIgLookupCache;
    let changed = false;
    if (Array.isArray(users)) {
      for (const u of users) {
        if (!u || !u.contactId) continue;
        const uid = String(u.contactId).trim();
        const name = normText(u.senderName || u.senderHandle || '');
        const avatarUrl = typeof u.avatarUrl === 'string' && /^https:\/\//i.test(u.avatarUrl) ? u.avatarUrl.trim() : '';
        if (!name && !avatarUrl) continue;
        const prev = cache.byUserId[uid] || {};
        cache.byUserId[uid] = {
          senderName: name || prev.senderName || '',
          avatarUrl: avatarUrl || prev.avatarUrl || '',
        };
        if (name) {
          const nk = normLower(name);
          const prevN = cache.byName[nk] || {};
          cache.byName[nk] = {
            senderName: name,
            avatarUrl: avatarUrl || prevN.avatarUrl || '',
            threadV2Id: prevN.threadV2Id || '',
            userId: uid,
          };
        }
        changed = true;
      }
    }
    if (Array.isArray(threads)) {
      for (const t of threads) {
        if (!t || !t.threadId) continue;
        const tid = String(t.threadId).trim();
        const name = normText(t.senderName || t.threadName || t.senderHandle || '');
        const avatarUrl = typeof t.avatarUrl === 'string' && /^https:\/\//i.test(t.avatarUrl) ? t.avatarUrl.trim() : '';
        const isV2 = /^\d{14,20}$/.test(tid);
        const prev = cache.byThreadId[tid] || {};
        cache.byThreadId[tid] = {
          senderName: name || prev.senderName || '',
          avatarUrl: avatarUrl || prev.avatarUrl || '',
          threadV2Id: isV2 ? tid : prev.threadV2Id || tid,
          userId: t.senderId ? String(t.senderId).trim() : prev.userId || '',
        };
        if (name) {
          const nk = normLower(name);
          const prevN = cache.byName[nk] || {};
          cache.byName[nk] = {
            senderName: name,
            avatarUrl: avatarUrl || prevN.avatarUrl || '',
            threadV2Id: isV2 ? tid : prevN.threadV2Id || tid,
            userId: t.senderId ? String(t.senderId).trim() : prevN.userId || '',
          };
        }
        changed = true;
      }
    }
    if (changed) scheduleLookupPersist();
  }

  // Maintain recentMsgs cache from insta-bridge.js / insta-thread-hook.js (max 80)
  if (!window.__windaiIgRecentMsgs) window.__windaiIgRecentMsgs = [];
  if (!window.__windaiIgRecentMsgListenerAdded) {
    window.__windaiIgRecentMsgListenerAdded = true;
    window.addEventListener('message', (event) => {
      if (event.source !== window) return;
      const d = event.data;
      if (!d || typeof d !== 'object') return;
      if (d.source === 'windai-ig-lookup-upsert') {
        upsertLookupCache(d.users, d.threads);
        return;
      }
      if (d.source === 'windai-ig-threads' && Array.isArray(d.entries)) {
        const mapped = d.entries
          .filter((e) => e && e.threadId)
          .map((e) => ({
            threadId: String(e.threadId),
            senderName: Array.isArray(e.names) ? e.names[0] || '' : '',
            avatarUrl: e.avatarUrl || '',
          }));
        upsertLookupCache([], mapped);
        return;
      }
      if ((d.source !== 'windai-ig-recent-msgs' && d.source !== 'windai-ig-ws-msg') || !Array.isArray(d.entries)) {
        return;
      }
      const list = window.__windaiIgRecentMsgs;
      for (const entry of d.entries) {
        if (!entry || (!entry.text && !entry.snippet)) continue;
        const t = normLower(entry.text || '');
        const sn = normLower(entry.snippet || '');
        if (!t && !sn) continue;
        const tid = entry.threadId ? String(entry.threadId) : '';
        const v2Tid = entry.threadV2Id ? String(entry.threadV2Id) : '';
        const sid = entry.senderId ? String(entry.senderId) : '';
        const dupIdx = list.findIndex((x) => x.threadId === tid && x.senderId === sid && x.text === t && x.snippet === sn);
        const rec = {
          text: t,
          snippet: sn,
          threadId: tid,
          threadV2Id: v2Tid,
          senderId: sid,
          senderName: entry.senderName || '',
          avatarUrl: entry.avatarUrl || '',
          receivedAt: Number(entry.receivedAt) || Date.now(),
          ts: Number(entry.timestampMs || entry.ts) || Date.now(),
        };
        if (dupIdx !== -1) list.splice(dupIdx, 1);
        list.push(rec);
      }
      while (list.length > 80) list.shift();
    });
  }

  function findScrollableSidebarList(sidebarRows) {
    const maxLeft = window.innerWidth * 0.45;
    const seeds = [];
    for (const r of sidebarRows || []) {
      if (r && r.rowEl) seeds.push(r.rowEl);
      if (seeds.length >= 3) break;
    }
    if (seeds.length === 0) {
      const fallback = document.querySelector('a[href*="/direct/t/"], [role="list"]');
      if (fallback) seeds.push(fallback);
    }
    for (const seed of seeds) {
      let cur = seed;
      for (let i = 0; i < 12 && cur && cur !== document.body; i += 1) {
        try {
          if (cur.scrollHeight > cur.clientHeight + 40) {
            const rect = cur.getBoundingClientRect();
            const cs = window.getComputedStyle(cur);
            if (rect.left < maxLeft && (cs.overflowY === 'auto' || cs.overflowY === 'scroll')) {
              return cur;
            }
          }
        } catch {
          // ignore
        }
        cur = cur.parentElement;
      }
    }
    return null;
  }

  function probeFiberList(body) {
    const reqId = `list-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return new Promise((resolve) => {
      let done = false;
      const cleanup = (res) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        resolve(res || { found: false });
      };
      const onMsg = (ev) => {
        if (ev.source !== window) return;
        const d = ev.data;
        if (d && d.source === 'windai-ig-probe-list-result' && d.reqId === reqId) {
          cleanup(d);
        }
      };
      const timer = setTimeout(() => cleanup({ found: false }), 80);
      window.addEventListener('message', onMsg);
      try {
        window.postMessage(
          { source: 'windai-ig-probe-list', reqId, body: body || '' },
          window.location.origin || '*',
        );
      } catch {
        cleanup({ found: false });
      }
    });
  }

  function matchFromHookRecentMsgs(targetBodyNorm) {
    if (!targetBodyNorm) return null;
    const list = Array.isArray(window.__windaiIgRecentMsgs) ? window.__windaiIgRecentMsgs : [];
    const cutoff = Date.now() - 2 * 60 * 1000;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const m = list[i];
      if (!m || m.ts < cutoff) continue;
      if (textMatchesBody(m.text, targetBodyNorm)) {
        return m;
      }
    }
    return null;
  }

  // Passive URL observer: pair /direct/t/<digits> with visible active chat header name
  if (!window.__windaiIgUrlObsStarted) {
    window.__windaiIgUrlObsStarted = true;
    let lastObservedPair = '';
    const checkActiveUrlPair = () => {
      const m = String(window.location.pathname || '').match(/^\/direct\/t\/(\d{10,25})/);
      if (!m) return;
      const tid = m[1];
      const hdr = readActiveChatHeader(tid);
      if (hdr && hdr.senderName) {
        const key = `${tid}|${normLower(hdr.senderName)}`;
        if (key !== lastObservedPair) {
          lastObservedPair = key;
          emitThreadMapPair(tid, hdr.senderName, hdr.avatarUrl || '');
        }
      }
    };
    setInterval(checkActiveUrlPair, 2000);
    setTimeout(checkActiveUrlPair, 500);
  }

  window.__windaiInstaDomScan = async function windaiInstaDomScan(bodyHint, launchUrlHint, attemptNum) {
    const attempt = Number(attemptNum) || 1;
    const isDirectPage = String(window.location.pathname || '').startsWith('/direct');
    if (!isDirectPage) {
      const drawerCount = scanFloatingMessagesDrawer();
      return {
        matched: false,
        source: 'dom-none',
        sidebarRowCount: drawerCount,
        activeThreadDetected: false,
        attempt,
      };
    }

    const targetBodyNorm = normLower(bodyHint);
    const launchMatch = String(launchUrlHint || '').match(/\/direct\/t\/(\d+)/i);
    const activeThreadId = extractActiveThreadId();
    const launchThreadId = launchMatch ? launchMatch[1] : '';

    const sidebarRows = collectSidebarRows();
    const listEl = findScrollableSidebarList(sidebarRows);
    const initialScrollTop = listEl ? Math.round(listEl.scrollTop || 0) : 0;
    const isScrolled = initialScrollTop > 40;
    const activeHeader = activeThreadId ? readActiveChatHeader(activeThreadId) : null;
    persistSeenContacts(sidebarRows, activeHeader);
    if (activeThreadId && activeHeader && activeHeader.senderName) {
      emitThreadMapPair(activeThreadId, activeHeader.senderName, activeHeader.avatarUrl || '');
    }

    async function finishRowMatch(hitRow, sourceTag, rowsCountOverride) {
      let tid = hitRow.threadId || '';
      if (!tid && hitRow.rowEl) {
        tid = await probeRowThreadId(hitRow.rowEl);
      }
      if (tid && hitRow.senderName) {
        emitThreadMapPair(tid, hitRow.senderName, hitRow.avatarUrl || '');
      }
      return {
        matched: true,
        source: sourceTag,
        senderName: hitRow.senderName,
        avatarUrl: hitRow.avatarUrl || null,
        threadId: tid || null,
        sidebarRowCount: typeof rowsCountOverride === 'number' ? rowsCountOverride : sidebarRows.length,
        scrolled: isScrolled,
        savedTop: initialScrollTop,
        attempt,
      };
    }

    // Priority 0: Instant lightspeed-ws match (last 30s) resolved via igLookupCache
    if (targetBodyNorm && !isMediaAlertBody(targetBodyNorm)) {
      const wsCutoff = Date.now() - 30000;
      const wsList = Array.isArray(window.__windaiIgRecentMsgs) ? window.__windaiIgRecentMsgs : [];
      const cache = window.__windaiIgLookupCache || { byThreadId: {}, byUserId: {}, byName: {} };
      for (let i = wsList.length - 1; i >= 0; i -= 1) {
        const m = wsList[i];
        if (!m || (Number(m.receivedAt || m.ts) || 0) < wsCutoff) continue;
        const mText = normLower(m.text || '');
        const mSnippet = normLower(m.snippet || '');
        const isMatch =
          (mText && targetBodyNorm === mText) ||
          (mSnippet && targetBodyNorm === mSnippet) ||
          (targetBodyNorm.length >= 5 &&
            ((mText && mText.startsWith(targetBodyNorm)) || (mSnippet && mSnippet.includes(targetBodyNorm))));
        if (!isMatch) continue;
        const uInfo = m.senderId ? cache.byUserId[m.senderId] : null;
        const tInfo = m.threadId ? cache.byThreadId[m.threadId] : null;
        const senderName = m.senderName || uInfo?.senderName || tInfo?.senderName || '';
        const nInfo = senderName ? cache.byName[normLower(senderName)] : null;
        const avatarUrl = m.avatarUrl || uInfo?.avatarUrl || tInfo?.avatarUrl || nInfo?.avatarUrl || '';
        const bestTid = m.threadV2Id || tInfo?.threadV2Id || nInfo?.threadV2Id || m.threadId || '';
        if (senderName || bestTid) {
          if (bestTid && senderName) emitThreadMapPair(bestTid, senderName, avatarUrl);
          return {
            matched: true,
            source: 'lightspeed-ws',
            senderName: senderName || '',
            avatarUrl: avatarUrl || null,
            threadId: bestTid || null,
            sidebarRowCount: sidebarRows.length,
            scrolled: isScrolled,
            savedTop: initialScrollTop,
            attempt,
          };
        }
      }
    }

    // Step A: Active Open Thread Pane (last 6 incoming bubbles)
    let bubbleInfo = { matched: false, count: 0, newBubbleRecent: false };
    if (activeThreadId && activeHeader && activeHeader.senderName) {
      if (launchThreadId && launchThreadId === activeThreadId) {
        return {
          matched: true,
          source: 'dom-active',
          senderName: activeHeader.senderName,
          avatarUrl: activeHeader.avatarUrl || null,
          threadId: activeThreadId,
          sidebarRowCount: sidebarRows.length,
          scrolled: isScrolled,
          savedTop: initialScrollTop,
          attempt,
        };
      }
      bubbleInfo = scanActiveChatBubbles(
        targetBodyNorm && !isMediaAlertBody(targetBodyNorm) ? targetBodyNorm : '',
        activeThreadId,
      );
      if (bubbleInfo.matched) {
        return {
          matched: true,
          source: 'dom-active',
          senderName: activeHeader.senderName,
          avatarUrl: activeHeader.avatarUrl || null,
          threadId: activeThreadId,
          sidebarRowCount: sidebarRows.length,
          scrolled: isScrolled,
          savedTop: initialScrollTop,
          attempt,
        };
      }
    }

    // Step A2: Left Inbox Sidebar Rows (currently mounted)
    if (sidebarRows.length > 0) {
      if (launchThreadId) {
        const tidHit = sidebarRows.find((r) => r.threadId === launchThreadId);
        if (tidHit) {
          return finishRowMatch(tidHit, 'dom-row');
        }
      }
      if (targetBodyNorm && !isMediaAlertBody(targetBodyNorm)) {
        const previewHit = sidebarRows.find(
          (r) =>
            textMatchesBody(r.previewText, targetBodyNorm) ||
            textMatchesBody(r.allPreviewText, targetBodyNorm),
        );
        if (previewHit) {
          return finishRowMatch(previewHit, 'dom-row');
        }
      }
      if (isMediaAlertBody(targetBodyNorm)) {
        const unreadHit = sidebarRows.slice(0, 8).find((r) => r.isUnread);
        if (unreadHit) {
          return finishRowMatch(unreadHit, 'dom-unread');
        }
      }
    }

    // Step B: In-memory hook recentMsgs (last 2 min) + Fiber virtual thread-list probe (80ms)
    if (targetBodyNorm && !isMediaAlertBody(targetBodyNorm)) {
      const hookHit = matchFromHookRecentMsgs(targetBodyNorm);
      if (hookHit && hookHit.senderName) {
        emitThreadMapPair(hookHit.threadId, hookHit.senderName, hookHit.avatarUrl || '');
        return {
          matched: true,
          source: 'hook-msg',
          senderName: hookHit.senderName,
          avatarUrl: hookHit.avatarUrl || null,
          threadId: hookHit.threadId || null,
          sidebarRowCount: sidebarRows.length,
          scrolled: isScrolled,
          savedTop: initialScrollTop,
          attempt,
        };
      }
      const fiberHit = await probeFiberList(targetBodyNorm);
      if (fiberHit && fiberHit.found && fiberHit.senderName) {
        emitThreadMapPair(fiberHit.threadId, fiberHit.senderName, fiberHit.avatarUrl || '');
        return {
          matched: true,
          source: 'fiber-list',
          senderName: fiberHit.senderName,
          avatarUrl: fiberHit.avatarUrl || null,
          threadId: fiberHit.threadId || null,
          sidebarRowCount: sidebarRows.length,
          scrolled: isScrolled,
          savedTop: initialScrollTop,
          attempt,
        };
      }
    }

    // Step C: skip internal chained setTimeout sleeps inside hidden tab;
    // background.js drives retries & single-step scroll-peek using unthrottled MV3 timers.

    // 3. Top Unread / Just-Updated Row Fallback (Retries 3-5 only)
    const topTwo = sidebarRows.slice(0, 2);
    const topUnreadMatches = topTwo.filter((r) => rowHasFreshHint(r));
    if (attempt >= 3 && topUnreadMatches.length === 1) {
      return finishRowMatch(topUnreadMatches[0], 'dom-unread');
    }

    // Active thread fallback on retry >= 4 ONLY if top 2 rows show no unread badge
    // AND a new incoming bubble appeared in the pane within the last 5 seconds
    if (
      attempt >= 4 &&
      activeThreadId &&
      activeHeader &&
      activeHeader.senderName &&
      topUnreadMatches.length === 0 &&
      bubbleInfo.newBubbleRecent
    ) {
      return {
        matched: true,
        source: 'dom-active',
        senderName: activeHeader.senderName,
        avatarUrl: activeHeader.avatarUrl || null,
        threadId: activeThreadId,
        sidebarRowCount: sidebarRows.length,
        scrolled: isScrolled,
        savedTop: initialScrollTop,
        attempt,
      };
    }

    return {
      matched: false,
      source: 'dom-none',
      sidebarRowCount: sidebarRows.length,
      activeThreadDetected: Boolean(activeThreadId),
      scrolled: isScrolled,
      savedTop: initialScrollTop,
      attempt,
    };
  };
})();
