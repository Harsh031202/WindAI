import type { InstallOptions } from '@shared/types';
import { Button, Group, Row, Title, ToggleRow, WindowButtons } from './Parts';

interface OptionsStepProps {
  options: InstallOptions;
  newFolder: boolean;
  onChange: (part: Partial<InstallOptions>) => void;
  onNewFolder: (next: boolean) => void;
  onChangeDir: () => void;
  onBack: () => void;
  onNext: () => void;
}

export function OptionsStep({ options, newFolder, onChange, onNewFolder, onChangeDir, onBack, onNext }: OptionsStepProps) {
  return (
    <div className="p-[18px]">
      <WindowButtons />
      <div className="flex h-7 items-center pl-4">
        <Title>Where to install</Title>
      </div>
      <div className="mt-3 flex flex-col gap-2.5">
        <Group>
          <Row label="Folder" sub={options.installDir}>
            <Button look="inRow" onClick={onChangeDir}>
              Change
            </Button>
          </Row>
          <ToggleRow id="new-folder" label="Create a new folder for WindAI" checked={newFolder} onChange={onNewFolder} />
        </Group>
        <Group>
          <ToggleRow
            id="startup"
            label="Launch at startup"
            checked={options.launchAtStartup}
            onChange={(launchAtStartup) => onChange({ launchAtStartup })}
          />
          <ToggleRow
            id="desktop"
            label="Create a desktop shortcut"
            checked={options.createDesktopShortcut}
            onChange={(createDesktopShortcut) => onChange({ createDesktopShortcut })}
          />
          <ToggleRow
            id="start-menu"
            label="Create a Start menu folder"
            checked={options.createStartMenuShortcut}
            onChange={(createStartMenuShortcut) => onChange({ createStartMenuShortcut })}
          />
        </Group>
      </div>
      <div className="mt-3.5 flex gap-2">
        <Button look="quiet" onClick={onBack} className="flex-1">
          Back
        </Button>
        <Button onClick={onNext} className="flex-[2]">
          Next
        </Button>
      </div>
    </div>
  );
}
