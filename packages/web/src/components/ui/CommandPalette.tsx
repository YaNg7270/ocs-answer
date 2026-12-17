import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, Search } from 'lucide-react';

export interface CommandAction {
  id: string;
  group: string;
  label: string;
  description?: string;
  keywords?: string[];
  shortcut?: string;
  icon?: React.ReactNode;
  onSelect: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  actions: CommandAction[];
}

export function CommandPalette({ open, onClose, actions }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      cancelAnimationFrame(frame);
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter((a) => {
      const hay = [a.label, a.description ?? '', a.group, ...(a.keywords ?? [])]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [actions, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) =>
          filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0,
        );
      } else if (e.key === 'Enter') {
        const chosen = filtered[activeIndex];
        if (chosen) {
          e.preventDefault();
          onClose();
          chosen.onSelect();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, filtered, activeIndex, onClose]);

  if (!open) return null;

  const grouped = new Map<string, CommandAction[]>();
  for (const item of filtered) {
    const list = grouped.get(item.group) ?? [];
    list.push(item);
    grouped.set(item.group, list);
  }

  let runningIndex = -1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4 bg-[#111827]/35 backdrop-blur-[2px] animate-overlay-in"
      role="dialog"
      aria-modal="true"
      aria-label="快捷指令面板"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[540px] bg-surface border border-hairline rounded-[12px] shadow-overlay overflow-hidden animate-modal-in">
        <div className="flex items-center gap-2.5 px-4 h-12 border-b border-hairline-subtle">
          <Search className="h-4 w-4 text-ink-muted shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入页面名称或快捷操作（如：复制配置、添加源、模拟答题）..."
            aria-label="搜索快捷指令"
            className="flex-1 bg-transparent text-[13.5px] text-ink placeholder:text-ink-muted focus:outline-none focus:shadow-none"
          />
          <kbd className="px-1.5 py-0.5 text-[11px] font-mono text-ink-muted bg-well border border-hairline-subtle rounded-[4px]">
            ESC
          </kbd>
        </div>

        <div className="max-h-[360px] overflow-y-auto py-2">
          {filtered.length === 0 ? (
            <div className="px-4 py-8 text-center text-[13px] text-ink-secondary">
              未找到匹配的页面或操作
            </div>
          ) : (
            Array.from(grouped.entries()).map(([group, groupItems]) => (
              <div key={group} className="mb-1.5 last:mb-0">
                <div className="px-4 py-1 text-[11.5px] font-medium text-ink-muted">
                  {group}
                </div>
                {groupItems.map((item) => {
                  runningIndex += 1;
                  const idx = runningIndex;
                  const isActive = idx === activeIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => {
                        onClose();
                        item.onSelect();
                      }}
                      className={[
                        'w-full px-4 py-2 flex items-center justify-between gap-3 text-left transition-colors duration-100',
                        isActive ? 'bg-cobalt-soft text-cobalt' : 'text-ink hover:bg-canvas',
                      ].join(' ')}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {item.icon && (
                          <span
                            className={[
                              'shrink-0',
                              isActive ? 'text-cobalt' : 'text-ink-muted',
                            ].join(' ')}
                            aria-hidden="true"
                          >
                            {item.icon}
                          </span>
                        )}
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium truncate">{item.label}</div>
                          {item.description && (
                            <div
                              className={[
                                'text-[12px] truncate',
                                isActive ? 'text-cobalt/80' : 'text-ink-secondary',
                              ].join(' ')}
                            >
                              {item.description}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {item.shortcut && (
                          <kbd className="px-1.5 py-0.5 text-[11px] font-mono text-ink-muted bg-surface border border-hairline rounded-[4px]">
                            {item.shortcut}
                          </kbd>
                        )}
                        {isActive && (
                          <CornerDownLeft className="h-3.5 w-3.5 text-cobalt" aria-hidden="true" />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="px-4 py-2 border-t border-hairline-subtle bg-canvas flex items-center justify-between text-[11.5px] text-ink-muted">
          <span>上下方向键选择，回车执行</span>
          <span className="font-mono">Ctrl + K</span>
        </div>
      </div>
    </div>
  );
}
