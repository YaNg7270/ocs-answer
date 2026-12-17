import React, { useCallback, useEffect, useState } from 'react';
import {
  Database,
  Download,
  Edit3,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  BankImportResult,
  BankItem,
  BankSource,
  QuestionType,
} from '@ocs-answer/shared';
import { api } from '@/lib/api';
import { formatPercent, formatRelativeTime, getQuestionTypeLabel } from '@/lib/format';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import {
  FormField,
  INPUT_CLASS,
  SELECT_CLASS,
  SELECT_COMPACT_CLASS,
  TEXTAREA_CLASS,
} from '@/components/ui/FormField';
import { Modal } from '@/components/ui/Modal';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { QuestionTextPreview } from '@/components/trace/QuestionTextPreview';
import { useToast } from '@/components/ui/Toast';

export interface QuestionBankViewProps {
  refreshSignal: number;
  onChanged: () => void;
}

const SOURCE_META: Record<BankSource, { label: string; tone: BadgeTone }> = {
  manual: { label: '手动录入', tone: 'cobalt' },
  auto_cache: { label: '自动缓存', tone: 'emerald' },
  plugin_sync: { label: '插件同步', tone: 'teal' },
  import: { label: '批量导入', tone: 'neutral' },
};

interface BankFormState {
  question: string;
  type: QuestionType;
  optionsText: string;
  answer: string;
  explanation: string;
  confidence: string;
}

const EMPTY_BANK_FORM: BankFormState = {
  question: '',
  type: 'single',
  optionsText: '',
  answer: '',
  explanation: '',
  confidence: '1',
};

