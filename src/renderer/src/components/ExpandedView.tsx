import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { GearSix } from '@phosphor-icons/react';
import { motion } from 'motion/react';
import { ISLAND_SPRING } from '@renderer/motion';
import { useMediaStore } from '@renderer/store/mediaStore';
import type { ClockParts } from '@renderer/utils/time';
import type {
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
import { BuildPanel } from './BuildPanel';
import { InboxPanel } from './InboxPanel';
import { MediaPanel } from './MediaPanel';
import { TodoPanel } from './TodoPanel';

export type IslandTab = 'todos' | 'inbox' | 'media' | 'build';

/** Everything around a panel: 12px padding twice, the 34px header and the 10px gap. */
const CHROME_HEIGHT = 68;
/** Open height of the tabs that do not size themselves to their content. */
export const PANEL_HEIGHT = 284;

export interface FitHeights {
  todos?: number;
  inbox?: number;
}

const TAB_LABELS: Record<IslandTab, string> = {
  todos: 'Tasks',
  inbox: 'Inbox',
  media: 'Media',
  build: 'Build',
};

interface ExpandedViewProps {
  clock: ClockParts;
  now: number;
  tabs: IslandTab[];
  activeTab: IslandTab;
  /** Open height of the whole island. */
  height: number;
  /** Open heights that fit the Tasks and Inbox content; must be a stable function. */
  onFit: (heights: FitHeights) => void;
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
  const tabRefs = useRef<Partial<Record<IslandTab, HTMLButtonElement | null>>>({});
  const todosRef = useRef<HTMLDivElement | null>(null);
  const inboxRef = useRef<HTMLDivElement | null>(null);
  const mediaSessions = useMediaStore((s) => s.sessions);
  const [viewedDoneKey, setViewedDoneKey] = useState<string | null>(null);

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
    if (!todosEl || !inboxEl) return;
    const measure = () => {
      // Computed style ignores the opening scale animation and keeps fractions.
      const fit = (el: HTMLElement) =>
        Math.ceil(parseFloat(getComputedStyle(el).height)) + CHROME_HEIGHT;
      onFit({ todos: fit(todosEl), inbox: fit(inboxEl) });
    };
    measure();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(measure, 40);
    });
    observer.observe(todosEl);
    observer.observe(inboxEl);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [onFit]);


  return (
    <div
      role="dialog"
      aria-label="Dynamic Island control panel"
      style={{ height }}
      className="flex w-[432px] flex-col gap-2.5 p-3"
    >
      <header className="flex h-[34px] shrink-0 items-center gap-1.5 px-0.5">
        <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="tabular-clock shrink-0 text-[14px] font-semibold leading-none">
            <span className="text-white/95">{clock.hhmm}</span>
            {clock.ss ? <span className="text-white/55">:{clock.ss}</span> : null}
            {clock.ampm ? (
              <span className="ml-1 text-[10.5px] font-semibold tracking-wide text-white/55">
                {clock.ampm}
              </span>
            ) : null}
          </span>
          <span className="truncate text-[11.5px] font-medium leading-none text-white/55">
            {clock.dateLabel}
          </span>
        </div>

        <div
          role="tablist"
          aria-label="Panel view"
          className="flex shrink-0 items-center rounded-[20px] bg-[#0E0E11] p-1"
        >
          {tabs.map((tab) => {
            const selected = activeTab === tab;
            return (
              <button
                key={tab}
                ref={(el) => {
                  tabRefs.current[tab] = el;
                }}
                type="button"
                role="tab"
                id={`tab-${tab}`}
                aria-selected={selected}
                aria-controls={`panel-${tab}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => onSelectTab(tab)}
                onKeyDown={handleTabKeyDown}
                className="relative cursor-pointer rounded-[16px] border-0 bg-transparent px-2.5 py-1 text-[11.5px] font-medium transition-colors"
              >
                {selected && (
                  <motion.span
                    layoutId="island-segment-thumb"
                    transition={ISLAND_SPRING}
                    aria-hidden="true"
                    className="absolute inset-0 rounded-[16px] bg-[#1A1A1E]"
                  />
                )}
                <span
                  className={`relative z-10 flex items-center gap-1 ${
                    selected ? 'text-white/95' : 'text-white/55 hover:text-white/95'
                  }`}
                >
                  <span>{TAB_LABELS[tab]}</span>
                  {tab === 'todos' && pendingCount > 0 && (
                    <span className="tabular-nums-tight text-[10.5px] text-white/55">
                      {pendingCount}
                    </span>
                  )}
                  {tab === 'inbox' && (unreadCount > 0 || activeTransferCount > 0) && (
                    <span
                      aria-label={
                        activeTransferCount > 0
                          ? `${activeTransferCount} active transfer`
                          : `${unreadCount} unread`
                      }
                      className="h-1.5 w-1.5 rounded-full bg-[#0A84FF]"
                    />
                  )}
                  {tab === 'media' && isAnyMediaPlaying && (
                    <span
                      aria-label="Playing"
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: mediaAccent }}
                    />
                  )}
                  {tab === 'build' && showBuildTabDot && build && (
                    <span
                      aria-label={build.state}
                      className={`h-1.5 w-1.5 rounded-full ${
                        build.state === 'error'
                          ? 'bg-[#FF453A]'
                          : build.state === 'running'
                            ? 'build-dot-active bg-[#0A84FF]'
                            : 'bg-[#30D158]'
                      }`}
                    />
                  )}
                </span>
              </button>
            );
          })}
        </div>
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

      {/* All 4 tab panels remain persistently mounted for zero first-switch jank (GPU-only toggling) */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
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
            inset: '0 0 auto',
            maxHeight: 356 - CHROME_HEIGHT,
            pointerEvents: activeTab === 'todos' ? 'auto' : 'none',
            visibility: activeTab === 'todos' ? 'visible' : 'hidden',
            transform: 'translate3d(0,0,0)',
          }}
          className="flex flex-col"
        >
          <TodoPanel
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
            inset: '0 0 auto',
            maxHeight: 336 - CHROME_HEIGHT,
            pointerEvents: activeTab === 'inbox' ? 'auto' : 'none',
            visibility: activeTab === 'inbox' ? 'visible' : 'hidden',
            transform: 'translate3d(0,0,0)',
          }}
          className="flex flex-col"
        >
          <InboxPanel
            notifications={notifications}
            downloads={downloads}
            nativeProgress={nativeProgress}
            chromeIconDataUrl={chromeIconDataUrl}
            inlineRepliesEnabled={inlineRepliesEnabled}
            now={now}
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
