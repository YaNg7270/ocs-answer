import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  FlaskConical,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type {
  AppSettings,
  DashboardStats,
  HealthStatus,
  ProviderDto,
  QueryLogItem,
  QueryTransport,
  QuestionType,
} from '@ocs-answer/shared';
import { api } from '@/lib/api';
import {
  formatDuration,
  formatPercent,
  formatTimeClock,
  getQuestionTypeLabel,
} from '@/lib/format';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Drawer } from '@/components/ui/Drawer';
import { EmptyState } from '@/components/ui/EmptyState';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { HourlyActivityBar } from '@/components/console/HourlyActivityBar';
import {
  AttemptExtraBadges,
  ConsensusVotesPanel,
  MathSandboxPanel,
  SearchSnippetsPanel,
  VisionTracePanel,
  getConsensusStatusMeta,
  getRoutingModeLabel,
} from '@/components/trace/TraceEvidencePanels';
import { QuestionTextPreview } from '@/components/trace/QuestionTextPreview';
import { useToast } from '@/components/ui/Toast';
import type { NavTab } from '@/components/layout/AppShell';

export interface InFlightQuery {
  queryId: string;
  question: string;
  questionType: QuestionType;
  transport: QueryTransport;
  startedAt: string;
}

export interface LiveConsoleViewProps {
  health: HealthStatus | null;
  stats: DashboardStats | null;
  providers: ProviderDto[];
  settings: AppSettings | null;
  logs: QueryLogItem[];
  inFlight: InFlightQuery[];
  freshLogIds: Set<string>;
  sseConnected: boolean;
  onRefresh: () => void;
  onNavigate: (tab: NavTab) => void;
  onOpenAddProvider: () => void;
  onReplayInPlayground: (item: QueryLogItem) => void;
  onBankSaved: () => void;
}

type StreamFilter = 'all' | 'local' | 'provider' | 'issue';

function getSourceBadge(item: QueryLogItem): { label: string; tone: BadgeTone } {
  if (item.status === 'hit_exact') return { label: '本地精确命中', tone: 'emerald' };
  if (item.status === 'hit_fuzzy') return { label: '本地模糊命中', tone: 'amber' };
  if (item.status === 'provider_success') {
    return { label: item.providerName || '上游模型', tone: 'cobalt' };
  }
  if (item.status === 'error') return { label: '请求异常', tone: 'crimson' };
  return { label: '未命中', tone: 'neutral' };
}

function getAttemptStatusMeta(status: QueryLogItem['attempts'][number]['status']): {
  label: string;
  tone: BadgeTone;
} {
  switch (status) {
    case 'hit':
      return { label: '命中', tone: 'emerald' };
    case 'success':
      return { label: '成功', tone: 'emerald' };
    case 'miss':
      return { label: '未命中', tone: 'neutral' };
    case 'skipped_circuit_open':
      return { label: '熔断跳过', tone: 'amber' };
    case 'error':
      return { label: '失败', tone: 'crimson' };
  }
}

