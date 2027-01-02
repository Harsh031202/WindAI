importScripts('mail-finder.js');

const BRIDGE_URL = 'ws://127.0.0.1:48923';
const POLL_INTERVAL_MS = 500;
const RECENT_COMPLETE_WINDOW_MS = 10 * 60 * 1000;
const MAX_RECENT_COMPLETE = 5;
const MIN_BACKOFF_MS = 1500;
const MAX_BACKOFF_MS = 30000;
const KEEPALIVE_ALARM_NAME = 'windai-keepalive';
const WAKE_COMMAND_TTL_MS = 6000;
const WAKE_POLL_INTERVAL_MS = 300;
const WAKE_POLL_MAX_MS = 5200;
const RECONCILE_INTERVAL_MS = 8000;

let ws = null;
let reconnectTimer = null;
let pollTimer = null;
let backoffMs = MIN_BACKOFF_MS;
let isSyncing = false;
let bridgeStartedAt = Date.now();
let windaiConnected = false;
let suppressNativeWebNotifs = false;

function broadcastWindaiStatus() {
  const payload = {
    type: 'windai-status',
    connected: windaiConnected,
    suppressNativeWebNotifs: windaiConnected && suppressNativeWebNotifs,
  };
  try {
    chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] }, (tabs) => {
      if (chrome.runtime.lastError || !Array.isArray(tabs)) return;
      for (const tab of tabs) {
        if (typeof tab.id !== 'number' || tab.discarded) continue;
        try {
          chrome.tabs.sendMessage(tab.id, payload, { frameId: 0 }, () => {
            void chrome.runtime.lastError;
          });
        } catch {
          // ignore tabs without relay
        }
      }
    });
  } catch {
    // ignore
  }
}

function isYouTubeShortsUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl || '');
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    return (host === 'youtube.com' || host.endsWith('.youtube.com')) && parsed.pathname.startsWith('/shorts/');
  } catch {
    return false;
  }
}

const speedSamples = new Map();
const finishedAtMap = new Map();
const seenActiveDownloadIds = new Set();
// Keyed by tabId -> { frameId: number, session: object, isAudibleFallback: boolean }
const chromeTabsMedia = new Map();
const tabOrigins = new Map();
// Keyed by tabId -> { url: string, ogImage: string | null }
const topMetaCache = new Map();
// Keyed by tabId -> timeoutId
const audibleTimers = new Map();
// Keyed by tabId -> { cmd: { action: string, seekSec?: number }, expiresAt: number }
const pendingWakeCommands = new Map();
// Keyed by tabId -> active retry interval timer
const wakeRetryTimers = new Map();
// Keyed by tabId -> 6000ms safety timeout timer for reload-and-wake
const wakeTimeoutTimers = new Map();
let reconcileTimer = null;

function extractBaseFilename(fullPath, url) {
  if (typeof fullPath === 'string' && fullPath.trim().length > 0) {
    const base = fullPath.split(/[\\/]/).pop();
    if (base && base.trim().length > 0) return base.trim();
  }
  if (typeof url === 'string' && url.length > 0) {
    try {
      const parsed = new URL(url);
      const seg = parsed.pathname.split('/').filter(Boolean).pop();
      if (seg) return decodeURIComponent(seg);
    } catch {
      // ignore invalid URL
    }
  }
  return 'Download';
}

function getOriginSafe(url) {
  if (typeof url !== 'string' || !url) return '';
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

function classifyTabHost(rawUrl) {
  let host = '';
  try {
    host = new URL(rawUrl || '').hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return { sourceType: 'web', sourceLabel: 'Chrome' };
  }
  if (host === 'music.youtube.com') return { sourceType: 'ytmusic', sourceLabel: 'YT Music' };
  if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
    return { sourceType: 'youtube', sourceLabel: 'YouTube' };
  }
  if (host === 'open.spotify.com') return { sourceType: 'spotify', sourceLabel: 'Spotify Web' };
  if (host === 'twitch.tv' || host.endsWith('.twitch.tv')) {
    return { sourceType: 'twitch', sourceLabel: 'Twitch' };
  }
  if (host.includes('soundcloud.com')) return { sourceType: 'web', sourceLabel: 'SoundCloud' };
  if (host.includes('netflix.com')) return { sourceType: 'web', sourceLabel: 'Netflix' };
  if (host.includes('instagram.com')) return { sourceType: 'web', sourceLabel: 'Instagram' };
  if (host.includes('miruro.')) return { sourceType: 'web', sourceLabel: 'Miruro' };
  if (host.includes('hianime.')) return { sourceType: 'web', sourceLabel: 'HiAnime' };
  if (host.includes('kick.com')) return { sourceType: 'web', sourceLabel: 'Kick' };
  const base = host.split('.')[0] || 'Web';
  return { sourceType: 'web', sourceLabel: base.charAt(0).toUpperCase() + base.slice(1) };
}

function classifySiteInfo(rawUrl) {
  let host = '';
  try {
    host = new URL(rawUrl || '').hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    host = '';
  }
  if (!host) return { siteDomain: '', siteName: 'Chrome', siteCategory: 'chrome' };
  if (host === 'music.youtube.com') return { siteDomain: host, siteName: 'YT Music', siteCategory: 'youtube' };
  if (host === 'youtube.com' || host.endsWith('.youtube.com')) return { siteDomain: host, siteName: 'YouTube', siteCategory: 'youtube' };
  if (host === 'web.whatsapp.com' || host.endsWith('whatsapp.com')) return { siteDomain: host, siteName: 'WhatsApp', siteCategory: 'whatsapp' };
  if (host === 'web.telegram.org' || host.endsWith('telegram.org')) return { siteDomain: host, siteName: 'Telegram', siteCategory: 'telegram' };
  if (host === 'instagram.com' || host.endsWith('.instagram.com')) return { siteDomain: host, siteName: 'Instagram', siteCategory: 'instagram' };
  if (host === 'web.snapchat.com' || host.endsWith('snapchat.com')) return { siteDomain: host, siteName: 'Snapchat', siteCategory: 'snapchat' };
  if (host === 'mail.google.com') return { siteDomain: host, siteName: 'Gmail', siteCategory: 'gmail' };
  if (host === 'calendar.google.com') return { siteDomain: host, siteName: 'Calendar', siteCategory: 'calendar' };
  if (host === 'github.com' || host.endsWith('.github.com')) return { siteDomain: host, siteName: 'GitHub', siteCategory: 'github' };
  if (host === 'discord.com' || host.endsWith('.discord.com')) return { siteDomain: host, siteName: 'Discord', siteCategory: 'discord' };
  if (host === 'x.com' || host === 'twitter.com' || host.endsWith('.twitter.com')) return { siteDomain: host, siteName: 'X', siteCategory: 'x' };
  if (host === 'twitch.tv' || host.endsWith('.twitch.tv')) return { siteDomain: host, siteName: 'Twitch', siteCategory: 'chrome' };
  if (host === 'reddit.com' || host.endsWith('.reddit.com')) return { siteDomain: host, siteName: 'Reddit', siteCategory: 'chrome' };
  if (host === 'app.slack.com' || host.endsWith('.slack.com')) return { siteDomain: host, siteName: 'Slack', siteCategory: 'chrome' };
  const base = host.split('.')[0] || host;
  return {
    siteDomain: host,
    siteName: base.charAt(0).toUpperCase() + base.slice(1),
    siteCategory: 'chrome',
  };
}

const MESSAGING_NO_FAVICON_HOSTS = new Set([
  'web.whatsapp.com',
  'whatsapp.com',
  'web.telegram.org',
  'telegram.org',
  'instagram.com',
  'www.instagram.com',
  'discord.com',
  'ptb.discord.com',
  'canary.discord.com',
  'mail.google.com',
]);

function isDynamicBadgeFaviconHost(domainOrOrigin) {
  try {
    const raw = (domainOrOrigin || '').trim();
    if (!raw) return false;
    const host = raw.includes('://')
      ? new URL(raw).hostname.toLowerCase().replace(/^www\./, '')
      : raw.toLowerCase().replace(/^www\./, '');
    if (MESSAGING_NO_FAVICON_HOSTS.has(host)) return true;
    return (
      host.endsWith('.whatsapp.com') ||
      host.endsWith('.telegram.org') ||
      host.endsWith('.instagram.com') ||
      host.endsWith('.discord.com')
    );
  } catch {
    return false;
  }
}

const GENERIC_ICON_PATTERNS_BG = [
  '/favicon',
  'favicon.',
  'apple-touch-icon',
  'static.cdninstagram.com',
  'instagram.com/static',
  'static.whatsapp.net',
  'web.whatsapp.com/img',
  'whatsapp.com/favicon',
  'telegram.org/img',
  'youtube.com/s/desktop',
];

function isGenericBgIconUrl(url) {
  if (!url || typeof url !== 'string') return true;
  const lower = url.toLowerCase();
  return GENERIC_ICON_PATTERNS_BG.some((pat) => lower.includes(pat));
}

const MAX_AVATAR_BYTES_BG = 48 * 1024;
const MAX_AVATAR_DATA_URL_LEN_BG = Math.floor((MAX_AVATAR_BYTES_BG * 4) / 3) + 64;

function arrayBufferToBase64Bg(buf) {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function fetchImageAsDataUrlBg(url, opts) {
  if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url.trim())) return null;
  if (!(opts && opts.allowFavicon) && isGenericBgIconUrl(url)) return null;
  try {
    const res = await fetch(url.trim());
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!blob || blob.size === 0 || blob.size > 2 * 1024 * 1024) return null;
    if (blob.type && !blob.type.startsWith('image/')) return null;

    // Resize/compress to 96x96 when OffscreenCanvas is available so avatars stay well under 48 KB.
    if (typeof createImageBitmap === 'function' && typeof OffscreenCanvas === 'function') {
      try {
        const bitmap = await createImageBitmap(blob);
        const side = Math.min(bitmap.width || 0, bitmap.height || 0);
        if (side > 0) {
          const outSize = 96;
          const sx = Math.max(0, Math.floor((bitmap.width - side) / 2));
          const sy = Math.max(0, Math.floor((bitmap.height - side) / 2));
          const canvas = new OffscreenCanvas(outSize, outSize);
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, outSize, outSize);
            if (typeof bitmap.close === 'function') bitmap.close();
            for (const [mime, quality] of [
              ['image/webp', 0.82],
              ['image/jpeg', 0.82],
            ]) {
              const outBlob = await canvas.convertToBlob({ type: mime, quality });
              if (outBlob && outBlob.size > 0 && outBlob.size <= MAX_AVATAR_BYTES_BG) {
                const buf = await outBlob.arrayBuffer();
                const dataUrl = `data:${mime};base64,${arrayBufferToBase64Bg(buf)}`;
                if (dataUrl.length <= MAX_AVATAR_DATA_URL_LEN_BG) {
                  return dataUrl;
                }
              }
            }
          }
        }
        if (typeof bitmap.close === 'function') bitmap.close();
      } catch {
        // Fall through to raw encoding if blob is already <= 48 KB
      }
    }

    if (blob.size > MAX_AVATAR_BYTES_BG) return null;
    const mime = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/jpeg';
    const buf = await blob.arrayBuffer();
    const dataUrl = `data:${mime};base64,${arrayBufferToBase64Bg(buf)}`;
    return dataUrl.length <= MAX_AVATAR_DATA_URL_LEN_BG ? dataUrl : null;
  } catch {
    return null;
  }
}

