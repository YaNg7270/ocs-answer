import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Cpu,
  Edit3,
  Eye,
  Globe,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Wifi,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  inferModelSupportsVision,
  type AppSettings,
  type ProviderCreateInput,
  type ProviderDto,
  type ProviderKind,
  type ProviderPreset,
  type ProviderTestResult,
  type ReasoningEffort,
  type RoutingMode,
} from '@ocs-answer/shared';
import { api } from '@/lib/api';
import { formatDuration } from '@/lib/format';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Drawer } from '@/components/ui/Drawer';
import { EmptyState } from '@/components/ui/EmptyState';
import {
  FormField,
  INPUT_CLASS,
  SELECT_CLASS,
  TEXTAREA_CLASS,
} from '@/components/ui/FormField';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import {
  getReasoningEffortLabel,
  getRoutingModeLabel,
} from '@/components/trace/TraceEvidencePanels';
import { useToast } from '@/components/ui/Toast';

export interface ProvidersViewProps {
  providers: ProviderDto[];
  presets: ProviderPreset[];
  settings: AppSettings | null;
  autoOpenAddToken?: number;
  onChanged: () => void;
  onSettingsChanged: () => void;
}

const KIND_LABELS: Record<ProviderKind, { label: string; tone: BadgeTone }> = {
  'openai-compatible': { label: 'OpenAI 兼容', tone: 'cobalt' },
  anthropic: { label: 'Anthropic Claude', tone: 'neutral' },
  gemini: { label: 'Google Gemini', tone: 'emerald' },
  'http-bank': { label: '第三方 HTTP 题库', tone: 'amber' },
};

interface ProviderFormState {
  name: string;
  kind: ProviderKind;
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  clearApiKey: boolean;
  model: string;
  temperature: string;
  maxTokens: string;
  timeoutMs: string;
  enableNativeSearch: boolean;
  supportsVision: boolean;
  visionManuallySet: boolean;
  reasoningEffort: ReasoningEffort;
  headersJson: string;
  // HTTP bank extra fields
  httpMethod: 'GET' | 'POST';
  httpContentType: 'json' | 'form';
  bodyTemplate: string;
  answerPath: string;
  questionPath: string;
  successCheckPath: string;
  successCheckValue: string;
}

function createEmptyForm(preset?: ProviderPreset): ProviderFormState {
  const extra = (preset?.extra ?? {}) as Record<string, unknown>;
  const kind: ProviderKind = preset?.kind ?? 'openai-compatible';
  const model = preset?.defaultModel ?? 'deepseek-chat';
  return {
    name: preset?.name ?? '',
    kind,
    enabled: true,
    baseUrl: preset?.baseUrl ?? 'https://api.deepseek.com/v1',
    apiKey: '',
    clearApiKey: false,
    model,
    temperature: '0.1',
    maxTokens: '2048',
    timeoutMs: '20000',
    enableNativeSearch: false,
    supportsVision: inferModelSupportsVision(model, kind),
    visionManuallySet: false,
    reasoningEffort: 'auto',
    headersJson:
      preset?.headers && Object.keys(preset.headers).length > 0
        ? JSON.stringify(preset.headers, null, 2)
        : '',
    httpMethod: (extra.method === 'GET' ? 'GET' : 'POST') as 'GET' | 'POST',
    httpContentType: (extra.contentType === 'form' ? 'form' : 'json') as 'json' | 'form',
    bodyTemplate:
      typeof extra.bodyTemplate === 'string'
        ? extra.bodyTemplate
        : '{\n  "question": "{{question}}",\n  "options": {{optionsJson}},\n  "type": {{typeCode}}\n}',
    answerPath: typeof extra.answerPath === 'string' ? extra.answerPath : 'data.answer',
    questionPath: typeof extra.questionPath === 'string' ? extra.questionPath : 'data.question',
    successCheckPath: typeof extra.successCheckPath === 'string' ? extra.successCheckPath : '',
    successCheckValue:
      typeof extra.successCheckValue === 'string' ? extra.successCheckValue : '',
  };
}

function formFromProvider(p: ProviderDto): ProviderFormState {
  const extra = p.extra ?? {};
  return {
    name: p.name,
    kind: p.kind,
    enabled: p.enabled,
    baseUrl: p.baseUrl,
    apiKey: '',
    clearApiKey: false,
    model: p.model,
    temperature: String(p.temperature),
    maxTokens: String(p.maxTokens),
    timeoutMs: String(p.timeoutMs),
    enableNativeSearch: Boolean(p.enableNativeSearch),
    supportsVision: Boolean(p.supportsVision),
    visionManuallySet: true,
    reasoningEffort: p.reasoningEffort ?? 'auto',
    headersJson:
      p.headers && Object.keys(p.headers).length > 0 ? JSON.stringify(p.headers, null, 2) : '',
    httpMethod: extra.method === 'GET' ? 'GET' : 'POST',
    httpContentType: extra.contentType === 'form' ? 'form' : 'json',
    bodyTemplate:
      typeof extra.bodyTemplate === 'string'
        ? extra.bodyTemplate
        : '{\n  "question": "{{question}}",\n  "options": {{optionsJson}},\n  "type": {{typeCode}}\n}',
    answerPath: typeof extra.answerPath === 'string' ? extra.answerPath : 'data.answer',
    questionPath: typeof extra.questionPath === 'string' ? extra.questionPath : 'data.question',
    successCheckPath: typeof extra.successCheckPath === 'string' ? extra.successCheckPath : '',
    successCheckValue:
      typeof extra.successCheckValue === 'string' ? extra.successCheckValue : '',
  };
}

