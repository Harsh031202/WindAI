import type { BuildAgent } from '@shared/types';
import { AntigravityLogo } from './AntigravityLogo';

const CLAUDE_ORANGE = '#D97757';

export function agentAccent(agent: BuildAgent | undefined): string {
  return agent === 'claude' ? CLAUDE_ORANGE : '#0A84FF';
}

interface AgentLogoProps {
  agent: BuildAgent | undefined;
  active?: boolean;
  size?: number;
  /** Antigravity's own icon, taken from its installed app. */
  iconDataUrl?: string | null;
}

/** The logo of the agent that a build belongs to. */
export function AgentLogo({ agent, active = false, size = 18, ...rest }: AgentLogoProps) {
  if (agent !== 'claude') return <AntigravityLogo active={active} size={size} {...rest} />;
  // The Claude Code bot, on the same grid as in the terminal: 18 by 5 cells, each twice as tall as wide.
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 18 18"
      fill={CLAUDE_ORANGE}
      fillRule="evenodd"
      aria-hidden="true"
      className={`shrink-0 ${active ? 'ag-logo-breath' : ''}`}
    >
      <path d="M3 4h12v4h2v2h-2v2h-1v2h-1v-2h-1v2h-1v-2H7v2H6v-2H5v2H4v-2H3v-2H1V8h2zM5 6h1v2H5zM12 6h1v2h-1z" />
    </svg>
  );
}