function lookupDomAvatarAndSender(platform, senderName, bodyPreview) {
  const norm = (s) => (s || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const targetSender = norm(senderName);
  const targetBody = norm(bodyPreview).slice(0, 32);
  const isGenericSender =
    !targetSender ||
    targetSender === 'whatsapp' ||
    targetSender === 'instagram' ||
    targetSender === 'telegram' ||
    targetSender === 'chrome';

  if (platform === 'whatsapp') {
    const rows = Array.from(
      document.querySelectorAll('#pane-side [role="listitem"], #pane-side [role="row"], #pane-side ._ak8l'),
    );
    let matchedRow = null;
    if (!isGenericSender) {
      for (const row of rows) {
        const titleEl = row.querySelector('span[title]');
        const titleVal = norm(titleEl?.getAttribute('title') || titleEl?.textContent);
        if (titleVal && (titleVal === targetSender || titleVal.includes(targetSender) || targetSender.includes(titleVal))) {
          matchedRow = row;
          break;
        }
      }
    }
    if (!matchedRow && targetBody) {
      for (const row of rows) {
        const txt = norm(row.textContent);
        if (txt.includes(targetBody)) {
          matchedRow = row;
          break;
        }
      }
    }
    if (!matchedRow && isGenericSender) {
      matchedRow = rows.find((r) => r.querySelector('[aria-label*="unread" i]')) || rows[0] || null;
    }
    if (!matchedRow) return null;
    const img = matchedRow.querySelector('img[src]');
    const titleEl = matchedRow.querySelector('span[title]');
    const foundName = (titleEl?.getAttribute('title') || titleEl?.textContent || '').trim();
    const imgSrc = img?.getAttribute('src') || '';
    return {
      senderName: foundName || null,
      avatarUrl: imgSrc && /^https?:\/\//i.test(imgSrc) ? imgSrc : null,
    };
  }

  if (platform === 'instagram') {
    const rows = Array.from(
      document.querySelectorAll('div[role="list"] [role="button"], nav [role="button"], a[href*="/direct/t/"]'),
    );
    let matchedRow = null;
    if (targetBody) {
      // Prioritize rows whose snippet ends with or contains the message preview
      for (const row of rows) {
        const txt = norm(row.textContent);
        if (txt && txt.endsWith(targetBody)) {
          matchedRow = row;
          break;
        }
      }
      if (!matchedRow) {
        for (const row of rows) {
          const txt = norm(row.textContent);
          if (txt && txt.includes(targetBody)) {
            matchedRow = row;
            break;
          }
        }
      }
    }
    if (!matchedRow && !isGenericSender) {
      for (const row of rows) {
        const txt = norm(row.textContent);
        if (txt && txt.includes(targetSender)) {
          matchedRow = row;
          break;
        }
      }
    }
    if (!matchedRow && isGenericSender) {
      matchedRow =
        rows.find((r) => /unread/i.test(r.getAttribute('aria-label') || '') || r.querySelector('[aria-label*="unread" i]')) ||
        rows[0] ||
        null;
    }
    if (!matchedRow) return null;
    const img = matchedRow.querySelector('img[src]');
    const spans = Array.from(matchedRow.querySelectorAll('span[dir="auto"], span')).map((s) =>
      (s.textContent || '').trim(),
    );
    const candidateName = spans.find(
      (s) =>
        s.length >= 2 &&
        s.length <= 42 &&
        !['instagram', 'messages', 'notifications'].includes(norm(s)) &&
        (!targetBody || !norm(s).includes(targetBody)) &&
        !/^\d+[smhdw]$/.test(s) &&
        !/^(active|seen|sent|you:|liked a message)/i.test(s),
    );
    const imgSrc = img?.getAttribute('src') || '';
    return {
      senderName: candidateName || null,
      avatarUrl: imgSrc && /^https?:\/\//i.test(imgSrc) ? imgSrc : null,
    };
  }

  return null;
}

function queryTabDomAvatar(tab, platform, senderName, bodyPreview) {
  return new Promise((resolve) => {
    if (!tab || typeof tab.id !== 'number') {
      resolve(null);
      return;
    }
    try {
      chrome.scripting.executeScript(
        {
          target: { tabId: tab.id },
          func: lookupDomAvatarAndSender,
          args: [platform, senderName || '', bodyPreview || ''],
        },
        (results) => {
          if (chrome.runtime.lastError || !Array.isArray(results) || !results[0]) {
            resolve(null);
            return;
          }
          resolve(results[0].result || null);
        },
      );
    } catch {
      resolve(null);
    }
  });
}

async function resolveMessagingAvatarFallback(platform, senderName, bodyPreview, tabId) {
  if (platform !== 'whatsapp' && platform !== 'instagram') return null;
  const hostMatches =
    platform === 'whatsapp' ? ['*://web.whatsapp.com/*'] : ['*://*.instagram.com/*'];
  let targetTab = null;
  if (typeof tabId === 'number' && tabId >= 0) {
    targetTab = await new Promise((resolve) => {
      chrome.tabs.get(tabId, (t) => resolve(chrome.runtime.lastError ? null : t));
    });
  }
  if (!targetTab) {
    const tabs = await new Promise((resolve) => {
      chrome.tabs.query({ url: hostMatches }, (list) =>
        resolve(chrome.runtime.lastError || !Array.isArray(list) ? [] : list),
      );
    });
    targetTab = tabs.find((t) => t && !t.discarded) || tabs[0] || null;
  }
  if (!targetTab) return null;
  const domInfo = await queryTabDomAvatar(targetTab, platform, senderName, bodyPreview);
  if (!domInfo) return null;
  let avatarDataUrl = null;
  if (domInfo.avatarUrl) {
    avatarDataUrl = await fetchImageAsDataUrlBg(domInfo.avatarUrl);
  }
  return {
    tabId: targetTab.id,
    senderName: domInfo.senderName || null,
    avatarDataUrl,
  };
}

const IG_AVATAR_CACHE_TTL_MS = 30 * 60 * 1000;
const IG_AVATAR_CACHE_MAX = 48;
const igAvatarCache = new Map(); // avatarUrl -> { dataUrl, ts }

function getCachedIgAvatar(url) {
  if (!url) return null;
  const hit = igAvatarCache.get(url);
  if (!hit) return null;
  if (Date.now() - hit.ts > IG_AVATAR_CACHE_TTL_MS) {
    igAvatarCache.delete(url);
    return null;
  }
  return hit.dataUrl;
}

function setCachedIgAvatar(url, dataUrl) {
  if (!url || !dataUrl) return;
  if (igAvatarCache.has(url)) igAvatarCache.delete(url);
  igAvatarCache.set(url, { dataUrl, ts: Date.now() });
  if (igAvatarCache.size > IG_AVATAR_CACHE_MAX) {
    const oldest = igAvatarCache.keys().next().value;
    if (oldest !== undefined) igAvatarCache.delete(oldest);
  }
}

const IG_ENRICH_CACHE_KEY = 'windai_ig_enrich_cache_v1';
const IG_ENRICH_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const IG_ENRICH_CACHE_MAX = 30;
const IG_THREAD_MAP_KEY = 'igThreadMap';
const IG_THREAD_MAP_MAX = 300;
const IG_THREAD_ID_RE = /^\d{10,25}$/;
let igThreadMap = {};
let igThreadMapLoaded = false;
const inFlightIgEnrich = new Map();
let lastIgEnrichPromise = null;
let lastIgEnrichAt = 0;

function normalizeIgNameKey(raw) {
  return String(raw || '')
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

async function ensureIgThreadMapLoaded() {
  if (igThreadMapLoaded) return;
  igThreadMapLoaded = true;
  try {
    const data = await new Promise((resolve) => {
      chrome.storage.local.get([IG_THREAD_MAP_KEY], (res) =>
        resolve(chrome.runtime.lastError || !res ? {} : res),
      );
    });
    const raw = data && data[IG_THREAD_MAP_KEY];
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      igThreadMap = { ...raw };
    }
  } catch {
    igThreadMap = {};
  }
}

async function upsertIgThreadMapEntries(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return;
  await ensureIgThreadMapLoaded();
  const now = Date.now();
  let changed = false;

  for (const item of entries) {
    if (!item || typeof item !== 'object') continue;
    const tid = String(item.threadId || '').trim();
    if (!IG_THREAD_ID_RE.test(tid)) continue;
    const names = Array.isArray(item.names) ? item.names : [];
    const avatarUrl =
      typeof item.avatarUrl === 'string' && /^https:\/\//i.test(item.avatarUrl) ? item.avatarUrl : '';
    for (const rawName of names) {
      const key = normalizeIgNameKey(rawName);
      if (!key || key === 'instagram' || key === 'messages' || key.length > 100) continue;
      const prev = igThreadMap[key];
      if (!prev || prev.threadId !== tid || (!prev.avatarUrl && avatarUrl)) {
        igThreadMap[key] = {
          threadId: tid,
          avatarUrl: avatarUrl || (prev && prev.avatarUrl) || '',
          updatedAt: now,
        };
        changed = true;
      } else {
        prev.updatedAt = now;
      }
    }
  }

  if (!changed) return;
  const allKeys = Object.keys(igThreadMap);
  if (allKeys.length > IG_THREAD_MAP_MAX) {
    allKeys.sort((a, b) => Number(igThreadMap[b]?.updatedAt || 0) - Number(igThreadMap[a]?.updatedAt || 0));
    const trimmed = {};
    for (let i = 0; i < IG_THREAD_MAP_MAX; i += 1) {
      trimmed[allKeys[i]] = igThreadMap[allKeys[i]];
    }
    igThreadMap = trimmed;
  }
  try {
    chrome.storage.local.set({ [IG_THREAD_MAP_KEY]: igThreadMap }, () => {
      void chrome.runtime.lastError;
    });
  } catch {
    // ignore
  }
}

async function lookupIgThreadId(senderName) {
  const key = normalizeIgNameKey(senderName);
  if (!key || key === 'instagram') return '';
  await ensureIgThreadMapLoaded();
  const hit = igThreadMap[key];
  if (hit && IG_THREAD_ID_RE.test(String(hit.threadId || ''))) {
    return String(hit.threadId);
  }
  return '';
}
const igEnrichMemCache = new Map(); // key (threadId or lower senderName) -> { senderName, avatarDataUrl, threadId, cachedAt }
let igEnrichCacheLoaded = false;

async function ensureIgEnrichCacheLoaded() {
  if (igEnrichCacheLoaded) return;
  igEnrichCacheLoaded = true;
  try {
    if (!chrome?.storage?.local) return;
    const data = await new Promise((resolve) => {
      chrome.storage.local.get([IG_ENRICH_CACHE_KEY], (res) =>
        resolve(chrome.runtime.lastError ? null : res),
      );
    });
    const raw = data && data[IG_ENRICH_CACHE_KEY];
    if (!raw || typeof raw !== 'object') return;
    const now = Date.now();
    for (const [k, v] of Object.entries(raw)) {
      if (!v || typeof v !== 'object') continue;
      if (now - Number(v.cachedAt || 0) > IG_ENRICH_CACHE_TTL_MS) continue;
      if (!v.senderName) continue;
      igEnrichMemCache.set(k, {
        senderName: String(v.senderName),
        avatarDataUrl:
          typeof v.avatarDataUrl === 'string' && v.avatarDataUrl.startsWith('data:image/')
            ? v.avatarDataUrl
            : null,
        threadId: typeof v.threadId === 'string' && v.threadId ? v.threadId : null,
        cachedAt: Number(v.cachedAt) || now,
      });
    }
  } catch {
    // ignore storage read error
  }
}

function getCachedIgProfile(threadId, senderName) {
  const now = Date.now();
  const keys = [];
  if (threadId) keys.push(`t:${String(threadId).trim()}`);
  if (senderName) keys.push(`n:${String(senderName).trim().toLowerCase()}`);
  for (const k of keys) {
    const hit = igEnrichMemCache.get(k);
    if (!hit) continue;
    if (now - hit.cachedAt > IG_ENRICH_CACHE_TTL_MS) {
      igEnrichMemCache.delete(k);
      continue;
    }
    return hit;
  }
  return null;
}

function saveCachedIgProfile(senderName, avatarDataUrl, threadId) {
  if (!senderName) return;
  const now = Date.now();
  const record = {
    senderName: String(senderName).trim(),
    avatarDataUrl:
      typeof avatarDataUrl === 'string' && avatarDataUrl.startsWith('data:image/')
        ? avatarDataUrl
        : null,
    threadId: threadId ? String(threadId).trim() : null,
    cachedAt: now,
  };
  if (record.threadId) {
    igEnrichMemCache.delete(`t:${record.threadId}`);
    igEnrichMemCache.set(`t:${record.threadId}`, record);
  }
  const nameKey = `n:${record.senderName.toLowerCase()}`;
  igEnrichMemCache.delete(nameKey);
  igEnrichMemCache.set(nameKey, record);
  while (igEnrichMemCache.size > IG_ENRICH_CACHE_MAX) {
    const oldest = igEnrichMemCache.keys().next().value;
    if (oldest === undefined) break;
    igEnrichMemCache.delete(oldest);
  }
  try {
    if (!chrome?.storage?.local) return;
    const obj = {};
    for (const [k, v] of igEnrichMemCache.entries()) {
      obj[k] = v;
    }
    chrome.storage.local.set({ [IG_ENRICH_CACHE_KEY]: obj }, () => {
      void chrome.runtime.lastError;
    });
  } catch {
    // ignore storage quota errors
  }
}

const IG_THREAD_CACHE_MAX = 120;
const IG_CONTACTS_CACHE_MAX = 200;
const IG_RECENT_MSGS_MAX = 80;
const IG_RECENT_DM_WINDOW_MS = 30000;
const globalInstaThreadCache = new Map();
const globalInstaContacts = new Map();
const globalInstaRecentMsgs = [];
const igPendingAvatarPersists = new Set();

function persistWsAvatarLazy(key, senderName, avatarUrl, threadId) {
  if (!senderName || !avatarUrl || igPendingAvatarPersists.has(avatarUrl)) return;
  const cachedDataUrl = getCachedIgAvatar(avatarUrl);
  if (cachedDataUrl) {
    saveCachedIgProfile(senderName, cachedDataUrl, threadId || key);
    return;
  }
  igPendingAvatarPersists.add(avatarUrl);
  void fetchImageAsDataUrlBg(avatarUrl)
    .then((dataUrl) => {
      if (dataUrl) {
        setCachedIgAvatar(avatarUrl, dataUrl);
        saveCachedIgProfile(senderName, dataUrl, threadId || key);
      }
    })
    .finally(() => {
      igPendingAvatarPersists.delete(avatarUrl);
    });
}

function upsertGlobalInstaContacts(contacts) {
  if (!Array.isArray(contacts)) return;
  for (const c of contacts) {
    if (!c || !c.contactId) continue;
    const cid = String(c.contactId).trim();
    if (!cid) continue;
    const prev = globalInstaContacts.get(cid);
    const merged = {
      contactId: cid,
      senderName:
        (typeof c.senderName === 'string' && c.senderName.trim()) ||
        (typeof c.senderHandle === 'string' && c.senderHandle.trim()) ||
        prev?.senderName ||
        '',
      senderHandle:
        (typeof c.senderHandle === 'string' && c.senderHandle.trim()) || prev?.senderHandle || '',
      avatarUrl:
        typeof c.avatarUrl === 'string' && /^https:\/\//i.test(c.avatarUrl)
          ? c.avatarUrl
          : prev?.avatarUrl || '',
      updatedAt: Math.max(Number(c.updatedAt) || 0, prev?.updatedAt || 0, Date.now()),
    };
    if (!merged.senderName && !merged.senderHandle && !merged.avatarUrl) continue;
    if (globalInstaContacts.has(cid)) globalInstaContacts.delete(cid);
    globalInstaContacts.set(cid, merged);
    while (globalInstaContacts.size > IG_CONTACTS_CACHE_MAX) {
      const oldest = globalInstaContacts.keys().next().value;
      if (oldest === undefined) break;
      globalInstaContacts.delete(oldest);
    }
    if (merged.senderName && merged.avatarUrl) {
      persistWsAvatarLazy(cid, merged.senderName, merged.avatarUrl, null);
    }
  }
}

function upsertGlobalInstaRecentMsgs(msgs) {
  if (!Array.isArray(msgs)) return;
  for (const m of msgs) {
    if (!m || typeof m !== 'object') continue;
    const threadId = m.threadId ? String(m.threadId).trim() : '';
    const senderId = m.senderId ? String(m.senderId).trim() : '';
    const senderName = typeof m.senderName === 'string' ? m.senderName.trim() : '';
    const avatarUrl =
      typeof m.avatarUrl === 'string' && /^https:\/\//i.test(m.avatarUrl) ? m.avatarUrl.trim() : '';
    const text = typeof m.text === 'string' ? m.text.trim() : '';
    const timestamp = Number(m.timestamp) || Date.now();
    if (!threadId && !senderId && !text) continue;
    const dup = globalInstaRecentMsgs.find(
      (x) =>
        x.threadId === threadId &&
        x.senderId === senderId &&
        x.text === text &&
        Math.abs(x.timestamp - timestamp) < 2000,
    );
    if (dup) {
      if (!dup.senderName && senderName) dup.senderName = senderName;
      if (!dup.avatarUrl && avatarUrl) dup.avatarUrl = avatarUrl;
      continue;
    }
    globalInstaRecentMsgs.push({ threadId, senderId, senderName, avatarUrl, text, timestamp });
    while (globalInstaRecentMsgs.length > IG_RECENT_MSGS_MAX) {
      globalInstaRecentMsgs.shift();
    }
  }
}

function upsertGlobalInstaThreads(threads) {
  if (!Array.isArray(threads)) return;
  for (const t of threads) {
    if (!t || !t.threadId) continue;
    const tid = String(t.threadId).trim();
    if (!tid) continue;
    const prev = globalInstaThreadCache.get(tid);
    const merged = {
      threadId: tid,
      senderName: (typeof t.senderName === 'string' && t.senderName.trim()) || prev?.senderName || '',
      senderHandle: (typeof t.senderHandle === 'string' && t.senderHandle.trim()) || prev?.senderHandle || '',
      senderId: t.senderId ? String(t.senderId).trim() : prev?.senderId || '',
      avatarUrl:
        typeof t.avatarUrl === 'string' && /^https:\/\//i.test(t.avatarUrl)
          ? t.avatarUrl
          : prev?.avatarUrl || '',
      lastText: (typeof t.lastText === 'string' && t.lastText.trim()) || prev?.lastText || '',
      recentTexts: Array.from(
        new Set([
          ...(Array.isArray(t.recentTexts)
            ? t.recentTexts.map((x) => String(x || '').trim()).filter(Boolean)
            : []),
          ...(typeof t.lastText === 'string' && t.lastText.trim() ? [t.lastText.trim()] : []),
          ...(prev && Array.isArray(prev.recentTexts) ? prev.recentTexts : []),
        ]),
      ).slice(0, 10),
      updatedAt: Math.max(Number(t.updatedAt) || 0, prev?.updatedAt || 0, Date.now()),
      isUnread: typeof t.isUnread === 'boolean' ? t.isUnread : Boolean(prev?.isUnread),
    };
    if (!merged.senderName && !merged.senderHandle && !merged.avatarUrl && !merged.lastText && !merged.senderId) continue;
    if (globalInstaThreadCache.has(tid)) globalInstaThreadCache.delete(tid);
    globalInstaThreadCache.set(tid, merged);
    while (globalInstaThreadCache.size > IG_THREAD_CACHE_MAX) {
      const oldest = globalInstaThreadCache.keys().next().value;
      if (oldest === undefined) break;
      globalInstaThreadCache.delete(oldest);
    }
    if (merged.senderName && merged.avatarUrl && !tid.startsWith('dom:')) {
      persistWsAvatarLazy(tid, merged.senderName, merged.avatarUrl, tid);
    }
  }
}

function resolveGlobalInstaContactAndThread(threadId, senderId, fallbackName, fallbackAvatar) {
  const tid = threadId ? String(threadId).trim() : '';
  const sid = senderId ? String(senderId).trim() : '';
  const thread = tid ? globalInstaThreadCache.get(tid) : null;
  const contact = sid
    ? globalInstaContacts.get(sid)
    : thread?.senderId
      ? globalInstaContacts.get(thread.senderId)
      : null;

  const senderName =
    (typeof fallbackName === 'string' && fallbackName.trim()) ||
    contact?.senderName ||
    contact?.senderHandle ||
    thread?.senderName ||
    thread?.senderHandle ||
    '';
  const senderHandle = contact?.senderHandle || thread?.senderHandle || '';
  const avatarUrl =
    (typeof fallbackAvatar === 'string' && /^https:\/\//i.test(fallbackAvatar) ? fallbackAvatar.trim() : '') ||
    contact?.avatarUrl ||
    thread?.avatarUrl ||
    '';
  if (!senderName && !senderHandle && !avatarUrl) return null;
  return {
    threadId: tid || thread?.threadId || '',
    senderId: sid || thread?.senderId || '',
    senderName: senderName || senderHandle,
    senderHandle,
    avatarUrl,
  };
}

function matchFromLightspeedRecentMsgs(bodyHint, launchUrlHint) {
  const now = Date.now();
  const launchMatch = String(launchUrlHint || '').match(/\/direct\/t\/(\d+)/i);
  const launchTid = launchMatch ? launchMatch[1] : '';
  if (launchTid) {
    const exact = resolveGlobalInstaContactAndThread(launchTid, '');
    if (exact && (exact.senderName || exact.senderHandle)) return exact;
  }

  const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const targetBody = norm(bodyHint);
  const isMeaningful =
    targetBody.length >= 1 &&
    targetBody !== 'new notification' &&
    !/(sent a reel|sent a post|sent an attachment|sent you a message|sent a photo|liked a message)/i.test(targetBody) &&
    !targetBody.startsWith('from ');

  // Supports 1-char messages like "Y" (case-insensitive trimmed exact or substring match)
  const textMatches = (raw) => {
    const lt = norm(raw);
    if (!lt || !targetBody) return false;
    if (lt === targetBody) return true;
    if (targetBody.length <= 2) return lt === targetBody;
    return lt.includes(targetBody) || (lt.length >= 3 && targetBody.includes(lt));
  };

  if (isMeaningful) {
    for (let i = globalInstaRecentMsgs.length - 1; i >= 0; i -= 1) {
      const m = globalInstaRecentMsgs[i];
      if (!m || now - (Number(m.timestamp) || 0) > IG_RECENT_DM_WINDOW_MS) continue;
      if (m.text && textMatches(m.text)) {
        const hit = resolveGlobalInstaContactAndThread(m.threadId, m.senderId, m.senderName, m.avatarUrl);
        if (hit) return hit;
      }
    }

    const entries = Array.from(globalInstaThreadCache.values()).sort(
      (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0),
    );
    for (const e of entries) {
      const pool = [e.lastText || '', ...(Array.isArray(e.recentTexts) ? e.recentTexts : [])];
      if (pool.some(textMatches)) {
        const hit = resolveGlobalInstaContactAndThread(e.threadId, e.senderId);
        if (hit) return hit;
      }
    }
  }

  // Fallback within 30s window only for media alerts or exact single-new-DM case
  if (!isMeaningful) {
    for (let i = globalInstaRecentMsgs.length - 1; i >= 0; i -= 1) {
      const m = globalInstaRecentMsgs[i];
      if (now - (Number(m.timestamp) || 0) <= IG_RECENT_DM_WINDOW_MS) {
        const hit = resolveGlobalInstaContactAndThread(m.threadId, m.senderId, m.senderName, m.avatarUrl);
        if (hit) return hit;
      }
    }
  }

  return null;
}

// When this message was sent, or null. Chrome can deliver its notification minutes later.
function instaSentAt(body, found) {
  const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const text = norm(body);
  if (!text || !found?.senderName) return null;
  // The newest one with these words, so that a new "ok" is never taken for an old one.
  for (let i = globalInstaRecentMsgs.length - 1; i >= 0; i -= 1) {
    const m = globalInstaRecentMsgs[i];
    if (norm(m.text) !== text) continue;
    const from = resolveGlobalInstaContactAndThread(m.threadId, m.senderId, m.senderName, m.avatarUrl);
    if (m.threadId === found.threadId || norm(from?.senderName) === norm(found.senderName)) return m.timestamp;
  }
  return null;
}

function matchFromGlobalInstaCache(bodyHint, launchUrlHint) {
  return matchFromLightspeedRecentMsgs(bodyHint, launchUrlHint);
}

function queryInstaTabPassiveCache(tabId, bodyHint, launchUrlHint) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(
        tabId,
        {
          type: 'insta-cache-lookup',
          requestId: `ig-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          body: bodyHint || '',
          launchUrl: launchUrlHint || '',
        },
        { frameId: 0 },
        (resp) => {
          if (chrome.runtime.lastError || !resp || typeof resp !== 'object') {
            resolve(null);
            return;
          }
          resolve(resp.match || null);
        },
      );
    } catch {
      resolve(null);
    }
  });
}

// Dead /api/v1/direct_v2/inbox/ lookup removed (404 HTML on www.instagram.com).

async function runInstaScrollPeekStep(tabId, bodyHint, phase) {
  try {
    return await new Promise((resolve) => {
      chrome.scripting.executeScript(
        {
          target: { tabId, allFrames: false },
          func: (b, p) =>
            typeof window.__windaiInstaScrollPeekStep === 'function'
              ? window.__windaiInstaScrollPeekStep(b, p)
              : { matched: false, source: 'dom-none', scrolled: false, savedTop: 0 },
          args: [bodyHint || '', phase],
        },
        (results) => {
          if (chrome.runtime.lastError || !Array.isArray(results) || !results[0]) {
            resolve({ matched: false, source: 'dom-none', scrolled: false, savedTop: 0 });
            return;
          }
          resolve(results[0].result || { matched: false, source: 'dom-none', scrolled: false, savedTop: 0 });
        },
      );
    });
  } catch {
    return { matched: false, source: 'dom-none', scrolled: false, savedTop: 0 };
  }
}

// Layer 1: Live /direct/ active-chat & sidebar DOM scanner via insta-dom-reader.js
async function runLayer1InstaDomReader(tabId, bodyHint, launchUrlHint, attempt = 1) {
  try {
    if (attempt === 1) {
      await new Promise((resolve) => {
        chrome.scripting.executeScript(
          { target: { tabId, allFrames: false }, files: ['insta-dom-reader.js'] },
          () => {
            void chrome.runtime.lastError;
            resolve();
          },
        );
      });
    }
    const res = await new Promise((resolve) => {
      chrome.scripting.executeScript(
        {
          target: { tabId, allFrames: false },
          func: (b, l, a) =>
            typeof window.__windaiInstaDomScan === 'function'
              ? window.__windaiInstaDomScan(b, l, a)
              : { matched: false, source: 'dom-none', attempt: a },
          args: [bodyHint || '', launchUrlHint || '', attempt],
        },
        (results) => {
          if (chrome.runtime.lastError || !Array.isArray(results) || !results[0]) {
            resolve({ matched: false, source: 'dom-none', attempt });
            return;
          }
          resolve(results[0].result || { matched: false, source: 'dom-none', attempt });
        },
      );
    });
    return res;
  } catch {
    return { matched: false, source: 'dom-none', attempt };
  }
}

async function resolveInstagramLocal(bodyHint, launchUrlHint, preferredTabId) {
  await ensureIgEnrichCacheLoaded();

  const igTabs = await new Promise((resolve) => {
    chrome.tabs.query({ url: ['https://www.instagram.com/*', 'https://instagram.com/*'] }, (list) =>
      resolve(chrome.runtime.lastError || !Array.isArray(list) ? [] : list),
    );
  });
  const liveTabs = igTabs.filter((t) => t && typeof t.id === 'number' && !t.discarded);
  if (typeof preferredTabId === 'number' && preferredTabId >= 0) {
    liveTabs.sort((a, b) => (a.id === preferredTabId ? -1 : b.id === preferredTabId ? 1 : 0));
  }
  const directTabs = liveTabs.filter((t) => String(t.url || '').includes('/direct'));
  const targetTab = directTabs[0] || liveTabs[0] || null;

  const launchMatch = String(launchUrlHint || '').match(/\/direct\/t\/(\d+)/i);
  const launchTid = launchMatch ? launchMatch[1] : '';

  let matched = null;
  let source = 'none';
  let lastError = null;

  async function tryLightspeedCacheMatch() {
    const globalHit = matchFromLightspeedRecentMsgs(bodyHint, launchUrlHint);
    if (globalHit && (globalHit.senderName || globalHit.senderHandle)) {
      return {
        matched: {
          senderName: globalHit.senderName || globalHit.senderHandle,
          avatarUrl: globalHit.avatarUrl || null,
          threadId:
            globalHit.threadId && !String(globalHit.threadId).startsWith('dom:')
              ? String(globalHit.threadId)
              : null,
          tabId: targetTab ? targetTab.id : null,
        },
        source: 'lightspeed-ws',
      };
    }
    for (const lt of liveTabs) {
      const tabMatch = await queryInstaTabPassiveCache(lt.id, bodyHint, launchUrlHint);
      if (tabMatch && (tabMatch.senderName || tabMatch.senderHandle)) {
        upsertGlobalInstaThreads([tabMatch]);
        return {
          matched: {
            senderName: tabMatch.senderName || tabMatch.senderHandle,
            avatarUrl: tabMatch.avatarUrl || null,
            threadId:
              tabMatch.threadId && !String(tabMatch.threadId).startsWith('dom:')
                ? String(tabMatch.threadId)
                : null,
            tabId: lt.id,
          },
          source: 'lightspeed-ws',
        };
      }
    }
    return null;
  }

  // Priority 1 (Instant, Scroll-Independent): Lightspeed WebSocket cache (last 30s)
  const lsHit1 = await tryLightspeedCacheMatch();
  if (lsHit1) {
    matched = lsHit1.matched;
    source = lsHit1.source;
  }

  // Priority 2: Mounted DOM check (dom-active / dom-row / hook-msg / fiber-list)
  let lastDomRes = null;
  if (!matched && directTabs.length > 0) {
    const dt = directTabs[0];
    const domRes = await runLayer1InstaDomReader(dt.id, bodyHint, launchUrlHint, 1);
    lastDomRes = domRes;
    const domSrc = domRes?.source || 'dom-none';
    sendWsDebugLog(
      'log-notif-debug',
      `ig-dom tab=${dt.id} attempt=1 matched=${Boolean(domRes?.matched)} src=${domSrc} rows=${Number(domRes?.sidebarRowCount) || 0} activeThread=${Boolean(domRes?.activeThreadDetected)} scrolled=${Boolean(domRes?.scrolled)} savedTop=${Number(domRes?.savedTop) || 0}`,
    );
    if (domRes && domRes.matched && domRes.senderName) {
      matched = {
        senderName: domRes.senderName,
        avatarUrl: domRes.avatarUrl || null,
        threadId: domRes.threadId || null,
        tabId: dt.id,
      };
      source = domSrc;
    }
  }

  // Priority 3: Retry once after 300ms (in case toast beat the Lightspeed WS frame)
  if (!matched && liveTabs.length > 0) {
    await new Promise((r) => setTimeout(r, 300));
    const lsHit2 = await tryLightspeedCacheMatch();
    if (lsHit2) {
      matched = lsHit2.matched;
      source = lsHit2.source;
    } else if (directTabs.length > 0) {
      const dt = directTabs[0];
      const domRes2 = await runLayer1InstaDomReader(dt.id, bodyHint, launchUrlHint, 2);
      lastDomRes = domRes2 || lastDomRes;
      const domSrc2 = domRes2?.source || 'dom-none';
      sendWsDebugLog(
        'log-notif-debug',
        `ig-dom tab=${dt.id} attempt=2 matched=${Boolean(domRes2?.matched)} src=${domSrc2} rows=${Number(domRes2?.sidebarRowCount) || 0} activeThread=${Boolean(domRes2?.activeThreadDetected)} scrolled=${Boolean(domRes2?.scrolled)} savedTop=${Number(domRes2?.savedTop) || 0}`,
      );
      if (domRes2 && domRes2.matched && domRes2.senderName) {
        matched = {
          senderName: domRes2.senderName,
          avatarUrl: domRes2.avatarUrl || null,
          threadId: domRes2.threadId || null,
          tabId: dt.id,
        };
        source = domSrc2;
      }
    }
  }

  // Last resort: scroll-peek if still missed on a scrolled-down hidden /direct/ tab
  if (!matched && directTabs.length > 0 && lastDomRes?.scrolled) {
    const dt = directTabs[0];
    const started = await runInstaScrollPeekStep(dt.id, bodyHint, 'start');
    if (started?.scrolled) {
      try {
        await new Promise((r) => setTimeout(r, 150));
        const peekRes = await runInstaScrollPeekStep(dt.id, bodyHint, 'check-final');
        sendWsDebugLog(
          'log-notif-debug',
          `ig-dom tab=${dt.id} attempt=3 matched=${Boolean(peekRes?.matched)} src=${peekRes?.matched ? 'scroll-peek' : 'dom-none'} scrolled=true savedTop=${Number(peekRes?.savedTop) || 0}`,
        );
        if (peekRes && peekRes.matched && peekRes.senderName) {
          matched = {
            senderName: peekRes.senderName,
            avatarUrl: peekRes.avatarUrl || null,
            threadId: peekRes.threadId || null,
            tabId: dt.id,
          };
          source = 'scroll-peek';
        }
      } finally {
        await runInstaScrollPeekStep(dt.id, bodyHint, 'restore');
      }
    }
  }

  // Priority 3: Persistent chrome.storage.local contact/thread cache (24h TTL)
  if (!matched && launchTid) {
    const cached = getCachedIgProfile(launchTid, null);
    if (cached && cached.senderName) {
      matched = {
        senderName: cached.senderName,
        avatarUrl: null,
        avatarDataUrlCached: cached.avatarDataUrl || null,
        threadId: cached.threadId || launchTid,
        tabId: targetTab ? targetTab.id : null,
      };
      source = 'storage-cache';
    }
  }

  if (!matched && liveTabs.length === 0) {
    lastError = 'no-ig-tab';
  }

  if (matched && matched.senderName) {
    if (!matched.threadId) {
      const mappedTid = await lookupIgThreadId(matched.senderName);
      if (mappedTid) matched.threadId = mappedTid;
    } else if (IG_THREAD_ID_RE.test(String(matched.threadId))) {
      void upsertIgThreadMapEntries([
        { threadId: matched.threadId, names: [matched.senderName], avatarUrl: matched.avatarUrl || '' },
      ]);
    }
    let avatarDataUrl = matched.avatarDataUrlCached || null;
    if (!avatarDataUrl && matched.avatarUrl) {
      avatarDataUrl = getCachedIgAvatar(matched.avatarUrl);
      if (!avatarDataUrl) {
        avatarDataUrl = await fetchImageAsDataUrlBg(matched.avatarUrl);
        if (avatarDataUrl) {
          setCachedIgAvatar(matched.avatarUrl, avatarDataUrl);
        }
      }
    }
    if (!avatarDataUrl) {
      const cachedProfile = getCachedIgProfile(matched.threadId, matched.senderName);
      if (cachedProfile?.avatarDataUrl) {
        avatarDataUrl = cachedProfile.avatarDataUrl;
      }
    }

    saveCachedIgProfile(matched.senderName, avatarDataUrl, matched.threadId);

    sendWsDebugLog(
      'log-notif-debug',
      `ig-enrich src=${source} senderFound=true avatarFound=${Boolean(avatarDataUrl)} threadFound=${Boolean(matched.threadId)}`,
    );
    return {
      ok: true,
      source,
      statusCode: 0,
      error: null,
      tabId: typeof matched.tabId === 'number' ? matched.tabId : targetTab ? targetTab.id : null,
      senderName: matched.senderName,
      senderHandle: null,
      realBody: null,
      body: null,
      avatarDataUrl,
      threadId: matched.threadId || null,
      canReply: true,
    };
  }

  // Clean miss: keep official Instagram logo + "Instagram" (zero fake monogram / broken Reply)
  sendWsDebugLog(
    'log-notif-debug',
    `ig-enrich src=${source} igTabs=${liveTabs.length} directTabs=${directTabs.length} senderFound=false avatarFound=false err=${lastError || 'no-match'}`,
  );
  return {
    ok: false,
    source,
    statusCode: 0,
    error: lastError || 'no-match',
    tabId: targetTab ? targetTab.id : null,
    senderName: null,
    senderHandle: null,
    realBody: null,
    body: null,
    avatarDataUrl: null,
    threadId: null,
    canReply: false,
  };
}

const GENERIC_MAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'icloud.com',
  'proton.me',
  'protonmail.com',
  'rediffmail.com',
]);

function extractRegistrableDomain(rawHost) {
  const host = String(rawHost || '')
    .trim()
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.+$/, '');
  if (!host || !host.includes('.')) return null;
  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return host;
  const sld = parts[parts.length - 2];
  const tld = parts[parts.length - 1];
  const multiPartSlds = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu']);
  if (multiPartSlds.has(sld) && tld.length === 2 && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return parts.slice(-2).join('.');
}

const GMAIL_AVATAR_CACHE_KEY = 'gmailAvatarCacheV1';
const GMAIL_NAME_EMAIL_INDEX_KEY = 'gmailNameEmailIndexV1';
const GMAIL_AVATAR_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const GMAIL_AVATAR_CACHE_MAX = 250;

let gmailAvatarCacheLoaded = false;
const gmailAvatarByEmail = new Map(); // emailLower -> { dataUrl, ts }
const gmailEmailByName = new Map(); // normName -> emailLower

function isRealGooglePhotoUrlBg(raw) {
  if (!raw || typeof raw !== 'string') return false;
  const url = raw.trim();
  if (!/^https?:\/\//i.test(url)) return false;
  if (!/(googleusercontent\.com|ggpht\.com)/i.test(url)) return false;
  if (
    /default-user|\/photo\.jpg(\?|$)|\/a\/default|silhouette|anonymous|cleardot|transparent\.gif|favicon/i.test(
      url,
    )
  ) {
    return false;
  }
  return true;
}

function normalizeGoogleAvatarUrlBg(raw) {
  const url = String(raw || '').trim();
  if (/=s\d+(-[a-z-]+)?$/i.test(url)) {
    return url.replace(/=s\d+(-[a-z-]+)?$/i, '=s96-c');
  }
  if (/\/s\d+(-[a-z-]+)?\//i.test(url)) {
    return url.replace(/\/s\d+(-[a-z-]+)?\//i, '/s96-c/');
  }
  return url;
}

function loadGmailAvatarCache() {
  if (gmailAvatarCacheLoaded) return Promise.resolve();
  gmailAvatarCacheLoaded = true;
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get([GMAIL_AVATAR_CACHE_KEY, GMAIL_NAME_EMAIL_INDEX_KEY], (res) => {
        if (chrome.runtime.lastError || !res) {
          resolve();
          return;
        }
        const now = Date.now();
        const emailsObj = res[GMAIL_AVATAR_CACHE_KEY];
        if (emailsObj && typeof emailsObj === 'object') {
          for (const [k, v] of Object.entries(emailsObj)) {
            if (
              v &&
              typeof v.dataUrl === 'string' &&
              v.dataUrl.startsWith('data:image/') &&
              typeof v.ts === 'number' &&
              now - v.ts < GMAIL_AVATAR_TTL_MS
            ) {
              gmailAvatarByEmail.set(k.toLowerCase(), { dataUrl: v.dataUrl, ts: v.ts });
            }
          }
        }
        const nameObj = res[GMAIL_NAME_EMAIL_INDEX_KEY];
        if (nameObj && typeof nameObj === 'object') {
          for (const [n, e] of Object.entries(nameObj)) {
            if (typeof e === 'string' && e.includes('@')) {
              gmailEmailByName.set(n.toLowerCase(), e.toLowerCase());
            }
          }
        }
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

function persistGmailAvatarCache() {
  try {
    const emailsObj = {};
    for (const [k, v] of gmailAvatarByEmail.entries()) {
      emailsObj[k] = v;
    }
    const nameObj = {};
    for (const [n, e] of gmailEmailByName.entries()) {
      nameObj[n] = e;
    }
    chrome.storage.local.set({
      [GMAIL_AVATAR_CACHE_KEY]: emailsObj,
      [GMAIL_NAME_EMAIL_INDEX_KEY]: nameObj,
    });
  } catch {
    // ignore storage errors
  }
}

async function storeGmailAvatarForEmail(email, name, avatarUrl) {
  await loadGmailAvatarCache();
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) return null;
  if (!isRealGooglePhotoUrlBg(avatarUrl)) return null;
  const normUrl = normalizeGoogleAvatarUrlBg(avatarUrl);
  const dataUrl = await fetchImageAsDataUrlBg(normUrl);
  if (!dataUrl) return null;
  gmailAvatarByEmail.set(cleanEmail, { dataUrl, ts: Date.now() });
  if (gmailAvatarByEmail.size > GMAIL_AVATAR_CACHE_MAX) {
    const oldest = gmailAvatarByEmail.keys().next().value;
    if (oldest !== undefined) gmailAvatarByEmail.delete(oldest);
  }
  const cleanName = String(name || '').trim().toLowerCase();
  if (cleanName && cleanName !== 'gmail' && cleanName !== 'me') {
    gmailEmailByName.set(cleanName, cleanEmail);
  }
  persistGmailAvatarCache();
  return dataUrl;
}

function parseGmailSubjectSnippetBg(rawTitle, rawBody) {
  const body = String(rawBody || '').trim();
  if (!body) return { emailSubject: null, emailSnippet: null };
  let rawSubj = body;
  let rawSnip = '';
  const nlIdx = body.indexOf('\n');
  const dashIdx = body.indexOf(' - ');
  const emDashIdx = body.indexOf(' — ');
  if (nlIdx !== -1) {
    rawSubj = body.slice(0, nlIdx).trim();
    rawSnip = body.slice(nlIdx + 1).trim();
  } else if (dashIdx !== -1) {
    rawSubj = body.slice(0, dashIdx).trim();
    rawSnip = body.slice(dashIdx + 3).trim();
  } else if (emDashIdx !== -1) {
    rawSubj = body.slice(0, emDashIdx).trim();
    rawSnip = body.slice(emDashIdx + 3).trim();
  }
  const subjEmpty = !rawSubj || /^\(no subject\)$/i.test(rawSubj);
  const emailSubject = subjEmpty ? null : rawSubj;
  const cleanSnip = rawSnip.replace(/^\s*[-–—]\s*/, '').trim();
  const emailSnippet = cleanSnip || null;
  return { emailSubject, emailSnippet };
}

async function resolveGmailSender(senderName, subject, body, preferredTabId) {
  await loadGmailAvatarCache();

  const gmailTabs = await new Promise((resolve) => {
    chrome.tabs.query({ url: ['https://mail.google.com/*'] }, (list) =>
      resolve(chrome.runtime.lastError || !Array.isArray(list) ? [] : list),
    );
  });
  const liveTabs = gmailTabs.filter((t) => t && typeof t.id === 'number' && !t.discarded);
  if (typeof preferredTabId === 'number' && preferredTabId >= 0) {
    liveTabs.sort((a, b) => (a.id === preferredTabId ? -1 : b.id === preferredTabId ? 1 : 0));
  }

  let senderEmail = null;
  let avatarUrl = null;
  let scrapedSubject = null;
  let scrapedSnippet = null;
  let selfEmail = null;
  let selfAvatarUrl = null;
  const targetSender = String(senderName || '').trim().toLowerCase();
  const targetSubj = String(subject || '').trim().toLowerCase();

  for (const gt of liveTabs) {
    const res = await new Promise((resolve) => {
      chrome.scripting.executeScript(
        {
          target: { tabId: gt.id },
          func: (sName, sSubj) => {
            // Grab self-account Google profile info from Gmail's top-right account button
            let acctEmail = null;
            let acctAvatar = null;
            const acctBtn = document.querySelector('a[aria-label*="Google Account"]');
            if (acctBtn) {
              const aria = acctBtn.getAttribute('aria-label') || '';
              const em = aria.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
              if (em) acctEmail = em[1].toLowerCase();
              const img = acctBtn.querySelector('img[src*="googleusercontent.com"], img[src*="ggpht.com"]');
              if (img) acctAvatar = img.getAttribute('src') || null;
            }

            const rows = Array.from(document.querySelectorAll('tr.zA')).slice(0, 15);
            const matchText = (hay, needle) => {
              if (!needle || !hay) return false;
              const h = hay.toLowerCase();
              return h.includes(needle) || needle.includes(h);
            };
            let best = null;
            for (const row of rows) {
              const emailEl = row.querySelector('span.zF[email], span.yP[email], span[email]');
              const email = emailEl ? (emailEl.getAttribute('email') || '').trim().toLowerCase() : '';
              if (!email) continue;
              const rowSender = (emailEl.getAttribute('name') || emailEl.textContent || '').trim();
              const subjEl = row.querySelector('span.bog, span[data-thread-id]');
              const rowSubj = (subjEl ? subjEl.textContent : row.textContent || '').trim();
              const subjMatch = sSubj && matchText(rowSubj, sSubj);
              const senderMatch = sName && matchText(rowSender, sName);
              if (subjMatch || senderMatch) {
                const imgEl = row.querySelector('img[src^="https://"], img[src^="http://"]');
                const imgSrc = imgEl ? imgEl.getAttribute('src') || '' : '';
                const snipEl = row.querySelector('span.y2');
                const rawSnip = (snipEl ? snipEl.textContent : '')
                  .replace(/^\s*[-–—]\s*/, '')
                  .trim();
                const hit = {
                  senderEmail: email,
                  senderDisplayName: rowSender || null,
                  avatarUrl: imgSrc && !/favicon|transparent\.gif|cleardot|default-user/i.test(imgSrc) ? imgSrc : null,
                  scrapedSubject: (row.querySelector('span.bog')?.textContent || '').trim() || null,
                  scrapedSnippet: rawSnip || null,
                  selfEmail: acctEmail,
                  selfAvatarUrl: acctAvatar,
                };
                if (subjMatch) return hit;
                if (!best) best = hit;
              }
            }
            return best || { selfEmail: acctEmail, selfAvatarUrl: acctAvatar };
          },
          args: [targetSender, targetSubj],
        },
        (results) => {
          if (chrome.runtime.lastError || !Array.isArray(results) || !results[0]) {
            resolve(null);
            return;
          }
          resolve(results[0].result || null);
        },
      );
    });
    if (res) {
      if (!selfEmail && res.selfEmail) selfEmail = res.selfEmail;
      if (!selfAvatarUrl && res.selfAvatarUrl) selfAvatarUrl = res.selfAvatarUrl;
      if (res.senderEmail) {
        senderEmail = res.senderEmail;
        avatarUrl = res.avatarUrl || null;
        scrapedSubject = res.scrapedSubject || null;
        scrapedSnippet = res.scrapedSnippet || null;
        if (res.senderDisplayName) {
          gmailEmailByName.set(res.senderDisplayName.trim().toLowerCase(), senderEmail);
        }
        break;
      }
    }
  }

  // Fallback: extract email address from senderName/body if no Gmail tab matched
  if (!senderEmail) {
    const emailRe = /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/;
    const m = `${senderName || ''} ${body || ''}`.match(emailRe);
    if (m) senderEmail = m[1].toLowerCase();
  }

  // Secondary normalized senderName -> email index when no Gmail tab is open
  if (!senderEmail && targetSender && gmailEmailByName.has(targetSender)) {
    senderEmail = gmailEmailByName.get(targetSender);
  }

  let senderDomain = null;
  if (senderEmail && senderEmail.includes('@')) {
    const hostPart = senderEmail.split('@')[1];
    const rootDom = extractRegistrableDomain(hostPart);
    if (rootDom && !GENERIC_MAIL_DOMAINS.has(rootDom)) {
      senderDomain = rootDom;
    }
  } else if (targetSender) {
    const domMatch = targetSender.match(/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/);
    if (domMatch) {
      const rootDom = extractRegistrableDomain(domMatch[0]);
      if (rootDom && !GENERIC_MAIL_DOMAINS.has(rootDom)) {
        senderDomain = rootDom;
      }
    }
  }

  let senderIconDataUrl = null;
  const senderEmailLower = senderEmail ? senderEmail.toLowerCase() : null;

  // Priority 2: Self-account Google profile photo (instant match for self-sent emails)
  if (
    senderEmailLower &&
    selfEmail &&
    senderEmailLower === selfEmail.toLowerCase() &&
    selfAvatarUrl &&
    isRealGooglePhotoUrlBg(selfAvatarUrl)
  ) {
    const cachedSelf = gmailAvatarByEmail.get(senderEmailLower);
    if (cachedSelf && Date.now() - cachedSelf.ts < GMAIL_AVATAR_TTL_MS) {
      senderIconDataUrl = cachedSelf.dataUrl;
    } else {
      senderIconDataUrl = await storeGmailAvatarForEmail(senderEmailLower, senderName, selfAvatarUrl);
    }
  }

  // Priority 3: Passive personal sender avatar cache (30-day TTL)
  if (!senderIconDataUrl && senderEmailLower) {
    const cached = gmailAvatarByEmail.get(senderEmailLower);
    if (cached && Date.now() - cached.ts < GMAIL_AVATAR_TTL_MS) {
      senderIconDataUrl = cached.dataUrl;
    }
  }

  // Priority 4: Company / brand domain logo (non-generic domains only)
  if (!senderIconDataUrl && senderDomain) {
    const favUrl = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(senderDomain)}&sz=128`;
    senderIconDataUrl = getCachedIgAvatar(favUrl);
    if (!senderIconDataUrl) {
      senderIconDataUrl = await fetchImageAsDataUrlBg(favUrl, { allowFavicon: true });
      if (senderIconDataUrl) setCachedIgAvatar(favUrl, senderIconDataUrl);
    }
  } else if (!senderIconDataUrl && avatarUrl && isRealGooglePhotoUrlBg(avatarUrl)) {
    const normAvatar = normalizeGoogleAvatarUrlBg(avatarUrl);
    senderIconDataUrl = getCachedIgAvatar(normAvatar);
    if (!senderIconDataUrl) {
      senderIconDataUrl = await fetchImageAsDataUrlBg(normAvatar);
      if (senderIconDataUrl) setCachedIgAvatar(normAvatar, senderIconDataUrl);
    }
  }

  const parsed = parseGmailSubjectSnippetBg(senderName, body);
  return {
    senderEmail,
    senderDomain,
    senderIconDataUrl,
    emailSubject: scrapedSubject || parsed.emailSubject,
    emailSnippet: scrapedSnippet || parsed.emailSnippet,
  };
}

function handleEnrichGmailNotif(cmd) {
  const requestId = typeof cmd.requestId === 'string' ? cmd.requestId : '';
  const senderName = typeof cmd.senderName === 'string' ? cmd.senderName : '';
  const subject = typeof cmd.subject === 'string' ? cmd.subject : '';
  const body = typeof cmd.body === 'string' ? cmd.body : '';
  const tabId = typeof cmd.tabId === 'number' ? cmd.tabId : null;
  if (!requestId) return;

  void resolveGmailSender(senderName, subject, body, tabId).then((res) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: 'enrich-gmail-notif-result',
        requestId,
        notificationId: cmd.notificationId || '',
        senderEmail: res?.senderEmail || null,
        senderDomain: res?.senderDomain || null,
        senderIconDataUrl: res?.senderIconDataUrl || null,
        emailSubject: res?.emailSubject || null,
        emailSnippet: res?.emailSnippet || null,
      }),
    );
  });
}

