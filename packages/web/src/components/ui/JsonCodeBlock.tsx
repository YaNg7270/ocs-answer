import React, { useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { tokenizeJson } from '@/lib/format';
import { copyToClipboard } from '@/lib/clipboard';

export interface JsonCodeBlockProps {
  code: string;
  title?: string;
  subtitle?: string;
  copyLabel?: string;
  copiedLabel?: string;
  maxHeightClass?: string;
  headerRight?: React.ReactNode;
  onCopied?: () => void;
}

const TOKEN_COLORS = {
  key: 'text-[#93C5FD]',
  string: 'text-[#E2E8F0]',
  number: 'text-[#FCD34D]',
  boolean: 'text-[#6EE7B7]',
  null: 'text-[#FCA5A5]',
  punct: 'text-[#7C90B0]',
  plain: 'text-[#CBD5E1]',
} as const;

export function JsonCodeBlock({
  code,
  title,
  subtitle,
  copyLabel = '复制 JSON',
  copiedLabel = '已复制',
  maxHeightClass = 'max-h-[440px]',
  headerRight,
  onCopied,
}: JsonCodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const tokens = useMemo(() => tokenizeJson(code), [code]);

  const handleCopy = async () => {
    const ok = await copyToClipboard(code);
    if (ok) {
      setCopied(true);
      onCopied?.();
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div className="bg-slate-code border border-slate-code-border rounded-[8px] overflow-hidden flex flex-col">
      {(title || headerRight || copyLabel) && (
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-code-border bg-[#121A2A]">
          <div className="min-w-0 flex items-center gap-2.5">
            {title && (
              <span className="text-[12px] font-medium text-[#E2E8F0] truncate">{title}</span>
            )}
            {subtitle && (
              <span className="text-[12px] text-[#8DA0BE] truncate">{subtitle}</span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {headerRight}
            <button
              type="button"
              onClick={handleCopy}
              className={[
                'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-[5px] text-[12px] font-medium border transition-colors duration-150',
                copied
                  ? 'bg-[#0E8A5F]/20 text-[#6EE7B7] border-[#0E8A5F]/40'
                  : 'bg-[#1F2D45] text-[#E2E8F0] border-[#314362] hover:bg-[#273856]',
              ].join(' ')}
            >
              {copied ? (
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{copied ? copiedLabel : copyLabel}</span>
            </button>
          </div>
        </div>
      )}
      <pre
        className={[
          'p-4 font-mono text-[12.5px] leading-[1.6] overflow-auto code-scroll m-0 select-text',
          maxHeightClass,
        ].join(' ')}
      >
        <code>
          {tokens.map((tok, i) => (
            <span key={i} className={TOKEN_COLORS[tok.type]}>
              {tok.value}
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}
