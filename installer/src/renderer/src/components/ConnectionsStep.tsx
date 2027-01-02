import type { InstallDefaults, InstallOptions } from '@shared/types';
import antigravityUrl from '../assets/antigravity-official.png';
import chromeUrl from '../assets/chrome-official.png';
import claudeUrl from '../assets/claude-code.svg';
import { Button, Group, Title, ToggleRow, WindowButtons } from './Parts';

interface ConnectionsStepProps {
  options: InstallOptions;
  defaults: InstallDefaults;
  onChange: (part: Partial<InstallOptions>) => void;
  onBack: () => void;
  onInstall: () => void;
}

export function ConnectionsStep({ options, defaults, onChange, onBack, onInstall }: ConnectionsStepProps) {
  return (
    <div className="p-[18px]">
      <WindowButtons />
      <div className="flex h-7 items-center pl-4">
        <Title>Connect your apps</Title>
      </div>
      <div className="mt-3">
        <Group>
          <ToggleRow
            id="chrome"
            icon={chromeUrl}
            label="Chrome"
            sub="Music, chats and downloads"
            checked={options.enableChrome}
            onChange={(enableChrome) => onChange({ enableChrome })}
          />
          <ToggleRow
            id="claude"
            icon={claudeUrl}
            label="Claude Code"
            sub={defaults.claudeDetected ? 'Shows how far a build is' : 'Not found on this PC'}
            checked={options.enableClaude}
            onChange={(enableClaude) => onChange({ enableClaude })}
          />
          <ToggleRow
            id="antigravity"
            icon={antigravityUrl}
            label="Antigravity"
            sub={
              defaults.antigravityDetected
                ? 'Restart Antigravity once afterwards'
                : 'Not found on this PC'
            }
            checked={options.enableAntigravity}
            onChange={(enableAntigravity) => onChange({ enableAntigravity })}
          />
        </Group>
      </div>
      <div className="mt-3.5 flex gap-2">
        <Button look="quiet" onClick={onBack} className="flex-1">
          Back
        </Button>
        <Button onClick={onInstall} className="flex-[2]">
          Install
        </Button>
      </div>
    </div>
  );
}
