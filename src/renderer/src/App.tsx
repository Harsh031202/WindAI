import { MotionConfig } from 'motion/react';
import { DynamicIsland } from './components/DynamicIsland';

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <main className="h-full w-full bg-transparent">
        <DynamicIsland />
      </main>
    </MotionConfig>
  );
}

export default App;
