import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../api';
import {
  saveKnowledgeAnswer,
  type SaveAnswerKnowledgeInput,
  type SaveAnswerKnowledgePreview,
  type SaveAnswerKnowledgeResult,
  type ScopedKnowledgeAnswer,
} from '../api/llm';

const DEFAULT_CATEGORIES: Array<{ id: string; label: string }> = [
  { id: 'industry_basics', label: '行业基础' },
  { id: 'channel', label: '渠道管理' },
  { id: 'sales', label: '销售管理' },
  { id: 'distributor', label: '经销商' },
  { id: 'store', label: '门店与终端' },
  { id: 'product', label: '商品与营销' },
  { id: 'supply_chain', label: '供应链与库存' },
  { id: 'metric', label: '数据指标' },
  { id: 'company_business', label: '公司业务' },
  { id: 'customer', label: '客户项目' },
  { id: 'ai_application', label: 'AI 与产品应用' },
  { id: 'other', label: '待分类' },
];

const sectionKindLabels: Record<ScopedKnowledgeAnswer['sections'][number]['kind'], string> = {
  fact: '内部资料事实',
  inference: '综合推断',
  advice: '建议',
  insufficient: '依据不足',
  conflict: '分歧待核',
  model_supplement: '模型通用补充',
};

const actionLabels: Record<SaveAnswerKnowledgePreview['action'], string> = {
  create: '新建知识主题',
  update: '增量融合至已有主题（保护人工段落）',
  noop: '无实质新增',
};

const statusLabels: Record<SaveAnswerKnowledgePreview['knowledge_status'], string> = {
  ai_organized: 'AI 整理（有内部依据）',
  inferred: '含推断/补充（待核验）',
};

