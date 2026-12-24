(() => {
  'use strict';

  // Passive Instagram WebSocket observer (lightspeed & chat) + DOM contact cache.
  // Never mutates, delays, or blocks Instagram frames; zero REST/fetch/XHR calls.
  if (window.__windaiWsHooked) return;
  window.__windaiWsHooked = true;
  window.__windaiInstaBridge = true;

  const MAX_FRAME_BYTES = 2 * 1024 * 1024; // 2 MB cap
  const MAX_INFLATE_BYTES = 4 * 1024 * 1024; // 4 MB inflated safety cap
  const MAX_CACHE_ENTRIES = 120;
  const MAX_CONTACTS = 200;
  const MAX_RECENT_MSGS = 80;
  const SNAPSHOT_DEBOUNCE_MS = 350;
  const DOM_OBSERVE_THROTTLE_MS = 1800;
  const DIAG_INTERVAL_MS = 10000;
  const DIAG_EARLY_FRAMES = 5;
  const RECENT_DM_WINDOW_MS = 30000;

  const LS_CONTACT_OPS = new Set([
    'verifyContactRowExists',
    'deleteThenInsertContact',
    'upsertContact',
    'insertContact',
    'updateContact',
    'syncUpdateContact',
    'verifyContactRowExistsV2',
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
    'deleteThenInsertIgThreadInfo',
  ]);
  const LS_MSG_OPS = new Set([
    'insertMessage',
    'upsertMessage',
    'addMessage',
    'insertAdminMessage',
    'addMessageMetadata',
    'updateThreadSnippet',
    'insertBlobAttachment',
    'insertXmaAttachment',
  ]);
  const LS_OPS = Array.from(new Set([...LS_CONTACT_OPS, ...LS_THREAD_OPS, ...LS_MSG_OPS]));
  const LS_OP_SET = new Set(LS_OPS);
  const STRINGIFIED_JSON_KEYS = new Set(['payload', 'data', 'value', 'ls_resp', 'body', 'delta', 'message', 'json']);
  const SAMPLE_OP_RE = /^[a-zA-Z_][a-zA-Z0-9_]{3,40}$/;
  const MQTT_TOPIC_RE = /\/(?:ls_resp|ls_req|ig_message_sync|t_ms|graphql|ig_send_message_response|realtime_sub)[a-zA-Z0-9_\/-]*/;
  const PREFERRED_V2_RE = /^\d{14,22}$/;
  const ZLIB_MAGICS = [0x9c, 0xda, 0x01, 0x5e];
  const IMG_URL_RE = /^https:\/\/[^\s"'<>]+/i;
  const CDN_HINT_RE = /(scontent|cdninstagram|fbcdn)/i;
  const BAD_IMG_RE = /(static\.cdninstagram\.com|\/favicon|favicon\.|apple-touch-icon|placeholder|anonymous)/i;
  const GENERIC_ALERT_RE =
    /(sent a reel|sent a post|sent an attachment|sent you a message|sent a photo|sent a video|sent a voice message|liked a message|shared a reel|shared a post|reacted to|new notification)/i;

  const contactsMap = new Map(); // contactId -> { contactId, senderName, senderHandle, avatarUrl, updatedAt }
  const threadCache = new Map(); // threadId -> { threadId, threadName, senderName, senderHandle, avatarUrl, lastText, recentTexts, senderId, updatedAt, isUnread }
  const recentMessages = []; // ring buffer (last 40): { threadId, senderId, text, timestamp }
  const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

  let snapshotTimer = null;
  let lastDomScanMs = 0;
  let decodedFrameCount = 0;
  let lastDiagMs = 0;

  function normText(raw) {
    return String(raw || '')
      .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
      .trim()
      .replace(/\s+/g, ' ');
  }

  function normLower(raw) {
    return normText(raw).toLowerCase();
  }

  function isGoodAvatarUrl(url) {
    if (typeof url !== 'string') return false;
    const trimmed = url.trim();
    if (!IMG_URL_RE.test(trimmed)) return false;
    if (!CDN_HINT_RE.test(trimmed)) return false;
    if (BAD_IMG_RE.test(trimmed)) return false;
    return true;
  }

  function isNumericId(val) {
    if (val === null || val === undefined) return false;
    const s = String(val).trim();
    return /^\d{5,30}$/.test(s);
  }

  function toEpochMs(val) {
    const n = Number(val || 0);
    if (!Number.isFinite(n) || n <= 0) return 0;
    if (n > 1e14) return Math.round(n / 1000);
    if (n > 1e11) return Math.round(n);
    if (n > 1e9) return Math.round(n * 1000);
    return 0;
  }

  function lruSet(map, key, value, maxSize) {
    if (map.has(key)) map.delete(key);
    map.set(key, value);
    while (map.size > maxSize) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  function upsertContact(entry) {
    if (!entry) return false;
    const cid = String(entry.contactId || '').trim();
    if (!cid) return false;
    const prev = contactsMap.get(cid);
    const senderName = normText(entry.senderName) || prev?.senderName || '';
    const senderHandle = normText(entry.senderHandle) || prev?.senderHandle || '';
    const avatarUrl = isGoodAvatarUrl(entry.avatarUrl) ? entry.avatarUrl.trim() : prev?.avatarUrl || '';
    if (!senderName && !senderHandle && !avatarUrl) return false;
    const merged = {
      contactId: cid,
      senderName: senderName || senderHandle,
      senderHandle,
      avatarUrl,
      updatedAt: Date.now(),
    };
    lruSet(contactsMap, cid, merged, MAX_CONTACTS);
    return true;
  }

  function upsertThread(entry) {
    if (!entry || !entry.threadId) return false;
    const tid = String(entry.threadId).trim();
    if (!tid) return false;
    const existing = threadCache.get(tid);
    const senderName = normText(entry.senderName || entry.threadName) || (existing ? existing.senderName : '');
    const senderHandle = normText(entry.senderHandle) || (existing ? existing.senderHandle : '');
    const avatarUrl =
      entry.avatarUrl && isGoodAvatarUrl(entry.avatarUrl)
        ? entry.avatarUrl.trim()
        : existing
          ? existing.avatarUrl
          : '';
    const lastText = normText(entry.lastText) || (existing ? existing.lastText : '');
    const senderId = entry.senderId ? String(entry.senderId).trim() : existing?.senderId || '';
    const merged = {
      threadId: tid,
      threadName: normText(entry.threadName) || senderName,
      senderName,
      senderHandle,
      avatarUrl,
      lastText,
      senderId,
      recentTexts: Array.from(
        new Set([
          ...(Array.isArray(entry.recentTexts) ? entry.recentTexts.map(normText).filter(Boolean) : []),
          ...(lastText ? [lastText] : []),
          ...(existing && Array.isArray(existing.recentTexts) ? existing.recentTexts : []),
        ]),
      ).slice(0, 10),
      updatedAt: Math.max(
        Number(entry.updatedAt) || 0,
        existing ? existing.updatedAt : 0,
        Date.now(),
      ),
      isUnread: typeof entry.isUnread === 'boolean' ? entry.isUnread : Boolean(existing && existing.isUnread),
    };
    if (!merged.senderName && !merged.senderHandle && !merged.avatarUrl && !merged.lastText && !merged.senderId) {
      return false;
    }
    lruSet(threadCache, tid, merged, MAX_CACHE_ENTRIES);
    return true;
  }

  function getViewerUserId() {
    try {
      const m = document.cookie.match(/(?:^|;\s*)ds_user_id=(\d+)/);
      return m ? m[1] : '';
    } catch {
      return '';
    }
  }

  function emitImmediateRecentMsg(msg) {
    if (!msg || (!msg.text && !msg.threadId)) return;
    const tid = msg.threadId ? String(msg.threadId).trim() : '';
    const v2Tid = msg.threadV2Id ? String(msg.threadV2Id).trim() : '';
    const bestTid = (v2Tid && PREFERRED_V2_RE.test(v2Tid) ? v2Tid : '') || v2Tid || tid;
    const sid = msg.senderId ? String(msg.senderId).trim() : '';
    const thread = threadCache.get(bestTid) || (tid ? threadCache.get(tid) : null);
    const contact = sid
      ? contactsMap.get(sid)
      : thread?.senderId
        ? contactsMap.get(thread.senderId)
        : null;
    const senderName =
      msg.senderName ||
      contact?.senderName ||
      contact?.senderHandle ||
      thread?.senderName ||
      thread?.threadName ||
      thread?.senderHandle ||
      '';
    const avatarUrl = msg.avatarUrl || contact?.avatarUrl || thread?.avatarUrl || '';
    const entry = {
      text: normText(msg.text),
      snippet: normText(msg.snippet || ''),
      threadId: tid || bestTid,
      threadV2Id: v2Tid || (PREFERRED_V2_RE.test(bestTid) ? bestTid : ''),
      senderId: sid,
      senderName,
      avatarUrl,
      timestampMs: Number(msg.timestampMs || msg.timestamp) || Date.now(),
      receivedAt: Date.now(),
      ts: Number(msg.timestampMs || msg.timestamp) || Date.now(),
    };
    try {
      window.postMessage(
        {
          source: 'windai-ig-ws-msg',
          entries: [entry],
        },
        window.location.origin || '*',
      );
      window.postMessage(
        {
          source: 'windai-ig-recent-msgs',
          entries: [entry],
        },
        window.location.origin || '*',
      );
    } catch {
      // ignore
    }
  }

  function pushRecentMessage(entry) {
    if (!entry) return false;
    const threadId = entry.threadId ? String(entry.threadId).trim() : '';
    const threadV2Id = entry.threadV2Id ? String(entry.threadV2Id).trim() : '';
    const senderId = entry.senderId ? String(entry.senderId).trim() : '';
    const text = normText(entry.text);
    const timestamp = toEpochMs(entry.timestamp) || Date.now();
    if (!threadId && !threadV2Id && !senderId && !text) return false;

    const viewerId = getViewerUserId();
    if (entry.isSentByViewer === true || (viewerId && senderId && senderId === viewerId)) {
      return false;
    }

    const bestTid = (threadV2Id && PREFERRED_V2_RE.test(threadV2Id) ? threadV2Id : '') || threadV2Id || threadId;

    // Deduplicate identical recent record
    const dup = recentMessages.find(
      (m) =>
        m.threadId === bestTid &&
        m.senderId === senderId &&
        m.text === text &&
        Math.abs(m.timestamp - timestamp) < 2000,
    );
    if (dup) return false;

    const rec = {
      threadId: bestTid,
      threadV2Id: threadV2Id || (PREFERRED_V2_RE.test(bestTid) ? bestTid : ''),
      senderId,
      senderName: normText(entry.senderName) || '',
      avatarUrl: isGoodAvatarUrl(entry.avatarUrl) ? entry.avatarUrl.trim() : '',
      text,
      snippet: normText(entry.snippet || ''),
      timestamp,
      timestampMs: Number(entry.timestampMs) || timestamp,
      receivedAt: Date.now(),
    };
    recentMessages.push(rec);
    while (recentMessages.length > MAX_RECENT_MSGS) {
      recentMessages.shift();
    }
    if (bestTid && (text || senderId || rec.senderName || rec.avatarUrl)) {
      upsertThread({
        threadId: bestTid,
        senderName: rec.senderName,
        avatarUrl: rec.avatarUrl,
        lastText: text,
        senderId,
        updatedAt: timestamp,
      });
    }
    if (text) {
      emitImmediateRecentMsg(rec);
    }
    return true;
  }

  function scheduleSnapshotPush() {
    if (snapshotTimer !== null) return;
    snapshotTimer = setTimeout(() => {
      snapshotTimer = null;
      const list = Array.from(threadCache.values())
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 40);
      const contacts = Array.from(contactsMap.values())
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 60);
      if (list.length === 0 && contacts.length === 0 && recentMessages.length === 0) return;
      try {
        window.postMessage(
          {
            __windaiInstaCache: true,
            threads: list,
            contacts,
            recentMsgs: recentMessages.slice(-40),
          },
          window.location.origin || '*',
        );
        const mapEntries = [];
        for (const t of list) {
          if (!t || !/^\d{10,25}$/.test(String(t.threadId || ''))) continue;
          const names = [];
          if (t.senderName) names.push(t.senderName);
          if (t.threadName && !names.includes(t.threadName)) names.push(t.threadName);
          if (t.senderHandle && !names.includes(t.senderHandle)) names.push(t.senderHandle);
          if (names.length > 0) {
            mapEntries.push({
              threadId: String(t.threadId),
              names,
              avatarUrl: t.avatarUrl || '',
            });
          }
        }
        if (mapEntries.length > 0) {
          window.postMessage(
            {
              source: 'windai-ig-threads',
              entries: mapEntries.slice(0, 60),
            },
            window.location.origin || '*',
          );
        }
      } catch {
        // ignore
      }
    }, SNAPSHOT_DEBOUNCE_MS);
  }

  function sanitizeDiagKey(raw) {
    const s = String(raw || '').trim();
    if (!s || s.length > 48) return '';
    if (!/^[a-zA-Z_$][a-zA-Z0-9_$-]*$/.test(s)) return '';
    return s;
  }

  function emitDiag(socketKind, byteLen, inflated, hasJson, detectedOps, schemaMeta, frameNewMsgs) {
    // Skip noisy keepalive frames (byteLen <= 100)
    if (Number(byteLen) <= 100) return;
    decodedFrameCount += 1;
    const now = Date.now();
    const shouldLog =
      decodedFrameCount <= DIAG_EARLY_FRAMES || now - lastDiagMs >= DIAG_INTERVAL_MS;
    if (!shouldLog) return;
    lastDiagMs = now;

    // Strictly privacy-safe diagnostic payload — NEVER text, usernames, URLs, numeric IDs, or cookies.
    const diag = {
      socket: socketKind,
      byteLen: Number(byteLen) || 0,
      inflated: Boolean(inflated),
      hasJson: Boolean(hasJson),
      detectedOps: Array.from(detectedOps).slice(0, 12),
      contactsCached: contactsMap.size,
      threadsCached: threadCache.size,
      recentMsgs: recentMessages.length,
    };
    if (detectedOps.size === 0 && schemaMeta) {
      diag.topic = schemaMeta.topic || '';
      diag.outerKeys = Array.from(schemaMeta.outerKeys || []).slice(0, 8);
      diag.payloadKeys = Array.from(schemaMeta.payloadKeys || []).slice(0, 8);
      diag.sampleOps = Array.from(schemaMeta.sampleOps || []).slice(0, 12);
      if (schemaMeta.payloadShape) {
        diag.payloadShape = schemaMeta.payloadShape;
      }
    }
    // Gate decodedSchema on 0 new messages extracted from this frame (even if mqttContact fired)
    if (Number(byteLen) > 500 && Number(frameNewMsgs || 0) === 0 && schemaMeta?.decodedSchema) {
      diag.decodedSchema = schemaMeta.decodedSchema;
    }
    if (schemaMeta?.senderKeys && schemaMeta.senderKeys.length > 0) {
      diag.senderKeys = schemaMeta.senderKeys.slice(0, 12);
    }
    try {
      window.postMessage(
        {
          __windaiInstaLog: true,
          line: `ig-ws ${JSON.stringify(diag)}`,
        },
        window.location.origin || '*',
      );
    } catch {
      // ignore
    }
  }

  function resolveContactAndThread(threadId, senderId, fallbackText) {
    const tid = threadId ? String(threadId).trim() : '';
    const sid = senderId ? String(senderId).trim() : '';
    const thread = tid ? threadCache.get(tid) : null;
    const contact = sid
      ? contactsMap.get(sid)
      : thread?.senderId
        ? contactsMap.get(thread.senderId)
        : null;

    const senderName =
      contact?.senderName ||
      contact?.senderHandle ||
      thread?.senderName ||
      thread?.threadName ||
      thread?.senderHandle ||
      '';
    const senderHandle = contact?.senderHandle || thread?.senderHandle || '';
    const avatarUrl = contact?.avatarUrl || thread?.avatarUrl || '';
    if (!senderName && !senderHandle && !avatarUrl) return null;

    return {
      threadId: tid || thread?.threadId || '',
      senderId: sid || thread?.senderId || '',
      senderName: senderName || senderHandle,
      senderHandle,
      avatarUrl,
      lastText: fallbackText || thread?.lastText || '',
      updatedAt: Math.max(thread?.updatedAt || 0, contact?.updatedAt || 0, Date.now()),
    };
  }

  function matchFromCache(bodyHint, launchUrlHint) {
    const now = Date.now();
    const launchMatch = String(launchUrlHint || '').match(/\/direct\/t\/(\d+)/i);
    const launchTid = launchMatch ? launchMatch[1] : '';
    if (launchTid) {
      const exact = resolveContactAndThread(launchTid, '', '');
      if (exact && (exact.senderName || exact.senderHandle)) return exact;
    }

    const targetBody = normLower(bodyHint);
    const isMeaningfulBody =
      targetBody.length >= 1 &&
      !GENERIC_ALERT_RE.test(targetBody) &&
      !targetBody.startsWith('from ');

    const textMatches = (raw) => {
      const lt = normLower(raw);
      if (!lt || !targetBody) return false;
      if (lt === targetBody) return true;
      if (targetBody.length <= 2) return false;
      return lt.includes(targetBody) || (lt.length >= 3 && targetBody.includes(lt));
    };

    // 1. Check recent messages ring buffer by body text
    if (isMeaningfulBody) {
      for (let i = recentMessages.length - 1; i >= 0; i -= 1) {
        const msg = recentMessages[i];
        if (msg.text && textMatches(msg.text)) {
          const resolved = resolveContactAndThread(msg.threadId, msg.senderId, msg.text);
          if (resolved) return resolved;
        }
      }
    }

    // 2. Check threads map by lastText/recentTexts
    const entries = Array.from(threadCache.values()).sort((a, b) => b.updatedAt - a.updatedAt);
    if (isMeaningfulBody) {
      for (const e of entries) {
        const pool = [e.lastText || '', ...(Array.isArray(e.recentTexts) ? e.recentTexts : [])];
        if (pool.some(textMatches)) {
          const resolved = resolveContactAndThread(e.threadId, e.senderId, e.lastText);
          if (resolved) return resolved;
        }
      }
    }

    // 3. Fallback: newest incoming DM within 15s (from WS ring buffer)
    for (let i = recentMessages.length - 1; i >= 0; i -= 1) {
      const msg = recentMessages[i];
      if (now - msg.timestamp <= RECENT_DM_WINDOW_MS) {
        const resolved = resolveContactAndThread(msg.threadId, msg.senderId, msg.text);
        if (resolved) return resolved;
      }
    }

    return null;
  }

  // ---- Lightspeed & Instagram MQTT JSON harvesting ----

  function unwrapLsInt(v) {
    if (v === null || v === undefined) return '';
    if (Array.isArray(v) && v.length === 2 && (v[0] === 19 || (typeof v[0] === 'number' && v[0] >= 1 && v[0] <= 30))) {
      const inner = v[1];
      if (typeof inner === 'string' && /^\d{5,45}$/.test(inner.trim())) return inner.trim();
      if (typeof inner === 'number' && Number.isFinite(inner) && inner > 0) return String(Math.trunc(inner));
      return '';
    }
    if (typeof v === 'string' && /^\d{10,45}$/.test(v.trim())) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v) && v >= 1e9) return String(Math.trunc(v));
    return '';
  }

  function extractThreadIdFromString(raw) {
    if (typeof raw !== 'string' || raw.length < 8) return { threadV2Id: '', threadId: '' };
    let threadV2Id = '';
    let threadId = '';
    const v2Query = raw.match(/direct_v2\?[^"'&\s]*\bid=(\d{14,22})/i);
    if (v2Query) threadV2Id = v2Query[1];
    const pathMatch = raw.match(/(?:\/direct_v2)?\/threads\/(\d{10,45})/i);
    if (pathMatch) {
      const id = pathMatch[1];
      if (PREFERRED_V2_RE.test(id) && !threadV2Id) threadV2Id = id;
      else if (!threadId) threadId = id;
    }
    return { threadV2Id, threadId };
  }

  function unwrapLsArg(val) {
    if (Array.isArray(val) && val.length === 2 && typeof val[0] === 'number' && val[0] >= 1 && val[0] <= 30) {
      return val[1];
    }
    return val;
  }

  function pickPreferredId(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return '';
    const v2 = ids.find((id) => PREFERRED_V2_RE.test(id));
    return v2 || ids[0] || '';
  }

  const BASE64_LIKE_RE = /^[A-Za-z0-9+/=_-]{16,}$/;
  const LS_PROC_OP_RE = /^[a-zA-Z_][a-zA-Z0-9_]{2,50}$/;

  function makeSyntaxPreview(str) {
    if (typeof str !== 'string') return '';
    return str.slice(0, 48).replace(/[A-Za-z0-9]+/g, 'a');
  }

  function stripJsonHijack(str) {
    const s = String(str || '').trim();
    return s.startsWith('for (;;);') ? s.slice(9).trim() : s;
  }

  function decodeBase64ToBytes(raw) {
    try {
      let b64 = raw.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
      const pad = b64.length % 4;
      if (pad === 2) b64 += '==';
      else if (pad === 3) b64 += '=';
      else if (pad === 1) return null;
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        out[i] = bin.charCodeAt(i);
      }
      return out;
    } catch {
      return null;
    }
  }

  function hasZlibMagic(bytes) {
    return Boolean(bytes && bytes.byteLength >= 2 && bytes[0] === 0x78 && ZLIB_MAGICS.includes(bytes[1]));
  }

  function hasGzipMagic(bytes) {
    return Boolean(bytes && bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b);
  }

  async function inflateExactPayload(bytes) {
    if (!bytes || bytes.byteLength < 2) return null;
    if (hasZlibMagic(bytes)) {
      const inf = await tryInflateBytes(bytes, 'deflate');
      if (inf && inf.byteLength > 0) return inf;
      if (bytes.byteLength > 2) {
        const rawInf = await tryInflateBytes(bytes.subarray(2), 'deflate-raw');
        if (rawInf && rawInf.byteLength > 0) return rawInf;
      }
    } else if (hasGzipMagic(bytes)) {
      const inf = await tryInflateBytes(bytes, 'gzip');
      if (inf && inf.byteLength > 0) return inf;
    }
    return null;
  }

  function extractEmbeddedJson(str) {
    if (typeof str !== 'string' || str.length < 2) return [];
    const results = [];
    const len = str.length;
    let i = 0;

    // Prefer starting at '[{' (classic Iris/Direct v2 binary-prefixed JSON array),
    // falling back to first '{' or '[' followed by '"'
    const tryExtractAt = (startIdx) => {
      const openCh = str.charCodeAt(startIdx);
      if (openCh !== 123 && openCh !== 91) return -1;
      const closeCh = openCh === 123 ? 125 : 93;
      let depth = 0;
      let inStr = false;
      let esc = false;
      const limit = Math.min(len, startIdx + 350000);
      for (let j = startIdx; j < limit; j += 1) {
        const c = str.charCodeAt(j);
        if (inStr) {
          if (esc) {
            esc = false;
          } else if (c === 92) {
            esc = true;
          } else if (c === 34) {
            inStr = false;
          }
          continue;
        }
        if (c === 34) {
          inStr = true;
        } else if (c === openCh) {
          depth += 1;
        } else if (c === closeCh) {
          depth -= 1;
          if (depth === 0) return j;
        }
      }
      return -1;
    };

    while (i < len && results.length < 8) {
      let start = str.indexOf('[{', i);
      if (start === -1) {
        // Fallback: first '{' or '[' followed by '"'
        let alt = -1;
        for (let k = i; k < len - 1; k += 1) {
          const c = str.charCodeAt(k);
          const next = str.charCodeAt(k + 1);
          if ((c === 123 || c === 91) && (next === 34 || next === 123)) {
            alt = k;
            break;
          }
        }
        if (alt === -1) break;
        start = alt;
      }
      const end = tryExtractAt(start);
      if (end > start + 1) {
        const slice = str.slice(start, end + 1);
        try {
          const parsed = JSON.parse(slice);
          if (parsed && typeof parsed === 'object') {
            results.push(parsed);
            i = end + 1;
            continue;
          }
        } catch {
          // advance past false match
        }
      }
      i = start + 1;
    }
    return results;
  }

  function buildDecodedSchema(root, skippedSelf) {
    const keys = new Set();
    const textLikeKeys = new Set();
    const idLikeKeys = new Set();
    const visit = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 6) return;
      if (Array.isArray(node)) {
        for (let i = 0; i < Math.min(node.length, 30); i += 1) {
          visit(node[i], depth + 1);
        }
        return;
      }
      for (const k of Object.keys(node)) {
        const v = node[k];
        const sk = sanitizeDiagKey(k);
        if (sk && keys.size < 30) keys.add(sk);
        if (typeof v === 'string') {
          const t = v.trim();
          if (sk && /^\d{10,45}$/.test(t) && idLikeKeys.size < 10) {
            idLikeKeys.add(sk);
          } else if (sk && t.length >= 1 && t.length <= 120 && !/^https?:\/\//i.test(t) && textLikeKeys.size < 10) {
            textLikeKeys.add(sk);
          }
        } else if (Array.isArray(v) && v.length === 2 && v[0] === 19 && typeof v[1] === 'string' && /^\d{10,45}$/.test(v[1])) {
          if (sk && idLikeKeys.size < 10) idLikeKeys.add(sk);
        }
        visit(v, depth + 1);
      }
    };
    visit(root, 0);
    return {
      topLen: Array.isArray(root) ? root.length : 0,
      keys: Array.from(keys).slice(0, 30),
      textLikeKeys: Array.from(textLikeKeys).slice(0, 10),
      idLikeKeys: Array.from(idLikeKeys).slice(0, 10),
      skippedSelf: Boolean(skippedSelf),
    };
  }

  const MSG_TEXT_KEYS = [
    'text',
    'body',
    'message_text',
    'snippet',
    'preview_text',
    'last_message_text',
    'subtitle',
    'message',
  ];

  function extractCandidateText(obj) {
    if (!obj || typeof obj !== 'object') return '';
    for (const k of MSG_TEXT_KEYS) {
      const v = obj[k];
      if (typeof v !== 'string') continue;
      const t = normText(v);
      if (!t || t.length > 500) continue;
      if (t[0] === '{' || t[0] === '[') continue;
      if (/^https?:\/\//i.test(t)) continue;
      if (LS_OP_SET.has(t)) continue;
      if (/^(mid\.|otid|ig_|\$)/i.test(t)) continue;
      return t;
    }
    if (obj.last_permanent_item && typeof obj.last_permanent_item.text === 'string') {
      const t = normText(obj.last_permanent_item.text);
      if (t && !/^https?:\/\//i.test(t)) return t;
    }
    return '';
  }

  function runTwoPassFrameExtractor(root, detectedOps, schemaMeta) {
    const frameCtx = { threadV2Id: '', threadId: '', senderId: '', senderName: '', avatarUrl: '' };
    const foundThreadPairs = [];
    const foundUsers = [];
    let skippedSelf = false;
    let changed = false;

    const extractIdsFromObj = (obj) => {
      let v2 = unwrapLsInt(obj.thread_v2_id ?? obj.ig_thread_v2_id ?? obj.threadV2Id ?? '');
      let tid = unwrapLsInt(
        obj.ig_thread_id ?? obj.thread_id ?? obj.threadId ?? obj.thread_fbid ?? obj.thread_key ?? obj.threadKey ?? '',
      );
      if (tid && PREFERRED_V2_RE.test(tid) && !v2) v2 = tid;
      for (const k of ['path', 'url', 'ig_action', 'action', 'link']) {
        if (typeof obj[k] === 'string') {
          const hit = extractThreadIdFromString(obj[k]);
          if (hit.threadV2Id && !v2) v2 = hit.threadV2Id;
          if (hit.threadId && !tid) tid = hit.threadId;
        }
      }
      return { threadV2Id: v2, threadId: tid };
    };

    // Pass 1: Collect frame-level contact & thread metadata
    const pass1 = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 12) return;
      if (Array.isArray(node)) {
        for (let i = 0; i < Math.min(node.length, 150); i += 1) pass1(node[i], depth + 1);
        return;
      }
      const ids = extractIdsFromObj(node);
      if (ids.threadV2Id && !frameCtx.threadV2Id) frameCtx.threadV2Id = ids.threadV2Id;
      if (ids.threadId && !frameCtx.threadId) frameCtx.threadId = ids.threadId;

      const sid = unwrapLsInt(
        node.user_id ??
          node.sender_id ??
          node.senderId ??
          node.author_id ??
          node.actor_id ??
          node.from_user_id ??
          node.interop_messaging_user_fbid ??
          node.contactId ??
          node.pk ??
          '',
      );
      const name =
        (typeof node.full_name === 'string' && normText(node.full_name)) ||
        (typeof node.sender_name === 'string' && normText(node.sender_name)) ||
        (typeof node.username === 'string' && normText(node.username)) ||
        (typeof node.thread_title === 'string' && normText(node.thread_title)) ||
        '';
      const pic =
        node.profile_pic_url ||
        node.profilePictureUrl ||
        node.profilePictureFallbackUrl ||
        node.avatarUrl ||
        node.threadPictureUrl ||
        '';
      const goodPic = isGoodAvatarUrl(pic) ? pic.trim() : '';

      if (sid && !frameCtx.senderId) frameCtx.senderId = sid;
      if (name && !frameCtx.senderName) frameCtx.senderName = name;
      if (goodPic && !frameCtx.avatarUrl) frameCtx.avatarUrl = goodPic;

      if (sid && (name || goodPic)) {
        foundUsers.push({ contactId: sid, senderName: name, avatarUrl: goodPic });
        if (upsertContact({ contactId: sid, senderName: name, senderHandle: node.username || '', avatarUrl: goodPic })) {
          changed = true;
        }
      }
      if (ids.threadV2Id || ids.threadId) {
        foundThreadPairs.push({
          threadV2Id: ids.threadV2Id || frameCtx.threadV2Id,
          threadId: ids.threadId || frameCtx.threadId,
          senderId: sid || frameCtx.senderId,
          senderName: name || frameCtx.senderName,
          avatarUrl: goodPic || frameCtx.avatarUrl,
        });
      }

      const keys = Object.keys(node);
      for (let i = 0; i < Math.min(keys.length, 60); i += 1) {
        pass1(node[keys[i]], depth + 1);
      }
    };
    pass1(root, 0);

    // Save discovered threads & link thread_id <-> thread_v2_id <-> senderId <-> senderName
    const lookupThreads = [];
    for (const p of foundThreadPairs) {
      const bestTid = p.threadV2Id || p.threadId;
      if (!bestTid) continue;
      if (
        upsertThread({
          threadId: bestTid,
          senderName: p.senderName,
          senderId: p.senderId,
          avatarUrl: p.avatarUrl,
        })
      ) {
        changed = true;
      }
      lookupThreads.push({
        threadId: p.threadId || bestTid,
        threadV2Id: p.threadV2Id || (PREFERRED_V2_RE.test(bestTid) ? bestTid : ''),
        senderId: p.senderId,
        senderName: p.senderName,
        avatarUrl: p.avatarUrl,
      });
      if (p.threadId && p.threadV2Id && p.threadId !== p.threadV2Id) {
        lookupThreads.push({
          threadId: p.threadV2Id,
          threadV2Id: p.threadV2Id,
          senderId: p.senderId,
          senderName: p.senderName,
          avatarUrl: p.avatarUrl,
        });
      }
    }
    if (foundUsers.length > 0 || lookupThreads.length > 0) {
      try {
        window.postMessage(
          {
            source: 'windai-ig-lookup-upsert',
            users: foundUsers.slice(0, 40),
            threads: lookupThreads.slice(0, 40),
          },
          window.location.origin || '*',
        );
      } catch {
        // ignore
      }
    }

  function findNestedCdnUrl(obj, depth = 0) {
    if (!obj || depth > 4) return '';
    if (typeof obj === 'string') return isGoodAvatarUrl(obj) ? obj.trim() : '';
    if (typeof obj !== 'object') return '';
    if (Array.isArray(obj)) {
      for (let i = 0; i < Math.min(obj.length, 10); i += 1) {
        const hit = findNestedCdnUrl(obj[i], depth + 1);
        if (hit) return hit;
      }
      return '';
    }
    for (const k of ['profile_pic_url', 'profile_picture_url', 'avatar_url', 'uri', 'url']) {
      if (obj[k]) {
        const hit = findNestedCdnUrl(obj[k], depth + 1);
        if (hit) return hit;
      }
    }
    for (const k of Object.keys(obj).slice(0, 20)) {
      const hit = findNestedCdnUrl(obj[k], depth + 1);
      if (hit) return hit;
    }
    return '';
  }

  function extractSlideDeltaMessages(root, frameCtx, detectedOps, schemaMeta) {
    let added = 0;
    let changed = false;
    const viewerId = getViewerUserId();
    const visit = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 12) return;
      if (Array.isArray(node)) {
        for (let i = 0; i < Math.min(node.length, 150); i += 1) visit(node[i], depth + 1);
        return;
      }
      const slideMsg =
        node.slide_delta_processor && typeof node.slide_delta_processor.message === 'object'
          ? node.slide_delta_processor.message
          : node.thread_fbid && (typeof node.text_body === 'string' || typeof node.igd_snippet === 'string')
            ? node
            : null;
      if (slideMsg) {
        const text = typeof slideMsg.text_body === 'string' ? slideMsg.text_body.trim() : '';
        const snippet = typeof slideMsg.igd_snippet === 'string' ? slideMsg.igd_snippet.trim() : '';
        const threadId = String(slideMsg.thread_fbid || frameCtx.threadV2Id || frameCtx.threadId || '').trim();
        const sObj = slideMsg.sender && typeof slideMsg.sender === 'object' ? slideMsg.sender : null;
        const senderId = String(
          slideMsg.sender_fbid || sObj?.id || sObj?.pk || frameCtx.senderId || '',
        ).trim();
        const cachedContact = senderId ? contactsMap.get(senderId) : null;
        const senderName =
          (sObj &&
            normText(sObj.full_name || sObj.name || sObj.short_name || sObj.username || sObj.display_name || '')) ||
          cachedContact?.senderName ||
          frameCtx.senderName ||
          '';
        const avatarUrl =
          (sObj &&
            (isGoodAvatarUrl(sObj.profile_pic_url) ? sObj.profile_pic_url.trim() : '') ||
            (sObj?.profile_picture?.uri && isGoodAvatarUrl(sObj.profile_picture.uri) ? sObj.profile_picture.uri.trim() : '') ||
            (isGoodAvatarUrl(sObj?.profile_picture_url) ? sObj.profile_picture_url.trim() : '') ||
            (isGoodAvatarUrl(sObj?.avatar_url) ? sObj.avatar_url.trim() : '') ||
            findNestedCdnUrl(sObj)) ||
          cachedContact?.avatarUrl ||
          frameCtx.avatarUrl ||
          '';
        const timestampMs = Number(slideMsg.timestamp_ms) || Date.now();
        const isSelf = Boolean(viewerId && senderId && senderId === viewerId);

        if (!senderName || !avatarUrl) {
          if (schemaMeta && sObj && !schemaMeta.senderKeys) {
            schemaMeta.senderKeys = Object.keys(sObj).slice(0, 12);
          }
        }
        if ((text || snippet) && !isSelf) {
          detectedOps.add('slideDeltaMessage');
          if (threadId) {
            if (upsertThread({ threadId, senderName, senderId, avatarUrl, lastText: text || snippet, updatedAt: timestampMs })) {
              changed = true;
            }
            try {
              window.postMessage(
                {
                  source: 'windai-ig-lookup-upsert',
                  users: senderId ? [{ contactId: senderId, senderName, avatarUrl }] : [],
                  threads: [{ threadId, threadV2Id: PREFERRED_V2_RE.test(threadId) ? threadId : '', senderId, senderName, avatarUrl }],
                },
                window.location.origin || '*',
              );
            } catch {
              // ignore
            }
          }
          if (
            pushRecentMessage({
              threadId,
              threadV2Id: PREFERRED_V2_RE.test(threadId) ? threadId : '',
              senderId,
              senderName,
              avatarUrl,
              text: text || snippet,
              snippet,
              timestamp: timestampMs,
              timestampMs,
              isSentByViewer: false,
            })
          ) {
            added += 1;
            changed = true;
          }
        }
      }
      for (const k of Object.keys(node).slice(0, 60)) {
        visit(node[k], depth + 1);
      }
    };
    visit(root, 0);
    return { added, changed };
  }

  // Pass 2: Extract incoming messages using inherited ancestor ctx + frameCtx fallback
    const viewerId = getViewerUserId();
    const slideRes = extractSlideDeltaMessages(root, frameCtx, detectedOps, schemaMeta);
    let msgAddedCount = slideRes.added;
    if (slideRes.changed) changed = true;
    const pass2 = (node, depth, ctx) => {
      if (!node || typeof node !== 'object' || depth > 12) return;
      if (Array.isArray(node)) {
        for (let i = 0; i < Math.min(node.length, 150); i += 1) pass2(node[i], depth + 1, ctx);
        return;
      }
      const ids = extractIdsFromObj(node);
      const localSid = unwrapLsInt(
        node.user_id ?? node.sender_id ?? node.senderId ?? node.author_id ?? node.actor_id ?? node.from_user_id ?? '',
      );
      const localName =
        (typeof node.full_name === 'string' && normText(node.full_name)) ||
        (typeof node.sender_name === 'string' && normText(node.sender_name)) ||
        (typeof node.username === 'string' && normText(node.username)) ||
        (typeof node.thread_title === 'string' && normText(node.thread_title)) ||
        '';
      const localPic = isGoodAvatarUrl(node.profile_pic_url || node.profilePictureUrl)
        ? (node.profile_pic_url || node.profilePictureUrl).trim()
        : '';

      const curCtx = {
        threadV2Id: ids.threadV2Id || ctx.threadV2Id || frameCtx.threadV2Id,
        threadId: ids.threadId || ctx.threadId || frameCtx.threadId,
        senderId: localSid || ctx.senderId || frameCtx.senderId,
        senderName: localName || ctx.senderName || frameCtx.senderName,
        avatarUrl: localPic || ctx.avatarUrl || frameCtx.avatarUrl,
      };

      // Check push_payload / alert sub-objects too
      const text = extractCandidateText(node);
      if (text && (curCtx.threadV2Id || curCtx.threadId || curCtx.senderId || curCtx.senderName)) {
        const isSelf =
          node.is_sent_by_viewer === true ||
          Boolean(viewerId && curCtx.senderId && curCtx.senderId === viewerId);
        if (isSelf) {
          skippedSelf = true;
        } else {
          const ts = node.timestamp ?? node.timestamp_ms ?? node.timestampMs ?? node.createdAt ?? 0;
          if (
            pushRecentMessage({
              threadId: curCtx.threadV2Id || curCtx.threadId,
              threadV2Id: curCtx.threadV2Id,
              senderId: curCtx.senderId,
              senderName: curCtx.senderName,
              avatarUrl: curCtx.avatarUrl,
              text,
              timestamp: ts,
              isSentByViewer: false,
            })
          ) {
            detectedOps.add('wsTwoPassMsg');
            msgAddedCount += 1;
            changed = true;
          }
        }
      }

      const keys = Object.keys(node);
      for (let i = 0; i < Math.min(keys.length, 60); i += 1) {
        const k = keys[i];
        pass2(node[k], depth + 1, curCtx);
      }
    };
    pass2(root, 0, { threadV2Id: '', threadId: '', senderId: '', senderName: '', avatarUrl: '' });

    if (schemaMeta) {
      schemaMeta.decodedSchema = buildDecodedSchema(root, skippedSelf);
      schemaMeta.frameNewMsgs = (schemaMeta.frameNewMsgs || 0) + msgAddedCount;
    }
    return changed;
  }

  async function unwrapLightspeedPayload(rawPayload) {
    if (rawPayload === null || rawPayload === undefined) {
      return {
        value: rawPayload,
        type: rawPayload === null ? 'null' : 'undefined',
        len: 0,
        encoding: 'string-other',
        parseErr: '',
        syntaxPreview: '',
      };
    }
    if (Array.isArray(rawPayload)) {
      return {
        value: rawPayload,
        type: 'array',
        len: rawPayload.length,
        encoding: 'object',
        parseErr: '',
        syntaxPreview: '',
      };
    }
    if (typeof rawPayload === 'object') {
      return {
        value: rawPayload,
        type: 'object',
        len: Object.keys(rawPayload).length,
        encoding: 'object',
        parseErr: '',
        syntaxPreview: '',
      };
    }
    if (typeof rawPayload !== 'string') {
      return {
        value: rawPayload,
        type: typeof rawPayload,
        len: 0,
        encoding: 'string-other',
        parseErr: '',
        syntaxPreview: makeSyntaxPreview(String(rawPayload)),
      };
    }

    const len = rawPayload.length;
    const cleaned = stripJsonHijack(rawPayload);
    let parseErr = '';

    // Pass A: JSON / Double-encoded JSON (up to 3 parses)
    if (cleaned.startsWith('{') || cleaned.startsWith('[') || cleaned.startsWith('"')) {
      let cur = cleaned;
      let parsedCount = 0;
      let lastValid = null;
      while (parsedCount < 3 && typeof cur === 'string') {
        const nextStr = stripJsonHijack(cur);
        if (!nextStr.startsWith('{') && !nextStr.startsWith('[') && !nextStr.startsWith('"')) break;
        try {
          const parsed = JSON.parse(nextStr);
          parsedCount += 1;
          lastValid = parsed;
          cur = parsed;
        } catch (err) {
          parseErr = String(err?.message || 'parse-error').slice(0, 60);
          break;
        }
      }
      if (parsedCount > 0 && lastValid !== null && typeof lastValid === 'object') {
        return {
          value: lastValid,
          type: 'string',
          len,
          encoding: parsedCount >= 2 ? 'double-json' : 'json',
          parseErr: '',
          syntaxPreview: makeSyntaxPreview(typeof lastValid === 'string' ? lastValid : cleaned),
        };
      }
      if (parsedCount > 0 && typeof lastValid === 'string') {
        return {
          value: lastValid,
          type: 'string',
          len,
          encoding: parsedCount >= 2 ? 'double-json' : 'json',
          parseErr,
          syntaxPreview: makeSyntaxPreview(lastValid),
        };
      }
    }

    // Pass B: Base64 -> zlib/gzip or UTF-8 JSON
    if (BASE64_LIKE_RE.test(cleaned)) {
      const decoded = decodeBase64ToBytes(cleaned);
      if (decoded && decoded.byteLength > 0) {
        let workBytes = decoded;
        let wasCompressed = false;
        const inflated = await inflateExactPayload(decoded);
        if (inflated && inflated.byteLength > 0) {
          workBytes = inflated;
          wasCompressed = true;
        }
        const utf8 = stripJsonHijack(utf8Decoder.decode(workBytes));
        if (utf8.startsWith('{') || utf8.startsWith('[') || utf8.startsWith('"')) {
          try {
            let parsed = JSON.parse(utf8);
            if (typeof parsed === 'string') {
              const inner = stripJsonHijack(parsed);
              if (inner.startsWith('{') || inner.startsWith('[')) {
                parsed = JSON.parse(inner);
              }
            }
            return {
              value: parsed,
              type: 'string',
              len,
              encoding: wasCompressed ? 'base64-zlib' : 'base64-json',
              parseErr: '',
              syntaxPreview: makeSyntaxPreview(utf8),
            };
          } catch (err) {
            parseErr = String(err?.message || 'b64-json-err').slice(0, 60);
          }
        }
        // Pass C: Binary header prefix (~16 bytes) followed by embedded JSON array/object
        const embedded = extractEmbeddedJson(utf8);
        if (embedded.length > 0) {
          return {
            value: embedded.length === 1 ? embedded[0] : embedded,
            type: 'string',
            len,
            encoding: wasCompressed ? 'base64-zlib-embedded-json' : 'base64-embedded-json',
            parseErr: '',
            syntaxPreview: makeSyntaxPreview(utf8),
          };
        }
        return {
          value: null,
          type: 'string',
          len,
          encoding: wasCompressed ? 'base64-zlib' : 'base64-bin',
          parseErr,
          syntaxPreview: makeSyntaxPreview(utf8),
        };
      }
    }

    return {
      value: null,
      type: 'string',
      len,
      encoding: 'string-other',
      parseErr,
      syntaxPreview: makeSyntaxPreview(cleaned),
    };
  }

  function recordPayloadKeys(unwrappedVal, schemaMeta) {
    if (!schemaMeta || unwrappedVal === null || unwrappedVal === undefined) return;
    if (Array.isArray(unwrappedVal)) {
      if (schemaMeta.payloadKeys.size === 0) {
        schemaMeta.payloadKeys.add(`<array:${unwrappedVal.length}>`);
      }
      return;
    }
    if (typeof unwrappedVal === 'object' && schemaMeta.payloadKeys.size < 8) {
      for (const k of Object.keys(unwrappedVal)) {
        const sk = sanitizeDiagKey(k);
        if (sk) schemaMeta.payloadKeys.add(sk);
        if (schemaMeta.payloadKeys.size >= 8) break;
      }
    }
  }

  function parseMqttPublishTopic(bytes, fallbackText) {
    if (bytes && bytes.byteLength >= 4) {
      const headerType = bytes[0] & 0xf0;
      if (headerType === 0x30) {
        // MQTT PUBLISH: decode variable-length remainingLength (1-4 bytes, 7-bit continuation)
        let idx = 1;
        let mult = 1;
        let remLen = 0;
        let varintOk = false;
        for (let i = 0; i < 4 && idx < bytes.byteLength; i += 1) {
          const b = bytes[idx++];
          remLen += (b & 0x7f) * mult;
          mult *= 128;
          if ((b & 0x80) === 0) {
            varintOk = true;
            break;
          }
        }
        const pktEnd = varintOk && remLen > 0 ? Math.min(bytes.byteLength, idx + remLen) : bytes.byteLength;
        if (idx + 2 <= pktEnd) {
          const topicLen = (bytes[idx] << 8) | bytes[idx + 1];
          idx += 2;
          if (topicLen > 0 && topicLen <= 128 && idx + topicLen <= pktEnd) {
            const topicStr = utf8Decoder.decode(bytes.subarray(idx, idx + topicLen));
            if (/^\/?[a-zA-Z0-9_\/-]+$/.test(topicStr) && /[a-zA-Z]/.test(topicStr)) {
              let bodyOffset = idx + topicLen;
              const qos = (bytes[0] >> 1) & 0x03;
              if (qos > 0 && bodyOffset + 2 <= pktEnd) {
                bodyOffset += 2;
              }
              return {
                isMqttPublish: true,
                topic: topicStr.slice(0, 64),
                bodyOffset,
                payloadBytes: bytes.subarray(bodyOffset, pktEnd),
              };
            }
          }
        }
      }
    }
    if (fallbackText) {
      const head = fallbackText.slice(0, 160);
      const m = head.match(MQTT_TOPIC_RE);
      if (m) return { isMqttPublish: false, topic: m[0], bodyOffset: 0, payloadBytes: null };
    }
    return { isMqttPublish: false, topic: '', bodyOffset: 0, payloadBytes: null };
  }

  function looksLikeDisplayName(str) {
    if (typeof str !== 'string') return false;
    const s = normText(str);
    if (s.length < 2 || s.length > 64) return false;
    if (/^https?:\/\//i.test(s)) return false;
    if (/^\d+$/.test(s)) return false;
    if (LS_OP_SET.has(s)) return false;
    if (s.includes('/') || s.includes('{') || s.includes('[') || s.includes('=')) return false;
    return true;
  }

  function harvestIrisDelta(obj, detectedOps) {
    if (!obj || typeof obj !== 'object') return false;
    const path = typeof obj.path === 'string' ? obj.path : '';
    const m = path.match(/^\/direct_v2\/threads\/(\d{10,25})(?:\/items\/([^\/]+))?/i);
    if (!m) return false;
    const threadId = m[1];
    let val = obj.value;
    if (typeof val === 'string') {
      const s = val.trim();
      if (s.length >= 2 && (s[0] === '{' || s[0] === '[')) {
        try {
          val = JSON.parse(s);
        } catch {
          // keep string
        }
      }
    }
    detectedOps.add('irisDelta');
    let changed = false;
    if (val && typeof val === 'object') {
      const senderId = unwrapLsInt(val.user_id ?? val.sender_id ?? val.author_id ?? '');
      const text = typeof val.text === 'string' ? val.text : typeof val.snippet === 'string' ? val.snippet : '';
      const ts = val.timestamp ?? val.timestamp_ms ?? val.created_at ?? 0;
      const username = typeof val.username === 'string' ? val.username : '';
      const fullName = typeof val.full_name === 'string' ? val.full_name : '';
      const picUrl = val.profile_pic_url || val.profilePictureUrl || '';
      if (senderId && (fullName || username || isGoodAvatarUrl(picUrl))) {
        if (upsertContact({ contactId: senderId, senderName: fullName || username, senderHandle: username, avatarUrl: picUrl })) {
          changed = true;
        }
      }
      if (text) {
        if (pushRecentMessage({ threadId, senderId, senderName: fullName || username, avatarUrl: picUrl, text, timestamp: ts })) {
          changed = true;
        }
      } else if (upsertThread({ threadId, senderId, senderName: fullName || username, senderHandle: username, avatarUrl: picUrl, updatedAt: toEpochMs(ts) })) {
        changed = true;
      }
    }
    return changed;
  }

  function classifyLsOpName(opName) {
    if (typeof opName !== 'string' || !opName) return { isContact: false, isThread: false, isMsg: false };
    const isContact = LS_CONTACT_OPS.has(opName) || /(?:contact|user)/i.test(opName);
    const isThread = LS_THREAD_OPS.has(opName) || /(?:thread|snippet)/i.test(opName);
    const isMsg = LS_MSG_OPS.has(opName) || /(?:message|snippet)/i.test(opName);
    return { isContact, isThread, isMsg };
  }

  function harvestLsOp(opName, rawArgs, detectedOps) {
    const { isContact: isContactOp, isThread: isThreadOp, isMsg: isMsgOp } = classifyLsOpName(opName);
    if (!isContactOp && !isThreadOp && !isMsgOp) return false;
    detectedOps.add(opName);
    let changed = false;

    const unwrappedArgs = [];
    for (const raw of rawArgs) {
      unwrappedArgs.push(unwrapLsArg(raw));
    }

    if (isContactOp) {
      let contactId = '';
      let avatarUrl = '';
      let senderName = '';
      let senderHandle = '';
      for (let i = 0; i < rawArgs.length; i += 1) {
        const lsInt = unwrapLsInt(rawArgs[i]);
        const a = unwrappedArgs[i];
        if (lsInt && !contactId) {
          contactId = lsInt;
        } else if (typeof a === 'string') {
          if (!avatarUrl && isGoodAvatarUrl(a)) {
            avatarUrl = a.trim();
          } else if (looksLikeDisplayName(a)) {
            if (!senderName) senderName = normText(a);
            else if (!senderHandle && !a.includes(' ')) senderHandle = normText(a);
          }
        }
      }
      if (contactId && upsertContact({ contactId, senderName, senderHandle, avatarUrl })) {
        changed = true;
      }
    }

    if (isThreadOp) {
      const idCandidates = [];
      let avatarUrl = '';
      let threadName = '';
      let lastText = '';
      let updatedAt = 0;
      const strings = [];
      for (let i = 0; i < rawArgs.length; i += 1) {
        const lsInt = unwrapLsInt(rawArgs[i]);
        const a = unwrappedArgs[i];
        if (typeof a === 'number' || (typeof a === 'string' && /^\d{5,30}$/.test(a.trim()))) {
          const ms = toEpochMs(a);
          if (ms > 1.5e12 && !updatedAt) {
            updatedAt = ms;
            continue;
          }
        }
        if (lsInt) {
          idCandidates.push(lsInt);
        } else if (typeof a === 'string') {
          if (!avatarUrl && isGoodAvatarUrl(a)) {
            avatarUrl = a.trim();
          } else if (
            a.trim().length > 0 &&
            a.length <= 240 &&
            !/^https?:\/\//i.test(a) &&
            !LS_OP_SET.has(a) &&
            a !== opName
          ) {
            const nt = normText(a);
            if (nt) strings.push(nt);
          }
        }
      }
      const threadId = pickPreferredId(idCandidates);
      if (strings.length > 0) lastText = strings[0];
      if (strings.length > 1) {
        const nameCand = strings.find((s) => looksLikeDisplayName(s) && !s.includes('http'));
        if (nameCand) {
          threadName = nameCand;
          if (lastText === threadName) lastText = strings.find((s) => s !== threadName) || '';
        }
      }
      const participantId = idCandidates.find((id) => id !== threadId) || '';
      if (
        threadId &&
        upsertThread({
          threadId,
          threadName,
          senderName: threadName,
          senderId: participantId,
          avatarUrl,
          lastText,
          updatedAt,
        })
      ) {
        changed = true;
      }
      if (/snippet/i.test(opName) && threadId && lastText) {
        if (pushRecentMessage({ threadId, senderId: participantId, text: lastText, timestamp: updatedAt })) {
          changed = true;
        }
      }
    }

    if (isMsgOp && !/snippet/i.test(opName)) {
      let text = '';
      const ids = [];
      let timestamp = 0;
      for (let i = 0; i < rawArgs.length; i += 1) {
        const lsInt = unwrapLsInt(rawArgs[i]);
        const a = unwrappedArgs[i];
        if (typeof a === 'number' || (typeof a === 'string' && /^\d{5,30}$/.test(a.trim()))) {
          const ms = toEpochMs(a);
          if (ms > 1.5e12 && !timestamp) {
            timestamp = ms;
            continue;
          }
        }
        if (lsInt) {
          ids.push(lsInt);
        } else if (typeof a === 'string') {
          const trimmed = normText(a);
          if (
            trimmed.length >= 1 &&
            trimmed.length <= 500 &&
            !/^https?:\/\//i.test(trimmed) &&
            !LS_OP_SET.has(trimmed) &&
            trimmed !== opName &&
            !/^(mid\.|otid|ig_|\$)/i.test(trimmed)
          ) {
            if (!text) text = trimmed;
          }
        }
      }
      const threadId = pickPreferredId(ids);
      const senderId = ids.find((id) => id !== threadId) || '';
      if ((threadId || senderId || text) && pushRecentMessage({ threadId, senderId, text, timestamp })) {
        changed = true;
      }
    }

    return changed;
  }

  async function walkParsedValueAsync(val, depth, detectedOps, schemaMeta, parentKey) {
    if (val === null || val === undefined || depth > 16) return false;
    let changed = false;

    if (typeof val === 'string') {
      if (STRINGIFIED_JSON_KEYS.has(parentKey)) {
        const unwrapped = await unwrapLightspeedPayload(val);
        if (schemaMeta && !schemaMeta.payloadShape) {
          schemaMeta.payloadShape = {
            type: unwrapped.type,
            len: unwrapped.len,
            encoding: unwrapped.encoding,
            parseErr: unwrapped.parseErr,
            syntaxPreview: unwrapped.syntaxPreview,
          };
        }
        if (unwrapped.value !== null && typeof unwrapped.value === 'object') {
          recordPayloadKeys(unwrapped.value, schemaMeta);
          if (runTwoPassFrameExtractor(unwrapped.value, detectedOps, schemaMeta)) {
            changed = true;
          }
          if (await walkParsedValueAsync(unwrapped.value, depth + 1, detectedOps, schemaMeta, parentKey)) {
            changed = true;
          }
        }
        return changed;
      }
      const s = stripJsonHijack(val);
      if (s.length >= 2 && (s[0] === '{' || s[0] === '[' || s[0] === '"') && depth <= 5) {
        try {
          const nested = JSON.parse(s);
          if (nested && (typeof nested === 'object' || (typeof nested === 'string' && nested.length >= 2))) {
            if (await walkParsedValueAsync(nested, depth + 1, detectedOps, schemaMeta, parentKey)) changed = true;
          }
        } catch {
          // ignore non-JSON strings
        }
      }
      return changed;
    }

    if (Array.isArray(val)) {
      if (val.length >= 2) {
        const first = val[0];
        const second = val[1];
        // Handle [5, "<opName>", ...args], ["sp", "<opName>", ...args], and [1, [5, "<opName>", ...]]
        if ((first === 5 || first === 'sp') && typeof second === 'string' && LS_PROC_OP_RE.test(second)) {
          if (schemaMeta && schemaMeta.sampleOps.size < 12) {
            schemaMeta.sampleOps.add(second);
          }
          if (harvestLsOp(second, val.slice(2), detectedOps)) changed = true;
        } else if (typeof first === 'string' && classifyLsOpName(first).isContact | classifyLsOpName(first).isThread | classifyLsOpName(first).isMsg) {
          if (schemaMeta && schemaMeta.sampleOps.size < 12 && LS_PROC_OP_RE.test(first)) {
            schemaMeta.sampleOps.add(first);
          }
          if (harvestLsOp(first, val.slice(1), detectedOps)) changed = true;
        } else if (typeof second === 'string' && LS_PROC_OP_RE.test(second) && (typeof first === 'number' || (typeof first === 'string' && first.length <= 8))) {
          if (schemaMeta && schemaMeta.sampleOps.size < 12) {
            schemaMeta.sampleOps.add(second);
          }
          const cls = classifyLsOpName(second);
          if (cls.isContact || cls.isThread || cls.isMsg) {
            if (harvestLsOp(second, val.slice(2), detectedOps)) changed = true;
          }
        }
      }
      for (let i = 0; i < val.length && i < 200; i += 1) {
        if (await walkParsedValueAsync(val[i], depth + 1, detectedOps, schemaMeta, parentKey)) changed = true;
      }
      return changed;
    }

    if (typeof val === 'object') {
      if (schemaMeta && depth === 0 && schemaMeta.outerKeys.size < 8) {
        for (const k of Object.keys(val)) {
          const sk = sanitizeDiagKey(k);
          if (sk) schemaMeta.outerKeys.add(sk);
          if (schemaMeta.outerKeys.size >= 8) break;
        }
      }

      // If parent had a payload/data key that was already an object/array, record payloadShape/keys
      if (schemaMeta && STRINGIFIED_JSON_KEYS.has(parentKey)) {
        recordPayloadKeys(val, schemaMeta);
        if (!schemaMeta.payloadShape) {
          schemaMeta.payloadShape = {
            type: 'object',
            len: Object.keys(val).length,
            encoding: 'object',
            parseErr: '',
            syntaxPreview: '',
          };
        }
      }

      // /ig_message_sync Iris delta support
      if (typeof val.path === 'string' && val.path.includes('/direct_v2/threads/')) {
        if (harvestIrisDelta(val, detectedOps)) changed = true;
      }

      // Instagram MQTT / Iris / Direct v2 DM deltas & contact objects
      const v2Tid = unwrapLsInt(val.thread_v2_id ?? val.threadV2Id ?? '');
      const tid =
        v2Tid ||
        unwrapLsInt(
          val.ig_thread_id ??
            val.thread_id ??
            val.threadId ??
            val.thread_fbid ??
            val.threadKey ??
            val.thread_key ??
            '',
        );
      const uid = unwrapLsInt(
        val.user_id ??
          val.sender_id ??
          val.senderId ??
          val.author_id ??
          val.authorId ??
          val.actor_id ??
          val.from_user_id ??
          val.interop_messaging_user_fbid ??
          val.contactId ??
          val.pk ??
          '',
      );
      const username = typeof val.username === 'string' ? val.username : '';
      const fullName =
        typeof val.full_name === 'string'
          ? val.full_name
          : typeof val.fullName === 'string'
            ? val.fullName
            : typeof val.sender_name === 'string'
              ? val.sender_name
              : typeof val.displayName === 'string'
                ? val.displayName
                : '';
      const threadTitle =
        typeof val.thread_title === 'string'
          ? val.thread_title
          : typeof val.threadName === 'string'
            ? val.threadName
            : typeof val.threadTitle === 'string'
              ? val.threadTitle
              : '';
      const picUrl =
        val.profile_pic_url ||
        val.profilePictureUrl ||
        val.profilePictureFallbackUrl ||
        val.avatarUrl ||
        val.threadPictureUrl ||
        '';
      const rawTextCand =
        typeof val.text === 'string'
          ? val.text
          : typeof val.message_text === 'string'
            ? val.message_text
            : typeof val.snippet === 'string'
              ? val.snippet
              : val.last_permanent_item && typeof val.last_permanent_item.text === 'string'
                ? val.last_permanent_item.text
                : typeof val.body === 'string' && !val.body.trim().startsWith('{') && !val.body.trim().startsWith('[')
                  ? val.body
                  : '';
      const text =
        rawTextCand && !/^https?:\/\//i.test(rawTextCand.trim()) ? rawTextCand : '';
      const ts =
        val.timestamp ??
        val.timestamp_ms ??
        val.timestampMs ??
        val.createdAt ??
        val.lastActivityTimestampMs ??
        0;
      const isSentByViewer = val.is_sent_by_viewer === true;

      if (uid && (fullName || username || isGoodAvatarUrl(picUrl))) {
        detectedOps.add('mqttContact');
        if (
          upsertContact({
            contactId: String(uid),
            senderName: fullName || username,
            senderHandle: username,
            avatarUrl: picUrl,
          })
        ) {
          changed = true;
        }
      }
      if (tid && (threadTitle || fullName || username || isGoodAvatarUrl(picUrl) || text)) {
        detectedOps.add('mqttThread');
        if (
          upsertThread({
            threadId: String(tid),
            threadName: threadTitle || fullName || username,
            senderName: fullName || username || threadTitle,
            senderHandle: username,
            avatarUrl: picUrl,
            lastText: text,
            senderId: uid ? String(uid) : '',
            updatedAt: toEpochMs(ts),
          })
        ) {
          changed = true;
        }
      }
      if (text && (tid || uid) && !isSentByViewer) {
        detectedOps.add('mqttMessage');
        if (
          pushRecentMessage({
            threadId: tid ? String(tid) : '',
            threadV2Id: v2Tid ? String(v2Tid) : '',
            senderId: uid ? String(uid) : '',
            senderName: fullName || username || threadTitle,
            avatarUrl: picUrl,
            text,
            timestamp: ts,
            isSentByViewer,
          })
        ) {
          changed = true;
        }
      }

      const keys = Object.keys(val);
      for (let i = 0; i < keys.length && i < 60; i += 1) {
        const k = keys[i];
        if (await walkParsedValueAsync(val[k], depth + 1, detectedOps, schemaMeta, k.toLowerCase())) {
          changed = true;
        }
      }
    }

    return changed;
  }

  async function extractAndParseJsonBlocks(text, detectedOps, schemaMeta) {
    if (!text || text.length < 2) return { hasJson: false, changed: false };
    let hasJson = false;
    let changed = false;
    let parsedCount = 0;
    const maxParses = 24;

    const len = text.length;
    let i = 0;
    while (i < len && parsedCount < maxParses) {
      const ch = text.charCodeAt(i);
      if (ch !== 123 && ch !== 91) {
        // '{' or '['
        i += 1;
        continue;
      }
      const openCh = ch;
      const closeCh = openCh === 123 ? 125 : 93;
      let depth = 0;
      let inStr = false;
      let esc = false;
      let end = -1;
      const limit = Math.min(len, i + 300000);

      for (let j = i; j < limit; j += 1) {
        const c = text.charCodeAt(j);
        if (inStr) {
          if (esc) {
            esc = false;
          } else if (c === 92) {
            esc = true;
          } else if (c === 34) {
            inStr = false;
          }
          continue;
        }
        if (c === 34) {
          inStr = true;
        } else if (c === openCh) {
          depth += 1;
        } else if (c === closeCh) {
          depth -= 1;
          if (depth === 0) {
            end = j;
            break;
          }
        }
      }

      if (end > i + 1) {
        const slice = text.slice(i, end + 1);
        try {
          const parsed = JSON.parse(slice);
          if (parsed && typeof parsed === 'object') {
            hasJson = true;
            parsedCount += 1;
            if (await walkParsedValueAsync(parsed, 0, detectedOps, schemaMeta, '')) changed = true;
            i = end + 1;
            continue;
          }
        } catch {
          // fall through to advance by 1 (e.g. stray '{' in MQTT binary header)
        }
      }
      i += 1;
    }

    return { hasJson, changed };
  }

  async function tryInflateBytes(slice, format) {
    if (typeof DecompressionStream !== 'function') return null;
    try {
      const ds = new DecompressionStream(format);
      const writer = ds.writable.getWriter();
      const writePromise = writer.write(slice).then(
        () => writer.close(),
        () => {
          try {
            void writer.abort();
          } catch {
            // ignore
          }
        },
      );
      const reader = ds.readable.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          chunks.push(value);
          total += value.byteLength;
          if (total > MAX_INFLATE_BYTES) {
            try {
              await reader.cancel();
            } catch {
              // ignore
            }
            break;
          }
        }
      }
      await writePromise.catch(() => {});
      if (total === 0) return null;
      const out = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        out.set(c, off);
        off += c.byteLength;
      }
      return out;
    } catch {
      return null;
    }
  }

  async function findAndInflateZlib(bytes) {
    const maxAttempts = 4;
    let attempts = 0;
    for (let i = 0; i < bytes.length - 2 && attempts < maxAttempts; i += 1) {
      if (bytes[i] !== 0x78) continue;
      if (!ZLIB_MAGICS.includes(bytes[i + 1])) continue;
      attempts += 1;
      const slice = bytes.subarray(i);
      let inflated = await tryInflateBytes(slice, 'deflate');
      if (!inflated && i + 2 < bytes.length) {
        inflated = await tryInflateBytes(bytes.subarray(i + 2), 'deflate-raw');
      }
      if (inflated && inflated.byteLength > 0) {
        return inflated;
      }
    }
    return null;
  }

  async function processIncomingFrame(socketKind, data) {
    try {
      let bytes = null;
      let rawText = '';

      if (typeof data === 'string') {
        if (data.length > MAX_FRAME_BYTES) return;
        rawText = data;
      } else if (data instanceof ArrayBuffer) {
        if (data.byteLength > MAX_FRAME_BYTES) return;
        bytes = new Uint8Array(data);
      } else if (data instanceof Blob) {
        if (data.size > MAX_FRAME_BYTES) return;
        const buf = await data.arrayBuffer();
        if (buf.byteLength > MAX_FRAME_BYTES) return;
        bytes = new Uint8Array(buf);
      } else if (ArrayBuffer.isView(data)) {
        if (data.byteLength > MAX_FRAME_BYTES) return;
        bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      } else {
        return;
      }

      const byteLen = bytes ? bytes.byteLength : rawText.length;
      if (byteLen === 0) return;

      const detectedOps = new Set();
      const schemaMeta = {
        topic: '',
        outerKeys: new Set(),
        payloadKeys: new Set(),
        sampleOps: new Set(),
        payloadShape: null,
        decodedSchema: null,
        frameNewMsgs: 0,
      };
      let inflated = false;
      let hasJson = false;
      let changed = false;

      let topicInfo = { isMqttPublish: false, topic: '', bodyOffset: 0, payloadBytes: null };
      if (bytes) {
        rawText = utf8Decoder.decode(bytes);
        topicInfo = parseMqttPublishTopic(bytes, rawText);
      } else {
        topicInfo = parseMqttPublishTopic(null, rawText);
      }
      schemaMeta.topic = topicInfo.topic;

      let textToScan = rawText;
      if (bytes && topicInfo.payloadBytes && topicInfo.payloadBytes.byteLength > 0) {
        const exactInflated = await inflateExactPayload(topicInfo.payloadBytes);
        if (exactInflated && exactInflated.byteLength > 0) {
          inflated = true;
          textToScan = utf8Decoder.decode(exactInflated);
        } else {
          textToScan = utf8Decoder.decode(topicInfo.payloadBytes);
        }
      } else if (bytes && topicInfo.bodyOffset > 0 && topicInfo.bodyOffset < bytes.byteLength) {
        textToScan = utf8Decoder.decode(bytes.subarray(topicInfo.bodyOffset));
      }

      const rawRes = await extractAndParseJsonBlocks(textToScan, detectedOps, schemaMeta);
      if (rawRes.hasJson) hasJson = true;
      if (rawRes.changed) changed = true;

      if (!inflated && bytes && bytes.byteLength >= 4) {
        const inflatedBytes = await findAndInflateZlib(bytes);
        if (inflatedBytes && inflatedBytes.byteLength > 0) {
          inflated = true;
          const inflatedText = utf8Decoder.decode(inflatedBytes);
          const infRes = await extractAndParseJsonBlocks(inflatedText, detectedOps, schemaMeta);
          if (infRes.hasJson) hasJson = true;
          if (infRes.changed) changed = true;
        }
      }

      if (changed) scheduleSnapshotPush();
      emitDiag(socketKind, byteLen, inflated, hasJson, detectedOps, schemaMeta, schemaMeta.frameNewMsgs);
    } catch {
      // Never disturb Instagram socket execution
    }
  }

  function classifyWsSocket(rawUrl) {
    const u = String(rawUrl || '').toLowerCase();
    if (!u) return null;
    if (u.includes('rpsignaling') || u.includes('streamcontroller')) return null;
    if (u.includes('lightspeed')) return 'lightspeed';
    if (u.includes('/chat?') || u.includes('edge-chat.instagram.com')) return 'chat';
    return null;
  }

  // Wrap window.WebSocket cleanly using Proxy (preserves prototype, static constants, and instanceof)
  const NativeWebSocket = window.WebSocket;
  if (typeof NativeWebSocket === 'function') {
    const WrappedWebSocket = new Proxy(NativeWebSocket, {
      construct(target, args, newTarget) {
        const wsInstance = Reflect.construct(target, args, newTarget);
        try {
          const urlArg = args && args[0] ? String(args[0]) : '';
          const socketKind = classifyWsSocket(urlArg);
          if (socketKind && wsInstance && typeof wsInstance.addEventListener === 'function') {
            wsInstance.addEventListener('message', (event) => {
              void processIncomingFrame(socketKind, event?.data);
            });
          }
        } catch {
          // Never break WebSocket construction
        }
        return wsInstance;
      },
    });
    window.WebSocket = WrappedWebSocket;
  }

  // Passive /direct/ and Homepage floating Messages widget DOM contact scanner
  function scanDirectDom() {
    const onDirect = window.location.pathname.startsWith('/direct');
    const now = Date.now();
    if (now - lastDomScanMs < DOM_OBSERVE_THROTTLE_MS) return;
    lastDomScanMs = now;

    let changed = false;
    const selector = onDirect
      ? 'a[href*="/direct/t/"], div[role="list"] [role="listitem"], div[role="list"] [role="button"], nav [role="button"]'
      : 'a[href*="/direct/t/"], [role="dialog"] [role="listitem"], [role="dialog"] [role="button"], [aria-label*="Messages" i] [role="button"]';
    const rows = document.querySelectorAll(selector);
    for (let i = 0; i < Math.min(rows.length, 30); i += 1) {
      const row = rows[i];
      if (!row) continue;
      const href =
        row.getAttribute('href') ||
        row.querySelector('a[href*="/direct/t/"]')?.getAttribute?.('href') ||
        '';
      const tidMatch = String(href).match(/\/direct\/t\/(\d+)/);
      if (!onDirect && !tidMatch && !row.closest('[role="dialog"], [aria-label*="Messages" i]')) {
        continue;
      }
      const img = row.querySelector('img[src]');
      const imgSrc = img ? img.getAttribute('src') || '' : '';
      const spans = Array.from(row.querySelectorAll('span[dir="auto"], span'));
      const texts = [];
      for (const sp of spans) {
        const txt = normText(sp.textContent);
        if (!txt || txt.length > 100) continue;
        if (/^(active|active now|online|verified|unread|now|messages|\d+[smhdwy]|·)$/i.test(txt)) continue;
        if (texts[texts.length - 1] !== txt) texts.push(txt);
        if (texts.length >= 3) break;
      }
      const senderName = texts[0] || '';
      const lastText = texts[1] || '';
      if (!senderName) continue;
      const key = tidMatch ? tidMatch[1] : `dom:${senderName.toLowerCase().slice(0, 40)}`;
      if (
        upsertThread({
          threadId: key,
          senderName,
          senderHandle: '',
          avatarUrl: /^https:\/\//i.test(imgSrc) && !imgSrc.includes('static.cdninstagram.com') ? imgSrc : '',
          lastText,
          updatedAt: now - i * 1000,
        })
      ) {
        changed = true;
      }
    }
    if (changed) scheduleSnapshotPush();
  }

  let domTimer = null;
  const startDomObserver = () => {
    if (!document.body) return;
    scanDirectDom();
    const obs = new MutationObserver(() => {
      if (domTimer !== null) return;
      domTimer = setTimeout(() => {
        domTimer = null;
        scanDirectDom();
      }, DOM_OBSERVE_THROTTLE_MS);
    });
    obs.observe(document.body, { childList: true, subtree: true });
  };

  if (document.body) {
    startDomObserver();
  } else {
    document.addEventListener('DOMContentLoaded', startDomObserver, { once: true });
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.source === 'windai-insta' && data.action === 'lookup' && typeof data.requestId === 'string') {
      scanDirectDom();
      const match = matchFromCache(data.body || '', data.launchUrl || '');
      try {
        window.postMessage(
          {
            __windaiInstaLookupResult: true,
            requestId: data.requestId,
            match: match || null,
          },
          window.location.origin || '*',
        );
      } catch {
        // ignore
      }
    }
  });
})();
