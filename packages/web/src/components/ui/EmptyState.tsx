import React from 'react';

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
  compact?: boolean;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  compact = false,
}: EmptyStateProps) {
  return (
    <div
      className={[
        'flex flex-col items-start text-left',
        compact ? 'py-8 px-5' : 'py-12 px-6',
      ].join(' ')}
    >
      {icon && (
        <div className="h-9 w-9 rounded-[7px] bg-well border border-hairline-subtle flex items-center justify-center text-ink-secondary mb-3">
          {icon}
        </div>
      )}
      <h3 className="text-[14px] font-semibold text-ink">{title}</h3>
      <p className="mt-1 text-[13px] text-ink-secondary max-w-[46ch] leading-5">{description}</p>
      {action && <div className="mt-4 flex flex-wrap items-center gap-2">{action}</div>}
    </div>
  );
}
