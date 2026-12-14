import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  promptFeedback,
  createPromptFeedback,
  updatePromptFeedback,
  deletePromptFeedback,
  exportPromptFeedback,
  dateText,
  type FeedbackDto,
  type FeedbackInput,
  type FeedbackOutcome,
} from '../api';
const outcomes: Record<FeedbackOutcome, string> = {
  helpful: '有帮助',
  needs_revision: '需较多修改',
  not_applicable: '不适用',
  unverified: '尚未验证',
};
function today() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  return ['year', 'month', 'day'].map((type) => parts.find((part) => part.type === type)!.value).join('-');
}
type Form = FeedbackInput & { id: string; baseRevision?: number };
const sort = (items: FeedbackDto[]) =>
  items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
export function PromptFeedback({
  promptId,
  promptName,
  promptVersion,
  onDirtyChange,
}: {
  promptId: string;
  promptName: string;
  promptVersion: number;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [items, setItems] = useState<FeedbackDto[] | null>(null),
    [form, setForm] = useState<Form | null>(null),
    [deleting, setDeleting] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [initialForm, setInitialForm] = useState<Form | null>(null);
  const openForm = (next: Form) => {
    setInitialForm(next);
    setForm(next);
  };
  const dirty = !!form && JSON.stringify(form) !== JSON.stringify(initialForm);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [onDirtyChange, dirty]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const generation = useRef(0);
  const load = async () => {
    const turn = ++generation.current;
    setError('');
    try {
      const result = await promptFeedback(promptId, promptVersion);
      if (turn === generation.current) setItems(result);
    } catch (problem) {
      if (turn === generation.current) setError(problem instanceof Error ? problem.message : '反馈读取失败，请刷新。');
    }
  };
  useEffect(() => {
    setBusy(false);
    setItems(null);
    setForm(null);
    setDeleting(null);
    setNotice('');
    void load();
    return () => {
      generation.current++;
    };
  }, [promptId, promptVersion]);
  const start = () => {
    setError('');
    setNotice('');
    setDeleting(null);
    openForm({
      id: crypto.randomUUID(),
      usedOn: today(),
      scenario: '',
      outcome: 'unverified',
      observation: '',
      nextImprovement: '',
    });
  };
  const edit = (item: FeedbackDto) => {
    setError('');
    setNotice('');
    setDeleting(null);
    openForm({
      id: item.id,
      baseRevision: item.revision,
      usedOn: item.usedOn,
      scenario: item.scenario,
      outcome: item.outcome,
      observation: item.observation,
      nextImprovement: item.nextImprovement,
    });
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!form || busy) return;
    const turn = generation.current;
    const { id, baseRevision, ...input } = form;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result =
        baseRevision === undefined
          ? await createPromptFeedback(promptId, { ...input, id, promptVersion })
          : await updatePromptFeedback(promptId, id, baseRevision, input);
      if (turn !== generation.current) return;
      setItems((current) => sort([...(current ?? []).filter((item) => item.id !== id), result.feedback]));
      setForm(null);
      setNotice('使用反馈已保存，Prompt内容与版本保持不变。');
    } catch (problem) {
      if (turn === generation.current)
        setError(problem instanceof Error ? problem.message : '保存反馈失败，输入已保留，请重试。');
    } finally {
      if (turn === generation.current) setBusy(false);
    }
  };
  const remove = async (item: FeedbackDto) => {
    const turn = generation.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await deletePromptFeedback(promptId, item.id, item.revision);
      if (turn !== generation.current) return;
      setItems((current) => (current ?? []).filter((entry) => entry.id !== item.id));
      setDeleting(null);
      if (form?.id === item.id) setForm(null);
      setNotice('反馈已删除，Prompt内容与版本保持不变。');
    } catch (problem) {
      if (turn === generation.current)
        setError(problem instanceof Error ? problem.message : '删除反馈失败，请刷新后重试。');
    } finally {
      if (turn === generation.current) setBusy(false);
    }
  };
  const download = async () => {
    const turn = generation.current;
    setBusy(true);
    setError('');
    try {
      const data = await exportPromptFeedback(promptId);
      if (turn !== generation.current) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' })),
        link = document.createElement('a');
      link.href = url;
      link.download = `prompt-${promptId}-feedback.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (problem) {
      if (turn === generation.current) setError(problem instanceof Error ? problem.message : '反馈导出失败，请重试。');
    } finally {
      if (turn === generation.current) setBusy(false);
    }
  };
  return (
    <section className="prompt-section prompt-feedback" aria-label={`使用反馈 第${promptVersion}版`}>
      <div className="section-header">
        <div>
          <h3>使用反馈 · 第{promptVersion}版</h3>
          <p className="muted-copy">用户手动记录使用体验，不代表AI质量评定；不会自动发送或修改Prompt。</p>
        </div>
        <div className="feedback-actions">
          <button
            className="secondary-button"
            type="button"
            disabled={busy || items === null || !!error}
            onClick={start}
          >
            记录使用反馈
          </button>
          <button className="text-button" type="button" disabled={busy} onClick={() => void load()}>
            刷新反馈列表
          </button>
          <button
            className="text-button"
            type="button"
            disabled={busy || items === null || !!error}
            onClick={() => void download()}
          >
            导出使用反馈（全部版本）
          </button>
        </div>
      </div>
      {error && (
        <p className="prompt-message error-message" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="prompt-message success-message" role="status">
          {notice}
        </p>
      )}
      {items === null && !error && <p>正在读取使用反馈…</p>}
      {items?.length === 0 && !error && <p className="muted-copy">该版本尚无使用反馈</p>}
      {items?.map((item) => (
        <article className="prompt-feedback-item" data-feedback-id={item.id} key={item.id}>
          <div className="section-header">
            <div>
              <strong>{item.scenario}</strong>
              <p className="muted-copy">
                使用于{item.usedOn} · 第{item.promptVersion}版 · {outcomes[item.outcome]} · 修订{item.revision}
              </p>
            </div>
            <div className="feedback-actions">
              <button className="text-button" type="button" disabled={busy} onClick={() => edit(item)}>
                编辑反馈
              </button>
              <button
                className="text-button danger"
                type="button"
                disabled={busy}
                onClick={() => {
                  setDeleting(item.id);
                  setError('');
                }}
              >
                删除反馈
              </button>
            </div>
          </div>
          {item.observation && (
            <p className="feedback-text">
              <b>问题或有效部分：</b>
              {item.observation}
            </p>
          )}
          {item.nextImprovement && (
            <p className="feedback-text">
              <b>下次改进建议：</b>
              {item.nextImprovement}
            </p>
          )}
          <small>更新于{dateText(item.updatedAt)}</small>
          {deleting === item.id && (
            <div className="feedback-delete" role="group" aria-label="确认删除反馈">
              <p>确定删除这条反馈？文本会移除，Prompt及版本历史保持不变。</p>
              <button className="danger-button" type="button" disabled={busy} onClick={() => void remove(item)}>
                确认删除反馈
              </button>
              <button className="secondary-button" type="button" disabled={busy} onClick={() => setDeleting(null)}>
                取消删除
              </button>
            </div>
          )}
        </article>
      ))}
      {form && (
        <form className="feedback-form" onSubmit={(event) => void save(event)}>
          <h4>{form.baseRevision === undefined ? '记录使用反馈' : '编辑使用反馈'}</h4>
          <p>
            绑定“{promptName}”第{promptVersion}版，保存反馈不会生成Prompt新版本。
          </p>
          <div className="prompt-form-grid">
            <label className="field">
              使用日期
              <input
                aria-label="使用日期"
                type="date"
                required
                disabled={busy}
                value={form.usedOn}
                onChange={(event) => setForm({ ...form, usedOn: event.target.value })}
              />
            </label>
            <label className="field">
              使用效果
              <select
                aria-label="使用效果"
                disabled={busy}
                value={form.outcome}
                onChange={(event) => setForm({ ...form, outcome: event.target.value as FeedbackOutcome })}
              >
                {Object.entries(outcomes).map(([value, label]) => (
                  <option value={value} key={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field span-two">
              使用场景
              <input
                aria-label="使用场景"
                required
                maxLength={200}
                disabled={busy}
                value={form.scenario}
                onChange={(event) => setForm({ ...form, scenario: event.target.value })}
              />
            </label>
            <label className="field span-two">
              问题或有效部分
              <textarea
                aria-label="问题或有效部分"
                rows={3}
                maxLength={4000}
                disabled={busy}
                value={form.observation}
                onChange={(event) => setForm({ ...form, observation: event.target.value })}
              />
            </label>
            <label className="field span-two">
              下次改进建议
              <textarea
                aria-label="下次改进建议"
                rows={3}
                maxLength={4000}
                disabled={busy}
                value={form.nextImprovement}
                onChange={(event) => setForm({ ...form, nextImprovement: event.target.value })}
              />
            </label>
          </div>
          <div className="feedback-actions">
            <button className="primary-button" type="submit" disabled={busy || !form.scenario.trim() || !form.usedOn}>
              {busy ? '正在保存反馈…' : '保存使用反馈'}
            </button>
            <button className="secondary-button" type="button" disabled={busy} onClick={() => setForm(null)}>
              取消反馈编辑
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
