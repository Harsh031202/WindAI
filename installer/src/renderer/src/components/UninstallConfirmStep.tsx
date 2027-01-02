import { AppIcon, Button, Group, Title, ToggleRow, WindowButtons } from './Parts';

interface UninstallConfirmStepProps {
  installDir: string;
  antigravityConfigured: boolean;
  removeAntigravity: boolean;
  removeAppData: boolean;
  onToggleRemoveAntigravity: (next: boolean) => void;
  onToggleRemoveAppData: (next: boolean) => void;
  onCancel: () => void;
  onUninstall: () => void;
}

export function UninstallConfirmStep({
  installDir,
  antigravityConfigured,
  removeAntigravity,
  removeAppData,
  onToggleRemoveAntigravity,
  onToggleRemoveAppData,
  onCancel,
  onUninstall,
}: UninstallConfirmStepProps) {
  return (
    <div className="p-5">
      <WindowButtons />
      <div className="flex items-center gap-3.5 px-1 pr-20">
        <AppIcon size={52} />
        <Title sub={<span className="break-words">{installDir}</span>}>Remove WindAI?</Title>
      </div>
      <div className="mt-4">
        <Group>
          {antigravityConfigured && (
            <ToggleRow
              id="remove-antigravity"
              label="Also disconnect Antigravity"
              checked={removeAntigravity}
              onChange={onToggleRemoveAntigravity}
              color="#D93830"
            />
          )}
          <ToggleRow
            id="remove-data"
            label="Also delete my tasks and settings"
            checked={removeAppData}
            onChange={onToggleRemoveAppData}
            color="#D93830"
          />
        </Group>
      </div>
      <div className="mt-3.5 flex gap-2">
        <Button look="quiet" onClick={onCancel} className="flex-1">
          Cancel
        </Button>
        <Button look="remove" onClick={onUninstall} className="flex-[2]">
          Remove
        </Button>
      </div>
    </div>
  );
}
