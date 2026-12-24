(() => {
  'use strict';

  if (window !== window.top) return;
  if (window.__windaiInstaRelay) return;
  window.__windaiInstaRelay = true;

  const pendingLookups = new Map();

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    if (
      data.__windaiInstaCache === true &&
      (Array.isArray(data.threads) || Array.isArray(data.contacts) || Array.isArray(data.recentMsgs))
    ) {
      try {
        chrome.runtime.sendMessage(
          {
            type: 'insta-thread-cache',
            threads: Array.isArray(data.threads) ? data.threads.slice(0, 30) : [],
            contacts: Array.isArray(data.contacts) ? data.contacts.slice(0, 40) : [],
            recentMsgs: Array.isArray(data.recentMsgs) ? data.recentMsgs.slice(-20) : [],
          },
          () => {
            void chrome.runtime.lastError;
          },
        );
      } catch {
        // extension context invalidated
      }
      return;
    }

    if (data.source === 'windai-ig-threads' && Array.isArray(data.entries)) {
      try {
        chrome.runtime.sendMessage(
          {
            type: 'insta-thread-map-upsert',
            entries: data.entries.slice(0, 60),
          },
          () => {
            void chrome.runtime.lastError;
          },
        );
      } catch {
        // extension context invalidated
      }
      return;
    }

    if (data.__windaiInstaLog === true && typeof data.line === 'string') {
      try {
        chrome.runtime.sendMessage(
          {
            type: 'insta-passive-log',
            line: data.line,
          },
          () => {
            void chrome.runtime.lastError;
          },
        );
      } catch {
        // ignore
      }
      return;
    }

    if (data.__windaiInstaLookupResult === true && typeof data.requestId === 'string') {
      const cb = pendingLookups.get(data.requestId);
      if (cb) {
        pendingLookups.delete(data.requestId);
        cb(data.match || null);
      }
    }
  });

  try {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || typeof msg !== 'object' || msg.type !== 'insta-cache-lookup') {
        return false;
      }
      const requestId = typeof msg.requestId === 'string' ? msg.requestId : `${Date.now()}-${Math.random()}`;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        pendingLookups.delete(requestId);
        sendResponse({ match: null });
      }, 600);

      pendingLookups.set(requestId, (match) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        sendResponse({ match: match || null });
      });

      try {
        window.postMessage(
          {
            source: 'windai-insta',
            action: 'lookup',
            requestId,
            body: typeof msg.body === 'string' ? msg.body : '',
            launchUrl: typeof msg.launchUrl === 'string' ? msg.launchUrl : '',
          },
          window.location.origin || '*',
        );
      } catch {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          pendingLookups.delete(requestId);
          sendResponse({ match: null });
        }
      }
      return true;
    });
  } catch {
    // ignore
  }
})();
