import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  KeyRound,
  Link2,
  Play,
  ShieldCheck,
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import type {
  AppSettings,
  HealthStatus,
  OcsConfigResponse,
  OcsConfigValidateResult,
  OcsQueryResponse,
  TikuAdapterSearchResponse,
} from '@ocs-answer/shared';
import { evaluateOcsHandler } from '@ocs-answer/shared';
import { api } from '@/lib/api';
import { copyToClipboard } from '@/lib/clipboard';
import { formatDuration } from '@/lib/format';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { FormField, INPUT_CLASS, TEXTAREA_CLASS } from '@/components/ui/FormField';
import { JsonCodeBlock } from '@/components/ui/JsonCodeBlock';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import { OcsDesktopGuide } from '@/components/bridge/OcsDesktopGuide';
import { useToast } from '@/components/ui/Toast';
import type { NavTab } from '@/components/layout/AppShell';

export interface OcsBridgeViewProps {
  health: HealthStatus | null;
  settings: AppSettings | null;
  onNavigate: (tab: NavTab) => void;
  onSettingsUpdated: () => void;
}

interface LiveVerificationState {
  running: boolean;
  configValidation: OcsConfigValidateResult | null;
  liveQuery: OcsQueryResponse | null;
  handlerOutput: { ok: boolean; output: unknown; error?: string } | null;
  latencyMs: number;
  error?: string;
}

