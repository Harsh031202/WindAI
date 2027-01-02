import { Microphone } from '@phosphor-icons/react';
import { Button, WindowButtons } from './Parts';

export function VoiceStep({ onAnswer }: { onAnswer: (yes: boolean) => void }) {
  return (
    <div className="p-5 pt-10">
      <WindowButtons />
      <div className="flex flex-col items-center text-center">
        <span className="flex h-16 w-16 items-center justify-center rounded-full bg-[#0A74E8] text-white">
          <Microphone size={32} weight="fill" aria-hidden="true" />
        </span>
        <h1 className="font-display m-0 mt-4 text-[22px] font-bold leading-tight tracking-[-0.02em] text-white">
          Do you want to control your
          <br />
          PC with your microphone?
        </h1>
        <p className="m-0 mt-2.5 text-[13.5px] leading-normal text-[#B6B6C0]">
          Hold Ctrl + Shift + Space and say “open Spotify” or “volume 40”.
          <br />
          The microphone is on only while WindAI listens. English only.
        </p>
      </div>
      <div className="mt-6 flex gap-2">
        <Button look="quiet" onClick={() => onAnswer(false)} className="flex-1">
          No
        </Button>
        <Button onClick={() => onAnswer(true)} className="flex-1">
          Yes
        </Button>
      </div>
      <p className="m-0 mt-3 text-center text-[12px] text-[#9C9CA6]">With Yes, WindAI downloads 292 MB for it.</p>
    </div>
  );
}
