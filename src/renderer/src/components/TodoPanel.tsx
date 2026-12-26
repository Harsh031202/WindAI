import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import {
  CalendarBlank,
  Check,
  CheckCircle,
  DotsThreeVertical,
  ListBullets,
  Plus,
  Trash,
} from '@phosphor-icons/react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ISLAND_SPRING } from '@renderer/motion';
import {
  formatFullDateLabel,
  formatScheduledTime,
  parseCustomTimeToTimestamp,
  to24HourTimeValue,
} from '@renderer/utils/time';
import type { TodoItem, UpdateTodoInput } from '@shared/types';
import { AddTaskWizard } from './AddTaskWizard';

type TaskFilter = 'all' | 'active' | 'completed';
type ReminderPreset = 'none' | '15m' | '30m' | '1h' | 'custom';

const FILTER_ORDER: TaskFilter[] = ['all', 'active', 'completed'];
const FILTER_LABELS: Record<TaskFilter, string> = {
  all: 'All Tasks',
  active: 'Active',
  completed: 'Completed',
};

const QUICK_OFFSETS: Array<{ id: '15m' | '30m' | '1h'; label: string; minutes: number }> = [
  { id: '15m', label: '+15m', minutes: 15 },
  { id: '30m', label: '+30m', minutes: 30 },
  { id: '1h', label: '+1h', minutes: 60 },
];

const MOVE_DONE_STORAGE_KEY = 'windai:todos:moveDoneToBottom';

