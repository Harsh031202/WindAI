(() => {
  'use strict';

  if (window !== window.top) return;
  if (window.__windaiIgThreadHook) return;
  window.__windaiIgThreadHook = true;

  const THREAD_URL_RE = /\/api\/graphql|\/graphql/i;
  const NUMERIC_ID_RE = /^\d{10,25}$/;
  const PREFERRED_V2_RE = /^\d{14,20}$/;
  const RECENT_MSGS_MAX = 80;
  const STRINGIFIED_JSON_KEYS = new Set(['payload', 'data', 'value', 'ls_resp', 'body']);
  const LS_CONTACT_OPS = new Set([
    'verifyContactRowExists',
    'deleteThenInsertContact',
    'upsertContact',
    'insertContact',
    'updateContact',
    'syncUpdateContact',
  ]);
  const LS_THREAD_OPS = new Set([
    'deleteThenInsertThread',
    'upsertThread',
    'insertThread',
    'syncUpdateThread',
    'updateThreadSnippet',
    'upsertInboxThread',
    'upsertInboxThreadsRange',
    'verifyThreadRowExists',
  ]);
  const LS_MSG_OPS = new Set([
    'insertMessage',
    'upsertMessage',
    'addMessage',
    'insertAdminMessage',
    'addMessageMetadata',
    'updateThreadSnippet',
  ]);
  const LS_ALL_OPS = new Set([...LS_CONTACT_OPS, ...LS_THREAD_OPS, ...LS_MSG_OPS]);
  const CDN_HINT_RE = /(scontent|cdninstagram|fbcdn)/i;
  const BAD_IMG_RE = /(static\.cdninstagram\.com|\/favicon|favicon\.|apple-touch-icon|placeholder|anonymous)/i;
  const PAYLOAD_HINT_RE =
    /(thread_v2_id|thread_id|threadKey|thread_key|lightspeed|verifyContactRowExists|deleteThenInsertThread|upsertThread|upsertInboxThread|insertMessage|updateThreadSnippet|direct_v2)/i;

  const recentMsgs = [];
  const recentMsgKeys = new Set();
  const contactsMap = new Map(); // contactId -> { contactId, senderName, senderHandle, avatarUrl, updatedAt }
  const threadsMap = new Map(); // threadId -> { threadId, senderName, senderHandle, senderId, avatarUrl, lastText, updatedAt }

  function cleanMsgText(raw) {
    return String(raw || '')
      .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function msgTextMatches(candidateRaw, bodyRaw) {
    const cand = cleanMsgText(candidateRaw);
    const target = cleanMsgText(bodyRaw);
    if (!cand || !target || target.length < 1) return false;
    if (cand === target) return true;
    return cand.includes(target);
  }

  function extractLatestItem(node) {
    if (!node || typeof node !== 'object') return null;
    if (node.last_permanent_item && typeof node.last_permanent_item === 'object') {
      return node.last_permanent_item;
    }
    if (Array.isArray(node.items) && node.items[0] && typeof node.items[0] === 'object') {
      return node.items[0];
    }
    return null;
  }

  function extractLatestSnippetText(node) {
    const item = extractLatestItem(node);
    if (item && typeof item.text === 'string' && item.text.trim()) {
      return item.text.trim();
    }
    if (typeof node.snippet === 'string' && node.snippet.trim()) {
      return node.snippet.trim();
    }
    if (node.last_permanent_item && typeof node.last_permanent_item.snippet === 'string') {
      return node.last_permanent_item.snippet.trim();
    }
    return '';
  }

  function isSentByViewer(node, item, rootViewerId) {
    if (item && item.is_sent_by_viewer === true) return true;
    if (node && node.is_sent_by_viewer === true) return true;
    if (rootViewerId && item && item.user_id && String(item.user_id) === String(rootViewerId)) {
      return true;
    }
    return false;
  }

  function pushRecentMsg(entry) {
    if (!entry || !entry.text || !entry.threadId) return;
    const normText = cleanMsgText(entry.text);
    if (!normText) return;
    const key = `${entry.threadId}|${normText}`;
    if (recentMsgKeys.has(key)) return;
    recentMsgKeys.add(key);
    recentMsgs.push({
      text: normText,
      threadId: entry.threadId,
      senderName: entry.senderName || '',
      avatarUrl: entry.avatarUrl || '',
      ts: Number(entry.ts) || Date.now(),
    });
    while (recentMsgs.length > RECENT_MSGS_MAX) {
      const removed = recentMsgs.shift();
      if (removed) recentMsgKeys.delete(`${removed.threadId}|${removed.text}`);
    }
  }

  function isTargetUrl(rawUrl) {
    if (!rawUrl) return false;
    return THREAD_URL_RE.test(String(rawUrl));
  }

  function normalizeId(val) {
    if (val === null || val === undefined) return '';
    if (Array.isArray(val) && val.length === 2 && (val[0] === 19 || (typeof val[0] === 'number' && val[0] >= 1 && val[0] <= 30))) {
      const inner = String(val[1] ?? '').trim();
      return NUMERIC_ID_RE.test(inner) ? inner : '';
    }
    const s = String(val).trim();
    return NUMERIC_ID_RE.test(s) ? s : '';
  }

  function isGoodPicUrl(url) {
    if (typeof url !== 'string') return false;
    const t = url.trim();
    if (!/^https:\/\//i.test(t)) return false;
    if (BAD_IMG_RE.test(t)) return false;
    return CDN_HINT_RE.test(t);
  }

  function looksLikeName(str) {
    if (typeof str !== 'string') return false;
    const s = str.trim();
    if (s.length < 2 || s.length > 64) return false;
    if (/^https?:\/\//i.test(s) || /^\d+$/.test(s) || LS_ALL_OPS.has(s)) return false;
    if (s.includes('/') || s.includes('{') || s.includes('[') || s.includes('=')) return false;
    return true;
  }

  function toMs(rawTs) {
    const n = Number(rawTs);
    if (!Number.isFinite(n) || n <= 0) return 0;
    if (n > 1e14) return Math.floor(n / 1000);
    if (n > 1e11) return Math.floor(n);
    if (n > 1e9) return Math.floor(n * 1000);
    return 0;
  }

  function extractEntriesFromPayload(root) {
    const entries = [];
    const newRecentMsgs = [];
    const newContacts = [];
    const newThreads = [];
    const seenById = new Map();
    const visited = new WeakSet();
    let visitedNodes = 0;
    const MAX_NODES = 16000;
    const MAX_DEPTH = 16;
    const rootViewerId =
      root && typeof root === 'object'
        ? (root.viewer_id || root.viewerId || root.data?.viewer?.id || '')
        : '';

    function recordContact(cid, senderName, senderHandle, avatarUrl) {
      if (!cid) return;
      const pic = isGoodPicUrl(avatarUrl) ? avatarUrl.trim() : '';
      const name = typeof senderName === 'string' ? senderName.trim() : '';
      const handle = typeof senderHandle === 'string' ? senderHandle.trim() : '';
      if (!name && !handle && !pic) return;
      const prev = contactsMap.get(cid);
      const merged = {
        contactId: cid,
        senderName: name || handle || prev?.senderName || '',
        senderHandle: handle || prev?.senderHandle || '',
        avatarUrl: pic || prev?.avatarUrl || '',
        updatedAt: Date.now(),
      };
      contactsMap.set(cid, merged);
      if (contactsMap.size > 200) {
        const oldest = contactsMap.keys().next().value;
        if (oldest !== undefined) contactsMap.delete(oldest);
      }
      newContacts.push(merged);
    }

    function addEntry(threadId, names, avatarUrl, senderId, lastText) {
      if (!threadId) return;
      const cleanNames = (Array.isArray(names) ? names : [])
        .map((n) => (typeof n === 'string' ? n.trim() : ''))
        .filter((n) => n && n.length <= 100);
      const pic = isGoodPicUrl(avatarUrl) ? avatarUrl.trim() : '';
      const prevThread = threadsMap.get(threadId);
      const mergedThread = {
        threadId,
        senderName: cleanNames[0] || prevThread?.senderName || '',
        senderHandle: cleanNames[1] || prevThread?.senderHandle || '',
        senderId: senderId || prevThread?.senderId || '',
        avatarUrl: pic || prevThread?.avatarUrl || '',
        lastText: (typeof lastText === 'string' && lastText.trim()) || prevThread?.lastText || '',
        updatedAt: Date.now(),
      };
      if (mergedThread.senderName || mergedThread.avatarUrl || mergedThread.lastText || mergedThread.senderId) {
        threadsMap.set(threadId, mergedThread);
        if (threadsMap.size > 150) {
          const oldest = threadsMap.keys().next().value;
          if (oldest !== undefined) threadsMap.delete(oldest);
        }
        newThreads.push(mergedThread);
      }

      if (cleanNames.length === 0) return;

      const existing = seenById.get(threadId);
      if (existing) {
        for (const n of cleanNames) {
          if (!existing.names.includes(n)) existing.names.push(n);
        }
        if (!existing.avatarUrl && pic) existing.avatarUrl = pic;
        return;
      }
      const entry = {
        threadId,
        names: [...new Set(cleanNames)],
        avatarUrl: pic,
      };
      seenById.set(threadId, entry);
      entries.push(entry);
    }

    function harvestLsOp(opName, rawArgs) {
      const isContact = LS_CONTACT_OPS.has(opName);
      const isThread = LS_THREAD_OPS.has(opName);
      const isMsg = LS_MSG_OPS.has(opName);
      if (!isContact && !isThread && !isMsg) return;

      const unwrap = (v) =>
        Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && v[0] >= 1 && v[0] <= 30 ? v[1] : v;

      if (isContact) {
        let cid = '';
        let name = '';
        let handle = '';
        let pic = '';
        for (const raw of rawArgs) {
          const id = normalizeId(raw);
          const a = unwrap(raw);
          if (id && !cid) cid = id;
          else if (typeof a === 'string') {
            if (!pic && isGoodPicUrl(a)) pic = a.trim();
            else if (looksLikeName(a)) {
              if (!name) name = a.trim();
              else if (!handle && !a.includes(' ')) handle = a.trim();
            }
          }
        }
        if (cid) recordContact(cid, name, handle, pic);
      }

      if (isThread) {
        const ids = [];
        let pic = '';
        const strs = [];
        let ts = 0;
        for (const raw of rawArgs) {
          const a = unwrap(raw);
          if (typeof a === 'number' || (typeof a === 'string' && /^\d{10,20}$/.test(a.trim()))) {
            const ms = toMs(a);
            if (ms > 1.5e12 && !ts) {
              ts = ms;
              continue;
            }
          }
          const id = normalizeId(raw);
          if (id) ids.push(id);
          else if (typeof a === 'string') {
            if (!pic && isGoodPicUrl(a)) pic = a.trim();
            else if (a.trim() && a.length <= 240 && !/^https?:\/\//i.test(a) && !LS_ALL_OPS.has(a)) {
              strs.push(a.trim());
            }
          }
        }
        const tid = ids.find((x) => PREFERRED_V2_RE.test(x)) || ids[0] || '';
        const sid = ids.find((x) => x !== tid) || '';
        const nameCand = strs.find((s) => looksLikeName(s)) || '';
        const snippet = strs.find((s) => s !== nameCand) || '';
        if (tid) {
          addEntry(tid, nameCand ? [nameCand] : [], pic, sid, snippet);
          if (opName === 'updateThreadSnippet' && snippet) {
            const msgEntry = {
              text: cleanMsgText(snippet),
              threadId: tid,
              senderId: sid,
              senderName: nameCand,
              avatarUrl: pic,
              ts: ts || Date.now(),
            };
            pushRecentMsg(msgEntry);
            newRecentMsgs.push(msgEntry);
          }
        }
      }

      if (isMsg && opName !== 'updateThreadSnippet') {
        const ids = [];
        let text = '';
        let ts = 0;
        for (const raw of rawArgs) {
          const a = unwrap(raw);
          if (typeof a === 'number' || (typeof a === 'string' && /^\d{10,20}$/.test(a.trim()))) {
            const ms = toMs(a);
            if (ms > 1.5e12 && !ts) {
              ts = ms;
              continue;
            }
          }
          const id = normalizeId(raw);
          if (id) ids.push(id);
          else if (typeof a === 'string') {
            const t = a.trim();
            if (t && t.length <= 500 && !/^https?:\/\//i.test(t) && !LS_ALL_OPS.has(t) && !/^(mid\.|otid|ig_|\$)/i.test(t)) {
              if (!text) text = t;
            }
          }
        }
        const tid = ids.find((x) => PREFERRED_V2_RE.test(x)) || ids[0] || '';
        const sid = ids.find((x) => x !== tid) || '';
        if (tid && text) {
          const c = sid ? contactsMap.get(sid) : null;
          const th = threadsMap.get(tid);
          const msgEntry = {
            text: cleanMsgText(text),
            threadId: tid,
            senderId: sid,
            senderName: c?.senderName || th?.senderName || '',
            avatarUrl: c?.avatarUrl || th?.avatarUrl || '',
            ts: ts || Date.now(),
          };
          pushRecentMsg(msgEntry);
          newRecentMsgs.push(msgEntry);
        }
      }
    }

    function walk(node, depth, parentKey) {
      if (node === null || node === undefined || depth > MAX_DEPTH || visitedNodes > MAX_NODES) return;

      if (typeof node === 'string') {
        const s = node.trim();
        if (
          s.length >= 2 &&
          (s[0] === '{' || s[0] === '[') &&
          (STRINGIFIED_JSON_KEYS.has(parentKey) || PAYLOAD_HINT_RE.test(s))
        ) {
          try {
            const nested = JSON.parse(s);
            walk(nested, depth + 1, parentKey);
          } catch {
            // ignore non-JSON
          }
        }
        return;
      }

      if (typeof node !== 'object') return;
      if (visited.has(node)) return;
      visited.add(node);
      visitedNodes += 1;

      if (Array.isArray(node)) {
        if (node.length >= 2) {
          if (typeof node[0] === 'string' && LS_ALL_OPS.has(node[0])) {
            harvestLsOp(node[0], node.slice(1));
          } else if (typeof node[0] === 'number' && typeof node[1] === 'string' && LS_ALL_OPS.has(node[1])) {
            harvestLsOp(node[1], node.slice(2));
          }
        }
        for (let i = 0; i < node.length && visitedNodes <= MAX_NODES; i += 1) {
          walk(node[i], depth + 1, parentKey);
        }
        return;
      }

      const v2Id = normalizeId(node.thread_v2_id ?? node.threadV2Id);
      const rawThreadId = normalizeId(node.thread_id ?? node.threadId ?? node.thread_fbid ?? node.threadKey ?? node.thread_key);
      const bestId = (v2Id && PREFERRED_V2_RE.test(v2Id) ? v2Id : '') || v2Id || rawThreadId;
      const uid = normalizeId(
        node.interop_messaging_user_fbid ??
          node.fbid_v2 ??
          node.user_id ??
          node.sender_id ??
          node.senderId ??
          node.pk ??
          node.id,
      );

      if (uid && (typeof node.full_name === 'string' || typeof node.username === 'string' || isGoodPicUrl(node.profile_pic_url || node.profilePictureUrl))) {
        recordContact(
          uid,
          node.full_name || node.fullName || node.displayName || '',
          node.username || '',
          node.profile_pic_url || node.profilePictureUrl || node.avatarUrl || '',
        );
      }

      if (bestId) {
        const names = [];
        let avatarUrl = '';
        if (typeof node.thread_title === 'string' && node.thread_title.trim()) {
          names.push(node.thread_title.trim());
        } else if (typeof node.threadTitle === 'string' && node.threadTitle.trim()) {
          names.push(node.threadTitle.trim());
        } else if (typeof node.threadName === 'string' && node.threadName.trim()) {
          names.push(node.threadName.trim());
        }
        const participantIds = [];
        if (Array.isArray(node.users)) {
          for (const u of node.users) {
            if (!u || typeof u !== 'object') continue;
            const uId = normalizeId(u.pk ?? u.id ?? u.fbid_v2 ?? u.interop_messaging_user_fbid ?? u.user_id);
            const uFull = typeof u.full_name === 'string' ? u.full_name.trim() : '';
            const uName = typeof u.username === 'string' ? u.username.trim() : '';
            const uPic = typeof u.profile_pic_url === 'string' ? u.profile_pic_url : '';
            if (uFull) names.push(uFull);
            if (uName) names.push(uName);
            if (!avatarUrl && isGoodPicUrl(uPic)) avatarUrl = uPic;
            if (uId) {
              participantIds.push(uId);
              recordContact(uId, uFull, uName, uPic);
            }
          }
        }
        if (typeof node.full_name === 'string' && node.full_name.trim()) names.push(node.full_name.trim());
        if (typeof node.username === 'string' && node.username.trim()) names.push(node.username.trim());
        if (!avatarUrl && isGoodPicUrl(node.profile_pic_url || node.threadPictureUrl || node.avatarUrl)) {
          avatarUrl = node.profile_pic_url || node.threadPictureUrl || node.avatarUrl;
        }

        const snippet = extractLatestSnippetText(node);
        if (names.length > 0 || avatarUrl || snippet) {
          addEntry(bestId, names, avatarUrl, uid || participantIds[0] || '', snippet);
          // Also index alternate thread_id -> same thread metadata so WS messages using either ID resolve
          if (rawThreadId && rawThreadId !== bestId) {
            addEntry(rawThreadId, names, avatarUrl, uid || participantIds[0] || '', snippet);
          }
          const latestItem = extractLatestItem(node);
          if (snippet && !isSentByViewer(node, latestItem, rootViewerId)) {
            const rawTs = latestItem?.timestamp || node.last_activity_at || Date.now();
            const tsMs = toMs(rawTs) || Date.now();
            const msgEntry = {
              text: cleanMsgText(snippet),
              threadId: bestId,
              senderId: normalizeId(latestItem?.user_id ?? uid ?? participantIds[0]),
              senderName: names[0] || '',
              avatarUrl,
              ts: tsMs,
            };
            pushRecentMsg(msgEntry);
            newRecentMsgs.push(msgEntry);
          }
        }
      }

      const keys = Object.keys(node);
      for (let i = 0; i < keys.length && visitedNodes <= MAX_NODES; i += 1) {
        const k = keys[i];
        walk(node[k], depth + 1, k.toLowerCase());
      }
    }

    walk(root, 0, '');
    return { entries, recentMsgs: newRecentMsgs, contacts: newContacts, threads: newThreads };
  }

  function emitEntries(result) {
    const entries = Array.isArray(result) ? result : result?.entries;
    const msgs = Array.isArray(result?.recentMsgs) ? result.recentMsgs : [];
    const contacts = Array.isArray(result?.contacts) ? result.contacts : [];
    const threads = Array.isArray(result?.threads) ? result.threads : [];
    if (Array.isArray(entries) && entries.length > 0) {
      try {
        window.postMessage(
          {
            source: 'windai-ig-threads',
            entries: entries.slice(0, 60),
          },
          window.location.origin || '*',
        );
      } catch {
        // ignore
      }
    }
    if (msgs.length > 0) {
      try {
        window.postMessage(
          {
            source: 'windai-ig-recent-msgs',
            entries: msgs.slice(0, 60),
          },
          window.location.origin || '*',
        );
      } catch {
        // ignore
      }
    }
    if (contacts.length > 0 || threads.length > 0) {
      try {
        window.postMessage(
          {
            source: 'windai-ig-lookup-upsert',
            users: contacts.slice(0, 80),
            threads: threads.slice(0, 60),
          },
          window.location.origin || '*',
        );
        window.postMessage(
          {
            __windaiInstaCache: true,
            threads: threads.slice(0, 40),
            contacts: contacts.slice(0, 60),
            recentMsgs: msgs.slice(-30),
          },
          window.location.origin || '*',
        );
      } catch {
        // ignore
      }
    }
  }

  function processJsonText(text) {
    if (!text || typeof text !== 'string') return;
    try {
      const cleaned = text.startsWith('for (;;);') ? text.slice(9) : text;
      const parsed = JSON.parse(cleaned);
      const result = extractEntriesFromPayload(parsed);
      if (
        result.entries.length > 0 ||
        result.recentMsgs.length > 0 ||
        result.contacts.length > 0 ||
        result.threads.length > 0
      ) {
        emitEntries(result);
      }
    } catch {
      // ignore non-JSON or malformed response
    }
  }

  // 0. Scan initial <script type="application/json"> SSR blocks on /direct/ load
  let ssrScanned = false;
  function scanSsrScriptBlocks() {
    if (!String(window.location.pathname || '').startsWith('/direct')) return;
    const scripts = document.querySelectorAll('script[type="application/json"]');
    for (let i = 0; i < scripts.length; i += 1) {
      const sc = scripts[i];
      if (!sc || sc.__windaiScanned) continue;
      const txt = sc.textContent || '';
      if (txt.length < 30 || txt.length > 2 * 1024 * 1024) continue;
      const lower = txt.toLowerCase();
      if (!lower.includes('direct') && !lower.includes('lightspeed') && !lower.includes('thread')) continue;
      sc.__windaiScanned = true;
      processJsonText(txt);
    }
  }
  function scheduleSsrScan() {
    if (ssrScanned) return;
    ssrScanned = true;
    scanSsrScriptBlocks();
    setTimeout(scanSsrScriptBlocks, 1500);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scheduleSsrScan, { once: true });
  } else {
    scheduleSsrScan();
  }

  // 1. Passive window.fetch tap
  try {
    const origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      window.fetch = function windaiIgFetch(input, init) {
        const promise = origFetch.apply(this, arguments);
        try {
          const rawUrl = typeof input === 'string' ? input : input?.url || '';
          if (isTargetUrl(rawUrl)) {
            promise
              .then((res) => {
                if (!res || !res.ok || typeof res.clone !== 'function') return;
                res
                  .clone()
                  .text()
                  .then((txt) => {
                    if (txt && PAYLOAD_HINT_RE.test(txt)) {
                      processJsonText(txt);
                    }
                  })
                  .catch(() => {});
              })
              .catch(() => {});
          }
        } catch {
          // never affect Instagram fetch
        }
        return promise;
      };
    }
  } catch {
    // ignore
  }

  // 2. Passive XMLHttpRequest tap
  try {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function windaiIgXhrOpen(method, url) {
      try {
        this.__windaiIgUrl = url ? String(url) : '';
      } catch {
        this.__windaiIgUrl = '';
      }
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function windaiIgXhrSend() {
      try {
        if (this.__windaiIgUrl && isTargetUrl(this.__windaiIgUrl)) {
          this.addEventListener(
            'load',
            () => {
              try {
                if (this.responseType === 'json' && this.response && typeof this.response === 'object') {
                  const result = extractEntriesFromPayload(this.response);
                  if (result.entries.length > 0 || result.recentMsgs.length > 0) emitEntries(result);
                } else if (this.responseType === '' || this.responseType === 'text') {
                  const txt = typeof this.responseText === 'string' ? this.responseText : '';
                  if (txt && PAYLOAD_HINT_RE.test(txt)) {
                    processJsonText(txt);
                  }
                }
              } catch {
                // ignore
              }
            },
            { once: true },
          );
        }
      } catch {
        // never affect Instagram XHR
      }
      return origSend.apply(this, arguments);
    };
  } catch {
    // ignore
  }

  // 3. React Fiber probe for live sidebar rows
  function findThreadIdInObject(obj, depth, visited) {
    if (!obj || typeof obj !== 'object' || depth > 5 || visited.has(obj)) return '';
    visited.add(obj);

    const preferredKeys = ['thread_v2_id', 'ig_thread_id', 'threadId', 'thread_id', 'threadKey'];
    for (const k of preferredKeys) {
      if (Object.prototype.hasOwnProperty.call(obj, k)) {
        const id = normalizeId(obj[k]);
        if (id) return id;
      }
    }

    const keys = Object.keys(obj);
    for (let i = 0; i < Math.min(keys.length, 25); i += 1) {
      const k = keys[i];
      if (k === 'children' || k === '_owner' || k === '_store' || k === 'stateNode' || k === 'return' || k === 'sibling' || k === 'alternate') {
        continue;
      }
      const v = obj[k];
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const found = findThreadIdInObject(v, depth + 1, visited);
        if (found) return found;
      }
    }
    return '';
  }

  function probeElementForThreadId(el) {
    if (!el) return '';
    const allKeys = Object.keys(el);
    let fiber = null;
    for (const k of allKeys) {
      if (k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')) {
        fiber = el[k];
        break;
      }
    }
    // Check direct __reactProps$ first
    for (const k of allKeys) {
      if (k.startsWith('__reactProps$') && el[k]) {
        const found = findThreadIdInObject(el[k], 0, new WeakSet());
        if (found) return found;
      }
    }

    let cur = fiber;
    for (let level = 0; level < 15 && cur; level += 1) {
      if (cur.memoizedProps) {
        const found = findThreadIdInObject(cur.memoizedProps, 0, new WeakSet());
        if (found) return found;
      }
      if (cur.pendingProps) {
        const found = findThreadIdInObject(cur.pendingProps, 0, new WeakSet());
        if (found) return found;
      }
      cur = cur.return;
    }
    return '';
  }

  function searchThreadArraysInFiberValue(rootVal, targetBody, visited) {
    const queue = [{ val: rootVal, depth: 0 }];
    let steps = 0;
    const MAX_STEPS = 1200;

    while (queue.length > 0 && steps < MAX_STEPS) {
      steps += 1;
      const { val, depth } = queue.shift();
      if (!val || typeof val !== 'object' || depth > 8 || visited.has(val)) continue;
      visited.add(val);

      if (Array.isArray(val)) {
        for (let i = 0; i < Math.min(val.length, 40); i += 1) {
          const item = val[i];
          if (!item || typeof item !== 'object') continue;
          const v2 = normalizeId(item.thread_v2_id);
          const tid = (v2 && PREFERRED_V2_RE.test(v2) ? v2 : '') || v2 || normalizeId(item.thread_id) || normalizeId(item.ig_thread_id);
          if (tid) {
            const snippet = extractLatestSnippetText(item);
            if (snippet && msgTextMatches(snippet, targetBody)) {
              let senderName = '';
              let avatarUrl = '';
              if (typeof item.thread_title === 'string' && item.thread_title.trim()) {
                senderName = item.thread_title.trim();
              }
              if (Array.isArray(item.users)) {
                for (const u of item.users) {
                  if (!u || typeof u !== 'object') continue;
                  if (!senderName && typeof u.full_name === 'string' && u.full_name.trim()) {
                    senderName = u.full_name.trim();
                  }
                  if (!senderName && typeof u.username === 'string' && u.username.trim()) {
                    senderName = u.username.trim();
                  }
                  if (!avatarUrl && typeof u.profile_pic_url === 'string' && /^https:\/\//i.test(u.profile_pic_url)) {
                    avatarUrl = u.profile_pic_url;
                  }
                }
              }
              return {
                found: true,
                senderName,
                avatarUrl,
                threadId: tid,
              };
            }
          }
          if (depth < 7) queue.push({ val: item, depth: depth + 1 });
        }
        continue;
      }

      const keys = Object.keys(val);
      for (let i = 0; i < Math.min(keys.length, 30); i += 1) {
        const k = keys[i];
        if (k === 'children' || k === '_owner' || k === '_store' || k === 'stateNode' || k === 'return' || k === 'sibling' || k === 'alternate') {
          continue;
        }
        const v = val[k];
        if (v && typeof v === 'object') {
          queue.push({ val: v, depth: depth + 1 });
        }
      }
    }
    return null;
  }

  function probeSidebarFiberList(body) {
    const targetBody = cleanMsgText(body);
    if (!targetBody) return { found: false };
    const maxLeft = window.innerWidth * 0.45;
    const candidates = Array.from(
      document.querySelectorAll('a[href*="/direct/t/"], [role="list"], [role="listitem"], [role="navigation"]'),
    ).filter((el) => {
      try {
        const r = el.getBoundingClientRect();
        return r.width > 80 && r.height > 40 && r.left < maxLeft;
      } catch {
        return false;
      }
    });

    const visited = new Set();
    for (let c = 0; c < Math.min(candidates.length, 6); c += 1) {
      let cur = null;
      const el = candidates[c];
      for (const k of Object.keys(el)) {
        if (k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')) {
          cur = el[k];
          break;
        }
      }
      for (let level = 0; level < 30 && cur; level += 1) {
        if (cur.memoizedProps) {
          const hit = searchThreadArraysInFiberValue(cur.memoizedProps, targetBody, visited);
          if (hit) return hit;
        }
        if (cur.memoizedState) {
          const hit = searchThreadArraysInFiberValue(cur.memoizedState, targetBody, visited);
          if (hit) return hit;
        }
        cur = cur.return;
      }
    }
    return { found: false };
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.source === 'windai-ig-probe-row') {
      const requestId = typeof data.requestId === 'string' ? data.requestId : '';
      if (!requestId) return;

      let threadId = '';
      try {
        const targetEl = document.querySelector('[data-windai-probe]');
        if (targetEl) {
          threadId = probeElementForThreadId(targetEl);
        }
      } catch {
        threadId = '';
      }

      try {
        window.postMessage(
          {
            source: 'windai-ig-probe-row-result',
            requestId,
            threadId,
          },
          window.location.origin || '*',
        );
      } catch {
        // ignore
      }
      return;
    }

    if (data.source === 'windai-ig-probe-list') {
      const reqId = typeof data.reqId === 'string' ? data.reqId : '';
      if (!reqId) return;
      let res = { found: false };
      try {
        res = probeSidebarFiberList(data.body || '');
      } catch {
        res = { found: false };
      }
      try {
        window.postMessage(
          {
            source: 'windai-ig-probe-list-result',
            reqId,
            ...res,
          },
          window.location.origin || '*',
        );
      } catch {
        // ignore
      }
    }
  });
})();