export function ProvidersView({
  providers,
  presets,
  settings,
  autoOpenAddToken,
  onChanged,
  onSettingsChanged,
}: ProvidersViewProps) {
  const toast = useToast();

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingProvider, setEditingProvider] = useState<ProviderDto | null>(null);
  const [activePreset, setActivePreset] = useState<ProviderPreset | null>(null);
  const [form, setForm] = useState<ProviderFormState>(() => createEmptyForm());
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, ProviderTestResult>>({});
  const [deletingProvider, setDeletingProvider] = useState<ProviderDto | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [updatingMode, setUpdatingMode] = useState(false);
  const [reordering, setReordering] = useState(false);

  // Model discovery state inside edit drawer
  const [probingModels, setProbingModels] = useState(false);
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelSearch, setModelSearch] = useState('');

  useEffect(() => {
    if (autoOpenAddToken && autoOpenAddToken > 0) {
      setEditingProvider(null);
      setActivePreset(presets[0] ?? null);
      setForm(createEmptyForm(presets[0]));
      setFormError(null);
      setDrawerOpen(true);
    }
  }, [autoOpenAddToken, presets]);

  const openCreateFromPreset = (preset?: ProviderPreset) => {
    setEditingProvider(null);
    setActivePreset(preset ?? null);
    setForm(createEmptyForm(preset));
    setFormError(null);
    setDiscoveredModels([]);
    setModelsError(null);
    setModelSearch('');
    setDrawerOpen(true);
  };

  const openEdit = (provider: ProviderDto) => {
    setEditingProvider(provider);
    setActivePreset(null);
    setForm(formFromProvider(provider));
    setFormError(null);
    setDiscoveredModels([]);
    setModelsError(null);
    setModelSearch('');
    setDrawerOpen(true);
  };

  const handleProbeModels = async () => {
    if (!editingProvider) return;
    setProbingModels(true);
    setModelsError(null);
    try {
      const res = await api.getProviderModels(editingProvider.id);
      if (res.ok && res.models.length > 0) {
        setDiscoveredModels(res.models);
        toast.success(`探测到 ${res.models.length} 个可用模型`);
      } else {
        setDiscoveredModels([]);
        setModelsError(res.error || '上游接口未返回可用模型列表');
      }
    } catch (err) {
      setDiscoveredModels([]);
      setModelsError(err instanceof Error ? err.message : '探测可用模型失败');
    } finally {
      setProbingModels(false);
    }
  };

  const handleRoutingModeChange = async (mode: RoutingMode) => {
    setUpdatingMode(true);
    try {
      await api.updateSettings({ routingMode: mode });
      toast.success(`已切换为${getRoutingModeLabel(mode)}模式`);
      onSettingsChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新路由策略失败');
    } finally {
      setUpdatingMode(false);
    }
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!form.name.trim()) {
      setFormError('请填写接入源名称');
      return;
    }
    if (!form.baseUrl.trim()) {
      setFormError('请填写接口地址（Base URL）');
      return;
    }

    let parsedHeaders: Record<string, string> = {};
    if (form.headersJson.trim()) {
      try {
        const obj = JSON.parse(form.headersJson);
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
          setFormError('自定义请求头必须是 JSON 键值对象');
          return;
        }
        parsedHeaders = Object.fromEntries(
          Object.entries(obj).map(([k, v]) => [k, String(v)]),
        );
      } catch {
        setFormError('自定义请求头 JSON 格式无效');
        return;
      }
    }

    const extra: Record<string, unknown> =
      form.kind === 'http-bank'
        ? {
            method: form.httpMethod,
            contentType: form.httpContentType,
            bodyTemplate: form.bodyTemplate,
            answerPath: form.answerPath.trim() || 'data.answer',
            questionPath: form.questionPath.trim(),
            successCheckPath: form.successCheckPath.trim(),
            successCheckValue: form.successCheckValue.trim(),
          }
        : {};

    const payloadBase = {
      name: form.name.trim(),
      kind: form.kind,
      enabled: form.enabled,
      baseUrl: form.baseUrl.trim(),
      model: form.model.trim(),
      temperature: Number(form.temperature) || 0.1,
      maxTokens: Number(form.maxTokens) || 2048,
      timeoutMs: Number(form.timeoutMs) || 20000,
      enableNativeSearch: form.kind === 'http-bank' ? false : form.enableNativeSearch,
      supportsVision: form.kind === 'http-bank' ? false : form.supportsVision,
      reasoningEffort: form.kind === 'http-bank' ? ('auto' as ReasoningEffort) : form.reasoningEffort,
      headers: parsedHeaders,
      extra,
    };

    setSaving(true);
    try {
      if (editingProvider) {
        await api.updateProvider(editingProvider.id, {
          ...payloadBase,
          ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
          ...(form.clearApiKey ? { clearApiKey: true } : {}),
        });
        toast.success(`已保存接入源「${payloadBase.name}」`);
      } else {
        const createBody: Partial<ProviderCreateInput> & {
          name: string;
          kind: ProviderKind;
          baseUrl: string;
        } = {
          ...payloadBase,
          apiKey: form.apiKey.trim(),
        };
        await api.createProvider(createBody);
        toast.success(`已添加接入源「${payloadBase.name}」`);
      }
      setDrawerOpen(false);
      onChanged();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '保存接入源失败');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (provider: ProviderDto, enabled: boolean) => {
    try {
      await api.updateProvider(provider.id, { enabled });
      toast.success(enabled ? `已启用「${provider.name}」` : `已停用「${provider.name}」`);
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '切换状态失败');
    }
  };

  const handleMove = async (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= providers.length) return;
    const ids = providers.map((p) => p.id);
    const current = ids[index];
    const swap = ids[target];
    if (!current || !swap) return;
    ids[index] = swap;
    ids[target] = current;

    setReordering(true);
    try {
      await api.reorderProviders(ids);
      toast.success('已更新接入源调用优先级');
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '调整优先级失败');
    } finally {
      setReordering(false);
    }
  };

  const handleTestConnectivity = async (provider: ProviderDto) => {
    setTestingId(provider.id);
    try {
      const res = await api.testProvider(provider.id);
      setTestResults((prev) => ({ ...prev, [provider.id]: res }));
      if (res.ok) {
        toast.success(`「${provider.name}」连通正常（${formatDuration(res.latencyMs)}）`);
      } else {
        toast.error(`「${provider.name}」连接失败：${res.message}`);
      }
      onChanged();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '测试请求失败';
      setTestResults((prev) => ({
        ...prev,
        [provider.id]: { ok: false, latencyMs: 0, message: msg },
      }));
      toast.error(`「${provider.name}」测试失败：${msg}`);
    } finally {
      setTestingId(null);
    }
  };

  const handleResetBreaker = async (provider: ProviderDto) => {
    try {
      await api.resetProviderBreaker(provider.id);
      toast.success(`已重置「${provider.name}」熔断器`);
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '重置熔断器失败');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingProvider) return;
    setDeleting(true);
    try {
      await api.deleteProvider(deletingProvider.id);
      toast.success(`已删除接入源「${deletingProvider.name}」`);
      setDeletingProvider(null);
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    } finally {
      setDeleting(false);
    }
  };

  const routingMode: RoutingMode = settings?.routingMode ?? 'priority';
  const llmPresets = presets.filter((p) => p.kind !== 'http-bank');
  const bankPresets = presets.filter((p) => p.kind === 'http-bank');

  const renderPresetCard = (preset: ProviderPreset) => {
    const kindMeta = KIND_LABELS[preset.kind];
    return (
      <button
        key={preset.id}
        type="button"
        onClick={() => openCreateFromPreset(preset)}
        className="text-left p-3 rounded-[8px] bg-canvas border border-hairline-subtle hover:border-cobalt hover:bg-cobalt-soft/40 transition-colors duration-150 flex flex-col justify-between gap-2"
      >
        <div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold text-ink truncate">
              {preset.name}
            </span>
            <Plus className="h-3.5 w-3.5 text-ink-muted shrink-0" aria-hidden="true" />
          </div>
          <p className="mt-1 text-[12px] text-ink-secondary line-clamp-2 leading-[1.45]">
            {preset.description}
          </p>
        </div>
        <div className="flex items-center justify-between gap-1.5 pt-1.5 border-t border-hairline-subtle">
          <Badge tone={kindMeta.tone}>{kindMeta.label}</Badge>
          {preset.defaultModel ? (
            <span className="font-mono text-[11px] text-ink-muted truncate">
              {preset.defaultModel}
            </span>
          ) : (
            <span className="font-mono text-[11px] text-ink-muted truncate">
              {preset.id === 'tiku-adapter' ? 'POST JSON' : '自定义模板'}
            </span>
          )}
        </div>
      </button>
    );
  };

  const presetsSection = presets.length > 0 && (
    <section className="bg-surface border border-hairline shadow-micro rounded-[10px] p-5 space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3 border-b border-hairline-subtle">
        <div>
          <h2 className="text-[15px] font-semibold text-ink">快捷预设模板</h2>
          <p className="mt-0.5 text-[12.5px] text-ink-secondary">
            点击任意大模型或外部题库协议模板，自动填充接口地址、协议参数与推荐模型。
          </p>
        </div>
      </div>

      {llmPresets.length > 0 && (
        <div className="space-y-2">
          <div className="text-[12px] font-medium text-ink-secondary">
            大模型推理源（{llmPresets.length}）
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {llmPresets.map(renderPresetCard)}
          </div>
        </div>
      )}

      {bankPresets.length > 0 && (
        <div className="space-y-2 pt-3 border-t border-hairline-subtle">
          <div className="text-[12px] font-medium text-ink-secondary">
            外部 HTTP / TikuAdapter 题库协议（{bankPresets.length}）
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {bankPresets.map(renderPresetCard)}
          </div>
        </div>
      )}
    </section>
  );

  return (
    <div className="space-y-5">
      {/* Routing Strategy Bar */}
      <section className="bg-surface border border-hairline shadow-micro rounded-[10px] px-5 py-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] font-semibold text-ink">多源调度路由策略</h2>
              <Badge tone={routingMode === 'priority' ? 'neutral' : 'cobalt'}>
                {getRoutingModeLabel(routingMode)}
              </Badge>
            </div>
            <p className="text-[13px] text-ink-secondary leading-5">
              {routingMode === 'consensus'
                ? '并行调用多个模型交叉比对答案，一致时高置信输出，分歧时触发联网复核与强模型裁判终审。'
                : routingMode === 'race'
                  ? '同时向所有已启用且未熔断的接入源发起请求，取最快返回的有效结果以压低延迟。'
                  : '按下方优先级序号从上至下依次调用，遇超时、429 限流或报错时自动降级至下一个源。'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <SegmentedControl<RoutingMode>
              ariaLabel="路由模式"
              value={routingMode}
              onChange={(m) => {
                if (!updatingMode) void handleRoutingModeChange(m);
              }}
              size="md"
              options={[
                { value: 'priority', label: '顺序降级' },
                { value: 'race', label: '并发竞速' },
                { value: 'consensus', label: '多模型交叉验证' },
              ]}
            />
            <Button
              variant="primary"
              size="md"
              icon={<Plus className="h-4 w-4" />}
              onClick={() => openCreateFromPreset()}
            >
              添加接入源
            </Button>
          </div>
        </div>

        {routingMode === 'consensus' &&
          providers.filter((p) => p.enabled && p.kind !== 'http-bank').length < 2 && (
            <div className="text-[12px] text-amber bg-amber-soft border border-amber-border rounded-[6px] px-3 py-2">
              当前仅启用了 {providers.filter((p) => p.enabled && p.kind !== 'http-bank').length} 个大模型接入源。建议至少启用 2 个不同模型（例如 DeepSeek + 通义千问 / Gemini），才能触发真正的多模型交叉验证；不足时将自动单源兜底。
            </div>
          )}
      </section>

      {providers.length === 0 && presetsSection}

      {/* Configured Providers List */}
      <section className="bg-surface border border-hairline shadow-micro rounded-[10px] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-hairline-subtle flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <h2 className="text-[15px] font-semibold text-ink">已配置接入源</h2>
            <Badge tone="neutral" mono>
              {providers.length}
            </Badge>
          </div>
          <span className="text-[12px] text-ink-secondary">
            API Key 在服务端经 AES-GCM 加密落盘，前端仅显示掩码
          </span>
        </div>

        {providers.length === 0 ? (
          <EmptyState
            icon={<Cpu className="h-4 w-4" />}
            title="尚未配置任何 API 接入源"
            description="点击上方任意预设模板（如 DeepSeek、OpenAI、硅基流动、Ollama 本地模型或第三方 HTTP 题库），30 秒即可完成配置。"
            action={
              <Button
                variant="primary"
                size="sm"
                icon={<Plus className="h-3.5 w-3.5" />}
                onClick={() => openCreateFromPreset(presets[0])}
              >
                添加首个接入源
              </Button>
            }
          />
        ) : (
          <div className="divide-y divide-hairline-subtle">
            {providers.map((provider, index) => {
              const kindMeta = KIND_LABELS[provider.kind];
              const cb = provider.circuitBreaker;
              const testRes = testResults[provider.id];
              const isTesting = testingId === provider.id;

              return (
                <div
                  key={provider.id}
                  className={[
                    'px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 transition-colors duration-150',
                    provider.enabled ? 'bg-surface' : 'bg-canvas/70',
                  ].join(' ')}
                >
                  {/* Left: priority + identity */}
                  <div className="flex items-start gap-3.5 min-w-0 flex-1">
                    <div className="flex flex-col items-center gap-1 pt-0.5 shrink-0">
                      <span
                        className={[
                          'h-6 w-6 rounded-[5px] font-mono text-[12px] font-semibold inline-flex items-center justify-center tnum',
                          provider.enabled
                            ? 'bg-cobalt-soft text-cobalt border border-cobalt-border'
                            : 'bg-well text-ink-muted border border-hairline-subtle',
                        ].join(' ')}
                        title={`调用优先级第 ${index + 1} 位`}
                      >
                        {index + 1}
                      </span>
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          disabled={index === 0 || reordering}
                          onClick={() => handleMove(index, -1)}
                          aria-label={`提高 ${provider.name} 优先级`}
                          className="h-5 w-5 inline-flex items-center justify-center rounded text-ink-muted hover:text-ink hover:bg-well disabled:opacity-30"
                        >
                          <ArrowUp className="h-3 w-3" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          disabled={index === providers.length - 1 || reordering}
                          onClick={() => handleMove(index, 1)}
                          aria-label={`降低 ${provider.name} 优先级`}
                          className="h-5 w-5 inline-flex items-center justify-center rounded text-ink-muted hover:text-ink hover:bg-well disabled:opacity-30"
                        >
                          <ArrowDown className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[14.5px] font-semibold text-ink">
                          {provider.name}
                        </span>
                        <Badge tone={kindMeta.tone}>{kindMeta.label}</Badge>
                        {provider.kind !== 'http-bank' && (
                          <Badge tone={provider.supportsVision ? 'emerald' : 'neutral'}>
                            {provider.supportsVision ? (
                              <>
                                <Eye className="h-3 w-3" aria-hidden="true" />
                                支持视觉
                              </>
                            ) : (
                              '纯文本'
                            )}
                          </Badge>
                        )}
                        {provider.kind !== 'http-bank' &&
                          provider.reasoningEffort &&
                          provider.reasoningEffort !== 'auto' && (
                            <Badge tone="cobalt">
                              思考深度: {getReasoningEffortLabel(provider.reasoningEffort)}
                            </Badge>
                          )}
                        {provider.enableNativeSearch && provider.kind !== 'http-bank' && (
                          <Badge tone="cobalt">
                            <Globe className="h-3 w-3" aria-hidden="true" />
                            原生联网
                          </Badge>
                        )}
                        {cb.state === 'open' ? (
                          <Badge tone="crimson" dot>
                            已熔断（连续失败 {cb.consecutiveFailures} 次）
                          </Badge>
                        ) : cb.state === 'half-open' ? (
                          <Badge tone="amber" dot>
                            熔断探测中
                          </Badge>
                        ) : (
                          <Badge tone="emerald" dot>
                            通道正常
                          </Badge>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-ink-secondary">
                        {provider.model && (
                          <span>
                            模型 <span className="font-mono text-ink">{provider.model}</span>
                          </span>
                        )}
                        <span className="truncate max-w-[360px]">
                          地址 <span className="font-mono text-ink">{provider.baseUrl}</span>
                        </span>
                        <span>
                          密钥{' '}
                          <span className="font-mono text-ink">
                            {provider.hasApiKey ? provider.apiKeyMasked : '未设置'}
                          </span>
                        </span>
                        <span className="font-mono tnum">
                          超时 {formatDuration(provider.timeoutMs)}
                        </span>
                      </div>

                      {/* Circuit error or live test result */}
                      {cb.lastError && cb.state !== 'closed' && (
                        <div className="text-[12px] text-crimson">
                          最近错误：{cb.lastError}
                        </div>
                      )}

                      {testRes && (
                        <div className="space-y-1.5">
                          <div
                            className={[
                              'inline-flex flex-wrap items-center gap-1.5 text-[12px] px-2.5 py-1 rounded-[5px] border',
                              testRes.ok
                                ? 'bg-emerald-soft border-emerald-border text-emerald'
                                : 'bg-crimson-soft border-crimson-border text-crimson',
                            ].join(' ')}
                          >
                            {testRes.ok ? (
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            ) : (
                              <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            )}
                            <span>
                              {testRes.ok
                                ? `连通正常（${formatDuration(testRes.latencyMs)}）${
                                    testRes.actualModel
                                      ? ` / 实际响应模型 ${testRes.actualModel}`
                                      : testRes.model
                                        ? ` / 模型 ${testRes.model}`
                                        : ''
                                  }`
                                : `连接失败：${testRes.message}`}
                            </span>
                          </div>
                          {testRes.ok &&
                            testRes.actualModel &&
                            provider.model &&
                            testRes.actualModel !== provider.model && (
                              <div className="text-[12px] text-amber bg-amber-soft border border-amber-border rounded-[5px] px-2.5 py-1 inline-block">
                                注意：配置模型为{' '}
                                <span className="font-mono font-medium">{provider.model}</span>
                                ，上游接口实际返回{' '}
                                <span className="font-mono font-medium">
                                  {testRes.actualModel}
                                </span>
                                （可能存在厂商路由别名或重定向）
                              </div>
                            )}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Right: switch & action buttons */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0 pl-9 lg:pl-0">
                    <ToggleSwitch
                      checked={provider.enabled}
                      onChange={(next) => handleToggleEnabled(provider, next)}
                      ariaLabel={`启用或停用 ${provider.name}`}
                    />

                    {cb.state !== 'closed' && (
                      <Button
                        variant="subtle"
                        size="sm"
                        icon={<RotateCcw className="h-3.5 w-3.5" />}
                        onClick={() => handleResetBreaker(provider)}
                      >
                        重置熔断
                      </Button>
                    )}

                    <Button
                      variant="secondary"
                      size="sm"
                      loading={isTesting}
                      icon={<Wifi className="h-3.5 w-3.5" />}
                      onClick={() => handleTestConnectivity(provider)}
                    >
                      测试连通性
                    </Button>

                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<Edit3 className="h-3.5 w-3.5" />}
                      onClick={() => openEdit(provider)}
                    >
                      编辑
                    </Button>

                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`删除 ${provider.name}`}
                      icon={<Trash2 className="h-3.5 w-3.5 text-crimson" />}
                      onClick={() => setDeletingProvider(provider)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {providers.length > 0 && presetsSection}

      {/* Create / Edit Provider Drawer */}
      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={editingProvider ? `编辑接入源「${editingProvider.name}」` : '添加 API 接入源'}
        subtitle={
          activePreset
            ? `已按「${activePreset.name}」预设填充推荐地址与默认模型`
            : '支持 OpenAI 兼容协议、Anthropic Claude、Google Gemini 与第三方 HTTP 题库'
        }
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setDrawerOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              type="submit"
              form="provider-form"
            >
              {editingProvider ? '保存修改' : '确认添加接入源'}
            </Button>
          </>
        }
      >
        <form id="provider-form" onSubmit={handleSubmitForm} className="space-y-4">
          {formError && (
            <div className="p-3 rounded-[6px] bg-crimson-soft border border-crimson-border text-[12.5px] text-crimson">
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <FormField label="显示名称" htmlFor="p-name" required>
              <input
                id="p-name"
                type="text"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                className={INPUT_CLASS}
                placeholder="例如：DeepSeek Chat"
              />
            </FormField>

            <FormField label="协议适配器类型" htmlFor="p-kind" required>
              <select
                id="p-kind"
                value={form.kind}
                onChange={(e) => {
                  const nextKind = e.target.value as ProviderKind;
                  setForm((f) => ({
                    ...f,
                    kind: nextKind,
                    supportsVision: f.visionManuallySet
                      ? f.supportsVision
                      : inferModelSupportsVision(f.model, nextKind),
                  }));
                }}
                className={SELECT_CLASS}
              >
                <option value="openai-compatible">OpenAI 兼容接口</option>
                <option value="anthropic">Anthropic Claude Messages</option>
                <option value="gemini">Google Gemini REST</option>
                <option value="http-bank">第三方 HTTP 题库</option>
              </select>
            </FormField>
          </div>

          <FormField
            label="接口地址（Base URL）"
            htmlFor="p-baseurl"
            required
            hint={
              form.kind === 'http-bank'
                ? '填写完整搜题 URL，GET 方式可在 URL 中使用 ${title}、${type}、${options} 占位符。'
                : '一般填到 /v1 即可，例如 https://api.deepseek.com/v1 或 http://127.0.0.1:11434/v1。'
            }
          >
            <input
              id="p-baseurl"
              type="url"
              value={form.baseUrl}
              onChange={(e) => setForm((f) => ({ ...f, baseUrl: e.target.value }))}
              className={`${INPUT_CLASS} font-mono`}
              placeholder="https://api.deepseek.com/v1"
            />
          </FormField>

          <FormField
            label="API Key / 访问密钥"
            htmlFor="p-apikey"
            hint={
              editingProvider?.hasApiKey
                ? `当前已加密保存密钥（${editingProvider.apiKeyMasked}）；留空表示不修改。`
                : activePreset && !activePreset.requiresApiKey
                  ? '本地模型或公开题库可留空。'
                  : '将在服务端 AES-GCM 加密后持久化保存。'
            }
          >
            <input
              id="p-apikey"
              type="password"
              autoComplete="new-password"
              value={form.apiKey}
              onChange={(e) =>
                setForm((f) => ({ ...f, apiKey: e.target.value, clearApiKey: false }))
              }
              className={`${INPUT_CLASS} font-mono`}
              placeholder={editingProvider?.hasApiKey ? '留空保持原密钥不变' : 'sk-...'}
            />
            {editingProvider?.hasApiKey && (
              <label className="mt-1 inline-flex items-center gap-2 text-[12px] text-ink-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.clearApiKey}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, clearApiKey: e.target.checked, apiKey: '' }))
                  }
                  className="rounded border-hairline text-cobalt focus:ring-cobalt"
                />
                <span>清空已保存的密钥</span>
              </label>
            )}
          </FormField>

          {form.kind !== 'http-bank' ? (
            <>
              <FormField label="模型标识（Model ID）" htmlFor="p-model" required>
                <div className="flex items-center gap-2">
                  <input
                    id="p-model"
                    type="text"
                    value={form.model}
                    onChange={(e) => {
                      const nextModel = e.target.value;
                      setForm((f) => ({
                        ...f,
                        model: nextModel,
                        supportsVision: f.visionManuallySet
                          ? f.supportsVision
                          : inferModelSupportsVision(nextModel, f.kind),
                      }));
                    }}
                    className={`${INPUT_CLASS} font-mono flex-1`}
                    placeholder="deepseek-chat"
                  />
                  {editingProvider && (
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={probingModels}
                      icon={<Search className="h-3.5 w-3.5" />}
                      onClick={handleProbeModels}
                    >
                      探测可用模型
                    </Button>
                  )}
                </div>

                {modelsError && (
                  <p className="text-[12px] text-amber mt-1">{modelsError}</p>
                )}

                {discoveredModels.length > 0 && (
                  <div className="mt-2 p-2.5 rounded-[7px] bg-canvas border border-hairline-subtle space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12px] font-medium text-ink">
                        上游实测可用模型（点击填入，共 {discoveredModels.length} 个）
                      </span>
                      {discoveredModels.length > 10 && (
                        <input
                          type="search"
                          value={modelSearch}
                          onChange={(e) => setModelSearch(e.target.value)}
                          placeholder="筛选模型..."
                          className="h-7 px-2 text-[12px] rounded-[5px] bg-surface border border-hairline w-[140px]"
                        />
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5 max-h-[128px] overflow-y-auto">
                      {discoveredModels
                        .filter((m) =>
                          modelSearch.trim()
                            ? m.toLowerCase().includes(modelSearch.trim().toLowerCase())
                            : true,
                        )
                        .slice(0, 60)
                        .map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() =>
                              setForm((f) => ({
                                ...f,
                                model: m,
                                supportsVision: f.visionManuallySet
                                  ? f.supportsVision
                                  : inferModelSupportsVision(m, f.kind),
                              }))
                            }
                            className={[
                              'px-2 py-0.5 rounded-[4px] font-mono text-[11.5px] border transition-colors',
                              form.model === m
                                ? 'bg-cobalt-soft text-cobalt border-cobalt-border font-medium'
                                : 'bg-surface text-ink-secondary border-hairline-subtle hover:border-cobalt hover:text-ink',
                            ].join(' ')}
                          >
                            {m}
                          </button>
                        ))}
                    </div>
                  </div>
                )}

                {activePreset && activePreset.suggestedModels.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {activePreset.suggestedModels.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() =>
                          setForm((f) => ({
                            ...f,
                            model: m,
                            supportsVision: f.visionManuallySet
                              ? f.supportsVision
                              : inferModelSupportsVision(m, f.kind),
                          }))
                        }
                        className={[
                          'px-2 py-0.5 rounded-[4px] font-mono text-[11.5px] border transition-colors',
                          form.model === m
                            ? 'bg-cobalt-soft text-cobalt border-cobalt-border'
                            : 'bg-well text-ink-secondary border-hairline-subtle hover:text-ink',
                        ].join(' ')}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                )}
              </FormField>

              <div className="grid grid-cols-3 gap-3">
                <FormField label="温度 Temperature" htmlFor="p-temp">
                  <input
                    id="p-temp"
                    type="number"
                    step="0.05"
                    min="0"
                    max="2"
                    value={form.temperature}
                    onChange={(e) => setForm((f) => ({ ...f, temperature: e.target.value }))}
                    className={`${INPUT_CLASS} font-mono tnum`}
                  />
                </FormField>
                <FormField
                  label="最大输出 Tokens"
                  htmlFor="p-maxtokens"
                  hint="推理模型建议 4096+，内置截断抢救"
                >
                  <input
                    id="p-maxtokens"
                    type="number"
                    min="64"
                    max="16384"
                    value={form.maxTokens}
                    onChange={(e) => setForm((f) => ({ ...f, maxTokens: e.target.value }))}
                    className={`${INPUT_CLASS} font-mono tnum`}
                  />
                </FormField>
                <FormField label="超时（ms）" htmlFor="p-timeout">
                  <input
                    id="p-timeout"
                    type="number"
                    min="1000"
                    max="120000"
                    step="1000"
                    value={form.timeoutMs}
                    onChange={(e) => setForm((f) => ({ ...f, timeoutMs: e.target.value }))}
                    className={`${INPUT_CLASS} font-mono tnum`}
                  />
                </FormField>
              </div>

              <FormField
                label="推理深度控制（Reasoning Effort）"
                hint="向支持思考预算的推理模型传递 reasoning_effort（不支持时自动降级跳过）。"
              >
                <SegmentedControl<ReasoningEffort>
                  ariaLabel="推理深度控制"
                  value={form.reasoningEffort}
                  onChange={(effort) => setForm((f) => ({ ...f, reasoningEffort: effort }))}
                  size="sm"
                  options={[
                    { value: 'auto', label: '自动' },
                    { value: 'low', label: '低' },
                    { value: 'medium', label: '中' },
                    { value: 'high', label: '高' },
                  ]}
                />
              </FormField>

              <div className="space-y-2.5">
                <div className="p-3 rounded-[7px] bg-canvas border border-hairline-subtle flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-ink">支持图片视觉识别</div>
                    <div className="text-[12px] text-ink-secondary leading-4 mt-0.5">
                      关闭后，纯图题视觉转写将自动跳过此源（仍可参与转写后的数学与交叉求解）。
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={form.supportsVision}
                    onChange={(v) =>
                      setForm((f) => ({ ...f, supportsVision: v, visionManuallySet: true }))
                    }
                    ariaLabel="支持图片视觉识别"
                  />
                </div>

                <div className="p-3 rounded-[7px] bg-canvas border border-hairline-subtle flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-ink">启用厂商原生联网</div>
                    <div className="text-[12px] text-ink-secondary leading-4 mt-0.5">
                      通义 DashScope 兼容接口发送 enable_search: true；Gemini 挂载 google_search 工具。
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={form.enableNativeSearch}
                    onChange={(v) => setForm((f) => ({ ...f, enableNativeSearch: v }))}
                    ariaLabel="启用厂商原生联网"
                  />
                </div>
              </div>
            </>
          ) : (
            <div className="p-3.5 rounded-[8px] bg-canvas border border-hairline-subtle space-y-3.5">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
                <Zap className="h-3.5 w-3.5 text-amber" aria-hidden="true" />
                <span>第三方 HTTP 题库映射规则</span>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <FormField label="请求方法" htmlFor="hb-method">
                  <select
                    id="hb-method"
                    value={form.httpMethod}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        httpMethod: e.target.value as 'GET' | 'POST',
                      }))
                    }
                    className={SELECT_CLASS}
                  >
                    <option value="POST">POST</option>
                    <option value="GET">GET</option>
                  </select>
                </FormField>
                <FormField label="请求体格式" htmlFor="hb-ct">
                  <select
                    id="hb-ct"
                    value={form.httpContentType}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        httpContentType: e.target.value as 'json' | 'form',
                      }))
                    }
                    className={SELECT_CLASS}
                  >
                    <option value="json">application/json</option>
                    <option value="form">application/x-www-form-urlencoded</option>
                  </select>
                </FormField>
              </div>

              {form.httpMethod === 'POST' && (
                <FormField
                  label="POST 请求体模板"
                  htmlFor="hb-body"
                  hint="支持原始 JSON 注入：不加引号直接写 {{optionsJson}} / {{typeCode}} / {{imagesJson}}。"
                >
                  <textarea
                    id="hb-body"
                    rows={4}
                    value={form.bodyTemplate}
                    onChange={(e) => setForm((f) => ({ ...f, bodyTemplate: e.target.value }))}
                    className={`${TEXTAREA_CLASS} font-mono text-[12px]`}
                  />
                </FormField>
              )}

              <div className="p-2.5 rounded-[6px] bg-surface border border-hairline-subtle text-[11.5px] text-ink-secondary leading-5 space-y-1">
                <div className="font-medium text-ink">可用模板变量（支持 GET URL 与 POST 模板）</div>
                <div className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[11px]">
                  <span>{'{{question}}'} 题干</span>
                  <span>{'{{optionsJson}}'} 选项数组</span>
                  <span>{'{{typeCode}}'} 0单/1多/2填/3判</span>
                  <span>{'{{options}}'} 换行选项</span>
                  <span>{'{{type}}'} 题型名</span>
                  <span>{'{{imagesJson}}'} 图片数组</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <FormField
                  label="答案字段路径"
                  htmlFor="hb-anspath"
                  hint="支持逗号分隔多路径回退与二维数组，如 answer.bestAnswer,answer.allAnswer[0],result.answers"
                >
                  <input
                    id="hb-anspath"
                    type="text"
                    value={form.answerPath}
                    onChange={(e) => setForm((f) => ({ ...f, answerPath: e.target.value }))}
                    className={`${INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField label="题目回显路径（可选）" htmlFor="hb-qpath">
                  <input
                    id="hb-qpath"
                    type="text"
                    value={form.questionPath}
                    onChange={(e) => setForm((f) => ({ ...f, questionPath: e.target.value }))}
                    className={`${INPUT_CLASS} font-mono`}
                  />
                </FormField>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <FormField label="成功判定字段（可选）" htmlFor="hb-chkpath">
                  <input
                    id="hb-chkpath"
                    type="text"
                    value={form.successCheckPath}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, successCheckPath: e.target.value }))
                    }
                    placeholder="例如 code"
                    className={`${INPUT_CLASS} font-mono`}
                  />
                </FormField>
                <FormField label="成功判定期望值" htmlFor="hb-chkval">
                  <input
                    id="hb-chkval"
                    type="text"
                    value={form.successCheckValue}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, successCheckValue: e.target.value }))
                    }
                    placeholder="例如 1"
                    className={`${INPUT_CLASS} font-mono`}
                  />
                </FormField>
              </div>

              <FormField label="请求超时（ms）" htmlFor="hb-timeout">
                <input
                  id="hb-timeout"
                  type="number"
                  min="1000"
                  max="120000"
                  step="1000"
                  value={form.timeoutMs}
                  onChange={(e) => setForm((f) => ({ ...f, timeoutMs: e.target.value }))}
                  className={`${INPUT_CLASS} font-mono tnum`}
                />
              </FormField>
            </div>
          )}

          <FormField
            label="自定义 HTTP 请求头（可选 JSON）"
            htmlFor="p-headers"
            hint='例如 {"X-Custom-Header": "value"}'
          >
            <textarea
              id="p-headers"
              rows={2}
              value={form.headersJson}
              onChange={(e) => setForm((f) => ({ ...f, headersJson: e.target.value }))}
              className={`${TEXTAREA_CLASS} font-mono text-[12px]`}
              placeholder="{}"
            />
          </FormField>

          <div className="flex items-center justify-between pt-2 border-t border-hairline-subtle">
            <div>
              <div className="text-[13px] font-medium text-ink">添加后立即启用</div>
              <div className="text-[12px] text-ink-secondary">
                启用后将立即参与 OCS 实时答题路由。
              </div>
            </div>
            <ToggleSwitch
              checked={form.enabled}
              onChange={(v) => setForm((f) => ({ ...f, enabled: v }))}
              ariaLabel="启用接入源"
            />
          </div>
        </form>
      </Drawer>

      <ConfirmDialog
        open={Boolean(deletingProvider)}
        onClose={() => setDeletingProvider(null)}
        onConfirm={handleConfirmDelete}
        danger
        loading={deleting}
        title={`删除接入源「${deletingProvider?.name ?? ''}」`}
        description="删除后该接入源配置及加密密钥将被永久移除，历史调用日志不受影响。"
        confirmLabel="确认删除"
      />
    </div>
  );
}
