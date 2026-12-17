import React, { useCallback, useEffect, useState } from 'react';
import {
  BookmarkPlus,
  Calculator,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FlaskConical,
  Globe,
  KeyRound,
  Play,
  RefreshCw,
  Save,
  Scale,
  ScrollText,
  Search,
  Trash2,
} from 'lucide-react';
import type {
  AppSettings,
  AppSettingsUpdateInput,
  ConsensusJudgeMode,
  MathSandboxStatus,
  MathTestResult,
  ProviderDto,
  QueryLogItem,
  QuestionType,
  RoutingMode,
  WebSearchEngine,
  WebSearchMode,
  WebSearchTestResult,
} from '@ocs-answer/shared';
import { api } from '@/lib/api';
import { copyToClipboard } from '@/lib/clipboard';
import {
  formatDateTime,
  formatDuration,
  formatPercent,
  getQuestionTypeLabel,
} from '@/lib/format';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Drawer } from '@/components/ui/Drawer';
import { EmptyState } from '@/components/ui/EmptyState';
import {
  FormField,
  INPUT_CLASS,
  SELECT_CLASS,
  SELECT_COMPACT_CLASS,
  TEXTAREA_CLASS,
} from '@/components/ui/FormField';
import { JsonCodeBlock } from '@/components/ui/JsonCodeBlock';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import {
  AttemptExtraBadges,
  ConsensusVotesPanel,
  MathSandboxPanel,
  SearchSnippetsPanel,
  VisionTracePanel,
  getConsensusStatusMeta,
} from '@/components/trace/TraceEvidencePanels';
import { QuestionTextPreview } from '@/components/trace/QuestionTextPreview';
import { useToast } from '@/components/ui/Toast';

export interface LogsAndSettingsViewProps {
  settings: AppSettings | null;
  providers: ProviderDto[];
  refreshSignal: number;
  onSettingsUpdated: () => void;
  onReplayInPlayground: (item: QueryLogItem) => void;
  onBankSaved: () => void;
}

type SubTab = 'logs' | 'settings';

function getStatusMeta(status: QueryLogItem['status']): { label: string; tone: BadgeTone } {
  switch (status) {
    case 'hit_exact':
      return { label: '本地精确', tone: 'emerald' };
    case 'hit_fuzzy':
      return { label: '本地模糊', tone: 'amber' };
    case 'provider_success':
      return { label: '上游命中', tone: 'cobalt' };
    case 'not_found':
      return { label: '未命中', tone: 'neutral' };
    case 'error':
      return { label: '异常', tone: 'crimson' };
  }
}

