import { useEffect, useRef, useState } from 'react';
import { File, FolderSimple, Play } from '@phosphor-icons/react';
import { useFileThumb } from '@renderer/utils/fileThumbs';
import { isVideo } from '@renderer/utils/foundFile';
import type { FilePreview as Preview, FoundFile } from '@shared/types';
import { getFilePreview, getPdfPage } from '../../tauriBridge';

/** Holding an arrow key down runs past files without opening each one. */
const SETTLE_MS = 70;
const MAX_PDF_PAGES = 20;
const MAX_KEPT = 20;

const kept = new Map<string, Preview>();

function usePreview(file: FoundFile): Preview | null {
  const key = `${file.path}|${file.changedAt}`;
  const [loaded, setLoaded] = useState<{ key: string; preview: Preview } | null>(null);
  useEffect(() => {
    if (kept.has(key)) return;
    let wanted = true;
    const timer = setTimeout(() => {
      void getFilePreview(file.path)
        .catch((): Preview => ({ kind: 'nothing' }))
        .then((preview) => {
          kept.set(key, preview);
          if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
          if (wanted) setLoaded({ key, preview });
        });
    }, SETTLE_MS);
    return () => {
      wanted = false;
      clearTimeout(timer);
    };
  }, [file.path, key]);
  return kept.get(key) ?? (loaded?.key === key ? loaded.preview : null);
}

/** Drawn once it is about to be scrolled to. */
function PdfPage({ path, page }: { path: string; page: number }) {
  const box = useRef<HTMLDivElement | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let wanted = true;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        observer.disconnect();
        void getPdfPage(path, page)
          .then((next) => wanted && setSrc(next))
          .catch(() => {});
      },
      { rootMargin: '200px' },
    );
    observer.observe(box.current!);
    return () => {
      wanted = false;
      observer.disconnect();
    };
  }, [page, path]);
  return (
    <div ref={box} className={`bg-white ${src ? '' : 'aspect-[1/1.414]'}`}>
      {src && <img src={src} alt={`Page ${page + 1}`} draggable={false} className="block w-full" />}
    </div>
  );
}

const PAPER =
  'island-scroll h-full overflow-y-auto overflow-x-hidden bg-white text-[#1b1c20] [text-shadow:none]';

export function FilePreview({ file }: { file: FoundFile }) {
  const thumb = useFileThumb(file);
  const preview = usePreview(file);

  switch (preview?.kind) {
    case 'picture':
      return (
        <div className="relative flex h-full items-center justify-center">
          <img
            src={preview.src}
            alt=""
            draggable={false}
            className="max-h-full max-w-full rounded-[4px] object-contain"
          />
          {isVideo(file.name) && (
            <span className="absolute flex h-12 w-12 items-center justify-center rounded-full bg-black/45 text-white">
              <Play size={22} weight="fill" aria-hidden="true" />
            </span>
          )}
        </div>
      );
    case 'pdf':
      return (
        <div className="island-scroll flex h-full flex-col gap-1.5 overflow-y-auto" key={file.path}>
          {Array.from({ length: Math.min(preview.pages, MAX_PDF_PAGES) }, (_, page) => (
            <PdfPage key={page} path={file.path} page={page} />
          ))}
        </div>
      );
    case 'page':
      return (
        <div className={`${PAPER} px-5 py-4 text-[11px] leading-[1.5]`} key={file.path}>
          {preview.blocks.map(({ look, cells }, i) =>
            look === 'row' ? (
              <div key={i} className="-mt-px flex border border-black/20">
                {cells.map((cell, at) => (
                  <span
                    key={at}
                    className="min-w-0 flex-1 whitespace-pre-line break-words border-l border-black/20 px-1.5 py-0.5 first:border-l-0"
                  >
                    {cell}
                  </span>
                ))}
              </div>
            ) : (
              <p
                key={i}
                className={`m-0 whitespace-pre-line break-words ${
                  look === 'heading'
                    ? 'mb-1 mt-2.5 text-[14px] font-bold leading-[1.25] first:mt-0'
                    : look === 'bullet'
                      ? 'relative mb-0.5 pl-3.5 before:absolute before:left-1 before:content-["•"]'
                      : 'mb-1.5'
                }`}
              >
                {cells[0]}
              </p>
            ),
          )}
        </div>
      );
    case 'sheet':
      return (
        <div className={`${PAPER} overflow-x-auto`} key={file.path}>
          <table className="border-collapse text-[10.5px] leading-[1.3]">
            <tbody>
              {preview.rows.map((row, i) => (
                <tr key={i}>
                  {Array.from({ length: Math.max(...preview.rows.map((r) => r.length)) }, (_, at) => (
                    <td
                      key={at}
                      className={`h-[21px] max-w-[150px] truncate border border-black/[0.12] px-1.5 ${
                        i === 0 ? 'font-semibold' : ''
                      }`}
                    >
                      {row[at]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'text':
      return (
        <pre
          key={file.path}
          className="island-scroll m-0 h-full overflow-y-auto whitespace-pre-wrap break-words px-3.5 py-3 font-[Consolas,monospace] text-[11px] leading-[1.45] text-white/90"
        >
          {preview.text}
        </pre>
      );
    case 'list':
      return (
        <ul key={file.path} className="island-scroll m-0 h-full list-none overflow-y-auto px-3.5 py-2.5">
          {preview.names.map(({ name, dir }) => (
            <li key={name} className="flex items-center gap-2 py-[3px] text-[12px] text-white/90">
              {dir ? (
                <FolderSimple size={15} weight="fill" className="shrink-0 text-[#FFCF52]" aria-hidden="true" />
              ) : (
                <File size={15} weight="fill" className="shrink-0 text-white/55" aria-hidden="true" />
              )}
              <span className="truncate">{name}</span>
            </li>
          ))}
          {preview.total > preview.names.length && (
            <li className="py-1 text-[11px] text-white/55">
              and {preview.total - preview.names.length} more
            </li>
          )}
          {preview.total === 0 && <li className="py-1 text-[12px] text-white/55">Nothing in here</li>}
        </ul>
      );
    default:
      return (
        <div className="flex h-full flex-col items-center justify-center gap-3">
          {thumb && <img src={thumb[0]} alt="" draggable={false} className="h-[72px] w-[72px] object-contain" />}
          {preview && (
            <span className="text-[11.5px] text-white/55">
              {file.cloud ? 'In the cloud. Opening it downloads it.' : 'No preview for this kind of file'}
            </span>
          )}
        </div>
      );
  }
}