function handleEnrichInstagramNotif(cmd) {
  const requestId = typeof cmd.requestId === 'string' ? cmd.requestId : '';
  const notifId = typeof cmd.notificationId === 'string' ? cmd.notificationId : '';
  const body = typeof cmd.body === 'string' ? cmd.body : '';
  const launchUrl = typeof cmd.launchUrl === 'string' ? cmd.launchUrl : '';
  const tabId = typeof cmd.tabId === 'number' ? cmd.tabId : null;
  if (!requestId) return;

  const p = resolveInstagramLocal(body, launchUrl, tabId);
  if (notifId) inFlightIgEnrich.set(notifId, p);
  lastIgEnrichPromise = p;
  lastIgEnrichAt = Date.now();

  void p
    .then((res) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      ws.send(
        JSON.stringify({
          type: 'enrich-instagram-notif-result',
          requestId,
          notificationId: cmd.notificationId || '',
          source: res?.source || 'none',
          senderName: res?.senderName || null,
          senderHandle: res?.senderHandle || null,
          avatarDataUrl: res?.avatarDataUrl || null,
          threadId: res?.threadId || null,
          realBody: res?.realBody || null,
          sentAt: instaSentAt(body, res),
          tabId: typeof res?.tabId === 'number' ? res.tabId : null,
          ok: Boolean(res?.ok),
          statusCode: Number(res?.statusCode) || 0,
          error: res?.error || null,
        }),
      );
    })
    .finally(() => {
      if (notifId && inFlightIgEnrich.get(notifId) === p) {
        inFlightIgEnrich.delete(notifId);
      }
    });
}

