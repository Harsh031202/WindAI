(() => {
  'use strict';

  // Guard against duplicate listener attachment across re-injections
  if (window.__islandMediaBridgeLoaded) {
    if (typeof window.__islandMediaBridgeEmit === 'function') {
      window.__islandMediaBridgeEmit(false);
    }
    return;
  }
  window.__islandMediaBridgeLoaded = true;

  const IS_TOP_FRAME = (() => {
    try {
      return window === window.top;
    } catch {
      return false;
    }
  })();

  const MEDIA_EVENTS = [
    'play',
    'pause',
    'volumechange',
    'loadedmetadata',
    'durationchange',
    'seeked',
    'ended',
    'emptied',
  ];
  const HEARTBEAT_MS = 1000;
  const UNBOUND_SCAN_MS = 2000;
  const INTENT_GESTURE_WINDOW_MS = 4000;
  const MESSAGING_GESTURE_WINDOW_MS = 1500;
  const AUDIO_CONFIRM_MS = 1000;
  const UI_SOUND_URL_RE = /(?:notif|ding|chime|ping|alert|beep|sound|tone|pop)/i;

  const MESSAGING_HOSTS = new Set([
    'web.whatsapp.com',
    'web.telegram.org',
    'discord.com',
    'ptb.discord.com',
    'canary.discord.com',
    'mail.google.com',
    'web.snapchat.com',
    'messenger.com',
    'teams.microsoft.com',
    'slack.com',
    'app.slack.com',
  ]);

  let heartbeatTimer = null;
  let unboundScanTimer = null;
  let clearTimer = null;
  let lastSignature = '';
  let lastLikeLog = '';
  let lastObservedHref = window.location.href;
  let hasEmittedActive = false;
  let titleObserver = null;
  let playerBarObserver = null;
  let spotifyObserver = null;
  let debounceTimer = null;

  function isSpotifyWebHost() {
    try {
      return (window.location.hostname || '').toLowerCase() === 'open.spotify.com';
    } catch {
      return false;
    }
  }

  function parseClockSeconds(rawText) {
    if (typeof rawText !== 'string') return null;
    const cleaned = rawText.trim();
    if (!cleaned || cleaned.includes('--') || cleaned === '-:--') return null;
    const isNegative = cleaned.startsWith('-');
    const unsigned = isNegative ? cleaned.slice(1).trim() : cleaned;
    const parts = unsigned.split(':').map((p) => Number.parseInt(p, 10));
    if (parts.length < 2 || parts.length > 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) {
      return null;
    }
    const sec =
      parts.length === 3
        ? parts[0] * 3600 + parts[1] * 60 + parts[2]
        : parts[0] * 60 + parts[1];
    return { sec, isNegative };
  }

  function readSpotifyProgressBarRatio() {
    const bar = document.querySelector('[data-testid="playback-progressbar"]');
    if (!bar) return null;
    const range = bar.querySelector('input[type="range"]');
    if (range) {
      const min = Number(range.min) || 0;
      const max = Number(range.max) || 0;
      const val = Number(range.value) || 0;
      if (max > min) return { ratio: Math.max(0, Math.min(1, (val - min) / (max - min))), maxSec: max / 1000 };
    }
    const styleEl = bar.querySelector('[style*="--progress-bar-transform"]');
    if (styleEl) {
      const raw = styleEl.style.getPropertyValue('--progress-bar-transform') || '';
      const m = raw.match(/([0-9.]+)%/);
      if (m) return { ratio: Math.max(0, Math.min(1, Number(m[1]) / 100)), maxSec: 0 };
    }
    return null;
  }

  let lastSpotifyLogSig = '';

  function getSpotifyPlayPauseState() {
    const barScope =
      document.querySelector('[data-testid="now-playing-bar"], footer') || document;
    const btn =
      document.querySelector('[data-testid="control-button-playpause"]') ||
      document.querySelector('footer button[aria-label="Pause"], footer button[aria-label="Play"]') ||
      barScope.querySelector('button[aria-label*="Pause" i], button[aria-label*="Play" i]');

    const msPlayback =
      IS_TOP_FRAME && navigator.mediaSession ? navigator.mediaSession.playbackState : '';

    if (!btn) {
      if (msPlayback === 'playing' || msPlayback === 'paused') {
        return { btn: null, isPlaying: msPlayback === 'playing' };
      }
      return null;
    }

    const lbl = String(btn.getAttribute('aria-label') || '').trim().toLowerCase();
    // English + common localized play/pause labels
    if (
      lbl === 'pause' ||
      lbl.includes('pause') ||
      lbl.includes('pausar') ||
      lbl.includes('pausieren') ||
      lbl.includes('mettre en pause')
    ) {
      return { btn, isPlaying: true };
    }
    if (
      lbl === 'play' ||
      lbl.includes('play') ||
      lbl.includes('reproducir') ||
      lbl.includes('abspielen') ||
      lbl.includes('lire')
    ) {
      return { btn, isPlaying: false };
    }
    if (msPlayback === 'playing' || msPlayback === 'paused') {
      return { btn, isPlaying: msPlayback === 'playing' };
    }
    // SVG path fallback: Spotify's pause icon uses two vertical bars
    const pathD = (btn.querySelector('svg path')?.getAttribute('d') || '').trim();
    if (pathD.includes('M2.7 1') || pathD.includes('M3 1.7') || btn.querySelectorAll('svg rect').length >= 2) {
      return { btn, isPlaying: true };
    }
    return { btn, isPlaying: false };
  }

  // Dedicated Spotify Web DOM adapter — NEVER touches Widevine/EME <audio> or <video> elements!
  function buildSpotifyWebSnapshot() {
    const widget =
      document.querySelector('[data-testid="now-playing-widget"]') ||
      document.querySelector('[data-testid="now-playing-bar"]') ||
      document.querySelector('footer');
    const playState = getSpotifyPlayPauseState();

    const meta =
      IS_TOP_FRAME && navigator.mediaSession && navigator.mediaSession.metadata
        ? navigator.mediaSession.metadata
        : null;
    const msTitle = meta && typeof meta.title === 'string' ? meta.title.trim() : '';
    const msArtist = meta && typeof meta.artist === 'string' ? meta.artist.trim() : '';
    const msArtwork = pickArtworkFromMediaSession(meta);

    const domTitleEl = widget
      ? widget.querySelector(
          '[data-testid="context-item-info-title"] a, [data-testid="context-item-info-title"], [data-testid="context-item-link"]',
        )
      : document.querySelector(
          '[data-testid="context-item-info-title"] a, [data-testid="context-item-info-title"], [data-testid="context-item-link"]',
        );
    const domTitle = (domTitleEl?.textContent || '').trim();
    const artistLinks = widget
      ? Array.from(
          widget.querySelectorAll(
            '[data-testid="context-item-info-subtitles"] a, [data-testid="context-item-info-artist"]',
          ),
        )
          .map((a) => (a.textContent || '').trim())
          .filter(Boolean)
      : [];
    const domArtist = artistLinks.join(', ');
    const coverImg = widget ? widget.querySelector('[data-testid="cover-art-image"]') : null;
    const domThumb = coverImg ? resolveHttpUrl(coverImg.getAttribute('src')) : null;

    const title = msTitle || domTitle;
    const hasTrack = Boolean(title);
    const isPlaying = playState ? playState.isPlaying : false;
    const posParsed = parseClockSeconds(
      document.querySelector('[data-testid="playback-position"]')?.textContent || '',
    );
    const durParsed = parseClockSeconds(
      document.querySelector('[data-testid="playback-duration"]')?.textContent || '',
    );
    const barInfo = readSpotifyProgressBarRatio();

    let positionSec = posParsed ? posParsed.sec : 0;
    let durationSec = 0;
    let hasTimeline = false;
    if (durParsed) {
      durationSec = durParsed.isNegative ? positionSec + durParsed.sec : durParsed.sec;
      hasTimeline = durationSec > 0;
    } else if (barInfo && barInfo.maxSec > 0) {
      durationSec = Math.round(barInfo.maxSec);
      hasTimeline = true;
    }
    if (hasTimeline && !posParsed && barInfo) {
      positionSec = Math.round(durationSec * barInfo.ratio);
    }
    if (hasTimeline) {
      positionSec = Math.min(durationSec, Math.max(0, positionSec));
    }

    const source = msTitle ? 'mediaSession' : domTitle ? 'dom' : 'none';
    const logSig = `${hasTrack}|${isPlaying ? 'playing' : 'paused'}|${title.length}|${positionSec}|${durationSec}|${source}`;
    if (logSig !== lastSpotifyLogSig) {
      lastSpotifyLogSig = logSig;
      try {
        console.info(
          `[WindAI Spotify] hasTrack=${hasTrack} status=${isPlaying ? 'playing' : 'paused'} titleLen=${title.length} pos=${positionSec} dur=${durationSec} source=${source}`,
        );
      } catch {
        // ignore console errors
      }
    }

    if (!hasTrack) return null;
    const artist = msArtist || domArtist || 'Spotify';

    const likeBtn = widget
      ? widget.querySelector('[data-testid="add-button"], button[aria-checked]')
      : document.querySelector('[data-testid="now-playing-bar"] [data-testid="add-button"]');
    const likeLbl = (likeBtn?.getAttribute('aria-label') || '').toLowerCase();
    const isLiked = Boolean(
      likeBtn && (likeBtn.getAttribute('aria-checked') === 'true' || /remove/i.test(likeLbl)),
    );

    const prevBtn = document.querySelector('[data-testid="control-button-skip-back"]');
    const nextBtn = document.querySelector('[data-testid="control-button-skip-forward"]');

    return {
      sourceType: 'spotify',
      sourceLabel: 'Spotify',
      title,
      artist,
      status: isPlaying ? 'playing' : 'paused',
      positionSec,
      durationSec,
      lastUpdatedMs: Date.now(),
      thumbnailUrl: msArtwork || domThumb || null,
      tabIconUrl: IS_TOP_FRAME ? extractPageFaviconUrl() : null,
      canNext: Boolean(nextBtn && !nextBtn.disabled && nextBtn.getAttribute('aria-disabled') !== 'true'),
      canPrev: Boolean(prevBtn && !prevBtn.disabled && prevBtn.getAttribute('aria-disabled') !== 'true'),
      canSeek: hasTimeline,
      hasTimeline,
      isLive: false,
      isAtLiveEdge: false,
      liveEdgeSec: 0,
      isShortForm: false,
      canLike: Boolean(likeBtn),
      isLiked,
      isMuted: false,
      userInitiated: true,
      isDedicatedPlayer: true,
    };
  }

  function dispatchSpotifyProgressSeek(targetSec) {
    const snap = buildSpotifyWebSnapshot();
    const durationSec = snap && snap.durationSec > 0 ? snap.durationSec : 0;
    if (durationSec <= 0) return false;
    const ratio = Math.max(0, Math.min(1, targetSec / durationSec));
    const outer = document.querySelector('[data-testid="playback-progressbar"]');
    if (!outer) return false;

    const candidates = [
      outer.querySelector('[data-testid="progress-bar"]'),
      ...Array.from(outer.querySelectorAll('div')),
      outer,
    ].filter(Boolean);

    let bar = null;
    for (const el of candidates) {
      const r = el.getBoundingClientRect();
      if (r.width >= 40 && r.height >= 4) {
        bar = el;
        break;
      }
    }
    if (bar) {
      const rect = bar.getBoundingClientRect();
      const clientX = rect.left + rect.width * ratio;
      const clientY = rect.top + rect.height / 2;
      const evtOpts = {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX,
        clientY,
        button: 0,
        buttons: 1,
      };
      try {
        bar.dispatchEvent(new PointerEvent('pointerdown', evtOpts));
        bar.dispatchEvent(new MouseEvent('mousedown', evtOpts));
        bar.dispatchEvent(new PointerEvent('pointerup', { ...evtOpts, buttons: 0 }));
        bar.dispatchEvent(new MouseEvent('mouseup', { ...evtOpts, buttons: 0 }));
        bar.dispatchEvent(new MouseEvent('click', { ...evtOpts, buttons: 0 }));
        return true;
      } catch {
        // fallback to range input below
      }
    }

    const range = outer.querySelector('input[type="range"]');
    if (range) {
      const min = Number(range.min) || 0;
      const max = Number(range.max) || durationSec;
      const value = Math.max(min, Math.min(max, min + (max - min) * ratio));
      try {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(range, String(value));
        else range.value = String(value);
        range.dispatchEvent(new Event('input', { bubbles: true }));
        range.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      } catch {
        // ignore
      }
    }
    return false;
  }

  function executeSpotifyWebCommand(action, seekSec, done) {
    const playState = getSpotifyPlayPauseState();
    switch (action) {
      case 'toggle': {
        const btn =
          playState?.btn ||
          document.querySelector('button[aria-label="Pause"], button[aria-label="Play"]');
        if (!btn) {
          done({ ok: false });
          return;
        }
        btn.click();
        setTimeout(() => {
          lastSignature = '';
          emitState(true);
        }, 180);
        done({ ok: true });
        return;
      }
      case 'play': {
        if (playState && !playState.isPlaying) {
          playState.btn.click();
          setTimeout(() => {
            lastSignature = '';
            emitState(true);
          }, 180);
        }
        done({ ok: Boolean(playState) });
        return;
      }
      case 'pause': {
        if (playState && playState.isPlaying) {
          playState.btn.click();
          setTimeout(() => {
            lastSignature = '';
            emitState(true);
          }, 180);
        }
        done({ ok: Boolean(playState) });
        return;
      }
      case 'next': {
        const ok = clickIfAvailable(document, ['[data-testid="control-button-skip-forward"]']);
        if (ok) {
          setTimeout(() => {
            lastSignature = '';
            emitState(false);
          }, 280);
        }
        done({ ok });
        return;
      }
      case 'previous': {
        const ok = clickIfAvailable(document, ['[data-testid="control-button-skip-back"]']);
        if (ok) {
          setTimeout(() => {
            lastSignature = '';
            emitState(false);
          }, 280);
        }
        done({ ok });
        return;
      }
      case 'toggle-like': {
        const widget = document.querySelector('[data-testid="now-playing-widget"]') || document;
        const ok = clickIfAvailable(widget, ['[data-testid="add-button"]']);
        if (ok) {
          setTimeout(() => {
            lastSignature = '';
            emitState(true);
          }, 200);
        }
        done({ ok });
        return;
      }
      case 'seek': {
        const ok =
          typeof seekSec === 'number' && Number.isFinite(seekSec)
            ? dispatchSpotifyProgressSeek(seekSec)
            : false;
        setTimeout(() => {
          lastSignature = '';
          emitState(true);
        }, 180);
        done({ ok });
        return;
      }
      default:
        done({ ok: false });
    }
  }
  let lastIntentGestureMs = 0;
  let lastIntentTarget = { el: null, x: -1, y: -1, ts: 0 };
  const confirmedIntentElements = new WeakSet();
  const seekableTracker = new WeakMap();
  const audioFirstSeenPlayMs = new WeakMap();
  const reelFrameCache = new Map();

  function isMessagingOrNonMediaRoute() {
    try {
      const host = (window.location.hostname || '').toLowerCase().replace(/^www\./, '');
      const p = window.location.pathname || '';
      if (MESSAGING_HOSTS.has(host)) return true;
      for (const mh of MESSAGING_HOSTS) {
        if (host.endsWith(`.${mh}`)) return true;
      }
      if (isInstagramHost() && p.startsWith('/direct')) return true;
    } catch {
      // ignore
    }
    return false;
  }

  function isAudioUiChime(el) {
    if (!el || el.tagName !== 'AUDIO') return false;
    const src = (el.currentSrc || el.src || '').toLowerCase();
    if (src && UI_SOUND_URL_RE.test(src)) return true;
    const dur = Number.isFinite(el.duration) ? el.duration : el.duration === Infinity ? Infinity : 0;
    if (isMessagingOrNonMediaRoute()) {
      const rect = (() => {
        try {
          return el.getBoundingClientRect();
        } catch {
          return { width: 0, height: 0 };
        }
      })();
      const isHiddenAudio = rect.width === 0 || rect.height === 0;
      if (isHiddenAudio && (!Number.isFinite(dur) || dur < 8)) return true;
    }
    if (!isShortFormRoute() && dur > 0 && dur < 5) return true;
    return false;
  }

  function getInstagramRouteKind(pathname = window.location.pathname || '') {
    if (!isInstagramHost()) return null;
    const p = pathname || '/';
    // A reel opened from a profile keeps the name in front: /name/reel/id/. /name/reels/ is only the overview.
    if (/^\/reels?(\/|$)|^\/[^/]+\/reel\/[^/]/.test(p)) return 'reel';
    if (/^\/(p|stories)\/|^\/[^/]+\/p\/[^/]/.test(p)) return 'dedicated';
    return 'blocked_feed';
  }

  function isInstaReelRoute() {
    return getInstagramRouteKind() === 'reel';
  }

  function isInstaDedicatedPost() {
    return getInstagramRouteKind() === 'dedicated';
  }

  function isInstaFeedRoute() {
    return getInstagramRouteKind() === 'blocked_feed';
  }

  function isDedicatedMediaRoute() {
    try {
      const host = (window.location.hostname || '').toLowerCase().replace(/^www\./, '');
      const p = window.location.pathname || '';
      if (host === 'music.youtube.com') return true;
      if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
        return (
          p.startsWith('/watch') ||
          p.startsWith('/shorts/') ||
          p.startsWith('/live/') ||
          p.startsWith('/embed/')
        );
      }
      if (isInstagramHost()) {
        return getInstagramRouteKind(p) !== 'blocked_feed';
      }
      return (
        host === 'open.spotify.com' ||
        host === 'twitch.tv' ||
        host.endsWith('.twitch.tv') ||
        host.includes('soundcloud.com') ||
        host.includes('netflix.com') ||
        host.includes('primevideo.com')
      );
    } catch {
      return false;
    }
  }

  function isShortFormRoute() {
    try {
      const host = (window.location.hostname || '').toLowerCase().replace(/^www\./, '');
      const p = window.location.pathname || '';
      if (host.includes('youtube.com') && p.startsWith('/shorts/')) return true;
      if (isInstaReelRoute()) return true;
    } catch {
      // ignore
    }
    return false;
  }

  function isYouTubeAllowedRoute() {
    try {
      const host = (window.location.hostname || '').toLowerCase().replace(/^www\./, '');
      if (host === 'music.youtube.com') return true;
      if (host !== 'youtube.com' && !host.endsWith('.youtube.com')) return true;
      const p = window.location.pathname || '';
      return (
        p.startsWith('/watch') ||
        p.startsWith('/shorts/') ||
        p.startsWith('/live/') ||
        p.startsWith('/embed/')
      );
    } catch {
      return true;
    }
  }

  function isInstagramHost() {
    const host = (window.location.hostname || '').toLowerCase().replace(/^www\./, '');
    return host === 'instagram.com' || host.endsWith('.instagram.com');
  }

  function isInstagramDedicatedRoute() {
    return isInstaReelRoute() || isInstaDedicatedPost();
  }

  function wasElementExplicitlyClickedRecently(el, windowMs = 3500) {
    const dt = Date.now() - lastIntentTarget.ts;
    if (dt < 0 || dt > windowMs) return false;
    const target = lastIntentTarget.el;
    if (target) {
      if (target === el || (el.contains && el.contains(target))) return true;
      const post = el.closest ? el.closest('article') : null;
      if (post && post.contains && post.contains(target)) return true;
    }
    try {
      if (lastIntentTarget.x >= 0 && lastIntentTarget.y >= 0 && el.getBoundingClientRect) {
        const rect = el.getBoundingClientRect();
        if (
          lastIntentTarget.x >= rect.left &&
          lastIntentTarget.x <= rect.right &&
          lastIntentTarget.y >= rect.top &&
          lastIntentTarget.y <= rect.bottom
        ) {
          return true;
        }
      }
    } catch {
      // ignore
    }
    return false;
  }

  function isDedicatedPlayerPage(sourceType) {
    if (sourceType === 'ytmusic' || sourceType === 'spotify' || sourceType === 'twitch') {
      return true;
    }
    if (sourceType === 'youtube') return isYouTubeAllowedRoute();
    if (isInstagramHost()) return isInstagramDedicatedRoute();
    const host = (window.location.hostname || '').toLowerCase().replace(/^www\./, '');
    return (
      host.includes('soundcloud.com') ||
      host.includes('netflix.com') ||
      host.includes('primevideo.com') ||
      host.includes('disneyplus.com') ||
      host.includes('kick.com') ||
      host.includes('miruro.') ||
      host.includes('hianime.')
    );
  }

  function isPreviewOrIgnoredContainer(el, sourceType) {
    if (!el || typeof el.closest !== 'function') return false;
    if (sourceType === 'youtube') {
      return Boolean(
        el.closest(
          'ytd-video-preview, #inline-preview-player, ytd-thumbnail-overlay-inline-playback-renderer',
        ),
      );
    }
    return false;
  }

  function passesIntentGuard(el) {
    if (!el) return false;
    // Unconditional Instagram route gate first — blocked feeds can NEVER register even when unmuted.
    if (getInstagramRouteKind() === 'blocked_feed') {
      return false;
    }
    const { sourceType } = classifyHost(window.location.href);
    const shortForm = isShortFormRoute();
    const dedicatedRoute = isDedicatedMediaRoute();

    // Hard route & preview exclusions apply even if element was previously tracked.
    if (sourceType === 'youtube' && !isYouTubeAllowedRoute()) return false;
    if (isPreviewOrIgnoredContainer(el, sourceType)) return false;

    // Block UI notification chimes & short sounds globally.
    if (isAudioUiChime(el)) {
      return false;
    }

    // On messaging/web-mail apps (WhatsApp, Telegram, Discord, Gmail, Snapchat, IG Direct, etc.),
    // NEVER register <audio> chimes or detached/hidden players. Require visible in-DOM player >= 10s
    // AND a direct click inside that player within the last 1500ms.
    if (isMessagingOrNonMediaRoute() && !confirmedIntentElements.has(el)) {
      const host = (window.location.hostname || '').toLowerCase().replace(/^www\./, '');
      const dur = Number.isFinite(el.duration) ? el.duration : el.duration === Infinity ? Infinity : 0;
      if (host === 'web.whatsapp.com' && el.tagName === 'AUDIO' && (!Number.isFinite(dur) || dur < 10)) {
        return false;
      }
      if (!Number.isFinite(dur) || dur < 10) {
        return false;
      }
      if (!isElementVisible(el)) {
        return false;
      }
      try {
        const rect = el.getBoundingClientRect();
        if (rect.width < 80 || rect.height < 24) {
          return false;
        }
      } catch {
        return false;
      }
      if (!wasElementExplicitlyClickedRecently(el, MESSAGING_GESTURE_WINDOW_MS)) {
        return false;
      }
      confirmedIntentElements.add(el);
      return true;
    }

    // For any newly discovered <audio> on a non-music/non-video site, require >= 1000ms continuous playback.
    if (
      el.tagName === 'AUDIO' &&
      !confirmedIntentElements.has(el) &&
      sourceType !== 'ytmusic' &&
      sourceType !== 'spotify' &&
      !window.location.hostname.includes('soundcloud.com')
    ) {
      if (el.paused || el.ended) {
        audioFirstSeenPlayMs.delete(el);
        return false;
      }
      const now = Date.now();
      const first = audioFirstSeenPlayMs.get(el);
      if (!first) {
        audioFirstSeenPlayMs.set(el, now);
        setTimeout(() => scheduleEmit(), AUDIO_CONFIRM_MS + 60);
        return false;
      }
      if (now - first < AUDIO_CONFIRM_MS) {
        return false;
      }
    }

    // Once user legitimately started this element, keep tracking it even if muted/paused later.
    if (confirmedIntentElements.has(el)) return true;

    // Decouple dedicated media routes (YouTube /watch, /shorts/, /live/, YT Music,
    // Instagram /reels/ & /p/ & /stories/, Spotify Web, Twitch, SoundCloud, Netflix, Prime Video)
    // from audio mute state — apply the muted anti-autoplay check ONLY on generic non-dedicated sites.
    if (!dedicatedRoute && (el.muted || el.volume === 0)) return false;

    // Reject tiny or short ambient looping autoplay videos.
    try {
      if (el.tagName === 'VIDEO' && isElementVisible(el)) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && (rect.width < 180 || rect.height < 120)) {
          return false;
        }
      }
    } catch {
      // ignore rect error
    }
    const dur = Number.isFinite(el.duration) ? el.duration : el.duration === Infinity ? Infinity : 0;
    if (
      el.tagName === 'VIDEO' &&
      el.hasAttribute('autoplay') &&
      el.hasAttribute('loop') &&
      !shortForm &&
      dur > 0 &&
      dur < 20
    ) {
      return false;
    }

    // On generic non-dedicated-player websites, require explicit user gesture (never scroll/wheel).
    if (!dedicatedRoute && !isDedicatedPlayerPage(sourceType)) {
      if (Date.now() - lastIntentGestureMs > INTENT_GESTURE_WINDOW_MS) {
        return false;
      }
    }

    confirmedIntentElements.add(el);
    return true;
  }

  function isLikedColor(el) {
    if (!el) return false;
    const isRedVal = (val) => {
      if (!val || typeof val !== 'string') return false;
      const v = val.trim().toLowerCase();
      return (
        v === '#ff3040' ||
        v === '#ed4956' ||
        v === '#ff2d55' ||
        v === 'rgb(255, 48, 64)' ||
        v === 'rgb(237, 73, 86)' ||
        v === 'rgb(255, 45, 85)'
      );
    };
    try {
      if (isRedVal(el.getAttribute && el.getAttribute('fill'))) return true;
      if (isRedVal(el.getAttribute && el.getAttribute('color'))) return true;
      const cs = window.getComputedStyle(el);
      if (isRedVal(cs.fill) || isRedVal(cs.color)) return true;
      const path = el.querySelector ? el.querySelector('path') : null;
      if (path) {
        if (isRedVal(path.getAttribute('fill'))) return true;
        const pcs = window.getComputedStyle(path);
        if (isRedVal(pcs.fill) || isRedVal(pcs.color)) return true;
      }
    } catch {
      // ignore
    }
    return false;
  }

  function findInstagramReelLikeButton(activeVideo) {
    const empty = { canLike: false, isLiked: false, button: null, rawEl: null };

    const evaluateCandidate = (el) => {
      if (!el) return null;
      const rawAria = ((el.getAttribute && el.getAttribute('aria-label')) || '').trim();
      const titleEl = el.querySelector ? el.querySelector('title') : null;
      const titleText = (titleEl && titleEl.textContent ? titleEl.textContent : '').trim();
      const lbl = (rawAria || titleText).toLowerCase();
      const btn =
        (el.closest && el.closest('[role="button"], button')) ||
        (el.tagName && el.tagName.toLowerCase() === 'svg' ? el.parentElement : el);
      if (!btn) return null;
      const liked = lbl === 'unlike' || isLikedColor(el);
      return { canLike: true, isLiked: liked, button: btn, rawEl: el };
    };

    const pickClosestToCenter = (els) => {
      if (!els || els.length === 0) return null;
      const centerY = window.innerHeight / 2;
      let best = els[0];
      let bestDist = Infinity;
      for (const item of els) {
        try {
          const r = item.getBoundingClientRect();
          const dist = Math.abs(r.top + r.height / 2 - centerY);
          if (dist < bestDist) {
            bestDist = dist;
            best = item;
          }
        } catch {
          // ignore
        }
      }
      return best;
    };

    const searchScope = (root, requireViewportOverlap, vRect) => {
      if (!root || !root.querySelectorAll) return null;
      const filterVisible = (arr) =>
        Array.from(arr).filter((el) => {
          if (!isElementVisible(el)) return false;
          try {
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) return false;
            if (requireViewportOverlap) {
              if (r.top < -40 || r.bottom > window.innerHeight + 40) return false;
              if (vRect && (r.bottom < vRect.top - 40 || r.top > vRect.bottom + 40)) return false;
            }
            return true;
          } catch {
            return false;
          }
        });

      // 1. svg[aria-label="Like"|"Unlike"]
      let hits = filterVisible(
        root.querySelectorAll('svg[aria-label="Like"], svg[aria-label="Unlike"]'),
      );
      if (hits.length > 0) return evaluateCandidate(pickClosestToCenter(hits));

      // 2. [role="button"][aria-label="Like"|"Unlike"] or button[aria-label="Like"|"Unlike"]
      hits = filterVisible(
        root.querySelectorAll(
          '[role="button"][aria-label="Like"], [role="button"][aria-label="Unlike"], button[aria-label="Like"], button[aria-label="Unlike"]',
        ),
      );
      if (hits.length > 0) return evaluateCandidate(pickClosestToCenter(hits));

      // 3. svg containing <title> "Like" or "Unlike"
      const titleSvgs = Array.from(root.querySelectorAll('svg')).filter((svg) => {
        const t = (svg.querySelector('title')?.textContent || '').trim().toLowerCase();
        return t === 'like' || t === 'unlike';
      });
      hits = filterVisible(titleSvgs);
      if (hits.length > 0) return evaluateCandidate(pickClosestToCenter(hits));

      // 4. Right-side action column SVG heart path fallback (M16.792 or M34.6 3.1)
      const videoCenterX = vRect ? vRect.left + vRect.width / 2 : window.innerWidth / 2;
      const rightButtons = filterVisible(root.querySelectorAll('[role="button"], button'));
      const pathHits = [];
      for (const btn of rightButtons) {
        let br;
        try {
          br = btn.getBoundingClientRect();
        } catch {
          continue;
        }
        if (br.left + br.width / 2 <= videoCenterX) continue;
        const svgs = Array.from(btn.querySelectorAll('svg'));
        for (const svg of svgs) {
          let sr;
          try {
            sr = svg.getBoundingClientRect();
          } catch {
            continue;
          }
          if (sr.width < 20 || sr.width > 28) continue;
          const paths = Array.from(svg.querySelectorAll('path'));
          const isHeart = paths.some((p) => {
            const d = (p.getAttribute('d') || '').trim();
            return d.startsWith('M16.792') || d.startsWith('M34.6 3.1');
          });
          if (isHeart) {
            pathHits.push(svg);
            break;
          }
        }
      }
      if (pathHits.length > 0) return evaluateCandidate(pickClosestToCenter(pathHits));

      return null;
    };

    const vRect = (() => {
      try {
        return activeVideo && activeVideo.getBoundingClientRect
          ? activeVideo.getBoundingClientRect()
          : null;
      } catch {
        return null;
      }
    })();

    // First search inside the highest ancestor containing <= 1 <video> element (stopping before body)
    const reelContainer = findInstagramReelContainer(activeVideo);
    if (reelContainer) {
      const hit = searchScope(reelContainer, false, vRect);
      if (hit) return hit;
    }

    // Fallback: visible elements overlapping the active reel's vertical viewport band
    const bandHit = searchScope(document, true, vRect);
    if (bandHit) return bandHit;

    return empty;
  }

  function findLikeControl(sourceType, isShortForm, media) {
    const empty = { canLike: false, isLiked: false, button: null };

    if (sourceType === 'youtube' && isShortForm) {
      const activeReel =
        document.querySelector('ytd-reel-video-renderer[is-active]') ||
        (media && media.closest ? media.closest('ytd-reel-video-renderer') : null);
      if (!activeReel) return empty;
      const btn = activeReel.querySelector(
        '#like-button button[aria-pressed], like-button-view-model button[aria-pressed]',
      );
      if (!btn) return empty;
      return { canLike: true, isLiked: btn.getAttribute('aria-pressed') === 'true', button: btn };
    }

    if (sourceType === 'youtube') {
      const btn = document.querySelector(
        'ytd-watch-metadata like-button-view-model button[aria-pressed], ytd-watch-metadata ytd-segmented-like-dislike-button-renderer button[aria-pressed], like-button-view-model button[aria-pressed], ytd-segmented-like-dislike-button-renderer button[aria-pressed]',
      );
      if (!btn) return empty;
      return { canLike: true, isLiked: btn.getAttribute('aria-pressed') === 'true', button: btn };
    }

    if (sourceType === 'ytmusic') {
      const renderer = document.querySelector('ytmusic-player-bar ytmusic-like-button-renderer');
      if (!renderer) return findNamedLikeButton(media, document.querySelector('ytmusic-player-bar'));
      const likeStatus = (renderer.getAttribute('like-status') || '').toUpperCase();
      const buttons = Array.from(renderer.querySelectorAll('button'));
      const likeBtn =
        buttons.find((b) => {
          const lbl = (b.getAttribute('aria-label') || '').toLowerCase();
          return lbl.includes('like') && !lbl.includes('dislike');
        }) ||
        renderer.querySelector('#button-shape-like button, button[aria-pressed]') ||
        buttons[0] ||
        null;
      const isLiked =
        likeStatus === 'LIKE' || Boolean(likeBtn && likeBtn.getAttribute('aria-pressed') === 'true');
      return { canLike: Boolean(likeBtn), isLiked, button: likeBtn };
    }

    if (isInstagramHost()) {
      const readLikeSvgInfo = (svg) => {
        if (!svg) return null;
        const rawLabel = (svg.getAttribute('aria-label') || '').trim();
        const titleText = (svg.querySelector('title')?.textContent || '').trim();
        const label = (rawLabel || titleText).toLowerCase();
        if (label !== 'like' && label !== 'unlike') return null;
        return {
          isLiked: label === 'unlike',
          button: svg.closest('div[role="button"], button, [role="button"]') || svg.parentElement,
        };
      };

      const findLikeSvgsIn = (root) => {
        if (!root || !root.querySelectorAll) return [];
        const direct = Array.from(
          root.querySelectorAll('svg[aria-label="Like"], svg[aria-label="Unlike"]'),
        );
        const byTitle = Array.from(root.querySelectorAll('svg')).filter((svg) => {
          const t = (svg.querySelector('title')?.textContent || '').trim().toLowerCase();
          return t === 'like' || t === 'unlike';
        });
        const merged = Array.from(new Set([...direct, ...byTitle]));
        return merged.filter((el) => isElementVisible(el));
      };

      if (isInstaReelRoute()) {
        return findInstagramReelLikeButton(media);
      }

      const scope = (media && media.closest && media.closest('article')) || document;
      const svgs = findLikeSvgsIn(scope);
      if (svgs.length === 0) return empty;
      const centerY = window.innerHeight / 2;
      let bestSvg = svgs[0];
      let bestDist = Infinity;
      for (const svg of svgs) {
        const rect = svg.getBoundingClientRect();
        const dist = Math.abs(rect.top + rect.height / 2 - centerY);
        if (dist < bestDist) {
          bestDist = dist;
          bestSvg = svg;
        }
      }
      const info = readLikeSvgInfo(bestSvg);
      if (!info || !info.button) return empty;
      return { canLike: true, isLiked: info.isLiked, button: info.button };
    }

    if (sourceType === 'spotify') {
      const btn =
        document.querySelector('[data-testid="now-playing-bar"] [data-testid="add-button"]') ||
        document.querySelector('[data-testid="add-button"]');
      if (!btn) return empty;
      const label = (btn.getAttribute('aria-label') || '').toLowerCase();
      const isLiked =
        btn.getAttribute('aria-checked') === 'true' || label.includes('remove');
      return { canLike: true, isLiked, button: btn };
    }

    return findNamedLikeButton(media);
  }

  const LIKE_NAME =
    /^(like|unlike|liked|love|favou?rite|remove like|(add to|save to|remove from) (your )?(favou?rites?|likes|liked|library))\b/i;

  function likeName(el) {
    const name = el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '';
    return name.trim().slice(0, 80);
  }

  /**
   * On any other site: the like button right at the video, or in the player bar of a music page.
   * A like is public, so a button that could belong to something else is left alone.
   */
  function findNamedLikeButton(media, bar) {
    const likesIn = (root) =>
      Array.from(root.querySelectorAll('button, [role="button"]')).filter((el) => {
        const name = likeName(el);
        return LIKE_NAME.test(name) && !/comment|reply/i.test(name) && isElementVisible(el);
      });
    const answer = (found) => {
      if (found.length !== 1) return { canLike: false, isLiked: false, button: null };
      const [button] = found;
      const isLiked =
        button.getAttribute('aria-pressed') === 'true' ||
        button.getAttribute('aria-checked') === 'true' ||
        /^(unlike|liked|remove)\b/i.test(likeName(button));
      return { canLike: true, isLiked, button };
    };
    if (bar) return answer(likesIn(bar));
    if (media && media.tagName === 'VIDEO' && isElementVisible(media)) {
      for (let el = media.parentElement; el && el !== document.body; el = el.parentElement) {
        if (el.querySelectorAll('video').length > 1) break;
        const found = likesIn(el);
        if (found.length > 0) return answer(found);
      }
      return answer([]);
    }
    // Music pages play without a picture; their controls stay on screen while the page scrolls.
    const inBar = (el) => {
      for (let cur = el; cur && cur !== document.body; cur = cur.parentElement) {
        const { position } = window.getComputedStyle(cur);
        if (position === 'fixed' || position === 'sticky') {
          const { height, bottom } = cur.getBoundingClientRect();
          return height > 0 && height < 200 && bottom > window.innerHeight / 2;
        }
      }
      return false;
    };
    return answer(likesIn(document).filter(inBar));
  }

  function findScrollableReelContainer(media) {
    let cur = media && media.parentElement ? media.parentElement : null;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      try {
        const style = window.getComputedStyle(cur);
        const overflowY = style.overflowY;
        if (
          (overflowY === 'auto' || overflowY === 'scroll') &&
          cur.scrollHeight > cur.clientHeight + 50
        ) {
          return cur;
        }
      } catch {
        // ignore
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function dispatchArrowKey(key) {
    const target = document.querySelector('ytd-shorts') || document.activeElement || document;
    try {
      target.dispatchEvent(
        new KeyboardEvent('keydown', {
          key,
          code: key,
          bubbles: true,
          cancelable: true,
        }),
      );
      return true;
    } catch {
      return false;
    }
  }

  function isElementVisible(el) {
    if (!el) return false;
    try {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        return false;
      }
      return el.offsetParent !== null || el.getClientRects().length > 0;
    } catch {
      return false;
    }
  }

  function detectLiveState(media, sourceType) {
    if (!media) {
      return { isLive: false, isAtLiveEdge: false, liveEdgeSec: 0 };
    }

    const rawDur = media.duration;
    const isInfDuration = rawDur === Infinity;
    const curTime = Number.isFinite(media.currentTime) && media.currentTime >= 0 ? media.currentTime : 0;

    let seekableEnd = 0;
    try {
      if (media.seekable && media.seekable.length > 0) {
        const end = media.seekable.end(media.seekable.length - 1);
        if (Number.isFinite(end) && end >= 0) seekableEnd = end;
      }
    } catch {
      seekableEnd = 0;
    }
    const liveEdgeSec = seekableEnd > 0 ? seekableEnd : curTime;

    // Detect advancing DVR seekable window across consecutive ticks
    let advancingLive = false;
    const nowMs = Date.now();
    const prev = seekableTracker.get(media);
    if (seekableEnd > 0) {
      if (prev && nowMs - prev.ts >= 400 && nowMs - prev.ts <= 8000) {
        if (seekableEnd > prev.end + 0.35 && (!Number.isFinite(rawDur) || rawDur <= 0 || Math.abs(rawDur - seekableEnd) < 3)) {
          const streak = prev.streak + 1;
          advancingLive = streak >= 2;
          seekableTracker.set(media, { end: seekableEnd, ts: nowMs, streak });
        } else if (seekableEnd < prev.end - 1) {
          seekableTracker.set(media, { end: seekableEnd, ts: nowMs, streak: 0 });
        } else {
          // Keep streak briefly between slow updates
          seekableTracker.set(media, { end: prev.end, ts: prev.ts, streak: prev.streak });
          advancingLive = prev.streak >= 2;
        }
      } else if (!prev || nowMs - prev.ts > 8000) {
        seekableTracker.set(media, { end: seekableEnd, ts: nowMs, streak: 0 });
      }
    }

    let ytLiveBadge = null;
    let ytLiveIndicator = false;
    if (sourceType === 'youtube') {
      ytLiveBadge = queryDeepFirst(document, ['.ytp-live-badge']);
      if (ytLiveBadge && isElementVisible(ytLiveBadge)) {
        ytLiveIndicator = true;
      } else {
        const ytTimeLive = queryDeepFirst(document, ['.ytp-time-display.ytp-live']);
        if (ytTimeLive && isElementVisible(ytTimeLive)) {
          ytLiveIndicator = true;
        }
      }
    }

    let otherLiveIndicator = false;
    if (!ytLiveIndicator) {
      const liveEl = queryDeepFirst(document, [
        '[data-a-target="player-live-indicator"]',
        '.live-indicator',
      ]);
      if (liveEl && isElementVisible(liveEl)) {
        otherLiveIndicator = true;
      }
    }

    const isLive = isInfDuration || ytLiveIndicator || otherLiveIndicator || advancingLive;
    if (!isLive) {
      return { isLive: false, isAtLiveEdge: false, liveEdgeSec: 0 };
    }

    let isAtLiveEdge = liveEdgeSec - curTime <= 15;
    if (sourceType === 'youtube' && ytLiveBadge && isElementVisible(ytLiveBadge)) {
      // Trust YouTube's own Live button state first (disabled === synced to live edge).
      isAtLiveEdge =
        Boolean(ytLiveBadge.disabled) ||
        ytLiveBadge.hasAttribute('disabled') ||
        ytLiveBadge.getAttribute('aria-disabled') === 'true';
    }

    return {
      isLive: true,
      isAtLiveEdge,
      liveEdgeSec: Math.round(liveEdgeSec * 100) / 100,
    };
  }

  function findAllMediaElements(root = document, seen = new Set(), out = []) {
    if (!root || seen.has(root)) return out;
    seen.add(root);

    let nodes = [];
    try {
      nodes = root.querySelectorAll ? root.querySelectorAll('*') : [];
    } catch {
      return out;
    }

    for (let i = 0; i < nodes.length; i += 1) {
      const el = nodes[i];
      const tag = el.tagName;
      if (tag === 'VIDEO' || tag === 'AUDIO') {
        out.push(el);
      }
      if (el.shadowRoot) {
        findAllMediaElements(el.shadowRoot, seen, out);
      }
    }
    return out;
  }

  function queryDeepFirst(root, selectors) {
    if (!root) return null;
    for (const sel of selectors) {
      try {
        const direct = root.querySelector(sel);
        if (direct) return direct;
      } catch {
        // ignore unsupported selector
      }
    }
    let all = [];
    try {
      all = root.querySelectorAll ? root.querySelectorAll('*') : [];
    } catch {
      return null;
    }
    for (let i = 0; i < all.length; i += 1) {
      const el = all[i];
      if (el.shadowRoot) {
        const found = queryDeepFirst(el.shadowRoot, selectors);
        if (found) return found;
      }
    }
    return null;
  }

  function isTrackableMedia(el) {
    if (!el) return false;
    if (!passesIntentGuard(el)) return false;
    const isPlaying = !el.paused && !el.ended;
    const isAudiblePlaying = isPlaying && !el.muted && el.volume > 0;
    const dur = Number.isFinite(el.duration) ? el.duration : el.duration === Infinity ? Infinity : 0;
    const isLongEnough =
      (dur === Infinity || dur >= (isShortFormRoute() ? 3 : 15)) && el.readyState >= 1;
    const dedicatedPlaying = isDedicatedMediaRoute() && isPlaying && el.readyState >= 2;
    return isAudiblePlaying || dedicatedPlaying || (confirmedIntentElements.has(el) && isLongEnough);
  }

  function findInstagramReelContainer(video) {
    if (!video || !video.parentElement) return null;
    // Walk upward stopping at the HIGHEST ancestor that contains EXACTLY 1 <video> element
    // so we cleanly include Instagram's right-hand Like/Comment/Share column without grabbing sibling reels.
    let highestSingleVideoAncestor = video.parentElement;
    let cur = video.parentElement;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const videoCount = cur.querySelectorAll ? cur.querySelectorAll('video').length : 0;
      if (videoCount > 1) {
        break;
      }
      if (videoCount === 1) {
        highestSingleVideoAncestor = cur;
      }
      cur = cur.parentElement;
    }
    return highestSingleVideoAncestor;
  }

  function pickActiveInstagramReel() {
    const videos = Array.from(document.querySelectorAll('video'));
    const centerY = window.innerHeight / 2;
    let bestVideo = null;
    let bestDist = Infinity;

    for (const v of videos) {
      if (v.readyState < 2) continue;
      let rect;
      try {
        rect = v.getBoundingClientRect();
      } catch {
        continue;
      }
      if (rect.width < 120 || rect.height <= 150) continue;
      const visibleTop = Math.max(0, rect.top);
      const visibleBottom = Math.min(window.innerHeight, rect.bottom);
      const visibleHeight = Math.max(0, visibleBottom - visibleTop);
      if (visibleHeight <= rect.height * 0.5) continue;
      const dist = Math.abs(rect.top + rect.height / 2 - centerY);
      if (dist < bestDist) {
        bestDist = dist;
        bestVideo = v;
      }
    }
    return bestVideo;
  }

  function captureVideoFrameDataUrl(video) {
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
    const cacheKey = video.currentSrc || video.src || '';
    if (cacheKey && reelFrameCache.has(cacheKey)) {
      return reelFrameCache.get(cacheKey);
    }
    try {
      const size = 160;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const side = Math.min(vw, vh);
      const sx = Math.max(0, Math.floor((vw - side) / 2));
      const sy = Math.max(0, Math.floor((vh - side) / 2));
      ctx.drawImage(video, sx, sy, side, side, 0, 0, size, size);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
      if (dataUrl && dataUrl.startsWith('data:image/jpeg')) {
        if (cacheKey) {
          if (reelFrameCache.size >= 24) {
            const oldest = reelFrameCache.keys().next().value;
            reelFrameCache.delete(oldest);
          }
          reelFrameCache.set(cacheKey, dataUrl);
        }
        return dataUrl;
      }
    } catch {
      // tainted canvas — ignore gracefully
    }
    return null;
  }

  function extractInstagramReelMetadata(video) {
    const container = findInstagramReelContainer(video);
    const reserved = new Set(['reels', 'reel', 'explore', 'direct', 'p', 'stories', 'accounts', 'notifications', 'about', 'legal']);
    let creator = '';
    let caption = '';

    if (container) {
      const links = Array.from(container.querySelectorAll('a[href^="/"]'));
      for (const a of links) {
        const href = (a.getAttribute('href') || '').trim();
        const match = href.match(/^\/([a-zA-Z0-9._-]+)\/?$/);
        if (!match) continue;
        const slug = match[1].toLowerCase();
        if (reserved.has(slug)) continue;
        const txt = (a.textContent || '').trim().replace(/^@/, '');
        if (txt && txt.length <= 40 && !txt.includes(' ')) {
          creator = `@${txt}`;
          break;
        }
        creator = `@${match[1]}`;
        break;
      }

      const textEls = Array.from(container.querySelectorAll('span[dir="auto"], h1, h2'));
      for (const el of textEls) {
        const txt = (el.textContent || '').trim().replace(/\s+/g, ' ');
        if (!txt || txt.length < 4) continue;
        if (creator && txt.toLowerCase() === creator.replace(/^@/, '').toLowerCase()) continue;
        if (/^(follow|following|audio|original audio|like|comment|share|more|\d+[kmb]?)$/i.test(txt)) {
          continue;
        }
        caption = txt.length > 84 ? `${txt.slice(0, 83)}…` : txt;
        break;
      }
    }

    let thumb = resolveHttpUrl(video.getAttribute('poster'));
    if (!thumb && container) {
      const imgs = Array.from(container.querySelectorAll('img'));
      for (const img of imgs) {
        const src = resolveHttpUrl(img.getAttribute('src'));
        if (!src) continue;
        const rect = img.getBoundingClientRect();
        if (rect.width >= 90 && rect.height >= 90) {
          thumb = src;
          break;
        }
      }
    }
    if (!thumb) {
      thumb = captureVideoFrameDataUrl(video);
    }

    return {
      title: caption || creator || 'Instagram Reel',
      artist: creator || 'Instagram',
      thumbnailUrl: thumb || null,
    };
  }

  function pickPrimaryMedia() {
    const igRoute = getInstagramRouteKind();
    if (igRoute === 'blocked_feed') return null;
    if (igRoute === 'reel') {
      const activeReel = pickActiveInstagramReel();
      if (!activeReel) return null;
      return activeReel;
    }

    const all = findAllMediaElements(document);
    if (all.length === 0) return null;

    const candidates = all.filter(isTrackableMedia);
    if (candidates.length === 0) return null;

    const playing = candidates.filter((el) => !el.paused && !el.ended);
    const pool = playing.length > 0 ? playing : candidates;

    pool.sort((a, b) => {
      const da = a.duration === Infinity ? 1e9 : Number.isFinite(a.duration) ? a.duration : 0;
      const db = b.duration === Infinity ? 1e9 : Number.isFinite(b.duration) ? b.duration : 0;
      return db - da;
    });

    return pool[0];
  }

  function classifyHost(rawUrl) {
    let host = '';
    try {
      host = new URL(rawUrl || window.location.href).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      host = (window.location.hostname || '').toLowerCase().replace(/^www\./, '');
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
    if (host.includes('miruro.')) return { sourceType: 'web', sourceLabel: 'Miruro' };
    if (host.includes('hianime.')) return { sourceType: 'web', sourceLabel: 'HiAnime' };
    if (host.includes('instagram.com')) return { sourceType: 'web', sourceLabel: 'Instagram' };
    if (host.includes('kick.com')) return { sourceType: 'web', sourceLabel: 'Kick' };
    const base = host.split('.')[0] || 'Web';
    return { sourceType: 'web', sourceLabel: base.charAt(0).toUpperCase() + base.slice(1) };
  }

  function cleanPageTitle(rawTitle, sourceType) {
    let t = (rawTitle || '').trim();
    t = t.replace(/^\(\d+\)\s*/, '');
    if (sourceType === 'ytmusic') {
      t = t.replace(/\s*[-–|·]\s*YouTube Music\s*$/i, '');
    } else if (sourceType === 'youtube') {
      t = t.replace(/\s*[-–|·]\s*YouTube\s*$/i, '');
    } else {
      t = t.replace(
        /\s*[-–|·]\s*(YouTube Music|YouTube|Spotify|Twitch|SoundCloud|Netflix|Miruro|HiAnime)\s*$/i,
        '',
      );
    }
    return t.trim();
  }

  function resolveHttpUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return null;
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('data:image/')) {
      return trimmed.startsWith('data:image/gif') ? null : trimmed;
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

  function pickArtworkFromMediaSession(meta) {
    const list = meta && Array.isArray(meta.artwork) ? meta.artwork : [];
    let bestUrl = null;
    let bestArea = -1;

    for (const art of list) {
      if (!art || typeof art.src !== 'string') continue;
      const validUrl = resolveHttpUrl(art.src);
      if (!validUrl) continue;
      let area = 0;
      if (typeof art.sizes === 'string') {
        const match = art.sizes.match(/(\d+)\s*x\s*(\d+)/i);
        if (match) area = Number(match[1]) * Number(match[2]);
      }
      if (area >= bestArea) {
        bestArea = area;
        bestUrl = validUrl;
      }
    }
    return bestUrl;
  }

  function extractOgImage() {
    const meta = document.querySelector(
      'meta[property="og:image"], meta[name="twitter:image"], meta[property="og:image:secure_url"]',
    );
    return meta ? resolveHttpUrl(meta.getAttribute('content')) : null;
  }

  function extractPageFaviconUrl() {
    const links = Array.from(
      document.querySelectorAll('link[rel~="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]'),
    );
    let bestUrl = null;
    let bestScore = -1;
    for (const link of links) {
      const href = resolveHttpUrl(link.getAttribute('href'));
      if (!href || href.startsWith('data:image/gif')) continue;
      const rel = (link.getAttribute('rel') || '').toLowerCase();
      const sizes = (link.getAttribute('sizes') || '').toLowerCase();
      let score = rel.includes('apple-touch-icon') ? 20 : 10;
      const m = sizes.match(/(\d+)\s*x\s*(\d+)/);
      if (m) {
        const dim = Number(m[1]);
        score += dim >= 32 && dim <= 192 ? 50 + Math.min(dim, 64) : 25;
      }
      if (href.endsWith('.svg')) score += 30;
      else if (href.endsWith('.png')) score += 15;
      if (score >= bestScore) {
        bestScore = score;
        bestUrl = href;
      }
    }
    return bestUrl;
  }

  function isNonMediaWatchExit() {
    if (!IS_TOP_FRAME) return false;
    try {
      const parsed = new URL(window.location.href);
      const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
      if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
        if (host === 'music.youtube.com') return false;
        return !isYouTubeAllowedRoute();
      }
      if (isInstaFeedRoute()) {
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  }

  function extractYouTubeVideoId() {
    try {
      const parsed = new URL(window.location.href);
      const vParam = parsed.searchParams.get('v');
      if (vParam && /^[a-zA-Z0-9_-]{8,16}$/.test(vParam)) return vParam;
      const shortsMatch = parsed.pathname.match(/\/shorts\/([a-zA-Z0-9_-]{8,16})/);
      if (shortsMatch) return shortsMatch[1];
      const embedMatch = parsed.pathname.match(/\/embed\/([a-zA-Z0-9_-]{8,16})/);
      if (embedMatch) return embedMatch[1];
    } catch {
      // ignore
    }
    return null;
  }

  function extractText(selector) {
    const el = document.querySelector(selector);
    return el && typeof el.textContent === 'string' ? el.textContent.trim() : '';
  }

  function extractMetadata(sourceType, sourceLabel, meta, media) {
    const msTitle = meta && typeof meta.title === 'string' ? meta.title.trim() : '';
    const msArtist = meta && typeof meta.artist === 'string' ? meta.artist.trim() : '';
    const msArtwork = pickArtworkFromMediaSession(meta);
    const posterUrl =
      media && typeof media.getAttribute === 'function'
        ? resolveHttpUrl(media.getAttribute('poster'))
        : null;
    const ogImage = extractOgImage();

    if (sourceType === 'youtube') {
      const domTitle = extractText(
        'h1.ytd-watch-metadata yt-formatted-string, #title h1 yt-formatted-string',
      );
      const domChannel = extractText('#owner #channel-name a, ytd-channel-name a');
      const title = msTitle || domTitle || cleanPageTitle(document.title, sourceType);
      const artist = msArtist || domChannel || 'YouTube';
      let thumbnailUrl = msArtwork;
      if (!thumbnailUrl) {
        const videoId = extractYouTubeVideoId();
        if (videoId) {
          thumbnailUrl = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
        }
      }
      return { title, artist, thumbnailUrl: thumbnailUrl || posterUrl || ogImage };
    }

    if (isInstaReelRoute() && media) {
      return extractInstagramReelMetadata(media);
    }

    if (sourceType === 'ytmusic') {
      const domTitle = extractText('ytmusic-player-bar .title');
      const domArtist = extractText('ytmusic-player-bar .byline');
      const imgEl = document.querySelector('ytmusic-player-bar img.image');
      const domThumb = imgEl ? resolveHttpUrl(imgEl.getAttribute('src')) : null;
      const title = msTitle || domTitle || cleanPageTitle(document.title, sourceType);
      const artist = msArtist || domArtist || 'YT Music';
      return { title, artist, thumbnailUrl: msArtwork || domThumb || posterUrl || ogImage };
    }

    return {
      title: msTitle || cleanPageTitle(document.title, sourceType),
      artist: msArtist || sourceLabel,
      thumbnailUrl: msArtwork || posterUrl || ogImage,
    };
  }

  function buildSnapshot() {
    if (isSpotifyWebHost()) {
      return IS_TOP_FRAME ? buildSpotifyWebSnapshot() : null;
    }
    if (getInstagramRouteKind() === 'blocked_feed' || isNonMediaWatchExit()) {
      return null;
    }
    const media = pickPrimaryMedia();
    const { sourceType, sourceLabel } = classifyHost(window.location.href);
    const meta =
      IS_TOP_FRAME &&
      navigator.mediaSession &&
      navigator.mediaSession.metadata &&
      isDedicatedPlayerPage(sourceType)
        ? navigator.mediaSession.metadata
        : null;

    if (!media && !meta) {
      return null;
    }

    const { title, artist, thumbnailUrl } = extractMetadata(sourceType, sourceLabel, meta, media);

    // Child iframes often lack a meaningful title; allow fallback merge in background.js
    if (!title && IS_TOP_FRAME) return null;

    const isPlaying = media
      ? !media.paused && !media.ended
      : Boolean(navigator.mediaSession && navigator.mediaSession.playbackState === 'playing');

    const rawDur = media ? media.duration : 0;
    const positionSec =
      media && Number.isFinite(media.currentTime) && media.currentTime >= 0
        ? Math.round(media.currentTime * 100) / 100
        : 0;
    const liveInfo = detectLiveState(media, sourceType);
    const shortForm = isShortFormRoute();
    const likeInfo = findLikeControl(sourceType, shortForm, media);
    const durationSec = liveInfo.isLive
      ? liveInfo.liveEdgeSec
      : Number.isFinite(rawDur) && rawDur > 0
        ? Math.round(rawDur * 100) / 100
        : 0;
    const canSeek = liveInfo.isLive
      ? Boolean(media && media.seekable && media.seekable.length > 0 && liveInfo.liveEdgeSec > 0)
      : Boolean(media && durationSec > 0);

    return {
      sourceType,
      sourceLabel,
      title: title || sourceLabel,
      artist: artist || sourceLabel,
      status: isPlaying ? 'playing' : 'paused',
      positionSec,
      durationSec,
      lastUpdatedMs: Date.now(),
      thumbnailUrl: thumbnailUrl || null,
      tabIconUrl: IS_TOP_FRAME ? extractPageFaviconUrl() : null,
      canNext: true,
      canPrev: true,
      canSeek,
      isLive: liveInfo.isLive,
      isAtLiveEdge: liveInfo.isAtLiveEdge,
      liveEdgeSec: liveInfo.liveEdgeSec,
      isShortForm: shortForm,
      canLike: likeInfo.canLike,
      isLiked: likeInfo.isLiked,
      isMuted: Boolean(media && media.muted),
      userInitiated: Boolean(media && confirmedIntentElements.has(media)),
    };
  }

  function sendMessageSafe(payload) {
    try {
      chrome.runtime.sendMessage(payload, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // Extension context may be invalidated during reload
    }
  }

  function ensureObservers() {
    if (!IS_TOP_FRAME) return;
    if (!titleObserver) {
      const titleEl = document.querySelector('title');
      if (titleEl) {
        titleObserver = new MutationObserver(() => scheduleEmit());
        titleObserver.observe(titleEl, {
          childList: true,
          characterData: true,
          subtree: true,
        });
      }
    }
    if (!playerBarObserver) {
      const barTitle = document.querySelector(
        'ytmusic-player-bar .title, h1.ytd-watch-metadata yt-formatted-string',
      );
      if (barTitle) {
        playerBarObserver = new MutationObserver(() => scheduleEmit());
        playerBarObserver.observe(barTitle, {
          childList: true,
          characterData: true,
          subtree: true,
        });
      }
    }
    if (isSpotifyWebHost() && !spotifyObserver) {
      const widget = document.querySelector('[data-testid="now-playing-widget"], [data-testid="now-playing-bar"], footer');
      if (widget) {
        spotifyObserver = new MutationObserver(() => scheduleEmit());
        spotifyObserver.observe(widget, {
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['aria-label', 'aria-checked', 'src'],
          subtree: true,
        });
      }
    }
  }

  function syncTimers(hasMedia, isPlaying) {
    if (isPlaying) {
      if (!heartbeatTimer) {
        heartbeatTimer = setInterval(() => emitState(true), HEARTBEAT_MS);
      }
    } else if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }

    if (hasMedia) {
      if (unboundScanTimer) {
        clearInterval(unboundScanTimer);
        unboundScanTimer = null;
      }
    } else if (!unboundScanTimer) {
      // Lightweight fallback scan ONLY while no media element is bound on this frame
      unboundScanTimer = setInterval(() => {
        if (isSpotifyWebHost()) {
          if (IS_TOP_FRAME && buildSpotifyWebSnapshot()) {
            emitState(false);
          }
          return;
        }
        if (pickPrimaryMedia()) {
          emitState(false);
        }
      }, UNBOUND_SCAN_MS);
    }
  }

  function emitState(isHeartbeat = false) {
    if (getInstagramRouteKind() === 'blocked_feed') {
      syncTimers(false, false);
      if (hasEmittedActive) {
        if (clearTimer) {
          clearTimeout(clearTimer);
          clearTimer = null;
        }
        hasEmittedActive = false;
        lastSignature = '';
        sendMessageSafe({ type: 'frame-media-gone', isTopFrame: IS_TOP_FRAME });
      }
      return;
    }
    ensureObservers();
    const snap = buildSnapshot();
    if (!snap) {
      syncTimers(false, false);
      if (isNonMediaWatchExit() && hasEmittedActive) {
        if (clearTimer) {
          clearTimeout(clearTimer);
          clearTimer = null;
        }
        hasEmittedActive = false;
        lastSignature = '';
        sendMessageSafe({ type: 'frame-media-gone', isTopFrame: IS_TOP_FRAME });
        return;
      }
      if (hasEmittedActive && !clearTimer) {
        clearTimer = setTimeout(() => {
          clearTimer = null;
          if (!buildSnapshot() && hasEmittedActive) {
            hasEmittedActive = false;
            lastSignature = '';
            sendMessageSafe({ type: 'frame-media-clear', isTopFrame: IS_TOP_FRAME });
          }
        }, 1500);
      }
      return;
    }

    if (clearTimer) {
      clearTimeout(clearTimer);
      clearTimer = null;
    }

    syncTimers(true, snap.status === 'playing');
    const likeLog = `media-like site=${snap.sourceLabel} button=${snap.canLike}`;
    if (IS_TOP_FRAME && likeLog !== lastLikeLog) {
      lastLikeLog = likeLog;
      sendMessageSafe({ type: 'insta-passive-log', line: likeLog });
    }
    const sig = `${snap.sourceType}|${snap.title}|${snap.artist}|${snap.status}|${snap.durationSec}|${snap.isLive ? 1 : 0}|${snap.isAtLiveEdge ? 1 : 0}|${snap.isShortForm ? 1 : 0}|${snap.canLike ? 1 : 0}|${snap.isLiked ? 1 : 0}|${snap.isMuted ? 1 : 0}|${snap.thumbnailUrl || ''}|${Math.floor(snap.positionSec / (isHeartbeat ? 1 : 0.25))}`;
    if (!isHeartbeat && sig === lastSignature) return;

    hasEmittedActive = true;
    lastSignature = sig;
    sendMessageSafe({
      type: 'frame-media-update',
      isTopFrame: IS_TOP_FRAME,
      session: snap,
    });
  }

  function scheduleEmit() {
    if (getInstagramRouteKind() === 'blocked_feed') {
      if (hasEmittedActive) {
        emitState(false);
      }
      return;
    }
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      emitState(false);
    }, 120);
  }

  function isVisibleAndEnabled(el) {
    if (!el || el.disabled) return false;
    if (el.getAttribute && el.getAttribute('aria-disabled') === 'true') return false;
    try {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    } catch {
      // ignore
    }
    return el.offsetParent !== null || el.getClientRects().length > 0;
  }

  function clickIfAvailable(root, selectors) {
    const el = queryDeepFirst(root, selectors);
    if (isVisibleAndEnabled(el)) {
      try {
        el.click();
        return true;
      } catch {
        // ignore click failure
      }
    }
    return false;
  }

  function dispatchShiftKey(key, code) {
    const target = document.querySelector('.html5-video-player') || document.body;
    if (!target) return false;
    try {
      target.dispatchEvent(
        new KeyboardEvent('keydown', {
          key,
          code,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      return true;
    } catch {
      return false;
    }
  }

  function tryClickSiteEpisodeControl(action) {
    const selectors =
      action === 'next'
        ? ['a[rel="next"]', 'button[aria-label*="Next" i]', 'a[title*="Next" i]']
        : ['a[rel="prev"]', 'button[aria-label*="Previous" i]', 'a[title*="Previous" i]'];
    return clickIfAvailable(document, selectors);
  }

  function executeCommand(action, seekSec, reply) {
    let replied = false;
    const done = (result) => {
      if (replied) return;
      replied = true;
      if (typeof reply === 'function') reply(result);
    };

    if (isSpotifyWebHost()) {
      if (!IS_TOP_FRAME) {
        done({ ok: false });
        return;
      }
      executeSpotifyWebCommand(action, seekSec, done);
      return;
    }

    const media = pickPrimaryMedia();
    const { sourceType } = classifyHost(window.location.href);

    switch (action) {
      case 'toggle':
      case 'play': {
        if (!media || media.readyState === 0) {
          done({ ok: false, needsWake: true });
          return;
        }
        const shouldPlay = action === 'play' || media.paused || media.ended;
        if (!shouldPlay) {
          media.pause();
          scheduleEmit();
          done({ ok: true });
          return;
        }
        let playPromise;
        try {
          playPromise = media.play();
        } catch {
          done({ ok: false, needsWake: true });
          return;
        }
        if (playPromise && typeof playPromise.catch === 'function') {
          playPromise.catch(() => done({ ok: false, needsWake: true }));
        }
        // Buffer/stall verification: if still paused after 450ms, signal background wake reload
        setTimeout(() => {
          if (media.paused || media.ended) {
            done({ ok: false, needsWake: true });
          } else {
            emitState(false);
            done({ ok: true });
          }
        }, 450);
        return;
      }
      case 'pause':
        if (media && !media.paused) {
          media.pause();
          scheduleEmit();
        }
        done({ ok: true });
        return;
      case 'seek':
        if (media && typeof seekSec === 'number' && Number.isFinite(seekSec)) {
          let max = seekSec;
          if (media.seekable && media.seekable.length > 0) {
            const end = media.seekable.end(media.seekable.length - 1);
            if (Number.isFinite(end) && end > 0) max = end;
          } else if (Number.isFinite(media.duration) && media.duration > 0) {
            max = media.duration;
          }
          media.currentTime = Math.min(max, Math.max(0, seekSec));
          lastSignature = '';
          emitState(true);
        }
        done({ ok: true });
        return;
      case 'jump-to-live': {
        if (sourceType === 'youtube') {
          // On YouTube, ONLY click YouTube's own Live badge — never manually seek currentTime
          // (manual seeks to seekable.end trigger end cards / auto-advance to next video).
          const badge = queryDeepFirst(document, ['button.ytp-live-badge', '.ytp-live-badge']);
          if (badge) {
            const alreadyLive =
              Boolean(badge.disabled) ||
              badge.hasAttribute('disabled') ||
              badge.getAttribute('aria-disabled') === 'true';
            if (!alreadyLive) {
              try {
                badge.click();
              } catch {
                // ignore
              }
            }
          }
          if (media && media.paused) {
            try {
              const p = media.play();
              if (p && typeof p.catch === 'function') p.catch(() => {});
            } catch {
              // ignore autoplay rejection
            }
          }
        } else if (media) {
          // Non-YouTube live streams (Twitch, Kick, generic HLS): keep a 4s safety buffer from ended.
          try {
            if (media.seekable && media.seekable.length > 0) {
              const liveEnd = media.seekable.end(media.seekable.length - 1);
              if (Number.isFinite(liveEnd) && liveEnd > 0) {
                media.currentTime = Math.max(0, liveEnd - 4.0);
              }
            }
          } catch {
            // ignore seek failure
          }
          if (media.paused) {
            try {
              const p = media.play();
              if (p && typeof p.catch === 'function') p.catch(() => {});
            } catch {
              // ignore autoplay rejection
            }
          }
        }
        lastSignature = '';
        emitState(true);
        setTimeout(() => {
          lastSignature = '';
          emitState(true);
        }, 220);
        done({ ok: true });
        return;
      }
      case 'toggle-like': {
        const prevLike = findLikeControl(sourceType, isShortFormRoute(), media);
        if (prevLike.button) {
          const prevLiked = Boolean(prevLike.isLiked);
          const target = prevLike.button;
          try {
            target.click();
          } catch {
            done({ ok: false });
            return;
          }
          // If native click didn't flip DOM state within 120ms, dispatch full pointer/mouse sequence.
          setTimeout(() => {
            const check = findLikeControl(sourceType, isShortFormRoute(), media);
            if (check.button && Boolean(check.isLiked) === prevLiked) {
              const btn = check.button;
              const evtOpts = { bubbles: true, cancelable: true, view: window };
              try {
                btn.dispatchEvent(new PointerEvent('pointerdown', evtOpts));
                btn.dispatchEvent(new MouseEvent('mousedown', evtOpts));
                btn.dispatchEvent(new PointerEvent('pointerup', evtOpts));
                btn.dispatchEvent(new MouseEvent('mouseup', evtOpts));
                btn.dispatchEvent(new MouseEvent('click', evtOpts));
              } catch {
                // ignore synthetic event error
              }
            }
          }, 120);
          setTimeout(() => {
            lastSignature = '';
            emitState(true);
          }, 220);
          done({ ok: true, isLiked: !prevLiked });
          return;
        }
        done({ ok: false });
        return;
      }
      case 'next': {
        if (isShortFormRoute()) {
          let ok = false;
          if (sourceType === 'youtube') {
            ok =
              clickIfAvailable(document, ['#navigation-button-down button']) ||
              dispatchArrowKey('ArrowDown');
          } else if (isInstagramHost()) {
            const container = findScrollableReelContainer(media);
            const beforeTop = container ? container.scrollTop : window.scrollY;
            if (container) {
              container.scrollBy({ top: window.innerHeight, behavior: 'smooth' });
              ok = true;
            } else {
              window.scrollBy({ top: window.innerHeight, behavior: 'smooth' });
              ok = true;
            }
            setTimeout(() => {
              const afterTop = container ? container.scrollTop : window.scrollY;
              if (Math.abs(afterTop - beforeTop) < 8) {
                dispatchArrowKey('ArrowDown');
              }
            }, 90);
          }
          setTimeout(() => {
            lastSignature = '';
            emitState(true);
          }, 400);
          done({ ok });
          return;
        }
        if (sourceType === 'youtube') {
          const ok =
            clickIfAvailable(document, ['a.ytp-next-button', 'button.ytp-next-button']) ||
            dispatchShiftKey('N', 'KeyN');
          if (ok) {
            setTimeout(() => emitState(false), 150);
            setTimeout(() => emitState(false), 600);
          }
          done({ ok });
          return;
        }
        if (sourceType === 'ytmusic') {
          const bar = document.querySelector('ytmusic-player-bar') || document;
          const ok = clickIfAvailable(bar, [
            'tp-yt-paper-icon-button.next-button',
            '.next-button button',
            'button[aria-label*="Next" i]',
          ]);
          if (ok) {
            setTimeout(() => emitState(false), 150);
            setTimeout(() => emitState(false), 600);
          }
          done({ ok });
          return;
        }
        if (sourceType === 'spotify') {
          const ok = clickIfAvailable(document, [
            'button[data-testid="control-button-skip-forward"]',
          ]);
          if (ok) setTimeout(() => emitState(false), 350);
          done({ ok });
          return;
        }
        if (tryClickSiteEpisodeControl('next')) {
          setTimeout(() => emitState(false), 350);
          done({ ok: true });
          return;
        }
        if (media) {
          const dur =
            Number.isFinite(media.duration) && media.duration > 0 ? media.duration : Infinity;
          media.currentTime = Math.min(dur, Math.max(0, media.currentTime + 10));
          emitState(true);
          done({ ok: true });
          return;
        }
        done({ ok: false });
        return;
      }
      case 'previous': {
        if (isShortFormRoute()) {
          let ok = false;
          if (sourceType === 'youtube') {
            ok =
              clickIfAvailable(document, ['#navigation-button-up button']) ||
              dispatchArrowKey('ArrowUp');
          } else if (isInstagramHost()) {
            const container = findScrollableReelContainer(media);
            const beforeTop = container ? container.scrollTop : window.scrollY;
            if (container) {
              container.scrollBy({ top: -window.innerHeight, behavior: 'smooth' });
              ok = true;
            } else {
              window.scrollBy({ top: -window.innerHeight, behavior: 'smooth' });
              ok = true;
            }
            setTimeout(() => {
              const afterTop = container ? container.scrollTop : window.scrollY;
              if (Math.abs(afterTop - beforeTop) < 8) {
                dispatchArrowKey('ArrowUp');
              }
            }, 90);
          }
          setTimeout(() => {
            lastSignature = '';
            emitState(true);
          }, 400);
          done({ ok });
          return;
        }
        if (sourceType === 'youtube') {
          if (media && media.currentTime > 3) {
            media.currentTime = 0;
            emitState(true);
            done({ ok: true });
            return;
          }
          const clicked = clickIfAvailable(document, [
            'a.ytp-prev-button',
            'button.ytp-prev-button',
          ]);
          if (!clicked) {
            const dispatched = dispatchShiftKey('P', 'KeyP');
            if (!dispatched && window.location.pathname.startsWith('/watch')) {
              window.history.back();
            }
          }
          setTimeout(() => emitState(false), 150);
          setTimeout(() => emitState(false), 600);
          done({ ok: true });
          return;
        }
        if (sourceType === 'ytmusic') {
          if (media && media.currentTime > 4) {
            media.currentTime = 0;
            emitState(true);
            done({ ok: true });
            return;
          }
          const bar = document.querySelector('ytmusic-player-bar') || document;
          const ok = clickIfAvailable(bar, [
            'tp-yt-paper-icon-button.previous-button',
            '.previous-button button',
            'button[aria-label*="Previous" i]',
          ]);
          if (ok) {
            setTimeout(() => emitState(false), 150);
            setTimeout(() => emitState(false), 600);
          }
          done({ ok });
          return;
        }
        if (sourceType === 'spotify') {
          const ok = clickIfAvailable(document, [
            'button[data-testid="control-button-skip-back"]',
          ]);
          if (ok) setTimeout(() => emitState(false), 350);
          done({ ok });
          return;
        }
        if (tryClickSiteEpisodeControl('previous')) {
          setTimeout(() => emitState(false), 350);
          done({ ok: true });
          return;
        }
        if (media) {
          const dur =
            Number.isFinite(media.duration) && media.duration > 0
              ? media.duration
              : media.currentTime + 10;
          media.currentTime = Math.max(0, Math.min(dur, media.currentTime - 10));
          emitState(true);
          done({ ok: true });
          return;
        }
        done({ ok: false });
        return;
      }
      default:
        done({ ok: false });
    }
  }

  window.__islandMediaBridgeEmit = emitState;

  // Track ONLY intentional user gestures (never scroll, wheel, or mousemove).
  for (const gestureEvt of ['pointerdown', 'click', 'keydown']) {
    document.addEventListener(
      gestureEvt,
      (event) => {
        const ts = Date.now();
        lastIntentGestureMs = ts;
        lastIntentTarget = {
          el: event && event.target ? event.target : null,
          x: typeof event?.clientX === 'number' ? event.clientX : -1,
          y: typeof event?.clientY === 'number' ? event.clientY : -1,
          ts,
        };
      },
      { capture: true, passive: true },
    );
  }

  // Capture-phase listeners catch dynamically injected players (bypassed on Spotify Web Widevine player).
  // On open.spotify.com, run a completely independent 1000ms DOM/mediaSession poller.
  if (isSpotifyWebHost()) {
    if (IS_TOP_FRAME) {
      const scanSpotifyWeb = () => emitState(true);
      setInterval(scanSpotifyWeb, 1000);
      document.addEventListener('click', () => setTimeout(scanSpotifyWeb, 180), {
        capture: true,
        passive: true,
      });
    }
  } else {
    for (const evt of MEDIA_EVENTS) {
      document.addEventListener(evt, () => scheduleEmit(), { capture: true, passive: true });
    }
  }

  // Fast SPA route tracking (pushState, replaceState, popstate, yt-navigate-finish + 500ms fallback).
  if (IS_TOP_FRAME) {
    const checkRouteTransition = () => {
      if (window.location.href === lastObservedHref) return;
      lastObservedHref = window.location.href;
      if (isNonMediaWatchExit() && hasEmittedActive) {
        if (clearTimer) {
          clearTimeout(clearTimer);
          clearTimer = null;
        }
        hasEmittedActive = false;
        lastSignature = '';
        sendMessageSafe({ type: 'frame-media-gone', isTopFrame: true });
        return;
      }
      lastSignature = '';
      scheduleEmit();
    };
    const origPushState = window.history.pushState;
    if (typeof origPushState === 'function') {
      window.history.pushState = function pushState() {
        const res = origPushState.apply(this, arguments);
        setTimeout(checkRouteTransition, 40);
        return res;
      };
    }
    const origReplaceState = window.history.replaceState;
    if (typeof origReplaceState === 'function') {
      window.history.replaceState = function replaceState() {
        const res = origReplaceState.apply(this, arguments);
        setTimeout(checkRouteTransition, 40);
        return res;
      };
    }
    window.addEventListener('yt-navigate-finish', () => {
      setTimeout(() => {
        checkRouteTransition();
        emitState(false);
      }, 220);
    });
    window.addEventListener('popstate', () => setTimeout(checkRouteTransition, 60));
    setInterval(checkRouteTransition, 500);
  }

  window.addEventListener('pagehide', (event) => {
    syncTimers(false, false);
    if (unboundScanTimer) {
      clearInterval(unboundScanTimer);
      unboundScanTimer = null;
    }
    if (clearTimer) {
      clearTimeout(clearTimer);
      clearTimer = null;
    }
    if (event && event.persisted) return;
    if (hasEmittedActive) {
      hasEmittedActive = false;
      sendMessageSafe({ type: 'frame-media-clear', isTopFrame: IS_TOP_FRAME });
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'media-command') {
      executeCommand(msg.action, msg.seekSec, sendResponse);
      return true;
    }
    if (msg.type === 'media-request-snapshot') {
      lastSignature = '';
      emitState(false);
      if (isSpotifyWebHost()) {
        sendResponse({ ok: true, hasMedia: IS_TOP_FRAME && Boolean(buildSpotifyWebSnapshot()) });
        return;
      }
      const media = pickPrimaryMedia();
      sendResponse({ ok: true, hasMedia: Boolean(media && media.readyState >= 1) });
      return;
    }
    if (msg.type === 'request-top-meta' && IS_TOP_FRAME) {
      const { sourceType, sourceLabel } = classifyHost(window.location.href);
      sendResponse({
        title: cleanPageTitle(document.title, sourceType),
        sourceType,
        sourceLabel,
        thumbnailUrl: extractOgImage(),
        tabIconUrl: extractPageFaviconUrl(),
      });
      return;
    }
    if (msg.type === 'try-site-episode-nav' && IS_TOP_FRAME) {
      const handled = tryClickSiteEpisodeControl(msg.action);
      sendResponse({ handled });
    }
  });

  emitState(false);
})();
