import { AppIcon, Button } from './Parts';

export function StartStep({ version, onCancel, onInstall }: { version: string; onCancel: () => void; onInstall: () => void }) {
  return (
    <div className="p-5 pt-9">
      <div className="flex flex-col items-center text-center">
        <AppIcon size={84} />
        <h1 className="font-display m-0 mt-3 text-[34px] font-extrabold leading-[1.15] tracking-[-0.03em] text-white">
          WindAI {version}
        </h1>
        <p className="m-0 mt-2 text-[15px] leading-normal text-[#B6B6C0]">
          Music, messages, downloads and voice,
          <br />
          right at the top of your screen.
        </p>
      </div>
      <div className="mt-8 flex gap-2">
        <Button look="quiet" onClick={onCancel} className="flex-1">
          Cancel
        </Button>
        <Button onClick={onInstall} className="flex-[2]">
          Install
        </Button>
      </div>
    </div>
  );
}
