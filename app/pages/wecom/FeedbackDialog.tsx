import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { buildFeedbackAdvice, type FeedbackAdvice } from '../../../services/workspaces/wecom-feedback';
import { FeedbackPlan } from './FeedbackPlan';
import './feedback-dialog.css';

const example = '【虚构示例】采购月报每月都要重选门店和品类。能不能记住这两个筛选条件，下个月只换报表月份？';
const maxSourceLength = 4000;
const routes: Record<FeedbackAdvice['route'], string> = {
  guide: '可给操作指引',
  clarify: '先补关键信息',
  verify: '需要技术核对',
  request: '新增需求待评估',
};
const sections = [
  ['reply', '群回复'],
  ['technical', '技术核对'],
  ['plan', '安排跟进'],
] as const;
type Section = (typeof sections)[number][0];
type Discard = 'close' | 'next' | 'edit';
const discardActions: Record<Discard, string> = {
  close: '放弃并关闭',
  next: '放弃并处理下一条',
  edit: '放弃并修改原反馈',
};

export function FeedbackDialog({
  initialText = '',
  onClose,
  onSaved,
}: {
  initialText?: string;
  onClose: () => void;
  onSaved?: (date: string | null) => void;
}) {
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const sourceField = useRef<HTMLTextAreaElement>(null);
  const copyField = useRef<HTMLTextAreaElement>(null);
  const sectionControls = useRef<HTMLDivElement>(null);
  const stay = useRef<HTMLButtonElement>(null);
  const copyAttempt = useRef(0);
  const [source, setSource] = useState(initialText);
  const [advice, setAdvice] = useState<FeedbackAdvice>();
  const [outputs, setOutputs] = useState({ reply: '', technical: '' });
  const [section, setSection] = useState<Section>('reply');
  const [planVisited, setPlanVisited] = useState(false);
  const [planDirty, setPlanDirty] = useState(false);
  const [planBusy, setPlanBusy] = useState(false);
  const [discard, setDiscard] = useState<Discard>();
  const [copy, setCopy] = useState<'pending' | 'success' | 'error'>();
  const [sourceEdited, setSourceEdited] = useState(false);
  const cleaned = source.trim();
  const tooLong = source.length > maxSourceLength;
  const canGenerate = Boolean(cleaned) && !tooLong;
  const output = section === 'plan' ? '' : outputs[section];
  const resultEdited = Boolean(
    planDirty || (advice && (outputs.reply !== advice.reply || outputs.technical !== advice.technical)),
  );
  const dirty = sourceEdited || resultEdited;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener = dialog.ownerDocument.activeElement;
    dialog.showModal();
    return () => {
      copyAttempt.current += 1;
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    if (discard) stay.current?.focus();
    else if (!advice) sourceField.current?.focus();
    else if (copyField.current) copyField.current.focus({ preventScroll: true });
    else sectionControls.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
  }, [advice, discard]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!planBusy || !dialog) return;
    const active = dialog.ownerDocument.activeElement;
    if (!dialog.contains(active) || active?.matches(':disabled')) {
      sectionControls.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    }
  }, [planBusy]);

  useEffect(() => {
    if (!dirty && !planBusy) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, planBusy]);

  function clearCopy() {
    copyAttempt.current += 1;
    setCopy(undefined);
  }

  function reset(action: Discard) {
    if (action === 'close') {
      onClose();
      return;
    }
    clearCopy();
    setDiscard(undefined);
    setAdvice(undefined);
    setOutputs({ reply: '', technical: '' });
    setSection('reply');
    setPlanVisited(false);
    setPlanDirty(false);
    if (action === 'next') {
      setSource('');
      setSourceEdited(false);
    }
  }

  function leave(action: Discard) {
    if (planBusy) return;
    if (discard && action === 'close') {
      setDiscard(undefined);
      return;
    }
    if (action === 'edit' ? resultEdited : dirty) {
      clearCopy();
      setDiscard(action);
    } else reset(action);
  }

  function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canGenerate) return;
    const result = buildFeedbackAdvice(cleaned);
    setAdvice(result);
    setOutputs({ reply: result.reply, technical: result.technical });
  }

  async function copyCurrent() {
    if (!output.trim() || copy === 'pending') return;
    const attempt = ++copyAttempt.current;
    setCopy('pending');
    try {
      await navigator.clipboard.writeText(output);
      if (attempt === copyAttempt.current) setCopy('success');
    } catch {
      if (attempt === copyAttempt.current) setCopy('error');
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="feedback-dialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-notice`}
      onKeyDown={(event) => {
        if (
          event.key !== 'Escape' ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229 ||
          !(event.target instanceof HTMLElement) ||
          event.target.closest('dialog') !== event.currentTarget
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) leave('close');
      }}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        event.stopPropagation();
        leave('close');
      }}
    >
      <header className="feedback-heading">
        <div>
          <h2 id={`${id}-title`}>企微反馈</h2>
          <p id={`${id}-notice`}>本机按规则给建议。窗口内容不会自动存档，离开当前页会丢弃。</p>
        </div>
        <button
          type="button"
          className="secondary-button"
          disabled={planBusy || Boolean(discard)}
          onClick={() => leave('close')}
        >
          关闭
        </button>
      </header>
      <div ref={body} className="feedback-body">
        {discard && (
          <div className="feedback-discard">
            <p role="alert">
              {discard === 'edit'
                ? '修改原反馈会清除已经编辑的回复、技术核对或未保存的跟进。'
                : '这条反馈还有只留在窗口的内容。离开后，这些内容会被清除。'}
            </p>
            <div className="feedback-actions">
              <button type="button" ref={stay} className="primary-button" onClick={() => setDiscard(undefined)}>
                继续处理
              </button>
              <button type="button" className="secondary-button" onClick={() => reset(discard)}>
                {discardActions[discard]}
              </button>
            </div>
          </div>
        )}
        <div hidden={Boolean(discard)}>
          {!advice ? (
            <form className="feedback-stack" onSubmit={generate}>
              <div className="feedback-source-heading">
                <label htmlFor={`${id}-source`}>群反馈原文</label>
                {!source.trim() && (
                  <button
                    type="button"
                    className="feedback-link"
                    onClick={() => {
                      setSource(example);
                      sourceField.current?.focus();
                    }}
                  >
                    用虚构示例
                  </button>
                )}
              </div>
              <textarea
                id={`${id}-source`}
                ref={sourceField}
                rows={4}
                value={source}
                aria-describedby={`${id}-length`}
                aria-invalid={tooLong || undefined}
                placeholder="每次贴一个问题，可以保留原来的换行"
                onChange={(event) => {
                  setSource(event.currentTarget.value);
                  setSourceEdited(true);
                }}
              />
              <div className="feedback-actions">
                <button type="submit" className="primary-button" disabled={!canGenerate}>
                  生成群回复
                </button>
                <p id={`${id}-length`} className={tooLong ? 'feedback-length is-over' : 'feedback-length'}>
                  {source.length} / {maxSourceLength} 字{tooLong && '，超过上限，请缩短后再生成。'}
                </p>
              </div>
            </form>
          ) : (
            <div className="feedback-stack">
              <div className="feedback-assessment">
                <strong>{routes[advice.route]}</strong>
                <p>{advice.reason}</p>
              </div>
              <div className="feedback-views" role="group" aria-label="反馈处理结果" ref={sectionControls}>
                {sections.map(([name, label]) => (
                  <button
                    key={name}
                    type="button"
                    aria-pressed={section === name}
                    onClick={() => {
                      if (section === name) return;
                      clearCopy();
                      setSection(name);
                      if (name === 'plan') setPlanVisited(true);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {section !== 'plan' && (
                <div className="feedback-stack" key={section}>
                  <p id={`${id}-copy-hint`} className="feedback-hint">
                    {section === 'reply' ? '核对、修改后，由你粘贴到群里。' : '供内部核对。可修改后单独复制。'}
                  </p>
                  <textarea
                    ref={copyField}
                    rows={section === 'reply' ? 4 : 7}
                    value={output}
                    aria-label={section === 'reply' ? '群回复' : '技术核对'}
                    aria-describedby={`${id}-copy-hint`}
                    onChange={(event) => {
                      clearCopy();
                      const value = event.currentTarget.value;
                      setOutputs((current) => ({ ...current, [section]: value }));
                    }}
                  />
                  <div className="feedback-actions">
                    <button
                      type="button"
                      className="primary-button"
                      disabled={!output.trim() || copy === 'pending'}
                      onClick={() => void copyCurrent()}
                    >
                      {section === 'reply' ? '复制群回复' : '复制技术核对'}
                    </button>
                    {copy === 'error' && (
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => {
                          copyField.current?.focus();
                          copyField.current?.select();
                        }}
                      >
                        选择文字
                      </button>
                    )}
                    <p className="feedback-copy-status" role="status">
                      {copy === 'pending' && '正在复制…'}
                      {copy === 'success' && (section === 'reply' ? '已复制群回复。' : '已复制技术核对。')}
                      {copy === 'error' && '无法复制，请手动选择文字复制，或重试。'}
                    </p>
                  </div>
                </div>
              )}
              {planVisited && (
                <div hidden={section !== 'plan'}>
                  <FeedbackPlan
                    initialTitle={advice.title}
                    onBusyChange={setPlanBusy}
                    onDirty={() => setPlanDirty(true)}
                    onSaved={(date) => {
                      setPlanDirty(false);
                      onSaved?.(date);
                    }}
                  />
                </div>
              )}
              <div className="feedback-actions feedback-footer">
                <button type="button" className="feedback-link" disabled={planBusy} onClick={() => leave('edit')}>
                  修改原反馈
                </button>
                <button type="button" className="feedback-link" disabled={planBusy} onClick={() => leave('next')}>
                  处理下一条
                </button>
                {planBusy && section !== 'plan' && <p role="status">正在保存跟进…</p>}
              </div>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
