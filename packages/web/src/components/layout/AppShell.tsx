import React, { useState } from 'react';
import {
  Activity,
  Cable,
  Cpu,
  FlaskConical,
  Database,
  ScrollText,
  Menu,
  X,
  Radio,
  Search,
} from 'lucide-react';
import { getRoutingModeLabel } from '@/components/trace/TraceEvidencePanels';

export type NavTab = 'console' | 'bridge' | 'providers' | 'playground' | 'bank' | 'logs';

export interface NavItem {
  id: NavTab;
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}

export const NAV_ITEMS: NavItem[] = [
  {
    id: 'console',
    label: '实时工作台',
    description: '监控来自 OCS 桌面版的实时请求、命中来源与单题执行链路',
    icon: Activity,
  },
  {
    id: 'bridge',
    label: 'OCS 接入配置',
    description: '生成可直接粘贴至 OCS 桌面版「解析器: 默认」的题库配置并一键验证',
    icon: Cable,
  },
  {
    id: 'providers',
    label: 'API 接入源',
    description: '管理大模型与第三方 HTTP 题库源、调整优先级与路由策略',
    icon: Cpu,
  },
  {
    id: 'playground',
    label: '模拟答题台',
    description: '构造 OCS 题目请求并观察 5 阶段执行瀑布流与 handler 真实返回',
    icon: FlaskConical,
  },
  {
    id: 'bank',
    label: '本地题库',
    description: '检索、维护与导入导出本地沉淀题目，实现毫秒级命中复用',
    icon: Database,
  },
  {
    id: 'logs',
    label: '日志与策略',
    description: '检索完整调用审计日志，配置自动入库、模糊匹配、提示词与访问令牌',
    icon: ScrollText,
  },
];

export interface BridgePulseInfo {
  healthy: boolean;
  sseConnected: boolean;
  hostAddress: string;
  routingMode: string;
  enabledProviders: number;
  totalProviders: number;
  bankCount: number;
}

export interface AppShellProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  onOpenCommandPalette: () => void;
  pulse: BridgePulseInfo;
  headerActions?: React.ReactNode;
  children: React.ReactNode;
}

function BrandMark() {
  return (
    <svg
      width="26"
      height="26"
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect width="32" height="32" rx="7" fill="#1D4ED8" />
      <path
        d="M9 11.5H23M9 16H18.5M9 20.5H15"
        stroke="#FFFFFF"
        strokeWidth="2.3"
        strokeLinecap="round"
      />
      <circle cx="22.5" cy="20.5" r="3" fill="#6EE7B7" />
    </svg>
  );
}