export function LiveConsoleView({
  health,
  stats,
  providers,
  settings,
  logs,
  inFlight,
  freshLogIds,
  sseConnected,
  onRefresh,
  onNavigate,
  onOpenAddProvider,
  onReplayInPlayground,
  onBankSaved,
}: LiveConsoleViewProps) {
  const toast = useToast();
  const [filter, setFilter] = useState<StreamFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [savingToBank, setSavingToBank] = useState(false);
  const [reanswering, setReanswering] = useState(false);

  const enabledProviders = useMemo(
    () => providers.filter((p) => p.enabled),
    [providers],
  );

  const filteredLogs = useMemo(() => {
    return logs.filter((item) => {
      if (filter === 'local') {
        return item.hitSource === 'local_exact' || item.hitSource === 'local_fuzzy';
      }
      if (filter === 'provider') {
        return item.hitSource === 'provider';
      }
      if (filter === 'issue') {
        return item.status === 'not_found' || item.status === 'error';
      }
      return true;
    });
  }, [logs, filter]);

  const selectedLog = useMemo(() => {
    if (!selectedId) return filteredLogs[0] ?? null;
    return logs.find((l) => l.id === selectedId) ?? filteredLogs[0] ?? null;
  }, [logs, filteredLogs, selectedId]);

  const handleSelectLog = (item: QueryLogItem) => {
    setSelectedId(item.id);
    if (window.innerWidth < 1280) {
      setMobileDrawerOpen(true);
    }
  };

  const handleSaveToBank = async (item: QueryLogItem) => {
    if (!item.answer) return;
    setSavingToBank(true);
    try {
      await api.createBankItem({
        question: item.rawQuestion,
        type: item.questionType,
        options: item.options,
        answer: item.answer,
        answerParts: item.answerParts,
        explanation: item.explanation,
        source: 'manual',
        providerName: item.providerName ?? '手动录入',
        confidence: item.confidence || 1,
      });
      toast.success('已保存到本地题库');
      onBankSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存到本地题库失败');
    } finally {
      setSavingToBank(false);
    }
  };

  const handleReanswerAndOverwrite = async (item: QueryLogItem) => {
    setReanswering(true);
    try {
      const res = await api.reanswerBank({
        logId: item.id,
        forceConsensus: true,
        forceWebSearch: true,
        overwriteBank: true,
      });
      if (res.ok && res.answer) {
        toast.success(
          res.overwritten
            ? `重答完成，已更新本地题库：「${res.answer.slice(0, 36)}」`
            : `重答完成：「${res.answer.slice(0, 36)}」`,
        );
        onRefresh();
        onBankSaved();
      } else {
        toast.error(res.error || '重答未获得有效答案');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '重答并更新题库失败');
    } finally {
      setReanswering(false);
    }
  };

  const inspectorBody = selectedLog ? (
    <div className="space-y-4">
      {/* Status & metadata bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-hairline-subtle">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={getSourceBadge(selectedLog).tone} dot>
            {getSourceBadge(selectedLog).label}
          </Badge>
          <Badge tone="neutral">{getQuestionTypeLabel(selectedLog.questionType)}</Badge>
          <span
            title={
              selectedLog.transport === 'tiku-adapter'
                ? 'TikuAdapter 协议'
                : selectedLog.transport.toUpperCase()
            }
          >
            <Badge
              tone={selectedLog.transport === 'tiku-adapter' ? 'cobalt' : 'neutral'}
              mono={selectedLog.transport !== 'playground'}
            >
              {selectedLog.transport === 'tiku-adapter'
                ? 'Tiku'
                : selectedLog.transport === 'playground'
                  ? '模拟台'
                  : selectedLog.transport.toUpperCase()}
            </Badge>
          </span>
        </div>
        <span className="font-mono text-[12px] text-ink-secondary tnum">
          {formatTimeClock(selectedLog.createdAt)} / {formatDuration(selectedLog.latencyMs)}
        </span>
      </div>

      {/* Question & options */}
      <div>
        <div className="text-[12px] font-medium text-ink-secondary mb-1.5">收到题干</div>
        <div className="p-3 rounded-[6px] bg-canvas border border-hairline-subtle text-[13.5px] text-ink leading-[1.6] break-words">
          <QuestionTextPreview
            text={selectedLog.rawQuestion}
            transcribedText={selectedLog.visionTrace?.stemText}
          />
        </div>
        {selectedLog.options.length > 0 && (
          <ul className="mt-2 space-y-1">
            {selectedLog.options.map((opt, idx) => (
              <li
                key={idx}
                className="text-[12.5px] text-ink-secondary px-2.5 py-1.5 rounded-[5px] bg-surface border border-hairline-subtle leading-5"
              >
                <QuestionTextPreview text={opt} />
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Resolved Answer */}
      <div>
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-[12px] font-medium text-ink-secondary">返回给 OCS 的答案</span>
          {selectedLog.confidence > 0 && (
            <span className="font-mono text-[12px] text-ink-secondary tnum">
              置信度 {formatPercent(selectedLog.confidence, 0)}
            </span>
          )}
        </div>
        {selectedLog.answer ? (
          <div className="p-3 rounded-[6px] bg-cobalt-soft border border-cobalt-border">
            <div className="text-[14px] font-semibold text-ink break-words leading-6">
              {selectedLog.answer}
            </div>
            {selectedLog.explanation && (
              <p className="mt-1.5 text-[12.5px] text-ink-secondary leading-5">
                {selectedLog.explanation}
              </p>
            )}
          </div>
        ) : (
          <div className="p-3 rounded-[6px] bg-crimson-soft border border-crimson-border text-[13px] text-crimson leading-5">
            {selectedLog.errorMessage || '未能匹配或生成有效答案'}
          </div>
        )}
      </div>

      {/* Vision transcription evidence (when triggered) */}
      {selectedLog.visionTrace?.triggered && (
        <div className="p-3 rounded-[7px] bg-canvas border border-hairline-subtle">
          <VisionTracePanel visionTrace={selectedLog.visionTrace} compact />
        </div>
      )}

      {/* Local Python/SymPy Math Sandbox evidence (when triggered) */}
      {selectedLog.mathTrace?.triggered && (
        <div className="p-3 rounded-[7px] bg-canvas border border-hairline-subtle">
          <MathSandboxPanel mathTrace={selectedLog.mathTrace} compact />
        </div>
      )}

      {/* Web search evidence (when triggered) */}
      {selectedLog.searchTrace?.triggered && (
        <div className="p-3 rounded-[7px] bg-canvas border border-hairline-subtle">
          <SearchSnippetsPanel searchTrace={selectedLog.searchTrace} compact />
        </div>
      )}

      {/* Multi-model consensus comparison (when enabled) */}
      {selectedLog.consensus?.enabled && (
        <div className="p-3 rounded-[7px] bg-canvas border border-hairline-subtle">
          <ConsensusVotesPanel consensus={selectedLog.consensus} compact />
        </div>
      )}

      {/* Execution attempts trace */}
      <div>
        <div className="text-[12px] font-medium text-ink-secondary mb-2">执行链路明细</div>
        {selectedLog.attempts.length === 0 ? (
          <div className="text-[12.5px] text-ink-muted py-2">无上游调用记录</div>
        ) : (
          <ol className="space-y-2">
            {selectedLog.attempts.map((attempt, idx) => {
              const statusMeta = getAttemptStatusMeta(attempt.status);
              return (
                <li
                  key={idx}
                  className="p-2.5 rounded-[6px] bg-canvas border border-hairline-subtle text-[12.5px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono text-[11px] text-ink-muted tnum">
                        {idx + 1}.
                      </span>
                      <span className="font-medium text-ink truncate">
                        {attempt.providerName}
                      </span>
                      <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
                      <AttemptExtraBadges attempt={attempt} />
                    </div>
                    <span className="font-mono text-[12px] text-ink-secondary shrink-0 tnum">
                      {formatDuration(attempt.latencyMs)}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-secondary">
                    {attempt.modelUsed && (
                      <span className="font-mono">模型 {attempt.modelUsed}</span>
                    )}
                    {attempt.similarity !== undefined && attempt.similarity > 0 && (
                      <span className="font-mono tnum">
                        相似度 {formatPercent(attempt.similarity, 0)}
                      </span>
                    )}
                    {attempt.totalTokens !== undefined && attempt.totalTokens > 0 && (
                      <span className="font-mono tnum">
                        消耗 {attempt.totalTokens} tokens
                      </span>
                    )}
                  </div>
                  {attempt.reasoning && (
                    <div className="mt-1.5 text-[12px] text-ink-secondary bg-surface border border-hairline-subtle rounded-[5px] px-2.5 py-1.5 leading-5 break-words">
                      核验思路：{attempt.reasoning}
                    </div>
                  )}
                  {attempt.error && (
                    <div className="mt-1.5 text-[12px] text-crimson break-words">
                      {attempt.error}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </div>

      {/* Inspector actions */}
      <div className="pt-3 border-t border-hairline-subtle flex flex-wrap items-center gap-2">
        <Button
          variant="subtle"
          size="sm"
          loading={reanswering}
          icon={<RefreshCw className="h-3.5 w-3.5" />}
          onClick={() => handleReanswerAndOverwrite(selectedLog)}
        >
          重答并更新题库
        </Button>
        {selectedLog.answer && selectedLog.hitSource === 'provider' && (
          <Button
            variant="secondary"
            size="sm"
            loading={savingToBank}
            icon={<BookmarkPlus className="h-3.5 w-3.5" />}
            onClick={() => handleSaveToBank(selectedLog)}
          >
            保存到本地题库
          </Button>
        )}
        <Button
          variant="secondary"
          size="sm"
          icon={<FlaskConical className="h-3.5 w-3.5" />}
          onClick={() => {
            setMobileDrawerOpen(false);
            onReplayInPlayground(selectedLog);
          }}
        >
          在模拟答题台复现
        </Button>
      </div>
    </div>
  ) : (
    <div className="space-y-4">
      <div className="pb-3 border-b border-hairline-subtle">
        <h3 className="text-[14px] font-semibold text-ink">桥接就绪检查</h3>
        <p className="mt-0.5 text-[12.5px] text-ink-secondary">
          当 OCS 桌面版发起搜题请求时，此处将实时展示单题链路与原始报文。
        </p>
      </div>

      <div className="space-y-2.5">
        <div className="p-3 rounded-[6px] bg-canvas border border-hairline-subtle flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[12px] text-ink-secondary">OCS 本地接收入口</div>
            <div className="mt-0.5 font-mono text-[12.5px] text-ink truncate">
              http://{health?.host ?? '127.0.0.1'}:{health?.port ?? 3721}/api/ocs/query
            </div>
          </div>
          <Badge tone={health ? 'emerald' : 'crimson'} dot>
            {health ? '监听中' : '离线'}
          </Badge>
        </div>

        <div className="p-3 rounded-[6px] bg-canvas border border-hairline-subtle">
          <div className="flex items-center justify-between text-[12px] text-ink-secondary mb-2">
            <span>接入源健康状态</span>
            <span className="font-mono tnum">
              {enabledProviders.length}/{providers.length} 启用
            </span>
          </div>
          {providers.length === 0 ? (
            <p className="text-[12.5px] text-ink-secondary">
              尚未添加大模型或第三方题库源，当前仅查询本地题库。
            </p>
          ) : (
            <ul className="space-y-1.5">
              {providers.slice(0, 5).map((p) => (
                <li
                  key={p.id}
                  className="flex items-center justify-between gap-2 text-[12.5px]"
                >
                  <span className="truncate text-ink font-medium">{p.name}</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {!p.enabled ? (
                      <Badge tone="neutral">已停用</Badge>
                    ) : p.circuitBreaker.state === 'open' ? (
                      <Badge tone="crimson" dot>
                        已熔断
                      </Badge>
                    ) : p.circuitBreaker.state === 'half-open' ? (
                      <Badge tone="amber" dot>
                        探测恢复
                      </Badge>
                    ) : (
                      <Badge tone="emerald" dot>
                        就绪
                      </Badge>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-2 pt-1">
        <Button
          variant="primary"
          size="sm"
          icon={<FlaskConical className="h-3.5 w-3.5" />}
          onClick={() => onNavigate('playground')}
        >
          发送一条模拟答题
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => onNavigate('bridge')}
        >
          获取 OCS 接入配置
        </Button>
      </div>
    </div>
  );

  return (
    <div className="space-y-5">
      {/* First-run actionable banner when no provider is enabled */}
      {enabledProviders.length === 0 && (
        <div className="bg-surface border border-cobalt-border rounded-[10px] px-5 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="h-9 w-9 rounded-[7px] bg-cobalt-soft border border-cobalt-border flex items-center justify-center text-cobalt shrink-0 mt-0.5">
              <Sparkles className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[14.5px] font-semibold text-ink">
                两步完成 OCS 桌面版自动答题接入
              </h2>
              <p className="mt-0.5 text-[13px] text-ink-secondary leading-5">
                当前未启用上游模型或第三方题库源（仅能命中本地已有题库）。添加首个 API 接入源后，复制生成的 JSON 到 OCS 桌面版即可实时答题。
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button variant="primary" size="sm" onClick={onOpenAddProvider}>
              添加首个接入源
            </Button>
            <Button variant="secondary" size="sm" onClick={() => onNavigate('bridge')}>
              查看 OCS 配置
            </Button>
          </div>
        </div>
      )}

      {/* Unified Architectural Telemetry Ribbon + Hourly Activity Histogram */}
      <section
        aria-label="运行指标概览"
        className="bg-surface border border-hairline shadow-micro rounded-[10px] overflow-hidden"
      >
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-hairline-subtle">
          <div className="px-4 py-3.5">
            <div className="text-[12px] text-ink-secondary">累计查询请求</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-[22px] font-semibold text-ink tracking-[-0.02em] tnum leading-7">
                {stats?.totalQueries ?? 0}
              </span>
              <span className="text-[12px] text-ink-muted tnum">
                本地题库 {stats?.bankCount ?? health?.bankCount ?? 0} 条
              </span>
            </div>
          </div>

          <div className="px-4 py-3.5">
            <div className="text-[12px] text-ink-secondary">总答题命中率</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-[22px] font-semibold text-ink tracking-[-0.02em] tnum leading-7">
                {formatPercent(stats?.hitRate ?? 0, 1)}
              </span>
              <span className="text-[12px] text-emerald tnum">
                命中 {stats?.hitCount ?? 0} 次
              </span>
            </div>
          </div>

          <div className="px-4 py-3.5">
            <div className="text-[12px] text-ink-secondary">本地题库缓存占比</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-[22px] font-semibold text-ink tracking-[-0.02em] tnum leading-7">
                {formatPercent(stats?.localCacheRatio ?? 0, 1)}
              </span>
              <span className="text-[12px] text-ink-muted tnum">
                毫秒复用 {stats?.localCacheHits ?? 0} 次
              </span>
            </div>
          </div>

          <div className="px-4 py-3.5">
            <div className="text-[12px] text-ink-secondary">中位响应耗时</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-[22px] font-semibold text-ink font-mono tracking-[-0.02em] tnum leading-7">
                {formatDuration(stats?.medianLatencyMs ?? 0)}
              </span>
              <span className="text-[12px] text-ink-muted font-mono tnum">
                均值 {formatDuration(stats?.avgLatencyMs ?? 0)}
              </span>
            </div>
          </div>

          <div className="px-4 py-3.5 col-span-2 sm:col-span-1">
            <div className="text-[12px] text-ink-secondary">活跃路由与接入源</div>
            <div className="mt-1 flex items-center justify-between gap-2">
              <span className="text-[22px] font-semibold text-ink font-mono tracking-[-0.02em] tnum leading-7">
                {enabledProviders.length}
                <span className="text-[14px] font-normal text-ink-muted">
                  /{providers.length}
                </span>
              </span>
              <Badge tone={settings?.routingMode === 'priority' ? 'neutral' : 'cobalt'}>
                {getRoutingModeLabel(settings?.routingMode, true)}
              </Badge>
            </div>
          </div>
        </div>

        <HourlyActivityBar series={stats?.hourlySeries ?? []} />
      </section>

      {/* Asymmetric Split Plane: 60% Live Stream + 40% Trace Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left: Real-time OCS Stream */}
        <section className="xl:col-span-7 bg-surface border border-hairline rounded-[10px] overflow-hidden">
          <div className="px-4 py-3 border-b border-hairline-subtle flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <h2 className="text-[15px] font-semibold text-ink">实时答题流</h2>
              <Badge tone={sseConnected ? 'emerald' : 'amber'} dot>
                {sseConnected ? '实时推送中' : '重连中'}
              </Badge>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <SegmentedControl<StreamFilter>
                ariaLabel="按答题结果筛选"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: 'all', label: '全部', count: logs.length },
                  {
                    value: 'local',
                    label: '本地命中',
                    count: logs.filter(
                      (l) => l.hitSource === 'local_exact' || l.hitSource === 'local_fuzzy',
                    ).length,
                  },
                  {
                    value: 'provider',
                    label: '模型作答',
                    count: logs.filter((l) => l.hitSource === 'provider').length,
                  },
                  {
                    value: 'issue',
                    label: '未命中/异常',
                    count: logs.filter(
                      (l) => l.status === 'not_found' || l.status === 'error',
                    ).length,
                  },
                ]}
              />
              <Button
                variant="ghost"
                size="xs"
                onClick={onRefresh}
                aria-label="刷新实时记录"
                icon={<RefreshCw className="h-3.5 w-3.5" />}
              >
                刷新
              </Button>
            </div>
          </div>

          {/* Active in-flight OCS requests */}
          {inFlight.length > 0 && (
            <div className="border-b border-hairline-subtle bg-cobalt-soft/60 divide-y divide-cobalt-border/50">
              {inFlight.map((req) => (
                <div
                  key={req.queryId}
                  className="px-4 py-2.5 flex items-center justify-between gap-3 text-[13px]"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Loader2
                      className="h-3.5 w-3.5 text-cobalt animate-spin shrink-0"
                      aria-hidden="true"
                    />
                    <Badge tone="cobalt">{getQuestionTypeLabel(req.questionType)}</Badge>
                    <span className="truncate text-ink font-medium">{req.question}</span>
                  </div>
                  <span className="text-[12px] text-cobalt shrink-0">正在检索答案</span>
                </div>
              ))}
            </div>
          )}

          {/* Stream list */}
          {filteredLogs.length === 0 ? (
            <EmptyState
              icon={<Clock className="h-4 w-4" />}
              title={
                logs.length === 0
                  ? '等待来自 OCS 桌面版的答题请求'
                  : '当前筛选条件下暂无记录'
              }
              description={
                logs.length === 0
                  ? '将配置粘贴到 OCS 桌面版并开始刷课答题，或先在模拟答题台发送一道测试题验证全链路。'
                  : '切换上方的结果分组即可查看其他答题记录。'
              }
              action={
                logs.length === 0 ? (
                  <>
                    <Button
                      variant="primary"
                      size="sm"
                      icon={<FlaskConical className="h-3.5 w-3.5" />}
                      onClick={() => onNavigate('playground')}
                    >
                      前往模拟答题台
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => onNavigate('bridge')}
                    >
                      复制 OCS 配置
                    </Button>
                  </>
                ) : (
                  <Button variant="secondary" size="sm" onClick={() => setFilter('all')}>
                    显示全部记录
                  </Button>
                )
              }
            />
          ) : (
            <div className="divide-y divide-hairline-subtle max-h-[560px] overflow-y-auto">
              {filteredLogs.map((item) => {
                const isSelected = selectedLog?.id === item.id;
                const badge = getSourceBadge(item);
                const isFresh = freshLogIds.has(item.id);
                const StatusIcon =
                  item.status === 'error'
                    ? XCircle
                    : item.status === 'not_found'
                      ? AlertTriangle
                      : item.hitSource === 'local_exact' || item.hitSource === 'local_fuzzy'
                        ? Database
                        : item.hitSource === 'provider'
                          ? Cpu
                          : CheckCircle2;

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelectLog(item)}
                    className={[
                      'w-full text-left px-4 py-3 transition-colors duration-150 block',
                      isSelected ? 'bg-cobalt-soft/55' : 'hover:bg-canvas',
                      isFresh ? 'animate-row-flash' : '',
                    ].join(' ')}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[12px] text-ink-muted shrink-0 tnum">
                            {formatTimeClock(item.createdAt)}
                          </span>
                          <Badge tone="neutral">
                            {getQuestionTypeLabel(item.questionType)}
                          </Badge>
                          <div className="text-[13.5px] font-medium text-ink min-w-0 flex-1">
                            <QuestionTextPreview
                              text={item.rawQuestion}
                              transcribedText={item.visionTrace?.stemText}
                              compact
                              className="block truncate"
                            />
                          </div>
                        </div>
                        <div className="mt-1.5 flex items-center gap-2 text-[12.5px]">
                          <StatusIcon
                            className={[
                              'h-3.5 w-3.5 shrink-0',
                              item.status === 'error'
                                ? 'text-crimson'
                                : item.status === 'not_found'
                                  ? 'text-amber'
                                  : item.hitSource === 'provider'
                                    ? 'text-cobalt'
                                    : 'text-emerald',
                            ].join(' ')}
                            aria-hidden="true"
                          />
                          <span
                            className={[
                              'truncate',
                              item.answer ? 'text-ink-secondary' : 'text-crimson',
                            ].join(' ')}
                          >
                            {item.answer || item.errorMessage || '未搜索到答案'}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <div className="flex items-center gap-1 flex-wrap justify-end">
                          {item.visionTrace?.triggered && (
                            <Badge tone="neutral">视觉</Badge>
                          )}
                          {item.mathTrace?.triggered && item.mathTrace.result && (
                            <Badge tone="emerald">SymPy</Badge>
                          )}
                          {item.searchTrace?.triggered && (
                            <Badge tone="emerald">联网</Badge>
                          )}
                          {item.consensus?.enabled && (
                            <Badge tone={getConsensusStatusMeta(item.consensus.status).tone}>
                              {getConsensusStatusMeta(item.consensus.status).label}
                            </Badge>
                          )}
                          {item.consensus?.earlyExited && (
                            <Badge tone="emerald">早退</Badge>
                          )}
                          <Badge tone={badge.tone}>{badge.label}</Badge>
                        </div>
                        <span className="font-mono text-[12px] text-ink-muted tnum">
                          {formatDuration(item.latencyMs)}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Right: Persistent Desktop Inspector */}
        <aside className="hidden xl:block xl:col-span-5 bg-surface border border-hairline rounded-[10px] p-5 sticky top-[72px]">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h2 className="text-[15px] font-semibold text-ink">
              {selectedLog ? '单题链路检视' : '运行状态面板'}
            </h2>
            {selectedLog && selectedLog.attempts.some((a) => a.status === 'skipped_circuit_open') && (
              <Badge tone="amber" dot>
                <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                含熔断降级
              </Badge>
            )}
          </div>
          {inspectorBody}
        </aside>
      </div>

      {/* Mobile/Compact Drawer for inspecting clicked request */}
      <Drawer
        open={mobileDrawerOpen && Boolean(selectedLog)}
        onClose={() => setMobileDrawerOpen(false)}
        title="单题链路检视"
        subtitle={selectedLog ? `请求 ID ${selectedLog.id}` : undefined}
      >
        {inspectorBody}
      </Drawer>
    </div>
  );
}
