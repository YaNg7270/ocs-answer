import React from 'react';
import { Loader2 } from 'lucide-react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'subtle';
export type ButtonSize = 'xs' | 'sm' | 'md';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: React.ReactNode;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-cobalt text-white border border-[#1943BA] shadow-btn-primary hover:bg-cobalt-hover active:bg-[#193899] active:shadow-none disabled:opacity-50',
  secondary:
    'bg-surface text-ink border border-hairline shadow-btn-secondary hover:bg-canvas hover:border-hairline-strong active:bg-well active:shadow-none disabled:opacity-50',
  subtle:
    'bg-cobalt-soft text-cobalt border border-cobalt-border hover:bg-[#E1EBFF] active:bg-[#D5E3FF] disabled:opacity-50',
  ghost:
    'bg-transparent text-ink-secondary border border-transparent hover:bg-well hover:text-ink active:bg-well-hover disabled:opacity-50',
  danger:
    'bg-crimson-soft text-crimson border border-crimson-border hover:bg-[#FEE2E2] active:bg-[#FECACA] disabled:opacity-50',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: 'h-7 px-2.5 text-[12px] gap-1.5 rounded-[6px]',
  sm: 'h-8 px-3 text-[13px] gap-1.5 rounded-[6px]',
  md: 'h-9 px-3.5 text-[13px] gap-2 rounded-[7px]',
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'md',
    loading = false,
    icon,
    className = '',
    children,
    disabled,
    type = 'button',
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={[
        'inline-flex items-center justify-center font-medium whitespace-nowrap select-none transition-all duration-150',
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        className,
      ].join(' ')}
      {...rest}
    >
      {loading ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
      ) : icon ? (
        <span className="shrink-0 flex items-center" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      {children}
    </button>
  );
});