function readMoveDonePref(): boolean {
  try {
    const raw = window.localStorage.getItem(MOVE_DONE_STORAGE_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

function getDefaultTimeValue(): string {
  return to24HourTimeValue(Date.now() + 30 * 60_000);
}

function resolveReminderTimestamp(
  preset: ReminderPreset,
  customTime: string,
): number | null | 'invalid' {
  if (preset === 'none') return null;
  if (preset === '15m') return Date.now() + 15 * 60_000;
  if (preset === '30m') return Date.now() + 30 * 60_000;
  if (preset === '1h') return Date.now() + 60 * 60_000;
  const parsed = parseCustomTimeToTimestamp(customTime, Date.now());
  return parsed === null ? 'invalid' : parsed;
}

interface TimeChipStripProps {
  resetLabel: string;
  preset: ReminderPreset;
  customTime: string;
  onSelectPreset: (preset: ReminderPreset) => void;
  onChangeCustomTime: (timeValue: string) => void;
  onInputFocusChange: (focused: boolean) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
}

function TimeChipStrip({
  resetLabel,
  preset,
  customTime,
  onSelectPreset,
  onChangeCustomTime,
  onInputFocusChange,
  onKeyDown,
}: TimeChipStripProps) {
  const timeInputId = useId();

  return (
    <div className="flex min-w-0 items-center gap-1">
      <button
        type="button"
        onClick={() => onSelectPreset('none')}
        className={`h-6 shrink-0 cursor-pointer rounded-[10px] border-0 px-1.5 text-[11px] font-medium transition-colors ${
          preset === 'none'
            ? 'bg-[#1A1A1E] text-white/95'
            : 'bg-transparent text-white/55 hover:bg-white/[0.06] hover:text-white/90'
        }`}
      >
        {resetLabel}
      </button>

      {QUICK_OFFSETS.map((opt) => {
        const active = preset === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => onSelectPreset(opt.id)}
            className={`tabular-nums-tight h-6 shrink-0 cursor-pointer rounded-[10px] border-0 px-1.5 text-[11px] font-medium transition-colors ${
              active
                ? 'bg-[#FF9F0A]/18 text-[#FF9F0A]'
                : 'bg-transparent text-white/55 hover:bg-white/[0.06] hover:text-white/90'
            }`}
          >
            {opt.label}
          </button>
        );
      })}

      <label htmlFor={timeInputId} className="visually-hidden">
        Custom time HH:MM
      </label>
      <div
        className={`inline-flex h-6 shrink-0 items-center rounded-[10px] px-1.5 transition-colors ${
          preset === 'custom'
            ? 'bg-[#FF9F0A]/18'
            : 'bg-[#1A1A1E] hover:bg-white/[0.08]'
        }`}
      >
        <input
          id={timeInputId}
          type="time"
          value={preset === 'custom' ? customTime : ''}
          onChange={(e) => {
            onChangeCustomTime(e.target.value);
          }}
          onFocus={() => {
            onInputFocusChange(true);
            if (preset !== 'custom') {
              onSelectPreset('custom');
            }
          }}
          onBlur={() => onInputFocusChange(false)}
          onKeyDown={onKeyDown}
          aria-label="Pick scheduled time"
          className={`island-time-input tabular-nums-tight w-[80px] border-0 bg-transparent p-0 text-[11px] font-medium focus:outline-none focus-visible:outline-none ${
            preset === 'custom' ? 'text-[#FF9F0A]' : 'text-white/65'
          }`}
        />
      </div>
    </div>
  );
}

interface TodoRowProps {
  todo: TodoItem;
  now: number;
  isLast: boolean;
  isEditingTitle: boolean;
  isEditingTime: boolean;
  justSavedFlash: boolean;
  onStartEditTitle: () => void;
  onSaveEditTitle: (title: string) => Promise<void>;
  onCancelEditTitle: () => void;
  onToggleEditTime: () => void;
  onPickRowTime: (remindAt: number | null) => Promise<void>;
  onCloseEditTime: () => void;
  onToggleCheck: (todo: TodoItem) => void;
  onDelete: (id: string) => void;
  onInputFocusChange: (focused: boolean) => void;
  rowRef?: (el: HTMLLIElement | null) => void;
}

function TodoRow({
  todo,
  now,
  isLast,
  isEditingTitle,
  isEditingTime,
  justSavedFlash,
  onStartEditTitle,
  onSaveEditTitle,
  onCancelEditTitle,
  onToggleEditTime,
  onPickRowTime,
  onCloseEditTime,
  onToggleCheck,
  onDelete,
  onInputFocusChange,
  rowRef,
}: TodoRowProps) {
  const prefersReducedMotion = useReducedMotion();
  const [draftTitle, setDraftTitle] = useState(todo.title);
  const [rippleCount, setRippleCount] = useState(0);
  const [bounceCount, setBounceCount] = useState(0);
  const [timePreset, setTimePreset] = useState<ReminderPreset>(
    todo.remindAt !== null ? 'custom' : 'none',
  );
  const [customTime, setCustomTime] = useState<string>(() =>
    todo.remindAt !== null ? to24HourTimeValue(todo.remindAt) : getDefaultTimeValue(),
  );
  const editInputRef = useRef<HTMLInputElement | null>(null);
  const skipBlurSaveRef = useRef(false);

  useEffect(() => {
    if (isEditingTitle) {
      setDraftTitle(todo.title);
      skipBlurSaveRef.current = false;
      requestAnimationFrame(() => {
        editInputRef.current?.focus();
        editInputRef.current?.select();
      });
    }
  }, [isEditingTitle, todo.title]);

  useEffect(() => {
    if (isEditingTime) {
      setTimePreset(todo.remindAt !== null ? 'custom' : 'none');
      setCustomTime(
        todo.remindAt !== null ? to24HourTimeValue(todo.remindAt) : getDefaultTimeValue(),
      );
    }
  }, [isEditingTime, todo.remindAt]);

  useEffect(() => {
    if (rippleCount === 0) return;
    const t = setTimeout(() => setRippleCount(0), 340);
    return () => clearTimeout(t);
  }, [rippleCount]);

  useEffect(() => {
    if (bounceCount === 0) return;
    const t = setTimeout(() => setBounceCount(0), 320);
    return () => clearTimeout(t);
  }, [bounceCount]);

  const commitTitle = () => {
    if (skipBlurSaveRef.current) {
      skipBlurSaveRef.current = false;
      return;
    }
    const trimmed = draftTitle.trim();
    if (!trimmed || trimmed === todo.title) {
      onCancelEditTitle();
      return;
    }
    void onSaveEditTitle(trimmed);
  };

  const handleEditKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      skipBlurSaveRef.current = true;
      onInputFocusChange(false);
      onCancelEditTitle();
      return;
    }
    if (e.key === 'Enter') {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      onInputFocusChange(false);
      commitTitle();
    }
  };

  const handleCheckboxClick = () => {
    if (!todo.completed) {
      setRippleCount((c) => c + 1);
    }
    setBounceCount((c) => c + 1);
    onToggleCheck(todo);
  };

  const timeColorClass = (() => {
    if (todo.completed) return 'text-white/22';
    if (todo.remindAt === null) {
      return 'text-white/32 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100';
    }
    if (todo.remindAt <= now) return 'text-[#FF453A]';
    if (todo.remindAt - now <= 15 * 60_000) return 'text-[#FF9F0A]';
    return 'text-white/45';
  })();

  return (
    <motion.li
      ref={rowRef}
      layout="position"
      initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={
        prefersReducedMotion
          ? { opacity: 0 }
          : { opacity: 0, x: -16, height: 0, overflow: 'hidden' }
      }
      transition={{ duration: 0.2, layout: ISLAND_SPRING }}
      className={`${isLast ? '' : 'border-b border-white/[0.05]'} group py-2 long:py-1.5 long:nth-last-2:odd:border-b-0 ${
        isEditingTime ? 'long:col-span-2' : ''
      }`}
    >
      <div className="flex items-center justify-between gap-3">
        {/* Left Content Column */}
        <div className="min-w-0 flex-1">
          {isEditingTitle ? (
            <input
              ref={editInputRef}
              type="text"
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              onKeyDown={handleEditKeyDown}
              onFocus={() => onInputFocusChange(true)}
              onBlur={() => {
                onInputFocusChange(false);
                commitTitle();
              }}
              aria-label={`Edit task title "${todo.title}"`}
              maxLength={240}
              className="-mx-2 w-[calc(100%+16px)] rounded-[8px] border-0 bg-[#1A1A1E] px-2 py-0.5 text-[13.5px] font-medium leading-snug text-white/95 outline-none focus-visible:outline-none"
            />
          ) : (
            <div
              className={`min-w-0 rounded-[8px] transition-all duration-300 ${
                justSavedFlash
                  ? '-mx-1.5 bg-[#30D158]/14 px-1.5'
                  : ''
              }`}
            >
              {todo.completed ? (
                <span className="relative inline-block max-w-full align-bottom">
                  <span className="block truncate text-[13.5px] font-medium leading-snug text-white/32 transition-colors duration-200">
                    {todo.title}
                  </span>
                  <motion.span
                    aria-hidden="true"
                    initial={false}
                    animate={{ scaleX: 1, opacity: 1 }}
                    transition={
                      prefersReducedMotion
                        ? { duration: 0.08 }
                        : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }
                    }
                    style={{ transformOrigin: 'left center' }}
                    className="pointer-events-none absolute top-1/2 right-0 left-0 h-[1.5px] -translate-y-1/2 bg-white/35"
                  />
                </span>
              ) : (
                <button
                  type="button"
                  onClick={onStartEditTitle}
                  title="Click to edit title"
                  className="block w-full cursor-text truncate border-0 bg-transparent p-0 text-left text-[13.5px] font-medium leading-snug text-white/95 transition-colors hover:text-white"
                >
                  {todo.title}
                </button>
              )}
            </div>
          )}

          {/* Scheduled Time Subtitle */}
          <div className="mt-0.5 flex items-center">
            <button
              type="button"
              onClick={onToggleEditTime}
              title={todo.remindAt !== null ? 'Click to edit time' : 'Set reminder time'}
              className={`tabular-nums-tight cursor-pointer border-0 bg-transparent p-0 text-[11.5px] font-normal leading-tight transition-all ${timeColorClass}`}
            >
              {todo.remindAt !== null ? formatScheduledTime(todo.remindAt) : 'Set time'}
            </button>
          </div>
        </div>

        {/* Right Action Column */}
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => onDelete(todo.id)}
            aria-label={`Delete "${todo.title}"`}
            className="pointer-events-none flex h-6 w-6 translate-x-1 long:hidden long:group-focus-within:flex long:group-hover:flex cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/35 opacity-0 transition-all duration-150 hover:bg-[#FF453A]/15 hover:text-[#FF453A] focus-visible:pointer-events-auto focus-visible:translate-x-0 focus-visible:opacity-100 group-focus-within:pointer-events-auto group-focus-within:translate-x-0 group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:translate-x-0 group-hover:opacity-100"
          >
            <Trash size={14} weight="fill" aria-hidden="true" />
          </button>

          <div className="relative flex h-6 w-6 items-center justify-center">
            <AnimatePresence>
              {rippleCount > 0 && !prefersReducedMotion && (
                <motion.span
                  key={`ripple-${rippleCount}`}
                  aria-hidden="true"
                  initial={{ scale: 0.85, opacity: 0.45 }}
                  animate={{ scale: 1.55, opacity: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.32, ease: 'easeOut' }}
                  className="pointer-events-none absolute inset-0 rounded-full border-[1.5px] border-[#30D158]"
                />
              )}
            </AnimatePresence>

            <motion.button
              type="button"
              role="checkbox"
              aria-checked={todo.completed}
              aria-label={
                todo.completed
                  ? `Mark "${todo.title}" incomplete`
                  : `Complete "${todo.title}"`
              }
              animate={
                bounceCount > 0 && !prefersReducedMotion
                  ? { scale: 1 }
                  : { scale: 1 }
              }
              initial={false}
              whileTap={{ scale: 0.82 }}
              onClick={handleCheckboxClick}
              className="relative flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0"
            >
              <motion.span
                key={`box-${todo.completed}-${bounceCount > 0 ? 'b' : 's'}`}
                initial={
                  bounceCount > 0 && !prefersReducedMotion ? { scale: 0.82 } : false
                }
                animate={{ scale: 1 }}
                transition={{ type: 'spring', stiffness: 520, damping: 16, mass: 0.6 }}
                className={`flex h-6 w-6 items-center justify-center rounded-full transition-colors ${
                  todo.completed
                    ? 'border-[1.5px] border-[#30D158] bg-[#30D158]/16'
                    : 'border-[1.5px] border-white/25 bg-transparent group-hover:border-white/50'
                }`}
              >
                {todo.completed && (
                  <svg
                    viewBox="0 0 18 18"
                    className="h-3.5 w-3.5"
                    aria-hidden="true"
                  >
                    <motion.path
                      d="M4.2 9.4L7.4 12.6L13.8 5.8"
                      fill="none"
                      stroke="#30D158"
                      strokeWidth="2.1"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      initial={prefersReducedMotion ? { pathLength: 1 } : { pathLength: 0 }}
                      animate={{ pathLength: 1 }}
                      transition={{ duration: 0.24, ease: 'easeOut' }}
                    />
                  </svg>
                )}
              </motion.span>
            </motion.button>
          </div>
        </div>
      </div>

      {/* Inline Time Picker Strip */}
      <AnimatePresence initial={false}>
        {isEditingTime && (
          <motion.div
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, height: 0, y: -4 }}
            animate={{ opacity: 1, height: 'auto', y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, height: 0, y: -4 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            className="overflow-hidden"
          >
            <div
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  onInputFocusChange(false);
                  onCloseEditTime();
                }
              }}
              className="mt-2 flex items-center justify-between gap-2 rounded-[12px] bg-[#1A1A1E] px-2 py-1.5"
            >
              <TimeChipStrip
                resetLabel="Clear"
                preset={timePreset}
                customTime={customTime}
                onSelectPreset={(nextPreset) => {
                  setTimePreset(nextPreset);
                  if (nextPreset === 'none') {
                    void onPickRowTime(null);
                  } else if (nextPreset !== 'custom') {
                    const ts = resolveReminderTimestamp(nextPreset, customTime);
                    if (typeof ts === 'number') {
                      void onPickRowTime(ts);
                    }
                  } else if (!customTime) {
                    setCustomTime(getDefaultTimeValue());
                  }
                }}
                onChangeCustomTime={(val) => {
                  setCustomTime(val);
                  setTimePreset('custom');
                }}
                onInputFocusChange={onInputFocusChange}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    onInputFocusChange(false);
                    onCloseEditTime();
                  } else if (e.key === 'Enter' && customTime) {
                    e.preventDefault();
                    const ts = parseCustomTimeToTimestamp(customTime, Date.now());
                    if (ts !== null) {
                      onInputFocusChange(false);
                      void onPickRowTime(ts);
                    }
                  }
                }}
              />

              <div className="flex shrink-0 items-center gap-1">
                {timePreset === 'custom' && customTime && (
                  <button
                    type="button"
                    onClick={() => {
                      const ts = parseCustomTimeToTimestamp(customTime, Date.now());
                      if (ts !== null) {
                        void onPickRowTime(ts);
                      }
                    }}
                    className="h-6 cursor-pointer rounded-[8px] border-0 bg-[#30D158]/20 px-2 text-[11px] font-semibold text-[#30D158] hover:bg-[#30D158]/30"
                  >
                    Set
                  </button>
                )}
                <button
                  type="button"
                  onClick={onCloseEditTime}
                  className="h-6 cursor-pointer rounded-[8px] border-0 bg-transparent px-1.5 text-[11px] font-medium text-white/45 hover:text-white/90"
                >
                  Done
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.li>
  );
}