export function LogsAndSettingsView({
  settings,
  providers,
  refreshSignal,
  onSettingsUpdated,
  onReplayInPlayground,
  onBankSaved,
}: LogsAndSettingsViewProps) {
  const toast = useToast();
  const [subTab, setSubTab] = useState<SubTab>('logs');

  // Logs state
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [transportFilter, setTransportFilter] = useState('all');
  const [page, setPage] = useState(1);
  const pageSize = 25;
  const [logs, setLogs] = useState<QueryLogItem[]>([]);
  const [totalLogs, setTotalLogs] = useState(0);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [inspectLog, setInspectLog] = useState<QueryLogItem | null>(null);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [clearingLogs, setClearingLogs] = useState(false);
  const [savingToBank, setSavingToBank] = useState(false);
  const [reansweringLog, setReansweringLog] = useState(false);

  // Settings draft state
  const [draft, setDraft] = useState<AppSettings | null>(settings);
  const [savingSettings, setSavingSettings] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [activePromptType, setActivePromptType] = useState<QuestionType>('single');

  // Web search key write-only & live test state
  const [webSearchApiKeyInput, setWebSearchApiKeyInput] = useState('');
  const [clearWebSearchApiKey, setClearWebSearchApiKey] = useState(false);
  const [searchTestQuery, setSearchTestQuery] = useState('普通蒸馏 烧瓶 液体体积 容积');
  const [testingSearch, setTestingSearch] = useState(false);
  const [searchTestResult, setSearchTestResult] = useState<WebSearchTestResult | null>(null);

  // Local Python / SymPy math sandbox status & test state
  const [mathStatus, setMathStatus] = useState<MathSandboxStatus | null>(null);
  const [loadingMathStatus, setLoadingMathStatus] = useState(false);
  const [testingMath, setTestingMath] = useState(false);
  const [mathTestResult, setMathTestResult] = useState<MathTestResult | null>(null);

  useEffect(() => {
    if (settings) {
      setDraft(settings);
      setWebSearchApiKeyInput('');
      setClearWebSearchApiKey(false);
    }
  }, [settings]);

  const loadMathStatus = useCallback(async () => {
    setLoadingMathStatus(true);
    try {
      const res = await api.getMathStatus();
      setMathStatus(res);
    } catch {
      setMathStatus(null);
    } finally {
      setLoadingMathStatus(false);
    }
  }, []);

  useEffect(() => {
    if (subTab === 'settings') {
      void loadMathStatus();
    }
  }, [subTab, loadMathStatus]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 240);
    return () => window.clearTimeout(t);
  }, [search]);

  const loadLogs = useCallback(async () => {
    setLoadingLogs(true);
    try {
      const res = await api.getLogs({
        q: debouncedSearch,
        status: statusFilter,
        transport: transportFilter,
        page,
        pageSize,
      });
      setLogs(res.items);
      setTotalLogs(res.total);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载调用日志失败');
    } finally {
      setLoadingLogs(false);
    }
  }, [debouncedSearch, statusFilter, transportFilter, page, toast]);

  useEffect(() => {
    if (subTab === 'logs') {
      void loadLogs();
    }
  }, [loadLogs, subTab, refreshSignal]);

  const handleClearLogs = async () => {
    setClearingLogs(true);
    try {
      const res = await api.clearLogs();
      toast.success(`已清空 ${res.deleted} 条调用日志`);
      setClearConfirmOpen(false);
      setPage(1);
      await loadLogs();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '清空日志失败');
    } finally {
      setClearingLogs(false);
    }
  };

  const handleSaveLogToBank = async (item: QueryLogItem) => {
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
        providerName: item.providerName ?? '日志沉淀',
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

  const handleReanswerLog = async (item: QueryLogItem) => {
    setReansweringLog(true);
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
            ? `重答完成，已更新本地题库：「${res.answer.slice(0, 34)}」`
            : `重答完成：「${res.answer.slice(0, 34)}」`,
        );
        onBankSaved();
        await loadLogs();
      } else {
        toast.error(res.error || '重答未获得有效答案');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '重答并更新题库失败');
    } finally {
      setReansweringLog(false);
    }
  };

  const handleTestWebSearch = async () => {
    if (!draft) return;
    if (!searchTestQuery.trim()) {
      toast.error('请先输入测试检索词');
      return;
    }
    setTestingSearch(true);
    setSearchTestResult(null);
    try {
      const res = await api.testWebSearch({
        query: searchTestQuery.trim(),
        engine: draft.webSearchEngine,
        apiKey: webSearchApiKeyInput.trim() || undefined,
        baseUrl: (draft.webSearchBaseUrl ?? '').trim() || undefined,
        maxResults: draft.webSearchMaxResults,
        timeoutMs: draft.webSearchTimeoutMs,
      });
      setSearchTestResult(res);
      if (res.ok) {
        toast.success(`联网检索成功，返回 ${res.results.length} 条结果（${formatDuration(res.latencyMs)}）`);
      } else {
        toast.error(res.error || '联网检索失败');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '测试联网检索失败');
    } finally {
      setTestingSearch(false);
    }
  };

  const handleTestMathSandbox = async () => {
    setTestingMath(true);
    setMathTestResult(null);
    try {
      const res = await api.testMathSandbox({
        timeoutMs: draft?.mathSandboxTimeoutMs ?? 3000,
      });
      setMathTestResult(res);
      if (res.ok) {
        toast.success(
          `SymPy 沙箱求解成功：${res.result ?? ''}（${formatDuration(res.latencyMs)}）`,
        );
      } else {
        toast.error(res.error || 'SymPy 沙箱执行失败');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '测试 SymPy 沙箱失败');
    } finally {
      setTestingMath(false);
    }
  };

  const handleGenerateToken = () => {
    if (!draft) return;
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    const token =
      'ocs_' +
      Array.from(bytes)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    setDraft({ ...draft, accessToken: token });
    setShowToken(true);
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setSavingSettings(true);
    try {
      const payload: AppSettingsUpdateInput = {
        routingMode: draft.routingMode,
        maxConcurrency: draft.maxConcurrency,
        defaultTimeoutMs: draft.defaultTimeoutMs,
        maxRetries: draft.maxRetries,
        retryBaseDelayMs: draft.retryBaseDelayMs,
        circuitBreakerThreshold: draft.circuitBreakerThreshold,
        circuitBreakerCooldownMs: draft.circuitBreakerCooldownMs,
        fuzzyMatchEnabled: draft.fuzzyMatchEnabled,
        fuzzyThreshold: draft.fuzzyThreshold,
        autoCacheEnabled: draft.autoCacheEnabled,
        autoCacheMinConfidence: draft.autoCacheMinConfidence,
        accessToken: draft.accessToken,
        multiAnswerSeparator: draft.multiAnswerSeparator,
        consensusMinModels: draft.consensusMinModels,
        consensusJudgeMode: draft.consensusJudgeMode,
        consensusJudgeProviderId: draft.consensusJudgeProviderId,
        consensusEarlyExit: draft.consensusEarlyExit,
        consensusQuorum: draft.consensusQuorum,
        autoCacheOnlyOnConsensus: draft.autoCacheOnlyOnConsensus,
        httpBankFirst: draft.httpBankFirst,
        visionTranscribeEnabled: draft.visionTranscribeEnabled,
        visionProviderId: draft.visionProviderId,
        mathSandboxEnabled: draft.mathSandboxEnabled,
        mathSandboxTimeoutMs: draft.mathSandboxTimeoutMs,
        mathProviderId: draft.mathProviderId,
        mathPythonPath: draft.mathPythonPath,
        webSearchMode: draft.webSearchMode,
        webSearchEngine: draft.webSearchEngine,
        webSearchBaseUrl: draft.webSearchBaseUrl,
        webSearchMaxResults: draft.webSearchMaxResults,
        webSearchTimeoutMs: draft.webSearchTimeoutMs,
        prompts: draft.prompts,
        ...(webSearchApiKeyInput.trim()
          ? { webSearchApiKey: webSearchApiKeyInput.trim() }
          : {}),
        ...(clearWebSearchApiKey ? { clearWebSearchApiKey: true } : {}),
      };
      await api.updateSettings(payload);
      setWebSearchApiKeyInput('');
      setClearWebSearchApiKey(false);
      toast.success('策略设置已保存');
      onSettingsUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存策略设置失败');
    } finally {
      setSavingSettings(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(totalLogs / pageSize));

  return (
    <div className="space-y-4">
      {/* Section Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl<SubTab>
          ariaLabel="切换日志与系统策略"
          value={subTab}
          onChange={setSubTab}
          size="md"
          options={[
            { value: 'logs', label: '调用审计日志', count: totalLogs },
            { value: 'settings', label: '系统策略与安全' },
          ]}
        />
      </div>

      {subTab === 'logs' ? (
        <div className="space-y-4">
          {/* Log Filter Toolbar */}
          <section className="bg-surface border border-hairline rounded-[10px] p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5 flex-1">
              <div className="relative flex-1 min-w-[220px] max-w-[360px]">
                <Search
                  className="h-4 w-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索题干、答案或错误信息..."
                  aria-label="搜索调用日志"
                  className={`${INPUT_CLASS} pl-9`}
                />
              </div>

              <select
                aria-label="按结果状态筛选"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className={`${SELECT_COMPACT_CLASS} min-w-[116px]`}
              >
                <option value="all">全部状态</option>
                <option value="hit_exact">本地精确</option>
                <option value="hit_fuzzy">本地模糊</option>
                <option value="provider_success">上游命中</option>
                <option value="not_found">未命中</option>
                <option value="error">请求异常</option>
              </select>

              <select
                aria-label="按请求通道筛选"
                value={transportFilter}
                onChange={(e) => {
                  setTransportFilter(e.target.value);
                  setPage(1);
                }}
                className={`${SELECT_COMPACT_CLASS} min-w-[116px]`}
              >
                <option value="all">全部通道</option>
                <option value="post">OCS POST</option>
                <option value="get">OCS GET</option>
                <option value="tiku-adapter">TikuAdapter</option>
                <option value="playground">模拟答题台</option>
              </select>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <Button
                variant="secondary"
                size="sm"
                loading={loadingLogs}
                icon={<RefreshCw className="h-3.5 w-3.5" />}
                onClick={loadLogs}
              >
                刷新
              </Button>
              <Button
                variant="danger"
                size="sm"
                disabled={totalLogs === 0}
                icon={<Trash2 className="h-3.5 w-3.5" />}
                onClick={() => setClearConfirmOpen(true)}
              >
                清空日志
              </Button>
            </div>
          </section>

          {/* Logs Table */}
          <section className="bg-surface border border-hairline rounded-[10px] overflow-hidden">
            {logs.length === 0 && !loadingLogs ? (
              <EmptyState
                icon={<ScrollText className="h-4 w-4" />}
                title="暂无调用日志记录"
                description="当 OCS 桌面版或模拟答题台发起查题请求后，完整的题目、路由尝试与原始响应将自动归档在此。"
              />
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[960px] table-fixed text-left border-collapse">
                    <thead>
                      <tr className="bg-well border-b border-hairline text-[12px] font-semibold text-ink-secondary">
                        <th className="py-2.5 pl-4 pr-2 w-[148px]">时间</th>
                        <th className="py-2.5 px-2 w-[74px]">通道</th>
                        <th className="py-2.5 px-2 w-[68px]">题型</th>
                        <th className="py-2.5 px-2.5">题干</th>
                        <th className="py-2.5 px-2.5 w-[198px]">返回答案 / 错误</th>
                        <th className="py-2.5 px-2.5 w-[144px]">命中状态</th>
                        <th className="py-2.5 px-2 w-[72px] text-right">耗时</th>
                        <th className="py-2.5 pl-2 pr-4 w-[68px] text-right">详情</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-hairline-subtle text-[13px]">
                      {logs.map((log) => {
                        const statusMeta = getStatusMeta(log.status);
                        const transportLabel =
                          log.transport === 'tiku-adapter'
                            ? 'Tiku'
                            : log.transport === 'playground'
                              ? '模拟台'
                              : log.transport.toUpperCase();
                        return (
                          <tr
                            key={log.id}
                            onClick={() => setInspectLog(log)}
                            className="hover:bg-canvas cursor-pointer transition-colors duration-100"
                          >
                            <td className="py-2.5 pl-4 pr-2 font-mono text-[12px] text-ink-secondary whitespace-nowrap tnum">
                              {formatDateTime(log.createdAt)}
                            </td>
                            <td
                              className="py-2.5 px-2"
                              title={
                                log.transport === 'tiku-adapter'
                                  ? 'TikuAdapter 协议'
                                  : transportLabel
                              }
                            >
                              <Badge
                                tone={log.transport === 'tiku-adapter' ? 'cobalt' : 'neutral'}
                                mono={log.transport !== 'playground'}
                              >
                                {transportLabel}
                              </Badge>
                            </td>
                            <td className="py-2.5 px-2 text-ink-secondary whitespace-nowrap">
                              {getQuestionTypeLabel(log.questionType)}
                            </td>
                            <td className="py-2.5 px-2.5">
                              <div className="truncate text-ink font-medium">
                                <QuestionTextPreview
                                  text={log.rawQuestion}
                                  transcribedText={log.visionTrace?.stemText}
                                  compact
                                  className="block truncate"
                                />
                              </div>
                            </td>
                            <td className="py-2.5 px-2.5">
                              <div
                                title={log.answer || log.errorMessage || '未命中'}
                                className={[
                                  'truncate',
                                  log.answer ? 'text-ink-secondary' : 'text-crimson',
                                ].join(' ')}
                              >
                                {log.answer || log.errorMessage || '未命中'}
                              </div>
                            </td>
                            <td className="py-2.5 px-2.5">
                              <div className="flex flex-col items-start gap-0.5 min-w-0">
                                <div className="flex items-center gap-1 flex-wrap">
                                  <Badge tone={statusMeta.tone} dot>
                                    {statusMeta.label}
                                  </Badge>
                                  {log.visionTrace?.triggered && (
                                    <Badge tone="neutral">视觉</Badge>
                                  )}
                                  {log.mathTrace?.triggered && log.mathTrace.result && (
                                    <Badge tone="emerald">SymPy</Badge>
                                  )}
                                  {log.consensus?.enabled && (
                                    <Badge
                                      tone={getConsensusStatusMeta(log.consensus.status).tone}
                                    >
                                      {getConsensusStatusMeta(log.consensus.status).label}
                                    </Badge>
                                  )}
                                  {log.consensus?.earlyExited && (
                                    <Badge tone="emerald">早退</Badge>
                                  )}
                                </div>
                                {log.providerName && (
                                  <span className="text-[11.5px] text-ink-muted truncate max-w-full">
                                    {log.providerName}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono text-[12px] text-ink tnum whitespace-nowrap">
                              {formatDuration(log.latencyMs)}
                            </td>
                            <td className="py-2.5 pl-2 pr-4 text-right whitespace-nowrap">
                              <Button
                                variant="ghost"
                                size="xs"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setInspectLog(log);
                                }}
                              >
                                检视
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="px-4 py-3 border-t border-hairline-subtle bg-canvas flex items-center justify-between gap-3 text-[12.5px]">
                  <span className="text-ink-secondary tnum">
                    共 {totalLogs} 条日志（第 {page} / {totalPages} 页）
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="secondary"
                      size="xs"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      上一页
                    </Button>
                    <Button
                      variant="secondary"
                      size="xs"
                      disabled={page >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    >
                      下一页
                    </Button>
                  </div>
                </div>
              </>
            )}
          </section>
        </div>
      ) : (
        /* System Settings Panel */
        draft && (
          <form onSubmit={handleSaveSettings} className="space-y-5">
            {/* Row 1: Multi-Model Consensus Strategy + Real-Time Web Search Grounding */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* Multi-Model Cross-Verification Card */}
              <section className="bg-surface border border-hairline shadow-micro rounded-[10px] p-5 space-y-4">
                <div className="pb-3 border-b border-hairline-subtle flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <Scale className="h-4 w-4 text-cobalt shrink-0" aria-hidden="true" />
                      <h2 className="text-[15px] font-semibold text-ink">多模型交叉验证策略</h2>
                    </div>
                    <p className="mt-0.5 text-[12.5px] text-ink-secondary">
                      并行调用多个模型独立作答与互相校验，显著压低单模型幻觉与错答缓存风险。
                    </p>
                  </div>
                </div>

                <FormField label="默认路由模式">
                  <SegmentedControl<RoutingMode>
                    ariaLabel="默认路由模式"
                    value={draft.routingMode}
                    onChange={(m) => setDraft({ ...draft, routingMode: m })}
                    size="sm"
                    options={[
                      { value: 'priority', label: '顺序降级' },
                      { value: 'race', label: '并发竞速' },
                      { value: 'consensus', label: '多模型交叉验证' },
                    ]}
                  />
                </FormField>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <FormField
                    label="参与交叉验证模型数（2–5）"
                    htmlFor="st-cons-min"
                    hint="按优先级取前 N 个已启用 LLM"
                  >
                    <input
                      id="st-cons-min"
                      type="number"
                      min="2"
                      max="5"
                      value={draft.consensusMinModels}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          consensusMinModels: Math.min(5, Math.max(2, Number(e.target.value) || 2)),
                        })
                      }
                      className={`${INPUT_CLASS} font-mono tnum`}
                    />
                  </FormField>

                  <FormField label="分歧裁决方式" htmlFor="st-cons-judge-mode">
                    <select
                      id="st-cons-judge-mode"
                      value={draft.consensusJudgeMode}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          consensusJudgeMode: e.target.value as ConsensusJudgeMode,
                        })
                      }
                      className={SELECT_CLASS}
                    >
                      <option value="strongest">强模型裁判终审（推荐）</option>
                      <option value="majority">少数服从多数</option>
                      <option value="none">仅标记分歧（取高置信）</option>
                    </select>
                  </FormField>
                </div>

                <FormField
                  label="裁判终审模型源"
                  htmlFor="st-cons-judge-prov"
                  hint="发生分歧时由该模型结合各方推理与联网资料作出最终裁决。"
                >
                  <select
                    id="st-cons-judge-prov"
                    value={draft.consensusJudgeProviderId}
                    onChange={(e) =>
                      setDraft({ ...draft, consensusJudgeProviderId: e.target.value })
                    }
                    className={SELECT_CLASS}
                  >
                    <option value="">自动选择最高优先级已启用模型</option>
                    {providers
                      .filter((p) => p.kind !== 'http-bank')
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}（{p.model || p.kind}）
                        </option>
                      ))}
                  </select>
                </FormField>

                <div className="space-y-2.5">
                  <div className="p-3 rounded-[7px] bg-canvas border border-hairline-subtle space-y-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-[13px] font-medium text-ink">
                          达标早退（Early-Exit Quorum）
                        </div>
                        <div className="text-[12px] text-ink-secondary">
                          一旦达到指定一致票数立即返回结果并中止其余慢模型，大幅降低耗时。
                        </div>
                      </div>
                      <ToggleSwitch
                        checked={draft.consensusEarlyExit}
                        onChange={(v) => setDraft({ ...draft, consensusEarlyExit: v })}
                        ariaLabel="启用达标早退"
                      />
                    </div>
                    {draft.consensusEarlyExit && (
                      <div className="flex items-center justify-between gap-3 pt-2 border-t border-hairline-subtle">
                        <label
                          htmlFor="st-cons-quorum"
                          className="text-[12.5px] text-ink-secondary"
                        >
                          早退一致票数阈值（2–5）
                        </label>
                        <input
                          id="st-cons-quorum"
                          type="number"
                          min="2"
                          max="5"
                          value={draft.consensusQuorum}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              consensusQuorum: Math.min(
                                5,
                                Math.max(2, Number(e.target.value) || 2),
                              ),
                            })
                          }
                          className={`${INPUT_CLASS} w-[88px] font-mono tnum`}
                        />
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-3 p-3 rounded-[7px] bg-canvas border border-hairline-subtle">
                    <div>
                      <div className="text-[13px] font-medium text-ink">
                        仅交叉一致时自动入库
                      </div>
                      <div className="text-[12px] text-ink-secondary">
                        交叉验证模式下仅多数达成一致时写入本地题库，防止争议错答污染缓存。
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={draft.autoCacheOnlyOnConsensus}
                      onChange={(v) => setDraft({ ...draft, autoCacheOnlyOnConsensus: v })}
                      ariaLabel="仅交叉一致时自动入库"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-3 p-3 rounded-[7px] bg-canvas border border-hairline-subtle">
                    <div>
                      <div className="text-[13px] font-medium text-ink">外部 HTTP 题库优先</div>
                      <div className="text-[12px] text-ink-secondary">
                        先查询已启用的第三方 HTTP 题库源，未命中再触发多模型交叉验证。
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={draft.httpBankFirst}
                      onChange={(v) => setDraft({ ...draft, httpBankFirst: v })}
                      ariaLabel="外部 HTTP 题库优先"
                    />
                  </div>
                </div>
              </section>

              {/* Real-Time Web Search Grounding Card */}
              <section className="bg-surface border border-hairline shadow-micro rounded-[10px] p-5 space-y-4">
                <div className="pb-3 border-b border-hairline-subtle">
                  <div className="flex items-center gap-2">
                    <Globe className="h-4 w-4 text-emerald shrink-0" aria-hidden="true" />
                    <h2 className="text-[15px] font-semibold text-ink">实时联网搜题与检索增强</h2>
                  </div>
                  <p className="mt-0.5 text-[12.5px] text-ink-secondary">
                    检索教材、百科与实时网络资料注入模型上下文，提升专业阈值与时政题准确率。
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <FormField label="联网触发策略">
                    <SegmentedControl<WebSearchMode>
                      ariaLabel="联网触发策略"
                      value={draft.webSearchMode}
                      onChange={(m) => setDraft({ ...draft, webSearchMode: m })}
                      size="sm"
                      options={[
                        { value: 'off', label: '关闭' },
                        { value: 'smart', label: '智能触发' },
                        { value: 'always', label: '始终联网' },
                      ]}
                    />
                  </FormField>

                  <FormField label="检索引擎" htmlFor="st-ws-engine">
                    <select
                      id="st-ws-engine"
                      value={draft.webSearchEngine}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          webSearchEngine: e.target.value as WebSearchEngine,
                        })
                      }
                      className={SELECT_CLASS}
                    >
                      <option value="free-web">免 Key 内置检索（Bing + 中文维基）</option>
                      <option value="bocha">博查 Bocha AI（中文教材/百科极强）</option>
                      <option value="tavily">Tavily Search</option>
                      <option value="searxng">自建 SearXNG 实例</option>
                    </select>
                  </FormField>
                </div>

                {(draft.webSearchEngine === 'bocha' || draft.webSearchEngine === 'tavily') && (
                  <FormField
                    label={`${draft.webSearchEngine === 'bocha' ? '博查 Bocha' : 'Tavily'} API Key`}
                    htmlFor="st-ws-key"
                    hint={
                      draft.hasWebSearchApiKey
                        ? `当前已加密保存（${draft.webSearchApiKeyMasked}）；留空保持不变。`
                        : '服务端 AES-256-GCM 加密存储，不会明文回传前端。'
                    }
                  >
                    <input
                      id="st-ws-key"
                      type="password"
                      autoComplete="new-password"
                      value={webSearchApiKeyInput}
                      onChange={(e) => {
                        setWebSearchApiKeyInput(e.target.value);
                        setClearWebSearchApiKey(false);
                      }}
                      placeholder={
                        draft.hasWebSearchApiKey ? '留空保持当前密钥' : '输入检索引擎 API Key'
                      }
                      className={`${INPUT_CLASS} font-mono`}
                    />
                    {draft.hasWebSearchApiKey && (
                      <label className="mt-1 inline-flex items-center gap-2 text-[12px] text-ink-secondary cursor-pointer">
                        <input
                          type="checkbox"
                          checked={clearWebSearchApiKey}
                          onChange={(e) => {
                            setClearWebSearchApiKey(e.target.checked);
                            if (e.target.checked) setWebSearchApiKeyInput('');
                          }}
                          className="rounded border-hairline text-cobalt focus:ring-cobalt"
                        />
                        <span>清空已保存的联网检索密钥</span>
                      </label>
                    )}
                  </FormField>
                )}

                {draft.webSearchEngine === 'searxng' && (
                  <FormField
                    label="SearXNG 服务地址"
                    htmlFor="st-ws-baseurl"
                    hint="例如 http://127.0.0.1:8080（需启用 JSON 输出格式）"
                  >
                    <input
                      id="st-ws-baseurl"
                      type="url"
                      value={draft.webSearchBaseUrl}
                      onChange={(e) =>
                        setDraft({ ...draft, webSearchBaseUrl: e.target.value })
                      }
                      placeholder="http://127.0.0.1:8080"
                      className={`${INPUT_CLASS} font-mono`}
                    />
                  </FormField>
                )}

                <div className="grid grid-cols-2 gap-3.5">
                  <FormField label="返回条数上限（1–8）" htmlFor="st-ws-max">
                    <input
                      id="st-ws-max"
                      type="number"
                      min="1"
                      max="8"
                      value={draft.webSearchMaxResults}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          webSearchMaxResults: Math.min(
                            8,
                            Math.max(1, Number(e.target.value) || 4),
                          ),
                        })
                      }
                      className={`${INPUT_CLASS} font-mono tnum`}
                    />
                  </FormField>
                  <FormField label="检索超时（ms）" htmlFor="st-ws-timeout">
                    <input
                      id="st-ws-timeout"
                      type="number"
                      min="1500"
                      max="15000"
                      step="500"
                      value={draft.webSearchTimeoutMs}
                      onChange={(e) =>
                        setDraft({ ...draft, webSearchTimeoutMs: Number(e.target.value) || 5000 })
                      }
                      className={`${INPUT_CLASS} font-mono tnum`}
                    />
                  </FormField>
                </div>

                {/* Inline Web Search Live Test Runner */}
                <div className="pt-2 border-t border-hairline-subtle space-y-2.5">
                  <div className="text-[12.5px] font-medium text-ink">在线测试当前检索引擎</div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={searchTestQuery}
                      onChange={(e) => setSearchTestQuery(e.target.value)}
                      placeholder="输入检索词，例如：普通蒸馏 烧瓶 液体体积 容积"
                      aria-label="测试联网检索词"
                      className={`${INPUT_CLASS} flex-1`}
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={testingSearch}
                      icon={<Search className="h-3.5 w-3.5" />}
                      onClick={handleTestWebSearch}
                    >
                      测试联网检索
                    </Button>
                  </div>

                  {searchTestResult && (
                    <div className="p-3 rounded-[7px] bg-canvas border border-hairline-subtle space-y-2 text-[12px]">
                      <div className="flex items-center justify-between gap-2">
                        <Badge tone={searchTestResult.ok ? 'emerald' : 'crimson'} dot>
                          {searchTestResult.ok
                            ? `返回 ${searchTestResult.results.length} 条片段`
                            : '检索失败'}
                        </Badge>
                        <span className="font-mono text-ink-secondary tnum">
                          {formatDuration(searchTestResult.latencyMs)}
                        </span>
                      </div>
                      {searchTestResult.error && (
                        <div className="text-crimson">{searchTestResult.error}</div>
                      )}
                      {searchTestResult.results.slice(0, 3).map((r, i) => (
                        <a
                          key={i}
                          href={r.url}
                          target="_blank"
                          rel="noreferrer"
                          className="block p-2 rounded-[5px] bg-surface border border-hairline-subtle hover:border-cobalt transition-colors"
                        >
                          <div className="flex items-center justify-between gap-2 font-medium text-ink">
                            <span className="truncate">{r.title}</span>
                            <ExternalLink className="h-3 w-3 text-ink-muted shrink-0" />
                          </div>
                          {r.snippet && (
                            <p className="mt-0.5 text-ink-secondary line-clamp-2 leading-4">
                              {r.snippet}
                            </p>
                          )}
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            </div>

            {/* Row 1.5: Vision Transcription + Local Python/SymPy Math Sandbox */}
            <section className="bg-surface border border-hairline shadow-micro rounded-[10px] p-5 space-y-4">
              <div className="pb-3 border-b border-hairline-subtle flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <Calculator className="h-4 w-4 text-cobalt shrink-0" aria-hidden="true" />
                    <h2 className="text-[15px] font-semibold text-ink">
                      视觉转写与本地 Python / SymPy 数学沙箱
                    </h2>
                  </div>
                  <p className="mt-0.5 text-[12.5px] text-ink-secondary">
                    图片题先经单一视觉模型转写为 LaTeX 题干与选项映射表，再交由本地 AST 沙箱精确符号计算。
                  </p>
                </div>

                {/* Live Python / SymPy environment pill */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {loadingMathStatus ? (
                    <Badge tone="neutral">检测 Python 环境中</Badge>
                  ) : mathStatus?.available ? (
                    <>
                      <Badge tone="emerald" dot mono>
                        Python {mathStatus.pythonVersion || 'OK'}
                      </Badge>
                      {mathStatus.packages.sympy && (
                        <Badge tone="cobalt" mono>
                          SymPy {mathStatus.packages.sympy}
                        </Badge>
                      )}
                      {mathStatus.packages.numpy && (
                        <Badge tone="neutral" mono>
                          NumPy {mathStatus.packages.numpy}
                        </Badge>
                      )}
                      {mathStatus.packages.scipy && (
                        <Badge tone="neutral" mono>
                          SciPy {mathStatus.packages.scipy}
                        </Badge>
                      )}
                    </>
                  ) : (
                    <Badge tone="amber" dot>
                      Python / SymPy 未就绪
                    </Badge>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                {/* Left: Unified Vision OCR Transcription */}
                <div className="space-y-3.5">
                  <div className="flex items-center justify-between gap-3 p-3 rounded-[7px] bg-canvas border border-hairline-subtle">
                    <div>
                      <div className="text-[13px] font-medium text-ink">
                        启用统一视觉转写（Vision OCR）
                      </div>
                      <div className="text-[12px] text-ink-secondary">
                        含图题先转写为纯文本 + LaTeX，让纯文本强模型与 SymPy 也能准确解题，并自动反向映射 [图片N]。
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={draft.visionTranscribeEnabled}
                      onChange={(v) => setDraft({ ...draft, visionTranscribeEnabled: v })}
                      ariaLabel="启用统一视觉转写"
                    />
                  </div>

                  <FormField
                    label="指定视觉转写源"
                    htmlFor="st-vision-prov"
                    hint="留空则自动选择优先级最高的「支持视觉」已启用模型。"
                  >
                    <select
                      id="st-vision-prov"
                      value={draft.visionProviderId}
                      onChange={(e) =>
                        setDraft({ ...draft, visionProviderId: e.target.value })
                      }
                      className={SELECT_CLASS}
                    >
                      <option value="">自动选择首个支持视觉的已启用模型</option>
                      {providers
                        .filter((p) => p.kind !== 'http-bank' && p.supportsVision)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}（{p.model || p.kind}）
                          </option>
                        ))}
                    </select>
                  </FormField>
                </div>

                {/* Right: Local Python + SymPy Symbolic Math Sandbox */}
                <div className="space-y-3.5">
                  <div className="flex items-center justify-between gap-3 p-3 rounded-[7px] bg-canvas border border-hairline-subtle">
                    <div>
                      <div className="text-[13px] font-medium text-ink">
                        启用本地 Python / SymPy 数学沙箱
                      </div>
                      <div className="text-[12px] text-ink-secondary">
                        行列式、矩阵、微积分与方程题自动生成安全 AST 沙箱脚本精确求解，彻底杜绝心算失误。
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={draft.mathSandboxEnabled}
                      onChange={(v) => setDraft({ ...draft, mathSandboxEnabled: v })}
                      ariaLabel="启用本地 Python SymPy 数学沙箱"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <FormField label="代码生成模型源" htmlFor="st-math-prov">
                      <select
                        id="st-math-prov"
                        value={draft.mathProviderId}
                        onChange={(e) =>
                          setDraft({ ...draft, mathProviderId: e.target.value })
                        }
                        className={SELECT_CLASS}
                      >
                        <option value="">自动最高优先级</option>
                        {providers
                          .filter((p) => p.kind !== 'http-bank')
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                      </select>
                    </FormField>

                    <FormField label="沙箱超时（ms）" htmlFor="st-math-timeout">
                      <input
                        id="st-math-timeout"
                        type="number"
                        min="1000"
                        max="10000"
                        step="500"
                        value={draft.mathSandboxTimeoutMs}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            mathSandboxTimeoutMs: Math.min(
                              10000,
                              Math.max(1000, Number(e.target.value) || 3000),
                            ),
                          })
                        }
                        className={`${INPUT_CLASS} font-mono tnum`}
                      />
                    </FormField>

                    <FormField label="Python 路径" htmlFor="st-math-py">
                      <input
                        id="st-math-py"
                        type="text"
                        value={draft.mathPythonPath}
                        onChange={(e) =>
                          setDraft({ ...draft, mathPythonPath: e.target.value })
                        }
                        placeholder="python"
                        className={`${INPUT_CLASS} font-mono`}
                      />
                    </FormField>
                  </div>

                  {/* Inline SymPy Sandbox Test Button & Output */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={testingMath}
                      icon={<Play className="h-3.5 w-3.5" />}
                      onClick={handleTestMathSandbox}
                    >
                      测试 SymPy 沙箱
                    </Button>
                    <span className="text-[12px] text-ink-muted">
                      内置 4×4 行列式 x³ 系数求解基准（期望值 -2）
                    </span>
                  </div>

                  {mathTestResult && (
                    <div
                      className={[
                        'p-2.5 rounded-[6px] border text-[12px] flex flex-wrap items-center justify-between gap-2',
                        mathTestResult.ok
                          ? 'bg-emerald-soft border-emerald-border text-emerald'
                          : 'bg-crimson-soft border-crimson-border text-crimson',
                      ].join(' ')}
                    >
                      <span className="font-medium">
                        {mathTestResult.ok
                          ? `SymPy 计算通过：RESULT = ${mathTestResult.result}`
                          : `执行失败：${mathTestResult.error || '未知错误'}`}
                      </span>
                      <span className="font-mono tnum">
                        {formatDuration(mathTestResult.latencyMs)}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* Row 2: Local Cache & Concurrency / Access Token */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* Local cache & matching policy */}
              <section className="bg-surface border border-hairline shadow-micro rounded-[10px] p-5 space-y-4">
                <div className="pb-3 border-b border-hairline-subtle">
                  <h2 className="text-[15px] font-semibold text-ink">本地题库缓存与匹配策略</h2>
                  <p className="mt-0.5 text-[12.5px] text-ink-secondary">
                    控制模糊匹配灵敏度与高置信度答案自动入库规则。
                  </p>
                </div>

                <div className="flex items-center justify-between gap-3 p-3 rounded-[7px] bg-canvas border border-hairline-subtle">
                  <div>
                    <div className="text-[13px] font-medium text-ink">
                      高置信度答案自动写入本地题库
                    </div>
                    <div className="text-[12px] text-ink-secondary">
                      下次遇到相同或高度相似题目时直接毫秒级返回，节省模型费用。
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={draft.autoCacheEnabled}
                    onChange={(v) => setDraft({ ...draft, autoCacheEnabled: v })}
                    ariaLabel="开启高置信度自动缓存"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3.5">
                  <FormField
                    label="自动入库最低置信度"
                    htmlFor="st-automin"
                    hint="建议 0.75 至 0.90"
                  >
                    <input
                      id="st-automin"
                      type="number"
                      step="0.05"
                      min="0"
                      max="1"
                      value={draft.autoCacheMinConfidence}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          autoCacheMinConfidence: Number(e.target.value),
                        })
                      }
                      className={`${INPUT_CLASS} font-mono tnum`}
                    />
                  </FormField>

                  <FormField
                    label="多选 / 多空答案分隔符"
                    htmlFor="st-sep"
                    hint="OCS 默认推荐 #"
                  >
                    <input
                      id="st-sep"
                      type="text"
                      value={draft.multiAnswerSeparator}
                      onChange={(e) =>
                        setDraft({ ...draft, multiAnswerSeparator: e.target.value })
                      }
                      className={`${INPUT_CLASS} font-mono`}
                    />
                  </FormField>
                </div>

                <div className="flex items-center justify-between gap-3 p-3 rounded-[7px] bg-canvas border border-hairline-subtle">
                  <div>
                    <div className="text-[13px] font-medium text-ink">启用本地题库模糊匹配</div>
                    <div className="text-[12px] text-ink-secondary">
                      允许标点或措辞略有差异的同题命中本地缓存。
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={draft.fuzzyMatchEnabled}
                    onChange={(v) => setDraft({ ...draft, fuzzyMatchEnabled: v })}
                    ariaLabel="启用模糊匹配"
                  />
                </div>

                <FormField
                  label={`模糊匹配相似度阈值（当前 ${formatPercent(draft.fuzzyThreshold, 0)}）`}
                  htmlFor="st-fuzzy"
                  hint="阈值越高越严谨，避免相似干扰题误命中；建议不低于 0.85。"
                >
                  <input
                    id="st-fuzzy"
                    type="range"
                    min="0.6"
                    max="0.99"
                    step="0.01"
                    disabled={!draft.fuzzyMatchEnabled}
                    value={draft.fuzzyThreshold}
                    onChange={(e) =>
                      setDraft({ ...draft, fuzzyThreshold: Number(e.target.value) })
                    }
                    className="w-full accent-cobalt"
                  />
                </FormField>
              </section>

              {/* Orchestration, Concurrency & Security */}
              <section className="bg-surface border border-hairline shadow-micro rounded-[10px] p-5 space-y-4">
                <div className="pb-3 border-b border-hairline-subtle">
                  <h2 className="text-[15px] font-semibold text-ink">调度限流与接口访问令牌</h2>
                  <p className="mt-0.5 text-[12.5px] text-ink-secondary">
                    调整并发队列、失败重试、熔断恢复窗口与本地 OCS 鉴权令牌。
                  </p>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <FormField label="最大并发数" htmlFor="st-conc">
                    <input
                      id="st-conc"
                      type="number"
                      min="1"
                      max="64"
                      value={draft.maxConcurrency}
                      onChange={(e) =>
                        setDraft({ ...draft, maxConcurrency: Number(e.target.value) })
                      }
                      className={`${INPUT_CLASS} font-mono tnum`}
                    />
                  </FormField>
                  <FormField label="默认超时（ms）" htmlFor="st-timeout">
                    <input
                      id="st-timeout"
                      type="number"
                      min="1000"
                      max="120000"
                      step="1000"
                      value={draft.defaultTimeoutMs}
                      onChange={(e) =>
                        setDraft({ ...draft, defaultTimeoutMs: Number(e.target.value) })
                      }
                      className={`${INPUT_CLASS} font-mono tnum`}
                    />
                  </FormField>
                  <FormField label="失败重试次数" htmlFor="st-retry">
                    <input
                      id="st-retry"
                      type="number"
                      min="0"
                      max="5"
                      value={draft.maxRetries}
                      onChange={(e) =>
                        setDraft({ ...draft, maxRetries: Number(e.target.value) })
                      }
                      className={`${INPUT_CLASS} font-mono tnum`}
                    />
                  </FormField>
                  <FormField label="熔断连续失败阈值" htmlFor="st-cb-th">
                    <input
                      id="st-cb-th"
                      type="number"
                      min="1"
                      max="20"
                      value={draft.circuitBreakerThreshold}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          circuitBreakerThreshold: Number(e.target.value),
                        })
                      }
                      className={`${INPUT_CLASS} font-mono tnum`}
                    />
                  </FormField>
                  <FormField
                    label="熔断冷却时间（ms）"
                    htmlFor="st-cb-cd"
                    className="col-span-2"
                  >
                    <input
                      id="st-cb-cd"
                      type="number"
                      min="5000"
                      max="600000"
                      step="5000"
                      value={draft.circuitBreakerCooldownMs}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          circuitBreakerCooldownMs: Number(e.target.value),
                        })
                      }
                      className={`${INPUT_CLASS} font-mono tnum`}
                    />
                  </FormField>
                </div>

                {/* Access Token Management */}
                <div className="pt-2 border-t border-hairline-subtle space-y-2">
                  <FormField
                    label="OCS 本地访问令牌（留空则免鉴权）"
                    htmlFor="st-token"
                    hint="启用后，OCS 配置请求头需携带 X-OCS-Token，可在「OCS 接入配置」页一键同步。"
                  >
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <input
                          id="st-token"
                          type={showToken ? 'text' : 'password'}
                          value={draft.accessToken}
                          onChange={(e) =>
                            setDraft({ ...draft, accessToken: e.target.value })
                          }
                          placeholder="未设置访问令牌"
                          className={`${INPUT_CLASS} font-mono pr-9`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowToken((v) => !v)}
                          aria-label={showToken ? '隐藏令牌' : '显示令牌'}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-muted hover:text-ink p-1"
                        >
                          {showToken ? (
                            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<KeyRound className="h-3.5 w-3.5" />}
                        onClick={handleGenerateToken}
                      >
                        随机生成
                      </Button>
                      {draft.accessToken && (
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<Copy className="h-3.5 w-3.5" />}
                          onClick={async () => {
                            if (await copyToClipboard(draft.accessToken)) {
                              toast.success('已复制访问令牌');
                            }
                          }}
                        >
                          复制
                        </Button>
                      )}
                    </div>
                  </FormField>
                </div>
              </section>
            </div>

            {/* Prompt Tuning per Question Type */}
            <section className="bg-surface border border-hairline rounded-[10px] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-hairline-subtle">
                <div>
                  <h2 className="text-[15px] font-semibold text-ink">分题型模型提示词调优</h2>
                  <p className="mt-0.5 text-[12.5px] text-ink-secondary">
                    按 OCS 题目类型精细约束模型输出，提高答案抽取准确率。
                  </p>
                </div>
                <SegmentedControl<QuestionType>
                  ariaLabel="选择提示词题型"
                  value={activePromptType}
                  onChange={setActivePromptType}
                  options={[
                    { value: 'single', label: '单选题' },
                    { value: 'multiple', label: '多选题' },
                    { value: 'judgement', label: '判断题' },
                    { value: 'completion', label: '填空题' },
                    { value: 'unknown', label: '未知题型' },
                  ]}
                />
              </div>

              <FormField
                label={`${getQuestionTypeLabel(activePromptType)}系统提示词`}
                htmlFor="st-prompt-editor"
              >
                <textarea
                  id="st-prompt-editor"
                  rows={5}
                  value={draft.prompts[activePromptType]}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      prompts: {
                        ...draft.prompts,
                        [activePromptType]: e.target.value,
                      },
                    })
                  }
                  className={TEXTAREA_CLASS}
                />
              </FormField>

              <div className="pt-2 border-t border-hairline-subtle flex items-center justify-end gap-2.5">
                <Button
                  variant="secondary"
                  size="md"
                  onClick={() => {
                    if (settings) setDraft(settings);
                  }}
                >
                  还原修改
                </Button>
                <Button
                  variant="primary"
                  size="md"
                  loading={savingSettings}
                  type="submit"
                  icon={<Save className="h-4 w-4" />}
                >
                  保存策略设置
                </Button>
              </div>
            </section>
          </form>
        )
      )}

      {/* Full Log Detail Inspection Drawer */}
      <Drawer
        open={Boolean(inspectLog)}
        onClose={() => setInspectLog(null)}
        title="调用审计日志详情"
        subtitle={
          inspectLog
            ? `时间 ${formatDateTime(inspectLog.createdAt)}  请求编号 ${inspectLog.id}`
            : undefined
        }
        widthClass="w-full max-w-[640px]"
        footer={
          inspectLog ? (
            <>
              <Button
                variant="subtle"
                size="sm"
                loading={reansweringLog}
                icon={<RefreshCw className="h-3.5 w-3.5" />}
                onClick={() => handleReanswerLog(inspectLog)}
              >
                重答并更新题库
              </Button>
              {inspectLog.answer && (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={savingToBank}
                  icon={<BookmarkPlus className="h-3.5 w-3.5" />}
                  onClick={() => handleSaveLogToBank(inspectLog)}
                >
                  保存到本地题库
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                icon={<FlaskConical className="h-3.5 w-3.5" />}
                onClick={() => {
                  const target = inspectLog;
                  setInspectLog(null);
                  onReplayInPlayground(target);
                }}
              >
                在模拟答题台复现
              </Button>
            </>
          ) : undefined
        }
      >
        {inspectLog && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={getStatusMeta(inspectLog.status).tone} dot>
                {getStatusMeta(inspectLog.status).label}
              </Badge>
              <Badge tone="neutral">{getQuestionTypeLabel(inspectLog.questionType)}</Badge>
              <span
                title={
                  inspectLog.transport === 'tiku-adapter'
                    ? 'TikuAdapter 协议'
                    : inspectLog.transport.toUpperCase()
                }
              >
                <Badge
                  tone={inspectLog.transport === 'tiku-adapter' ? 'cobalt' : 'neutral'}
                  mono={inspectLog.transport !== 'playground'}
                >
                  {inspectLog.transport === 'tiku-adapter'
                    ? 'Tiku'
                    : inspectLog.transport === 'playground'
                      ? '模拟台'
                      : inspectLog.transport.toUpperCase()}
                </Badge>
              </span>
              <Badge tone="neutral" mono>
                {formatDuration(inspectLog.latencyMs)}
              </Badge>
              {inspectLog.totalTokens > 0 && (
                <Badge tone="neutral" mono>
                  {inspectLog.totalTokens} tokens
                </Badge>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="text-[12px] font-medium text-ink-secondary">原始题干</div>
              <div className="p-3 rounded-[6px] bg-canvas border border-hairline-subtle text-[13px] text-ink leading-6 break-words">
                <QuestionTextPreview
                  text={inspectLog.rawQuestion}
                  transcribedText={inspectLog.visionTrace?.stemText}
                />
              </div>
              {inspectLog.options.length > 0 && (
                <div className="text-[12px] text-ink-secondary space-y-1 pt-1">
                  {inspectLog.options.map((opt, idx) => (
                    <div
                      key={idx}
                      className="px-2.5 py-1.5 rounded bg-surface border border-hairline-subtle"
                    >
                      <QuestionTextPreview text={opt} />
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="text-[12px] font-medium text-ink-secondary">最终答案</div>
              <div className="p-3 rounded-[6px] bg-cobalt-soft border border-cobalt-border text-[13.5px] font-semibold text-ink break-words">
                {inspectLog.answer || inspectLog.errorMessage || '无答案'}
              </div>
              {inspectLog.explanation && (
                <p className="text-[12.5px] text-ink-secondary leading-5">
                  {inspectLog.explanation}
                </p>
              )}
            </div>

            {inspectLog.visionTrace?.triggered && (
              <div className="p-3 rounded-[7px] bg-canvas border border-hairline-subtle">
                <VisionTracePanel visionTrace={inspectLog.visionTrace} />
              </div>
            )}

            {inspectLog.mathTrace?.triggered && (
              <div className="p-3 rounded-[7px] bg-canvas border border-hairline-subtle">
                <MathSandboxPanel mathTrace={inspectLog.mathTrace} />
              </div>
            )}

            {inspectLog.searchTrace?.triggered && (
              <div className="p-3 rounded-[7px] bg-canvas border border-hairline-subtle">
                <SearchSnippetsPanel searchTrace={inspectLog.searchTrace} />
              </div>
            )}

            {inspectLog.consensus?.enabled && (
              <div className="p-3 rounded-[7px] bg-canvas border border-hairline-subtle">
                <ConsensusVotesPanel consensus={inspectLog.consensus} />
              </div>
            )}

            <div className="space-y-2">
              <div className="text-[12px] font-medium text-ink-secondary">
                各阶段尝试记录（{inspectLog.attempts.length}）
              </div>
              {inspectLog.attempts.map((att, idx) => (
                <div
                  key={idx}
                  className="p-3 rounded-[6px] bg-canvas border border-hairline-subtle text-[12.5px] space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <span className="font-medium text-ink">
                        {idx + 1}. {att.providerName}
                        {att.modelUsed ? (
                          <span className="ml-2 font-mono text-[11.5px] text-ink-muted">
                            {att.modelUsed}
                          </span>
                        ) : null}
                      </span>
                      <AttemptExtraBadges attempt={att} />
                    </div>
                    <span className="font-mono text-ink-secondary tnum shrink-0">
                      {formatDuration(att.latencyMs)}
                    </span>
                  </div>
                  {att.reasoning && (
                    <div className="p-2 rounded bg-surface border border-hairline-subtle text-[12px] text-ink-secondary leading-5 break-words">
                      核验思路：{att.reasoning}
                    </div>
                  )}
                  {att.rawResponsePreview && (
                    <pre className="p-2 rounded bg-surface border border-hairline-subtle font-mono text-[11.5px] text-ink-secondary overflow-x-auto whitespace-pre-wrap break-all m-0">
                      {att.rawResponsePreview}
                    </pre>
                  )}
                  {att.error && <div className="text-crimson">{att.error}</div>}
                </div>
              ))}
            </div>

            <JsonCodeBlock
              code={JSON.stringify(inspectLog, null, 2)}
              title="完整日志对象 JSON"
              copyLabel="复制日志 JSON"
              copiedLabel="已复制"
              maxHeightClass="max-h-[280px]"
            />
          </div>
        )}
      </Drawer>

      <ConfirmDialog
        open={clearConfirmOpen}
        onClose={() => setClearConfirmOpen(false)}
        onConfirm={handleClearLogs}
        danger
        loading={clearingLogs}
        title="清空全部调用日志"
        description="清空后历史查题记录将被永久删除，本地题库与接入源配置不受影响。"
        confirmLabel="确认清空"
      />
    </div>
  );
}