function handleEnrichWebNotification(cmd) {
  const requestId = typeof cmd.requestId === 'string' ? cmd.requestId : '';
  const platform = typeof cmd.platform === 'string' ? cmd.platform : '';
  const senderName = typeof cmd.senderName === 'string' ? cmd.senderName : '';
  const body = typeof cmd.body === 'string' ? cmd.body : '';
  const tabId = typeof cmd.tabId === 'number' ? cmd.tabId : null;
  if (!requestId) return;

  void resolveMessagingAvatarFallback(platform, senderName, body, tabId).then((res) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: 'enrich-web-notification-result',
        requestId,
        notificationId: cmd.notificationId || '',
        ...(res ? res : {}),
      }),
    );
  });
}

function emitTabFaviconsSnapshot() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] }, (tabs) => {
      if (chrome.runtime.lastError || !Array.isArray(tabs)) return;
      const items = [];
      const seen = new Set();
      for (const t of tabs) {
        if (!t || !t.url || !isValidHttpOrDataUrl(t.favIconUrl)) continue;
        const origin = getOriginSafe(t.url);
        // Never relay dynamic unread-count tab favicons (e.g., WhatsApp green "1" badge).
        if (!origin || seen.has(origin) || isDynamicBadgeFaviconHost(origin)) continue;
        seen.add(origin);
        items.push({ origin, favIconUrl: t.favIconUrl, tabId: t.id });
      }
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'tab-favicons', items }));
      }
    });
  } catch {
    // ignore
  }
}

function sendOpenNotifTargetAck(id, handled, meta = {}) {
  if (!id || !ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(
      JSON.stringify({
        type: 'open-notif-target-ack',
        id,
        handled: Boolean(handled),
        tabFound: typeof meta.tabFound === 'boolean' ? meta.tabFound : Boolean(handled),
        matched: Boolean(meta.matched),
        method: typeof meta.method === 'string' ? meta.method : handled ? 'ok' : 'unhandled',
      }),
    );
  } catch {
    // ignore send error
  }
}

function queryTabsAsync(queryInfo) {
  return new Promise((resolve) => {
    chrome.tabs.query(queryInfo, (tabs) => {
      if (chrome.runtime.lastError || !Array.isArray(tabs)) {
        resolve([]);
        return;
      }
      resolve(tabs);
    });
  });
}

function updateTabAsync(tabId, props) {
  return new Promise((resolve) => {
    chrome.tabs.update(tabId, props, (tab) => {
      void chrome.runtime.lastError;
      resolve(tab || null);
    });
  });
}

function createTabAsync(props) {
  return new Promise((resolve) => {
    chrome.tabs.create(props, (tab) => {
      void chrome.runtime.lastError;
      resolve(tab || null);
    });
  });
}

function focusTabWindow(tab) {
  if (tab && typeof tab.windowId === 'number') {
    chrome.windows.update(tab.windowId, { focused: true }, noopWithLastError);
  }
}

function execInTabAsync(tabId, func, args) {
  return new Promise((resolve) => {
    try {
      chrome.scripting.executeScript(
        { target: { tabId }, func, args },
        (results) => {
          if (chrome.runtime.lastError || !Array.isArray(results) || !results[0]) {
            resolve(null);
            return;
          }
          resolve(results[0].result);
        },
      );
    } catch {
      resolve(null);
    }
  });
}

// Runs inside the web.telegram.org tab; must stay self-contained.
async function openTelegramChatInPage(peerId, rawName) {
  const client = location.pathname.startsWith('/a') ? 'web-a' : 'web-k';
  // Web K routes on hash changes. Web A only reads the hash at startup, so it needs a row click.
  if (peerId && client === 'web-k') {
    location.hash = peerId;
    return { client, method: 'hash' };
  }

  // Emojis are stripped because both clients render them as images.
  const norm = (s) =>
    String(s || '')
      .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u20e3\ufe0f]/gu, '')
      .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
      .replace(/^\s*\(\d+\)\s*|\s*\(\d+\s+(?:messages?|unread)\)\s*$/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  const full = norm(rawName);
  // Only Web K titles groups "Sender @ Group"; on Web A an " @ " is part of the chat's own name.
  const names = [
    full,
    client === 'web-k' && full.includes(' @ ') ? full.slice(full.lastIndexOf(' @ ') + 3) : '',
  ].filter(Boolean);
  // Web A prefixes channel/supergroup ids with -100.
  const ids = peerId ? [peerId, peerId.replace(/^-/, '-100')] : [];
  const hrefOf = (row) =>
    (row.matches('a') ? row : row.querySelector('a[href^="#"]'))?.getAttribute('href') || '';

  const findRow = () => {
    const rows = [
      ...document.querySelectorAll('#column-left a.chatlist-chat, #LeftColumn .ListItem.Chat'),
    ];
    const byId = rows.find((r) => ids.includes(hrefOf(r).slice(1)));
    if (byId) return byId;
    for (const name of names) {
      const hits = rows.filter(
        (r) => norm(r.querySelector('.peer-title, .user-title, .fullName, h3')?.textContent) === name,
      );
      // Two different chats with the same name: don't guess.
      if (new Set(hits.map(hrefOf)).size > 1) return null;
      if (hits.length > 0) return hits.find((r) => r.getClientRects().length > 0) || hits[0];
    }
    return null;
  };

  const deadline = Date.now() + 1500;
  let row = findRow();
  while (!row && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    row = findRow();
  }
  if (!row) return { client, method: '' };

  const target = row.querySelector('.ListItem-button') || row;
  const evOpts = { button: 0, buttons: 1, bubbles: true, cancelable: true, view: window };
  for (const type of ['mousedown', 'mouseup', 'click']) {
    target.dispatchEvent(new MouseEvent(type, evOpts));
  }
  return { client, method: 'dom-click' };
}

async function handleOpenNotifTarget(msg) {
  const reqId = typeof msg?.id === 'string' ? msg.id : '';
  const appLower = String(msg?.app || '').trim().toLowerCase();
  const domainLower = String(msg?.domain || '').trim().toLowerCase();
  const launchUrl = typeof msg?.launchUrl === 'string' ? msg.launchUrl.trim() : '';
  const clickUrl = typeof msg?.clickUrl === 'string' ? msg.clickUrl.trim() : launchUrl;
  const targetHaystack = `${appLower} ${domainLower} ${clickUrl.toLowerCase()} ${launchUrl.toLowerCase()}`;
  const rawThreadId = typeof msg?.threadId === 'string' ? msg.threadId.trim() : '';
  const senderName = typeof msg?.senderName === 'string' ? msg.senderName.trim() : '';
  const emailSubject = typeof msg?.emailSubject === 'string' ? msg.emailSubject.trim() : '';

  try {
    // A. Gmail — exact email thread via hash navigation (zero page reload) [DO NOT MODIFY]
    if (appLower.includes('gmail')) {
      let u = 0;
      if (
        typeof msg?.accountIndex === 'number' &&
        Number.isInteger(msg.accountIndex) &&
        msg.accountIndex >= 0
      ) {
        u = msg.accountIndex;
      } else if (clickUrl) {
        const um = clickUrl.match(/\/mail\/u\/(\d+)\//i);
        if (um) u = Number(um[1]);
      }

      let targetUrl = `https://mail.google.com/mail/u/${u}/#inbox`;
      const msgIdMatch = clickUrl.match(/message_id=([0-9a-fA-F]+)/i);
      if (msgIdMatch) {
        targetUrl = `https://mail.google.com/mail/u/${u}/#all/${msgIdMatch[1]}`;
      } else if (/^https:\/\/mail\.google\.com\/mail\/u\/\d+\/.*#/i.test(clickUrl)) {
        targetUrl = clickUrl;
      } else if (rawThreadId) {
        targetUrl = `https://mail.google.com/mail/u/${u}/#all/${rawThreadId}`;
      } else if (emailSubject) {
        targetUrl = `https://mail.google.com/mail/u/${u}/#search/${encodeURIComponent(emailSubject)}`;
      }

      const tabs = await queryTabsAsync({ url: `https://mail.google.com/mail/u/${u}/*` });
      if (tabs.length > 0) {
        const tab = tabs[0];
        focusTabWindow(tab);
        await updateTabAsync(tab.id, { url: targetUrl, active: true });
      } else {
        const created = await createTabAsync({ url: targetUrl, active: true });
        focusTabWindow(created);
      }
      sendOpenNotifTargetAck(reqId, true, { tabFound: tabs.length > 0, matched: true, method: 'gmail-hash' });
      return;
    }

    // B. Instagram — exact numeric thread_v2_id navigation + zero-reload sidebar switch
    if (targetHaystack.includes('instagram')) {
      const msgNotifId = typeof msg?.notificationId === 'string' ? msg.notificationId : '';
      const msgBody = typeof msg?.body === 'string' ? msg.body.trim() : '';
      let effSenderName = senderName;
      let threadId = IG_THREAD_ID_RE.test(rawThreadId) ? rawThreadId : '';
      let threadIdSource = threadId ? 'msg' : 'none';
      if (!threadId && clickUrl) {
        const tm = clickUrl.match(/\/direct\/t\/(\d{10,25})/i);
        if (tm) {
          threadId = tm[1];
          threadIdSource = 'msg';
        }
      }
      if (!threadId && effSenderName && effSenderName.toLowerCase() !== 'instagram') {
        const cachedTid = await lookupIgThreadId(effSenderName);
        if (cachedTid) {
          threadId = cachedTid;
          threadIdSource = 'cache';
        }
      }
      // Prefer 14-22 digit thread_v2_id from igLookupCache when only a 39-digit thread_id or senderName exists
      if ((!threadId || !/^\d{14,22}$/.test(threadId)) && (rawThreadId || effSenderName)) {
        try {
          const lookupData = await new Promise((resolve) => {
            chrome.storage.local.get(['igLookupCache'], (d) =>
              resolve(chrome.runtime.lastError ? null : d?.igLookupCache || null),
            );
          });
          if (lookupData) {
            const byTid = rawThreadId ? lookupData.byThreadId?.[rawThreadId] : null;
            const byName =
              effSenderName && effSenderName.toLowerCase() !== 'instagram'
                ? lookupData.byName?.[effSenderName.trim().toLowerCase()]
                : null;
            const v2 = byTid?.threadV2Id || byName?.threadV2Id || '';
            if (/^\d{14,22}$/.test(v2)) {
              threadId = v2;
              threadIdSource = 'lookup-cache';
            }
          }
        } catch {
          // ignore
        }
      }

      // On-click catch-up Step 1: await inFlightIgEnrich (up to 500ms) if threadId is missing
      if (!threadId) {
        const pendingP =
          (msgNotifId && inFlightIgEnrich.get(msgNotifId)) ||
          (lastIgEnrichPromise && Date.now() - lastIgEnrichAt <= 5000 ? lastIgEnrichPromise : null);
        if (pendingP) {
          try {
            const enriched = await Promise.race([
              pendingP,
              new Promise((resolve) => setTimeout(() => resolve(null), 500)),
            ]);
            if (enriched && enriched.threadId && IG_THREAD_ID_RE.test(String(enriched.threadId))) {
              threadId = String(enriched.threadId);
              threadIdSource = 'inflight';
            }
            if (enriched && enriched.senderName && (!effSenderName || effSenderName.toLowerCase() === 'instagram')) {
              effSenderName = String(enriched.senderName);
            }
          } catch {
            // ignore
          }
        }
      }

      const directTabs = await queryTabsAsync({ url: 'https://www.instagram.com/direct/*' });
      const anyIgTabs =
        directTabs.length > 0
          ? directTabs
          : await queryTabsAsync({ url: 'https://www.instagram.com/*' });
      const directTab = directTabs[0] || null;
      const fallbackTab = anyIgTabs[0] || null;

      // On-click catch-up Step 2: if still missing threadId, check Lightspeed cache (global + live tab)
      if (!threadId && directTab) {
        const lsCatchup = matchFromLightspeedRecentMsgs(msgBody, '');
        if (lsCatchup && lsCatchup.threadId && IG_THREAD_ID_RE.test(String(lsCatchup.threadId))) {
          threadId = String(lsCatchup.threadId);
          threadIdSource = 'lightspeed-ws';
          if (lsCatchup.senderName && (!effSenderName || effSenderName.toLowerCase() === 'instagram')) {
            effSenderName = String(lsCatchup.senderName);
          }
        } else {
          const tabCatchup = await queryInstaTabPassiveCache(directTab.id, msgBody, '');
          if (tabCatchup && tabCatchup.threadId && IG_THREAD_ID_RE.test(String(tabCatchup.threadId))) {
            threadId = String(tabCatchup.threadId);
            threadIdSource = 'lightspeed-ws';
            if (tabCatchup.senderName && (!effSenderName || effSenderName.toLowerCase() === 'instagram')) {
              effSenderName = String(tabCatchup.senderName);
            }
          }
        }
      }

      const hasSender = Boolean(effSenderName && effSenderName.toLowerCase() !== 'instagram');

      const logIgClick = (method, hasTid) => {
        sendWsDebugLog(
          'log-notif-debug',
          `notif-click target=ig hasSender=${hasSender} hasThreadId=${hasTid} threadIdSource=${threadIdSource} method=${method}`,
        );
      };

      const runSidebarClick = (tabId, name) =>
        execInTabAsync(
          tabId,
          (rawName) => {
            const cleanStr = (s) =>
              String(s || '')
                .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
                .replace(/\s+/g, ' ')
                .trim()
                .toLowerCase();
            const needle = cleanStr(rawName).replace(/\s*\(\d+\s+(?:messages?|unread)\)\s*$/i, '').trim();
            if (!needle) return false;
            const maxLeft = window.innerWidth * 0.45;
            const leafSpans = Array.from(document.querySelectorAll('span, div')).filter((el) => {
              if (el.children && el.children.length > 0) return false;
              const rect = el.getBoundingClientRect();
              if (rect.width <= 0 || rect.height <= 0 || rect.left >= maxLeft) return false;
              const t = cleanStr(el.textContent);
              return t === needle || t.startsWith(needle);
            });
            const hitSpan =
              leafSpans.find((el) => cleanStr(el.textContent) === needle) || leafSpans[0] || null;
            if (!hitSpan) return false;
            const clickable =
              hitSpan.closest('a[href*="/direct/t/"], [role="listitem"], [role="button"]') || hitSpan;
            const evOpts = { button: 0, buttons: 1, bubbles: true, cancelable: true, view: window };
            clickable.dispatchEvent(new PointerEvent('pointerdown', evOpts));
            clickable.dispatchEvent(new MouseEvent('mousedown', evOpts));
            clickable.dispatchEvent(new PointerEvent('pointerup', evOpts));
            clickable.dispatchEvent(new MouseEvent('mouseup', evOpts));
            clickable.dispatchEvent(new MouseEvent('click', evOpts));
            return true;
          },
          [name],
        );

      // If threadId is valid
      if (threadId) {
        const targetUrl = `https://www.instagram.com/direct/t/${threadId}/`;
        const alreadyTab = anyIgTabs.find((t) => {
          try {
            const p = new URL(t.url || '').pathname.replace(/\/+$/, '');
            return p === `/direct/t/${threadId}`;
          } catch {
            return false;
          }
        });

        if (alreadyTab) {
          focusTabWindow(alreadyTab);
          await updateTabAsync(alreadyTab.id, { active: true });
          logIgClick('ig-already-open', true);
          sendOpenNotifTargetAck(reqId, true, {
            tabFound: true,
            matched: true,
            method: 'ig-already-open',
          });
          return;
        }

        if (directTab) {
          focusTabWindow(directTab);
          await updateTabAsync(directTab.id, { active: true });
          let switched = false;
          if (hasSender) {
            const clickedMounted = Boolean(await runSidebarClick(directTab.id, effSenderName));
            if (clickedMounted) {
              await new Promise((r) => setTimeout(r, 250));
              const curPath = await execInTabAsync(
                directTab.id,
                () => String(window.location.pathname || '').replace(/\/+$/, ''),
                [],
              );
              switched = curPath === `/direct/t/${threadId}`;
            }
          }
          if (!switched) {
            await updateTabAsync(directTab.id, { url: targetUrl, active: true });
          }
          logIgClick('ig-thread-url', true);
          sendOpenNotifTargetAck(reqId, true, {
            tabFound: true,
            matched: true,
            method: 'ig-thread-url',
          });
          return;
        }

        if (fallbackTab) {
          focusTabWindow(fallbackTab);
          await updateTabAsync(fallbackTab.id, { url: targetUrl, active: true });
          logIgClick('ig-thread-url', true);
          sendOpenNotifTargetAck(reqId, true, {
            tabFound: true,
            matched: true,
            method: 'ig-thread-url',
          });
          return;
        }

        const created = await createTabAsync({ url: targetUrl, active: true });
        focusTabWindow(created);
        logIgClick('ig-thread-url', true);
        sendOpenNotifTargetAck(reqId, true, {
          tabFound: false,
          matched: true,
          method: 'ig-thread-url',
        });
        return;
      }

      // threadId still unavailable: NEVER reload an already-open /direct/* tab back to /direct/inbox/
      if (directTab) {
        focusTabWindow(directTab);
        await updateTabAsync(directTab.id, { active: true });
        let matched = false;
        if (hasSender) {
          await new Promise((r) => setTimeout(r, 120));
          matched = Boolean(await runSidebarClick(directTab.id, effSenderName));
        }
        logIgClick('ig-dom-fallback', false);
        sendOpenNotifTargetAck(reqId, true, {
          tabFound: true,
          matched,
          method: 'ig-dom-fallback',
        });
        return;
      }

      if (fallbackTab) {
        focusTabWindow(fallbackTab);
        await updateTabAsync(fallbackTab.id, { active: true });
      } else {
        const created = await createTabAsync({
          url: 'https://www.instagram.com/direct/inbox/',
          active: true,
        });
        focusTabWindow(created);
      }
      logIgClick('ig-dom-fallback', false);
      sendOpenNotifTargetAck(reqId, true, {
        tabFound: Boolean(fallbackTab),
        matched: false,
        method: 'ig-dom-fallback',
      });
      return;
    }

    // C. WhatsApp Web — reliable exact chat row open
    if (targetHaystack.includes('whatsapp')) {
      const tabs = await queryTabsAsync({ url: 'https://web.whatsapp.com/*' });
      if (tabs.length === 0) {
        sendOpenNotifTargetAck(reqId, false, { tabFound: false, matched: false, method: 'no-tab' });
        return;
      }
      const tab = tabs[0];
      focusTabWindow(tab);
      await updateTabAsync(tab.id, { active: true });
      await new Promise((r) => setTimeout(r, 120));

      let matched = false;
      if (senderName) {
        const res = await execInTabAsync(
          tab.id,
          async (rawName) => {
            const cleanStr = (s) =>
              String(s || '')
                .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
                .replace(/\s+/g, ' ')
                .trim()
                .toLowerCase();
            const buildCandidates = (name) => {
              const stripped = cleanStr(name).replace(/\s*\(\d+\s+(?:messages?|unread)\)\s*$/i, '').trim();
              const out = [];
              if (stripped.includes(' @ ')) {
                const idx = stripped.indexOf(' @ ');
                out.push(stripped.slice(idx + 3).trim(), stripped, stripped.slice(0, idx).trim());
              } else if (stripped.includes(': ')) {
                const idx = stripped.indexOf(': ');
                out.push(stripped.slice(0, idx).trim(), stripped);
              } else {
                out.push(stripped);
              }
              return [...new Set(out.filter(Boolean))];
            };
            const needles = buildCandidates(rawName);
            if (needles.length === 0) return false;

            const dispatchClick = (el) => {
              if (!el) return false;
              const evOpts = { button: 0, buttons: 1, bubbles: true, cancelable: true, view: window };
              el.dispatchEvent(new PointerEvent('pointerdown', evOpts));
              el.dispatchEvent(new MouseEvent('mousedown', evOpts));
              el.dispatchEvent(new PointerEvent('pointerup', evOpts));
              el.dispatchEvent(new MouseEvent('mouseup', evOpts));
              el.dispatchEvent(new MouseEvent('click', evOpts));
              return true;
            };

            const findTitleEl = () => {
              const pane = document.querySelector('#pane-side');
              if (!pane) return null;
              const titleEls = Array.from(
                pane.querySelectorAll('span[title], [data-testid="cell-frame-title"] span'),
              );
              const labelOf = (el) => cleanStr(el.getAttribute('title') || el.textContent || '');
              const pickBy = (fn) => {
                for (const needle of needles) {
                  const hit = titleEls.find((el) => {
                    const t = labelOf(el);
                    return t && fn(t, needle);
                  });
                  if (hit) return hit;
                }
                return null;
              };
              return (
                pickBy((t, n) => t === n) ||
                pickBy((t, n) => t.startsWith(n)) ||
                pickBy((t, n) => t.includes(n)) ||
                null
              );
            };

            let targetEl = null;
            let scrolledTop = false;
            const deadline = Date.now() + 600;
            while (Date.now() < deadline) {
              targetEl = findTitleEl();
              if (targetEl) break;
              if (!scrolledTop) {
                const pane = document.querySelector('#pane-side');
                if (pane) pane.scrollTop = 0;
                scrolledTop = true;
              }
              await new Promise((r) => setTimeout(r, 100));
            }
            if (!targetEl) return false;

            const prevHeader = cleanStr(document.querySelector('#main header')?.textContent || '');
            dispatchClick(targetEl);
            await new Promise((r) => setTimeout(r, 80));
            const nextHeader = cleanStr(document.querySelector('#main header')?.textContent || '');
            if (nextHeader === prevHeader) {
              const row = targetEl.closest(
                '[role="listitem"], [role="row"], [role="gridcell"], [data-testid="cell-frame-container"]',
              );
              if (row && row !== targetEl) {
                dispatchClick(row);
              }
            }
            return true;
          },
          [senderName],
        );
        matched = Boolean(res);
      }
      sendOpenNotifTargetAck(reqId, true, { tabFound: true, matched, method: 'whatsapp-dom' });
      return;
    }

    // D. Telegram Web — Web K (/k/) & Web A (/a/)
    if (targetHaystack.includes('telegram')) {
      // clickUrl's hash is ignored: it is the chat that was open when the notification fired.
      const peerId = /^-?\d+$/.test(rawThreadId) ? rawThreadId : '';
      const hasSender = Boolean(senderName && senderName.toLowerCase() !== 'telegram');
      const tabs = await queryTabsAsync({ url: 'https://web.telegram.org/*' });
      // Web K appends " ➜ Account" with several accounts, and the peer id doesn't say which one the
      // tab is showing: focus only, rather than open the chat in the wrong account.
      const accountUnclear = Boolean(peerId) && senderName.includes(' ➜ ');
      // Only Web K puts the peer id in its notification tag, so its presence tells the client.
      const clientPath = peerId ? '/k/' : '/a/';
      let tab = tabs.find((t) => String(t.url).includes(`web.telegram.org${clientPath}`)) || tabs[0];
      const tabFound = Boolean(tab);
      if (tab) {
        focusTabWindow(tab);
        await updateTabAsync(tab.id, { active: true });
      } else {
        tab = await createTabAsync({
          url: `https://web.telegram.org/${accountUnclear ? 'k/' : peerId ? `k/#${peerId}` : ''}`,
          active: true,
        });
        focusTabWindow(tab);
      }
      // Ack before the chat switch so a slow page never times out into WindAI's fallback.
      sendOpenNotifTargetAck(reqId, Boolean(tab), { tabFound, matched: false, method: 'tab-focus' });
      if (!tab) return;

      let res = null;
      let ready = false;
      if (!accountUnclear && (peerId || hasSender)) {
        // False when the chat list never appears, e.g. a logged-out tab.
        ready = await waitForMessagingShellReady(tab.id, 'telegram');
        res = await execInTabAsync(tab.id, openTelegramChatInPage, [
          peerId,
          hasSender ? senderName : '',
        ]);
      }
      sendWsDebugLog(
        'log-notif-debug',
        `notif-click target=tg client=${res?.client || 'web'} hasPeerId=${Boolean(peerId)} hasSender=${hasSender} method=${res?.method || 'tab-focus'} ok=${Boolean(ready && res?.method)}`,
      );
      return;
    }

    sendOpenNotifTargetAck(reqId, false, { tabFound: false, matched: false, method: 'unknown-app' });
  } catch {
    sendOpenNotifTargetAck(reqId, false, { tabFound: false, matched: false, method: 'error' });
  }
}

function focusOrOpenUrl(tabId, rawUrl, rawOrigin) {
  const targetUrl = isValidHttpOrDataUrl(rawUrl) && /^https?:\/\//i.test(rawUrl) ? rawUrl : '';
  const targetOrigin =
    typeof rawOrigin === 'string' && /^https?:\/\//i.test(rawOrigin)
      ? getOriginSafe(rawOrigin)
      : getOriginSafe(targetUrl);
  const openUrl = targetUrl || targetOrigin;

  const activateTabAndWindow = (tab) => {
    if (!tab || typeof tab.id !== 'number') return false;
    chrome.tabs.update(tab.id, { active: true }, noopWithLastError);
    if (typeof tab.windowId === 'number') {
      chrome.windows.update(tab.windowId, { focused: true }, noopWithLastError);
    }
    return true;
  };

  const fallbackByOriginOrCreate = () => {
    if (!targetOrigin) {
      if (openUrl) {
        chrome.tabs.create({ url: openUrl, active: true }, (created) => {
          void chrome.runtime.lastError;
          if (created && typeof created.windowId === 'number') {
            chrome.windows.update(created.windowId, { focused: true }, noopWithLastError);
          }
        });
      }
      return;
    }

    chrome.tabs.query({}, (tabs) => {
      if (!chrome.runtime.lastError && Array.isArray(tabs)) {
        const match = tabs.find((t) => t && t.url && getOriginSafe(t.url) === targetOrigin);
        if (match && activateTabAndWindow(match)) {
          return;
        }
      }
      if (openUrl) {
        chrome.tabs.create({ url: openUrl, active: true }, (created) => {
          void chrome.runtime.lastError;
          if (created && typeof created.windowId === 'number') {
            chrome.windows.update(created.windowId, { focused: true }, noopWithLastError);
          }
        });
      }
    });
  };

  if (typeof tabId === 'number' && Number.isFinite(tabId) && tabId >= 0) {
    chrome.tabs.get(tabId, (tab) => {
      if (!chrome.runtime.lastError && tab) {
        activateTabAndWindow(tab);
        return;
      }
      fallbackByOriginOrCreate();
    });
    return;
  }

  fallbackByOriginOrCreate();
}

function cleanTabTitle(rawTitle, sourceLabel) {
  let t = (rawTitle || '').trim();
  t = t.replace(/^\(\d+\)\s*/, '');
  t = t.replace(
    /\s*[-–|·]\s*(YouTube Music|YouTube|Spotify|Twitch|SoundCloud|Netflix|Miruro|HiAnime)\s*$/i,
    '',
  );
  if (sourceLabel && t.toLowerCase().endsWith(` - ${sourceLabel.toLowerCase()}`)) {
    t = t.slice(0, -(sourceLabel.length + 3)).trim();
  }
  return t.trim() || sourceLabel || 'Media';
}

function parseTimestamp(isoOrMs, fallbackMs) {
  if (typeof isoOrMs === 'number' && Number.isFinite(isoOrMs)) return isoOrMs;
  if (typeof isoOrMs === 'string' && isoOrMs.length > 0) {
    const t = Date.parse(isoOrMs);
    if (Number.isFinite(t)) return t;
  }
  return fallbackMs;
}

function computeSmoothedSpeed(id, bytesReceived, paused, state, nowMs) {
  if (state !== 'in_progress' || paused) {
    speedSamples.delete(id);
    return 0;
  }

  const prev = speedSamples.get(id);
  if (!prev) {
    speedSamples.set(id, { lastBytes: bytesReceived, lastTimeMs: nowMs, emaBps: 0 });
    return 0;
  }

  const dtSec = (nowMs - prev.lastTimeMs) / 1000;
  if (dtSec < 0.08) return prev.emaBps;

  const deltaBytes = Math.max(0, bytesReceived - prev.lastBytes);
  const instBps = deltaBytes / dtSec;
  const emaBps =
    prev.emaBps > 0 ? Math.round(prev.emaBps * 0.55 + instBps * 0.45) : Math.round(instBps);
  speedSamples.set(id, { lastBytes: bytesReceived, lastTimeMs: nowMs, emaBps });
  return emaBps;
}

function syncPollingLoop(hasActiveDownloads) {
  if (hasActiveDownloads) {
    if (!pollTimer) {
      pollTimer = setInterval(() => void emitDownloadsSnapshot(), POLL_INTERVAL_MS);
    }
  } else if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function ensureKeepaliveAlarm() {
  if (!chrome.alarms) return;
  try {
    chrome.alarms.create(KEEPALIVE_ALARM_NAME, { periodInMinutes: 0.4 });
  } catch {
    // ignore
  }
}

function injectTabAllFrames(tabId, onDone) {
  if (chrome.scripting && chrome.scripting.executeScript) {
    try {
      chrome.scripting.executeScript(
        {
          target: { tabId, allFrames: true },
          files: ['media-content.js'],
        },
        () => {
          void chrome.runtime.lastError;
          if (typeof onDone === 'function') onDone();
        },
      );
      return;
    } catch {
      // fall through
    }
  }
  if (typeof onDone === 'function') onDone();
}

function injectAndRequestAllTabs() {
  try {
    chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] }, (tabs) => {
      if (chrome.runtime.lastError || !Array.isArray(tabs)) return;
      for (const tab of tabs) {
        if (typeof tab.id !== 'number' || tab.discarded) continue;
        const tabId = tab.id;
        injectTabAllFrames(tabId, () => requestTabSnapshot(tabId));
      }
    });
  } catch {
    // ignore
  }
}

