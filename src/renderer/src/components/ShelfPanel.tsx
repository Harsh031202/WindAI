import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowUp, Check, LinkSimple, Plus, PushPin, TextAa, Trash } from '@phosphor-icons/react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ISLAND_SPRING } from '@renderer/motion';
import { useShelfStore } from '@renderer/store/shelfStore';
import { formatBytes } from '@renderer/utils/time';
import type { ShelfItem } from '@shared/types';
import {
  addShelfText,
  copyShelfItem,
  getShelf,
  pinShelfItem,
  removeShelfItem,
} from '../../tauriBridge';
import { ShelfTray } from './ShelfTray';

const COPIED_MS = 1500;

const show = (items: ShelfItem[]) => useShelfStore.setState({ items });

function titleOf({ kind, title, text, paths }: ShelfItem): string {
  if (kind === 'files' && paths.length > 1) return `${title} and ${paths.length - 1} more`;
  return title || text;
}

function detailOf({ kind, title, text, paths, size }: ShelfItem): string {
  if (kind === 'text') return 'Text';
  if (kind === 'link') return text.replace(/^https?:\/\/(www\.)?/i, '').split(/[/?#]/)[0];
  const ending = title.includes('.') ? title.split('.').pop() : '';
  const type = paths.length > 1 ? `${paths.length} files` : ending ? ending.toUpperCase() : 'Folder';
  return size > 0 ? `${type} · ${formatBytes(size)}` : type;
}

function Tile({ item, copied }: { item: ShelfItem; copied: boolean }) {
  const { kind, thumb, picture, paths } = item;
  const Icon = kind === 'link' ? LinkSimple : TextAa;
  return (
    <span
      className={`relative h-9 w-9 shrink-0 transition-[filter,opacity] duration-200 ${
        item.missing ? 'opacity-40 grayscale' : ''
      }`}
    >
      {paths.length > 1 && (
        <span className="shelf-tile absolute inset-0.5 origin-bottom-right rotate-[10deg] rounded-[10px] opacity-70" />
      )}
      {thumb && picture ? (
        <img
          src={thumb}
          alt=""
          draggable={false}
          className="relative h-9 w-9 rounded-[10px] object-cover shadow-[0_2px_6px_rgba(0,0,0,0.45)] ring-1 ring-white/15"
        />
      ) : (
        <span className="shelf-tile relative flex h-9 w-9 items-center justify-center rounded-[10px]">
          {thumb ? (
            <img src={thumb} alt="" draggable={false} className="h-[25px] w-[25px] object-contain" />
          ) : (
            kind !== 'files' && <Icon size={17} weight="bold" className="text-white/80" aria-hidden="true" />
          )}
        </span>
      )}
      <AnimatePresence>
        {copied && (
          <motion.span
            initial={{ opacity: 0, scale: 0.6 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.8, transition: { duration: 0.14 } }}
            transition={ISLAND_SPRING}
            className="absolute inset-0 flex items-center justify-center rounded-[10px] bg-[#30D158] text-black/80"
          >
            <Check size={18} weight="bold" aria-hidden="true" />
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  );
}

interface RowProps {
  item: ShelfItem;
  /** What came of the last click on it. */
  copy: 'done' | 'failed' | null;
  onCopy: () => void;
  onPin: () => void;
  onRemove: () => void;
}

function Row({ item, copy, onCopy, onPin, onRemove }: RowProps) {
  const still = useReducedMotion();
  const title = titleOf(item);
  const [detail, color] =
    copy === 'done'
      ? ['Copied', 'text-[#30D158]']
      : copy === 'failed'
        ? [item.missing ? 'Not there any more' : 'Could not copy', 'text-[#FF9F0A]']
        : item.missing
          ? ['Moved or deleted', 'text-[#FF9F0A]']
          : [detailOf(item), 'text-white/45'];

  return (
    <motion.li
      layout="position"
      initial={still ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={still ? { opacity: 0 } : { opacity: 0, x: -16, height: 0, overflow: 'hidden' }}
      transition={{ duration: 0.2, layout: ISLAND_SPRING }}
      className="group relative -mx-2 long:mx-0"
    >
      <button
        type="button"
        onClick={onCopy}
        title={item.kind === 'files' ? item.paths.join('\n') : item.text}
        aria-label={`Copy ${title}`}
        className={`flex w-full cursor-pointer items-center gap-2.5 rounded-[13px] border-0 bg-transparent py-[7px] pl-2 pr-[68px] text-left transition-colors hover:bg-white/[0.06] long:py-1.5 ${
          item.pinned ? 'long:pr-9' : 'long:not-group-hover:not-group-focus-within:pr-2'
        }`}
      >
        <Tile item={item} copied={copy === 'done'} />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 long:line-clamp-1 break-words text-[13px] font-medium leading-[17px] text-white/95">
            {title}
          </span>
          <span className="relative block h-[15px] overflow-hidden text-[11px] font-medium leading-[15px]">
            <AnimatePresence initial={false}>
              <motion.span
                key={detail}
                initial={still ? { opacity: 0 } : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={still ? { opacity: 0 } : { opacity: 0, y: -8 }}
                transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                className={`absolute inset-0 truncate ${color}`}
              >
                {detail}
              </motion.span>
            </AnimatePresence>
          </span>
        </span>
      </button>

      <span className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center">
        {!item.pinned && (
          <motion.button
            type="button"
            onClick={onRemove}
            aria-label={`Remove ${title}`}
            title="Remove"
            whileTap={still ? undefined : { scale: 0.85 }}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/45 opacity-0 transition-[color,background-color,opacity] hover:bg-white/[0.08] hover:text-[#FF453A] focus-visible:opacity-100 group-hover:opacity-100"
          >
            <Trash size={14} weight="bold" aria-hidden="true" />
          </motion.button>
        )}
        <motion.button
          type="button"
          onClick={onPin}
          aria-label={`Pin ${title}`}
          aria-pressed={item.pinned}
          title={item.pinned ? 'Unpin' : 'Pin, so it stays after a restart'}
          whileTap={still ? undefined : { scale: 0.8 }}
          className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent transition-[color,background-color,opacity] hover:bg-white/[0.08] focus-visible:opacity-100 group-hover:opacity-100 ${
            item.pinned ? 'text-white/95' : 'text-white/45 opacity-0 hover:text-white/95'
          }`}
        >
          {/* Leaning when loose, upright once it is stuck in. */}
          <motion.span
            initial={false}
            animate={{ rotate: item.pinned ? 0 : 40, y: item.pinned ? 0 : -1 }}
            transition={still ? { duration: 0 } : { type: 'spring', stiffness: 600, damping: 16 }}
            className="flex"
          >
            <PushPin size={15} weight={item.pinned ? 'fill' : 'bold'} aria-hidden="true" />
          </motion.span>
        </motion.button>
      </span>
    </motion.li>
  );
}

interface ShelfPanelProps {
  active: boolean;
  onInputFocusChange: (focused: boolean) => void;
}

export function ShelfPanel({ active, onInputFocusChange }: ShelfPanelProps) {
  const still = useReducedMotion();
  const items = useShelfStore((s) => s.items);
  const draft = useShelfStore((s) => s.draft);
  const setDraft = (text: string) => useShelfStore.setState({ draft: text });
  const [writing, setWriting] = useState(draft !== '');
  const [copy, setCopy] = useState<{ id: string; result: 'done' | 'failed' } | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const addButton = useRef<HTMLButtonElement | null>(null);

  useEffect(() => () => clearTimeout(copyTimer.current), []);

  // Files can have moved since the tab was last open.
  useEffect(() => {
    if (active) void getShelf().then(show).catch(() => {});
  }, [active]);

  useEffect(() => {
    if (!active || !writing) return;
    const timer = setTimeout(() => field.current?.focus(), 60);
    return () => clearTimeout(timer);
  }, [active, writing]);

  const handleCopy = async (id: string) => {
    const done = await copyShelfItem(id).catch(() => false);
    clearTimeout(copyTimer.current);
    setCopy({ id, result: done ? 'done' : 'failed' });
    copyTimer.current = setTimeout(() => setCopy(null), COPIED_MS);
  };

  const stopWriting = () => {
    setDraft('');
    setWriting(false);
    addButton.current?.focus();
  };

  const save = async () => {
    if (!draft.trim()) return;
    try {
      show(await addShelfText(draft));
      stopWriting();
    } catch {
      // The text stays in the field.
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      stopWriting();
    } else if (e.key === 'Enter' && !e.shiftKey) {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      void save();
    }
  };

  const pinned = items.filter((i) => i.pinned);
  const loose = items.filter((i) => !i.pinned);
  const row = (item: ShelfItem) => (
    <Row
      key={item.id}
      item={item}
      copy={copy?.id === item.id ? copy.result : null}
      onCopy={() => void handleCopy(item.id)}
      onPin={() => void pinShelfItem(item.id, !item.pinned).then(show).catch(() => {})}
      onRemove={() => void removeShelfItem(item.id).then(show).catch(() => {})}
    />
  );
  const heading = (text: string) => (
    <motion.li
      key={text}
      layout="position"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, height: 0 }}
      transition={{ duration: 0.2, layout: ISLAND_SPRING }}
      className="pb-0.5 pt-1.5 text-[11px] font-semibold text-white/45 long:hidden"
    >
      {text}
    </motion.li>
  );

  return (
    <div className="relative flex min-h-0 flex-col overflow-hidden rounded-[20px] bg-[#0E0E11] long:h-full long:flex-row">
      <div className="flex shrink-0 items-center justify-between gap-2 px-4 pb-1.5 pt-3.5 long:w-[158px] long:flex-col long:items-start long:pb-3 long:pr-0">
        <div className="contents long:block">
          <h2 className="m-0 truncate text-[17px] font-semibold leading-tight tracking-[-0.025em] text-white/95">
            Clipboard
          </h2>
          {items.length > 0 && (
            <p className="m-0 mt-1 hidden text-[11.5px] font-medium leading-[1.6] text-white/60 long:block">
              {items.length} {items.length === 1 ? 'thing' : 'things'}
              <br />
              Until you restart
            </p>
          )}
        </div>
        <motion.button
          ref={addButton}
          type="button"
          onClick={() => (writing ? stopWriting() : setWriting(true))}
          aria-label={writing ? 'Cancel' : 'Add text'}
          aria-expanded={writing}
          title={writing ? 'Cancel' : 'Add text'}
          whileHover={still ? undefined : { scale: 1.06 }}
          whileTap={still ? undefined : { scale: 0.9 }}
          transition={ISLAND_SPRING}
          className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-white/[0.06] text-white/90 transition-colors hover:bg-white/[0.12] hover:text-white"
        >
          <motion.span
            initial={false}
            animate={{ rotate: writing ? 45 : 0 }}
            transition={still ? { duration: 0 } : ISLAND_SPRING}
            className="flex"
          >
            <Plus size={16} weight="bold" aria-hidden="true" />
          </motion.span>
        </motion.button>
      </div>

      <div className="contents long:flex long:min-w-0 long:flex-1 long:flex-col">
        <AnimatePresence initial={false}>
          {writing && (
            <motion.div
              key="writer"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={still ? { duration: 0 } : ISLAND_SPRING}
              className="shrink-0 overflow-hidden"
            >
              <div className="relative mx-4 mb-1.5 mt-1 rounded-[14px] bg-[#1A1A1E] long:ml-3 long:mt-3">
                <textarea
                  ref={field}
                  value={draft}
                  rows={2}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={handleKeyDown}
                  onFocus={() => onInputFocusChange(true)}
                  onBlur={() => onInputFocusChange(false)}
                  placeholder="Write or paste some text"
                  aria-label="Text to keep"
                  className="island-scroll block max-h-[88px] w-full resize-none border-0 bg-transparent py-2.5 pl-3 pr-12 text-[13px] leading-[18px] text-white/95 outline-none [field-sizing:content] placeholder:text-white/38 focus-visible:outline-none"
                />
                <motion.button
                  type="button"
                  onClick={() => void save()}
                  disabled={!draft.trim()}
                  aria-label="Keep this text"
                  title="Keep (Enter)"
                  whileTap={still ? undefined : { scale: 0.88 }}
                  className="absolute bottom-2 right-2 flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-[#0A84FF] text-white transition-[background-color,opacity] hover:bg-[#1a8eff] disabled:cursor-default disabled:opacity-35"
                >
                  <ArrowUp size={14} weight="bold" aria-hidden="true" />
                </motion.button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="island-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 pb-2.5 long:pb-0 long:pl-3 long:pr-2.5">
          {items.length === 0 ? (
            <div className="flex flex-col items-center pb-5 pt-2 text-center long:pb-2">
              <span className="-my-4 scale-[0.58]">
                <ShelfTray />
              </span>
              <p className="m-0 text-[12.5px] font-medium text-white/60">
                Copy something, or drag it to the island
              </p>
              <p className="m-0 mt-1 text-[11px] text-white/38">
                It waits here until you restart. Pin it to keep it longer.
              </p>
            </div>
          ) : (
            <ul className="m-0 list-none p-0 long:grid long:grid-cols-2 long:gap-x-2">
              <AnimatePresence initial={false}>
                {pinned.length > 0 && heading('Pinned')}
                {pinned.map(row)}
                {loose.length > 0 && heading('Until you restart')}
                {loose.map(row)}
              </AnimatePresence>
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
