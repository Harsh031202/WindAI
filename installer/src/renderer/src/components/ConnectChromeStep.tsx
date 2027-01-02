import type { ReactNode } from 'react';
import { useState } from 'react';
import chromeUrl from '../assets/chrome-official.png';
import { Button, Done, Title, WindowButtons } from './Parts';

const Name = ({ children }: { children: ReactNode }) => <strong className="font-semibold text-white">{children}</strong>;

const ADDRESS = 'chrome://extensions';

interface ConnectChromeStepProps {
  folder: string;
  connected: boolean;
  onLater: () => void;
  onOpenChrome: () => void;
}

/** Goes on by itself once the extension is there. */
export function ConnectChromeStep({ folder, connected, onLater, onOpenChrome }: ConnectChromeStepProps) {
  const [copied, setCopied] = useState('');
  const copy = (text: string) => {
    navigator.clipboard.writeText(text).then(
      () => setCopied(text),
      () => setCopied(''),
    );
  };

  // Chrome does not let another program open this page, so the address has to be pasted.
  const steps: { text: ReactNode; copies?: string }[] = [
    {
      text: (
        <>
          Click <Name>Open Chrome</Name> below
        </>
      ),
    },
    {
      text: (
        <>
          Paste <Name>{ADDRESS}</Name> into the search bar and press <Name>Enter</Name>
        </>
      ),
      copies: ADDRESS,
    },
    {
      text: (
        <>
          Turn on <Name>Developer mode</Name>, top right
        </>
      ),
    },
    {
      text: (
        <>
          Copy the folder, click <Name>Load unpacked</Name>
        </>
      ),
      copies: folder,
    },
    {
      text: (
        <>
          Press <Name>Ctrl + V</Name>, then <Name>Select Folder</Name>
        </>
      ),
    },
  ];

  return (
    <div className="p-5">
      <WindowButtons />
      <div className="flex h-11 items-center gap-3.5 px-1 pr-20">
        {connected ? <Done size={40} /> : <img src={chromeUrl} alt="" draggable={false} className="h-10 w-10" />}
        <Title sub={connected ? undefined : 'Goes on by itself once it works'}>
          {connected ? 'Chrome is connected' : 'Connect Chrome'}
        </Title>
      </div>
      <ol className="m-0 mt-4 flex list-none flex-col rounded-[20px] bg-[#141417] px-4 py-2">
        {steps.map(({ text, copies }, i) => (
          <li key={i} className="flex min-h-[46px] items-center gap-3 py-1 text-[13.5px] leading-snug text-[#C4C4CC]">
            <span className="tabular-nums-clean flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-[#2A2A31] text-[12px] font-semibold text-white">
              {i + 1}
            </span>
            <span className="min-w-0 flex-1">{text}</span>
            {copies && (
              <Button look="inRow" onClick={() => copy(copies)} className="w-[82px]">
                {copied === copies ? 'Copied' : 'Copy'}
              </Button>
            )}
          </li>
        ))}
      </ol>
      <div className="mt-3.5 flex gap-2">
        <Button look="quiet" onClick={onLater} className="flex-1">
          Later
        </Button>
        <Button
          onClick={() => {
            copy(ADDRESS);
            onOpenChrome();
          }}
          className="flex-[2]"
        >
          Open Chrome
        </Button>
      </div>
    </div>
  );
}
