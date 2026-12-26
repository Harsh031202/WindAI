import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import type { notifButtons } from '@renderer/utils/notifButtons';

interface NotifButtonsProps {
  id: string;
  buttons: ReturnType<typeof notifButtons>;
  onReply: () => void;
  /** The notification has been dealt with. */
  onDone?: () => void;
  className?: string;
}

const READ_LABEL = {
  idle: 'Mark as read',
  busy: 'Marking…',
  done: 'Read',
  failed: "Couldn't mark, try again",
};

export function NotifButtons({ id, buttons, onReply, onDone, className = '' }: NotifButtonsProps) {
  const [reading, setReading] = useState<keyof typeof READ_LABEL>('idle');
  const [copy, setCopy] = useState<'idle' | 'done' | 'failed'>('idle');
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timerRef.current), []);

  const later = (run: () => void, ms: number) => {
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(run, ms);
  };

  const markRead = async () => {
    if (reading === 'busy' || reading === 'done') return;
    setReading('busy');
    const result = await window.islandAPI.markChatRead(id).catch(() => ({ ok: false }));
    setReading(result.ok ? 'done' : 'failed');
    if (result.ok && onDone) later(onDone, 900);
  };

  const copyCode = async () => {
    const ok = await window.islandAPI.copyMailCode(id).catch(() => false);
    setCopy(ok ? 'done' : 'failed');
    later(() => setCopy('idle'), 1800);
  };

  const openLink = async () => {
    if (await window.islandAPI.openMailLink(id).catch(() => false)) onDone?.();
  };

  return (
    <div
      // The notification around it opens the chat or email on a click and on Enter.
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      className={`mt-2 flex min-w-0 cursor-default items-center gap-1.5 long:mt-0 long:shrink-0 ${className}`}
    >
      {buttons.reply && <Pill onClick={onReply}>Reply</Pill>}
      {buttons.markRead && (
        <Pill onClick={markRead} good={reading === 'done'}>
          {READ_LABEL[reading]}
        </Pill>
      )}
      {buttons.code && (
        <Pill onClick={copyCode} good={copy === 'done'}>
          {copy === 'done' ? 'Copied' : copy === 'failed' ? "Couldn't copy" : `Copy ${buttons.code}`}
        </Pill>
      )}
      {buttons.site && <Pill onClick={openLink}>Open {buttons.site}</Pill>}
    </div>
  );
}

function Pill({
  onClick,
  good = false,
  children,
}: {
  onClick: () => void;
  good?: boolean;
  children: React.ReactNode;
}) {
  return (
    <motion.button
      type="button"
      whileTap={{ scale: 0.94 }}
      onClick={onClick}
      className={`tabular-nums-tight inline-flex shrink-0 cursor-pointer items-center rounded-full border px-3.5 py-1 text-[12px] font-medium leading-none whitespace-nowrap transition-colors long:h-7 long:px-3 ${
        good
          ? 'border-[#30D158]/40 bg-[#30D158]/16 text-[#30D158]'
          : 'border-white/30 bg-white/[0.03] text-white/92 hover:border-white/55 hover:bg-white/[0.09]'
      }`}
    >
      {children}
    </motion.button>
  );
}
