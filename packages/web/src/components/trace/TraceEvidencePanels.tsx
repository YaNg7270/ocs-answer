import React, { useState } from 'react';
import {
  Calculator,
  ChevronDown,
  ChevronRight,
  Code2,
  ExternalLink,
  Eye,
  Globe,
  Scale,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import type {
  ConsensusStatus,
  ConsensusTrace,
  MathSandboxTrace,
  QueryAttemptTrace,
  ReasoningEffort,
  RoutingMode,
  SearchTrace,
  VisionTranscriptionTrace,
  WebSearchEngine,
} from '@ocs-answer/shared';
import { formatDuration, formatPercent } from '@/lib/format';
import { Badge, type BadgeTone } from '@/components/ui/Badge';

export function getRoutingModeLabel(mode: RoutingMode | string | undefined, short = false): string {
  switch (mode) {
    case 'race':
      return '并发竞速';
    case 'consensus':
      return short ? '交叉验证' : '多模型交叉验证';
    default:
      return '顺序降级';
  }
}

export function getReasoningEffortLabel(effort: ReasoningEffort | undefined): string {
  switch (effort) {
    case 'low':
      return '低';
    case 'medium':
      return '中';
    case 'high':
      return '高';
    default:
      return '自动';
  }
}

export function getConsensusStatusMeta(status: ConsensusStatus): {
  label: string;
  tone: BadgeTone;
} {
  switch (status) {
    case 'agreed':
      return { label: '多数一致', tone: 'emerald' };
    case 'resolved_by_judge':
      return { label: '裁判终审', tone: 'cobalt' };
    case 'disagreed':
      return { label: '存在分歧', tone: 'amber' };
    case 'single_fallback':
      return { label: '单源兜底', tone: 'neutral' };
  }
}

export function getSearchEngineLabel(engine: WebSearchEngine): string {
  switch (engine) {
    case 'free-web':
      return '免 Key 内置检索';
    case 'bocha':
      return '博查 Bocha AI';
    case 'tavily':
      return 'Tavily Search';
    case 'searxng':
      return '自建 SearXNG';
  }
}

export function getSearchReasonLabel(reason: SearchTrace['reason']): string {
  switch (reason) {
    case 'always':
      return '始终联网';
    case 'disagreement':
      return '分歧触发复核';
    case 'low_confidence':
      return '低置信度复核';
    case 'manual':
      return '手动强制联网';
    case 'skipped_no_text':
      return '纯图题已跳过';
    case 'none':
      return '未触发';
  }
}

/**
 * Renders truncation / rescue badges for a single provider attempt trace.
 */
export function AttemptExtraBadges({ attempt }: { attempt: QueryAttemptTrace }) {
  if (!attempt.rescued && attempt.finishReason !== 'length') return null;
  return (
    <>
      {attempt.rescued && <Badge tone="cobalt">截断抢救</Badge>}
      {attempt.finishReason === 'length' && !attempt.rescued && (
        <Badge tone="amber">长度截断</Badge>
      )}
    </>
  );
}

export interface VisionTracePanelProps {
  visionTrace: VisionTranscriptionTrace;
  compact?: boolean;
}

export function VisionTracePanel({ visionTrace, compact = false }: VisionTracePanelProps) {
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <Eye className="h-3.5 w-3.5 text-cobalt shrink-0" aria-hidden="true" />
          <span className="font-medium text-ink">统一视觉转写</span>
          <Badge tone="neutral">{visionTrace.providerName}</Badge>
          {visionTrace.isMathOrCalculation && <Badge tone="cobalt">数学计算题</Badge>}
        </div>
        <span className="font-mono text-ink-secondary tnum">
          {visionTrace.imageCount} 张图 / {formatDuration(visionTrace.latencyMs)}
        </span>
      </div>

      {visionTrace.modelUsed && (
        <div className="text-[11.5px] text-ink-muted font-mono">
          视觉模型 {visionTrace.modelUsed}
        </div>
      )}

      {visionTrace.error && (
        <div className="text-[12px] text-crimson bg-crimson-soft border border-crimson-border rounded-[5px] px-2.5 py-1.5 break-words">
          转写异常：{visionTrace.error}
        </div>
      )}

      {visionTrace.stemText && (
        <div className="rounded-[6px] bg-surface border border-hairline-subtle px-3 py-2 text-[12.5px] text-ink leading-5 break-words">
          <div className="text-[11.5px] font-medium text-ink-secondary mb-1">转写题干</div>
          <div className="whitespace-pre-wrap">{visionTrace.stemText}</div>
        </div>
      )}

      {visionTrace.optionMap.length > 0 && (
        <div className="rounded-[6px] bg-surface border border-hairline-subtle overflow-hidden">
          <div className="px-3 py-1.5 bg-well/70 border-b border-hairline-subtle text-[11.5px] font-medium text-ink-secondary">
            图片选项映射表（自动反向还原为 OCS 可点击标识）
          </div>
          <div className="divide-y divide-hairline-subtle">
            {visionTrace.optionMap.map((opt, idx) => (
              <div
                key={`${opt.label}-${idx}`}
                className={[
                  'px-3 flex items-start gap-2.5 text-[12px]',
                  compact ? 'py-1.5' : 'py-2',
                ].join(' ')}
              >
                <span className="font-mono font-semibold text-cobalt w-5 shrink-0">
                  {opt.label}
                </span>
                <span className="font-mono text-[11.5px] px-1.5 py-0.5 rounded bg-well text-ink-secondary shrink-0">
                  {opt.originalToken}
                </span>
                <span className="text-ink break-words leading-5 flex-1">
                  {opt.transcribedText}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export interface MathSandboxPanelProps {
  mathTrace: MathSandboxTrace;
  compact?: boolean;
}

export function MathSandboxPanel({ mathTrace, compact = false }: MathSandboxPanelProps) {
  const [codeExpanded, setCodeExpanded] = useState(!compact);

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <Calculator className="h-3.5 w-3.5 text-emerald shrink-0" aria-hidden="true" />
          <span className="font-medium text-ink">本地 Python / SymPy 符号求解</span>
          {!mathTrace.needCode ? (
            <Badge tone="neutral">概念题无需计算</Badge>
          ) : mathTrace.result ? (
            <Badge tone="emerald" dot>
              精确求解成功
            </Badge>
          ) : (
            <Badge tone="amber">未出数值结果</Badge>
          )}
          {mathTrace.retried && <Badge tone="amber">自愈重试</Badge>}
        </div>
        <span className="font-mono text-ink-secondary tnum">
          {formatDuration(mathTrace.latencyMs)}
        </span>
      </div>

      {mathTrace.result && (
        <div className="p-3 rounded-[7px] bg-emerald-soft/75 border border-emerald-border space-y-1">
          <div className="flex items-center justify-between gap-2 text-[11.5px] text-emerald font-medium">
            <span>SymPy 精确计算结果</span>
            {mathTrace.providerName && (
              <span className="text-ink-secondary font-normal">
                代码生成：{mathTrace.providerName}
              </span>
            )}
          </div>
          <div className="font-mono text-[15px] font-semibold text-ink break-words">
            {mathTrace.result}
          </div>
          {mathTrace.latexResult && mathTrace.latexResult !== mathTrace.result && (
            <div className="font-mono text-[12px] text-ink-secondary break-words">
              LaTeX: {mathTrace.latexResult}
            </div>
          )}
        </div>
      )}

      {mathTrace.error && (
        <div className="text-[12px] text-amber bg-amber-soft border border-amber-border rounded-[5px] px-2.5 py-1.5 break-words">
          沙箱提示：{mathTrace.error}
        </div>
      )}

      {mathTrace.code && (
        <div className="rounded-[6px] border border-hairline-subtle overflow-hidden">
          <button
            type="button"
            onClick={() => setCodeExpanded((v) => !v)}
            aria-expanded={codeExpanded}
            className="w-full px-3 py-1.5 bg-surface hover:bg-canvas flex items-center justify-between text-[12px] text-ink-secondary transition-colors"
          >
            <span className="inline-flex items-center gap-1.5 font-medium text-ink">
              <Code2 className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
              <span>AST 沙箱 Python / SymPy 脚本</span>
            </span>
            {codeExpanded ? (
              <ChevronDown className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
            )}
          </button>
          {codeExpanded && (
            <pre className="p-3 bg-slate-code text-[#E2E8F0] font-mono text-[11.5px] leading-[1.55] overflow-x-auto code-scroll m-0">
              <code>{mathTrace.code}</code>
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

export interface ConsensusVotesPanelProps {
  consensus: ConsensusTrace;
  compact?: boolean;
}

export function ConsensusVotesPanel({ consensus, compact = false }: ConsensusVotesPanelProps) {
  const [expandedVotes, setExpandedVotes] = useState<Record<number, boolean>>({});
  const statusMeta = getConsensusStatusMeta(consensus.status);

  const toggleVote = (idx: number) => {
    setExpandedVotes((prev) => ({ ...prev, [idx]: !prev[idx] }));
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <Scale className="h-3.5 w-3.5 text-cobalt shrink-0" aria-hidden="true" />
          <span className="font-medium text-ink">交叉验证结果</span>
          <Badge tone={statusMeta.tone} dot>
            {statusMeta.label}
          </Badge>
          {consensus.earlyExited && (
            <Badge tone="emerald">
              <Zap className="h-3 w-3" aria-hidden="true" />
              达标早退
            </Badge>
          )}
        </div>
        <span className="font-mono text-ink-secondary tnum">
          参与 {consensus.participants} 源 / 一致率 {formatPercent(consensus.agreementRatio, 0)}
        </span>
      </div>

      {/* Vote comparison rows */}
      {consensus.votes.length > 0 && (
        <div className="space-y-1.5">
          {consensus.votes.map((vote, idx) => {
            const isExpanded = Boolean(expandedVotes[idx]);
            const hasReasoning = Boolean(vote.reasoning || vote.explanation);
            const matchesFinal =
              vote.answer.trim().toLowerCase() === consensus.finalAnswer.trim().toLowerCase();

            return (
              <div
                key={`${vote.providerId}-${idx}`}
                className="rounded-[6px] bg-surface border border-hairline-subtle px-3 py-2 text-[12.5px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-medium text-ink truncate">{vote.providerName}</span>
                    {vote.modelUsed && (
                      <span className="font-mono text-[11px] text-ink-muted truncate max-w-[160px]">
                        {vote.modelUsed}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0 font-mono text-[11.5px] text-ink-secondary tnum">
                    <span>{formatPercent(vote.confidence, 0)}</span>
                    <span>{formatDuration(vote.latencyMs)}</span>
                  </div>
                </div>

                <div className="mt-1.5 flex items-start justify-between gap-2">
                  <div
                    className={[
                      'font-medium break-words leading-5',
                      matchesFinal ? 'text-cobalt' : 'text-ink-secondary',
                    ].join(' ')}
                  >
                    {vote.answer}
                  </div>
                  {hasReasoning && (
                    <button
                      type="button"
                      onClick={() => toggleVote(idx)}
                      className="inline-flex items-center gap-0.5 text-[11.5px] text-ink-muted hover:text-ink shrink-0"
                    >
                      {isExpanded ? (
                        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>思路</span>
                    </button>
                  )}
                </div>

                {isExpanded && hasReasoning && (
                  <div className="mt-2 pt-2 border-t border-hairline-subtle text-[12px] text-ink-secondary leading-5 break-words">
                    {vote.reasoning || vote.explanation}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Judge arbiter panel */}
      {consensus.judge && (
        <div
          className={[
            'rounded-[7px] bg-cobalt-soft/75 border border-cobalt-border space-y-1.5',
            compact ? 'p-2.5' : 'p-3',
          ].join(' ')}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <div className="flex items-center gap-1.5 font-medium text-cobalt">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>裁判终审：{consensus.judge.providerName}</span>
              {consensus.judge.modelUsed && (
                <span className="font-mono text-[11px] text-cobalt/80">
                  {consensus.judge.modelUsed}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {consensus.judge.usedSearchEvidence && (
                <Badge tone="emerald">已结合联网资料</Badge>
              )}
              <span className="font-mono text-[11.5px] text-ink-secondary tnum">
                {formatPercent(consensus.judge.confidence, 0)} / {formatDuration(consensus.judge.latencyMs)}
              </span>
            </div>
          </div>
          <div className="text-[12.5px] font-semibold text-ink">
            裁定答案：{consensus.judge.answer}
          </div>
          {consensus.judge.reasoning && (
            <p className="text-[12px] text-ink-secondary leading-5 break-words">
              {consensus.judge.reasoning}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export interface SearchSnippetsPanelProps {
  searchTrace: SearchTrace;
  compact?: boolean;
}

export function SearchSnippetsPanel({ searchTrace, compact = false }: SearchSnippetsPanelProps) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <Globe className="h-3.5 w-3.5 text-emerald shrink-0" aria-hidden="true" />
          <span className="font-medium text-ink">{getSearchEngineLabel(searchTrace.engine)}</span>
          <Badge tone="neutral">{getSearchReasonLabel(searchTrace.reason)}</Badge>
        </div>
        <span className="font-mono text-ink-secondary tnum">
          命中 {searchTrace.results.length} 条 / {formatDuration(searchTrace.latencyMs)}
        </span>
      </div>

      {searchTrace.query && (
        <div className="text-[12px] text-ink-secondary">
          检索词：<span className="text-ink">{searchTrace.query}</span>
        </div>
      )}

      {searchTrace.error && (
        <div className="text-[12px] text-amber bg-amber-soft border border-amber-border rounded-[5px] px-2.5 py-1.5">
          联网检索降级提示：{searchTrace.error}
        </div>
      )}

      {searchTrace.results.length > 0 && (
        <div className="space-y-1.5">
          {searchTrace.results.slice(0, compact ? 3 : 6).map((item, idx) => (
            <a
              key={`${item.url}-${idx}`}
              href={item.url}
              target="_blank"
              rel="noreferrer"
              className="block rounded-[6px] bg-surface border border-hairline-subtle hover:border-cobalt px-3 py-2 transition-colors duration-150"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-[12.5px] font-medium text-ink leading-5 line-clamp-1">
                  {item.title || item.url}
                </span>
                <span className="inline-flex items-center gap-1 text-[11px] font-mono text-ink-muted shrink-0">
                  <span className="max-w-[120px] truncate">{item.source}</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </span>
              </div>
              {item.snippet && (
                <p className="mt-1 text-[12px] text-ink-secondary leading-[1.45] line-clamp-2">
                  {item.snippet}
                </p>
              )}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