function requestTabSnapshot(tabId, callback) {
  try {
    chrome.tabs.sendMessage(tabId, { type: 'media-request-snapshot' }, (resp) => {
      if (chrome.runtime.lastError) {
        if (typeof callback === 'function') callback(null);
        return;
      }
      if (typeof callback === 'function') callback(resp || null);
    });
  } catch {
    if (typeof callback === 'function') callback(null);
  }
}

function schedulePostSkipRefresh(tabId) {
  setTimeout(() => requestTabSnapshot(tabId), 150);
  setTimeout(() => requestTabSnapshot(tabId), 600);
}

function fetchTopMetaIfNeeded(tabId, tabUrl, callback) {
  const cached = topMetaCache.get(tabId);
  if (cached && cached.url === tabUrl) {
    callback(cached.ogImage, cached.tabIconUrl || null);
    return;
  }
  try {
    chrome.tabs.sendMessage(tabId, { type: 'request-top-meta' }, { frameId: 0 }, (resp) => {
      if (chrome.runtime.lastError || !resp || typeof resp !== 'object') {
        callback(null, null);
        return;
      }
      const ogImage = typeof resp.thumbnailUrl === 'string' ? resp.thumbnailUrl : null;
      const tabIconUrl = typeof resp.tabIconUrl === 'string' ? resp.tabIconUrl : null;
      topMetaCache.set(tabId, { url: tabUrl, ogImage, tabIconUrl });
      callback(ogImage, tabIconUrl);
    });
  } catch {
    callback(null, null);
  }
}

function isValidHttpOrDataUrl(raw) {
  return typeof raw === 'string' && /^(https?:\/\/|data:image\/)/i.test(raw.trim());
}

const MESSAGING_HOSTS = new Set([
  'web.whatsapp.com',
  'web.telegram.org',
  'mail.google.com',
  'web.snapchat.com',
  'slack.com',
  'app.slack.com',
  'teams.microsoft.com',
  'messenger.com',
]);

function isBlockedInstagramUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl || '');
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'instagram.com' || host.endsWith('.instagram.com')) {
      return !/^\/(reels?(\/|$)|p\/|stories\/|[^/]+\/(reel|p)\/[^/])/.test(parsed.pathname || '/');
    }
  } catch {
    // ignore
  }
  return false;
}

function isMessagingHostUrl(rawUrl) {
  try {
    const host = new URL(rawUrl || '').hostname.toLowerCase().replace(/^www\./, '');
    if (MESSAGING_HOSTS.has(host)) return true;
    for (const mh of MESSAGING_HOSTS) {
      if (host.endsWith(`.${mh}`)) return true;
    }
  } catch {
    // ignore
  }
  return false;
}

function isNonMediaYouTubePage(rawUrl) {
  try {
    const parsed = new URL(rawUrl || '');
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
      if (host === 'music.youtube.com') return false;
      const p = parsed.pathname;
      return p === '/' || p.startsWith('/feed/') || p === '/results' || p.startsWith('/@');
    }
    if (isBlockedInstagramUrl(rawUrl)) {
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

const REPLY_REQUEST_TTL_MS = 60_000;
const handledReplyRequestIds = new Map();

function pruneHandledReplyIds() {
  const now = Date.now();
  for (const [id, ts] of handledReplyRequestIds.entries()) {
    if (now - ts > REPLY_REQUEST_TTL_MS) {
      handledReplyRequestIds.delete(id);
    }
  }
}

function sendWsDebugLog(wsType, line) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  if (typeof line !== 'string' || !line.trim()) return;
  try {
    ws.send(JSON.stringify({ type: wsType, line: line.trim() }));
  } catch {
    // ignore closed socket
  }
}

function sendQuickReplyResult(requestId, result) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(
    JSON.stringify({
      type: 'web-quick-reply-result',
      requestId,
      ok: Boolean(result && result.ok),
      ...(result && result.error ? { error: String(result.error) } : {}),
      ...(result && result.reason ? { reason: String(result.reason) } : {}),
    }),
  );
}

function sendReplyMessageToTab(tabId, payload, timeoutMs = 10_000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(() => {
      finish({ ok: false, reason: 'tab-timeout', error: 'Reply timed out', needsInject: false });
    }, timeoutMs);
    try {
      chrome.tabs.sendMessage(tabId, payload, { frameId: 0 }, (resp) => {
        const errMsg = chrome.runtime.lastError?.message || '';
        if (errMsg) {
          const noReceiver =
            errMsg.includes('Could not establish connection') ||
            errMsg.includes('Receiving end does not exist');
          finish({ ok: false, reason: noReceiver ? 'no-receiver' : 'send-error', error: errMsg, needsInject: noReceiver });
          return;
        }
        finish({ ...(resp || { ok: false, error: 'Empty reply result' }), needsInject: false });
      });
    } catch (err) {
      finish({ ok: false, reason: 'send-throw', error: String(err?.message || err || 'send-throw'), needsInject: false });
    }
  });
}

function pingTabAlive(tabId) {
  return new Promise((resolve) => {
    try {
      chrome.scripting.executeScript(
        { target: { tabId }, func: () => true },
        (results) => {
          resolve(!chrome.runtime.lastError && Array.isArray(results) && results[0]?.result === true);
        },
      );
    } catch {
      resolve(false);
    }
  });
}

function waitForTabComplete(tabId, timeoutMs = 10000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve(ok);
    };
    const onUpdated = (updatedId, info) => {
      if (updatedId === tabId && info.status === 'complete') {
        finish(true);
      }
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

function waitForMessagingShellReady(tabId, platform, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const check = () => {
      try {
        chrome.scripting.executeScript(
          {
            target: { tabId },
            func: (plat) => {
              if (plat === 'whatsapp') return Boolean(document.querySelector('#pane-side'));
              if (plat === 'instagram') {
                return Boolean(
                  document.querySelector('div[role="textbox"][contenteditable="true"], a[href*="/direct/t/"], nav [role="button"]'),
                );
              }
              if (plat === 'telegram') {
                return Boolean(document.querySelector('.chatlist, .ListItem-button, .input-message-input'));
              }
              return true;
            },
            args: [platform],
          },
          (results) => {
            const ready = !chrome.runtime.lastError && Array.isArray(results) && results[0]?.result === true;
            if (ready) {
              resolve(true);
              return;
            }
            if (Date.now() - started >= timeoutMs) {
              resolve(false);
              return;
            }
            setTimeout(check, 250);
          },
        );
      } catch {
        if (Date.now() - started >= timeoutMs) resolve(false);
        else setTimeout(check, 250);
      }
    };
    check();
  });
}

/** Lets the page take its background tab for the one in front, as if the user had switched to it. */
async function setLookedAt(tabId, on) {
  await chrome.scripting
    .executeScript({
      target: { tabId },
      world: 'MAIN',
      args: [on],
      func: (looked) => {
        const now = { hidden: false, visibilityState: 'visible', hasFocus: () => true };
        for (const [name, value] of Object.entries(now)) {
          if (looked) Object.defineProperty(document, name, { value, configurable: true });
          else delete document[name];
        }
        document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
        window.dispatchEvent(new Event(document.hasFocus() ? 'focus' : 'blur'));
      },
    })
    .catch(() => {});
}

/** Shows the tab for a moment, unless the user would see it happen or it is in front already. */
async function withTabShown(tab, run) {
  try {
    const win = await chrome.windows.get(tab.windowId);
    const [front] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
    if (win.focused || win.state === 'minimized' || !front || front.id === tab.id) {
      sendWsDebugLog(
        'log-reply-debug',
        `tab not shown: chromeInUse=${win.focused} window=${win.state} inFront=${front?.id === tab.id}`,
      );
      return null;
    }
    await chrome.tabs.update(tab.id, { active: true });
    try {
      return await run();
    } finally {
      // Not when the user went to another tab meanwhile.
      if ((await chrome.tabs.get(tab.id)).active) await chrome.tabs.update(front.id, { active: true });
    }
  } catch {
    return null;
  }
}

/**
 * Runs in the WhatsApp page. Its own menu puts "Mark as read" off until somebody looks at the tab
 * (afterAvailable), so the function behind it is called without that wait.
 */
async function markWhatsAppReadInPage(senderName) {
  const tidy = (s) =>
    String(s || '')
      .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  const name = tidy(senderName).replace(/ \(\d+ messages?\)$/, '');
  const at = name.indexOf(' @ ');
  const colon = name.indexOf(':');
  // "Sender @ Group" and "Group: Sender" are the group, never the sender's own chat.
  const names = [name, at > 0 ? name.slice(at + 3) : colon > 0 ? name.slice(0, colon) : name];
  try {
    const chats = window
      .require('WAWebCollections')
      .Chat.getModelsArray()
      .filter((c) => names.includes(tidy(c.formattedTitle)));
    if (chats.length === 0) return { ok: false, reason: 'chat-not-found' };
    const unread = chats.filter((c) => c.unreadCount !== 0);
    if (unread.length === 0) return { ok: true, reason: 'already-read' };
    if (unread.length > 1) return { ok: false, reason: 'two-chats-with-this-name' };
    const [chat] = unread;
    const sending = window
      .require('WAWebUpdateUnreadChatAction')
      .sendSeen({ chat, threadId: undefined, afterAvailable: false });
    let error = '';
    Promise.resolve(sending).catch((err) => {
      error = String(err?.message || err).slice(0, 120);
    });
    for (let i = 0; i < 16 && chat.unreadCount !== 0 && !error; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (chat.unreadCount === 0) return { ok: true, reason: 'sent' };
    return { ok: false, reason: error ? `page-error ${error}` : 'still-unread' };
  } catch (err) {
    return { ok: false, reason: `page-error ${String(err?.message || err).slice(0, 120)}` };
  }
}

async function markWhatsAppRead(tabId, senderName) {
  try {
    const [done] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: markWhatsAppReadInPage,
      args: [senderName],
    });
    return done?.result || { ok: false, reason: 'no-answer' };
  } catch (err) {
    return { ok: false, reason: 'send-error', error: String(err?.message || err) };
  }
}

