import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import {
  Bell,
  ClipboardText,
  GearSix,
  ListChecks,
  MagnifyingGlass,
  MusicNotes,
  Robot,
  SlidersHorizontal,
  type Icon,
} from '@phosphor-icons/react';
import { motion } from 'motion/react';
import { useMediaStore } from '@renderer/store/mediaStore';
import type { ClockParts } from '@renderer/utils/time';
import type {
  AppSettings,
  BigTile,
  BuildSession,
  ChromeDownloadsState,
  DownloadCommand,
  MediaCommand,
  NativeProgressItem,
  NotificationItem,
  NotificationReplyResult,
  TodoItem,
  UpdateTodoInput,
} from '@shared/types';
import { agentAccent } from './AgentLogo';
import { BuildPanel } from './BuildPanel';
import { ControlPanel } from './ControlPanel';
import { InboxPanel } from './InboxPanel';
import { MediaPanel } from './MediaPanel';
import { ShelfPanel } from './ShelfPanel';
import { TodoPanel } from './TodoPanel';

export type IslandTab = 'control' | 'todos' | 'inbox' | 'media' | 'clipboard' | 'build';

/** Everything around a panel: 12px padding twice, the 34px header and the 10px gap. */
const CHROME_HEIGHT = 68;
/** Open height of the tabs that do not size themselves to their content. */
export const PANEL_HEIGHT = 284;
/** The open island in its low, wide shape, the same for every tab. */
export const LONG_SIZE = { w: 664, h: 212 };
/** The page dots below the tiles of the control center. */
export const PAGER_HEIGHT = 20;

export interface FitHeights {
  todos?: number;
  inbox?: number;
  clipboard?: number;
}

const DOCK: Record<IslandTab, { label: string; Icon: Icon }> = {
  control: { label: 'Controls', Icon: SlidersHorizontal },
  todos: { label: 'Tasks', Icon: ListChecks },
  inbox: { label: 'Inbox', Icon: Bell },
  media: { label: 'Media', Icon: MusicNotes },
  clipboard: { label: 'Clipboard', Icon: ClipboardText },
  build: { label: 'Build', Icon: Robot },
};

interface ExpandedViewProps {
  clock: ClockParts;
  now: number;
  tabs: IslandTab[];
  activeTab: IslandTab;
  /** Open height of the whole island. */
  height: number;
  /** Open heights that fit the Tasks, Inbox and Clipboard content; must be a stable function. */
  onFit: (heights: FitHeights) => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  onSelectTab: (tab: IslandTab) => void;
  todos: TodoItem[];
  notifications: NotificationItem[];
  downloads: ChromeDownloadsState;
  nativeProgress: NativeProgressItem[];
  mediaBackdropUrl: string | null;
  mediaOrbitalEdgeUrl: string | null;
  mediaAccent: string;
  mediaCoverCard: boolean;
  build: BuildSession | null;
  chromeIconDataUrl?: string | null;
  antigravityIconDataUrl?: string | null;
  inlineRepliesEnabled?: boolean;
  todoInputRef: RefObject<HTMLInputElement | null>;
  settings: AppSettings;
  mixerOpen: boolean;
  onMixerOpen: (open: boolean) => void;
  /** Fades the island out while brightness slides; must be a stable function. */
  onDim: (dim: boolean) => void;
  onInputFocusChange: (focused: boolean) => void;
  onAddTodo: (title: string, remindAt: number | null) => Promise<void>;
  onUpdateTodo: (input: UpdateTodoInput) => Promise<void>;
  onToggleTodo: (id: string) => Promise<void>;
  onDeleteTodo: (id: string) => Promise<void>;
  onClearCompletedTodos: () => Promise<void>;
  onSortTodosByTime: () => Promise<void>;
  onDismissNotification: (id: string) => Promise<void>;
  onActivateNotification: (id: string) => void;
  onReplyNotification: (id: string, text: string) => Promise<NotificationReplyResult>;
  onClearNotifications: () => Promise<void>;
  onDownloadCommand: (command: DownloadCommand) => void;
  onFocusNativeProgress: (hwnd: number) => void;
  onDismissNativeProgress: (id: string) => void;
  onMediaCommand: (command: MediaCommand) => void;
  onDismissBuild: () => Promise<void>;
}

