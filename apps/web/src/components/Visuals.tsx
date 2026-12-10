import { useEffect, useState, type ReactNode } from 'react';
import type { WarmState } from '../../../../packages/protocol/src/index';

type IconProps = { size?: number; className?: string };

function svg(size: number, className: string | undefined, children: ReactNode, viewBox = '0 0 24 24') {
  return (
    <svg
      width={size}
      height={size}
      viewBox={viewBox}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export const IconSearch = ({ size = 18, className }: IconProps) =>
  svg(size, className, <><circle cx="11" cy="11" r="7" /><path d="m16.5 16.5 4 4" /></>);

export const IconPlay = ({ size = 18, className }: IconProps) =>
  svg(size, className, <path d="M8 5.5v13l10-6.5-10-6.5Z" fill="currentColor" stroke="none" />);

export const IconPause = ({ size = 18, className }: IconProps) =>
  svg(size, className, <><rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none" /><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none" /></>);

export const IconNext = ({ size = 18, className }: IconProps) =>
  svg(size, className, <><path d="M5 6.5v11l8-5.5-8-5.5Z" fill="currentColor" stroke="none" /><path d="M17 6v12" /></>);

export const IconPrev = ({ size = 18, className }: IconProps) =>
  svg(size, className, <><path d="M19 6.5v11L11 12l8-5.5Z" fill="currentColor" stroke="none" /><path d="M7 6v12" /></>);

export const IconLock = ({ size = 15, className }: IconProps) =>
  svg(size, className, <><rect x="5" y="10" width="14" height="10" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>);

export const IconCopy = ({ size = 14, className }: IconProps) =>
  svg(size, className, <><rect x="9" y="9" width="10" height="11" rx="2" /><path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" /></>);

export const IconUnlock = ({ size = 15, className }: IconProps) =>
  svg(size, className, <><rect x="5" y="10" width="14" height="10" rx="2" /><path d="M8 10V7a4 4 0 0 1 7.5-2" /></>);

export const IconExternal = ({ size = 15, className }: IconProps) =>
  svg(size, className, <><path d="M14 4h6v6" /><path d="M20 4 10 14" /><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></>);

export const IconScan = ({ size = 16, className }: IconProps) =>
  svg(size, className, <><circle cx="12" cy="12" r="8" /><path d="M12 8v4l2.5 2.5" /><path d="M4.5 4.5 3 3M19.5 4.5 21 3M4.5 19.5 3 21M19.5 19.5 21 21" /></>);

export const IconChevron = ({ size = 16, className }: IconProps) =>
  svg(size, className, <path d="m8 10 4 4 4-4" />);

export const IconCollapse = ({ size = 16, className }: IconProps) =>
  svg(size, className, <><path d="M4 9h16" /><path d="M4 15h16" /><path d="m9 4 3 3 3-3" /><path d="m9 20 3-3 3 3" /></>);

export const IconExpand = ({ size = 16, className }: IconProps) =>
  svg(size, className, <><path d="M4 9h16" /><path d="M4 15h16" /><path d="m9 7 3-3 3 3" /><path d="m9 17 3 3 3-3" /></>);

export const IconReset = ({ size = 15, className }: IconProps) =>
  svg(size, className, <><path d="M4 10a8 8 0 1 1 2.3 6.7" /><path d="M4 5v5h5" /></>);

export const IconSpark = ({ size = 15, className }: IconProps) =>
  svg(size, className, <><path d="M12 3v4M12 17v4M3 12h4M17 12h4" /><path d="m5.6 5.6 2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8" /></>);

export const IconX = ({ size = 16, className }: IconProps) =>
  svg(size, className, <><path d="m6 6 12 12M18 6 6 18" /></>);

export const IconWave = ({ size = 18, className }: IconProps) =>
  svg(size, className, <><path d="M3 12h2l2-5 3 10 3-14 3 12 2-3h3" /></>);

export const IconHeader = ({ size = 26, className }: IconProps) =>
  svg(size, className, <><path d="M5 15V9" /><path d="M9 19V5" /><path d="M13 16V8" /><path d="M17 20V4" /><path d="M21 13v-2" /></>);

export function CoverArt({
  title,
  accent,
  coverUrl,
  size = 58,
  spinning = false,
}: {
  title: string;
  accent: string;
  coverUrl?: string | null;
  size?: number;
  spinning?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [coverUrl]);
  const hasImage = Boolean(coverUrl) && !failed;
  return (
    <div
      className={`cover ${spinning ? 'cover--spin' : ''} ${hasImage ? 'cover--image' : ''}`}
      style={{ width: size, height: size, ['--cover-accent' as string]: accent }}
      aria-hidden="true"
    >
      {hasImage ? (
        <img
          className="cover__image"
          src={coverUrl ?? undefined}
          alt=""
          referrerPolicy="no-referrer"
          loading="eager"
          draggable={false}
          onError={() => setFailed(true)}
        />
      ) : (
        <>
          <span className="cover__ring cover__ring--1" />
          <span className="cover__ring cover__ring--2" />
          <span className="cover__glyph">{title.slice(0, 1)}</span>
        </>
      )}
      <span className="cover__shine" />
    </div>
  );
}

export function Avatar({ nickname, userId, avatarUrl }: { nickname: string; userId: string; avatarUrl?: string | null }) {
  let hue = 0;
  for (const char of userId) hue = (hue * 31 + char.charCodeAt(0)) % 360;
  if (avatarUrl) {
    return <img className="avatar" src={avatarUrl} alt="" loading="lazy" />;
  }
  return (
    <span
      className="avatar avatar--auto"
      style={{
        background: `linear-gradient(145deg, hsl(${hue} 48% 34%), hsl(${(hue + 42) % 360} 42% 22%))`,
      }}
      aria-hidden="true"
    >
      {nickname.trim().slice(0, 1) || '?'}
    </span>
  );
}

export function Equalizer({ active }: { active: boolean }) {
  return (
    <span className={`eq ${active ? 'eq--on' : ''}`} aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

const STATE_META: Record<WarmState, { label: string; tone: string }> = {
  idle: { label: '待命', tone: 'idle' },
  heating: { label: '索引中', tone: 'active' },
  budget_exhausted: { label: '等待播放', tone: 'wait' },
  saturated: { label: '已饱和', tone: 'done' },
  paused: { label: '已暂停', tone: 'warn' },
  off: { label: '预热关闭', tone: 'idle' },
  closed: { label: '评论关闭', tone: 'closed' },
  manual: { label: '手动模式', tone: 'wait' },
};

export function StateBadge({ state }: { state: WarmState }) {
  const meta = STATE_META[state] ?? STATE_META.idle;
  return (
    <span className={`state-pill state-pill--${meta.tone}`}>
      {state === 'heating' && <span className="pulse-dot" />}
      {meta.label}
    </span>
  );
}