export function AppShell({
  activeTab,
  onSelectTab,
  onOpenCommandPalette,
  pulse,
  headerActions,
  children,
}: AppShellProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const currentNav = NAV_ITEMS.find((item) => item.id === activeTab) ?? NAV_ITEMS[0]!;

  const handleSelect = (tab: NavTab) => {
    onSelectTab(tab);
    setMobileMenuOpen(false);
  };

  /* Linear / Cherry Studio Dimmed Navigation Rail */
  const sidebarContent = (
    <div className="flex flex-col h-full bg-shell">
      {/* Brand header */}
      <div className="h-[54px] px-4 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <BrandMark />
          <div className="min-w-0">
            <div className="text-[14px] font-semibold text-ink tracking-[-0.02em] leading-4 truncate">
              OCS Answer
            </div>
            <div className="text-[11.5px] text-ink-secondary leading-4 truncate mt-0.5">
              本地答题桥接工作台
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          aria-label="收起导航菜单"
          className="lg:hidden h-8 w-8 inline-flex items-center justify-center rounded-[6px] text-ink-secondary hover:bg-well"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {/* Quick command search trigger in rail */}
      <div className="px-3 pb-2.5">
        <button
          type="button"
          onClick={() => {
            setMobileMenuOpen(false);
            onOpenCommandPalette();
          }}
          className="w-full h-8 px-2.5 rounded-[7px] bg-surface/85 border border-hairline shadow-micro hover:border-hairline-strong hover:bg-surface flex items-center justify-between gap-2 text-[12.5px] text-ink-muted transition-colors duration-150"
        >
          <span className="flex items-center gap-2 truncate">
            <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>快捷指令</span>
          </span>
          <kbd className="font-mono text-[10.5px] px-1.5 py-0.5 rounded-[4px] bg-shell border border-hairline-subtle text-ink-muted">
            Ctrl K
          </kbd>
        </button>
      </div>

      {/* Navigation items */}
      <nav aria-label="主导航" className="flex-1 px-2.5 py-1 overflow-y-auto space-y-0.5">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = item.id === activeTab;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelect(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={[
                'w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[7px] text-[13px] transition-all duration-150 text-left',
                isActive
                  ? 'bg-surface text-ink font-semibold shadow-micro border border-hairline'
                  : 'text-ink-secondary border border-transparent hover:bg-well/80 hover:text-ink font-medium',
              ].join(' ')}
            >
              <Icon
                className={[
                  'h-4 w-4 shrink-0',
                  isActive ? 'text-cobalt' : 'text-ink-muted',
                ].join(' ')}
              />
              <span className="truncate">{item.label}</span>
              {item.id === 'providers' && pulse.totalProviders === 0 && (
                <span
                  className="ml-auto text-[11px] font-medium px-1.5 py-0.5 rounded-[4px] bg-amber-soft text-amber border border-amber-border"
                  title="尚未配置接入源"
                >
                  待配置
                </span>
              )}
              {item.id === 'bank' && pulse.bankCount > 0 && (
                <span className="ml-auto font-mono text-[11px] text-ink-muted tnum">
                  {pulse.bankCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Bottom local bridge telemetry pulse */}
      <div className="p-3 shrink-0">
        <div className="p-3 rounded-[9px] bg-surface border border-hairline shadow-micro">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={[
                  'h-2 w-2 rounded-full shrink-0',
                  pulse.healthy ? 'bg-emerald' : 'bg-crimson',
                  pulse.healthy && pulse.sseConnected ? 'animate-live-dot' : '',
                ].join(' ')}
                aria-hidden="true"
              />
              <span className="text-[12px] font-medium text-ink truncate">
                {pulse.healthy ? '桥接服务运行中' : '服务未响应'}
              </span>
            </div>
            <Radio
              className={[
                'h-3.5 w-3.5 shrink-0',
                pulse.sseConnected ? 'text-emerald' : 'text-ink-muted',
              ].join(' ')}
              aria-hidden="true"
            />
          </div>

          <div className="mt-2 font-mono text-[12px] text-ink-secondary truncate tnum">
            {pulse.hostAddress}
          </div>

          <div className="mt-2.5 pt-2 border-t border-hairline-subtle flex items-center justify-between text-[11.5px] text-ink-secondary">
            <span>{pulse.sseConnected ? '实时通道正常' : '通道重连中'}</span>
            <span className="text-ink font-medium">
              {getRoutingModeLabel(pulse.routingMode, true)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-shell text-ink">
      {/* Desktop dimmed left rail */}
      <aside className="hidden lg:block w-[232px] shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Compact / Tablet slide-over rail */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden flex bg-[#111827]/35 backdrop-blur-[1px] animate-overlay-in"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setMobileMenuOpen(false);
          }}
        >
          <div className="w-[248px] h-full shadow-overlay">{sidebarContent}</div>
        </div>
      )}

      {/* Inset Elevated Workspace Sheet (Linear / Vercel / Cherry Studio framing) */}
      <div className="flex-1 min-w-0 flex flex-col lg:p-2 lg:pl-0">
        <div className="flex-1 min-w-0 flex flex-col bg-canvas lg:rounded-[12px] lg:shadow-sheet overflow-x-clip">
          {/* Top 52px command bar */}
          <header className="sticky top-0 z-30 h-[54px] bg-surface/92 backdrop-blur-xs border-b border-hairline px-4 lg:px-6 flex items-center justify-between gap-4 shrink-0 lg:rounded-t-[12px]">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="打开导航菜单"
                className="lg:hidden h-8 w-8 inline-flex items-center justify-center rounded-[6px] text-ink-secondary hover:bg-well hover:text-ink shrink-0"
              >
                <Menu className="h-4 w-4" aria-hidden="true" />
              </button>
              <div className="flex items-baseline gap-3 min-w-0">
                <h1 className="text-[16.5px] font-semibold text-ink tracking-[-0.02em] truncate">
                  {currentNav.label}
                </h1>
                <p className="hidden xl:block text-[12.5px] text-ink-secondary truncate">
                  {currentNav.description}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onOpenCommandPalette}
                aria-label="打开快捷指令面板"
                className="lg:hidden h-8 px-2.5 rounded-[6px] bg-canvas border border-hairline text-[12px] text-ink-secondary inline-flex items-center gap-1.5"
              >
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
                <span>指令</span>
              </button>
              {headerActions}
            </div>
          </header>

          {/* Scrollable page plane */}
          <main className="flex-1 min-w-0 px-4 py-5 lg:px-6 lg:py-5">
            <div className="max-w-[1380px] mx-auto w-full">{children}</div>
          </main>
        </div>
      </div>
    </div>
  );
}
