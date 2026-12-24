// Saves chat photos from the open Telegram Web K chat list into WindAI, keyed by peer id.
// Telegram's push notifications (no tab open) carry only its logo, so WindAI needs its own copy.
(() => {
  if (window.__windaiTelegramAvatarCacheLoaded) return;
  window.__windaiTelegramAvatarCacheLoaded = true;

  const SIZE = 96;
  const saved = new Map(); // peerId -> img.src
  let scanTimer = null;

  function readAvatar(img) {
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    if (!img.complete || side === 0) return null;
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const sx = (img.naturalWidth - side) / 2;
    const sy = (img.naturalHeight - side) / 2;
    canvas.getContext('2d').drawImage(img, sx, sy, side, side, 0, 0, SIZE, SIZE);
    return canvas.toDataURL('image/webp', 0.85);
  }

  function scan() {
    scanTimer = null;
    const items = [];
    const srcs = new Map();
    for (const avatar of document.querySelectorAll('#column-left a.chatlist-chat .avatar[data-peer-id]')) {
      const peerId = avatar.dataset.peerId;
      const img = avatar.querySelector('img.avatar-photo:not(.avatar-photo-thumbnail)');
      if (!img || srcs.has(peerId) || saved.get(peerId) === img.src) continue;
      try {
        const dataUrl = readAvatar(img);
        if (!dataUrl) continue;
        items.push({ peerId, dataUrl });
        srcs.set(peerId, img.src);
      } catch {
        // unreadable image: skip it
      }
    }
    if (items.length === 0) return;
    try {
      chrome.runtime.sendMessage({ type: 'telegram-avatars', items }, (res) => {
        // Not delivered (WindAI closed): leave unsaved so a later scan retries.
        if (chrome.runtime.lastError || !res?.ok) return;
        for (const [peerId, src] of srcs) saved.set(peerId, src);
      });
    } catch {
      // Extension context may be invalidated during reload
    }
  }

  function scheduleScan() {
    if (scanTimer === null) scanTimer = setTimeout(scan, 1000);
  }

  new MutationObserver(scheduleScan).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  document.addEventListener('load', scheduleScan, true);
  scheduleScan();
})();