const parseTags = (raw: string) =>
  [
    ...new Set(
      raw
        .split(/[，,、]/u)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ].slice(0, 20);

const defaultTitle = (question: string) => ('问答整理：' + question.replace(/[\r\n]+/gu, ' ').trim()).slice(0, 300);

const defaultSectionIds = (answer: ScopedKnowledgeAnswer) =>
  answer.sections.filter((section) => section.kind !== 'insufficient').map((section) => section.id);

export function SaveAnswerDrawer({
  open,
  answer,
  availableWikis = [],
  availableCategories = DEFAULT_CATEGORIES,
  onClose,
  onOpenWiki,
  onSaved,
}: {
  open: boolean;
  answer: ScopedKnowledgeAnswer | null;
  availableWikis?: Array<{ id: string; title: string; category?: string }>;
  availableCategories?: Array<{ id: string; label: string }>;
  onClose: () => void;
  onOpenWiki: (wikiId: string) => void;
  onSaved?: (result: SaveAnswerKnowledgeResult) => void;
}) {
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [targetWikiId, setTargetWikiId] = useState('');
  const [selectedSectionIds, setSelectedSectionIds] = useState<string[]>([]);
  const [saveKey, setSaveKey] = useState('');
  const [preview, setPreview] = useState<SaveAnswerKnowledgePreview | null>(null);
  const [result, setResult] = useState<SaveAnswerKnowledgeResult | null>(null);
  const [dirty, setDirty] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState('');
  const requestSeq = useRef(0);
  const initializedFor = useRef('');

  const buildInput = useCallback(
    (overrides?: {
      title?: string;
      category?: string;
      tagsText?: string;
      targetWikiId?: string;
      selectedSectionIds?: string[];
      key?: string;
    }): SaveAnswerKnowledgeInput | null => {
      if (!answer) return null;
      const nextTitle = (overrides?.title ?? title).replace(/[\r\n]+/gu, ' ').trim();
      const nextCategory = (overrides?.category ?? category).trim();
      const nextTags = parseTags(overrides?.tagsText ?? tagsText);
      const nextTarget = overrides?.targetWikiId ?? targetWikiId;
      const nextSections = overrides?.selectedSectionIds ?? selectedSectionIds;
      const nextKey = overrides?.key ?? saveKey;
      return {
        resultRevision: answer.revision,
        selectedSectionIds: nextSections,
        ...(nextTarget ? { targetWikiId: nextTarget } : {}),
        ...(nextTitle ? { title: nextTitle } : {}),
        ...(nextCategory ? { category: nextCategory } : {}),
        ...(nextTags.length ? { tags: nextTags } : {}),
        ...(nextKey ? { key: nextKey } : {}),
      };
    },
    [answer, category, saveKey, selectedSectionIds, tagsText, targetWikiId, title],
  );

  const runPreview = useCallback(async (targetAnswer: ScopedKnowledgeAnswer, payload: SaveAnswerKnowledgeInput) => {
    const seq = ++requestSeq.current;
    setLoadingPreview(true);
    setError('');
    setConflict('');
    try {
      const nextPreview = await saveKnowledgeAnswer.preview(targetAnswer.id, payload);
      if (seq !== requestSeq.current) return;
      setPreview(nextPreview);
      setDirty(false);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setPreview(null);
      setError(err instanceof Error ? err.message : '生成保存预览失败，请重试。');
    } finally {
      if (seq === requestSeq.current) setLoadingPreview(false);
    }
  }, []);

  useEffect(() => {
    if (!open || !answer) {
      initializedFor.current = '';
      requestSeq.current++;
      return;
    }
    const token = `${answer.id}@${answer.revision}`;
    if (initializedFor.current === token) return;
    initializedFor.current = token;
    const initTitle = defaultTitle(answer.question);
    const initCategory = availableCategories[0]?.id ?? '';
    const initSections = defaultSectionIds(answer);
    const initKey = crypto.randomUUID();
    setTitle(initTitle);
    setCategory(initCategory);
    setTagsText('');
    setTargetWikiId('');
    setSelectedSectionIds(initSections);
    setSaveKey(initKey);
    setPreview(null);
    setResult(null);
    setDirty(false);
    setError('');
    setConflict('');
    void runPreview(answer, {
      resultRevision: answer.revision,
      selectedSectionIds: initSections,
      ...(initTitle ? { title: initTitle } : {}),
      ...(initCategory ? { category: initCategory } : {}),
      key: initKey,
    });
  }, [answer, availableCategories, open, runPreview]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  if (!open || !answer) return null;

  const markEdited = () => {
    setSaveKey(crypto.randomUUID());
    setDirty(true);
    setConflict('');
    setError('');
    setResult(null);
  };

  const toggleSection = (sectionId: string) => {
    setSelectedSectionIds((prev) =>
      prev.includes(sectionId) ? prev.filter((id) => id !== sectionId) : [...prev, sectionId],
    );
    markEdited();
  };

  const handleRefreshPreview = () => {
    const payload = buildInput();
    if (!payload) return;
    void runPreview(answer, payload);
  };

  const handleConfirm = async () => {
    if (!preview || dirty || confirming || loadingPreview || preview.action === 'noop') return;
    const payload = buildInput({ key: preview.key });
    if (!payload) return;
    const seq = ++requestSeq.current;
    setConfirming(true);
    setError('');
    setConflict('');
    try {
      const saved = await saveKnowledgeAnswer.confirm(answer.id, {
        ...payload,
        previewDigest: preview.previewDigest,
      });
      if (seq !== requestSeq.current) return;
      setResult(saved);
      onSaved?.(saved);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      if (err instanceof ApiError && (err.status === 409 || err.code === 'REVISION_CONFLICT')) {
        setConflict(err.message || '目标 Wiki 或保存内容已变化，请重新预览。');
      } else {
        setError(err instanceof Error ? err.message : '保存知识失败，请稍后重试。');
      }
    } finally {
      if (seq === requestSeq.current) setConfirming(false);
    }
  };

  const targetOptions = [
    ...answer.readWiki.map((item) => ({ id: item.id, title: item.title })),
    ...availableWikis
      .filter((item) => !answer.readWiki.some((read) => read.id === item.id))
      .map((item) => ({ id: item.id, title: item.title })),
  ];

  const categories = availableCategories.length > 0 ? availableCategories : DEFAULT_CATEGORIES;
  const resolveSourceTitle = (sourceId: string) =>
    answer.citations.find((c) => c.recordId === sourceId || c.rawIds.includes(sourceId))?.title ??
    answer.readRaw.find((r) => r.rawId === sourceId)?.title ??
    sourceId;

  const confirmDisabled =
    !preview || preview.action === 'noop' || dirty || loadingPreview || confirming || Boolean(conflict);

  return (
    <div
      className="wk05-drawer-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="wk05-drawer" role="dialog" aria-modal="true" aria-label="保存为知识">
        <header className="wk05-drawer-header">
          <div>
            <h3>保存为知识</h3>
            <p className="field-help" style={{ margin: '2px 0 0' }}>
              确认前会预览系统判定的操作与来源属性；外部网页与模型补充不会冒充内部来源。
            </p>
          </div>
          <button type="button" className="secondary-button" onClick={onClose}>
            关闭
          </button>
        </header>

        <div className="wk05-drawer-body">
          {result ? (
            <div className="wk05-save-success" role="status">
              <div>
                <strong>
                  {result.action === 'create'
                    ? '已新建知识页'
                    : result.action === 'update'
                      ? '已增量融合更新'
                      : '无实质新增'}
                </strong>
                {result.wikiRevision !== null && <span> · 版本 v{result.wikiRevision}</span>}
                {result.reused && <span> · 已复用既有保存结果</span>}
              </div>
              <p style={{ margin: 0 }}>{result.reason}</p>
              {result.wikiId && (
                <div>
                  <button
                    type="button"
                    className="primary-button"
                    onClick={() => {
                      onOpenWiki(result.wikiId!);
                      onClose();
                    }}
                  >
                    打开已保存 Wiki →
                  </button>
                </div>
              )}
            </div>
          ) : (
            <>
              <label className="field">
                知识标题
                <input
                  aria-label="保存知识标题"
                  value={title}
                  maxLength={300}
                  disabled={confirming}
                  onChange={(event) => {
                    setTitle(event.target.value);
                    markEdited();
                  }}
                />
              </label>

              <label className="field">
                分类
                <select
                  aria-label="保存知识分类"
                  value={category}
                  disabled={confirming}
                  onChange={(event) => {
                    setCategory(event.target.value);
                    markEdited();
                  }}
                >
                  <option value="">自动判断</option>
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                标签（逗号分隔）
                <input
                  aria-label="保存知识标签"
                  value={tagsText}
                  placeholder="例如：库存，客户 A，周报"
                  disabled={confirming}
                  onChange={(event) => {
                    setTagsText(event.target.value);
                    markEdited();
                  }}
                />
              </label>

              <label className="field">
                目标知识页
                <select
                  aria-label="保存目标知识页"
                  value={targetWikiId}
                  disabled={confirming}
                  onChange={(event) => {
                    const next = event.target.value;
                    setTargetWikiId(next);
                    const matched = targetOptions.find((item) => item.id === next);
                    if (matched) setTitle(matched.title);
                    markEdited();
                  }}
                >
                  <option value="">由系统判断新建或增量融合</option>
                  {targetOptions.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title}
                    </option>
                  ))}
                </select>
              </label>

              <div className="wk05-scope-section">
                <span className="wk05-scope-section-title">
                  选择要保存的段落（已选 {selectedSectionIds.length} / {answer.sections.length}）
                </span>
                <div className="wk05-save-section-list">
                  {answer.sections.map((section) => {
                    const checked = selectedSectionIds.includes(section.id);
                    const isInternal = section.kind === 'fact' || section.kind === 'conflict';
                    return (
                      <label key={section.id} className="wk05-save-section-item">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={confirming}
                          onChange={() => toggleSection(section.id)}
                        />
                        <span>
                          <span
                            className={'wk05-layer-badge ' + (isInternal ? 'wk05-badge-fact' : 'wk05-badge-supplement')}
                          >
                            {sectionKindLabels[section.kind]}
                          </span>{' '}
                          {section.text}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={loadingPreview || confirming}
                  onClick={handleRefreshPreview}
                >
                  {loadingPreview ? '正在预览…' : '更新预览'}
                </button>
                {dirty && (
                  <span className="field-help" style={{ marginInlineStart: 8 }}>
                    内容已调整，请先点击「更新预览」后再确认保存。
                  </span>
                )}
              </div>

              {conflict && (
                <div className="wk05-save-conflict" role="alert">
                  <strong>版本冲突：</strong>
                  <span>{conflict}</span>
                  <div>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={loadingPreview}
                      onClick={handleRefreshPreview}
                    >
                      重新预览
                    </button>
                  </div>
                </div>
              )}

              {error && (
                <div className="form-error" role="alert">
                  {error}
                </div>
              )}

              {loadingPreview && !preview && (
                <p className="field-help" role="status">
                  正在校验来源并生成保存预览…
                </p>
              )}

              {preview && (
                <div className="wk05-preview-box" aria-label="保存变更预览">
                  <div className="wk05-active-pills">
                    <span
                      className={
                        'wk05-layer-badge ' + (preview.action === 'noop' ? 'wk05-badge-warning' : 'wk05-badge-fact')
                      }
                    >
                      {actionLabels[preview.action]}
                    </span>
                    <span className="wk05-layer-badge wk05-badge-supplement">
                      {statusLabels[preview.knowledge_status]}
                    </span>
                    {preview.targetRevision !== null && (
                      <span className="wk05-pill">目标版本 v{preview.targetRevision}</span>
                    )}
                  </div>
                  <p style={{ margin: 0, fontSize: 13 }}>{preview.reason}</p>

                  <div className="wk05-preview-card is-internal">
                    <h4>内部资料事实（含已核验来源）</h4>
                    {preview.internalFacts.length > 0 ? (
                      <ul>
                        {preview.internalFacts.map((fact) => (
                          <li key={fact.id}>{fact.text}</li>
                        ))}
                      </ul>
                    ) : (
                      <p style={{ margin: 0, color: '#57534e' }}>本次无内部资料事实条目。</p>
                    )}
                    <p style={{ margin: 0, fontSize: 11, color: '#1f6a40' }}>
                      内部来源：
                      {preview.sources.length > 0 ? preview.sources.map(resolveSourceTitle).join('、') : '无'}
                    </p>
                  </div>

                  <div className="wk05-preview-card is-supplement">
                    <h4>推断与模型补充（非内部来源，保留推断属性）</h4>
                    {preview.inferencesAndSupplements.length > 0 ? (
                      <ul>
                        {preview.inferencesAndSupplements.map((item) => (
                          <li key={item.id}>
                            <strong>[{sectionKindLabels[item.kind]}]</strong> {item.text}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p style={{ margin: 0, color: '#57534e' }}>本次无推断或模型补充条目。</p>
                    )}
                  </div>

                  <p className="field-help" style={{ margin: 0 }}>
                    溯源记录：回答版本 v{preview.answerDerivation.answerRevision} · 根 Raw{' '}
                    {preview.answerDerivation.rawIds.length} 份 · 人工 Wiki{' '}
                    {preview.answerDerivation.manualWikiIds.length} 个 · 含推断：
                    {preview.answerDerivation.containsInference ? '是' : '否'}
                  </p>

                  {preview.markdown && (
                    <details>
                      <summary style={{ cursor: 'pointer', fontSize: 12 }}>查看拟写入 Markdown</summary>
                      <pre className="wk05-preview-markdown">{preview.markdown}</pre>
                    </details>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <footer className="wk05-drawer-footer">
          <button type="button" className="secondary-button" onClick={onClose}>
            {result ? '完成' : '取消'}
          </button>
          {!result && (
            <button
              type="button"
              className="primary-button"
              disabled={confirmDisabled}
              onClick={() => void handleConfirm()}
            >
              {confirming ? '保存中…' : '确认保存'}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
