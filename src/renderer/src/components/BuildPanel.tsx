import type { CSSProperties } from 'react';
import { CheckCircle, X, XCircle } from '@phosphor-icons/react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ISLAND_SPRING } from '@renderer/motion';
import { formatElapsedMMSS } from '@renderer/utils/time';
import type { BuildSession, BuildTaskItem } from '@shared/types';
import { showNextBuild } from '../../tauriBridge';
import { AgentLogo, agentAccent } from './AgentLogo';
import { AntigravityLogo } from './AntigravityLogo';

interface BuildPanelProps {
  build: BuildSession | null;
  antigravityIconDataUrl?: string | null;
  now: number;
  onDismiss: () => Promise<void>;
}

function MatrixLoader({ color }: { color: string }) {
  const delays = ['0s', '0.18s', '0.54s', '0.36s'];
  return (
    <span
      aria-hidden="true"
      className="grid h-[15px] w-[15px] shrink-0 grid-cols-2 place-items-center gap-[2px] p-[1px]"
    >
      {delays.map((delay, i) => (
        <span
          key={i}
          className="matrix-dot block h-[4.5px] w-[4.5px] rounded-full"
          style={{
            backgroundColor: color,
            animationDelay: delay,
          }}
        />
      ))}
    </span>
  );
}