function handleWebQuickReply(cmd) {
  const requestId = typeof cmd.requestId === 'string' ? cmd.requestId : '';
  const platform = typeof cmd.platform === 'string' ? cmd.platform : '';
  const senderName = typeof cmd.senderName === 'string' ? cmd.senderName : '';
  const origin = typeof cmd.origin === 'string' ? cmd.origin : '';
  const text = typeof cmd.text === 'string' ? cmd.text.trim() : '';
  const markRead = cmd.markRead === true;
  const threadId = typeof cmd.threadId === 'string' ? cmd.threadId.trim() : '';
  const tag = typeof cmd.tag === 'string' ? cmd.tag.trim() : '';
  const tabId = typeof cmd.tabId === 'number' && Number.isFinite(cmd.tabId) ? cmd.tabId : null;

  if (!requestId || (!text && !markRead) || !platform) {
    if (requestId) sendQuickReplyResult(requestId, { ok: false, error: 'Invalid reply request' });
    return;
  }

  pruneHandledReplyIds();
  if (handledReplyRequestIds.has(requestId)) {
    sendWsDebugLog('log-reply-debug', `req=${requestId} plat=${platform} duplicate-ignored-in-bg`);
    return;
  }
  handledReplyRequestIds.set(requestId, Date.now());

  const runOnTab = async (tab) => {
    if (!tab || typeof tab.id !== 'number') {
      sendWsDebugLog('log-reply-debug', `req=${requestId} plat=${platform} tab=none result=tab-not-open`);
      sendQuickReplyResult(requestId, { ok: false, reason: 'tab-not-open', error: 'Open tab not found' });
      return;
    }

    const openInstagramThread = async () => {
      try {
        await new Promise((resolve) => {
          chrome.tabs.update(tab.id, { url: `https://www.instagram.com/direct/t/${threadId}/` }, () => resolve());
        });
        await waitForTabComplete(tab.id, 10000);
        await waitForMessagingShellReady(tab.id, 'instagram', 8000);
      } catch {
        // continue into standard verification gate
      }
    };
    const readInstagram = markRead && platform === 'instagram';
    const canOpenThread =
      platform === 'instagram' && Boolean(threadId) && !(tab.url || '').includes(`/direct/t/${threadId}`);
    // To be marked as read, a chat has to be opened from the list while the tab counts as looked at.
    const listIsOpen = readInstagram && !tab.discarded && (tab.url || '').includes('instagram.com/direct');

    // For Instagram with a resolved threadId, navigate directly to /direct/t/<threadId>/ if not already there
    if (canOpenThread && !listIsOpen) {
      await openInstagramThread();
    } else {
      // Auto-wake discarded / sleeping messaging tabs WITHOUT stealing desktop window focus
      const alive = !tab.discarded && (await pingTabAlive(tab.id));
      if (tab.discarded || !alive) {
        try {
          chrome.tabs.reload(tab.id);
        } catch {
          // ignore reload failure
        }
        const loaded = await waitForTabComplete(tab.id, 10000);
        if (!loaded) {
          sendWsDebugLog('log-reply-debug', `req=${requestId} plat=${platform} tab=${tab.id} result=wake-timeout`);
          sendQuickReplyResult(requestId, { ok: false, reason: 'wake-timeout', error: 'Tab took too long to wake' });
          return;
        }
        await waitForMessagingShellReady(tab.id, platform, 10000);
      }
    }

    const msgPayload = {
      type: 'windai-quick-reply',
      requestId,
      platform,
      senderName,
      text,
      markRead,
      threadId,
      tag,
    };

    sendWsDebugLog('log-reply-debug', `req=${requestId} plat=${platform} tab=${tab.id} dispatch=sendMessage`);
    if (readInstagram) await setLookedAt(tab.id, true);
    let res =
      markRead && platform === 'whatsapp'
        ? await markWhatsAppRead(tab.id, senderName)
        : await sendReplyMessageToTab(tab.id, msgPayload, 10_000);
    if (res && res.needsInject) {
      try {
        await new Promise((resolve) => {
          chrome.scripting.executeScript(
            { target: { tabId: tab.id, allFrames: false }, files: ['reply-content.js'] },
            () => {
              void chrome.runtime.lastError;
              resolve();
            },
          );
        });
        res = await sendReplyMessageToTab(tab.id, msgPayload, 10_000);
      } catch (err) {
        res = { ok: false, error: String(err?.message || err || 'inject-failed') };
      }
    }
    if (readInstagram) {
      if (['chat-not-found', 'chat-did-not-open'].includes(res?.reason) && canOpenThread && listIsOpen) {
        await openInstagramThread();
        await setLookedAt(tab.id, true);
        res = await sendReplyMessageToTab(tab.id, { ...msgPayload, requestId: `${requestId}:open` }, 10_000);
      }
      if (['still-unread', 'chat-did-not-open'].includes(res?.reason)) {
        const again = { ...msgPayload, requestId: `${requestId}:shown` };
        res = (await withTabShown(tab, () => sendReplyMessageToTab(tab.id, again, 10_000))) || res;
      }
      await setLookedAt(tab.id, false);
    }

    sendWsDebugLog(
      'log-reply-debug',
      `req=${requestId} plat=${platform} tab=${tab.id} bgResult=${Boolean(res?.ok)} reason=${res?.reason || 'none'}`,
    );
    sendQuickReplyResult(requestId, {
      ok: Boolean(res?.ok),
      ...(res?.error ? { error: res.error } : {}),
      ...(res?.reason ? { reason: res.reason } : {}),
    });
  };

  const findSingleByOrigin = () => {
    const targetOrigin = getOriginSafe(origin);
    if (!targetOrigin) {
      sendWsDebugLog('log-reply-debug', `req=${requestId} plat=${platform} origin=missing result=tab-not-open`);
      sendQuickReplyResult(requestId, { ok: false, reason: 'tab-not-open', error: 'No matching tab origin' });
      return;
    }
    chrome.tabs.query({ url: `${targetOrigin}/*` }, (matches) => {
      if (!chrome.runtime.lastError && Array.isArray(matches) && matches.length > 0) {
        const preferred = matches.find((t) => t && !t.discarded) || matches[0];
        void runOnTab(preferred);
        return;
      }
      chrome.tabs.query({}, (tabs) => {
        if (chrome.runtime.lastError || !Array.isArray(tabs)) {
          sendQuickReplyResult(requestId, { ok: false, reason: 'tab-not-open', error: 'Tabs query failed' });
          return;
        }
        const match = tabs.find((t) => t && t.url && getOriginSafe(t.url) === targetOrigin);
        void runOnTab(match || null);
      });
    });
  };

  if (tabId !== null && tabId >= 0) {
    chrome.tabs.get(tabId, (tab) => {
      if (!chrome.runtime.lastError && tab) void runOnTab(tab);
      else findSingleByOrigin();
    });
  } else {
    findSingleByOrigin();
  }
}

function syncReconcileTimer() {
  if (chromeTabsMedia.size > 0) {
    if (!reconcileTimer) {
      reconcileTimer = setInterval(() => reconcileChromeMediaTabs(), RECONCILE_INTERVAL_MS);
    }
  } else if (reconcileTimer) {
    clearInterval(reconcileTimer);
    reconcileTimer = null;
  }
}

function pruneDeadTab(tabId) {
  clearAudibleTimer(tabId);
  clearWakeRetryTimer(tabId);
  const wt = wakeTimeoutTimers.get(tabId);
  if (wt) {
    clearTimeout(wt);
    wakeTimeoutTimers.delete(tabId);
  }
  pendingWakeCommands.delete(tabId);
  tabOrigins.delete(tabId);
  topMetaCache.delete(tabId);
  const deleted = chromeTabsMedia.delete(tabId);
  syncReconcileTimer();
  if (deleted) {
    emitChromeMediaSnapshot();
  }
}

function reconcileChromeMediaTabs() {
  if (chromeTabsMedia.size === 0) {
    syncReconcileTimer();
    return;
  }
  try {
    chrome.tabs.query({}, (tabs) => {
      if (chrome.runtime.lastError || !Array.isArray(tabs)) return;
      const tabMap = new Map();
      for (const t of tabs) {
        if (typeof t.id === 'number') tabMap.set(t.id, t);
      }

      let changed = false;
      for (const [tabId, entry] of Array.from(chromeTabsMedia.entries())) {
        const tab = tabMap.get(tabId);
        if (!tab) {
          chromeTabsMedia.delete(tabId);
          tabOrigins.delete(tabId);
          topMetaCache.delete(tabId);
          changed = true;
          continue;
        }
        const curOrigin = getOriginSafe(tab.url || '');
        const prevOrigin = tabOrigins.get(tabId);
        if (prevOrigin && curOrigin && prevOrigin !== curOrigin) {
          chromeTabsMedia.delete(tabId);
          tabOrigins.delete(tabId);
          topMetaCache.delete(tabId);
          changed = true;
          continue;
        }
        // Unconditionally prune Instagram blocked feed tabs (Home, Explore, Direct, profiles)
        if (!tab.discarded && isBlockedInstagramUrl(tab.url || '')) {
          chromeTabsMedia.delete(tabId);
          tabOrigins.delete(tabId);
          topMetaCache.delete(tabId);
          changed = true;
          continue;
        }
        // Prune non-discarded YouTube homepage/feed tabs when not actively playing
        if (!tab.discarded && isNonMediaYouTubePage(tab.url || '') && entry.session.status !== 'playing') {
          chromeTabsMedia.delete(tabId);
          tabOrigins.delete(tabId);
          topMetaCache.delete(tabId);
          changed = true;
          continue;
        }
        // Refresh official live tab favicon from Chrome
        if (isValidHttpOrDataUrl(tab.favIconUrl) && entry.session.tabIconUrl !== tab.favIconUrl) {
          entry.session = { ...entry.session, tabIconUrl: tab.favIconUrl };
          changed = true;
        }
      }

      syncReconcileTimer();
      if (changed) {
        emitChromeMediaSnapshot();
      }
    });
  } catch {
    // ignore
  }
}

function clearAudibleTimer(tabId) {
  const timer = audibleTimers.get(tabId);
  if (timer) {
    clearTimeout(timer);
    audibleTimers.delete(tabId);
  }
}

function clearWakeRetryTimer(tabId) {
  const timer = wakeRetryTimers.get(tabId);
  if (timer) {
    clearInterval(timer);
    wakeRetryTimers.delete(tabId);
  }
}

function queueWakeAndReload(tabId, cmd) {
  clearWakeRetryTimer(tabId);
  const prevTimeout = wakeTimeoutTimers.get(tabId);
  if (prevTimeout) {
    clearTimeout(prevTimeout);
  }
  pendingWakeCommands.set(tabId, {
    cmd,
    expiresAt: Date.now() + WAKE_COMMAND_TTL_MS,
  });
  // Safety net: if tab fails to wake/reload with controllable media within 6000ms, prune cleanly
  const timeoutId = setTimeout(() => {
    wakeTimeoutTimers.delete(tabId);
    if (pendingWakeCommands.has(tabId)) {
      pruneDeadTab(tabId);
    }
  }, WAKE_COMMAND_TTL_MS);
  wakeTimeoutTimers.set(tabId, timeoutId);

  // Silent background reload — does NOT steal window focus
  chrome.tabs.reload(tabId, () => {
    if (chrome.runtime.lastError) {
      pruneDeadTab(tabId);
    }
  });
}

function executeYouTubeMainWorld(action) {
  const player = document.getElementById('movie_player');
  const video =
    document.querySelector('video.html5-main-video') || document.querySelector('video');

  if (action === 'previous') {
    const curTime =
      (player && typeof player.getCurrentTime === 'function' ? player.getCurrentTime() : null) ??
      (video ? video.currentTime : 0);
    if (curTime > 3) {
      if (player && typeof player.seekTo === 'function') {
        player.seekTo(0, true);
      } else if (video) {
        video.currentTime = 0;
      }
      return { ok: true, action: 'restart' };
    }

    const prevBtn = document.querySelector('a.ytp-prev-button, button.ytp-prev-button');
    if (
      prevBtn &&
      prevBtn.offsetParent !== null &&
      prevBtn.getAttribute('aria-disabled') !== 'true'
    ) {
      prevBtn.click();
      return { ok: true, action: 'prev-btn' };
    }

    if (player && typeof player.previousVideo === 'function') {
      player.previousVideo();
      return { ok: true, action: 'player-api' };
    }

    if (window.history.length > 1) {
      window.history.back();
      return { ok: true, action: 'history-back' };
    }
    return { ok: false };
  }

  // action === 'next'
  const prevHref = window.location.href;
  const prevId =
    player && typeof player.getVideoData === 'function'
      ? player.getVideoData()?.video_id || null
      : null;

  const nextBtn = document.querySelector('a.ytp-next-button');
  if (
    nextBtn &&
    nextBtn.getAttribute('href') &&
    nextBtn.getAttribute('aria-disabled') !== 'true'
  ) {
    nextBtn.click();
  }

  setTimeout(() => {
    const curId =
      player && typeof player.getVideoData === 'function'
        ? player.getVideoData()?.video_id || null
        : null;
    if (window.location.href !== prevHref || (prevId && curId && curId !== prevId)) {
      return;
    }

    if (player && typeof player.nextVideo === 'function') {
      try {
        player.nextVideo();
      } catch {
        // continue to Up-Next fallback
      }
    }

    setTimeout(() => {
      const afterApiId =
        player && typeof player.getVideoData === 'function'
          ? player.getVideoData()?.video_id || null
          : null;
      if (
        window.location.href !== prevHref ||
        (prevId && afterApiId && afterApiId !== prevId)
      ) {
        return;
      }

      const links = Array.from(
        document.querySelectorAll(
          '#related a#thumbnail[href*="/watch?v="], ytd-compact-video-renderer a[href*="/watch?v="], yt-lockup-view-model a[href*="/watch?v="]',
        ),
      );
      for (const link of links) {
        const href = link.getAttribute('href') || '';
        if (!href.includes('/watch?v=')) continue;
        if (prevId && href.includes(`v=${prevId}`)) continue;
        link.click();
        return;
      }
    }, 150);
  }, 60);

  return { ok: true, action: 'next-dispatched' };
}

function executeYtMusicMainWorld(action) {
  const app = document.querySelector('ytmusic-app');
  const playerBar = document.querySelector('ytmusic-player-bar') || document;
  const playerApi = (app && app.playerApi) || document.getElementById('movie_player');
  const video = document.querySelector('video');

  function findDeep(root, selectors) {
    if (!root) return null;
    for (const sel of selectors) {
      try {
        const direct = root.querySelector(sel);
        if (direct) return direct;
      } catch {
        // ignore selector error
      }
    }
    let children = [];
    try {
      children = root.querySelectorAll ? root.querySelectorAll('*') : [];
    } catch {
      return null;
    }
    for (let i = 0; i < children.length; i += 1) {
      const el = children[i];
      if (el.shadowRoot) {
        const found = findDeep(el.shadowRoot, selectors);
        if (found) return found;
      }
    }
    return null;
  }

  function deepClick(selectors) {
    const el = findDeep(playerBar, selectors);
    if (!el) return false;
    const innerBtn = el.shadowRoot ? el.shadowRoot.querySelector('button') : null;
    const target = innerBtn || el;
    if (target.disabled || target.getAttribute?.('aria-disabled') === 'true') return false;
    target.click();
    return true;
  }

  function getCurrentTrackKey() {
    const titleEl = playerBar.querySelector?.('.title');
    const vid =
      playerApi && typeof playerApi.getVideoData === 'function'
        ? playerApi.getVideoData()?.video_id || ''
        : '';
    return `${vid}|${titleEl?.textContent?.trim() || ''}`;
  }

  function clickQueueOffset(offset) {
    const selected = document.querySelector('ytmusic-player-queue-item[selected]');
    if (!selected) return false;
    const sibling =
      offset > 0 ? selected.nextElementSibling : selected.previousElementSibling;
    if (!sibling) return false;
    const clickTarget =
      sibling.querySelector('ytmusic-play-button-renderer button, .play-button, .song-title') ||
      sibling;
    clickTarget.click();
    return true;
  }

  if (action === 'previous') {
    const curTime =
      (playerApi && typeof playerApi.getCurrentTime === 'function'
        ? playerApi.getCurrentTime()
        : null) ?? (video ? video.currentTime : 0);
    if (curTime > 4) {
      if (playerApi && typeof playerApi.seekTo === 'function') {
        playerApi.seekTo(0, true);
      } else if (video) {
        video.currentTime = 0;
      }
      return { ok: true, action: 'restart' };
    }

    const prevKey = getCurrentTrackKey();
    deepClick([
      '.previous-button button',
      'tp-yt-paper-icon-button.previous-button',
      'button[aria-label*="Previous" i]',
      '[title*="Previous" i]',
    ]);

    setTimeout(() => {
      if (getCurrentTrackKey() !== prevKey) return;
      if (playerApi && typeof playerApi.previousVideo === 'function') {
        try {
          playerApi.previousVideo();
        } catch {
          // continue to queue fallback
        }
      }
      setTimeout(() => {
        if (getCurrentTrackKey() !== prevKey) return;
        clickQueueOffset(-1);
      }, 120);
    }, 150);

    return { ok: true, action: 'previous-dispatched' };
  }

  // action === 'next'
  const prevKey = getCurrentTrackKey();
  deepClick([
    '.next-button button',
    'tp-yt-paper-icon-button.next-button',
    'button[aria-label*="Next" i]',
    '[title*="Next" i]',
  ]);

  setTimeout(() => {
    if (getCurrentTrackKey() !== prevKey) return;
    if (playerApi && typeof playerApi.nextVideo === 'function') {
      try {
        playerApi.nextVideo();
      } catch {
        // continue to queue fallback
      }
    }
    setTimeout(() => {
      if (getCurrentTrackKey() !== prevKey) return;
      clickQueueOffset(1);
    }, 120);
  }, 150);

  return { ok: true, action: 'next-dispatched' };
}

function runMainWorldSkip(tabId, sourceType, action, onDone) {
  if (!chrome.scripting || !chrome.scripting.executeScript) {
    if (typeof onDone === 'function') onDone(false);
    return;
  }
  const func = sourceType === 'ytmusic' ? executeYtMusicMainWorld : executeYouTubeMainWorld;
  try {
    chrome.scripting.executeScript(
      {
        target: { tabId },
        world: 'MAIN',
        func,
        args: [action],
      },
      () => {
        const ok = !chrome.runtime.lastError;
        schedulePostSkipRefresh(tabId);
        if (typeof onDone === 'function') onDone(ok);
      },
    );
  } catch {
    if (typeof onDone === 'function') onDone(false);
  }
}

function sendFrameCommandWithRetry(tabId, entry, cmd, allowReloadOnFail) {
  const payload = {
    type: 'media-command',
    action: cmd.action,
    seekSec: cmd.seekSec,
  };

  const trySend = (targetFrameId, hasReinjected, triedTopFrame) => {
    try {
      chrome.tabs.sendMessage(tabId, payload, { frameId: targetFrameId }, (resp) => {
        const err = chrome.runtime.lastError;
        if (err) {
          const msg = err.message || '';
          if (/no tab with id/i.test(msg)) {
            pruneDeadTab(tabId);
            return;
          }
          // Fall back to frame 0 if child frame failed
          if (targetFrameId !== 0 && !triedTopFrame) {
            trySend(0, hasReinjected, true);
            return;
          }
          // Orphaned/disconnected content script -> re-inject allFrames and retry once (no reload!)
          if (!hasReinjected) {
            injectTabAllFrames(tabId, () => {
              setTimeout(() => trySend(targetFrameId, true, triedTopFrame), 200);
            });
            return;
          }
          // Failed even after re-inject -> unresponsive/dead source, remove cleanly
          pruneDeadTab(tabId);
          return;
        }

        if (resp && resp.ok === false) {
          if (resp.needsWake && allowReloadOnFail) {
            queueWakeAndReload(tabId, cmd);
          } else {
            // Unwakeable or returned ok:false after wake attempt -> prune cleanly
            pruneDeadTab(tabId);
          }
        }
      });
    } catch {
      if (!hasReinjected) {
        injectTabAllFrames(tabId, () => {
          setTimeout(() => trySend(targetFrameId, true, triedTopFrame), 200);
        });
      } else {
        pruneDeadTab(tabId);
      }
    }
  };

  // For embedded child-iframe videos (Miruro, Plyr, etc.), check top frame for episode next/prev first
  if (entry.frameId !== 0 && (cmd.action === 'next' || cmd.action === 'previous')) {
    try {
      chrome.tabs.sendMessage(
        tabId,
        { type: 'try-site-episode-nav', action: cmd.action },
        { frameId: 0 },
        (resp) => {
          if (!chrome.runtime.lastError && resp && resp.handled) {
            schedulePostSkipRefresh(tabId);
            return;
          }
          trySend(entry.frameId, false, false);
        },
      );
      return;
    } catch {
      // fall through
    }
  }

  trySend(entry.frameId, false, false);
}

