import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, Copy, MagnifyingGlass, Microphone, X } from '@phosphor-icons/react';
import { useFileThumb } from '@renderer/utils/fileThumbs';
import { lastFolder, markMatches, whenChanged } from '@renderer/utils/foundFile';
import { formatBytes } from '@renderer/utils/time';
import type { FoundFile } from '@shared/types';
import { copyFoundFile, openFoundFile, searchFiles, showFoundFile, tellVoiceFiles } from '../../tauriBridge';
import { FilePreview } from './FilePreview';

/** Also in the classes of the panel below. */
export const SEARCH_SIZE = { w: 664, h: 384 };

/** While Rust still goes through the drives, the same search can find more a moment later. */
const ASK_AGAIN_MS = 600;
const NOTE_MS = 1500;

interface RowProps {
  id: string;
  file: FoundFile;
  query: string;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
}

function Row({ id, file, query, selected, onSelect, onOpen }: RowProps) {
  const thumb = useFileThumb(file);
  const row = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    if (selected) row.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  return (
    <li
      ref={row}
      id={id}
      role="option"
      aria-selected={selected}
      title={file.path}
      // The typing goes on after a click.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onSelect}
      onDoubleClick={onOpen}
      className={`flex h-11 cursor-pointer items-center gap-2.5 rounded-[13px] px-2.5 transition-colors ${
        selected ? 'bg-white/[0.1]' : 'hover:bg-white/[0.05]'
      }`}
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center">
        {thumb && (
          <img
            src={thumb[0]}
            alt=""
            draggable={false}
            className={thumb[1] ? 'h-8 w-8 rounded-[8px] object-cover ring-1 ring-white/15' : 'h-7 w-7 object-contain'}
          />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium leading-[17px] text-white/80">
          {markMatches(file.name, query).map((piece, i) =>
            i % 2 ? (
              <mark key={i} className="bg-transparent font-bold text-white">
                {piece}
              </mark>
            ) : (
              piece
            ),
          )}
        </span>
        <span className="block truncate text-[11px] leading-[15px] text-white/55">{lastFolder(file)}</span>
      </span>
    </li>
  );
}

interface SearchPanelProps {
  /** What to look for from the start. */
  words: string;
  /** Voice mode goes on meanwhile. */
  listening: boolean;
  now: number;
  /** Back to the tabs. */
  onClose: () => void;
  /** A file was opened, so the island is in the way now. */
  onDone: () => void;
  onInputFocusChange: (focused: boolean) => void;
}

export function SearchPanel({ words, listening, now, onClose, onDone, onInputFocusChange }: SearchPanelProps) {
  const [query, setQuery] = useState(words);
  /** The files, and the words they were found with. */
  const [results, setResults] = useState<{ query: string; files: FoundFile[]; listing: boolean } | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; good: boolean } | null>(null);
  const field = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => field.current?.focus(), 60);
    return () => {
      clearTimeout(timer);
      onInputFocusChange(false);
    };
    // Only when the search opens and closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let wanted = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      const next = await searchFiles(query).catch(() => ({ files: [], listing: false }));
      if (!wanted) return;
      setResults({ query, ...next });
      if (next.listing) timer = setTimeout(() => void ask(), ASK_AGAIN_MS);
    };
    void ask();
    return () => {
      wanted = false;
      clearTimeout(timer);
    };
  }, [query]);

  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), NOTE_MS);
    return () => clearTimeout(timer);
  }, [note]);

  const files = results?.files ?? [];
  const at = Math.max(0, files.findIndex((f) => f.path === selectedPath));
  const file: FoundFile | undefined = files[at];

  useEffect(() => {
    if (results) tellVoiceFiles(results.files.map((f) => f.path), at);
  }, [results, at]);

  const select = (path: string | null) => {
    setSelectedPath(path);
    setNote(null);
  };
  const type = (text: string) => {
    setQuery(text);
    select(null);
  };

  const run = async (work: (path: string) => Promise<boolean>, target: FoundFile, failed: string) => {
    if (await work(target.path).catch(() => false)) onDone();
    else setNote({ text: failed, good: false });
  };
  const open = (target: FoundFile) => void run(openFoundFile, target, 'Could not open it');
  const copy = async (target: FoundFile) => {
    const good = await copyFoundFile(target.path).catch(() => false);
    setNote({ text: good ? 'Copied. Paste it anywhere' : 'Could not copy it', good });
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (query) type('');
      else onClose();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = files[at + (e.key === 'ArrowDown' ? 1 : -1)];
      if (next) select(next.path);
    } else if (e.key === 'Enter' && e.target === field.current) {
      e.preventDefault();
      // Not the best match of the letters before.
      if (file && results?.query === query) open(file);
    }
  };

  const typed = Boolean(results?.query.trim());
  const round =
    'flex shrink-0 cursor-pointer items-center justify-center rounded-full border-0 text-white/75 transition-colors hover:text-white';

  return (
    <div
      role="dialog"
      aria-label="Search files"
      onKeyDown={handleKeyDown}
      className="flex h-[384px] w-[664px] flex-col gap-2.5 p-3 long:h-[212px]"
    >
      <div className="flex h-[42px] shrink-0 items-center gap-2.5 rounded-full long:h-[38px] bg-[#1A1A1E] pl-3.5 pr-1.5">
        {listening ? (
          <Microphone size={18} weight="fill" className="shrink-0 text-[#0A84FF]" aria-label="Voice mode is on" />
        ) : (
          <MagnifyingGlass size={18} weight="bold" className="shrink-0" aria-hidden="true" />
        )}
        <input
          ref={field}
          type="text"
          role="combobox"
          aria-expanded={files.length > 0}
          aria-controls="found-files"
          aria-activedescendant={file ? `found-${at}` : undefined}
          aria-label="Find a file or folder"
          placeholder="Find a file or folder"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => type(e.target.value)}
          onFocus={() => onInputFocusChange(true)}
          onBlur={() => onInputFocusChange(false)}
          className="min-w-0 flex-1 border-0 bg-transparent p-0 text-[16px] font-medium tracking-[-0.01em] text-white/95 caret-[#0A84FF] outline-none placeholder:text-white/55 focus-visible:outline-none"
        />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close search"
          title="Close search"
          className={`${round} h-[30px] w-[30px] bg-transparent hover:bg-white/[0.1]`}
        >
          <X size={14} weight="bold" aria-hidden="true" />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 gap-2.5">
        <div className="flex w-[276px] shrink-0 flex-col long:w-[262px]">
          <p className="m-0 shrink-0 px-2.5 pb-1.5 pt-0.5 text-[11.5px] text-white/55 long:sr-only" role="status">
            {results?.listing
              ? 'Still going through your files…'
              : file
                ? typed
                  ? 'Best match first'
                  : 'Newest files'
                : ' '}
          </p>
          <ul
            id="found-files"
            role="listbox"
            aria-label="Files and folders"
            className="island-scroll m-0 min-h-0 flex-1 list-none overflow-y-auto p-0"
          >
            {files.map((f, i) => (
              <Row
                key={f.path}
                id={`found-${i}`}
                file={f}
                query={results?.query ?? ''}
                selected={i === at}
                onSelect={() => select(f.path)}
                onOpen={() => open(f)}
              />
            ))}
          </ul>
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-2.5 rounded-[20px] bg-[#0E0E11] p-2.5 long:flex-row long:gap-3.5">
          {file ? (
            <>
              <div data-preview className="min-h-0 flex-1 overflow-hidden rounded-[13px] bg-[#1A1A1E] long:w-[156px] long:flex-none">
                <FilePreview file={file} />
              </div>
              <div className="contents long:flex long:min-w-0 long:flex-1 long:flex-col long:justify-between">
                <div className="px-1 long:px-0">
                  <p className="m-0 truncate text-[14px] font-semibold leading-[18px] tracking-[-0.015em]">
                    {file.name}
                  </p>
                  <p
                    role="status"
                    className={`m-0 mt-0.5 truncate text-[12px] leading-[16px] first-letter:uppercase long:line-clamp-2 long:whitespace-normal ${
                      note ? (note.good ? 'font-medium text-[#30D158]' : 'font-medium text-[#FF9F0A]') : 'text-white/60'
                    }`}
                  >
                    {note?.text ??
                      [
                        file.dir ? null : formatBytes(file.size),
                        `changed ${whenChanged(file.changedAt, now)}`,
                        `in ${file.folder.replace(/\\$/, '').replaceAll('\\', ' › ') || 'your folder'}`,
                      ]
                        .filter(Boolean)
                        .join(', ')}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5 long:flex-wrap">
                  <button
                    type="button"
                    onClick={() => open(file)}
                    className="h-[34px] flex-1 long:h-[30px] long:basis-full cursor-pointer rounded-full border-0 bg-[#0071E3] text-[13px] font-semibold text-white transition-colors hover:bg-[#0A84FF]"
                  >
                    Open
                  </button>
                  <button
                    type="button"
                    onClick={() => void run(showFoundFile, file, 'Could not show it')}
                    className="h-[34px] flex-[1.4] long:h-7 cursor-pointer rounded-full border-0 bg-white/[0.1] text-[13px] font-medium text-white/95 transition-colors hover:bg-white/[0.16]"
                  >
                    Show in folder
                  </button>
                  <button
                    type="button"
                    onClick={() => void copy(file)}
                    aria-label="Copy the file"
                    title="Copy the file"
                    className={`${round} h-[34px] w-[34px] long:h-7 long:w-7 bg-white/[0.1] hover:bg-white/[0.16]`}
                  >
                    {note?.good ? (
                      <Check size={16} weight="bold" className="text-[#30D158]" aria-hidden="true" />
                    ) : (
                      <Copy size={16} weight="bold" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>
            </>
          ) : (
            results && (
              <p className="m-auto max-w-[230px] text-center text-[12.5px] leading-[18px] text-white/60">
                {!typed
                  ? 'Type any part of a name. Words can be in any order.'
                  : results.listing
                    ? 'Nothing yet. WindAI is still reading the names of your files.'
                    : 'No file or folder has that name. Try fewer letters.'}
              </p>
            )
          )}
        </div>
      </div>
    </div>
  );
}
