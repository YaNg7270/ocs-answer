import React, { useEffect, useState } from 'react';
import {
  BookmarkPlus,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FlaskConical,
  ImagePlus,
  Loader2,
  Play,
  AlertCircle,
  X,
} from 'lucide-react';
import type { PlaygroundTraceResult, QuestionType } from '@ocs-answer/shared';
import { api } from '@/lib/api';
import { formatDuration, formatPercent, getQuestionTypeLabel } from '@/lib/format';
import { PLAYGROUND_SAMPLES, type SampleQuestion } from '@/data/sampleQuestions';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { FormField, TEXTAREA_CLASS } from '@/components/ui/FormField';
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
  getSearchEngineLabel,
} from '@/components/trace/TraceEvidencePanels';
import { useToast } from '@/components/ui/Toast';

export interface PlaygroundDraft {
  type: QuestionType;
  title: string;
  options: string;
}

export interface PlaygroundViewProps {
  initialDraft: PlaygroundDraft | null;
  onDraftConsumed: () => void;
  onCompleted: () => void;
  onBankSaved: () => void;
}

export function PlaygroundView({
  initialDraft,
  onDraftConsumed,
  onCompleted,
  onBankSaved,
}: PlaygroundViewProps) {
  const toast = useToast();

  const [questionType, setQuestionType] = useState<QuestionType>('single');
  const [title, setTitle] = useState(PLAYGROUND_SAMPLES[0]!.title);
  const [optionsText, setOptionsText] = useState(PLAYGROUND_SAMPLES[0]!.options);
  const [method, setMethod] = useState<'post' | 'get'>('post');
  const [skipCache, setSkipCache] = useState(false);
  const [allowAutoCache, setAllowAutoCache] = useState(false);
  const [forceConsensus, setForceConsensus] = useState(false);
  const [forceWebSearch, setForceWebSearch] = useState(false);
  const [forceMathSandbox, setForceMathSandbox] = useState(false);
  const [attachedImages, setAttachedImages] = useState<string[]>([]);

  const [running, setRunning] = useState(false);
  const [trace, setTrace] = useState<PlaygroundTraceResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showRawJson, setShowRawJson] = useState(false);
  const [savingToBank, setSavingToBank] = useState(false);
  const [savedToBank, setSavedToBank] = useState(false);

  useEffect(() => {
    if (!initialDraft) return;
    setQuestionType(initialDraft.type);
    setTitle(initialDraft.title);
    setOptionsText(initialDraft.options);
    onDraftConsumed();
  }, [initialDraft, onDraftConsumed]);

  const applySample = (sample: SampleQuestion) => {
    setQuestionType(sample.type);
    setTitle(sample.title);
    setOptionsText(sample.options);
  };

  const handleAttachImages = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []).slice(0, 4 - attachedImages.length);
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setAttachedImages((prev) => [...prev, reader.result as string].slice(0, 4));
        }
      };
      reader.readAsDataURL(file);
    }
    e.target.value = '';
  };

  const handleRun = async () => {
    if (!title.trim()) {
      toast.error('请先填写测试题目内容');
      return;
    }
    setRunning(true);
    setError(null);
    setSavedToBank(false);
    try {
      const optionsList = optionsText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);

      const hasImages = attachedImages.length > 0;
      const suggestionTitle =
        hasImages && !title.includes('[图片')
          ? `${title.trim()} ${attachedImages.map((_, i) => `[图片${i + 1}]`).join(' ')}`
          : hasImages
            ? title.trim()
            : undefined;

      const result = await api.runPlaygroundTest({
        title: title.trim(),
        type: questionType,
        options: optionsList,
        images: hasImages ? attachedImages : undefined,
        suggestion_title: suggestionTitle,
        method,
        skipCache: skipCache || forceConsensus || forceWebSearch || forceMathSandbox,
        saveLog: true,
        allowAutoCache,
        forceConsensus,
        forceWebSearch,
        forceMathSandbox,
      });
      setTrace(result);
      onCompleted();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '模拟答题执行失败';
      setError(msg);
      toast.error(msg);
    } finally {
      setRunning(false);
    }
  };

  const handleSaveResultToBank = async () => {
    if (!trace || !trace.formattedResult.answer) return;
    setSavingToBank(true);
    try {
      await api.createBankItem({
        question: trace.normalizedInput.rawQuestion,
        type: trace.normalizedInput.questionType,
        options: trace.normalizedInput.options.map((o) => o.raw),
        answer: trace.formattedResult.answer,
        answerParts: trace.formattedResult.answerParts,
        explanation: trace.formattedResult.explanation,
        source: 'manual',
        providerName: trace.ocsHttpResponse.provider ?? '模拟答题台保存',
        confidence: trace.formattedResult.confidence || 1,
      });
      setSavedToBank(true);
      toast.success('已保存到本地题库');
      onBankSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存到本地题库失败');
    } finally {
      setSavingToBank(false);
    }
  };

  const totalMs = Math.max(trace?.totalLatencyMs ?? 1, 1);

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
      {/* Left: OCS Request Composer */}
      <section className="xl:col-span-5 bg-surface border border-hairline rounded-[10px] p-5 space-y-4">
        <div className="pb-3 border-b border-hairline-subtle">
          <h2 className="text-[15px] font-semibold text-ink">模拟 OCS 请求构造</h2>
          <p className="mt-0.5 text-[12.5px] text-ink-secondary">
            完全复现 OCS 桌面版发送的题目结构，查看每一步解析与实际回填结果。
          </p>
        </div>

        {/* Built-in samples */}
        <div className="space-y-1.5">
          <div className="text-[12px] font-medium text-ink-secondary">快速填充常见样例</div>
          <div className="flex flex-wrap gap-1.5">
            {PLAYGROUND_SAMPLES.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => applySample(s)}
                className="px-2.5 py-1 rounded-[5px] text-[12px] font-medium bg-canvas text-ink-secondary border border-hairline hover:border-cobalt hover:text-cobalt hover:bg-cobalt-soft/40 transition-colors duration-150"
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>

        <FormField label="题目类型（OCS type）">
          <SegmentedControl<QuestionType>
            ariaLabel="题目类型"
            value={questionType}
            onChange={setQuestionType}
            size="sm"
            options={[
              { value: 'single', label: '单选题' },
              { value: 'multiple', label: '多选题' },
              { value: 'judgement', label: '判断题' },
              { value: 'completion', label: '填空题' },
            ]}
          />
        </FormField>

        <FormField label="题干内容（title）" htmlFor="pg-title" required>
          <textarea
            id="pg-title"
            rows={4}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleRun();
              }
            }}
            placeholder="输入或粘贴测试题干..."
            className={TEXTAREA_CLASS}
          />
        </FormField>

        <FormField
          label="候选选项（options，每行一项）"
          htmlFor="pg-options"
          hint={
            questionType === 'completion'
              ? '填空题通常留空。'
              : '支持带或不带 A. / B. 前缀，与 OCS 桌面版注入的换行选项一致。'
          }
        >
          <textarea
            id="pg-options"
            rows={questionType === 'completion' ? 2 : 4}
            value={optionsText}
            onChange={(e) => setOptionsText(e.target.value)}
            placeholder={
              questionType === 'completion' ? '填空题无需填写选项' : 'A. 选项一\nB. 选项二'
            }
            className={TEXTAREA_CLASS}
          />
        </FormField>

        {/* Optional Multimodal / Formula Images Attachment */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-medium text-ink">
              图片 / 公式附件（可选，模拟 OCS 5.x images）
            </span>
            <label className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-[5px] text-[12px] font-medium bg-canvas text-ink-secondary border border-hairline hover:border-hairline-strong hover:text-ink cursor-pointer">
              <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>添加图片</span>
              <input
                type="file"
                accept="image/*"
                multiple
                onChange={handleAttachImages}
                className="sr-only"
              />
            </label>
          </div>
          {attachedImages.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {attachedImages.map((src, idx) => (
                <div
                  key={idx}
                  className="relative group flex items-center gap-2 pr-2 pl-1.5 py-1 rounded-[6px] bg-canvas border border-hairline"
                >
                  <img
                    src={src}
                    alt={`图片${idx + 1}`}
                    className="h-7 w-7 rounded-[4px] object-cover border border-hairline-subtle"
                  />
                  <span className="font-mono text-[11.5px] text-ink-secondary">
                    [图片{idx + 1}]
                  </span>
                  <button
                    type="button"
                    aria-label={`移除图片 ${idx + 1}`}
                    onClick={() =>
                      setAttachedImages((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="text-ink-muted hover:text-crimson"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Execution toggles */}
        <div className="p-3 rounded-[7px] bg-canvas border border-hairline-subtle space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <span className="text-[12.5px] text-ink">强制跳过本地题库缓存</span>
            <ToggleSwitch
              checked={skipCache}
              onChange={setSkipCache}
              ariaLabel="强制跳过本地题库缓存"
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-[12.5px] text-ink">强制多模型交叉验证</span>
            <ToggleSwitch
              checked={forceConsensus}
              onChange={setForceConsensus}
              ariaLabel="强制多模型交叉验证"
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-[12.5px] text-ink">强制联网检索增强</span>
            <ToggleSwitch
              checked={forceWebSearch}
              onChange={setForceWebSearch}
              ariaLabel="强制联网检索增强"
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-[12.5px] text-ink">强制 SymPy 数学沙箱</span>
            <ToggleSwitch
              checked={forceMathSandbox}
              onChange={setForceMathSandbox}
              ariaLabel="强制 SymPy 数学沙箱"
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-[12.5px] text-ink">高置信度结果自动入库</span>
            <ToggleSwitch
              checked={allowAutoCache}
              onChange={setAllowAutoCache}
              ariaLabel="允许自动入库"
            />
          </div>
          <div className="flex items-center justify-between gap-3 pt-1 border-t border-hairline-subtle">
            <span className="text-[12.5px] text-ink">模拟传输方式</span>
            <SegmentedControl<'post' | 'get'>
              ariaLabel="模拟传输方式"
              value={method}
              onChange={setMethod}
              size="sm"
              options={[
                { value: 'post', label: 'POST' },
                { value: 'get', label: 'GET' },
              ]}
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 pt-1">
          <Button
            variant="primary"
            size="md"
            loading={running}
            icon={<Play className="h-3.5 w-3.5" />}
            onClick={handleRun}
          >
            发送模拟答题
          </Button>
          <span className="text-[12px] text-ink-muted font-mono">Ctrl + Enter</span>
        </div>
      </section>

      {/* Right: 5-Stage Visual Execution Waterfall */}
      <section className="xl:col-span-7 bg-surface border border-hairline rounded-[10px] p-5 space-y-4">
        <div className="pb-3 border-b border-hairline-subtle flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[15px] font-semibold text-ink">执行瀑布流与 handler 预览</h2>
            <p className="mt-0.5 text-[12.5px] text-ink-secondary">
              按真实服务端管线拆解 5 个阶段，包含 OCS 客户端执行 handler(res) 后的最终返回值。
            </p>
          </div>
          {trace && (
            <div className="flex items-center gap-2">
              <Badge
                tone={trace.ocsHttpResponse.code === 1 ? 'emerald' : 'crimson'}
                dot
              >
                {trace.ocsHttpResponse.code === 1 ? '已获取答案' : '未命中答案'}
              </Badge>
              <span className="font-mono text-[12px] text-ink-secondary tnum">
                总耗时 {formatDuration(trace.totalLatencyMs)}
              </span>
            </div>
          )}
        </div>

        {error && (
          <div className="p-3.5 rounded-[7px] bg-crimson-soft border border-crimson-border text-[13px] text-crimson flex items-start gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {running && (
          <div className="py-10 flex flex-col items-start gap-2.5 text-[13px] text-ink-secondary">
            <div className="flex items-center gap-2 text-cobalt font-medium">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>正在执行题干标准化、本地题库检索与上游接入源路由...</span>
            </div>
            <p className="text-[12px] text-ink-muted">
              完成后将展示各阶段精确耗时与 OCS handler(res) 实测输出。
            </p>
          </div>
        )}

        {!running && !trace && !error && (
          <EmptyState
            icon={<FlaskConical className="h-4 w-4" />}
            title="点击「发送模拟答题」运行完整管线"
            description="左侧已预填一道典型单选题。运行后即可实时查看题目清洗、本地缓存匹配、模型路由降级、答案规范化与 OCS handler 执行输出。"
          />
        )}

        {!running && trace && (
          <div className="space-y-4">
            {/* Hero Answer Banner */}
            <div
              className={[
                'p-4 rounded-[8px] border flex flex-col sm:flex-row sm:items-center justify-between gap-3',
                trace.formattedResult.answer
                  ? 'bg-cobalt-soft border-cobalt-border'
                  : 'bg-crimson-soft border-crimson-border',
              ].join(' ')}
            >
              <div className="min-w-0">
                <div className="text-[12px] font-medium text-ink-secondary">
                  最终回填给 OCS 的答案字符串
                </div>
                <div className="mt-1 text-[16px] font-semibold text-ink break-words">
                  {trace.formattedResult.answer || trace.ocsHttpResponse.msg || '无可用答案'}
                </div>
                {trace.formattedResult.explanation && (
                  <p className="mt-1 text-[12.5px] text-ink-secondary leading-5">
                    {trace.formattedResult.explanation}
                  </p>
                )}
              </div>
              {trace.formattedResult.answer &&
                (trace.cacheLookup.hit && trace.cacheLookup.matchType === 'exact' ? (
                  <Badge tone="emerald" dot className="shrink-0">
                    已存于本地题库
                  </Badge>
                ) : savedToBank ? (
                  <Badge tone="emerald" dot className="shrink-0">
                    已保存到本地题库
                  </Badge>
                ) : !trace.formattedResult.cachedToBank ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={savingToBank}
                    icon={<BookmarkPlus className="h-3.5 w-3.5" />}
                    onClick={handleSaveResultToBank}
                    className="shrink-0"
                  >
                    保存到本地题库
                  </Button>
                ) : (
                  <Badge tone="emerald" dot className="shrink-0">
                    已自动入库
                  </Badge>
                ))}
            </div>

            {/* Dynamic ordered waterfall (includes live web search & multi-model consensus when triggered) */}
            {(() => {
              let stepIdx = 0;
              const nextStep = () => String(++stepIdx);
              const visionTriggered = Boolean(trace.visionTrace?.triggered);
              const mathTriggered = Boolean(trace.mathTrace?.triggered);
              const searchTriggered = Boolean(trace.searchTrace?.triggered);
              const consensusEnabled = Boolean(trace.consensus?.enabled);

              return (
                <ol className="space-y-3">
                  {/* Stage: Normalized Input */}
                  <WaterfallStage
                    step={nextStep()}
                    title="题目清洗与标准化"
                    badgeLabel={
                      (trace.normalizedInput.imageCount ?? 0) > 0
                        ? `${getQuestionTypeLabel(trace.normalizedInput.questionType)} / 含 ${trace.normalizedInput.imageCount} 张图`
                        : getQuestionTypeLabel(trace.normalizedInput.questionType)
                    }
                    badgeTone={(trace.normalizedInput.imageCount ?? 0) > 0 ? 'cobalt' : 'neutral'}
                    latencyText="完成"
                  >
                    <div className="space-y-1.5 text-[12.5px]">
                      <div>
                        <span className="text-ink-secondary">清洗后题干：</span>
                        <span className="text-ink">{trace.normalizedInput.cleanQuestion}</span>
                      </div>
                      {trace.normalizedInput.options.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {trace.normalizedInput.options.map((opt, idx) => (
                            <span
                              key={idx}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] bg-surface border border-hairline-subtle text-[12px] text-ink"
                            >
                              {opt.label && (
                                <span className="font-mono font-semibold text-cobalt">
                                  {opt.label}
                                </span>
                              )}
                              <span>{opt.text}</span>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </WaterfallStage>

                  {/* Stage: Local Bank Lookup */}
                  <WaterfallStage
                    step={nextStep()}
                    title="本地题库检索（一级缓存）"
                    badgeLabel={
                      !trace.cacheLookup.checked
                        ? '已跳过'
                        : trace.cacheLookup.hit
                          ? trace.cacheLookup.matchType === 'exact'
                            ? '精确命中'
                            : '模糊命中'
                          : '未命中'
                    }
                    badgeTone={
                      !trace.cacheLookup.checked
                        ? 'neutral'
                        : trace.cacheLookup.hit
                          ? trace.cacheLookup.matchType === 'exact'
                            ? 'emerald'
                            : 'amber'
                          : 'neutral'
                    }
                    latencyText={formatDuration(trace.cacheLookup.latencyMs)}
                  >
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-ink-secondary">
                      <span>
                        状态：
                        {!trace.cacheLookup.checked
                          ? '本次已跳过本地题库缓存，直连上游核验'
                          : trace.cacheLookup.hit
                            ? '命中本地 SQLite 题库，免调用上游 API'
                            : '未达到精确或模糊匹配阈值，继续进入上游接入源'}
                      </span>
                      {trace.cacheLookup.similarity > 0 && (
                        <span className="font-mono tnum text-ink">
                          相似度 {formatPercent(trace.cacheLookup.similarity, 1)}
                        </span>
                      )}
                    </div>
                  </WaterfallStage>

                  {/* Optional Stage: Unified Vision OCR Transcription */}
                  {visionTriggered && trace.visionTrace && (
                    <WaterfallStage
                      step={nextStep()}
                      title="统一视觉转写"
                      badgeLabel={
                        trace.visionTrace.error
                          ? '转写异常'
                          : trace.visionTrace.isMathOrCalculation
                            ? '数学计算题'
                            : '转写完成'
                      }
                      badgeTone={
                        trace.visionTrace.error
                          ? 'crimson'
                          : trace.visionTrace.isMathOrCalculation
                            ? 'cobalt'
                            : 'emerald'
                      }
                      latencyText={formatDuration(trace.visionTrace.latencyMs)}
                    >
                      <VisionTracePanel visionTrace={trace.visionTrace} />
                    </WaterfallStage>
                  )}

                  {/* Optional Stage: Local Python/SymPy Symbolic Math Sandbox */}
                  {mathTriggered && trace.mathTrace && (
                    <WaterfallStage
                      step={nextStep()}
                      title="本地 Python / SymPy 符号求解"
                      badgeLabel={
                        !trace.mathTrace.needCode
                          ? '无需计算'
                          : trace.mathTrace.result
                            ? '求解成功'
                            : '已降级'
                      }
                      badgeTone={
                        !trace.mathTrace.needCode
                          ? 'neutral'
                          : trace.mathTrace.result
                            ? 'emerald'
                            : 'amber'
                      }
                      latencyText={formatDuration(trace.mathTrace.latencyMs)}
                    >
                      <MathSandboxPanel mathTrace={trace.mathTrace} />
                    </WaterfallStage>
                  )}

                  {/* Optional Stage: Real-time Web Search Grounding */}
                  {searchTriggered && trace.searchTrace && (
                    <WaterfallStage
                      step={nextStep()}
                      title="实时联网知识检索"
                      badgeLabel={getSearchEngineLabel(trace.searchTrace.engine)}
                      badgeTone={trace.searchTrace.results.length > 0 ? 'emerald' : 'amber'}
                      latencyText={formatDuration(trace.searchTrace.latencyMs)}
                    >
                      <SearchSnippetsPanel searchTrace={trace.searchTrace} />
                    </WaterfallStage>
                  )}

                  {/* Stage: Upstream Provider Execution */}
                  <WaterfallStage
                    step={nextStep()}
                    title="上游接入源路由执行"
                    badgeLabel={
                      trace.providerAttempts.length === 0
                        ? '无需调用'
                        : trace.providerAttempts.some((a) => a.status === 'success')
                          ? '上游成功'
                          : '上游未出结果'
                    }
                    badgeTone={
                      trace.providerAttempts.length === 0
                        ? 'neutral'
                        : trace.providerAttempts.some((a) => a.status === 'success')
                          ? 'cobalt'
                          : 'crimson'
                    }
                    latencyText={
                      trace.providerAttempts.length > 0
                        ? formatDuration(
                            trace.providerAttempts.reduce((acc, a) => acc + a.latencyMs, 0),
                          )
                        : '-'
                    }
                  >
                    {trace.providerAttempts.length === 0 ? (
                      <p className="text-[12.5px] text-ink-secondary">
                        {trace.cacheLookup.hit
                          ? '已在本地题库命中，跳过上游模型请求。'
                          : '当前没有已启用的上游 API 接入源。前往「API 接入源」添加后即可启用模型作答。'}
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {trace.providerAttempts.map((att, idx) => {
                          const pct = Math.min(100, Math.max(4, (att.latencyMs / totalMs) * 100));
                          return (
                            <div
                              key={idx}
                              className="p-2.5 rounded-[6px] bg-surface border border-hairline-subtle space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-2 text-[12.5px]">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="font-medium text-ink truncate">
                                    {att.providerName}
                                  </span>
                                  <Badge
                                    tone={
                                      att.status === 'success'
                                        ? 'emerald'
                                        : att.status === 'skipped_circuit_open'
                                          ? 'amber'
                                          : 'crimson'
                                    }
                                  >
                                    {att.status === 'success'
                                      ? '成功'
                                      : att.status === 'skipped_circuit_open'
                                        ? '熔断跳过'
                                        : '失败'}
                                  </Badge>
                                  <AttemptExtraBadges attempt={att} />
                                </div>
                                <span className="font-mono text-[12px] text-ink-secondary tnum shrink-0">
                                  {formatDuration(att.latencyMs)}
                                </span>
                              </div>

                              {/* Proportional timing bar */}
                              <div className="h-1.5 w-full rounded-full bg-well overflow-hidden">
                                <div
                                  className={[
                                    'h-full rounded-full',
                                    att.status === 'success'
                                      ? 'bg-cobalt'
                                      : att.status === 'skipped_circuit_open'
                                        ? 'bg-amber'
                                        : 'bg-crimson',
                                  ].join(' ')}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>

                              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-secondary">
                                {att.modelUsed && (
                                  <span className="font-mono">模型 {att.modelUsed}</span>
                                )}
                                {att.totalTokens !== undefined && att.totalTokens > 0 && (
                                  <span className="font-mono tnum">
                                    Tokens {att.totalTokens}
                                  </span>
                                )}
                                {att.extractedAnswer && (
                                  <span>提取值：{att.extractedAnswer}</span>
                                )}
                              </div>

                              {att.reasoning && (
                                <div className="text-[12px] text-ink-secondary bg-canvas border border-hairline-subtle rounded-[5px] px-2.5 py-1.5 leading-5 break-words">
                                  推理核验：{att.reasoning}
                                </div>
                              )}

                              {att.error && (
                                <div className="text-[12px] text-crimson break-words">
                                  {att.error}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </WaterfallStage>

                  {/* Optional Stage: Multi-Model Consensus */}
                  {consensusEnabled && trace.consensus && (
                    <WaterfallStage
                      step={nextStep()}
                      title="多模型交叉验证"
                      badgeLabel={getConsensusStatusMeta(trace.consensus.status).label}
                      badgeTone={getConsensusStatusMeta(trace.consensus.status).tone}
                      latencyText={`${trace.consensus.participants} 源参与`}
                    >
                      <ConsensusVotesPanel consensus={trace.consensus} />
                    </WaterfallStage>
                  )}

                  {/* Stage: Answer Extraction & Formatting */}
                  <WaterfallStage
                    step={nextStep()}
                    title="答案抽取与 OCS 规范化"
                    badgeLabel={
                      trace.formattedResult.confidence > 0
                        ? `置信度 ${formatPercent(trace.formattedResult.confidence, 0)}`
                        : '无置信度'
                    }
                    badgeTone={trace.formattedResult.answer ? 'emerald' : 'neutral'}
                    latencyText={trace.formattedResult.cachedToBank ? '已自动入库' : '未入库'}
                  >
                    <div className="space-y-2 text-[12.5px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-ink-secondary">拆分答案段：</span>
                        {trace.formattedResult.answerParts.length > 0 ? (
                          trace.formattedResult.answerParts.map((part, i) => (
                            <Badge key={i} tone="cobalt">
                              {part}
                            </Badge>
                          ))
                        ) : (
                          <span className="text-ink-muted">空</span>
                        )}
                      </div>
                      {trace.formattedResult.reasoning && (
                        <div className="p-2.5 rounded-[6px] bg-surface border border-hairline-subtle text-[12px] text-ink-secondary leading-5 break-words">
                          <span className="font-medium text-ink">核验思路：</span>
                          {trace.formattedResult.reasoning}
                        </div>
                      )}
                    </div>
                  </WaterfallStage>

                  {/* Stage: Real AnswererWrapper.handler(res) Output */}
                  <WaterfallStage
                    step={nextStep()}
                    title="OCS AnswererWrapper.handler(res) 实测输出"
                    badgeLabel={trace.handlerEvaluation.ok ? '执行成功' : '执行异常'}
                    badgeTone={trace.handlerEvaluation.ok ? 'emerald' : 'crimson'}
                    latencyText="new Function 实测"
                  >
                    <div className="space-y-2">
                      <div className="flex items-center gap-2 text-[12px] text-ink-secondary">
                        {trace.handlerEvaluation.ok ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald shrink-0" />
                        ) : (
                          <AlertCircle className="h-3.5 w-3.5 text-crimson shrink-0" />
                        )}
                        <span>
                          已使用 OCS 默认解析器执行 <span className="font-mono">handler(res)</span>，客户端将直接收到下方元组：
                        </span>
                      </div>
                      <div className="p-3 rounded-[6px] bg-slate-code text-[#E2E8F0] font-mono text-[12px] overflow-x-auto code-scroll">
                        {JSON.stringify(trace.handlerEvaluation.output, null, 2)}
                      </div>
                      {trace.handlerEvaluation.error && (
                        <div className="text-[12px] text-crimson">
                          {trace.handlerEvaluation.error}
                        </div>
                      )}
                    </div>
                  </WaterfallStage>
                </ol>
              );
            })()}

            {/* Collapsible raw /api/ocs/query JSON */}
            <div className="border border-hairline-subtle rounded-[8px] overflow-hidden">
              <button
                type="button"
                onClick={() => setShowRawJson((v) => !v)}
                aria-expanded={showRawJson}
                className="w-full px-3.5 py-2.5 bg-canvas flex items-center justify-between text-[12.5px] font-medium text-ink hover:bg-well transition-colors"
              >
                <span>查看完整 /api/ocs/query HTTP 200 响应报文</span>
                {showRawJson ? (
                  <ChevronUp className="h-4 w-4 text-ink-muted" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-ink-muted" aria-hidden="true" />
                )}
              </button>
              {showRawJson && (
                <div className="p-3 bg-surface border-t border-hairline-subtle">
                  <JsonCodeBlock
                    code={JSON.stringify(trace.ocsHttpResponse, null, 2)}
                    title="HTTP 200 /api/ocs/query"
                    copyLabel="复制报文"
                    copiedLabel="已复制"
                    maxHeightClass="max-h-[260px]"
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

interface WaterfallStageProps {
  step: string;
  title: string;
  badgeLabel: string;
  badgeTone: BadgeTone;
  latencyText: string;
  children: React.ReactNode;
}

function WaterfallStage({
  step,
  title,
  badgeLabel,
  badgeTone,
  latencyText,
  children,
}: WaterfallStageProps) {
  return (
    <li className="p-3.5 rounded-[8px] bg-canvas border border-hairline-subtle">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="h-5 w-5 rounded-[4px] bg-surface border border-hairline font-mono text-[11px] font-semibold text-ink inline-flex items-center justify-center shrink-0 tnum">
            {step}
          </span>
          <h3 className="text-[13.5px] font-semibold text-ink">{title}</h3>
          <Badge tone={badgeTone}>{badgeLabel}</Badge>
        </div>
        <span className="font-mono text-[12px] text-ink-muted tnum">{latencyText}</span>
      </div>
      <div className="pl-7">{children}</div>
    </li>
  );
}