function wakeAndExecuteCommand(tabId, cmd, options = {}) {
  const allowReloadOnFail = options.allowReloadOnFail !== false;
  const entry = chromeTabsMedia.get(tabId);

  if (entry && entry.isAudibleFallback) {
    if (cmd.action === 'toggle' || cmd.action === 'pause' || cmd.action === 'play') {
      chrome.tabs.get(tabId, (tab) => {
        if (chrome.runtime.lastError || !tab) return;
        const currentlyMuted = Boolean(tab.mutedInfo && tab.mutedInfo.muted);
        const nextMuted =
          cmd.action === 'pause' ? true : cmd.action === 'play' ? false : !currentlyMuted;
        chrome.tabs.update(tabId, { muted: nextMuted }, () => {
          void chrome.runtime.lastError;
          const cur = chromeTabsMedia.get(tabId);
          if (cur && cur.isAudibleFallback) {
            cur.session = {
              ...cur.session,
              status: nextMuted ? 'paused' : 'playing',
              lastUpdatedMs: Date.now(),
            };
            emitChromeMediaSnapshot();
          }
        });
      });
    }
    return;
  }

  chrome.tabs.get(tabId, (tab) => {
    if (chrome.runtime.lastError || !tab) {
      pruneDeadTab(tabId);
      return;
    }

    // 1. Discarded / Memory-Saver tab -> queue command and silently reload in background
    if (tab.discarded) {
      queueWakeAndReload(tabId, cmd);
      return;
    }

    const hostInfo = classifyTabHost(tab.url || '');
    const isShort = Boolean(
      (entry && entry.session && entry.session.isShortForm) || isYouTubeShortsUrl(tab.url || ''),
    );

    // 2. Bulletproof MAIN-world next/previous for standard YouTube & YouTube Music (NOT Shorts!)
    if (
      !isShort &&
      (cmd.action === 'next' || cmd.action === 'previous') &&
      (hostInfo.sourceType === 'youtube' || hostInfo.sourceType === 'ytmusic')
    ) {
      runMainWorldSkip(tabId, hostInfo.sourceType, cmd.action, (ok) => {
        if (!ok && entry) {
          sendFrameCommandWithRetry(tabId, entry, cmd, allowReloadOnFail);
        }
      });
      return;
    }

    // 3. Normal frame-targeted command with orphan auto-reinject & buffer-stall wake recovery
    const targetEntry = entry || {
      frameId: 0,
      session: { sourceType: hostInfo.sourceType, sourceLabel: hostInfo.sourceLabel },
      isAudibleFallback: false,
    };
    sendFrameCommandWithRetry(tabId, targetEntry, cmd, allowReloadOnFail);
  });
}

function scheduleReconnect() {
  ensureKeepaliveAlarm();
  if (reconnectTimer) return;
  const delay = backoffMs;
  backoffMs = Math.min(MAX_BACKOFF_MS, Math.round(backoffMs * 1.75));
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWebSocket();
  }, delay);
}

// ---------------------------------------------------------------------------
// Gmail Atom Feed Poller (MV3-safe, zero CORS preflight, zero DOMParser)
// Polls /mail/u/0/feed/atom and /mail/u/1/feed/atom every 8s while connected
// to WindAI's local WebSocket, catching Primary, Updates (OTPs), and Promotions
// even when no Gmail tab is open.
// ---------------------------------------------------------------------------
const GMAIL_ATOM_ALARM_NAME = 'windai-gmail-atom-keepalive';
const GMAIL_ATOM_SEEN_KEY = 'gmailSeenAtomIdsV1';
const GMAIL_ATOM_SEEN_MAX = 500;
const GMAIL_ATOM_POLL_INTERVAL_MS = 8000;
const GMAIL_ATOM_FRESH_WINDOW_MS = 15 * 60 * 1000;
const GMAIL_ATOM_ACCOUNT_INDICES = [0, 1];
const GMAIL_UNREAD_KEY = 'gmailUnreadV1';
/** The feed never lists more unread emails than this. */
const GMAIL_ATOM_FULL = 20;

let gmailAtomSeenLoaded = false;
let gmailAtomSeenIds = [];
let gmailAtomSeenSet = new Set();
let gmailAtomPollTimer = null;
let gmailAtomPolling = false;
let gmailAtomFirstPollLogged = false;

function decodeXmlEntities(raw) {
  if (!raw) return '';
  return String(raw)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function extractXmlTag(xml, tagName) {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const m = xml.match(re);
  return m ? decodeXmlEntities(m[1]).trim() : '';
}

function extractAtomLink(entryXml, accountIndex) {
  const m = entryXml.match(/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\/?>/i);
  let href = m ? decodeXmlEntities(m[1]).trim() : '';
  if (!href) {
    return `https://mail.google.com/mail/u/${accountIndex}/#inbox`;
  }
  // Ensure the account index (/mail/u/{idx}/) is preserved on click-through links
  if (/https:\/\/mail\.google\.com\/mail\/(?:u\/\d+\/)?/i.test(href)) {
    href = href.replace(
      /https:\/\/mail\.google\.com\/mail\/(?:u\/\d+\/)?/i,
      `https://mail.google.com/mail/u/${accountIndex}/`,
    );
  }
  return href;
}

function stripAtomLeadingSubject(subject, snippet) {
  const rawSnip = String(snippet || '').trim();
  if (!rawSnip) return null;
  const rawSubj = String(subject || '').trim();
  let cleaned = rawSnip.replace(/^[\s\-–—:]+/, '').trim();
  if (rawSubj && cleaned.toLowerCase().startsWith(rawSubj.toLowerCase())) {
    cleaned = cleaned
      .slice(rawSubj.length)
      .replace(/^[\s\-–—:]+/, '')
      .trim();
  }
  if (!cleaned || (rawSubj && cleaned.toLowerCase() === rawSubj.toLowerCase())) {
    return null;
  }
  return cleaned;
}

function parseGmailAtomXml(xml, accountIndex) {
  const trimmed = String(xml || '').trim();
  if (!trimmed) return null;
  const head = trimmed.slice(0, 200).toLowerCase();
  if (!head.includes('<feed')) return null;

  const firstEntryIdx = trimmed.search(/<entry\b/i);
  const headerXml = firstEntryIdx === -1 ? trimmed : trimmed.slice(0, firstEntryIdx);
  const feedTitle = extractXmlTag(headerXml, 'title');
  const acctMatch = feedTitle.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
  const accountEmail = acctMatch ? acctMatch[1].toLowerCase() : `u${accountIndex}`;

  const entries = [];
  const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let match;
  while ((match = entryRe.exec(trimmed)) !== null) {
    const entryXml = match[1];
    const id = extractXmlTag(entryXml, 'id');
    if (!id) continue;
    const rawSubj = extractXmlTag(entryXml, 'title');
    const rawSummary = extractXmlTag(entryXml, 'summary');
    const issuedStr = extractXmlTag(entryXml, 'issued') || extractXmlTag(entryXml, 'modified');
    const issuedMs = issuedStr ? Date.parse(issuedStr) : NaN;
    const authorBlock = extractXmlTag(entryXml, 'author');
    const authorName = extractXmlTag(authorBlock, 'name');
    const authorEmail = extractXmlTag(authorBlock, 'email').toLowerCase();
    const link = extractAtomLink(entryXml, accountIndex);
    const emailSubject =
      rawSubj && !/^\(no subject\)$/i.test(rawSubj) ? rawSubj : null;
    const emailSnippet = stripAtomLeadingSubject(emailSubject, rawSummary);

    entries.push({
      id,
      senderName: authorName || authorEmail || 'Gmail',
      senderEmail: authorEmail || null,
      emailSubject,
      emailSnippet,
      link,
      issuedAt: Number.isFinite(issuedMs) ? issuedMs : Date.now(),
    });
  }
  return { accountEmail, entries };
}

function loadGmailAtomSeenIds() {
  if (gmailAtomSeenLoaded) return Promise.resolve();
  gmailAtomSeenLoaded = true;
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get([GMAIL_ATOM_SEEN_KEY], (res) => {
        if (chrome.runtime.lastError || !res) {
          resolve();
          return;
        }
        const arr = res[GMAIL_ATOM_SEEN_KEY];
        if (Array.isArray(arr)) {
          gmailAtomSeenIds = arr.filter((s) => typeof s === 'string').slice(-GMAIL_ATOM_SEEN_MAX);
          gmailAtomSeenSet = new Set(gmailAtomSeenIds);
        }
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

function persistGmailAtomSeenIds() {
  if (gmailAtomSeenIds.length > GMAIL_ATOM_SEEN_MAX) {
    gmailAtomSeenIds = gmailAtomSeenIds.slice(-GMAIL_ATOM_SEEN_MAX);
    gmailAtomSeenSet = new Set(gmailAtomSeenIds);
  }
  try {
    chrome.storage.local.set({ [GMAIL_ATOM_SEEN_KEY]: gmailAtomSeenIds });
  } catch {
    // ignore storage errors
  }
}

/**
 * Compares the unread emails with those of the last time. An email that is gone was read or removed,
 * on any device; it has to be gone three times in a row, as the feed can lag behind for a moment.
 */
function gmailReadSince(before, entries, now) {
  const unread = {};
  for (const { link, issuedAt } of entries) {
    const id = /message_id=([0-9a-f]+)/i.exec(link)?.[1];
    if (id) unread[id] = { at: issuedAt, gone: 0 };
  }
  // A full feed leaves the older ones out, although they may still be unread.
  const oldest = entries.length < GMAIL_ATOM_FULL ? 0 : Math.min(...entries.map((e) => e.issuedAt));
  const read = [];
  for (const [id, { at, gone }] of Object.entries(before)) {
    if (unread[id] || now - at > 48 * 60 * 60 * 1000) continue;
    if (at < oldest) unread[id] = { at, gone: 0 };
    else if (gone < 2) unread[id] = { at, gone: gone + 1 };
    else read.push(id);
  }
  return { read, unread };
}

async function reportReadMail(accountEmail, entries) {
  const all = (await chrome.storage.local.get(GMAIL_UNREAD_KEY))[GMAIL_UNREAD_KEY] || {};
  const { read, unread } = gmailReadSince(all[accountEmail] || {}, entries, Date.now());
  if (JSON.stringify(unread) !== JSON.stringify(all[accountEmail])) {
    await chrome.storage.local.set({ [GMAIL_UNREAD_KEY]: { ...all, [accountEmail]: unread } });
  }
  if (read.length > 0 && ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'mail-read', ids: read }));
  }
}

const GMAIL_KEY_STORE = 'gmailPageKeysV1';
const GMAIL_READ_MAX_MS = 5000;

/** Gmail's print page of one email. Looking at it leaves the email unread. */
async function fetchGmailMessage(accountIndex, accountEmail, messageId, subject) {
  const base = `https://mail.google.com/mail/u/${accountIndex}/`;
  const get = async (url) => {
    const res = await fetch(url, { credentials: 'include', cache: 'no-store' });
    return res.ok ? res.text() : '';
  };
  const keys = (await chrome.storage.local.get(GMAIL_KEY_STORE))[GMAIL_KEY_STORE] || {};
  const known = keys[accountEmail];
  for (const key of known ? [known, ''] : ['']) {
    // Gmail puts the account's key into its own page; that page is large, so the key is kept.
    const ik = key || /GM_ID_KEY\s*=\s*["']([0-9a-f]{6,16})["']|["']ik["']\s*[:,]\s*["']([0-9a-f]{6,16})["']/.exec(await get(base))?.slice(1).find(Boolean);
    if (!ik) return '';
    const id = BigInt(`0x${messageId}`).toString();
    const html = await get(`${base}?ui=2&ik=${ik}&view=pt&search=all&permmsgid=msg-f:${id}`);
    const flat = (s) => s.replace(/\s+/g, ' ');
    if (html && (!subject || flat(decodeHtml(html)).includes(flat(subject)))) {
      if (ik !== known) {
        await chrome.storage.local.set({ [GMAIL_KEY_STORE]: { ...keys, [accountEmail]: ik } });
      }
      return html;
    }
  }
  return '';
}

/** The code and the link in a new email. Its text goes no further than this. */
async function readGmailMessage(entry, accountIndex, accountEmail, messageId) {
  let html = '';
  if (messageId) {
    html = await Promise.race([
      fetchGmailMessage(accountIndex, accountEmail, messageId, entry.emailSubject).catch(() => ''),
      new Promise((resolve) => setTimeout(() => resolve(''), GMAIL_READ_MAX_MS)),
    ]);
  }
  const preview = [entry.emailSubject, entry.emailSnippet].filter(Boolean).join('\n');
  const mailCode = findCode(html ? htmlToText(html) : preview);
  const mailLink = findLink(html);
  sendWsDebugLog(
    'log-notif-debug',
    `gmail-read full=${Boolean(html)} code=${Boolean(mailCode)} link=${Boolean(mailLink)}`,
  );
  return { mailCode, mailLink };
}

async function pollGmailAtomFeeds() {
  if (gmailAtomPolling) return;
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  gmailAtomPolling = true;
  try {
    await loadGmailAtomSeenIds();
    await loadGmailAvatarCache();

    const wasEmptySeed = gmailAtomSeenSet.size === 0;
    const seenAccountsThisCycle = new Set();
    let totalEntries = 0;
    let totalNew = 0;
    let seenDirty = false;
    let lastStatus = 0;

    for (const accountIndex of GMAIL_ATOM_ACCOUNT_INDICES) {
      const feedUrl = `https://mail.google.com/mail/u/${accountIndex}/feed/atom`;
      let res;
      try {
        res = await fetch(feedUrl, { credentials: 'include', cache: 'no-store' });
        lastStatus = res.status;
      } catch (err) {
        sendWsDebugLog('log-notif-debug', `gmail-atom status=fetch-error account=u${accountIndex}`);
        continue;
      }
      if (!res.ok) {
        if (accountIndex === 0) {
          sendWsDebugLog('log-notif-debug', `gmail-atom status=${res.status} entries=0 new=0`);
        }
        continue;
      }
      const xml = await res.text();
      const parsed = parseGmailAtomXml(xml, accountIndex);
      if (!parsed) {
        if (accountIndex === 0) {
          sendWsDebugLog('log-notif-debug', `gmail-atom status=non-xml entries=0 new=0`);
        }
        continue;
      }
      // Skip duplicate feed if /u/1/ silently redirected to /u/0/
      if (seenAccountsThisCycle.has(parsed.accountEmail)) {
        continue;
      }
      seenAccountsThisCycle.add(parsed.accountEmail);
      totalEntries += parsed.entries.length;
      await reportReadMail(parsed.accountEmail, parsed.entries).catch(() => {});

      const now = Date.now();
      for (const entry of parsed.entries) {
        const namespacedId = `${parsed.accountEmail}:${entry.id}`;
        if (gmailAtomSeenSet.has(namespacedId)) continue;
        gmailAtomSeenSet.add(namespacedId);
        gmailAtomSeenIds.push(namespacedId);
        seenDirty = true;

        // First successful poll seeds silently — never flood old unread mail
        if (wasEmptySeed) continue;

        // Freshness gate: only emit emails issued within the last 15 minutes
        if (now - entry.issuedAt > GMAIL_ATOM_FRESH_WINDOW_MS) continue;

        totalNew += 1;
        let senderIconDataUrl = null;
        if (entry.senderEmail && gmailAvatarByEmail.has(entry.senderEmail)) {
          const hit = gmailAvatarByEmail.get(entry.senderEmail);
          if (hit && now - hit.ts < GMAIL_AVATAR_TTL_MS) {
            senderIconDataUrl = hit.dataUrl;
          }
        }
        const msgIdMatch = entry.link && entry.link.match(/message_id=([0-9a-fA-F]+)/i);
        const found = await readGmailMessage(
          entry,
          accountIndex,
          parsed.accountEmail,
          msgIdMatch ? msgIdMatch[1] : '',
        );
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'gmail-atom-notif',
              id: namespacedId,
              senderName: entry.senderName,
              senderEmail: entry.senderEmail,
              emailSubject: entry.emailSubject,
              emailSnippet: entry.emailSnippet,
              link: entry.link,
              accountIndex,
              threadId: msgIdMatch ? msgIdMatch[1] : null,
              issuedAt: entry.issuedAt,
              senderIconDataUrl,
              ...found,
            }),
          );
        }
      }
    }

    if (seenDirty) {
      persistGmailAtomSeenIds();
    }
    if (!gmailAtomFirstPollLogged) {
      gmailAtomFirstPollLogged = true;
      sendWsDebugLog(
        'log-notif-debug',
        `gmail-atom status=${lastStatus || 200} entries=${totalEntries} new=${totalNew}`,
      );
    }
  } finally {
    gmailAtomPolling = false;
  }
}

function startGmailAtomPolling() {
  if (chrome.alarms) {
    try {
      chrome.alarms.create(GMAIL_ATOM_ALARM_NAME, { periodInMinutes: 1 });
    } catch {
      // ignore
    }
  }
  if (!gmailAtomPollTimer) {
    gmailAtomPollTimer = setInterval(() => {
      void pollGmailAtomFeeds();
    }, GMAIL_ATOM_POLL_INTERVAL_MS);
  }
  void pollGmailAtomFeeds();
}

function stopGmailAtomPolling() {
  if (gmailAtomPollTimer) {
    clearInterval(gmailAtomPollTimer);
    gmailAtomPollTimer = null;
  }
}

function connectWebSocket() {
  ensureKeepaliveAlarm();
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  try {
    ws = new WebSocket(BRIDGE_URL);
  } catch {
    scheduleReconnect();
    return;
  }



  ws.addEventListener('open', () => {
    backoffMs = MIN_BACKOFF_MS;
    windaiConnected = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    fetch(chrome.runtime.getURL('install-token.txt'))
      .then((r) => (r.ok ? r.text() : ''))
      .catch(() => '')
      .then((token) => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'bridge-hello', installToken: token.trim() }));
        }
      });
    broadcastWindaiStatus();
    emitChromeMediaSnapshot();
    emitTabFaviconsSnapshot();
    startGmailAtomPolling();
    reconcileChromeMediaTabs();
    injectAndRequestAllTabs();
  });

  ws.addEventListener('message', (event) => {
    handleIncomingCommand(String(event.data));
  });

  ws.addEventListener('close', () => {
    ws = null;
    windaiConnected = false;
    suppressNativeWebNotifs = false;
    broadcastWindaiStatus();
    scheduleReconnect();
  });

  ws.addEventListener('error', () => {
    // Wait for close event to schedule reconnect cleanly
  });
}

function noopWithLastError() {
  void chrome.runtime.lastError;
}

function emitChromeMediaSnapshot() {
  const sessions = Array.from(chromeTabsMedia.entries()).map(([tabId, entry]) => ({
    ...entry.session,
    id: `chrome-tab:${tabId}`,
    origin: 'chrome-ext',
  }));

  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'chrome-media', sessions }));
  } else if (sessions.length > 0) {
    connectWebSocket();
  }
}

function handleIncomingCommand(raw) {
  try {
    const cmd = JSON.parse(raw);
    if (!cmd || typeof cmd !== 'object') return;

    if (cmd.type === 'bridge-init') {
      if (typeof cmd.sinceMs === 'number' && Number.isFinite(cmd.sinceMs) && cmd.sinceMs > 0) {
        bridgeStartedAt = cmd.sinceMs;
      }
      if (typeof cmd.suppressNativeWebNotifs === 'boolean') {
        suppressNativeWebNotifs = cmd.suppressNativeWebNotifs;
        broadcastWindaiStatus();
      }
      return;
    }

    if (cmd.type === 'windai-status') {
      if (typeof cmd.suppressNativeWebNotifs === 'boolean') {
        suppressNativeWebNotifs = cmd.suppressNativeWebNotifs;
      }
      broadcastWindaiStatus();
      return;
    }

    if (cmd.type === 'request-sync') {
      void emitDownloadsSnapshot();
      emitTabFaviconsSnapshot();
      reconcileChromeMediaTabs();
      emitChromeMediaSnapshot();
      injectAndRequestAllTabs();
      return;
    }

    if (cmd.type === 'focus-or-open-url') {
      focusOrOpenUrl(cmd.tabId, cmd.url, cmd.origin);
      return;
    }

    if (cmd.type === 'open-notif-target') {
      void handleOpenNotifTarget(cmd);
      return;
    }

    if (cmd.type === 'web-quick-reply') {
      handleWebQuickReply(cmd);
      return;
    }

    if (cmd.type === 'enrich-gmail-notif') {
      handleEnrichGmailNotif(cmd);
      return;
    }

    if (cmd.type === 'enrich-instagram-notif') {
      handleEnrichInstagramNotif(cmd);
      return;
    }

    if (cmd.type === 'enrich-web-notification') {
      handleEnrichWebNotification(cmd);
      return;
    }

    if (cmd.type === 'media-command' && typeof cmd.tabId === 'number') {
      wakeAndExecuteCommand(cmd.tabId, {
        action: cmd.action,
        seekSec: cmd.seekSec,
      });
      return;
    }

    if (cmd.type === 'media-pause-all-except') {
      const keepTabId = typeof cmd.keepTabId === 'number' ? cmd.keepTabId : -1;
      for (const [tabId, entry] of chromeTabsMedia.entries()) {
        if (tabId !== keepTabId && entry.session.status === 'playing') {
          wakeAndExecuteCommand(tabId, { action: 'pause' }, { allowReloadOnFail: false });
        }
      }
      return;
    }

    if (typeof cmd.downloadId !== 'number') return;
    const id = cmd.downloadId;

    switch (cmd.action) {
      case 'pause':
        chrome.downloads.pause(id, noopWithLastError);
        break;
      case 'resume':
        chrome.downloads.resume(id, noopWithLastError);
        break;
      case 'cancel':
        chrome.downloads.cancel(id, noopWithLastError);
        break;
      case 'open':
        try {
          chrome.downloads.open(id);
        } catch {
          // ignore if user-gesture restricted
        }
        break;
      case 'show':
        try {
          chrome.downloads.show(id);
        } catch {
          // ignore
        }
        break;
    }
  } catch {
    // ignore malformed message
  }
}

