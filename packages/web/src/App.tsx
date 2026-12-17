import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Cable,
  Check,
  Copy,
  Cpu,
  Database,
  FlaskConical,
  Plus,
  ScrollText,
  Shuffle,
} from 'lucide-react';
import type {
  AppSettings,
  DashboardStats,
  HealthStatus,
  ProviderDto,
  ProviderPreset,
  QueryLogItem,
  SseEvent,
} from '@ocs-answer/shared';
import { api } from '@/lib/api';
import { copyToClipboard } from '@/lib/clipboard';
import { useEventStream } from '@/hooks/useEventStream';
import { AppShell, type NavTab } from '@/components/layout/AppShell';
import { Button } from '@/components/ui/Button';
import { CommandPalette, type CommandAction } from '@/components/ui/CommandPalette';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { LiveConsoleView, type InFlightQuery } from '@/views/LiveConsoleView';
import { OcsBridgeView } from '@/views/OcsBridgeView';
import { ProvidersView } from '@/views/ProvidersView';
import { PlaygroundView, type PlaygroundDraft } from '@/views/PlaygroundView';
import { QuestionBankView } from '@/views/QuestionBankView';
import { LogsAndSettingsView } from '@/views/LogsAndSettingsView';

function WorkbenchApp() {
  const toast = useToast();

  const [activeTab, setActiveTab] = useState<NavTab>('console');
  const [commandOpen, setCommandOpen] = useState(false);
  const [quickCopied, setQuickCopied] = useState(false);

  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [providers, setProviders] = useState<ProviderDto[]>([]);
  const [presets, setPresets] = useState<ProviderPreset[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [recentLogs, setRecentLogs] = useState<QueryLogItem[]>([]);
  const [inFlight, setInFlight] = useState<InFlightQuery[]>([]);
  const [freshLogIds, setFreshLogIds] = useState<Set<string>>(new Set());

  const [addProviderSignal, setAddProviderSignal] = useState(0);
  const [bankRefreshSignal, setBankRefreshSignal] = useState(0);
  const [logsRefreshSignal, setLogsRefreshSignal] = useState(0);
  const [playgroundDraft, setPlaygroundDraft] = useState<PlaygroundDraft | null>(null);

  const refreshCore = useCallback(async () => {
    try {
      const [h, st, provRes, setRes, logsRes] = await Promise.all([
        api.getHealth(),
        api.getStats(),
        api.getProviders(),
        api.getSettings(),
        api.getLogs({ page: 1, pageSize: 40 }),
      ]);
      setHealth(h);
      setStats(st);
      setProviders(provRes.providers);
      setSettings(setRes.settings);
      setRecentLogs(logsRes.items);
    } catch {
      setHealth(null);
    }
  }, []);

  const refreshStatsAndHealth = useCallback(async () => {
    try {
      const [h, st] = await Promise.all([api.getHealth(), api.getStats()]);
      setHealth(h);
      setStats(st);
    } catch {
      setHealth(null);
    }
  }, []);

  const refreshProviders = useCallback(async () => {
    try {
      const res = await api.getProviders();
      setProviders(res.providers);
    } catch {
      // handled on next poll
    }
  }, []);

  const refreshSettings = useCallback(async () => {
    try {
      const res = await api.getSettings();
      setSettings(res.settings);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshCore();
    api
      .getProviderPresets()
      .then((res) => setPresets(res.presets))
      .catch(() => undefined);

    const timer = window.setInterval(() => {
      void refreshStatsAndHealth();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [refreshCore, refreshStatsAndHealth]);

  // Global Ctrl+K / Cmd+K shortcut for Command Palette
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleSseEvent = useCallback(
    (event: SseEvent) => {
      switch (event.type) {
        case 'query:start': {
          setInFlight((prev) => {
            const exists = prev.some((item) => item.queryId === event.payload.queryId);
            if (exists) return prev;
            return [
              {
                queryId: event.payload.queryId,
                question: event.payload.question,
                questionType: event.payload.questionType,
                transport: event.payload.transport,
                startedAt: event.timestamp,
              },
              ...prev,
            ].slice(0, 8);
          });
          break;
        }
        case 'query:complete': {
          const log = event.payload;
          setInFlight((prev) => prev.filter((item) => item.queryId !== log.id));
          setRecentLogs((prev) => {
            if (prev.some((existing) => existing.id === log.id)) return prev;
            return [log, ...prev].slice(0, 60);
          });
          setFreshLogIds((prev) => {
            const next = new Set(prev);
            next.add(log.id);
            return next;
          });
          window.setTimeout(() => {
            setFreshLogIds((prev) => {
              if (!prev.has(log.id)) return prev;
              const next = new Set(prev);
              next.delete(log.id);
              return next;
            });
          }, 1100);
          setLogsRefreshSignal((n) => n + 1);
          void refreshStatsAndHealth();
          break;
        }
        case 'provider:updated': {
          void refreshProviders();
          void refreshStatsAndHealth();
          break;
        }
        case 'bank:updated': {
          setBankRefreshSignal((n) => n + 1);
          void refreshStatsAndHealth();
          break;
        }
        case 'settings:updated': {
          void refreshSettings();
          break;
        }
        case 'heartbeat': {
          break;
        }
      }
    },
    [refreshProviders, refreshSettings, refreshStatsAndHealth],
  );

  const { connected: sseConnected } = useEventStream(handleSseEvent);

  const handleQuickCopyOcsConfig = useCallback(async () => {
    try {
      const cfg = await api.getOcsConfig({
        method: 'post',
        includeMultimodal: true,
        includeToken: Boolean(settings?.accessToken),
      });
      const ok = await copyToClipboard(cfg.jsonText);
      if (ok) {
        setQuickCopied(true);
        toast.success('已复制 OCS 配置 JSON，可直接粘贴至 OCS 桌面版');
        window.setTimeout(() => setQuickCopied(false), 1800);
      } else {
        toast.error('剪贴板写入失败，请前往「OCS 接入配置」页手动复制');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '获取 OCS 配置失败');
    }
  }, [settings?.accessToken, toast]);

  const handleOpenAddProvider = useCallback(() => {
    setActiveTab('providers');
    setAddProviderSignal((n) => n + 1);
  }, []);

  const handleReplayInPlayground = useCallback((item: QueryLogItem) => {
    setPlaygroundDraft({
      type: item.questionType,
      title: item.rawQuestion,
      options: item.options.join('\n'),
    });
    setActiveTab('playground');
  }, []);

  const commandActions: CommandAction[] = useMemo(
    () => [
      {
        id: 'act-copy-ocs',
        group: '常用快捷操作',
        label: '一键复制 OCS 配置 JSON',
        description: '生成当前监听地址对应的 AnswererWrapper[] 并写入剪贴板',
        keywords: ['copy', 'ocs', 'json', '配置', '复制'],
        icon: <Copy className="h-4 w-4" />,
        onSelect: () => {
          void handleQuickCopyOcsConfig();
        },
      },
      {
        id: 'act-add-provider',
        group: '常用快捷操作',
        label: '添加新的 API 接入源',
        description: '接入 DeepSeek、OpenAI、Claude、Gemini、Ollama 或第三方 HTTP 题库',
        keywords: ['add', 'provider', 'deepseek', 'openai', 'ollama', '接入源', '模型'],
        icon: <Plus className="h-4 w-4" />,
        onSelect: handleOpenAddProvider,
      },
      {
        id: 'act-toggle-routing',
        group: '常用快捷操作',
        label:
          settings?.routingMode === 'consensus'
            ? '切换路由策略为：顺序降级'
            : '切换路由策略为：多模型交叉验证',
        description: '即时生效于下一次 OCS 答题请求',
        keywords: ['routing', 'race', 'priority', 'consensus', '路由', '降级', '竞速', '交叉验证'],
        icon: <Shuffle className="h-4 w-4" />,
        onSelect: () => {
          const nextMode = settings?.routingMode === 'consensus' ? 'priority' : 'consensus';
          api
            .updateSettings({ routingMode: nextMode })
            .then(() => {
              toast.success(
                nextMode === 'consensus'
                  ? '已切换为多模型交叉验证模式'
                  : '已切换为顺序降级路由',
              );
              void refreshSettings();
            })
            .catch(() => toast.error('切换路由模式失败'));
        },
      },
      {
        id: 'nav-console',
        group: '视图导航',
        label: '实时工作台',
        description: '查看 SSE 实时请求流、命中率与单题链路',
        keywords: ['console', 'live', '实时', '工作台'],
        icon: <Activity className="h-4 w-4" />,
        onSelect: () => setActiveTab('console'),
      },
      {
        id: 'nav-bridge',
        group: '视图导航',
        label: 'OCS 接入配置',
        description: '自定义参数、验证连通性并查看 OCS 桌面版 3 步粘贴指南',
        keywords: ['bridge', 'ocs', 'config', '接入', '题库配置'],
        icon: <Cable className="h-4 w-4" />,
        onSelect: () => setActiveTab('bridge'),
      },
      {
        id: 'nav-providers',
        group: '视图导航',
        label: 'API 接入源',
        description: '管理模型密钥、优先级排序、连通测试与熔断器状态',
        keywords: ['providers', 'api', 'key', '模型', '源'],
        icon: <Cpu className="h-4 w-4" />,
        onSelect: () => setActiveTab('providers'),
      },
      {
        id: 'nav-playground',
        group: '视图导航',
        label: '模拟答题台',
        description: '发送模拟 OCS 请求并查看 5 阶段执行瀑布流与 handler 实测结果',
        keywords: ['playground', 'test', '模拟', '测试', '瀑布流'],
        icon: <FlaskConical className="h-4 w-4" />,
        onSelect: () => setActiveTab('playground'),
      },
      {
        id: 'nav-bank',
        group: '视图导航',
        label: '本地题库',
        description: '搜索、编辑、批量导入导出与清理重复题目',
        keywords: ['bank', 'cache', '题库', '导入', '导出'],
        icon: <Database className="h-4 w-4" />,
        onSelect: () => setActiveTab('bank'),
      },
      {
        id: 'nav-logs',
        group: '视图导航',
        label: '日志与策略',
        description: '检索历史调用日志、配置模糊匹配阈值、提示词与本地令牌',
        keywords: ['logs', 'settings', '日志', '策略', '设置', 'token'],
        icon: <ScrollText className="h-4 w-4" />,
        onSelect: () => setActiveTab('logs'),
      },
    ],
    [handleOpenAddProvider, handleQuickCopyOcsConfig, refreshSettings, settings?.routingMode, toast],
  );

  const headerActions = (
    <>
      {activeTab !== 'bridge' && (
        <Button
          variant="secondary"
          size="sm"
          icon={
            quickCopied ? (
              <Check className="h-3.5 w-3.5 text-emerald" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )
          }
          onClick={handleQuickCopyOcsConfig}
        >
          {quickCopied ? '已复制到剪贴板' : '复制 OCS 配置'}
        </Button>
      )}
      {activeTab === 'console' && (
        <Button
          variant="primary"
          size="sm"
          icon={<FlaskConical className="h-3.5 w-3.5" />}
          onClick={() => setActiveTab('playground')}
        >
          模拟答题
        </Button>
      )}
    </>
  );

  const pulse = {
    healthy: Boolean(health),
    sseConnected,
    hostAddress: `${health?.host ?? '127.0.0.1'}:${health?.port ?? 3721}`,
    routingMode: settings?.routingMode ?? 'priority',
    enabledProviders: providers.filter((p) => p.enabled).length,
    totalProviders: providers.length,
    bankCount: stats?.bankCount ?? health?.bankCount ?? 0,
  };

  return (
    <>
      <AppShell
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onOpenCommandPalette={() => setCommandOpen(true)}
        pulse={pulse}
        headerActions={headerActions}
      >
        {activeTab === 'console' && (
          <LiveConsoleView
            health={health}
            stats={stats}
            providers={providers}
            settings={settings}
            logs={recentLogs}
            inFlight={inFlight}
            freshLogIds={freshLogIds}
            sseConnected={sseConnected}
            onRefresh={() => void refreshCore()}
            onNavigate={setActiveTab}
            onOpenAddProvider={handleOpenAddProvider}
            onReplayInPlayground={handleReplayInPlayground}
            onBankSaved={() => {
              setBankRefreshSignal((n) => n + 1);
              void refreshStatsAndHealth();
            }}
          />
        )}

        {activeTab === 'bridge' && (
          <OcsBridgeView
            health={health}
            settings={settings}
            onNavigate={setActiveTab}
            onSettingsUpdated={() => void refreshSettings()}
          />
        )}

        {activeTab === 'providers' && (
          <ProvidersView
            providers={providers}
            presets={presets}
            settings={settings}
            autoOpenAddToken={addProviderSignal}
            onChanged={() => {
              void refreshProviders();
              void refreshStatsAndHealth();
            }}
            onSettingsChanged={() => void refreshSettings()}
          />
        )}

        {activeTab === 'playground' && (
          <PlaygroundView
            initialDraft={playgroundDraft}
            onDraftConsumed={() => setPlaygroundDraft(null)}
            onCompleted={() => {
              void refreshCore();
              setLogsRefreshSignal((n) => n + 1);
            }}
            onBankSaved={() => {
              setBankRefreshSignal((n) => n + 1);
              void refreshStatsAndHealth();
            }}
          />
        )}

        {activeTab === 'bank' && (
          <QuestionBankView
            refreshSignal={bankRefreshSignal}
            onChanged={() => void refreshStatsAndHealth()}
          />
        )}

        {activeTab === 'logs' && (
          <LogsAndSettingsView
            settings={settings}
            providers={providers}
            refreshSignal={logsRefreshSignal}
            onSettingsUpdated={() => void refreshSettings()}
            onReplayInPlayground={handleReplayInPlayground}
            onBankSaved={() => {
              setBankRefreshSignal((n) => n + 1);
              void refreshStatsAndHealth();
            }}
          />
        )}
      </AppShell>

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        actions={commandActions}
      />
    </>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <WorkbenchApp />
    </ToastProvider>
  );
}
