// WindAI Passive Gmail Avatar Cache (content script on mail.google.com)
// Watches opened email threads and contact hovercards with a throttled MutationObserver,
// forwarding real Google profile photos to background.js for 30-day local caching.
(() => {
  if (window.__windaiGmailAvatarCacheLoaded) return;
  window.__windaiGmailAvatarCacheLoaded = true;

  const reported = new Map(); // email -> lastUrl
  let scanTimer = null;

  function isRealGooglePhotoUrl(raw) {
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

  function normalizeGoogleAvatarUrl(raw) {
    const url = raw.trim();
    if (/=s\d+(-[a-z-]+)?$/i.test(url)) {
      return url.replace(/=s\d+(-[a-z-]+)?$/i, '=s96-c');
    }
    if (/\/s\d+(-[a-z-]+)?\//i.test(url)) {
      return url.replace(/\/s\d+(-[a-z-]+)?\//i, '/s96-c/');
    }
    return url;
  }

  function isElementVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function reportAvatar(email, name, rawUrl) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) return;
    if (!isRealGooglePhotoUrl(rawUrl)) return;
    const avatarUrl = normalizeGoogleAvatarUrl(rawUrl);
    if (reported.get(cleanEmail) === avatarUrl) return;
    reported.set(cleanEmail, avatarUrl);
    try {
      chrome.runtime.sendMessage({
        type: 'gmail-avatar-discovered',
        email: cleanEmail,
        name: String(name || '').trim() || null,
        avatarUrl,
      });
    } catch {
      // Extension context may be invalidated during reload
    }
  }

  function findNearbyEmail(imgEl) {
    let cur = imgEl.parentElement;
    for (let depth = 0; depth < 6 && cur; depth += 1) {
      const emailEl = cur.querySelector(
        'span[email], [data-hovercard-id*="@"], a[aria-label*="Google Account"]',
      );
      if (emailEl) {
        const directEmail =
          emailEl.getAttribute('email') || emailEl.getAttribute('data-hovercard-id') || '';
        if (directEmail.includes('@')) {
          return {
            email: directEmail.trim(),
            name: (emailEl.getAttribute('name') || emailEl.textContent || '').trim(),
          };
        }
        const aria = emailEl.getAttribute('aria-label') || '';
        const m = aria.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
        if (m) {
          const nameMatch = aria.match(/Google Account:\s*([^(]+?)(?:\s*\(|$)/i);
          return {
            email: m[1],
            name: nameMatch ? nameMatch[1].trim() : '',
          };
        }
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function scanVisibleAvatars() {
    scanTimer = null;
    try {
      // 1. Self-account button in top-right header
      const acctBtn = document.querySelector('a[aria-label*="Google Account"]');
      if (acctBtn) {
        const aria = acctBtn.getAttribute('aria-label') || '';
        const emailMatch = aria.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
        const acctImg = acctBtn.querySelector('img[src*="googleusercontent.com"], img[src*="ggpht.com"]');
        if (emailMatch && acctImg) {
          const nameMatch = aria.match(/Google Account:\s*([^(]+?)(?:\s*\(|$)/i);
          reportAvatar(emailMatch[1], nameMatch ? nameMatch[1].trim() : '', acctImg.getAttribute('src'));
        }
      }

      // 2. Visible avatars in open threads & contact hovercards
      const imgs = document.querySelectorAll('img[src*="googleusercontent.com"], img[src*="ggpht.com"]');
      for (const img of imgs) {
        if (!isElementVisible(img)) continue;
        const src = img.getAttribute('src') || '';
        if (!isRealGooglePhotoUrl(src)) continue;
        const info = findNearbyEmail(img);
        if (info && info.email) {
          reportAvatar(info.email, info.name, src);
        }
      }
    } catch {
      // ignore transient DOM errors
    }
  }

  function scheduleScan() {
    if (scanTimer !== null) return;
    scanTimer = setTimeout(scanVisibleAvatars, 750);
  }

  const observer = new MutationObserver(scheduleScan);
  observer.observe(document.documentElement || document.body, {
    childList: true,
    subtree: true,
  });

  scheduleScan();
  setTimeout(scanVisibleAvatars, 2500);
})();
