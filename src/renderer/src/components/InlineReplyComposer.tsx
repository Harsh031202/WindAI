import { useEffect, useRef, useState } from 'react';
import { Check, CircleNotch, PaperPlaneRight } from '@phosphor-icons/react';
import { AnimatePresence, motion } from 'motion/react';
import type { NotificationReplyResult } from '@shared/types';

interface InlineReplyComposerProps {
  notificationId: string;
  senderName: string;
  isOpen: boolean;
  manageWindowFocus?: boolean;
  onReply: (id: string, text: string) => Promise<NotificationReplyResult>;
  onOpenChat: () => void;
  onClose: () => void;
  onSent?: () => void;
}

export function InlineReplyComposer({
  notificationId,
  senderName,
  isOpen,
  manageWindowFocus = false,
  onReply,
  onOpenChat,
  onClose,
  onSent,
}: InlineReplyComposerProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [text, setText] = useState('');
  const [phase, setPhase] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (isOpen) {
      setPhase('idle');
      setText('');
      if (manageWindowFocus) {
        window.islandAPI.setFocusable(true);
      }
      const t = setTimeout(() => inputRef.current?.focus(), 40);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [isOpen, manageWindowFocus]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  const submit = async () => {
    const trimmed = text.trim();
    if (!trimmed || phase === 'sending' || phase === 'sent') return;
    setPhase('sending');
    const result = await onReply(notificationId, trimmed).catch(() => ({
      ok: false,
      error: 'Could not send reply',
    }));
    if (result.ok) {
      setPhase('sent');
      setText('');
      closeTimerRef.current = setTimeout(() => {
        if (manageWindowFocus) {
          window.islandAPI.setFocusable(false);
        }
        onClose();
        onSent?.();
      }, 1200);
    } else {
      setPhase('error');
    }
  };

  return (
    <AnimatePresence initial={false}>
      {isOpen && (
        <motion.div
          key="reply-composer"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: 'auto' }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ type: 'spring', stiffness: 420, damping: 34 }}
          onClick={(e) => e.stopPropagation()}
          className="overflow-hidden"
        >
          <div className="pt-2">
            {phase === 'sent' ? (
              <motion.div
                initial={{ opacity: 0, scale: 0.94 }}
                animate={{ opacity: 1, scale: 1 }}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#30D158]/16 px-3 py-1 text-[11.5px] font-semibold text-[#30D158]"
              >
                <Check size={13} weight="bold" aria-hidden="true" />
                <span>Sent</span>
              </motion.div>
            ) : phase === 'error' ? (
              <div className="flex items-center justify-between gap-2 rounded-full bg-white/[0.06] py-1 pr-1.5 pl-3">
                <span className="truncate text-[11.5px] text-white/60">Couldn&apos;t match chat</span>
                <button
                  type="button"
                  onClick={() => {
                    if (manageWindowFocus) {
                      window.islandAPI.setFocusable(false);
                    }
                    onClose();
                    onOpenChat();
                  }}
                  className="shrink-0 cursor-pointer rounded-full border-0 bg-[#0A84FF]/16 px-2.5 py-1 text-[11px] font-semibold text-[#0A84FF] transition-colors hover:bg-[#0A84FF]/24"
                >
                  Open chat to reply
                </button>
              </div>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void submit();
                }}
                className="flex items-center gap-1.5"
              >
                <input
                  ref={inputRef}
                  type="text"
                  value={text}
                  disabled={phase === 'sending'}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      if (manageWindowFocus) {
                        window.islandAPI.setFocusable(false);
                      }
                      onClose();
                    }
                  }}
                  placeholder={`Reply to ${senderName}...`}
                  aria-label={`Reply to ${senderName}`}
                  className="min-w-0 flex-1 rounded-full border-0 bg-white/[0.06] px-3 py-1.5 text-[12.5px] text-white/95 placeholder:text-white/38 outline-none focus:bg-white/[0.09]"
                />
                <motion.button
                  type="submit"
                  whileTap={{ scale: 0.9 }}
                  disabled={!text.trim() || phase === 'sending'}
                  aria-label="Send reply"
                  className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-[#0A84FF] text-white transition-opacity hover:bg-[#1a8eff] disabled:cursor-default disabled:opacity-35"
                >
                  {phase === 'sending' ? (
                    <CircleNotch size={13} weight="bold" className="animate-spin" aria-hidden="true" />
                  ) : (
                    <PaperPlaneRight size={13} weight="fill" aria-hidden="true" />
                  )}
                </motion.button>
              </form>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