interface TodoPanelProps {
  /** In the low, wide island. */
  long: boolean;
  todos: TodoItem[];
  now: number;
  inputRef: RefObject<HTMLInputElement | null>;
  onInputFocusChange: (focused: boolean) => void;
  onAddTodo: (title: string, remindAt: number | null) => Promise<void>;
  onUpdateTodo: (input: UpdateTodoInput) => Promise<void>;
  onToggleTodo: (id: string) => Promise<void>;
  onDeleteTodo: (id: string) => Promise<void>;
  onClearCompletedTodos: () => Promise<void>;
  onSortTodosByTime: () => Promise<void>;
}

export function TodoPanel({
  long,
  todos,
  now,
  inputRef,
  onInputFocusChange,
  onAddTodo,
  onUpdateTodo,
  onToggleTodo,
  onDeleteTodo,
  onClearCompletedTodos,
  onSortTodosByTime,
}: TodoPanelProps) {
  const prefersReducedMotion = useReducedMotion();
  const menuTriggerId = useId();

  const [filter, setFilter] = useState<TaskFilter>('all');
  const [moveDoneToBottom, setMoveDoneToBottom] = useState<boolean>(readMoveDonePref);
  const [menuOpen, setMenuOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);

  const [editingTitleId, setEditingTitleId] = useState<string | null>(null);
  const [editingTimeId, setEditingTimeId] = useState<string | null>(null);
  const [savedFlashId, setSavedFlashId] = useState<string | null>(null);
  const [settlingIds, setSettlingIds] = useState<ReadonlySet<string>>(() => new Set());

  const settlingTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const rowRefsMap = useRef<Map<string, HTMLLIElement>>(new Map());
  const prevIdsRef = useRef<Set<string>>(new Set(todos.map((t) => t.id)));
  const pendingScrollNewRef = useRef(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const menuItemsRef = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    const timers = settlingTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  // Scroll newly added task smoothly into view
  useEffect(() => {
    const prevIds = prevIdsRef.current;
    if (pendingScrollNewRef.current) {
      const added = todos.find((t) => !prevIds.has(t.id));
      if (added) {
        pendingScrollNewRef.current = false;
        requestAnimationFrame(() => {
          rowRefsMap.current.get(added.id)?.scrollIntoView({
            behavior: prefersReducedMotion ? 'auto' : 'smooth',
            block: 'nearest',
          });
        });
      }
    }
    prevIdsRef.current = new Set(todos.map((t) => t.id));
  }, [prefersReducedMotion, todos]);

  // Keep Electron window focusable & interactive throughout both Add Task wizard steps
  useEffect(() => {
    if (!wizardOpen) return;
    onInputFocusChange(true);
    return () => {
      onInputFocusChange(false);
    };
  }, [onInputFocusChange, wizardOpen]);

  // Overflow popover click-outside and keyboard handling
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setMenuOpen(false);
        menuTriggerRef.current?.focus();
      } else if (e.key === 'Tab') {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menuOpen]);

  const pendingCount = useMemo(() => todos.filter((t) => !t.completed).length, [todos]);
  const completedCount = todos.length - pendingCount;

  const visibleTodos = useMemo(() => {
    const ordered = moveDoneToBottom
      ? [
          ...todos.filter((t) => !(t.completed && !settlingIds.has(t.id))),
          ...todos.filter((t) => t.completed && !settlingIds.has(t.id)),
        ]
      : todos;

    if (filter === 'active') {
      return ordered.filter((t) => !(t.completed && !settlingIds.has(t.id)));
    }
    if (filter === 'completed') {
      return ordered.filter((t) => t.completed && !settlingIds.has(t.id));
    }
    return ordered;
  }, [filter, moveDoneToBottom, settlingIds, todos]);

  const toggleMoveDonePref = () => {
    setMoveDoneToBottom((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(MOVE_DONE_STORAGE_KEY, String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const handleToggleTask = (todo: TodoItem) => {
    const existingTimer = settlingTimersRef.current.get(todo.id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      settlingTimersRef.current.delete(todo.id);
    }

    if (!todo.completed && moveDoneToBottom) {
      setSettlingIds((prev) => {
        const next = new Set(prev);
        next.add(todo.id);
        return next;
      });
      const timer = setTimeout(() => {
        settlingTimersRef.current.delete(todo.id);
        setSettlingIds((prev) => {
          if (!prev.has(todo.id)) return prev;
          const next = new Set(prev);
          next.delete(todo.id);
          return next;
        });
      }, 280);
      settlingTimersRef.current.set(todo.id, timer);
    } else {
      setSettlingIds((prev) => {
        if (!prev.has(todo.id)) return prev;
        const next = new Set(prev);
        next.delete(todo.id);
        return next;
      });
    }

    if (editingTitleId === todo.id) setEditingTitleId(null);
    void onToggleTodo(todo.id);
  };

  const handleSaveRowTitle = async (id: string, title: string) => {
    setEditingTitleId(null);
    await onUpdateTodo({ id, title });
    setSavedFlashId(id);
    setTimeout(() => {
      setSavedFlashId((cur) => (cur === id ? null : cur));
    }, 300);
  };

  const handlePickRowTime = async (id: string, remindAt: number | null) => {
    setEditingTimeId(null);
    await onUpdateTodo({ id, remindAt });
  };

  const handleWizardSave = async (title: string, remindAt: number | null) => {
    pendingScrollNewRef.current = true;
    setWizardOpen(false);
    await onAddTodo(title, remindAt);
  };

  const handleOpenWizard = () => {
    setMenuOpen(false);
    setEditingTitleId(null);
    setEditingTimeId(null);
    setWizardOpen(true);
  };

  const handleCycleFilter = () => {
    const idx = FILTER_ORDER.indexOf(filter);
    setFilter(FILTER_ORDER[(idx + 1) % FILTER_ORDER.length]);
  };

  const handleMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const enabled = menuItemsRef.current.filter(
      (item): item is HTMLButtonElement => item !== null && !item.disabled,
    );
    if (enabled.length === 0) return;
    const currentIdx = enabled.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      enabled[(currentIdx + 1) % enabled.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      enabled[(currentIdx - 1 + enabled.length) % enabled.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      enabled[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      enabled[enabled.length - 1]?.focus();
    }
  };

  return (
    <div
      // A short list still has to leave room for the whole menu.
      className={`relative flex flex-col overflow-hidden rounded-[20px] bg-[#0E0E11] long:h-full ${
        menuOpen ? 'min-h-[168px] long:min-h-0' : 'min-h-0'
      }`}
    >
      <AnimatePresence mode="wait" initial={false}>
        {wizardOpen ? (
          <motion.div
            key="add-task-wizard"
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.98, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.98, y: 6 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            className="h-[288px] min-h-0 long:h-full"
          >
            <AddTaskWizard
              long={long}
              inputRef={inputRef}
              onCancel={() => setWizardOpen(false)}
              onSave={handleWizardSave}
            />
          </motion.div>
        ) : (
          <motion.div
            key="tasks-list-view"
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.985 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.985 }}
            transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
            className="flex min-h-0 flex-col long:h-full long:flex-row"
          >
            {/* Compact Card Header */}
            <div className="shrink-0 px-4 pt-3.5 pb-2.5 long:grid long:w-[164px] long:grid-cols-[28px_1fr_28px] long:grid-rows-[auto_auto_1fr] long:gap-x-1 long:pr-0 long:pb-3">
              <div className="flex items-center justify-between gap-2 long:contents">
                <div className="flex min-w-0 items-center gap-2 long:col-span-3 long:flex-col long:items-start long:gap-1">
                  <h2 className="m-0 truncate text-[17px] font-semibold leading-tight tracking-[-0.025em] text-white/95">
                    My Everyday
                  </h2>
                  <span className="tabular-nums-tight shrink-0 rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] font-medium text-white/40 long:bg-transparent long:p-0 long:text-[11.5px] long:text-white/60">
                    {pendingCount} left
                  </span>
                </div>

                {/* Top-Right Action Cluster (+ and Overflow Menu) */}
                <div className="flex shrink-0 items-center gap-1.5 long:contents">
                  <motion.button
                    type="button"
                    aria-label="Add task"
                    title="Add task"
                    whileHover={prefersReducedMotion ? undefined : { scale: 1.06 }}
                    whileTap={prefersReducedMotion ? undefined : { scale: 0.9 }}
                    transition={ISLAND_SPRING}
                    onClick={handleOpenWizard}
                    className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-white/[0.06] text-white/90 transition-colors hover:bg-white/[0.12] hover:text-white long:row-start-3 long:self-end"
                  >
                    <Plus size={16} weight="bold" aria-hidden="true" />
                  </motion.button>

                  <div ref={menuContainerRef} className="relative shrink-0 long:col-start-3 long:row-start-3 long:self-end">
                    <button
                      ref={menuTriggerRef}
                      id={menuTriggerId}
                      type="button"
                      aria-haspopup="menu"
                      aria-expanded={menuOpen}
                      aria-label="Task list options"
                      onClick={() => setMenuOpen((o) => !o)}
                      className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/55 transition-colors hover:bg-white/[0.06] hover:text-white/90"
                    >
                      <DotsThreeVertical size={18} weight="bold" aria-hidden="true" />
                    </button>

                    <AnimatePresence>
                      {menuOpen && (
                        <motion.div
                          role="menu"
                          aria-labelledby={menuTriggerId}
                          onKeyDown={handleMenuKeyDown}
                          initial={
                            prefersReducedMotion
                              ? { opacity: 0 }
                              : { opacity: 0, scale: 0.92, y: -4 }
                          }
                          animate={{ opacity: 1, scale: 1, y: 0 }}
                          exit={
                            prefersReducedMotion
                              ? { opacity: 0 }
                              : { opacity: 0, scale: 0.92, y: -4 }
                          }
                          transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
                          className="absolute top-8 right-0 z-30 w-[192px] origin-top-right long:top-auto long:right-auto long:bottom-0 long:left-8 long:origin-bottom-left rounded-[14px] bg-[#1A1A1E] p-1 shadow-2xl"
                        >
                          <button
                            ref={(el) => {
                              menuItemsRef.current[0] = el;
                            }}
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setMenuOpen(false);
                              void onSortTodosByTime();
                            }}
                            className="flex w-full cursor-pointer items-center justify-between rounded-[10px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] font-medium text-white/90 transition-colors hover:bg-white/[0.08]"
                          >
                            <span>Sort by Time</span>
                          </button>

                          <button
                            ref={(el) => {
                              menuItemsRef.current[1] = el;
                            }}
                            type="button"
                            role="menuitemcheckbox"
                            aria-checked={moveDoneToBottom}
                            onClick={toggleMoveDonePref}
                            className="flex w-full cursor-pointer items-center justify-between rounded-[10px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] font-medium text-white/90 transition-colors hover:bg-white/[0.08]"
                          >
                            <span>Move Done to Bottom</span>
                            {moveDoneToBottom && (
                              <Check
                                size={13}
                                weight="bold"
                                className="shrink-0 text-[#30D158]"
                                aria-hidden="true"
                              />
                            )}
                          </button>

                          <hr aria-hidden="true" className="my-1 border-0 border-t border-white/[0.05]" />

                          <button
                            ref={(el) => {
                              menuItemsRef.current[2] = el;
                            }}
                            type="button"
                            role="menuitem"
                            disabled={completedCount === 0}
                            onClick={() => {
                              setMenuOpen(false);
                              void onClearCompletedTodos();
                            }}
                            className="flex w-full cursor-pointer items-center justify-between rounded-[10px] border-0 bg-transparent px-2.5 py-1.5 text-left text-[12px] font-medium text-white/80 transition-colors hover:bg-[#FF453A]/15 hover:text-[#FF453A] disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-white/80"
                          >
                            <span>Clear Completed</span>
                          </button>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                </div>
              </div>

              {/* Sub-Bar Row */}
              <div className="mt-1.5 flex h-[20px] items-center justify-between gap-2 text-[11.5px] long:contents">
                <div className="flex min-w-0 items-center gap-1.5 text-white/45 long:col-span-3 long:row-start-2 long:mt-1 long:text-white/55">
                  <CalendarBlank
                    size={13}
                    weight="duotone"
                    className="shrink-0 text-white/45 long:hidden"
                    aria-hidden="true"
                  />
                  <span className="truncate font-normal">{formatFullDateLabel(now)}</span>
                </div>

                <button
                  type="button"
                  onClick={handleCycleFilter}
                  aria-label={`Filter tasks: ${FILTER_LABELS[filter]}. Click to cycle`}
                  className="flex shrink-0 cursor-pointer items-center gap-1.5 overflow-hidden rounded-full border-0 bg-transparent px-1.5 py-0.5 text-[11.5px] long:row-start-3 long:h-7 long:justify-center long:self-end font-medium text-white/60 transition-colors hover:bg-white/[0.06] hover:text-white/95"
                >
                  <ListBullets size={13} weight="bold" aria-hidden="true" />
                  <span className="relative inline-flex h-4 items-center overflow-hidden">
                    <AnimatePresence mode="popLayout" initial={false}>
                      <motion.span
                        key={filter}
                        initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 5 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -5 }}
                        transition={{ duration: 0.12, ease: [0.22, 1, 0.36, 1] }}
                        className="whitespace-nowrap"
                      >
                        {FILTER_LABELS[filter]}
                      </motion.span>
                    </AnimatePresence>
                  </span>
                </button>
              </div>
            </div>

            {/* Full-Height Hairline Task List */}
            <div className="island-scroll min-h-0 flex-1 overflow-y-auto px-4 pb-3 long:pb-0 long:pl-3.5">
              {visibleTodos.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-1.5 pt-1 pb-3 text-center long:h-full">
                  <CheckCircle size={26} weight="duotone" className="text-white/32" aria-hidden="true" />
                  <p className="m-0 text-[12.5px] font-medium text-white/55">
                    {filter === 'completed'
                      ? 'No completed tasks yet'
                      : filter === 'active' && completedCount > 0
                        ? 'All tasks completed'
                        : 'All clear for today'}
                  </p>
                  <p className="m-0 text-[11px] font-normal text-white/32">
                    {filter === 'completed'
                      ? 'Check off a task to see it here'
                      : `Tap + ${long ? '' : 'above '}to add a reminder`}
                  </p>
                </div>
              ) : (
                <ul className="m-0 list-none p-0 long:grid long:grid-cols-2 long:gap-x-[18px]">
                  <AnimatePresence initial={false}>
                    {visibleTodos.map((todo, idx) => (
                      <TodoRow
                        key={todo.id}
                        todo={todo}
                        now={now}
                        isLast={idx === visibleTodos.length - 1}
                        isEditingTitle={editingTitleId === todo.id}
                        isEditingTime={editingTimeId === todo.id}
                        justSavedFlash={savedFlashId === todo.id}
                        onStartEditTitle={() => {
                          setEditingTimeId(null);
                          setEditingTitleId(todo.id);
                        }}
                        onSaveEditTitle={(nextTitle) => handleSaveRowTitle(todo.id, nextTitle)}
                        onCancelEditTitle={() => setEditingTitleId(null)}
                        onToggleEditTime={() => {
                          setEditingTitleId(null);
                          setEditingTimeId((cur) => (cur === todo.id ? null : todo.id));
                        }}
                        onPickRowTime={(remindAt) => handlePickRowTime(todo.id, remindAt)}
                        onCloseEditTime={() => setEditingTimeId(null)}
                        onToggleCheck={handleToggleTask}
                        onDelete={(id) => void onDeleteTodo(id)}
                        onInputFocusChange={onInputFocusChange}
                        rowRef={(el) => {
                          if (el) rowRefsMap.current.set(todo.id, el);
                          else rowRefsMap.current.delete(todo.id);
                        }}
                      />
                    ))}
                  </AnimatePresence>
                </ul>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