export function ExpandedView({
  clock,
  now,
  tabs,
  activeTab,
  height,
  onFit,
  onOpenSearch,
  onOpenSettings,
  onSelectTab,
  todos,
  notifications,
  downloads,
  nativeProgress,
  mediaBackdropUrl,
  mediaOrbitalEdgeUrl,
  mediaAccent,
  mediaCoverCard,
  build,
  chromeIconDataUrl,
  antigravityIconDataUrl,
  inlineRepliesEnabled = true,
  todoInputRef,
  settings,
  mixerOpen,
  onMixerOpen,
  onDim,
  onInputFocusChange,
  onAddTodo,
  onUpdateTodo,
  onToggleTodo,
  onDeleteTodo,
  onClearCompletedTodos,
  onSortTodosByTime,
  onDismissNotification,
  onActivateNotification,
  onReplyNotification,
  onClearNotifications,
  onDownloadCommand,
  onFocusNativeProgress,
  onDismissNativeProgress,
  onMediaCommand,
  onDismissBuild,
}: ExpandedViewProps) {
  const long = settings.islandShape === 'length';
  const tabRefs = useRef<Partial<Record<IslandTab, HTMLButtonElement | null>>>({});
  const todosRef = useRef<HTMLDivElement | null>(null);
  const inboxRef = useRef<HTMLDivElement | null>(null);
  const clipboardRef = useRef<HTMLDivElement | null>(null);
  const mediaSessions = useMediaStore((s) => s.sessions);
  const [viewedDoneKey, setViewedDoneKey] = useState<string | null>(null);
  /** The control center uses the header itself. */
  const [cardOpen, setCardOpen] = useState(false);

  const pendingCount = todos.filter((t) => !t.completed).length;
  const unreadCount = notifications.filter((n) => !n.read).length;
  const activeDownloadCount = downloads.items.filter((d) => d.state === 'in_progress').length;
  const activeNativeCount = nativeProgress.filter((p) => p.state !== 'complete').length;
  const activeTransferCount = activeDownloadCount + activeNativeCount;
  const isAnyMediaPlaying = mediaSessions.some((s) => s.status === 'playing');
  const isBuildActive = Boolean(build?.active && build.state !== 'idle');
  const buildDoneKey =
    build?.active && build.state === 'done'
      ? `${build.sessionTitle}:${build.finishedAt ?? build.startedAt}`
      : null;

  useEffect(() => {
    if (buildDoneKey && activeTab === 'build') {
      setViewedDoneKey(buildDoneKey);
    }
  }, [activeTab, buildDoneKey]);

  const showBuildTabDot =
    isBuildActive &&
    build !== null &&
    (build.state === 'running' ||
      build.state === 'error' ||
      (build.state === 'done' && buildDoneKey !== viewedDoneKey));

  const badges: Partial<Record<IslandTab, { text: string; color: string; pulse?: boolean }>> = {};
  if (activeTransferCount > 0) {
    badges.inbox = { text: `${activeTransferCount} active transfer`, color: '#0A84FF' };
  } else if (unreadCount > 0) {
    badges.inbox = { text: `${unreadCount} unread`, color: '#0A84FF' };
  }
  if (isAnyMediaPlaying) badges.media = { text: 'playing', color: mediaAccent };
  if (showBuildTabDot && build) {
    badges.build = {
      text: build.state,
      color:
        build.state === 'error'
          ? '#FF453A'
          : build.state === 'running'
            ? agentAccent(build.agent)
            : '#30D158',
      pulse: build.state === 'running',
    };
  }

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const idx = tabs.indexOf(activeTab);
    const delta = e.key === 'ArrowRight' ? 1 : -1;
    const next = tabs[(idx + delta + tabs.length) % tabs.length];
    onSelectTab(next);
    tabRefs.current[next]?.focus();
  };

  // The panels grow with their content up to a cap that never depends on the island's own height,
  // so measuring them cannot loop. Waiting for a quiet moment sends one height per change, not one per frame.
  useLayoutEffect(() => {
    const todosEl = todosRef.current;
    const inboxEl = inboxRef.current;
    const clipboardEl = clipboardRef.current;
    if (!todosEl || !inboxEl || !clipboardEl) return;
    const measure = () => {
      // Computed style ignores the opening scale animation and keeps fractions.
      const fit = (el: HTMLElement) =>
        Math.ceil(parseFloat(getComputedStyle(el).height)) + CHROME_HEIGHT;
      onFit({ todos: fit(todosEl), inbox: fit(inboxEl), clipboard: fit(clipboardEl) });
    };
    measure();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(measure, 40);
    });
    observer.observe(todosEl);
    observer.observe(inboxEl);
    observer.observe(clipboardEl);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [onFit]);

  const dockTab = (tab: IslandTab) => {
    const { label, Icon } = DOCK[tab];
    const selected = activeTab === tab;
    const badge = badges[tab];
    const count = tab === 'todos' && pendingCount > 0 ? pendingCount : null;
    return (
      <button
        key={tab}
        ref={(el) => {
          tabRefs.current[tab] = el;
        }}
        type="button"
        role="tab"
        title={selected ? undefined : label}
        id={`tab-${tab}`}
        aria-label={[label, count && `${count} left`, badge?.text].filter(Boolean).join(', ')}
        aria-selected={selected}
        aria-controls={`panel-${tab}`}
        tabIndex={selected ? 0 : -1}
        onClick={() => onSelectTab(tab)}
        onKeyDown={handleTabKeyDown}
        className={`dock-tab relative flex h-7 cursor-pointer items-center rounded-full border-0 bg-transparent px-[6px] text-[11.5px] font-medium transition-colors ${
          selected ? 'text-white/95' : 'text-white/55 hover:text-white/95'
        }`}
      >
        <span aria-hidden="true" className="dock-thumb absolute inset-0 rounded-full bg-[#1A1A1E]" />
        <span className="relative">
          <Icon size={16} weight={selected ? 'fill' : 'bold'} aria-hidden="true" />
          {badge && (
            <span
              className={`absolute -right-[3px] -top-[2px] h-1.5 w-1.5 rounded-full ${
                badge.pulse ? 'build-dot-active' : ''
              }`}
              style={{ backgroundColor: badge.color }}
            />
          )}
        </span>
        <span className="dock-label relative">
          <span>{label}</span>
        </span>
        {count && (
          <span className="tabular-nums-tight relative ml-1 text-[10.5px] text-white/55">
            {count}
          </span>
        )}
      </button>
    );
  };

  return (
    <div
      role="dialog"
      aria-label="Dynamic Island control panel"
      style={{ height }}
      className="flex w-[432px] flex-col gap-2.5 p-3 long:w-[664px]"
    >
      <header
        data-gone={cardOpen || undefined}
        inert={cardOpen}
        className="control-part control-under flex h-[34px] shrink-0 items-center gap-1.5 px-0.5"
      >
        {/* One line high, so a date without room for all of it wraps out of sight. */}
        <div className="flex h-4 min-w-0 flex-1 flex-wrap items-center gap-x-1.5 overflow-hidden">
          <span className="tabular-clock shrink-0 text-[14px] font-semibold leading-4">
            <span className="text-white/95">{clock.hhmm}</span>
            {clock.ss ? <span className="text-white/55">:{clock.ss}</span> : null}
            {clock.ampm ? (
              <span className="ml-1 text-[10.5px] font-semibold tracking-wide text-white/55">
                {clock.ampm}
              </span>
            ) : null}
          </span>
          <span className="whitespace-nowrap text-[11.5px] font-medium leading-4 text-white/55">
            {clock.dateLabel}
          </span>
        </div>

        <div
          role="tablist"
          aria-label="Panel view"
          className="flex h-[34px] shrink-0 items-center rounded-full bg-[#0E0E11] p-[3px]"
        >
          {tabs.map(dockTab)}
        </div>
        <button
          type="button"
          onClick={onOpenSearch}
          aria-label="Search files"
          title="Search files"
          className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-white/55 transition-colors hover:bg-white/[0.08] hover:text-white/95"
        >
          <MagnifyingGlass size={16} weight="bold" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Settings"
          title="Settings"
          className="-mr-0.5 flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/55 transition-colors hover:bg-white/[0.08] hover:text-white/95"
        >
          <GearSix size={17} weight="fill" aria-hidden="true" />
        </button>
      </header>

      {/* All tab panels remain persistently mounted for zero first-switch jank (GPU-only toggling) */}
      <div
        // In the control center a network or device grows past this box, over the whole island.
        className={`relative min-h-0 flex-1 ${activeTab === 'control' ? '' : 'overflow-hidden'}`}
      >
        <motion.div
          key="control"
          id="panel-control"
          role="tabpanel"
          aria-labelledby="tab-control"
          aria-hidden={activeTab !== 'control'}
          animate={{
            opacity: activeTab === 'control' ? 1 : 0,
            y: activeTab === 'control' ? 0 : 4,
          }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: activeTab === 'control' ? 'auto' : 'none',
            visibility: activeTab === 'control' ? 'visible' : 'hidden',
            transform: 'translate3d(0,0,0)',
          }}
        >
          <ControlPanel
            active={activeTab === 'control'}
            settings={settings}
            mixerOpen={mixerOpen}
            onMixerOpen={onMixerOpen}
            onDim={onDim}
            onCard={setCardOpen}
            onInputFocusChange={onInputFocusChange}
            onMediaCommand={onMediaCommand}
          />
        </motion.div>

        <motion.div
          ref={todosRef}
          key="todos"
          id="panel-todos"
          role="tabpanel"
          aria-labelledby="tab-todos"
          aria-hidden={activeTab !== 'todos'}
          animate={{
            opacity: activeTab === 'todos' ? 1 : 0,
            y: activeTab === 'todos' ? 0 : 4,
          }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          style={{
            position: 'absolute',
            inset: long ? 0 : '0 0 auto',
            maxHeight: 356 - CHROME_HEIGHT,
            pointerEvents: activeTab === 'todos' ? 'auto' : 'none',
            visibility: activeTab === 'todos' ? 'visible' : 'hidden',
            transform: 'translate3d(0,0,0)',
          }}
          className="flex flex-col"
        >
          <TodoPanel
            long={long}
            todos={todos}
            now={now}
            inputRef={todoInputRef}
            onInputFocusChange={onInputFocusChange}
            onAddTodo={onAddTodo}
            onUpdateTodo={onUpdateTodo}
            onToggleTodo={onToggleTodo}
            onDeleteTodo={onDeleteTodo}
            onClearCompletedTodos={onClearCompletedTodos}
            onSortTodosByTime={onSortTodosByTime}
          />
        </motion.div>

        <motion.div
          ref={inboxRef}
          key="inbox"
          id="panel-inbox"
          role="tabpanel"
          aria-labelledby="tab-inbox"
          aria-hidden={activeTab !== 'inbox'}
          animate={{
            opacity: activeTab === 'inbox' ? 1 : 0,
            y: activeTab === 'inbox' ? 0 : 4,
          }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          style={{
            position: 'absolute',
            inset: long ? 0 : '0 0 auto',
            maxHeight: 336 - CHROME_HEIGHT,
            pointerEvents: activeTab === 'inbox' ? 'auto' : 'none',
            visibility: activeTab === 'inbox' ? 'visible' : 'hidden',
            transform: 'translate3d(0,0,0)',
          }}
          className="flex flex-col"
        >
          <InboxPanel
            active={activeTab === 'inbox'}
            notifications={notifications}
            downloads={downloads}
            nativeProgress={nativeProgress}
            chromeIconDataUrl={chromeIconDataUrl}
            inlineRepliesEnabled={inlineRepliesEnabled}
            now={now}
            clock={settings.clockFormat}
            onDismiss={onDismissNotification}
            onActivateNotification={onActivateNotification}
            onReplyNotification={onReplyNotification}
            onClearAll={onClearNotifications}
            onDownloadCommand={onDownloadCommand}
            onFocusNativeProgress={onFocusNativeProgress}
            onDismissNativeProgress={onDismissNativeProgress}
          />
        </motion.div>

        <motion.div
          ref={clipboardRef}
          key="clipboard"
          id="panel-clipboard"
          role="tabpanel"
          aria-labelledby="tab-clipboard"
          aria-hidden={activeTab !== 'clipboard'}
          animate={{
            opacity: activeTab === 'clipboard' ? 1 : 0,
            y: activeTab === 'clipboard' ? 0 : 4,
          }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          style={{
            position: 'absolute',
            inset: long ? 0 : '0 0 auto',
            maxHeight: 356 - CHROME_HEIGHT,
            pointerEvents: activeTab === 'clipboard' ? 'auto' : 'none',
            visibility: activeTab === 'clipboard' ? 'visible' : 'hidden',
            transform: 'translate3d(0,0,0)',
          }}
          className="flex flex-col"
        >
          <ShelfPanel active={activeTab === 'clipboard'} onInputFocusChange={onInputFocusChange} />
        </motion.div>

        <motion.div
          key="media"
          id="panel-media"
          role="tabpanel"
          aria-labelledby="tab-media"
          aria-hidden={activeTab !== 'media'}
          animate={{
            opacity: activeTab === 'media' ? 1 : 0,
            y: activeTab === 'media' ? 0 : 4,
          }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: activeTab === 'media' ? 'auto' : 'none',
            visibility: activeTab === 'media' ? 'visible' : 'hidden',
            transform: 'translate3d(0,0,0)',
          }}
          className="h-full"
        >
          <MediaPanel
            now={now}
            isActive={activeTab === 'media'}
            backdropUrl={mediaBackdropUrl}
            orbitalEdgeUrl={mediaOrbitalEdgeUrl}
            accentColor={mediaAccent}
            coverCard={mediaCoverCard}
            showLyrics={settings.showLyrics}
            bridgeConnected={downloads.bridgeConnected}
            chromeMediaCount={downloads.chromeMediaCount}
            onCommand={onMediaCommand}
          />
        </motion.div>

        <motion.div
          key="build"
          id="panel-build"
          role="tabpanel"
          aria-labelledby="tab-build"
          aria-hidden={activeTab !== 'build'}
          animate={{
            opacity: activeTab === 'build' ? 1 : 0,
            y: activeTab === 'build' ? 0 : 4,
          }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: activeTab === 'build' ? 'auto' : 'none',
            visibility: activeTab === 'build' ? 'visible' : 'hidden',
            transform: 'translate3d(0,0,0)',
          }}
          className="h-full"
        >
          <BuildPanel
            build={build}
            antigravityIconDataUrl={antigravityIconDataUrl}
            now={now}
            onDismiss={onDismissBuild}
          />
        </motion.div>
      </div>
    </div>
  );
}
