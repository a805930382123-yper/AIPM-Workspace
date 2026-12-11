import { SmoothCollapse } from '../../motion';
import { useId, useRef, useState } from 'react';
import { confirmVerification, createVerification, verificationQuotes } from '../../api/blueprint-verification';
import { ApiError } from '../../api/client';
import { getBlueprint } from '../../api/product-blueprints';
import { workItem } from '../../api/work-items';
import type {
  BlueprintDetail,
  BlueprintVerification,
  BlueprintVerificationSource,
  Pain,
} from '../../../services/product-blueprints/types';
import { Select } from './Fields';

type Review = {
  entry: BlueprintVerification;
  workItemRevision: number;
  baseRevision: number;
  rawIds: string[];
  conclusion: string;
  text: string;
  rawId: string;
  quote: string;
  candidates: { rawId: string; quote: string }[];
  severity: Pain['severity'];
};

const severityOptions: [Pain['severity'], string][] = [
  ['high', '高'],
  ['medium', '中'],
  ['low', '低'],
];

export function BlueprintVerificationPanel({
  detail,
  dirty,
  onBusyChange,
  onDetailChange,
  onOpenWorkItem,
}: {
  detail: BlueprintDetail;
  dirty: boolean;
  onBusyChange: (busy: boolean) => void;
  onDetailChange: (detail: BlueprintDetail) => void;
  onOpenWorkItem: (id: string) => void;
}) {
  const { blueprint, sources } = detail;
  const heading = useId();
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const verifications = new Map(blueprint.verifications?.map((entry) => [entry.source.id, entry]));
  const assumptions = [
    ...blueprint.values
      .filter((row) => (row.advantage.trim() && row.confidence === 'assumed') || verifications.has(row.id))
      .map((row) => ({ id: row.id, kind: 'value' as const, question: row.advantage, method: row.validation })),
    ...blueprint.pains
      .filter((row) => (row.text.trim() && row.kind === 'question') || verifications.has(row.id))
      .map((row) => ({ id: row.id, kind: 'pain' as const, question: row.text, method: '' })),
  ];
  const availableRaw = sources.raw.filter((raw) => raw.available && review?.rawIds.includes(raw.id));
  const disabled = dirty || busy;
  const canConfirm =
    review &&
    review.conclusion.includes(review.text.trim()) &&
    review.text.trim() &&
    review.quote.trim() &&
    availableRaw.some((raw) => raw.id === review.rawId);

  const run = async (operation: () => Promise<void>) => {
    if (dirty || active.current) return;
    active.current = true;
    setBusy(true);
    setError('');
    setConflict(false);
    setMessage('');
    onBusyChange(true);
    try {
      await operation();
    } catch (error) {
      setError(error instanceof Error ? error.message : '验证操作失败。');
      setConflict(error instanceof ApiError && error.code === 'REVISION_CONFLICT');
    } finally {
      active.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  };

  const create = (source: BlueprintVerificationSource) =>
    run(async () => {
      onDetailChange(await createVerification(blueprint.id, { source, baseRevision: blueprint.revision }));
      setMessage('验证事项已关联。');
    });
  const readConclusion = (entry: BlueprintVerification) =>
    run(async () => {
      const item = await workItem(entry.workItemId);
      const conclusion = item.analysis?.confirmedConclusions?.trim();
      if (!conclusion) {
        setError('请先在工作事项中保存「已确认结论」。');
        return;
      }
      const candidates = await verificationQuotes(blueprint.id, entry.workItemId)
        .then((result) => result.items)
        .catch(() => {
          setMessage('候选引文读取失败，仍可手动选择 Raw 并核对原文。');
          return [];
        });
      setReview({
        candidates,
        entry,
        workItemRevision: item.revision,
        baseRevision: blueprint.revision,
        rawIds: item.rawIds,
        conclusion,
        text: conclusion.length <= 4000 ? conclusion : '',
        rawId: '',
        quote: '',
        severity: blueprint.pains.find((pain) => pain.id === entry.source.id)?.severity ?? 'medium',
      });
    });
  const confirm = (review: Review) =>
    run(async () => {
      const next = await confirmVerification(blueprint.id, {
        source: review.entry.source,
        workItemId: review.entry.workItemId,
        workItemRevision: review.workItemRevision,
        baseRevision: review.baseRevision,
        rawId: review.rawId,
        quote: review.quote,
        text: review.text.trim(),
        severity: review.severity,
      });
      onDetailChange(next);
      setReview(null);
      setMessage('已回填事实痛点。');
    });

  return (
    <section className="pb-panel" aria-labelledby={heading}>
      <h2 id={heading}>假设验证</h2>
      {dirty && <p>请先保存构想修改，再操作假设验证。</p>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      {conflict && (
        <button
          type="button"
          disabled={disabled}
          onClick={() =>
            void run(async () => {
              onDetailChange(await getBlueprint(blueprint.id));
              setReview(null);
            })
          }
        >
          重新读取构想
        </button>
      )}
      {!assumptions.length && <p>保存价值假设或待验证痛点后，可在这里创建验证事项。</p>}
      {assumptions.map(({ id, kind, question, method }) => {
        const entry = verifications.get(id);
        const item = sources.workItems.find((source) => source.id === entry?.workItemId);
        const result = blueprint.pains.find((row) => row.id === entry?.result?.painId && row.kind === 'fact');
        return (
          <article className="pb-card" key={id}>
            <strong>{kind === 'value' ? '价值假设' : '待验证痛点'}</strong>
            <p>{question}</p>
            {method && <p>验证方式：{method}</p>}
            {!item && (
              <button type="button" disabled={disabled || !!review} onClick={() => void create({ id, kind })}>
                {entry ? '重新关联验证事项' : '创建验证事项'}
              </button>
            )}
            {item && !item.available && <p>验证事项已不可用。</p>}
            {item?.available && (
              <>
                <p>{item.title}</p>
                <div className="pb-presets">
                  <button type="button" disabled={busy} onClick={() => onOpenWorkItem(item.id)}>
                    打开工作事项
                  </button>
                  {entry && !entry.result && review?.entry.workItemId !== item.id && (
                    <button type="button" disabled={disabled || !!review} onClick={() => void readConclusion(entry)}>
                      从已确认结论回填
                    </button>
                  )}
                </div>
              </>
            )}
            {entry?.result && (result ? <p>已回填事实痛点：{result.text}</p> : <p>事实痛点已移除。</p>)}
            <SmoothCollapse open={review?.entry.source.id === id}>
              {review && review.entry.source.id === id && (
                <fieldset className="pb-form" disabled={disabled}>
                  <p>选择构想和工作事项均已关联的 Raw，粘贴逐字引文。</p>
                  {!availableRaw.length && <p>请在构想背景和工作事项资料区关联同一份可用 Raw。</p>}
                  {review.candidates?.map(({ rawId, quote }, index) => (
                    <label key={index}>
                      <input
                        type="radio"
                        name={heading}
                        checked={review.rawId === rawId && review.quote === quote}
                        onChange={() => setReview({ ...review, rawId, quote })}
                      />
                      {availableRaw.find((raw) => raw.id === rawId)?.title} · {quote}
                    </label>
                  ))}
                  <label className="pb-field">
                    <span>已保存的已确认结论</span>
                    <textarea rows={3} value={review.conclusion} readOnly />
                  </label>
                  <label className="pb-field">
                    <span>回填内容（全文或逐字节选）</span>
                    <textarea
                      rows={3}
                      maxLength={4000}
                      value={review.text}
                      onChange={(event) => setReview({ ...review, text: event.target.value })}
                    />
                  </label>
                  <Select
                    label="依据 Raw"
                    value={review.rawId}
                    options={[
                      ['', '请选择已关联的 Raw'],
                      ...availableRaw.map((raw): [string, string] => [raw.id, raw.title || raw.id]),
                    ]}
                    onChange={(rawId) => setReview({ ...review, rawId })}
                  />
                  <Select
                    label="事实痛点严重程度"
                    value={review.severity}
                    options={severityOptions}
                    onChange={(value) => {
                      const option = severityOptions.find(([severity]) => severity === value);
                      if (option) setReview({ ...review, severity: option[0] });
                    }}
                  />
                  <label className="pb-field">
                    <span>Raw 原文引文</span>
                    <textarea
                      rows={3}
                      maxLength={500}
                      value={review.quote}
                      onChange={(event) => setReview({ ...review, quote: event.target.value })}
                    />
                  </label>
                  <div className="pb-presets">
                    <button
                      type="button"
                      className="primary-button"
                      disabled={!canConfirm}
                      onClick={() => void confirm(review)}
                    >
                      确认回填为事实痛点
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setReview(null);
                        setError('');
                        setConflict(false);
                      }}
                    >
                      取消回填
                    </button>
                  </div>
                </fieldset>
              )}
            </SmoothCollapse>
          </article>
        );
      })}
    </section>
  );
}
