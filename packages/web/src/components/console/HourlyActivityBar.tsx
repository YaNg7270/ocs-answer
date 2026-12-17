import React, { useMemo, useState } from 'react';
import type { DashboardStats } from '@ocs-answer/shared';
import { formatDuration } from '@/lib/format';

export interface HourlyActivityBarProps {
  series: DashboardStats['hourlySeries'];
}

interface SlotBucket {
  hourKey: string;
  label: string;
  total: number;
  localHits: number;
  avgLatencyMs: number;
}

export function HourlyActivityBar({ series }: HourlyActivityBarProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  // Build a complete 24-hour trailing timeline so even a fresh server renders a balanced instrument bar
  const slots: SlotBucket[] = useMemo(() => {
    const byHour = new Map<string, DashboardStats['hourlySeries'][number]>();
    for (const item of series) {
      const d = new Date(item.hour);
      if (!Number.isNaN(d.getTime())) {
        const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}-${d.getHours()}`;
        byHour.set(key, item);
      }
    }

    const now = new Date();
    now.setMinutes(0, 0, 0);
    const result: SlotBucket[] = [];
    for (let offset = 23; offset >= 0; offset -= 1) {
      const slotDate = new Date(now.getTime() - offset * 3600_000);
      const key = `${slotDate.getFullYear()}-${slotDate.getMonth()}-${slotDate.getDate()}-${slotDate.getHours()}`;
      const match = byHour.get(key);
      result.push({
        hourKey: key,
        label: `${String(slotDate.getHours()).padStart(2, '0')}:00`,
        total: match?.total ?? 0,
        localHits: match?.localHits ?? 0,
        avgLatencyMs: match?.avgLatencyMs ?? 0,
      });
    }
    return result;
  }, [series]);

  const maxTotal = Math.max(1, ...slots.map((b) => b.total));
  const hovered = hoveredIdx !== null ? slots[hoveredIdx] : null;

  return (
    <div className="px-4 py-2.5 border-t border-hairline-subtle bg-canvas/65 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div className="flex items-center gap-3 text-[12px] text-ink-secondary shrink-0">
        <span className="font-medium text-ink">近 24 小时请求分布</span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-[2px] bg-emerald inline-block" aria-hidden="true" />
          <span>本地命中</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-[2px] bg-cobalt inline-block" aria-hidden="true" />
          <span>上游作答</span>
        </span>
      </div>

      <div className="flex items-center gap-3 flex-1 justify-end min-w-0">
        {hovered && (
          <div className="text-[11.5px] font-mono text-ink-secondary tnum whitespace-nowrap hidden md:block">
            {hovered.label} 共 {hovered.total} 次（本地 {hovered.localHits} 次
            {hovered.total > 0 ? `，均耗 ${formatDuration(hovered.avgLatencyMs)}` : ''}）
          </div>
        )}

        <div
          className="flex items-end gap-[4px] h-[26px]"
          role="img"
          aria-label="近 24 小时请求与本地缓存命中趋势"
          onMouseLeave={() => setHoveredIdx(null)}
        >
          {slots.map((bucket, idx) => {
            const totalHeight =
              bucket.total > 0 ? Math.max(5, Math.round((bucket.total / maxTotal) * 24)) : 0;
            const localHeight =
              bucket.total > 0
                ? Math.round((bucket.localHits / bucket.total) * totalHeight)
                : 0;
            const remoteHeight = Math.max(0, totalHeight - localHeight);
            const isHovered = hoveredIdx === idx;

            return (
              <div
                key={bucket.hourKey}
                onMouseEnter={() => setHoveredIdx(idx)}
                title={`${bucket.label}：共 ${bucket.total} 次，本地命中 ${bucket.localHits} 次`}
                className={[
                  'w-[7px] sm:w-[9px] flex flex-col justify-end rounded-[2px] overflow-hidden transition-opacity duration-100',
                  hoveredIdx !== null && !isHovered ? 'opacity-45' : 'opacity-100',
                ].join(' ')}
                style={{ height: '24px' }}
              >
                {bucket.total === 0 ? (
                  <div className="w-full h-[3px] bg-hairline rounded-[1px]" />
                ) : (
                  <>
                    {remoteHeight > 0 && (
                      <div
                        className="w-full bg-cobalt"
                        style={{ height: `${remoteHeight}px` }}
                      />
                    )}
                    {localHeight > 0 && (
                      <div
                        className="w-full bg-emerald"
                        style={{ height: `${localHeight}px` }}
                      />
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
