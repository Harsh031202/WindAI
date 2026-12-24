const MAX_CACHE_ENTRIES = 16;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 4500;

const lruCache = new Map<string, string>();

function setCached(url: string, dataUrl: string): void {
  if (lruCache.has(url)) {
    lruCache.delete(url);
  }
  lruCache.set(url, dataUrl);
  if (lruCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = lruCache.keys().next().value;
    if (oldestKey !== undefined) {
      lruCache.delete(oldestKey);
    }
  }
}

export async function fetchThumbnailDataUrl(rawUrl: string): Promise<string | null> {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  const url = rawUrl.trim();

  if (url.startsWith('data:image/')) {
    return url;
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const cached = lruCache.get(url);
  if (cached) {
    // Refresh LRU recency
    lruCache.delete(url);
    lruCache.set(url, cached);
    return cached;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'image/webp,image/jpeg,image/png,image/*;q=0.8',
      },
    });
    if (!res.ok) return null;

    const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (contentType && !contentType.startsWith('image/')) return null;

    const arrayBuffer = await res.arrayBuffer();
    if (arrayBuffer.byteLength === 0 || arrayBuffer.byteLength > MAX_IMAGE_BYTES) {
      return null;
    }

    const mime = contentType || 'image/jpeg';
    const dataUrl = `data:${mime};base64,${Buffer.from(arrayBuffer).toString('base64')}`;
    setCached(url, dataUrl);
    return dataUrl;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
