import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/client';
import * as api from '../../api/work-insights';
import { inspectSource } from '../../components/InspectorDrawer';
import {
  computeInsightStats,
  matchesInsightCustomer,
  type CustomerFilter,
} from '../../../services/work-items/insights-logic';
import type {
  InsightFeedback,
  InsightInput,
  InsightList,
  InsightMembers,
  InsightSources,
  InsightSuggestion,
  WorkInsight,
} from '../../../services/work-items/insights-types';

const emptyMembers = (): InsightMembers => ({ workItemIds: [], directRawIds: [] });
const emptyInput = (): InsightInput => ({ ...emptyMembers(), title: '' });
type Form = {
  kind: 'create' | 'edit' | 'merge' | 'split' | 'prune' | 'link' | 'verify' | 'delete' | 'hidden';
  input: InsightInput;
  topic?: WorkInsight;
  blueprintId?: string;
  severity?: 'high' | 'medium' | 'low';
};
const toggle = (ids: string[], id: string) => (ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id]);
const size = ({ workItemIds, directRawIds }: InsightMembers) => workItemIds.length + directRawIds.length;

function SourceRow({
  kind,
  id,
  label,
  selection,
  onChoose,
  customer,
}: {
  kind: keyof InsightMembers;
  id: string;
  label: string;
  selection: InsightMembers;
  onChoose: (values: InsightMembers) => void;
  customer?: string;
}) {
  return (
    <label className="insight-source-row" key={id}>
      <input
        type="checkbox"
        checked={selection[kind].includes(id)}
        onChange={() => onChoose({ ...selection, [kind]: toggle(selection[kind], id) })}
      />
      <span>
        {label}
        {customer !== undefined && <small>{customer}</small>}
      </span>
    </label>
  );
}

