import React from 'react';

export interface FormFieldProps {
  label: string;
  htmlFor?: string;
  hint?: string;
  error?: string;
  required?: boolean;
  className?: string;
  children: React.ReactNode;
}

export function FormField({
  label,
  htmlFor,
  hint,
  error,
  required = false,
  className = '',
  children,
}: FormFieldProps) {
  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      <label
        htmlFor={htmlFor}
        className="text-[13px] font-medium text-ink flex items-center gap-1"
      >
        <span>{label}</span>
        {required && <span className="text-crimson" aria-hidden="true">*</span>}
      </label>
      {children}
      {error ? (
        <p className="text-[12px] text-crimson leading-4">{error}</p>
      ) : hint ? (
        <p className="text-[12px] text-ink-secondary leading-4">{hint}</p>
      ) : null}
    </div>
  );
}

export const INPUT_CLASS =
  'w-full h-9 px-3 text-[13px] text-ink bg-surface border border-hairline shadow-micro rounded-[6px] placeholder:text-ink-muted hover:border-hairline-strong focus:border-cobalt focus:outline-none focus:ring-2 focus:ring-cobalt/15 transition-colors duration-150 disabled:bg-well disabled:text-ink-secondary disabled:shadow-none';

export const TEXTAREA_CLASS =
  'w-full px-3 py-2 text-[13px] text-ink bg-surface border border-hairline shadow-micro rounded-[6px] placeholder:text-ink-muted hover:border-hairline-strong focus:border-cobalt focus:outline-none focus:ring-2 focus:ring-cobalt/15 transition-colors duration-150 disabled:bg-well disabled:text-ink-secondary disabled:shadow-none leading-[1.55]';

export const SELECT_CLASS =
  'w-full h-9 px-2.5 text-[13px] text-ink bg-surface border border-hairline shadow-micro rounded-[6px] hover:border-hairline-strong focus:border-cobalt focus:outline-none focus:ring-2 focus:ring-cobalt/15 transition-colors duration-150 disabled:bg-well disabled:text-ink-secondary disabled:shadow-none';

export const SELECT_COMPACT_CLASS =
  'h-9 px-2.5 text-[13px] text-ink bg-surface border border-hairline shadow-micro rounded-[6px] hover:border-hairline-strong focus:border-cobalt focus:outline-none focus:ring-2 focus:ring-cobalt/15 transition-colors duration-150 disabled:bg-well disabled:text-ink-secondary disabled:shadow-none shrink-0';
