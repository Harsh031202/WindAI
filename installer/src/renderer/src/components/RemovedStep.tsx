import { Button, Done, Title } from './Parts';

export function RemovedStep({ keptOtherFiles, onClose }: { keptOtherFiles: boolean; onClose: () => void }) {
  return (
    <div className="flex items-center gap-3.5 p-5">
      <Done size={40} />
      <Title sub={keptOtherFiles ? 'Your other files there were kept.' : undefined}>WindAI is removed</Title>
      <Button look="quiet" onClick={onClose}>
        Close
      </Button>
    </div>
  );
}
