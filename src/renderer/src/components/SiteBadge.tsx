import {
  Bell,
  BellRinging,
  CalendarCheck,
  ChatCircle,
  EnvelopeSimple,
  GitBranch,
  Globe,
  PlayCircle,
} from '@phosphor-icons/react';
import type { ChromeSiteCategory } from '@shared/types';

interface SiteBadgeProps {
  category: ChromeSiteCategory;
  thumbnailBase64?: string | null;
  size?: 'md' | 'lg';
  isAlert?: boolean;
  badgeRingColor?: string;
}

const CATEGORY_ICON_CONFIG: Record<
  ChromeSiteCategory,
  {
    colorClass: string;
    bgClass: string;
  }
> = {
  youtube: { colorClass: 'text-[#FF453A]', bgClass: 'bg-[#FF453A]/15' },
  gmail: { colorClass: 'text-[#0A84FF]', bgClass: 'bg-[#0A84FF]/15' },
  github: { colorClass: 'text-white/95', bgClass: 'bg-white/12' },
  whatsapp: { colorClass: 'text-[#30D158]', bgClass: 'bg-[#30D158]/15' },
  telegram: { colorClass: 'text-[#0A84FF]', bgClass: 'bg-[#0A84FF]/15' },
  instagram: { colorClass: 'text-[#FF375F]', bgClass: 'bg-[#FF375F]/15' },
  snapchat: { colorClass: 'text-[#FFD60A]', bgClass: 'bg-[#FFD60A]/15' },
  discord: { colorClass: 'text-[#0A84FF]', bgClass: 'bg-[#0A84FF]/15' },
  x: { colorClass: 'text-white/95', bgClass: 'bg-white/12' },
  calendar: { colorClass: 'text-[#FF9F0A]', bgClass: 'bg-[#FF9F0A]/15' },
  chrome: { colorClass: 'text-[#0A84FF]', bgClass: 'bg-[#0A84FF]/15' },
  system: { colorClass: 'text-[#0A84FF]', bgClass: 'bg-[#1C1C1E]' },
};

function renderCategoryIcon(category: ChromeSiteCategory, size: number, isAlert?: boolean) {
  switch (category) {
    case 'youtube':
      return <PlayCircle size={size} weight="fill" aria-hidden="true" />;
    case 'gmail':
      return <EnvelopeSimple size={size} weight="fill" aria-hidden="true" />;
    case 'github':
      return <GitBranch size={size} weight="fill" aria-hidden="true" />;
    case 'whatsapp':
    case 'telegram':
    case 'snapchat':
    case 'discord':
      return <ChatCircle size={size} weight="fill" aria-hidden="true" />;
    case 'calendar':
      return <CalendarCheck size={size} weight="fill" aria-hidden="true" />;
    case 'x':
    case 'chrome':
      return <Globe size={size} weight="fill" aria-hidden="true" />;
    case 'system':
    default:
      return isAlert ? (
        <BellRinging size={size} weight="fill" aria-hidden="true" />
      ) : (
        <Bell size={size} weight="fill" aria-hidden="true" />
      );
  }
}

export function SiteBadge({
  category,
  thumbnailBase64,
  size = 'md',
  isAlert = false,
  badgeRingColor = '#0B0B0D',
}: SiteBadgeProps) {
  const boxSizeClass = size === 'lg' ? 'h-9 w-9' : 'h-8 w-8';
  const iconSize = size === 'lg' ? 19 : 16;
  const cfg = CATEGORY_ICON_CONFIG[category] ?? CATEGORY_ICON_CONFIG.system;

  if (thumbnailBase64) {
    return (
      <span className={`relative inline-flex shrink-0 ${boxSizeClass}`}>
        <img
          src={thumbnailBase64}
          alt=""
          className="h-full w-full rounded-[10px] bg-[#1C1C1E] object-cover"
        />
        <span
          aria-hidden="true"
          style={{ boxShadow: `0 0 0 2px ${badgeRingColor}` }}
          className={`absolute -right-0.5 -bottom-0.5 flex h-[14px] w-[14px] items-center justify-center rounded-full bg-[#1C1C1E] ${cfg.colorClass}`}
        >
          {renderCategoryIcon(category, 9, isAlert)}
        </span>
      </span>
    );
  }

  return (
    <span
      className={`flex shrink-0 items-center justify-center rounded-full ${boxSizeClass} ${cfg.bgClass} ${cfg.colorClass}`}
    >
      {renderCategoryIcon(category, iconSize, isAlert)}
    </span>
  );
}