export function QuestionBankView({ refreshSignal, onChanged }: QuestionBankViewProps) {
  const toast = useToast();

  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [items, setItems] = useState<BankItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);

  // Add/Edit modal
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<BankItem | null>(null);
  const [form, setForm] = useState<BankFormState>(EMPTY_BANK_FORM);
  const [saving, setSaving] = useState(false);

  // Delete confirm
  const [deletingItem, setDeletingItem] = useState<BankItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Import modal
  const [importOpen, setImportOpen] = useState(false);
  const [importFormat, setImportFormat] = useState<'json' | 'csv'>('json');
  const [importMode, setImportMode] = useState<'skip_duplicates' | 'overwrite'>(
    'skip_duplicates',
  );
  const [importRaw, setImportRaw] = useState('');
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<BankImportResult | null>(null);

  // Deduplicate & Reanswer
  const [deduplicating, setDeduplicating] = useState(false);
  const [reansweringId, setReansweringId] = useState<string | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQuery(query);
      setPage(1);
    }, 240);
    return () => window.clearTimeout(t);
  }, [query]);

  const loadBank = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getBank({
        q: debouncedQuery,
        type: typeFilter,
        source: sourceFilter,
        page,
        pageSize,
      });
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载本地题库失败');
    } finally {
      setLoading(false);
    }
  }, [debouncedQuery, typeFilter, sourceFilter, page, toast]);

  useEffect(() => {
    void loadBank();
  }, [loadBank, refreshSignal]);

  const openAddModal = () => {
    setEditingItem(null);
    setForm(EMPTY_BANK_FORM);
    setEditorOpen(true);
  };

  const openEditModal = (item: BankItem) => {
    setEditingItem(item);
    setForm({
      question: item.question,
      type: item.type,
      optionsText: item.options.join('\n'),
      answer: item.answer,
      explanation: item.explanation,
      confidence: String(item.confidence),
    });
    setEditorOpen(true);
  };

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.question.trim() || !form.answer.trim()) {
      toast.error('题干与标准答案均为必填项');
      return;
    }

    const options = form.optionsText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const confidence = Math.min(1, Math.max(0, Number(form.confidence) || 1));

    setSaving(true);
    try {
      if (editingItem) {
        await api.updateBankItem(editingItem.id, {
          question: form.question.trim(),
          type: form.type,
          options,
          answer: form.answer.trim(),
          explanation: form.explanation.trim(),
          confidence,
        });
        toast.success('已更新题目内容');
      } else {
        await api.createBankItem({
          question: form.question.trim(),
          type: form.type,
          options,
          answer: form.answer.trim(),
          explanation: form.explanation.trim(),
          source: 'manual',
          confidence,
        });
        toast.success('已保存到本地题库');
      }
      setEditorOpen(false);
      await loadBank();
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存题目失败');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingItem) return;
    setDeleting(true);
    try {
      await api.deleteBankItem(deletingItem.id);
      toast.success('已删除该条题目');
      setDeletingItem(null);
      await loadBank();
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除题目失败');
    } finally {
      setDeleting(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.name.toLowerCase().endsWith('.csv')) {
      setImportFormat('csv');
    } else if (file.name.toLowerCase().endsWith('.json')) {
      setImportFormat('json');
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImportRaw(reader.result);
      }
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const handleRunImport = async () => {
    if (!importRaw.trim()) {
      toast.error('请先粘贴内容或选择本地文件');
      return;
    }
    setImporting(true);
    setImportResult(null);
    try {
      const res = await api.importBank({
        format: importFormat,
        mode: importMode,
        rawText: importRaw,
      });
      setImportResult(res);
      toast.success(
        `已导入 ${res.imported} 条，更新 ${res.updated} 条，跳过 ${res.skipped} 条`,
      );
      await loadBank();
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '批量导入失败');
    } finally {
      setImporting(false);
    }
  };

  const handleDeduplicate = async () => {
    setDeduplicating(true);
    try {
      const res = await api.deduplicateBank();
      if (res.removed > 0) {
        toast.success(`已清理 ${res.removed} 条重复题目，当前剩余 ${res.remaining} 条`);
      } else {
        toast.info('当前题库无重复题目');
      }
      await loadBank();
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '去重操作失败');
    } finally {
      setDeduplicating(false);
    }
  };

  const handleReanswerItem = async (item: BankItem) => {
    setReansweringId(item.id);
    try {
      const res = await api.reanswerBank({
        bankId: item.id,
        forceConsensus: true,
        forceWebSearch: true,
        overwriteBank: true,
      });
      if (res.ok && res.answer) {
        if (res.bankItem) {
          setItems((prev) =>
            prev.map((row) => (row.id === item.id ? res.bankItem! : row)),
          );
        } else {
          await loadBank();
        }
        onChanged();
        const changed = res.answer.trim() !== item.answer.trim();
        toast.success(
          changed
            ? `重答核验完成，答案已更新为「${res.answer.slice(0, 32)}」`
            : `重答核验完成，当前答案「${res.answer.slice(0, 32)}」已复核确认`,
        );
      } else {
        toast.error(res.error || '重答核验未获得有效答案');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '重答核验失败');
    } finally {
      setReansweringId(null);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="space-y-4">
      {/* Search, Filters & Actions Bar */}
      <section className="bg-surface border border-hairline rounded-[10px] p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 flex-1">
          <div className="relative flex-1 min-w-[220px] max-w-[360px]">
            <Search
              className="h-4 w-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索题干或答案关键词..."
              aria-label="搜索本地题库"
              className={`${INPUT_CLASS} pl-9`}
            />
          </div>

          <select
            aria-label="按题型筛选"
            value={typeFilter}
            onChange={(e) => {
              setTypeFilter(e.target.value);
              setPage(1);
            }}
            className={`${SELECT_COMPACT_CLASS} min-w-[112px]`}
          >
            <option value="all">全部题型</option>
            <option value="single">单选题</option>
            <option value="multiple">多选题</option>
            <option value="judgement">判断题</option>
            <option value="completion">填空题</option>
            <option value="unknown">未分类</option>
          </select>

          <select
            aria-label="按来源筛选"
            value={sourceFilter}
            onChange={(e) => {
              setSourceFilter(e.target.value);
              setPage(1);
            }}
            className={`${SELECT_COMPACT_CLASS} min-w-[112px]`}
          >
            <option value="all">全部来源</option>
            <option value="manual">手动录入</option>
            <option value="auto_cache">自动缓存</option>
            <option value="plugin_sync">插件同步</option>
            <option value="import">批量导入</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            variant="secondary"
            size="sm"
            loading={deduplicating}
            icon={<Sparkles className="h-3.5 w-3.5" />}
            onClick={handleDeduplicate}
          >
            清理重复题目
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<Upload className="h-3.5 w-3.5" />}
            onClick={() => {
              setImportResult(null);
              setImportOpen(true);
            }}
          >
            批量导入题库
          </Button>
          <a
            href={api.getBankExportUrl('json')}
            download
            className="inline-flex items-center justify-center h-8 px-3 text-[13px] gap-1.5 rounded-[6px] font-medium bg-surface text-ink border border-hairline hover:bg-well transition-colors duration-150"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>导出 JSON</span>
          </a>
          <a
            href={api.getBankExportUrl('csv')}
            download
            className="inline-flex items-center justify-center h-8 px-3 text-[13px] gap-1.5 rounded-[6px] font-medium bg-surface text-ink border border-hairline hover:bg-well transition-colors duration-150"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>导出 CSV</span>
          </a>
          <Button
            variant="primary"
            size="sm"
            icon={<Plus className="h-3.5 w-3.5" />}
            onClick={openAddModal}
          >
            新增题目
          </Button>
        </div>
      </section>

      {/* Bank Data Table */}
      <section className="bg-surface border border-hairline rounded-[10px] overflow-hidden">
        {items.length === 0 && !loading ? (
          <EmptyState
            icon={<Database className="h-4 w-4" />}
            title={total === 0 && !debouncedQuery ? '本地题库为空' : '未找到匹配的题目'}
            description={
              total === 0 && !debouncedQuery
                ? '可以手动新增常见题目、批量导入 JSON/CSV 题库，或开启「高置信度自动入库」让日常刷课自动沉淀本地题库。'
                : '请尝试清空搜索关键词或切换筛选条件。'
            }
            action={
              total === 0 && !debouncedQuery ? (
                <>
                  <Button variant="primary" size="sm" onClick={openAddModal}>
                    新增第一条题目
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setImportOpen(true)}
                  >
                    批量导入题库
                  </Button>
                </>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setQuery('');
                    setTypeFilter('all');
                    setSourceFilter('all');
                  }}
                >
                  重置筛选
                </Button>
              )
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-well border-b border-hairline text-[12px] font-semibold text-ink-secondary">
                    <th className="py-2.5 pl-4 pr-3 w-[80px]">题型</th>
                    <th className="py-2.5 px-3 min-w-[220px]">题干内容</th>
                    <th className="py-2.5 px-3 min-w-[150px]">标准答案</th>
                    <th className="py-2.5 px-3 w-[124px]">来源 / 置信度</th>
                    <th className="py-2.5 px-3 w-[80px] text-right">命中次数</th>
                    <th className="py-2.5 px-3 w-[96px] text-right">最近命中</th>
                    <th className="py-2.5 pl-3 pr-4 w-[164px] text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline-subtle text-[13px]">
                  {items.map((item) => {
                    const srcMeta = SOURCE_META[item.source];
                    return (
                      <tr
                        key={item.id}
                        className="hover:bg-canvas/70 transition-colors duration-100 align-top"
                      >
                        <td className="py-3 pl-4 pr-3">
                          <Badge tone="neutral">{getQuestionTypeLabel(item.type)}</Badge>
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-medium text-ink leading-5 line-clamp-2 break-words">
                            <QuestionTextPreview text={item.question} compact />
                          </div>
                          {item.options.length > 0 && (
                            <div className="mt-1 text-[12px] text-ink-muted truncate max-w-[420px]">
                              选项：{item.options.join(' / ')}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-medium text-cobalt break-words leading-5">
                            {item.answer}
                          </div>
                          {item.explanation && (
                            <div className="mt-0.5 text-[12px] text-ink-secondary line-clamp-1">
                              {item.explanation}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          <div className="flex flex-col items-start gap-1">
                            <Badge tone={srcMeta.tone}>{srcMeta.label}</Badge>
                            <span className="font-mono text-[11.5px] text-ink-muted tnum">
                              置信度 {formatPercent(item.confidence, 0)}
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-ink tnum">
                          {item.hitCount}
                        </td>
                        <td className="py-3 px-3 text-right text-[12px] text-ink-secondary whitespace-nowrap">
                          {item.lastHitAt ? formatRelativeTime(item.lastHitAt) : '尚未命中'}
                        </td>
                        <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={reansweringId === item.id}
                              onClick={() => handleReanswerItem(item)}
                              title="强制交叉验证与联网重答并更新该题答案"
                              aria-label="重答核验"
                              className="h-7 px-2 inline-flex items-center gap-1 rounded-[5px] text-[12px] font-medium text-cobalt bg-cobalt-soft/70 hover:bg-cobalt-soft border border-cobalt-border/70 disabled:opacity-50"
                            >
                              {reansweringId === item.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                              ) : (
                                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                              )}
                              <span>重答核验</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditModal(item)}
                              aria-label="编辑题目"
                              className="h-7 w-7 inline-flex items-center justify-center rounded-[5px] text-ink-secondary hover:text-ink hover:bg-well"
                            >
                              <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeletingItem(item)}
                              aria-label="删除题目"
                              className="h-7 w-7 inline-flex items-center justify-center rounded-[5px] text-ink-secondary hover:text-crimson hover:bg-crimson-soft"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination footer */}
            <div className="px-4 py-3 border-t border-hairline-subtle bg-canvas flex items-center justify-between gap-3 text-[12.5px]">
              <span className="text-ink-secondary tnum">
                共 {total} 条本地题库记录（第 {page} / {totalPages} 页）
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

      {/* Add / Edit Question Modal */}
      <Modal
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={editingItem ? '编辑本地题库记录' : '新增本地题目'}
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setEditorOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              type="submit"
              form="bank-item-form"
            >
              {editingItem ? '保存修改' : '保存到本地题库'}
            </Button>
          </>
        }
      >
        <form id="bank-item-form" onSubmit={handleSaveItem} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <FormField label="题目类型" htmlFor="bk-type">
              <select
                id="bk-type"
                value={form.type}
                onChange={(e) =>
                  setForm((f) => ({ ...f, type: e.target.value as QuestionType }))
                }
                className={SELECT_CLASS}
              >
                <option value="single">单选题</option>
                <option value="multiple">多选题</option>
                <option value="judgement">判断题</option>
                <option value="completion">填空题</option>
                <option value="unknown">未分类</option>
              </select>
            </FormField>
            <FormField label="置信度（0 到 1）" htmlFor="bk-conf">
              <input
                id="bk-conf"
                type="number"
                step="0.05"
                min="0"
                max="1"
                value={form.confidence}
                onChange={(e) => setForm((f) => ({ ...f, confidence: e.target.value }))}
                className={`${INPUT_CLASS} font-mono tnum`}
              />
            </FormField>
          </div>

          <FormField label="题干内容" htmlFor="bk-question" required>
            <textarea
              id="bk-question"
              rows={3}
              value={form.question}
              onChange={(e) => setForm((f) => ({ ...f, question: e.target.value }))}
              className={TEXTAREA_CLASS}
              placeholder="输入完整题干..."
            />
          </FormField>

          <FormField
            label="候选选项（可选，每行一项）"
            htmlFor="bk-options"
          >
            <textarea
              id="bk-options"
              rows={3}
              value={form.optionsText}
              onChange={(e) => setForm((f) => ({ ...f, optionsText: e.target.value }))}
              className={TEXTAREA_CLASS}
              placeholder="A. 选项一&#10;B. 选项二"
            />
          </FormField>

          <FormField
            label="标准答案"
            htmlFor="bk-answer"
            required
            hint="多选题或多空填空题请用 # 拼接各个答案，例如「北京#上海」；判断题填「正确」或「错误」。"
          >
            <input
              id="bk-answer"
              type="text"
              value={form.answer}
              onChange={(e) => setForm((f) => ({ ...f, answer: e.target.value }))}
              className={INPUT_CLASS}
              placeholder="输入准确答案文本"
            />
          </FormField>

          <FormField label="简要解析（可选）" htmlFor="bk-exp">
            <textarea
              id="bk-exp"
              rows={2}
              value={form.explanation}
              onChange={(e) => setForm((f) => ({ ...f, explanation: e.target.value }))}
              className={TEXTAREA_CLASS}
            />
          </FormField>
        </form>
      </Modal>

      {/* Bulk Import Modal */}
      <Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title="批量导入本地题库"
        description="支持标准 JSON 数组或 UTF-8 CSV 文件（列头：question,type,options,answer,explanation）"
        maxWidthClass="max-w-[620px]"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setImportOpen(false)}>
              关闭
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={importing}
              onClick={handleRunImport}
            >
              开始导入
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedControl<'json' | 'csv'>
              ariaLabel="导入格式"
              value={importFormat}
              onChange={setImportFormat}
              options={[
                { value: 'json', label: 'JSON 格式' },
                { value: 'csv', label: 'CSV 格式' },
              ]}
            />
            <SegmentedControl<'skip_duplicates' | 'overwrite'>
              ariaLabel="重复题目处理策略"
              value={importMode}
              onChange={setImportMode}
              options={[
                { value: 'skip_duplicates', label: '跳过重复题目' },
                { value: 'overwrite', label: '覆盖已有答案' },
              ]}
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2 h-8 px-3 rounded-[6px] bg-well border border-hairline text-[12.5px] font-medium text-ink hover:bg-well-hover cursor-pointer">
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>从本地选择 .json / .csv 文件</span>
              <input
                type="file"
                accept=".json,.csv,.txt"
                onChange={handleFileUpload}
                className="sr-only"
              />
            </label>
            <button
              type="button"
              onClick={() =>
                setImportRaw(
                  importFormat === 'json'
                    ? JSON.stringify(
                        [
                          {
                            question: '中华人民共和国的首都是哪里？',
                            type: 'single',
                            options: ['北京', '上海', '广州', '深圳'],
                            answer: '北京',
                          },
                        ],
                        null,
                        2,
                      )
                    : 'question,type,options,answer,explanation\n中华人民共和国的首都是哪里？,single,北京|上海|广州|深圳,北京,常识题',
                )
              }
              className="text-[12px] text-cobalt hover:underline"
            >
              填充格式样例
            </button>
          </div>

          <textarea
            rows={8}
            value={importRaw}
            onChange={(e) => setImportRaw(e.target.value)}
            placeholder={
              importFormat === 'json'
                ? '[{"question": "题干", "type": "single", "answer": "答案"}]'
                : 'question,type,options,answer,explanation\n...'
            }
            className={`${TEXTAREA_CLASS} font-mono text-[12px]`}
          />

          {importResult && (
            <div className="p-3 rounded-[7px] bg-canvas border border-hairline text-[12.5px] space-y-1.5">
              <div className="flex flex-wrap gap-3 font-medium">
                <span className="text-emerald tnum">新增 {importResult.imported}</span>
                <span className="text-cobalt tnum">覆盖更新 {importResult.updated}</span>
                <span className="text-ink-secondary tnum">跳过 {importResult.skipped}</span>
                {importResult.failed > 0 && (
                  <span className="text-crimson tnum">失败 {importResult.failed}</span>
                )}
              </div>
              {importResult.errors.slice(0, 5).map((e, i) => (
                <div key={i} className="text-[12px] text-crimson">
                  {e}
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deletingItem)}
        onClose={() => setDeletingItem(null)}
        onConfirm={handleConfirmDelete}
        danger
        loading={deleting}
        title="删除本地题库条目"
        description={`确认删除「${deletingItem?.question.slice(0, 48) ?? ''}」吗？删除后后续遇到该题将重新请求上游接入源。`}
        confirmLabel="确认删除"
      />
    </div>
  );
}
