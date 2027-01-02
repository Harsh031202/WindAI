import { WarningCircle } from '@phosphor-icons/react';
import { Button, Title, WindowButtons } from './Parts';

export function ErrorStep({
  title,
  message,
  onBack,
  onRetry,
}: {
  title: string;
  message: string;
  onBack: () => void;
  onRetry: () => void;
}) {
  return (
    <div className="p-5">
      <WindowButtons />
      <div className="flex items-center gap-3 px-1 pr-20">
        <WarningCircle size={40} weight="fill" className="shrink-0 text-[#FF453A]" aria-hidden="true" />
        <Title>{title}</Title>
      </div>
      <p
        role="alert"
        className="m-0 mt-4 max-h-[150px] select-text overflow-y-auto break-words rounded-[20px] bg-[#141417] p-4 text-[13px] leading-relaxed text-[#C4C4CC]"
      >
        {message}
      </p>
      <div className="mt-3.5 flex gap-2">
        <Button look="quiet" onClick={onBack} className="flex-1">
          Back
        </Button>
        <Button onClick={onRetry} className="flex-[2]">
          Try again
        </Button>
      </div>
    </div>
  );
}
