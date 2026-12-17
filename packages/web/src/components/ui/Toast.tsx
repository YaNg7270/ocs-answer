import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';

export type ToastTone = 'success' | 'error' | 'info';

interface ToastItem {
  id: string;
  tone: ToastTone;
  message: string;
}

interface ToastContextValue {
  notify: (message: string, tone?: ToastTone) => void;
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<string, number>>(new Map());

  const dismiss = useCallback((id: string) => {
    const existingTimer = timersRef.current.get(id);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      timersRef.current.delete(id);
    }
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const scheduleDismiss = useCallback(
    (id: string, tone: ToastTone) => {
      const existingTimer = timersRef.current.get(id);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
      }
      const durationMs = tone === 'error' ? 3800 : 2400;
      const timer = window.setTimeout(() => {
        dismiss(id);
      }, durationMs);
      timersRef.current.set(id, timer);
    },
    [dismiss],
  );

  const notify = useCallback(
    (message: string, tone: ToastTone = 'info') => {
      setItems((prev) => {
        // Deduplicate identical active message by refreshing its timer in place
        const existing = prev.find((item) => item.message === message && item.tone === tone);
        if (existing) {
          scheduleDismiss(existing.id, tone);
          return prev;
        }

        const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        scheduleDismiss(id, tone);

        // Cap stack to max 2 visible toasts, cleaning up evicted timer
        const next = [...prev, { id, tone, message }];
        if (next.length > 2) {
          const evicted = next.shift();
          if (evicted) {
            const oldTimer = timersRef.current.get(evicted.id);
            if (oldTimer !== undefined) {
              window.clearTimeout(oldTimer);
              timersRef.current.delete(evicted.id);
            }
          }
        }
        return next;
      });
    },
    [scheduleDismiss],
  );

  const value: ToastContextValue = {
    notify,
    success: useCallback((msg: string) => notify(msg, 'success'), [notify]),
    error: useCallback((msg: string) => notify(msg, 'error'), [notify]),
    info: useCallback((msg: string) => notify(msg, 'info'), [notify]),
  };

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="fixed top-3.5 left-1/2 -translate-x-1/2 z-[60] flex flex-col items-center gap-2 pointer-events-none px-4 max-w-[92vw]"
      >
        {items.map((item) => {
          const icon =
            item.tone === 'success' ? (
              <CheckCircle2 className="h-4 w-4 text-emerald shrink-0" aria-hidden="true" />
            ) : item.tone === 'error' ? (
              <AlertCircle className="h-4 w-4 text-crimson shrink-0" aria-hidden="true" />
            ) : (
              <Info className="h-4 w-4 text-cobalt shrink-0" aria-hidden="true" />
            );

          return (
            <div
              key={item.id}
              className="pointer-events-auto inline-flex items-center gap-2.5 pl-3.5 pr-2.5 py-2 bg-surface/96 backdrop-blur-xs border border-hairline rounded-full shadow-toast text-[13px] text-ink max-w-[520px] animate-modal-in"
            >
              {icon}
              <span className="leading-5 truncate">{item.message}</span>
              <button
                type="button"
                onClick={() => dismiss(item.id)}
                aria-label="关闭通知"
                className="text-ink-muted hover:text-ink p-1 rounded-full shrink-0"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return ctx;
}