function TaskStatusIndicator({
  task,
  build,
  reducedMotion,
}: {
  task: BuildTaskItem;
  build: BuildSession;
  reducedMotion: boolean;
}) {
  const accent = agentAccent(build.agent);
  const sessionDone = build.state === 'done';
  // Claude can end its turn with steps left, and says so. Antigravity's end means that all is done.
  const allDone = sessionDone && build.agent !== 'claude';

  if (task.status === 'done' || (allDone && task.status !== 'error')) {
    return (
      <motion.span
        initial={reducedMotion ? false : { scale: 0.7, opacity: 0.6 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: 'spring', stiffness: 520, damping: 24 }}
        className="flex h-[16px] w-[16px] shrink-0 items-center justify-center"
      >
        <CheckCircle
          size={16}
          weight="fill"
          color={sessionDone ? '#30D158' : accent}
          aria-hidden="true"
        />
      </motion.span>
    );
  }

  if (task.status === 'in_progress' && (build.state === 'running' || build.agent !== 'claude')) {
    return <MatrixLoader color={accent} />;
  }

  if (task.status === 'error') {
    return (
      <span className="flex h-[16px] w-[16px] shrink-0 items-center justify-center">
        <XCircle size={16} weight="fill" color="#FF453A" aria-hidden="true" />
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      className="block h-[15px] w-[15px] shrink-0 rounded-full border-[1.5px] border-white/25"
    />
  );
}

export function BuildPanel({
  build,
  antigravityIconDataUrl,
  now,
  onDismiss,
}: BuildPanelProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const officialIcon = build?.antigravityIconDataUrl ?? antigravityIconDataUrl ?? null;

  if (!build || !build.active || build.state === 'idle') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1.5 rounded-[20px] bg-[#0E0E11] py-6 text-center">
        <AntigravityLogo
          size={24}
          iconDataUrl={officialIcon}
          className="opacity-45 grayscale"
        />
        <p className="m-0 text-[12px] font-medium text-white/45">No Active Build</p>
        <p className="tabular-nums-tight m-0 text-[11px] text-white/30">
          MCP Ready :48921
        </p>
      </div>
    );
  }

  const isRunning = build.state === 'running';
  const isError = build.state === 'error';
  const isDone = build.state === 'done';
  const agentHex = agentAccent(build.agent);
  const accentHex = isError ? '#FF453A' : isDone ? '#30D158' : agentHex;
  const others = build.others ?? 0;
  const pillBg = isError
    ? 'rgba(255, 69, 58, 0.16)'
    : isDone
      ? 'rgba(48, 209, 88, 0.16)'
      : `${agentHex}29`;

  const totalCount = build.tasks.length;
  const doneCount = build.tasks.filter((t) => t.status === 'done').length;
  const progressPct =
    totalCount > 0
      ? Math.min(100, Math.max(0, (doneCount / totalCount) * 100))
      : isDone || isError
        ? 100
        : 0;

  const endMs = isRunning ? now : (build.finishedAt ?? now);
  const elapsedLabel = formatElapsedMMSS(build.startedAt, endMs);

  const livePhrase = build.liveActivity?.trim() || 'Thinking...';

  return (
    <div className="flex h-full min-h-0 flex-col justify-between overflow-hidden rounded-[20px] bg-[#0E0E11] p-3.5 long:grid long:grid-cols-[184px_minmax(0,1fr)] long:grid-rows-[1fr_auto] long:gap-x-[18px] long:px-4">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 long:flex-col long:items-start long:justify-start">
        <div className="flex min-w-0 items-center gap-2 long:w-full">
          <AgentLogo
            agent={build.agent}
            active={isRunning && !build.waiting}
            size={18}
            iconDataUrl={officialIcon}
          />
          <span className="truncate text-[12.5px] font-semibold tracking-[-0.015em] text-white/95">
            {build.sessionTitle}
          </span>
          {totalCount > 0 && (
            <span
              className="tabular-nums-tight shrink-0 rounded-full px-1.5 py-0.5 text-[10.5px] font-semibold leading-none"
              style={{
                backgroundColor: pillBg,
                color: accentHex,
              }}
            >
              {doneCount}/{totalCount}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {others > 0 && (
            <button
              type="button"
              onClick={() => void showNextBuild()}
              aria-label={`Show the next running session, ${others} more`}
              title="Show the next running session"
              className="tabular-nums-tight h-5 cursor-pointer rounded-full border-0 bg-[#1A1A1E] px-2 text-[10.5px] font-semibold leading-none text-white/70 transition-colors hover:bg-[#2C2C2E] hover:text-white/95"
            >
              +{others}
            </button>
          )}
          <span className="tabular-clock text-[11.5px] font-medium text-white/55">
            {elapsedLabel}
          </span>
          {!isRunning && (
            <button
              type="button"
              onClick={() => void onDismiss()}
              aria-label="Clear build session"
              title="Clear"
              className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-full border-0 bg-[#1A1A1E] text-white/55 transition-colors hover:bg-[#2C2C2E] hover:text-white/95"
            >
              <X size={11} weight="bold" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Lined-Up Task Queue */}
      <div
        style={{ '--rows': Math.ceil(totalCount / 2) || 1 } as CSSProperties}
        className="island-scroll my-2 min-h-0 flex-1 space-y-2 overflow-y-auto pr-0.5 long:col-start-2 long:row-span-2 long:row-start-1 long:my-0 long:grid long:grid-flow-col long:grid-cols-2 long:grid-rows-[repeat(var(--rows),30px)] long:content-[safe_center] long:gap-x-4 long:space-y-0 long:border-l long:border-white/[0.08] long:pl-[18px]"
      >
        {totalCount > 0 ? (
          build.tasks.map((task) => {
            const labelClass =
              task.status === 'in_progress'
                ? 'font-medium text-white/95'
                : task.status === 'done'
                  ? 'font-normal text-white/55'
                  : task.status === 'error'
                    ? 'font-medium text-[#FF453A]'
                    : 'font-normal text-white/80';

            return (
              <div key={task.id} className="flex min-w-0 items-center gap-2.5">
                <TaskStatusIndicator
                  task={task}
                  build={build}
                  reducedMotion={prefersReducedMotion}
                />
                <span className={`truncate text-[13px] leading-snug ${labelClass}`}>
                  {task.label}
                </span>
              </div>
            );
          })
        ) : (
          <div className="flex h-full min-h-[54px] items-center gap-2.5 long:col-span-2 long:min-h-0">
            {isDone ? (
              <CheckCircle size={18} weight="fill" color="#30D158" aria-hidden="true" />
            ) : isError ? (
              <XCircle size={18} weight="fill" color="#FF453A" aria-hidden="true" />
            ) : (
              <MatrixLoader color={agentHex} />
            )}
            <span className="truncate text-[13px] font-medium text-white/90">
              {build.sessionTitle}
            </span>
          </div>
        )}
      </div>

      {/* Real-Time Agent Step Ticker + Progress Bar */}
      <div className="shrink-0 pt-2">
        <div className="flex h-[16px] min-w-0 items-center gap-1.5 overflow-hidden">
          {isRunning ? (
            <>
              <span
                aria-hidden="true"
                className={`h-[5px] w-[5px] shrink-0 rounded-full ${build.waiting ? '' : 'build-dot-active'}`}
                style={{ backgroundColor: agentHex }}
              />
              <AnimatePresence mode="wait" initial={false}>
                <motion.span
                  key={livePhrase}
                  initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
                  transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
                  className="truncate text-[11.5px] font-medium leading-none text-white/65"
                >
                  {livePhrase}
                </motion.span>
              </AnimatePresence>
            </>
          ) : isDone ? (
            <span className="text-[11.5px] font-medium leading-none text-[#30D158]">
              Finished
            </span>
          ) : (
            <span className="text-[11.5px] font-medium leading-none text-[#FF453A]">
              Stopped
            </span>
          )}
        </div>

        <div
          role="progressbar"
          aria-label="Build task queue progress"
          aria-valuemin={0}
          aria-valuemax={Math.max(1, totalCount)}
          aria-valuenow={totalCount > 0 ? doneCount : isDone || isError ? 1 : 0}
          className="mt-2 h-[3px] w-full overflow-hidden rounded-full bg-white/[0.12]"
        >
          <motion.div
            className="h-full rounded-full"
            initial={false}
            animate={{ width: `${progressPct}%` }}
            transition={ISLAND_SPRING}
            style={{ backgroundColor: accentHex }}
          />
        </div>
      </div>
    </div>
  );
}