async function emitDownloadsSnapshot() {
  if (isSyncing) return;
  isSyncing = true;

  try {
    const rawItems = await new Promise((resolve) => {
      chrome.downloads.search({ limit: 40, orderBy: ['-startTime'] }, (results) => {
        if (chrome.runtime.lastError || !Array.isArray(results)) {
          resolve([]);
          return;
        }
        resolve(results);
      });
    });

    const nowMs = Date.now();
    const activeItems = [];
    const recentFinished = [];
    const seenIds = new Set();

    for (const d of rawItems) {
      seenIds.add(d.id);
      const state = d.state === 'complete' || d.state === 'interrupted' ? d.state : 'in_progress';
      const paused = Boolean(d.paused);
      const bytesReceived = Math.max(0, Number(d.bytesReceived) || 0);
      const totalBytes = Number.isFinite(d.totalBytes) ? d.totalBytes : -1;
      const startedAt = parseTimestamp(d.startTime, nowMs);
      const speedBps = computeSmoothedSpeed(d.id, bytesReceived, paused, state, nowMs);

      let progress = -1;
      if (state === 'complete') progress = 100;
      else if (totalBytes > 0) {
        progress = Math.min(100, Math.max(0, Math.round((bytesReceived / totalBytes) * 100)));
      }

      const etaSec =
        state === 'in_progress' && !paused && speedBps > 0 && totalBytes > bytesReceived
          ? Math.max(0, Math.round((totalBytes - bytesReceived) / speedBps))
          : null;

      let finishedAt;
      if (state === 'complete' || state === 'interrupted') {
        finishedAt = parseTimestamp(d.endTime, finishedAtMap.get(d.id) ?? nowMs);
        finishedAtMap.set(d.id, finishedAt);
      } else {
        finishedAtMap.delete(d.id);
      }

      const item = {
        id: d.id,
        filename: extractBaseFilename(d.filename, d.url),
        fullPath: typeof d.filename === 'string' ? d.filename : '',
        url:
          typeof d.finalUrl === 'string' && d.finalUrl
            ? d.finalUrl
            : typeof d.url === 'string'
              ? d.url
              : '',
        state,
        paused,
        bytesReceived,
        totalBytes,
        progress,
        speedBps,
        etaSec,
        startedAt,
        ...(finishedAt !== undefined ? { finishedAt } : {}),
      };

      if (state === 'in_progress') {
        seenActiveDownloadIds.add(d.id);
        activeItems.push(item);
      } else if (state === 'interrupted') {
        // Ignore historical/pre-existing interrupted downloads never seen in_progress this session
        if (
          seenActiveDownloadIds.has(d.id) &&
          nowMs - (finishedAt ?? nowMs) <= RECENT_COMPLETE_WINDOW_MS
        ) {
          recentFinished.push(item);
        }
      } else if (
        (seenActiveDownloadIds.has(d.id) || startedAt >= bridgeStartedAt) &&
        nowMs - (finishedAt ?? nowMs) <= RECENT_COMPLETE_WINDOW_MS
      ) {
        recentFinished.push(item);
      }
    }

    for (const id of speedSamples.keys()) {
      if (!seenIds.has(id)) speedSamples.delete(id);
    }
    for (const id of finishedAtMap.keys()) {
      if (!seenIds.has(id)) finishedAtMap.delete(id);
    }
    for (const id of seenActiveDownloadIds.values()) {
      if (!seenIds.has(id)) seenActiveDownloadIds.delete(id);
    }

    const boundedFinished = recentFinished.slice(0, MAX_RECENT_COMPLETE);
    const items = [...activeItems, ...boundedFinished];

    syncPollingLoop(activeItems.length > 0);

    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'downloads', items }));
    } else if (activeItems.length > 0 || recentFinished.length > 0) {
      connectWebSocket();
    }
  } finally {
    isSyncing = false;
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') {
    return;
  }
  if (msg.type === 'get-windai-status') {
    sendResponse({
      connected: windaiConnected,
      suppressNativeWebNotifs: windaiConnected && suppressNativeWebNotifs,
    });
    return;
  }
  if (msg.type === 'reply-debug-log' && typeof msg.line === 'string') {
    sendWsDebugLog('log-reply-debug', msg.line);
    return;
  }
  if (msg.type === 'insta-thread-map-upsert' && Array.isArray(msg.entries)) {
    void upsertIgThreadMapEntries(msg.entries);
    return;
  }
  if (msg.type === 'insta-thread-cache') {
    if (Array.isArray(msg.contacts)) upsertGlobalInstaContacts(msg.contacts);
    if (Array.isArray(msg.threads)) upsertGlobalInstaThreads(msg.threads);
    if (Array.isArray(msg.recentMsgs)) upsertGlobalInstaRecentMsgs(msg.recentMsgs);
    return;
  }
  if (msg.type === 'gmail-avatar-discovered' && typeof msg.email === 'string' && typeof msg.avatarUrl === 'string') {
    void storeGmailAvatarForEmail(msg.email, msg.name || '', msg.avatarUrl);
    return;
  }
  if (msg.type === 'telegram-avatars' && Array.isArray(msg.items)) {
    const ok = Boolean(ws && ws.readyState === WebSocket.OPEN);
    if (ok) ws.send(JSON.stringify({ type: 'telegram-avatars', items: msg.items }));
    sendResponse({ ok });
    return;
  }
  if (msg.type === 'insta-passive-log' && typeof msg.line === 'string') {
    sendWsDebugLog('log-notif-debug', msg.line);
    return;
  }
  if (!sender.tab || typeof sender.tab.id !== 'number') {
    return;
  }
  const tabId = sender.tab.id;
  const frameId = typeof sender.frameId === 'number' ? sender.frameId : 0;

  if (msg.type === 'insta-load-reader') {
    chrome.scripting.executeScript({ target: { tabId }, files: ['insta-dom-reader.js'] }, () => {
      void chrome.runtime.lastError;
    });
    return;
  }
  if (msg.type === 'chat-read' || msg.type === 'chats-read' || msg.type === 'chat-unread') {
    connectWebSocket();
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    return;
  }

  if (msg.type === 'web-notification' && msg.payload && typeof msg.payload === 'object') {
    const p = msg.payload;
    const rawOrigin =
      typeof p.origin === 'string' && p.origin ? p.origin : getOriginSafe(sender.tab.url || '');
    const rawUrl =
      typeof p.url === 'string' && p.url ? p.url : sender.tab.url || rawOrigin;
    const info = classifySiteInfo(rawUrl || rawOrigin);
    const tabFavIconUrl = isValidHttpOrDataUrl(sender.tab.favIconUrl)
      ? sender.tab.favIconUrl
      : null;
    const iconUrl = isValidHttpOrDataUrl(p.icon) ? p.icon : null;
    const imageUrl = isValidHttpOrDataUrl(p.image) ? p.image : null;
    const rawIcon = typeof p.rawIcon === 'string' ? p.rawIcon.trim() : '';
    const titleStr = typeof p.title === 'string' ? p.title.trim() : '';
    const bodyStr = typeof p.body === 'string' ? p.body.trim() : '';
    const isSameAsTabFavicon = Boolean(tabFavIconUrl && rawIcon && rawIcon === tabFavIconUrl.trim());
    const isGenericAppTitle = Boolean(
      titleStr && info.siteName && titleStr.toLowerCase() === info.siteName.toLowerCase(),
    );
    const initialAvatar =
      !isSameAsTabFavicon &&
      !isGenericAppTitle &&
      typeof p.avatarDataUrl === 'string' &&
      p.avatarDataUrl.startsWith('data:image/')
        ? p.avatarDataUrl
        : null;

    const sendNotif = (finalTitle, finalBody, finalAvatar, extraThreadId) => {
      const notifPayload = {
        title: finalTitle,
        body: finalBody || bodyStr,
        icon: isDynamicBadgeFaviconHost(info.siteDomain) ? null : iconUrl,
        avatarDataUrl: finalAvatar || null,
        image: imageUrl,
        tag: typeof p.tag === 'string' ? p.tag : '',
        origin: rawOrigin,
        url: extraThreadId && info.siteCategory === 'instagram'
          ? `https://www.instagram.com/direct/t/${extraThreadId}/`
          : rawUrl,
        ...(extraThreadId ? { threadId: extraThreadId } : {}),
        siteDomain: info.siteDomain,
        siteName: info.siteName,
        siteCategory: info.siteCategory,
        tabId,
        tabFavIconUrl: isDynamicBadgeFaviconHost(info.siteDomain) ? null : tabFavIconUrl,
        timestamp:
          typeof p.timestamp === 'number' && Number.isFinite(p.timestamp)
            ? p.timestamp
            : Date.now(),
      };
      if (notifPayload.title) {
        connectWebSocket();
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'web-notification', payload: notifPayload }));
        }
      }
    };

    if (!titleStr) return;

    // Fetch cross-origin profile pictures directly in background worker (zero CORS limits).
    // For Instagram, resolve strictly via local DOM / local IndexedDB (zero API traffic).
    void (async () => {
      let resolvedTitle = titleStr;
      let resolvedBody = bodyStr;
      let resolvedAvatar = initialAvatar;
      let resolvedThreadId = null;

      if (!resolvedAvatar && !isGenericAppTitle && !isSameAsTabFavicon && rawIcon && /^https?:\/\//i.test(rawIcon)) {
        resolvedAvatar = await fetchImageAsDataUrlBg(rawIcon);
      }

      if (info.siteCategory === 'instagram' && (!resolvedAvatar || isGenericAppTitle)) {
        const ig = await resolveInstagramLocal(resolvedBody, rawUrl, tabId);
        if (ig && ig.ok) {
          if (isGenericAppTitle && ig.senderName) resolvedTitle = ig.senderName;
          if ((!resolvedBody || resolvedBody === 'New notification') && ig.realBody) {
            resolvedBody = ig.realBody;
          }
          if (!resolvedAvatar && ig.avatarDataUrl) resolvedAvatar = ig.avatarDataUrl;
          if (ig.threadId) resolvedThreadId = ig.threadId;
        }
      }

      if (
        info.siteCategory === 'whatsapp' &&
        (!resolvedAvatar || isGenericAppTitle)
      ) {
        const enriched = await resolveMessagingAvatarFallback(
          info.siteCategory,
          resolvedTitle,
          resolvedBody,
          tabId,
        );
        if (enriched) {
          if (!resolvedAvatar && enriched.avatarDataUrl) {
            resolvedAvatar = enriched.avatarDataUrl;
          }
          if (isGenericAppTitle && enriched.senderName) {
            resolvedTitle = enriched.senderName;
          }
        }
      }

      sendNotif(resolvedTitle, resolvedBody, resolvedAvatar, resolvedThreadId);
    })();
    return;
  }

  if (
    (msg.type === 'frame-media-update' || msg.type === 'tab-media-update') &&
    msg.session &&
    typeof msg.session === 'object'
  ) {
    clearAudibleTimer(tabId);
    const tabUrl = sender.tab.url || '';
    // Hard gate: never store media updates from blocked Instagram feed routes or short/non-user messaging chimes.
    // Dedicated players (e.g., Spotify Web DOM adapter) always bypass anti-autoplay / short-audio guards.
    const isDedicatedPlayer =
      msg.session.isDedicatedPlayer === true || tabUrl.includes('open.spotify.com');
    if (isBlockedInstagramUrl(tabUrl)) {
      pruneDeadTab(tabId);
      return;
    }
    if (!isDedicatedPlayer && isMessagingHostUrl(tabUrl)) {
      const dur = Number(msg.session.durationSec || 0);
      if (!Number.isFinite(dur) || dur < 10 || msg.session.userInitiated !== true) {
        return;
      }
    }
    const origin = getOriginSafe(tabUrl);
    if (origin) tabOrigins.set(tabId, origin);

    const existing = chromeTabsMedia.get(tabId);
    if (
      existing &&
      !existing.isAudibleFallback &&
      existing.frameId !== frameId &&
      existing.session.status === 'playing' &&
      msg.session.status !== 'playing'
    ) {
      return;
    }

    const mergedSession = { ...msg.session };
    const senderFavIcon = isValidHttpOrDataUrl(sender.tab.favIconUrl)
      ? sender.tab.favIconUrl
      : null;
    if (senderFavIcon) {
      mergedSession.tabIconUrl = senderFavIcon;
    } else if (!isValidHttpOrDataUrl(mergedSession.tabIconUrl)) {
      mergedSession.tabIconUrl = null;
    }

    if (frameId !== 0) {
      const topInfo = classifyTabHost(tabUrl);
      mergedSession.sourceType = topInfo.sourceType;
      mergedSession.sourceLabel = topInfo.sourceLabel;
      mergedSession.title = cleanTabTitle(sender.tab.title, topInfo.sourceLabel);
      mergedSession.artist = topInfo.sourceLabel;

      const storeAndEmit = (thumb, topIcon) => {
        const currentThumb = mergedSession.thumbnailUrl || thumb || null;
        if (currentThumb && isValidHttpOrDataUrl(currentThumb)) {
          mergedSession.thumbnailUrl = currentThumb;
        }
        if (!mergedSession.tabIconUrl && topIcon && isValidHttpOrDataUrl(topIcon)) {
          mergedSession.tabIconUrl = topIcon;
        }
        chromeTabsMedia.set(tabId, {
          frameId,
          session: mergedSession,
          isAudibleFallback: false,
        });
        syncReconcileTimer();
        connectWebSocket();
        emitChromeMediaSnapshot();
      };

      if (mergedSession.thumbnailUrl && mergedSession.tabIconUrl) {
        storeAndEmit(mergedSession.thumbnailUrl, mergedSession.tabIconUrl);
      } else {
        storeAndEmit(null, null);
        fetchTopMetaIfNeeded(tabId, tabUrl, (ogImage, topIcon) => {
          const latest = chromeTabsMedia.get(tabId);
          if (!latest || latest.frameId !== frameId) return;
          let updated = false;
          if (ogImage && !latest.session.thumbnailUrl) {
            latest.session = { ...latest.session, thumbnailUrl: ogImage };
            updated = true;
          }
          if (topIcon && !latest.session.tabIconUrl) {
            latest.session = { ...latest.session, tabIconUrl: topIcon };
            updated = true;
          }
          if (updated) emitChromeMediaSnapshot();
        });
      }
      return;
    }

    chromeTabsMedia.set(tabId, {
      frameId,
      session: mergedSession,
      isAudibleFallback: false,
    });
    syncReconcileTimer();
    connectWebSocket();
    emitChromeMediaSnapshot();
  } else if (
    msg.type === 'frame-media-gone' ||
    msg.type === 'frame-media-clear' ||
    msg.type === 'tab-media-clear'
  ) {
    const existing = chromeTabsMedia.get(tabId);
    // Do NOT delete metadata for discarded/frozen tabs
    if (
      existing &&
      !existing.isAudibleFallback &&
      (msg.type === 'frame-media-gone' || existing.frameId === frameId) &&
      !sender.tab.discarded
    ) {
      pruneDeadTab(tabId);
    }
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  pruneDeadTab(tabId);
  reconcileChromeMediaTabs();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  // Never delete a discarded/frozen tab from chromeTabsMedia
  if (changeInfo.discarded === true) {
    return;
  }

  // Wake-and-execute queued command after silent background reload completes
  if (changeInfo.status === 'complete' && pendingWakeCommands.has(tabId)) {
    const pending = pendingWakeCommands.get(tabId);
    if (!pending || Date.now() > pending.expiresAt) {
      pendingWakeCommands.delete(tabId);
      clearWakeRetryTimer(tabId);
    } else {
      injectTabAllFrames(tabId, () => {
        const startedAt = Date.now();
        clearWakeRetryTimer(tabId);
        const poll = () => {
          const currentPending = pendingWakeCommands.get(tabId);
          if (!currentPending || Date.now() > currentPending.expiresAt) {
            pendingWakeCommands.delete(tabId);
            clearWakeRetryTimer(tabId);
            return;
          }
          requestTabSnapshot(tabId, (resp) => {
            const hasMedia = Boolean(
              (resp && resp.hasMedia) ||
                (chromeTabsMedia.has(tabId) && !chromeTabsMedia.get(tabId).isAudibleFallback),
            );
            const timedOut = Date.now() - startedAt >= WAKE_POLL_MAX_MS;
            if (hasMedia || timedOut) {
              const queued = currentPending.cmd;
              pendingWakeCommands.delete(tabId);
              clearWakeRetryTimer(tabId);
              const wt = wakeTimeoutTimers.get(tabId);
              if (wt) {
                clearTimeout(wt);
                wakeTimeoutTimers.delete(tabId);
              }
              if (hasMedia) {
                // Prevent reload loops if play fails again right after wake
                wakeAndExecuteCommand(tabId, queued, { allowReloadOnFail: false });
              } else {
                // Reloaded with no controllable media element -> remove cleanly
                pruneDeadTab(tabId);
              }
            }
          });
        };
        poll();
        const timer = setInterval(poll, WAKE_POLL_INTERVAL_MS);
        wakeRetryTimers.set(tabId, timer);
      });
    }
  }

  if (changeInfo.url) {
    const nextOrigin = getOriginSafe(changeInfo.url);
    const prevOrigin = tabOrigins.get(tabId);
    if (prevOrigin && nextOrigin && prevOrigin !== nextOrigin) {
      pruneDeadTab(tabId);
    } else if (nextOrigin) {
      tabOrigins.set(tabId, nextOrigin);
      const existing = chromeTabsMedia.get(tabId);
      if (
        existing &&
        !tab.discarded &&
        (isBlockedInstagramUrl(changeInfo.url) ||
          (isNonMediaYouTubePage(changeInfo.url) && existing.session.status !== 'playing'))
      ) {
        pruneDeadTab(tabId);
      }
    }
  }

  if (changeInfo.favIconUrl && isValidHttpOrDataUrl(changeInfo.favIconUrl)) {
    const existing = chromeTabsMedia.get(tabId);
    if (existing && existing.session.tabIconUrl !== changeInfo.favIconUrl) {
      existing.session = { ...existing.session, tabIconUrl: changeInfo.favIconUrl };
      emitChromeMediaSnapshot();
    }
    const origin = getOriginSafe(tab?.url || changeInfo.url || '');
    if (
      origin &&
      !isDynamicBadgeFaviconHost(origin) &&
      ws &&
      ws.readyState === WebSocket.OPEN
    ) {
      ws.send(
        JSON.stringify({
          type: 'tab-favicons',
          items: [{ origin, favIconUrl: changeInfo.favIconUrl, tabId }],
        }),
      );
    }
  }
});

chrome.downloads.onCreated.addListener(() => {
  connectWebSocket();
  void emitDownloadsSnapshot();
});

chrome.downloads.onChanged.addListener(() => {
  connectWebSocket();
  void emitDownloadsSnapshot();
});

chrome.downloads.onErased.addListener((downloadId) => {
  speedSamples.delete(downloadId);
  finishedAtMap.delete(downloadId);
  seenActiveDownloadIds.delete(downloadId);
  void emitDownloadsSnapshot();
});

chrome.runtime.onStartup.addListener(() => {
  ensureKeepaliveAlarm();
  connectWebSocket();
  void emitDownloadsSnapshot();
  injectAndRequestAllTabs();
});

// Tabs that were open during an install or reload keep scripts that can no longer reach the
// extension, so their messages would get lost until the page is refreshed.
async function reviveOpenTabs() {
  for (const { matches, js, world } of chrome.runtime.getManifest().content_scripts) {
    // Page-world scripts keep working, and media-content.js is put back on every connect.
    if (world === 'MAIN' || js.includes('media-content.js')) continue;
    for (const tab of await chrome.tabs.query({ url: matches, discarded: false })) {
      chrome.scripting.executeScript({ target: { tabId: tab.id }, files: js }).catch(() => {});
    }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureKeepaliveAlarm();
  void reviveOpenTabs();
  connectWebSocket();
  void emitDownloadsSnapshot();
  injectAndRequestAllTabs();
});

if (chrome.alarms) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === KEEPALIVE_ALARM_NAME) {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        connectWebSocket();
      }
    } else if (alarm.name === GMAIL_ATOM_ALARM_NAME) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        void pollGmailAtomFeeds();
      } else {
        connectWebSocket();
      }
    }
  });
}

ensureKeepaliveAlarm();
connectWebSocket();
