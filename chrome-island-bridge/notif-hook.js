(() => {
  'use strict';

  if (window.__windaiNotifHookLoaded) return;
  window.__windaiNotifHookLoaded = true;

  const MAX_AVATAR_BYTES = 48 * 1024;
  const MAX_AVATAR_DATA_URL_LEN = Math.floor((MAX_AVATAR_BYTES * 4) / 3) + 64;
  const AVATAR_TIMEOUT_MS = 800;

  const GENERIC_ICON_PATTERNS = [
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

  const GENERIC_APP_TITLES = new Set([
    'whatsapp',
    'instagram',
    'messages',
    'notifications',
    'telegram',
    'youtube',
    'yt music',
    'snapchat',
    'gmail',
    'discord',
    'chrome',
    'google chrome',
    'x',
    'twitter',
    'facebook',
    'messenger',
  ]);

  function isInstagramFillerNotification(titleText, bodyText) {
    const host = (window.location.hostname || '').toLowerCase().replace(/^www\./, '');
    if (!host.includes('instagram.com')) return false;
    const t = (titleText || '').trim().toLowerCase();
    const b = (bodyText || '').trim().toLowerCase();
    if (!b) return true;
    if (/you have unseen (notifications|messages)/i.test(b)) return true;
    if (/you have new (notifications|messages)/i.test(b)) return true;
    if ((t === 'messages' || t === 'instagram' || t === 'notifications') &&
        (/(unseen|new notifications?|new messages?)$/i.test(b) || b.includes('unseen'))) {
      return true;
    }
    return false;
  }

  function parseGmailSubjectAndSnippet(rawTitle, rawBody) {
    const host = (window.location.hostname || '').toLowerCase();
    if (!host.includes('mail.google.com')) return { emailSubject: null, emailSnippet: null };
    const body = (rawBody || '').trim();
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

  function cleanInstagramTitleAndBody(rawTitle, rawBody) {
    const host = (window.location.hostname || '').toLowerCase().replace(/^www\./, '');
    if (!host.includes('instagram.com')) return { title: rawTitle, body: rawBody };
    let title = (rawTitle || '').trim();
    let body = (rawBody || '').trim();
    title = title.replace(/\s*\(instagram\)\s*$/i, '').trim();
    const lowerT = title.toLowerCase();
    if (lowerT === 'instagram' || lowerT === 'messages') {
      const sentMatch = body.match(/^(.+?)\s+sent you a message\.?$/i);
      if (sentMatch && sentMatch[1].trim()) {
        return { title: sentMatch[1].trim(), body: 'Sent you a message' };
      }
      const colonIdx = body.indexOf(':');
      if (colonIdx > 0 && colonIdx < 48 && !/^https?$/i.test(body.slice(0, colonIdx).trim())) {
        const sender = body.slice(0, colonIdx).trim();
        const msg = body.slice(colonIdx + 1).trim();
        if (sender && msg) return { title: sender, body: msg };
      }
    }
    return { title, body };
  }

  let windaiConnected = false;
  let suppressNativeWebNotifs = false;

  // In-page ring buffer of captured Notification handles so WindAI can invoke WhatsApp's own
  // internal onclick handler to open the exact conversation (even when no chat or XYZ is open).
  const MAX_NOTIF_HANDLES = 40;
  if (!Array.isArray(window.__windaiNotifHandles)) {
    window.__windaiNotifHandles = [];
  }

  function normHandleKey(s) {
    return String(s || '')
      .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
      .replace(/\s*\(\d+\s+messages?\)\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function registerNotifHandle(handle, title, tag, body) {
    const entry = {
      handle,
      title,
      normTitle: normHandleKey(title),
      tag: String(tag || ''),
      body: String(body || ''),
      timestamp: Date.now(),
    };
    const arr = window.__windaiNotifHandles;
    arr.push(entry);
    if (arr.length > MAX_NOTIF_HANDLES) {
      arr.splice(0, arr.length - MAX_NOTIF_HANDLES);
    }
  }

  // Listen for live WindAI connection & suppression status from notif-relay.js
  // and native-notification open requests from WindAI reply automation.
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.__windaiStatus === true) {
      windaiConnected = Boolean(data.connected);
      suppressNativeWebNotifs = Boolean(data.suppressNativeWebNotifs);
      return;
    }
    if (data.source === 'windai-reply' && data.action === 'open-via-native-notif') {
      const targetNorm = normHandleKey(data.senderName);
      const targetTag = typeof data.tag === 'string' ? data.tag.trim() : '';
      const arr = window.__windaiNotifHandles || [];
      let matched = null;
      for (let i = arr.length - 1; i >= 0; i -= 1) {
        const entry = arr[i];
        if (!entry || !entry.handle) continue;
        if (targetTag && entry.tag && entry.tag === targetTag) {
          matched = entry;
          break;
        }
        if (targetNorm && entry.normTitle === targetNorm) {
          matched = entry;
          break;
        }
        if (targetNorm && entry.normTitle && entry.normTitle.startsWith(`${targetNorm}:`)) {
          matched = entry;
          break;
        }
      }
      if (matched && matched.handle) {
        try {
          const evt = new Event('click', { cancelable: true });
          const h = matched.handle;
          if (typeof h.__windaiOnClick === 'function') {
            h.__windaiOnClick.call(h, evt);
          } else if (typeof h.onclick === 'function') {
            h.onclick.call(h, evt);
          }
          h.dispatchEvent(evt);
        } catch {
          // ignore host click handler error
        }
      }
    }
  });

  function resolveUrl(raw) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('blob:') || trimmed.startsWith('data:image/')) {
      return trimmed;
    }
    try {
      const parsed = new URL(trimmed, window.location.href);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.href;
      }
    } catch {
      // ignore invalid URL
    }
    return null;
  }

  function isGenericLogoUrl(url) {
    if (!url || typeof url !== 'string') return true;
    const lower = url.toLowerCase();
    return GENERIC_ICON_PATTERNS.some((pat) => lower.includes(pat));
  }

  function drawImageToAvatarDataUrl(img) {
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    if (w <= 0 || h <= 0) return null;
    const size = 96;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const side = Math.min(w, h);
    const sx = Math.max(0, Math.floor((w - side) / 2));
    const sy = Math.max(0, Math.floor((h - side) / 2));
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);

    for (const [mime, q] of [
      ['image/webp', 0.82],
      ['image/jpeg', 0.82],
      ['image/png', undefined],
    ]) {
      try {
        const url = q !== undefined ? canvas.toDataURL(mime, q) : canvas.toDataURL(mime);
        if (url && url.startsWith('data:image/') && url.length <= MAX_AVATAR_DATA_URL_LEN) {
          return url;
        }
      } catch {
        // tainted canvas — caller falls back to fetch + FileReader
        return null;
      }
    }
    return null;
  }

  function loadViaCanvas(src) {
    return new Promise((resolve) => {
      const img = new Image();
      if (!src.startsWith('blob:') && !src.startsWith('data:')) {
        img.crossOrigin = 'anonymous';
      }
      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      img.onload = () => {
        try {
          finish(drawImageToAvatarDataUrl(img));
        } catch {
          finish(null);
        }
      };
      img.onerror = () => finish(null);
      img.src = src;
    });
  }

  function loadViaFetch(src) {
    return fetch(src)
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!blob || blob.size === 0 || blob.size > MAX_AVATAR_BYTES) return null;
        if (blob.type && !blob.type.startsWith('image/')) return null;
        return new Promise((resolve) => {
          const reader = new FileReader();
          reader.onload = () => {
            const out = typeof reader.result === 'string' ? reader.result : null;
            resolve(
              out && out.startsWith('data:image/') && out.length <= MAX_AVATAR_DATA_URL_LEN
                ? out
                : null,
            );
          };
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(blob);
        });
      })
      .catch(() => null);
  }

  function resolveAvatarDataUrl(rawIcon) {
    const src = resolveUrl(rawIcon);
    if (!src || isGenericLogoUrl(src)) {
      return Promise.resolve(null);
    }
    if (src.startsWith('data:image/')) {
      return Promise.resolve(src.length <= MAX_AVATAR_DATA_URL_LEN ? src : null);
    }

    const timeout = new Promise((resolve) => setTimeout(() => resolve(null), AVATAR_TIMEOUT_MS));
    const work = loadViaCanvas(src).then((canvasUrl) => {
      if (canvasUrl) return canvasUrl;
      return loadViaFetch(src);
    });
    return Promise.race([work, timeout]);
  }

  function emitNotification(title, options) {
    try {
      const opts = options && typeof options === 'object' ? options : {};
      const rawTitle = typeof title === 'string' ? title.trim() : String(title || '').trim();
      if (!rawTitle) return;
      const rawBody = typeof opts.body === 'string' ? opts.body.trim() : '';
      if (isInstagramFillerNotification(rawTitle, rawBody)) return;
      const cleaned = cleanInstagramTitleAndBody(rawTitle, rawBody);
      const titleText = cleaned.title;
      const bodyText = cleaned.body;
      const gmailParsed = parseGmailSubjectAndSnippet(titleText, bodyText);
      if (!titleText || isInstagramFillerNotification(titleText, bodyText)) return;
      const rawIcon = resolveUrl(opts.icon || null);
      const badgeIcon = resolveUrl(opts.badge || null);
      const imageUrl = resolveUrl(opts.image || null);
      const dataUrl =
        opts.data && typeof opts.data === 'object' && typeof opts.data.url === 'string'
          ? resolveUrl(opts.data.url)
          : null;

      const basePayload = {
        title: titleText,
        body: bodyText,
        icon: rawIcon && rawIcon.startsWith('http') ? rawIcon : badgeIcon && badgeIcon.startsWith('http') ? badgeIcon : null,
        rawIcon: rawIcon || null,
        badgeIcon: badgeIcon || null,
        image: imageUrl && imageUrl.startsWith('http') ? imageUrl : null,
        tag: typeof opts.tag === 'string' ? opts.tag : '',
        origin: window.location.origin,
        url: dataUrl || window.location.href,
        emailSubject: gmailParsed.emailSubject || null,
        emailSnippet: gmailParsed.emailSnippet || null,
        timestamp: Date.now(),
      };

      const send = (avatarDataUrl) => {
        try {
          window.postMessage(
            {
              __windaiNotif: true,
              payload: {
                ...basePayload,
                avatarDataUrl: avatarDataUrl || null,
              },
            },
            window.location.origin || '*',
          );
        } catch {
          // ignore
        }
      };

      const isGenericTitle = GENERIC_APP_TITLES.has(titleText.toLowerCase());
      if (rawIcon && !isGenericTitle) {
        void resolveAvatarDataUrl(rawIcon).then(send);
      } else {
        send(null);
      }
    } catch {
      // Never break host page notification calls
    }
  }

  // Lightweight spec-compliant mock Notification used when WindAI-Only suppression is active.
  function createMockNotification(title, options) {
    const opts = options && typeof options === 'object' ? options : {};
    // Construct a real EventTarget so addEventListener / dispatchEvent behave identically to native Notification.
    const et = new EventTarget();
    et.title = typeof title === 'string' ? title : String(title || '');
    et.body = typeof opts.body === 'string' ? opts.body : '';
    et.tag = typeof opts.tag === 'string' ? opts.tag : '';
    et.icon = typeof opts.icon === 'string' ? opts.icon : '';
    et.badge = typeof opts.badge === 'string' ? opts.badge : '';
    et.image = typeof opts.image === 'string' ? opts.image : '';
    et.data = opts.data !== undefined ? opts.data : null;
    et.dir = typeof opts.dir === 'string' ? opts.dir : 'auto';
    et.lang = typeof opts.lang === 'string' ? opts.lang : '';
    et.requireInteraction = Boolean(opts.requireInteraction);
    et.silent = Boolean(opts.silent);
    et.timestamp = Date.now();
    et.__windaiOnClick = null;
    try {
      Object.defineProperty(et, 'onclick', {
        configurable: true,
        enumerable: true,
        get() {
          return et.__windaiOnClick;
        },
        set(fn) {
          et.__windaiOnClick = typeof fn === 'function' ? fn : null;
        },
      });
    } catch {
      et.onclick = null;
    }
    et.onshow = null;
    et.onclose = null;
    et.onerror = null;
    registerNotifHandle(et, et.title, et.tag, et.body);
    et.close = () => {
      try {
        const evt = new Event('close');
        if (typeof et.onclose === 'function') et.onclose(evt);
        et.dispatchEvent(evt);
      } catch {
        // ignore
      }
    };
    setTimeout(() => {
      try {
        const evt = new Event('show');
        if (typeof et.onshow === 'function') et.onshow(evt);
        et.dispatchEvent(evt);
      } catch {
        // ignore
      }
    }, 0);
    return et;
  }

  // Wrap window.Notification via Proxy so native behavior, onclick, close(), permission, and requestPermission() remain intact.
  const OrigNotification = window.Notification;
  if (typeof OrigNotification === 'function') {
    const WrappedNotification = new Proxy(OrigNotification, {
      construct(target, args, newTarget) {
        emitNotification(args[0], args[1]);
        if (windaiConnected && suppressNativeWebNotifs) {
          return createMockNotification(args[0], args[1]);
        }
        const realNotif = Reflect.construct(target, args, newTarget);
        try {
          const rawTitle = args[0];
          const opts = args[1] && typeof args[1] === 'object' ? args[1] : {};
          registerNotifHandle(realNotif, rawTitle, opts.tag, opts.body);
        } catch {
          // ignore
        }
        return realNotif;
      },
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    try {
      Object.defineProperty(window, 'Notification', {
        value: WrappedNotification,
        configurable: true,
        writable: true,
      });
    } catch {
      try {
        window.Notification = WrappedNotification;
      } catch {
        // ignore immutable global
      }
    }
  }

  // Wrap ServiceWorkerRegistration.prototype.showNotification for open-tab SW notifications.
  if (
    typeof window.ServiceWorkerRegistration === 'function' &&
    window.ServiceWorkerRegistration.prototype &&
    typeof window.ServiceWorkerRegistration.prototype.showNotification === 'function'
  ) {
    const origShowNotification = window.ServiceWorkerRegistration.prototype.showNotification;
    window.ServiceWorkerRegistration.prototype.showNotification = function showNotification(
      title,
      options,
    ) {
      emitNotification(title, options);
      return origShowNotification.apply(this, arguments);
    };
  }
})();
