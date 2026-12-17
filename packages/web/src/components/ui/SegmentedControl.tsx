import React from 'react';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  count?: number;
}

export interface SegmentedControlProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: SegmentedOption<T>[];
  size?: 'sm' | 'md';
  ariaLabel?: string;
  className?: string;
}

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  size = 'sm',
  ariaLabel,
  className = '',
}: SegmentedControlProps<T>) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={[
        'inline-flex self-start w-fit items-center p-[3px] bg-well border border-hairline-subtle rounded-[7px]',
        className,
      ].join(' ')}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(opt.value)}
            className={[
              'inline-flex items-center justify-center gap-1.5 font-medium whitespace-nowrap rounded-[5px] transition-colors duration-150',
              size === 'sm' ? 'h-7 px-2.5 text-[12px]' : 'h-8 px-3 text-[13px]',
              active
                ? 'bg-surface text-ink border border-hairline'
                : 'text-ink-secondary border border-transparent hover:text-ink',
            ].join(' ')}
          >
            <span>{opt.label}</span>
            {opt.count !== undefined && (
              <span
                className={[
                  'font-mono text-[11px] tnum',
                  active ? 'text-cobalt' : 'text-ink-muted',
                ].join(' ')}
              >
                {opt.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