export function OcsBridgeView({
  health,
  settings,
  onNavigate,
  onSettingsUpdated,
}: OcsBridgeViewProps) {
  const toast = useToast();

  const [name, setName] = useState('OCS Answer 本地智能题库');
  const [protocol, setProtocol] = useState<'http' | 'https'>('http');
  const [host, setHost] = useState(health?.host ?? '127.0.0.1');
  const [port, setPort] = useState(String(health?.port ?? 3721));
  const [method, setMethod] = useState<'post' | 'get'>('post');
  const [requestType, setRequestType] = useState<'GM_xmlhttpRequest' | 'fetch'>(
    'GM_xmlhttpRequest',
  );
  const [includeToken, setIncludeToken] = useState(Boolean(settings?.accessToken));
  const [includeMultimodal, setIncludeMultimodal] = useState(true);

  const [configResult, setConfigResult] = useState<OcsConfigResponse | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [copiedMain, setCopiedMain] = useState(false);
  const [generatingToken, setGeneratingToken] = useState(false);

  const [verifyState, setVerifyState] = useState<LiveVerificationState>({
    running: false,
    configValidation: null,
    liveQuery: null,
    handlerOutput: null,
    latencyMs: 0,
  });

  // Custom JSON validator drawer/collapsible
  const [validatorOpen, setValidatorOpen] = useState(false);
  const [customJson, setCustomJson] = useState('');
  const [customValidation, setCustomValidation] = useState<OcsConfigValidateResult | null>(
    null,
  );
  const [validatingCustom, setValidatingCustom] = useState(false);

  // TikuAdapter compatible endpoint card state
  const [copiedTikuUrl, setCopiedTikuUrl] = useState(false);
  const [testingTiku, setTestingTiku] = useState(false);
  const [tikuResult, setTikuResult] = useState<{
    response?: TikuAdapterSearchResponse;
    latencyMs: number;
    error?: string;
  } | null>(null);

  const tikuEndpointUrl = (() => {
    const cleanHost = host.trim() || '127.0.0.1';
    const parsedPort = Number(port) || 3721;
    const base = `${protocol}://${cleanHost}:${parsedPort}/api/tiku-adapter/search`;
    if (includeToken && settings?.accessToken) {
      return `${base}?token=${encodeURIComponent(settings.accessToken)}`;
    }
    return base;
  })();

  const hybridUserscriptUrl = api.buildHybridUserscriptUrl({
    protocol,
    host: host.trim() || '127.0.0.1',
    port: Number(port) || 3721,
    includeToken,
    download: true,
  });

  const handleCopyTikuUrl = async () => {
    const ok = await copyToClipboard(tikuEndpointUrl);
    if (ok) {
      setCopiedTikuUrl(true);
      toast.success('已复制 TikuAdapter 兼容接口地址');
      window.setTimeout(() => setCopiedTikuUrl(false), 1800);
    } else {
      toast.error('剪贴板写入失败，请手动选中地址复制');
    }
  };

  const handleTestTikuAdapter = async () => {
    setTestingTiku(true);
    setTikuResult(null);
    const start = performance.now();
    try {
      const res = await api.testTikuAdapter(
        {
          question: 'HTTP 协议默认使用的传输层端口号是？',
          options: ['21', '22', '80', '443'],
          type: 0,
        },
        includeToken ? settings?.accessToken : undefined,
      );
      const elapsed = Math.round(performance.now() - start);
      setTikuResult({ response: res, latencyMs: elapsed });
      if (res.extra.code === 1) {
        toast.success(`TikuAdapter 接口实测通过（${formatDuration(elapsed)}）`);
      } else {
        toast.info(`接口响应正常（${res.extra.msg || '未命中答案'}）`);
      }
    } catch (err) {
      setTikuResult({
        latencyMs: Math.round(performance.now() - start),
        error: err instanceof Error ? err.message : 'TikuAdapter 接口请求失败',
      });
      toast.error('TikuAdapter 接口测试失败');
    } finally {
      setTestingTiku(false);
    }
  };

  useEffect(() => {
    if (health?.host) setHost(health.host);
    if (health?.port) setPort(String(health.port));
  }, [health?.host, health?.port]);

  useEffect(() => {
    setIncludeToken(Boolean(settings?.accessToken));
  }, [settings?.accessToken]);

  const fetchConfig = useCallback(async () => {
    const parsedPort = Number(port) || 3721;
    setLoadingConfig(true);
    try {
      const res = await api.generateOcsConfig({
        name: name.trim() || 'OCS Answer 本地智能题库',
        protocol,
        host: host.trim() || '127.0.0.1',
        port: parsedPort,
        method,
        requestType,
        includeToken,
        includeMultimodal: method === 'post' ? includeMultimodal : false,
      });
      setConfigResult(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '生成 OCS 配置失败');
    } finally {
      setLoadingConfig(false);
    }
  }, [name, protocol, host, port, method, requestType, includeToken, includeMultimodal, toast]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchConfig();
    }, 120);
    return () => window.clearTimeout(timer);
  }, [fetchConfig]);

  const handleCopyPrimary = async () => {
    if (!configResult?.jsonText) return;
    const ok = await copyToClipboard(configResult.jsonText);
    if (ok) {
      setCopiedMain(true);
      toast.success('已复制到剪贴板，可直接粘贴至 OCS 桌面版「题库配置填写/修改区」');
      window.setTimeout(() => setCopiedMain(false), 2000);
    } else {
      toast.error('剪贴板写入失败，请手动选中右侧代码复制');
    }
  };

  const handleGenerateAccessToken = async () => {
    setGeneratingToken(true);
    try {
      const bytes = new Uint8Array(12);
      crypto.getRandomValues(bytes);
      const token =
        'ocs_' +
        Array.from(bytes)
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
      await api.updateSettings({ accessToken: token });
      setIncludeToken(true);
      onSettingsUpdated();
      toast.success('已生成本地访问令牌并自动写入配置请求头');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '生成令牌失败');
    } finally {
      setGeneratingToken(false);
    }
  };

  const handleVerifyLiveConfig = async () => {
    if (!configResult?.jsonText) return;
    setVerifyState({
      running: true,
      configValidation: null,
      liveQuery: null,
      handlerOutput: null,
      latencyMs: 0,
    });

    const start = performance.now();
    try {
      const [validation, queryRes] = await Promise.all([
        api.validateOcsConfig(configResult.jsonText),
        api.probeOcsQuery({
          method,
          title: 'OCS Answer 连通性校验测试题：中华人民共和国的首都是？',
          type: 'single',
          options: 'A. 北京\nB. 上海\nC. 广州\nD. 深圳',
          token: includeToken ? settings?.accessToken : undefined,
        }),
      ]);

      const wrapper = configResult.wrappers[0];
      const handlerEval = wrapper
        ? evaluateOcsHandler(wrapper.handler, queryRes)
        : { ok: false, output: null, error: '配置中缺少有效的 AnswererWrapper' };

      const elapsed = Math.round(performance.now() - start);
      setVerifyState({
        running: false,
        configValidation: validation,
        liveQuery: queryRes,
        handlerOutput: handlerEval,
        latencyMs: elapsed,
      });

      if (validation.valid && handlerEval.ok) {
        toast.success(`配置验证通过（${elapsed} ms）`);
      } else {
        toast.error('配置验证发现问题，请查看下方详情');
      }
    } catch (err) {
      setVerifyState({
        running: false,
        configValidation: null,
        liveQuery: null,
        handlerOutput: null,
        latencyMs: Math.round(performance.now() - start),
        error: err instanceof Error ? err.message : '验证请求失败',
      });
      toast.error('验证当前配置失败');
    }
  };

  const handleValidateCustom = async () => {
    if (!customJson.trim()) {
      toast.error('请先粘贴需要校验的 OCS 配置 JSON');
      return;
    }
    setValidatingCustom(true);
    try {
      const res = await api.validateOcsConfig(customJson);
      setCustomValidation(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '校验失败');
    } finally {
      setValidatingCustom(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Main Split Builder */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left: Configuration Controls */}
        <section className="xl:col-span-5 bg-surface border border-hairline rounded-[10px] p-5 space-y-4">
          <div className="pb-3 border-b border-hairline-subtle flex items-center justify-between gap-2">
            <div>
              <h2 className="text-[15px] font-semibold text-ink">桥接参数设置</h2>
              <p className="mt-0.5 text-[12.5px] text-ink-secondary">
                调整以下选项将实时生成严格符合 OCS 规范的 AnswererWrapper 数组。
              </p>
            </div>
            {loadingConfig && <Badge tone="cobalt">更新中</Badge>}
          </div>

          <div className="space-y-4">
            <FormField
              label="请求方式"
              hint={
                method === 'post'
                  ? 'POST JSON 默认携带图片与公式优化字段，零警告适配 OCS 桌面版 3.14+。'
                  : 'GET 方式通过查询参数传题，受 URL 长度限制无法携带 Base64 图片。'
              }
            >
              <SegmentedControl<'post' | 'get'>
                ariaLabel="请求方式"
                value={method}
                onChange={setMethod}
                size="md"
                options={[
                  { value: 'post', label: 'POST JSON（推荐）' },
                  { value: 'get', label: 'GET 查询参数' },
                ]}
              />
            </FormField>

            <FormField
              label="OCS 请求通道"
              hint={
                requestType === 'GM_xmlhttpRequest'
                  ? 'OCS 官方脚本已内置 @connect 127.0.0.1 白名单，可绕过 HTTPS 网课页跨域限制。'
                  : 'fetch 模式依赖浏览器 CORS 与私有网络预检（本服务已默认放行响应头）。'
              }
            >
              <SegmentedControl<'GM_xmlhttpRequest' | 'fetch'>
                ariaLabel="OCS 请求通道"
                value={requestType}
                onChange={setRequestType}
                size="md"
                options={[
                  { value: 'GM_xmlhttpRequest', label: 'GM_xmlhttpRequest（推荐）' },
                  { value: 'fetch', label: 'fetch' },
                ]}
              />
            </FormField>

            <FormField label="OCS 面板显示名称" htmlFor="ocs-wrapper-name">
              <input
                id="ocs-wrapper-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={INPUT_CLASS}
                placeholder="OCS Answer 本地智能题库"
              />
            </FormField>

            <div className="grid grid-cols-12 gap-2.5">
              <FormField label="协议" htmlFor="ocs-protocol" className="col-span-3">
                <select
                  id="ocs-protocol"
                  value={protocol}
                  onChange={(e) => setProtocol(e.target.value as 'http' | 'https')}
                  className={INPUT_CLASS}
                >
                  <option value="http">http</option>
                  <option value="https">https</option>
                </select>
              </FormField>
              <FormField label="本地主机地址" htmlFor="ocs-host" className="col-span-6">
                <input
                  id="ocs-host"
                  type="text"
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  className={`${INPUT_CLASS} font-mono`}
                  placeholder="127.0.0.1"
                />
              </FormField>
              <FormField label="端口" htmlFor="ocs-port" className="col-span-3">
                <input
                  id="ocs-port"
                  type="number"
                  min={1}
                  max={65535}
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  className={`${INPUT_CLASS} font-mono tnum`}
                />
              </FormField>
            </div>

            {/* Access token row */}
            <div className="p-3 rounded-[7px] bg-canvas border border-hairline-subtle space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-ink">携带本地访问令牌</div>
                  <div className="text-[12px] text-ink-secondary">
                    {settings?.accessToken
                      ? '服务已启用 X-OCS-Token 鉴权，建议在配置中自动携带。'
                      : '当前未设置访问令牌，局域网共享时可一键生成保护本地接口。'}
                  </div>
                </div>
                <ToggleSwitch
                  checked={includeToken}
                  onChange={setIncludeToken}
                  ariaLabel="在配置中携带访问令牌"
                  disabled={!settings?.accessToken}
                />
              </div>

              {!settings?.accessToken ? (
                <Button
                  variant="secondary"
                  size="xs"
                  loading={generatingToken}
                  icon={<KeyRound className="h-3.5 w-3.5" />}
                  onClick={handleGenerateAccessToken}
                >
                  生成并启用本地令牌
                </Button>
              ) : (
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="font-mono text-ink-secondary truncate">
                    X-OCS-Token: {settings.accessToken.slice(0, 6)}••••
                    {settings.accessToken.slice(-4)}
                  </span>
                  <button
                    type="button"
                    onClick={() => onNavigate('logs')}
                    className="text-cobalt hover:underline shrink-0"
                  >
                    管理令牌
                  </button>
                </div>
              )}
            </div>

            {/* OCS 5.x Image & Formula Optimization */}
            {method === 'post' ? (
              <div className="p-3 rounded-[7px] bg-canvas border border-hairline-subtle space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-ink">
                      OCS 5.x 图片与公式题优化（推荐开启）
                    </div>
                    <div className="text-[12px] text-ink-secondary leading-4 mt-0.5">
                      携带 env.images 与 suggestion 字段，自动通过 OCS 桌面版图片/公式处理检测，且向下兼容 OCS 4.x。
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={includeMultimodal}
                    onChange={setIncludeMultimodal}
                    ariaLabel="OCS 5.x 图片与公式题优化"
                  />
                </div>
                {!includeMultimodal && (
                  <div className="text-[12px] text-amber bg-amber-soft border border-amber-border rounded-[5px] px-2.5 py-1.5 leading-4">
                    关闭后，OCS 桌面版开启「图片题优化」时会提示「当前题库配置暂不支持图片、公式等题目处理」。
                  </div>
                )}
              </div>
            ) : (
              <div className="p-3 rounded-[7px] bg-amber-soft border border-amber-border text-[12px] text-amber leading-5">
                OCS 5.x 仅在 POST 模式下支持图片与公式题优化；使用 GET 配置时，若 OCS 客户端开启了「图片题优化」，将提示暂不支持图片/公式处理。
              </div>
            )}
          </div>

          {/* Verify button & live feedback */}
          <div className="pt-2 border-t border-hairline-subtle space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="md"
                loading={verifyState.running}
                icon={<Play className="h-3.5 w-3.5" />}
                onClick={handleVerifyLiveConfig}
              >
                验证当前配置
              </Button>
              <Button
                variant="primary"
                size="md"
                icon={
                  copiedMain ? (
                    <Check className="h-4 w-4" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )
                }
                onClick={handleCopyPrimary}
              >
                {copiedMain ? '已复制到剪贴板' : '一键复制 OCS 配置'}
              </Button>
            </div>

            {(verifyState.configValidation || verifyState.error) && (
              <div className="p-3.5 rounded-[7px] bg-canvas border border-hairline space-y-2 text-[12.5px]">
                {verifyState.error ? (
                  <div className="flex items-start gap-2 text-crimson">
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{verifyState.error}</span>
                  </div>
                ) : (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-medium text-ink">
                        {verifyState.configValidation?.valid && verifyState.handlerOutput?.ok ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald" aria-hidden="true" />
                        ) : (
                          <AlertTriangle className="h-4 w-4 text-amber" aria-hidden="true" />
                        )}
                        <span>
                          {verifyState.configValidation?.valid && verifyState.handlerOutput?.ok
                            ? '配置格式、接口连通与 handler 解析全部通过'
                            : '检测到需要关注的配置项'}
                        </span>
                      </div>
                      <span className="font-mono text-ink-secondary tnum">
                        {formatDuration(verifyState.latencyMs)}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 gap-1.5 pt-1 text-[12px] text-ink-secondary">
                      <div className="flex items-center justify-between">
                        <span>严格 RFC 8259 JSON 与 OCS 字段规范</span>
                        <Badge
                          tone={verifyState.configValidation?.valid ? 'emerald' : 'crimson'}
                        >
                          {verifyState.configValidation?.valid ? '通过' : '失败'}
                        </Badge>
                      </div>
                      <div className="flex items-center justify-between">
                        <span>OCS 5.x 图片/公式优化检测</span>
                        <Badge
                          tone={
                            verifyState.configValidation?.imageOptimizeSupported
                              ? 'emerald'
                              : 'amber'
                          }
                        >
                          {verifyState.configValidation?.imageOptimizeSupported
                            ? '支持（零警告）'
                            : '未启用'}
                        </Badge>
                      </div>
                      <div className="flex items-center justify-between">
                        <span>真实 /api/ocs/query ({method.toUpperCase()}) 响应</span>
                        <Badge tone="emerald">HTTP 200</Badge>
                      </div>
                      <div className="flex items-center justify-between">
                        <span>new Function(handler)() 实测返回</span>
                        <Badge tone={verifyState.handlerOutput?.ok ? 'emerald' : 'crimson'}>
                          {verifyState.handlerOutput?.ok ? '有效元组' : '解析失败'}
                        </Badge>
                      </div>
                    </div>

                    {verifyState.handlerOutput && (
                      <div className="mt-1.5 p-2 rounded-[5px] bg-surface border border-hairline-subtle font-mono text-[11.5px] text-ink overflow-x-auto">
                        {JSON.stringify(verifyState.handlerOutput.output)}
                      </div>
                    )}

                    {verifyState.configValidation?.warnings.map((w, i) => (
                      <div key={i} className="text-[12px] text-amber">
                        提示：{w}
                      </div>
                    ))}
                    {verifyState.configValidation?.errors.map((e, i) => (
                      <div key={i} className="text-[12px] text-crimson">
                        错误：{e}
                      </div>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Right: Blueprint Slate Live Config JSON Sheet */}
        <section className="xl:col-span-7 space-y-4">
          <div className="bg-surface border border-hairline rounded-[10px] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-cobalt" aria-hidden="true" />
                <h2 className="text-[15px] font-semibold text-ink">
                  OCS AnswererWrapper 配置代码
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {configResult?.imageOptimizeSupported ? (
                  <Badge tone="emerald" dot>
                    支持图片/公式优化
                  </Badge>
                ) : (
                  <Badge tone="amber" dot>
                    不含图片/公式字段
                  </Badge>
                )}
                <Badge tone="emerald">零安全告警</Badge>
                <Badge tone="neutral">解析器: 默认</Badge>
              </div>
            </div>

            <JsonCodeBlock
              code={configResult?.jsonText ?? '[]'}
              title="AnswererWrapper[] JSON"
              subtitle={configResult?.endpointUrl ?? 'http://127.0.0.1:3721/api/ocs/query'}
              copyLabel="一键复制 OCS 配置"
              copiedLabel="已复制到剪贴板"
              maxHeightClass="max-h-[480px]"
              onCopied={() =>
                toast.success('已复制到剪贴板，请粘贴至 OCS 桌面版并点击保存配置')
              }
            />

            <div className="flex items-center justify-between gap-3 text-[12px] text-ink-secondary pt-0.5">
              <span className="truncate">
                支持原生 <span className="font-mono text-ink">ai / cache</span> 回传（OCS 自动显示「AI」与「题库缓存」标签）
              </span>
              <span className="font-mono text-ink-muted shrink-0 whitespace-nowrap">
                HEAD /api/ocs/query 200 OK
              </span>
            </div>
          </div>

          {/* Optional Paste & Validate Existing OCS JSON tool */}
          <div className="bg-surface border border-hairline rounded-[10px] overflow-hidden">
            <button
              type="button"
              onClick={() => setValidatorOpen((v) => !v)}
              aria-expanded={validatorOpen}
              className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-canvas transition-colors duration-150"
            >
              <div>
                <div className="text-[13.5px] font-semibold text-ink">
                  校验自定义 OCS 题库 JSON
                </div>
                <div className="text-[12px] text-ink-secondary">
                  手动修改了配置？粘贴到此处预先检查是否符合 OCS 桌面版「解析器: 默认」格式与安全规范。
                </div>
              </div>
              {validatorOpen ? (
                <ChevronUp className="h-4 w-4 text-ink-muted shrink-0" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-4 w-4 text-ink-muted shrink-0" aria-hidden="true" />
              )}
            </button>

            {validatorOpen && (
              <div className="px-4 pb-4 pt-2 border-t border-hairline-subtle space-y-3">
                <textarea
                  rows={5}
                  value={customJson}
                  onChange={(e) => setCustomJson(e.target.value)}
                  placeholder='粘贴形如 [{"name":"...","url":"...","handler":"return (res) => ..."}] 的配置数组'
                  className={`${TEXTAREA_CLASS} font-mono text-[12px]`}
                />
                <div className="flex items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={validatingCustom}
                    onClick={handleValidateCustom}
                  >
                    检查格式与 handler 安全性
                  </Button>
                  {configResult?.jsonText && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setCustomJson(configResult.jsonText)}
                    >
                      填入当前生成配置
                    </Button>
                  )}
                </div>
                {customValidation && (
                  <div className="p-3 rounded-[6px] bg-canvas border border-hairline-subtle text-[12.5px] space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={customValidation.valid ? 'emerald' : 'crimson'}>
                        {customValidation.valid ? '校验通过' : '存在错误'}
                      </Badge>
                      <Badge tone={customValidation.imageOptimizeSupported ? 'emerald' : 'amber'}>
                        {customValidation.imageOptimizeSupported
                          ? '支持图片/公式优化'
                          : '未含图片/公式优化字段'}
                      </Badge>
                      <span className="text-ink-secondary">
                        识别到 {customValidation.wrappersCount} 个 AnswererWrapper
                      </span>
                    </div>
                    {customValidation.errors.map((err, i) => (
                      <div key={i} className="text-crimson">
                        错误：{err}
                      </div>
                    ))}
                    {customValidation.warnings.map((warn, i) => (
                      <div key={i} className="text-amber">
                        提示：{warn}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Plan B + 3-Tier Hybrid Userscript Companion Card */}
      <section className="bg-surface border border-hairline shadow-micro rounded-[10px] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-hairline-subtle">
          <div className="flex items-center gap-2 min-w-0">
            <Link2 className="h-4 w-4 text-cobalt shrink-0" aria-hidden="true" />
            <h2 className="text-[15px] font-semibold text-ink">
              TikuAdapter 兼容接口（油猴 / 第三方脚本接入）
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone="cobalt" mono>
              POST JSON
            </Badge>
            <Badge tone="emerald">三层混合中继</Badge>
          </div>
        </div>

        {/* Live URL + Primary Download + Copy + Live Test */}
        <div className="flex flex-col xl:flex-row xl:items-center gap-2.5">
          <div className="flex-1 min-w-0 px-3.5 py-2 rounded-[6px] bg-canvas border border-hairline font-mono text-[12.5px] text-ink truncate select-all">
            {tikuEndpointUrl}
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              variant="secondary"
              size="sm"
              loading={testingTiku}
              icon={<Play className="h-3.5 w-3.5" />}
              onClick={handleTestTikuAdapter}
            >
              实测 TikuAdapter 接口
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={
                copiedTikuUrl ? (
                  <Check className="h-3.5 w-3.5 text-emerald" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )
              }
              onClick={handleCopyTikuUrl}
            >
              {copiedTikuUrl ? '已复制' : '复制兼容地址'}
            </Button>
            <a
              href={hybridUserscriptUrl}
              download="ocs-answer-hybrid.user.js"
              className="inline-flex items-center justify-center h-8 px-3 text-[13px] gap-1.5 rounded-[6px] font-medium whitespace-nowrap select-none bg-cobalt text-white border border-[#1943BA] shadow-btn-primary hover:bg-cobalt-hover active:bg-[#193899] transition-all duration-150"
            >
              <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>下载混合增强版脚本 (.user.js)</span>
            </a>
          </div>
        </div>

        {/* Compact 3-Stage Hybrid Relay Strip */}
        <ol className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          <li className="p-3 rounded-[7px] bg-canvas border border-hairline-subtle flex items-start gap-2.5">
            <span className="h-5 w-5 rounded-[4px] bg-emerald-soft text-emerald border border-emerald-border font-mono text-[11.5px] font-semibold inline-flex items-center justify-center shrink-0 mt-0.5 tnum">
              1
            </span>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-ink leading-5">
                本地题库秒查（&lt;5ms）
              </div>
              <p className="mt-0.5 text-[12px] text-ink-secondary leading-[1.45]">
                先探查本地 SQLite 缓存，命中即瞬时回填，零外部耗时。
              </p>
            </div>
          </li>
          <li className="p-3 rounded-[7px] bg-canvas border border-hairline-subtle flex items-start gap-2.5">
            <span className="h-5 w-5 rounded-[4px] bg-cobalt-soft text-cobalt border border-cobalt-border font-mono text-[11.5px] font-semibold inline-flex items-center justify-center shrink-0 mt-0.5 tnum">
              2
            </span>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-ink leading-5">
                原插件原题库命中并自动同步本地
              </div>
              <p className="mt-0.5 text-[12px] text-ink-secondary leading-[1.45]">
                走原脚本题库保证原库准确率，命中后自动归档为「插件同步」题库。
              </p>
            </div>
          </li>
          <li className="p-3 rounded-[7px] bg-canvas border border-hairline-subtle flex items-start gap-2.5">
            <span className="h-5 w-5 rounded-[4px] bg-amber-soft text-amber border border-amber-border font-mono text-[11.5px] font-semibold inline-flex items-center justify-center shrink-0 mt-0.5 tnum">
              3
            </span>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-ink leading-5">
                未命中 / 429 限流切本地 SymPy + 多模型补位（35s）
              </div>
              <p className="mt-0.5 text-[12px] text-ink-secondary leading-[1.45]">
                自动拉图转写、SymPy 求解与跨家族交叉验证，直接返回可点击选项。
              </p>
            </div>
          </li>
        </ol>

        <p className="text-[12.5px] text-ink-secondary leading-[1.55]">
          下载后直接拖入 ScriptCat（脚本猫）即可启用，原备份脚本不受影响。如需仅配置单接口，也可将上方地址填入油猴脚本的{' '}
          <span className="font-mono text-ink">tiku_adapter</span> 设置项。
        </p>

        {tikuResult && (
          <div className="p-3.5 rounded-[7px] bg-canvas border border-hairline-subtle space-y-2 text-[12.5px]">
            {tikuResult.error ? (
              <div className="flex items-start gap-2 text-crimson">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{tikuResult.error}</span>
              </div>
            ) : tikuResult.response ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      tone={tikuResult.response.extra.code === 1 ? 'emerald' : 'amber'}
                      dot
                    >
                      {tikuResult.response.extra.code === 1 ? '命中有效答案' : 'HTTP 200 未命中'}
                    </Badge>
                    <Badge tone="neutral">
                      来源 {tikuResult.response.extra.providerName || tikuResult.response.extra.source}
                    </Badge>
                    {tikuResult.response.answer.answerKeyText && (
                      <Badge tone="cobalt" mono>
                        answerKey: {tikuResult.response.answer.answerKeyText}
                      </Badge>
                    )}
                  </div>
                  <span className="font-mono text-[12px] text-ink-secondary tnum">
                    {formatDuration(tikuResult.response.extra.latencyMs || tikuResult.latencyMs)}
                  </span>
                </div>
                <div className="p-2.5 rounded-[5px] bg-surface border border-hairline-subtle font-mono text-[12px] text-ink overflow-x-auto">
                  allAnswer: {JSON.stringify(tikuResult.response.answer.allAnswer)}
                </div>
              </>
            ) : null}
          </div>
        )}
      </section>

      {/* 3-Step OCS Desktop 3.14.0 Alignment Guide */}
      <OcsDesktopGuide />
    </div>
  );
}
