import { SmoothCollapse } from '../../motion';
import { useId, useRef, useState } from 'react';
import { inspectSource } from '../../components/InspectorDrawer';
import {
  confirmVerification,
  createVerification,
  recordVerificationDecision,
  verificationQuotes,
} from '../../api/blueprint-verification';
import { ApiError } from '../../api/client';
import { getBlueprint } from '../../api/product-blueprints';
import { workItem } from '../../api/work-items';
import type {
  BlueprintDetail,
  BlueprintVerification,
  BlueprintVerificationSource,
  BlueprintVerificationDecisionInput,
  Pain,
} from '../../../services/product-blueprints/types';
import {
  verificationActionLabels,
  verificationEvidence,
  verificationVerdictLabels,
} from '../../../services/product-blueprints/verification';
import { Select } from './Fields';

type DecisionDraft = BlueprintVerificationDecisionInput;
const evidenceLabels = {
  pending: '尚未回填事实',
  valid: '依据有效',
  mismatch: '原文失配 · 需复核',
  unlinked: '来源已取消关联 · 需复核',
  redacted: '来源受限或不可用 · 内容与依据已隐去',
  missingFact: '原回填事实已移除',
};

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
  onOpenRaw,
}: {
  detail: BlueprintDetail;
  dirty: boolean;
  onBusyChange: (busy: boolean) => void;
  onDetailChange: (detail: BlueprintDetail) => void;
  onOpenWorkItem: (id: string) => void;
  onOpenRaw?: (id: string) => void;
}) {
  const { blueprint, sources, checks } = detail;
  const heading = useId();
  const [review, setReview] = useState<Review | null>(null);
  const [decisionDraft, setDecisionDraft] = useState<DecisionDraft | null>(null);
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
  const openRaw = (id: string, trigger: HTMLElement, quote?: string) => {
    if (!inspectSource({ kind: 'raw', id, quote }, trigger)) onOpenRaw?.(id);
  };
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
  const saveDecision = (input: DecisionDraft) =>
    run(async () => {
      onDetailChange(await recordVerificationDecision(blueprint.id, input));
      setDecisionDraft(null);
      setMessage('已记录验证判断与产品决策。');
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
              setDecisionDraft(null);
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
        const { fact, state } = entry ? verificationEvidence(blueprint, entry, checks) : { state: 'pending' as const };
        const decision = entry?.decision;
        const redacted = state === 'redacted';
        const quote = !redacted && fact?.evidence?.quote;
        const raw = sources.raw.find((row) => row.id === fact?.evidence?.rawId && row.available);
        const selectedRaw = availableRaw.find((row) => row.id === review?.rawId);
        const draft = decisionDraft?.source.id === id && !redacted ? decisionDraft : null;
        return (
          <article className="pb-card pb-verification-card" key={id}>
            <section>
              <h3>原假设</h3>
              <small>{kind === 'value' ? '价值假设' : '待验证痛点'}</small>
              <p>{question}</p>
              {method && <p>验证方式：{method}</p>}
            </section>
            <section>
              <h3>验证事项</h3>
              {!item && (
                <button
                  type="button"
                  disabled={disabled || !!review || !!decisionDraft}
                  onClick={() => void create({ id, kind })}
                >
                  {entry ? '重新关联验证事项' : '创建验证事项'}
                </button>
              )}
              {item && !item.available && <p>验证事项来源受限或不可用。</p>}
              {item?.available && !redacted && <p>{item.title}</p>}
              <div className="pb-presets">
                {item?.available && !redacted && (
                  <button type="button" disabled={busy} onClick={() => onOpenWorkItem(item.id)}>
                    打开工作事项
                  </button>
                )}
                {entry && !entry.result && review?.entry.source.id !== id && (
                  <button
                    type="button"
                    disabled={disabled || !!review || !!decisionDraft || redacted || !item?.available}
                    onClick={() => void readConclusion(entry)}
                  >
                    从已确认结论回填
                  </button>
                )}
              </div>
            </section>
            <section>
              <h3>已回填事实与引文</h3>
              <small className="pb-verification-status">{evidenceLabels[state]}</small>
              {fact && !redacted && (
                <>
                  <p>{fact.text}</p>
                  <small>严重程度：{severityOptions.find(([value]) => value === fact.severity)?.[1]}</small>
                  {quote && raw && (
                    <blockquote>
                      <button type="button" onClick={(event) => openRaw(raw.id, event.currentTarget, quote)}>
                        {raw.title} · {quote}
                      </button>
                    </blockquote>
                  )}
                </>
              )}
              <p>回填事实不会自动验证价值、关闭问题或变更周任务。</p>
            </section>
            <section>
              <h3>人工判断与产品决策</h3>
              {!entry && <p>请先创建验证事项。</p>}
              {entry && redacted && (
                <p>关联来源受限或不可用，内容已隐去，{decision ? '待复核。' : ''}禁止基于受限来源写入。</p>
              )}
              {entry && !redacted && (
                <>
                  {decision ? (
                    <>
                      <p>验证判断：{verificationVerdictLabels[decision.verdict]}</p>
                      {decision.scope && <p>适用范围：{decision.scope}</p>}
                      <p>
                        产品决策：{verificationActionLabels[decision.action]} — {decision.rationale}
                      </p>
                      {state !== 'valid' && state !== 'pending' && <p>依据已变化，建议复核决策。</p>}
                    </>
                  ) : entry.result ? (
                    <p>
                      <strong>待人工判断</strong>（未判断前原问题仍保留在 PRD 待确认）
                    </p>
                  ) : (
                    <p>尚未回填事实，可直接记录“证据不足”或先回填已确认结论。</p>
                  )}
                  {!draft && (
                    <button
                      type="button"
                      disabled={disabled || !!review || !!decisionDraft || !item?.available}
                      onClick={() =>
                        setDecisionDraft({
                          source: entry.source,
                          workItemId: entry.workItemId,
                          baseRevision: blueprint.revision,
                          verdict: state === 'valid' ? (decision?.verdict ?? 'supported') : 'insufficient',
                          action: decision?.action ?? 'defer',
                          scope: decision?.scope ?? '',
                          rationale: decision?.rationale ?? '',
                        })
                      }
                    >
                      {decision ? '更新验证决策' : '记录验证决策'}
                    </button>
                  )}
                </>
              )}
            </section>
            {draft && (
              <fieldset className="pb-form pb-verification-form" disabled={disabled}>
                {state !== 'valid' && <p>{evidenceLabels[state]}，当前仅可记录为证据不足。</p>}
                <label className="pb-field">
                  <span>验证判断</span>
                  <select
                    value={state === 'valid' ? draft.verdict : 'insufficient'}
                    onChange={(event) =>
                      setDecisionDraft({ ...draft, verdict: event.target.value as DecisionDraft['verdict'] })
                    }
                  >
                    {Object.entries(verificationVerdictLabels).map(([value, label]) => (
                      <option key={value} value={value} disabled={state !== 'valid' && value !== 'insufficient'}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="pb-field">
                  <span>
                    {draft.verdict === 'partial' && state === 'valid' ? '适用范围（部分支持建议填写）' : '适用范围'}
                  </span>
                  <input
                    maxLength={1000}
                    value={draft.scope}
                    placeholder={draft.verdict === 'partial' ? '例如：仅适用于华东高客流直营门店' : undefined}
                    onChange={(event) => setDecisionDraft({ ...draft, scope: event.target.value })}
                  />
                </label>
                <Select
                  label="产品决策"
                  value={draft.action}
                  options={Object.entries(verificationActionLabels)}
                  onChange={(action) => setDecisionDraft({ ...draft, action: action as DecisionDraft['action'] })}
                />
                <label className="pb-field">
                  <span>决策理由（必填）</span>
                  <textarea
                    required
                    rows={3}
                    maxLength={4000}
                    value={draft.rationale}
                    onChange={(event) => setDecisionDraft({ ...draft, rationale: event.target.value })}
                  />
                </label>
                <div className="pb-presets">
                  <button
                    type="button"
                    className="primary-button"
                    disabled={!draft.rationale.trim() || !item?.available}
                    onClick={() =>
                      void saveDecision({ ...draft, verdict: state === 'valid' ? draft.verdict : 'insufficient' })
                    }
                  >
                    保存验证决策
                  </button>
                  <button type="button" onClick={() => setDecisionDraft(null)}>
                    取消决策
                  </button>
                </div>
              </fieldset>
            )}
            {!redacted && (
              <SmoothCollapse open={review?.entry.source.id === id}>
                {review && review.entry.source.id === id && !redacted && (
                  <fieldset className="pb-form pb-verification-form" disabled={disabled}>
                    <p>选择构想和工作事项均已关联的 Raw，粘贴逐字引文。</p>
                    {!availableRaw.length && <p>请在构想背景和工作事项资料区关联同一份可用 Raw。</p>}
                    {!review.candidates.length && <p>未在关联原文中找到匹配候选句，请手动选择 Raw 并粘贴逐字引文。</p>}
                    {review.candidates
                      .filter(({ rawId }) => availableRaw.some((raw) => raw.id === rawId))
                      .map(({ rawId, quote }, index) => (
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
                    {selectedRaw && (
                      <button type="button" onClick={(event) => openRaw(selectedRaw.id, event.currentTarget)}>
                        查看已选 Raw 原文
                      </button>
                    )}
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
            )}
          </article>
        );
      })}
    </section>
  );
}
