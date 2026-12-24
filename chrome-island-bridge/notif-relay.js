(() => {
  'use strict';

  if (window.__windaiNotifRelayLoaded) return;
  window.__windaiNotifRelayLoaded = true;

  function forwardStatusToPage(connected, suppressNativeWebNotifs) {
    try {
      window.postMessage(
        {
          __windaiStatus: true,
          connected: Boolean(connected),
          suppressNativeWebNotifs: Boolean(suppressNativeWebNotifs),
        },
        window.location.origin || '*',
      );
    } catch {
      // ignore
    }
  }

  // Request current WindAI-Only status immediately on page load.
  try {
    chrome.runtime.sendMessage({ type: 'get-windai-status' }, (resp) => {
      if (chrome.runtime.lastError || !resp || typeof resp !== 'object') return;
      forwardStatusToPage(resp.connected, resp.suppressNativeWebNotifs);
    });
  } catch {
    // ignore
  }

  // Receive live WindAI status pushes from background.js.
  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'windai-status') {
        forwardStatusToPage(msg.connected, msg.suppressNativeWebNotifs);
      }
    });
  } catch {
    // ignore
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || typeof data !== 'object' || data.__windaiNotif !== true) return;
    const payload = data.payload;
    if (!payload || typeof payload !== 'object') return;
    if (typeof payload.title !== 'string' || !payload.title.trim()) return;

    try {
      chrome.runtime.sendMessage(
        {
          type: 'web-notification',
          payload: {
            title: payload.title.slice(0, 300),
            body: typeof payload.body === 'string' ? payload.body.slice(0, 600) : '',
            icon: typeof payload.icon === 'string' ? payload.icon : null,
            rawIcon: typeof payload.rawIcon === 'string' ? payload.rawIcon : null,
            avatarDataUrl:
              typeof payload.avatarDataUrl === 'string' &&
              payload.avatarDataUrl.startsWith('data:image/')
                ? payload.avatarDataUrl
                : null,
            image: typeof payload.image === 'string' ? payload.image : null,
            tag: typeof payload.tag === 'string' ? payload.tag : '',
            origin:
              typeof payload.origin === 'string' && payload.origin
                ? payload.origin
                : window.location.origin,
            url:
              typeof payload.url === 'string' && payload.url
                ? payload.url
                : window.location.href,
            timestamp:
              typeof payload.timestamp === 'number' && Number.isFinite(payload.timestamp)
                ? payload.timestamp
                : Date.now(),
          },
        },
        () => {
          void chrome.runtime.lastError;
        },
      );
    } catch {
      // Extension context may be invalidated during reload
    }
  });
})();
