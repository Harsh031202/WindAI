import { useEffect, useState } from 'react';

const DEFAULT_ACCENT = 'rgba(255, 255, 255, 0.75)';
const BACKDROP_WIDTH = 420;
const BACKDROP_HEIGHT = 210;
const ORBITAL_SIZE = 240;
const MAX_RESOLVED_CACHE = 16;

const resolvedThumbCache = new Map<string, string>();

function cacheResolvedThumb(url: string, dataUrl: string): void {
  if (resolvedThumbCache.has(url)) {
    resolvedThumbCache.delete(url);
  }
  resolvedThumbCache.set(url, dataUrl);
  if (resolvedThumbCache.size > MAX_RESOLVED_CACHE) {
    const oldest = resolvedThumbCache.keys().next().value;
    if (oldest !== undefined) resolvedThumbCache.delete(oldest);
  }
}

export function useResolvedThumbnail(thumbnailUrl: string | null | undefined): string | null {
  const [dataUrl, setDataUrl] = useState<string | null>(() => {
    if (!thumbnailUrl) return null;
    if (thumbnailUrl.startsWith('data:image/')) return thumbnailUrl;
    return resolvedThumbCache.get(thumbnailUrl) ?? null;
  });

  useEffect(() => {
    if (!thumbnailUrl) {
      setDataUrl(null);
      return;
    }
    if (thumbnailUrl.startsWith('data:image/')) {
      setDataUrl(thumbnailUrl);
      return;
    }
    if (!thumbnailUrl.startsWith('https://') && !thumbnailUrl.startsWith('http://')) {
      setDataUrl(null);
      return;
    }

    const cached = resolvedThumbCache.get(thumbnailUrl);
    if (cached) {
      setDataUrl(cached);
      return;
    }

    let cancelled = false;
    setDataUrl(null);
    void window.islandAPI.fetchThumbnailDataUrl(thumbnailUrl).then((fetched) => {
      if (cancelled) return;
      if (fetched && fetched.startsWith('data:image/')) {
        cacheResolvedThumb(thumbnailUrl, fetched);
        setDataUrl(fetched);
      } else {
        setDataUrl(null);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [thumbnailUrl]);

  return dataUrl;
}

export interface SoftBackdropResult {
  backdropUrl: string | null;
  orbitalEdgeUrl: string | null;
  sharpThumbUrl: string | null;
  accentColor: string;
}

function buildOrbitalEdgeTexture(r: number, g: number, b: number): string | null {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = ORBITAL_SIZE;
    canvas.height = ORBITAL_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.clearRect(0, 0, ORBITAL_SIZE, ORBITAL_SIZE);
    ctx.filter = 'blur(24px)';

    // Cloud 1: Deep obsidian pocket upper-left
    ctx.fillStyle = 'rgba(0, 0, 0, 0.88)';
    ctx.beginPath();
    ctx.ellipse(68, 72, 74, 58, -0.35, 0, Math.PI * 2);
    ctx.fill();

    // Cloud 2: Restrained dominant-color pool upper-right
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.22)`;
    ctx.beginPath();
    ctx.ellipse(176, 86, 62, 54, 0.4, 0, Math.PI * 2);
    ctx.fill();

    // Cloud 3: Deep obsidian pocket lower-right
    ctx.fillStyle = 'rgba(0, 0, 0, 0.86)';
    ctx.beginPath();
    ctx.ellipse(168, 178, 78, 56, 0.28, 0, Math.PI * 2);
    ctx.fill();

    // Cloud 4: Muted tinted pool lower-left
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.18)`;
    ctx.beginPath();
    ctx.ellipse(62, 166, 58, 50, -0.42, 0, Math.PI * 2);
    ctx.fill();

    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

/**
 * Generates a static pre-blurred 420x210 backdrop, a 240x240 orbital edge blur texture,
 * and extracts a dominant accent color from a 16x16 sample once per thumbnail change.
 * Fetches HTTPS thumbnails via Electron main IPC to satisfy CSP and avoid canvas taint.
 */
export function useSoftBackdrop(thumbnailUrl: string | null | undefined): SoftBackdropResult {
  const resolvedDataUrl = useResolvedThumbnail(thumbnailUrl);
  const [result, setResult] = useState<SoftBackdropResult>({
    backdropUrl: null,
    orbitalEdgeUrl: null,
    sharpThumbUrl: null,
    accentColor: DEFAULT_ACCENT,
  });

  useEffect(() => {
    if (!resolvedDataUrl || !resolvedDataUrl.startsWith('data:image/')) {
      setResult({
        backdropUrl: null,
        orbitalEdgeUrl: null,
        sharpThumbUrl: null,
        accentColor: DEFAULT_ACCENT,
      });
      return;
    }

    let cancelled = false;
    const img = new Image();

    img.onload = () => {
      if (cancelled) return;

      let backdropUrl: string | null = null;
      let accentColor = DEFAULT_ACCENT;
      let accentR = 140;
      let accentG = 140;
      let accentB = 152;

      try {
        const bgCanvas = document.createElement('canvas');
        bgCanvas.width = BACKDROP_WIDTH;
        bgCanvas.height = BACKDROP_HEIGHT;
        const bgCtx = bgCanvas.getContext('2d');
        if (bgCtx && img.naturalWidth > 0 && img.naturalHeight > 0) {
          const bleed = 12;
          const scale = Math.max(
            (BACKDROP_WIDTH + bleed * 2) / img.naturalWidth,
            (BACKDROP_HEIGHT + bleed * 2) / img.naturalHeight,
          );
          const drawW = img.naturalWidth * scale;
          const drawH = img.naturalHeight * scale;
          const drawX = (BACKDROP_WIDTH - drawW) / 2;
          const drawY = (BACKDROP_HEIGHT - drawH) / 2;

          bgCtx.filter = 'blur(4px) saturate(1.06) brightness(0.78)';
          bgCtx.drawImage(img, drawX, drawY, drawW, drawH);

          bgCtx.save();
          bgCtx.globalCompositeOperation = 'destination-in';
          bgCtx.filter = 'blur(9px)';
          bgCtx.fillStyle = '#000000';
          bgCtx.beginPath();
          bgCtx.roundRect(10, 10, BACKDROP_WIDTH - 20, BACKDROP_HEIGHT - 20, 18);
          bgCtx.fill();
          bgCtx.restore();

          backdropUrl = bgCanvas.toDataURL('image/png');
        }
      } catch {
        backdropUrl = null;
      }

      try {
        const sampleCanvas = document.createElement('canvas');
        sampleCanvas.width = 16;
        sampleCanvas.height = 16;
        const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
        if (sampleCtx) {
          sampleCtx.drawImage(img, 0, 0, 16, 16);
          const { data } = sampleCtx.getImageData(0, 0, 16, 16);

          let bestScore = -1;
          let bestR = 255;
          let bestG = 255;
          let bestB = 255;

          for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] < 128) continue;
            const r = data[i];
            const g = data[i + 1];
            const b = data[i + 2];
            const max = Math.max(r, g, b);
            const min = Math.min(r, g, b);
            const lum = (max + min) / 510;
            const sat = max === 0 ? 0 : (max - min) / max;

            if (lum < 0.14 || lum > 0.94) continue;

            const score = sat * 2.2 + (1 - Math.abs(lum - 0.58)) * 0.6;
            if (score > bestScore) {
              bestScore = score;
              bestR = r;
              bestG = g;
              bestB = b;
            }
          }

          if (bestScore >= 0.35) {
            accentR = bestR;
            accentG = bestG;
            accentB = bestB;
            const maxChannel = Math.max(bestR, bestG, bestB);
            if (maxChannel > 0 && maxChannel < 185) {
              const boost = 185 / maxChannel;
              bestR = Math.min(255, Math.round(bestR * boost));
              bestG = Math.min(255, Math.round(bestG * boost));
              bestB = Math.min(255, Math.round(bestB * boost));
            }
            accentColor = `rgb(${bestR}, ${bestG}, ${bestB})`;
          }
        }
      } catch {
        accentColor = DEFAULT_ACCENT;
      }

      const orbitalEdgeUrl = buildOrbitalEdgeTexture(accentR, accentG, accentB);

      if (!cancelled) {
        setResult({
          backdropUrl,
          orbitalEdgeUrl,
          sharpThumbUrl: resolvedDataUrl,
          accentColor,
        });
      }
    };

    img.onerror = () => {
      if (!cancelled) {
        setResult({
          backdropUrl: null,
          orbitalEdgeUrl: null,
          sharpThumbUrl: null,
          accentColor: DEFAULT_ACCENT,
        });
      }
    };

    img.src = resolvedDataUrl;
    return () => {
      cancelled = true;
    };
  }, [resolvedDataUrl]);

  return result;
}
