import React from 'react';

export type BadgeTone = 'neutral' | 'cobalt' | 'emerald' | 'teal' | 'amber' | 'crimson';

export interface BadgeProps {
  tone?: BadgeTone;
  dot?: boolean;
  mono?: boolean;
  className?: string;
  children: React.ReactNode;
}

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: 'bg-well text-ink-secondary border-hairline-subtle',
  cobalt: 'bg-cobalt-soft text-cobalt border-cobalt-border',
  emerald: 'bg-emerald-soft text-emerald border-emerald-border',
  teal: 'bg-[#F0FDFA] text-[#0F766E] border-[#99F6E4]',
  amber: 'bg-amber-soft text-amber border-amber-border',
  crimson: 'bg-crimson-soft text-crimson border-crimson-border',
};

const DOT_CLASSES: Record<BadgeTone, string> = {
  neutral: 'bg-ink-muted',
  cobalt: 'bg-cobalt',
  emerald: 'bg-emerald',
  teal: 'bg-[#0F766E]',
  amber: 'bg-amber',
  crimson: 'bg-crimson',
};

export function Badge({
  tone = 'neutral',
  dot = false,
  mono = false,
  className = '',
  children,
}: BadgeProps) {
  return (
    <span
      className={[
        'inline-flex items-center gap-1.5 px-2 py-0.5 text-[12px] leading-[18px] font-medium border rounded-[4px] whitespace-nowrap',
        TONE_CLASSES[tone],
        mono ? 'font-mono tnum' : '',
        className,
      ].join(' ')}
    >
      {dot && (
        <span
          className={`h-1.5 w-1.5 rounded-full shrink-0 ${DOT_CLASSES[tone]}`}
          aria-hidden="true"
        />
      )}
      {children}
    </span>
  );
}