export function WorkInsightsPanel({
  activation,
  onOpenBlueprint,
}: {
  activation: number;
  onOpenBlueprint?: (id: string, section?: 'verification') => void;
}) {
  const [data, setData] = useState<{ sources: InsightSources; list: InsightList; activation: number } | null>(null);
  const [selected, setSelected] = useState(emptyMembers);
  const rememberedSelection = useRef<InsightMembers>(emptyMembers());
  const [filterMode, setFilterMode] = useState<'all' | 'missing' | 'keyword'>('all');
  const [keyword, setKeyword] = useState('');
  const [suggestions, setSuggestions] = useState<InsightSuggestion[] | null>(null);
  const [feedback, setFeedback] = useState<InsightFeedback | null>(null);
  const [selectedTopics, setSelectedTopics] = useState<string[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const generation = useRef(0);
  const request = useRef<AbortController | null>(null);

  const refresh = useCallback(
    async (notice = '', keepDrafts = false) => {
      const current = ++generation.current;
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      const saved = rememberedSelection.current;
      setData(null);
      setFeedback(null);
      if (!keepDrafts) setSuggestions(null);
      setSelectedTopics([]);
      setSelected(emptyMembers());
      setForm(null);
      setBusy(false);
      setMessage(notice);
      window.dispatchEvent(new Event('workspace-inspect-clear'));
      try {
        const [sources, list] = await Promise.all([
          api.insightSources(controller.signal),
          api.workInsights(controller.signal),
        ]);
        if (generation.current !== current || controller.signal.aborted) return;
        const selection = {
          workItemIds: saved.workItemIds.filter((id) => sources.workItems.some((item) => item.id === id)),
          directRawIds: saved.directRawIds.filter((id) => sources.raws.some((raw) => raw.id === id)),
        };
        setData({ sources, list, activation });
        if (keepDrafts)
          setSuggestions(
            (rows) =>
              rows?.filter(
                (row) =>
                  row.workItemIds.every((id) => selection.workItemIds.includes(id)) &&
                  row.directRawIds.every((id) => selection.directRawIds.includes(id)),
              ) ?? null,
          );
        setSelected(selection);
        rememberedSelection.current = selection;
      } catch {
        if (generation.current === current && !controller.signal.aborted) {
          setSuggestions(null);
          setMessage('无法读取来源与主题，请重试。');
        }
      }
    },
    [activation],
  );

  useEffect(() => {
    let disposed = false;
    if (activation)
      queueMicrotask(() => {
        if (!disposed) void refresh();
      });
    const revoked = () => {
      void refresh('来源权限或状态已变化。');
    };
    if (activation) window.addEventListener('workspace-source-revoked', revoked);
    return () => {
      disposed = true;

      request.current?.abort();
      window.removeEventListener('workspace-source-revoked', revoked);
      window.dispatchEvent(new Event('workspace-inspect-clear'));
    };
  }, [activation, refresh]);

  const choose = useCallback((next: InsightMembers) => {
    rememberedSelection.current = next;
    setSelected(next);
    setSuggestions(null);
  }, []);

  async function perform<T>(run: (signal: AbortSignal) => Promise<T>, success: (result: T) => void) {
    if (busy) return;
    const current = generation.current;
    const controller = request.current;
    if (!controller || controller.signal.aborted) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await run(controller.signal);
      if (current === generation.current && !controller.signal.aborted) success(result);
    } catch (error) {
      if (current !== generation.current || controller.signal.aborted) return;
      if (error instanceof ApiError && [403, 404, 409].includes(error.status)) void refresh('来源、主题或版本已变化。');
      else setMessage(error instanceof ApiError ? error.message : '操作未完成，请重试。');
    } finally {
      if (current === generation.current && !controller.signal.aborted) setBusy(false);
    }
  }

  if (!activation) return null;
  if (!data || data.activation !== activation)
    return (
      <section className="panel work-section work-insights">
        <button className="secondary-button" onClick={() => void refresh()}>
          刷新来源与主题
        </button>
        <p role="status">{message || '正在检查来源与主题…'}</p>
      </section>
    );

  const { sources, list } = data;
  const filter: CustomerFilter = filterMode === 'keyword' ? { keyword } : filterMode;
  const filteredWork = sources.workItems.filter((item) => matchesInsightCustomer(item, filter));
  const outside = selected.workItemIds.filter((id) => !filteredWork.some((item) => item.id === id)).length;
  const stats = computeInsightStats(
    sources.workItems.filter(({ id }) => selected.workItemIds.includes(id)),
    sources.raws.filter(({ id }) => selected.directRawIds.includes(id)),
    new Set(sources.raws.map(({ id }) => id)),
  );
  const selectedMerge = list.insights.filter((topic) => selectedTopics.includes(topic.id) && !topic.restrictedClosed);

  function open(kind: Form['kind'], topic?: WorkInsight, input = emptyInput()) {
    setForm({ kind, topic, input, severity: 'medium' });
  }
  function changeInput(input: Partial<InsightInput>) {
    setForm((current) => current && { ...current, input: { ...current.input, ...input } });
  }
  const startCreate = (suggestion?: InsightSuggestion) =>
    open(
      'create',
      undefined,
      suggestion
        ? {
            title: suggestion.suggestedTitle,
            workItemIds: suggestion.workItemIds,
            directRawIds: suggestion.directRawIds,
          }
        : { ...selected, title: '' },
    );

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    const { kind, topic, input, blueprintId, severity } = form;
    const saved = () => void refresh('已保存。');
    if (kind === 'create') {
      void perform(
        (signal) => api.createInsight(input, signal),
        () => {
          setSuggestions(
            (rows) =>
              rows?.filter(
                (draft) =>
                  JSON.stringify([draft.workItemIds, draft.directRawIds]) !==
                  JSON.stringify([input.workItemIds, input.directRawIds]),
              ) ?? null,
          );
          void refresh('已保存。', true);
        },
      );
    } else if (kind === 'edit' && topic) {
      void perform((signal) => api.updateInsight(topic.id, { ...input, baseRevision: topic.revision }, signal), saved);
    } else if (kind === 'delete' && topic) {
      void perform((signal) => api.deleteInsight(topic.id, topic.revision, signal), saved);
    } else if (kind === 'prune' && topic) {
      void perform(
        (signal) =>
          api.pruneInsight(
            topic.id,
            {
              baseRevision: topic.revision,
              title: topic.restrictedClosed ? input.title : undefined,
            },
            signal,
          ),
        saved,
      );
    } else if (kind === 'hidden') {
      void perform(
        (signal) =>
          api.pruneHiddenInsights(
            {
              operationId: crypto.randomUUID(),
              hiddenBatchToken: list.hiddenBatchToken,
              expectedCount: list.hiddenCount,
            },
            signal,
          ),
        saved,
      );
    } else if (kind === 'merge' && selectedMerge.length >= 2) {
      const [target, ...rest] = selectedMerge;
      void perform(
        (signal) =>
          api.mergeInsights(
            {
              operationId: crypto.randomUUID(),
              targetId: target.id,
              sourceIds: rest.map(({ id }) => id),
              title: input.title,
              note: input.note,
              baseRevisions: Object.fromEntries(selectedMerge.map(({ id, revision }) => [id, revision])),
            },
            signal,
          ),
        saved,
      );
    } else if (kind === 'split' && topic) {
      void perform(
        (signal) =>
          api.splitInsight(
            topic.id,
            {
              operationId: crypto.randomUUID(),
              baseRevision: topic.revision,
              newTitle: input.title,
              newNote: input.note,
              moveWorkItemIds: input.workItemIds,
              moveRawIds: input.directRawIds,
            },
            signal,
          ),
        saved,
      );
    } else if ((kind === 'link' || kind === 'verify') && topic && data) {
      const blueprint = data.sources.blueprints.find(({ id }) => id === blueprintId);
      if (!blueprint) return;
      const payload = {
        operationId: crypto.randomUUID(),
        insightBaseRevision: topic.revision,
        blueprintId: blueprint.id,
        blueprintBaseRevision: blueprint.revision,
      };
      if (kind === 'link') void perform((signal) => api.linkInsight(topic.id, payload, signal), saved);
      else
        void perform(
          (signal) =>
            api.startInsightVerification(
              topic.id,
              {
                ...payload,
                questionText: input.title,
                severity: severity ?? 'medium',
              },
              signal,
            ),
          (result) => {
            saved();
            onOpenBlueprint?.(result.blueprint.id, 'verification');
          },
        );
    }
  }

  const feedbackButton = (id: string) => (
    <button
      type="button"
      className="text-button"
      disabled={busy}
      onClick={() => {
        setFeedback(null);
        void perform((signal) => api.insightFeedback(id, signal), setFeedback);
      }}
    >
      回看原反馈
    </button>
  );
  const formTitle =
    form &&
    {
      create: '保存主题',
      edit: '编辑主题',
      merge: '合并主题',
      split: '拆开主题',
      prune: '清理不可用来源',
      link: '关联构想',
      verify: '发起验证',
      delete: '删除主题',
      hidden: '清理已隐藏主题',
    }[form.kind];

  return (
    <div className="work-insights">
      <section className="panel work-section">
        <div className="insight-actions">
          <button type="button" className="secondary-button" onClick={() => void refresh()}>
            刷新来源与主题
          </button>
          {message && <span role="status">{message}</span>}
        </div>
        <div className="insight-actions">
          <label>
            客户筛选
            <select value={filterMode} onChange={(event) => setFilterMode(event.target.value as typeof filterMode)}>
              <option value="all">全部</option>
              <option value="missing">仅无客户信息</option>
              <option value="keyword">按客户关键字</option>
            </select>
          </label>
          {filterMode === 'keyword' && (
            <input aria-label="客户关键字" value={keyword} onChange={(event) => setKeyword(event.target.value)} />
          )}
          <span className="work-note">客户筛选仅作用于工作事项。</span>
        </div>
        <div className="insight-source-grid">
          <div>
            <h3>工作事项</h3>
            <div className="insight-source-list">
              {filteredWork.length === 0 && <p>没有符合筛选条件的事项。</p>}
              {filteredWork.map(({ id, title, customer }) => (
                <div className="insight-work-source" key={id}>
                  <SourceRow
                    kind="workItemIds"
                    id={id}
                    label={title}
                    selection={selected}
                    onChoose={choose}
                    customer={customer?.trim() ? customer : '未填写客户'}
                  />
                  {feedbackButton(id)}
                </div>
              ))}
            </div>
          </div>
          <div>
            <h3>直接选择资料</h3>
            <div className="insight-source-list">
              {sources.raws.length === 0 && <p>没有可选资料。</p>}
              {sources.raws.map(({ id, title }) => (
                <SourceRow key={id} kind="directRawIds" id={id} label={title} selection={selected} onChoose={choose} />
              ))}
            </div>
          </div>
        </div>
        <div className="insight-actions">
          <span>
            已选 {size(selected)} 项（其中 {outside} 项不在当前筛选内）
          </span>
          <span>去重事项数 {stats.uniqueWorkItemCount}</span>
          <span>去重资料数 {stats.uniqueRawCount}</span>
          <button
            type="button"
            className="text-button"
            onClick={() => choose(emptyMembers())}
            disabled={!size(selected)}
          >
            清空已选
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={busy || !size(selected)}
            onClick={() => void perform((signal) => api.suggestInsights(selected, signal), setSuggestions)}
          >
            生成主题建议
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={busy || !size(selected)}
            onClick={() => startCreate()}
          >
            手工建组
          </button>
        </div>
      </section>
      {feedback && (
        <section className="panel work-section insight-feedback" aria-label="原反馈">
          <div className="insight-actions">
            <h3>{feedback.title}</h3>
            <button className="text-button" onClick={() => setFeedback(null)}>
              关闭原反馈
            </button>
          </div>
          <p>{feedback.customer?.trim() ? feedback.customer : '未填写客户'}</p>
          <p>{feedback.feedback ?? feedback.analysis?.goal}</p>
          {feedback.analysis?.dataScope && <p>{feedback.analysis.dataScope}</p>}
          {feedback.analysis?.confirmedConclusions && <p>{feedback.analysis.confirmedConclusions}</p>}
          {feedback.analysis?.openQuestions && <p>{feedback.analysis.openQuestions}</p>}
          {feedback.history.map(({ at, body }, i) => (
            <p key={at + i}>{body}</p>
          ))}
          <div className="insight-actions">
            {feedback.raws.map(({ id, title }) => (
              <button
                className="text-button"
                key={id}
                onClick={(event) => inspectSource({ kind: 'raw', id, disableNavigate: true }, event.currentTarget)}
              >
                {title}
              </button>
            ))}
          </div>
        </section>
      )}
      {!!suggestions && (
        <section className="panel work-section">
          <h2>主题建议</h2>
          {suggestions.length === 0 && <p>没有可保存的重合建议，可以手工建组。</p>}
          {suggestions.map((draft) => (
            <div className="insight-actions" key={JSON.stringify([draft.workItemIds, draft.directRawIds])}>
              <strong>{draft.suggestedTitle}</strong>
              <span>{draft.matchedKeywords.join('、')}</span>
              <span>
                去重事项数 {draft.uniqueWorkItemCount} · 去重资料数 {draft.uniqueRawCount}
              </span>
              <button type="button" className="secondary-button" disabled={busy} onClick={() => startCreate(draft)}>
                审阅并保存
              </button>
            </div>
          ))}
        </section>
      )}
      <section className="panel work-section">
        <div className="insight-actions">
          <h2>已保存主题</h2>
          <button
            type="button"
            className="secondary-button"
            disabled={busy || selectedMerge.length < 2 || selectedMerge.length > 20}
            onClick={() => open('merge', undefined, { ...emptyMembers(), title: selectedMerge[0]?.title ?? '' })}
          >
            合并主题
          </button>
        </div>
        {list.hiddenCount > 0 && (
          <div className="insight-actions">
            <span>有 {list.hiddenCount} 个主题当前无可见来源。</span>
            <button type="button" className="secondary-button" disabled={busy} onClick={() => open('hidden')}>
              清理已隐藏主题
            </button>
          </div>
        )}
        {list.readErrorCount > 0 && <p role="status">有 {list.readErrorCount} 个主题遇到读取异常，不参加批量清理。</p>}
        {!list.insights.length && <p>暂无可见主题。</p>}
        {list.insights.map((topic) => (
          <article className="insight-card" key={topic.id}>
            <div className="insight-actions">
              <label>
                <input
                  aria-label={'合并 ' + topic.title}
                  type="checkbox"
                  disabled={topic.restrictedClosed}
                  checked={selectedTopics.includes(topic.id)}
                  onChange={() => setSelectedTopics(toggle(selectedTopics, topic.id))}
                />
                选择合并
              </label>
              <h3>{topic.title}</h3>
            </div>
            {topic.note && <p>{topic.note}</p>}
            <div className="insight-actions">
              <span>去重事项数 {topic.uniqueWorkItemCount}</span>
              <span>去重资料数 {topic.uniqueRawCount}</span>
              {!!topic.removedMemberCount && <span>{topic.removedMemberCount} 项来源不可用</span>}
            </div>
            {topic.restrictedClosed && <p>来源受限，标题和备注已隐藏。清理后可编辑、合并或拆开。</p>}
            {topic.workItemIds.map((id) => (
              <div className="insight-actions" key={id}>
                <span>{sources.workItems.find((item) => item.id === id)?.title}</span>
                {feedbackButton(id)}
              </div>
            ))}
            {!!topic.directRawIds.length && (
              <p>
                {topic.directRawIds
                  .map((id) => sources.raws.find((raw) => raw.id === id)?.title)
                  .filter(Boolean)
                  .join('、')}
              </p>
            )}
            <div className="insight-actions">
              {topic.blueprintLinks.map((link) => (
                <button
                  type="button"
                  className="text-button"
                  key={JSON.stringify(link)}
                  onClick={() =>
                    onOpenBlueprint?.(link.blueprintId, link.verificationWorkItemId ? 'verification' : undefined)
                  }
                >
                  {link.title}
                  {link.verificationWorkItemId ? ' · 已有验证入口' : ''}
                </button>
              ))}
            </div>
            {form?.topic?.id === topic.id && form.kind === 'prune' ? (
              <form className="insight-form" aria-label="确认清理不可用来源" onSubmit={submit}>
                {topic.restrictedClosed && (
                  <>
                    <p>清理将永久清空旧备注。</p>
                    <label>
                      全新主题标题
                      <input
                        autoComplete="off"
                        value={form.input.title}
                        required
                        maxLength={120}
                        onChange={(event) => changeInput({ title: event.target.value })}
                      />
                    </label>
                  </>
                )}
                <div className="insight-actions">
                  <button
                    className="primary-button"
                    disabled={busy || (topic.restrictedClosed && !form.input.title.trim())}
                  >
                    确认清理
                  </button>
                  <button type="button" className="secondary-button" onClick={() => setForm(null)}>
                    取消
                  </button>
                </div>
              </form>
            ) : (
              <div className="insight-actions">
                <button
                  className="secondary-button"
                  disabled={busy || topic.restrictedClosed}
                  onClick={() =>
                    open('edit', topic, {
                      title: topic.title,
                      note: topic.note,
                      workItemIds: topic.workItemIds,
                      directRawIds: topic.directRawIds,
                    })
                  }
                >
                  编辑主题
                </button>
                <button
                  className="secondary-button"
                  disabled={busy || topic.restrictedClosed || size(topic) < 2}
                  onClick={() => open('split', topic)}
                >
                  拆开主题
                </button>
                <button
                  className="secondary-button"
                  disabled={busy || topic.restrictedClosed}
                  onClick={() => open('link', topic)}
                >
                  关联构想
                </button>
                <button
                  className="secondary-button"
                  disabled={busy || topic.restrictedClosed}
                  onClick={() => open('verify', topic)}
                >
                  发起验证
                </button>
                {(topic.restrictedClosed || topic.removedMemberCount > 0) && (
                  <button className="secondary-button" disabled={busy} onClick={() => open('prune', topic)}>
                    清理不可用来源
                  </button>
                )}
                <button className="text-button" disabled={busy} onClick={() => open('delete', topic)}>
                  删除主题
                </button>
              </div>
            )}
          </article>
        ))}
      </section>
      {form && form.kind !== 'prune' && (
        <form className="panel work-section insight-form" aria-label={formTitle ?? undefined} onSubmit={submit}>
          <h2>{formTitle}</h2>
          {['create', 'edit', 'merge', 'split'].includes(form.kind) && (
            <>
              <label>
                {form.kind === 'split' ? '新主题标题' : '主题标题'}
                <input
                  value={form.input.title}
                  maxLength={120}
                  required
                  onChange={(event) => changeInput({ title: event.target.value })}
                />
              </label>
              <label>
                备注
                <textarea
                  value={form.input.note ?? ''}
                  maxLength={4000}
                  onChange={(event) => changeInput({ note: event.target.value })}
                />
              </label>
            </>
          )}
          {form.kind === 'split' && form.topic && (
            <div className="insight-source-grid">
              <div>
                {form.topic.workItemIds.map((id) => (
                  <SourceRow
                    key={id}
                    kind="workItemIds"
                    id={id}
                    label={sources.workItems.find((item) => item.id === id)?.title ?? '工作事项'}
                    selection={form.input}
                    onChoose={changeInput}
                  />
                ))}
              </div>
              <div>
                {form.topic.directRawIds.map((id) => (
                  <SourceRow
                    key={id}
                    kind="directRawIds"
                    id={id}
                    label={sources.raws.find((raw) => raw.id === id)?.title ?? '直接资料'}
                    selection={form.input}
                    onChoose={changeInput}
                  />
                ))}
              </div>
            </div>
          )}
          {(form.kind === 'link' || form.kind === 'verify') && (
            <>
              {sources.blueprints.length ? (
                <label>
                  选择构想
                  <select
                    value={form.blueprintId ?? ''}
                    required
                    onChange={(event) => setForm({ ...form, blueprintId: event.target.value })}
                  >
                    <option value="">请选择</option>
                    {sources.blueprints.map(({ id, title, status }) => (
                      <option value={id} key={id}>
                        {title}
                        {status === 'archived' ? '（已归档）' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p>暂无可选构想，请先在产品构想中新建。</p>
              )}
              {form.kind === 'verify' && (
                <>
                  <label>
                    待验证问题
                    <textarea
                      value={form.input.title}
                      required
                      maxLength={4000}
                      onChange={(event) => changeInput({ title: event.target.value })}
                    />
                  </label>
                  <label>
                    严重程度
                    <select
                      value={form.severity}
                      onChange={(event) => setForm({ ...form, severity: event.target.value as Form['severity'] })}
                    >
                      <option value="low">低</option>
                      <option value="medium">中</option>
                      <option value="high">高</option>
                    </select>
                  </label>
                  <p>确认后将新增待验证痛点与验证事项。</p>
                  {form.topic?.blueprintLinks.some(
                    (link) => link.blueprintId === form.blueprintId && link.verificationWorkItemId,
                  ) && <p>该构想已有验证入口，再次发起将新增待验证痛点与验证事项。</p>}
                </>
              )}
            </>
          )}
          {form.kind === 'delete' && <p>仅删除此主题，保留原工作事项与 Raw。</p>}
          {form.kind === 'hidden' && <p>确认清理 {list.hiddenCount} 个已隐藏主题？原工作事项与 Raw 将保留。</p>}
          <div className="insight-actions">
            <button
              className="primary-button"
              disabled={
                busy ||
                (['link', 'verify'].includes(form.kind) && !form.blueprintId) ||
                (form.kind === 'split' && (!size(form.input) || size(form.input) >= size(form.topic!)))
              }
            >
              {form.kind === 'hidden' ? '确认批量清理' : '确认' + formTitle}
            </button>
            <button type="button" className="secondary-button" onClick={() => setForm(null)}>
              取消
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
