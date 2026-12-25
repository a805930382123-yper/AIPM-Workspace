import { BlurSwap, isMotionDisabled, SmoothCollapse } from '../motion';
import { inspectSource } from './InspectorDrawer';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  answerCitation,
  askKnowledge,
  currentKnowledgeAnswer,
  knowledgeAnswer,
  saveKnowledgeAnswer,
  ApiError,
  type DisplayAnswerCitation,
  type Wiki,
} from '../api';
import type { KnowledgeAnswer, KnowledgeAnswerSummary } from '../../services/llm/knowledge-answers';
import type { AnswerCitation, QuestionPreview } from '../../services/wiki/question-input';
import { mediaEvidenceHref } from '../../services/raw/media-artifact';
import { answerText, answerSelection } from '../../services/wiki/question-display';
import { parseWikiAnswer } from './wiki-answer-display';
import { WikiFreshnessBadge, WikiReviewActions } from './WikiReview';
import {
  confirmWikiAnswerCitation,
  listKnowledgeAnswers,
  wikiQuestionResumeKey,
  wikiQuestionTrackedKey,
} from '../api/wiki';
import { useLlmAvailabilityState } from '../hooks/llmAvailability';
export type ExternalWikiQuestion = { id: number; question: string; autoSubmit?: boolean };
export type ExternalWikiAnswer = { id: number; answerId: string };

export type RawCitationTarget = {
  rawId: string;
  start: number;
  end: number;
  quote: string;
  bodySha256: string;
  pageNumber?: number;
};
const stages = {
  retrieving: '正在检索并读取知识页',
  answering: '正在依据已读资料生成回答',
  reading_raw: '正在补读必要原文',
  saving_draft: '正在生成维护草稿',
  completed: '回答完成',
  failed: '本次操作失败',
  insufficient: '没有足够依据',
};
const proseLabels: Partial<Record<KnowledgeAnswer['sections'][number]['kind'], string>> = {
  inference: '综合推断',
  insufficient: '依据不足',
  conflict: '分歧待核',
};
const interruptedStreamMessage = '回答流中断，可返回问答页查看已保存的进度。';
const sourceUnavailable = (error: unknown) => error instanceof ApiError && [403, 409].includes(error.status);
const citationUnavailable = (error: unknown) =>
  sourceUnavailable(error) || (error instanceof ApiError && error.status === 404);
const supportingRawCount = (value: KnowledgeAnswer) => new Set(value.supportingRawIds ?? value.independentRawIds).size;
const authorizedRawCount = (value: KnowledgeAnswer) =>
  new Set(value.authorizedRawIds ?? value.rawSnapshots.map((snapshot) => snapshot.id)).size;
const answering = (answer: KnowledgeAnswer | null) => answer?.status === 'running' || answer?.stage === 'saving_draft';
const usable = (answer: KnowledgeAnswer | null) =>
  answer && (answer.status === 'completed' || answer.status === 'partial') && answer.sections.length ? answer : null;

export function WikiQuestionPanel({
  onOpenWiki,
  onOpenRaw,
  onOpenDraft,
  active = true,
  reviewChange = 0,
  onReviewed,
  externalQuestion,
  externalAnswer,
  onExternalQuestionHandled,
  onExternalAnswerHandled,
}: {
  onOpenWiki: (id: string, citation?: AnswerCitation) => void;
  onOpenRaw: (id: string, target?: RawCitationTarget) => void;
  onOpenDraft: (id: string) => void;
  active?: boolean;
  reviewChange?: number;
  onReviewed?: (wiki: Wiki) => void;
  externalQuestion?: ExternalWikiQuestion | null;
  externalAnswer?: ExternalWikiAnswer | null;
  onExternalQuestionHandled?: (id: number) => void;
  onExternalAnswerHandled?: (id: number) => void;
}) {
  const { loading: availabilityLoading, disabled: modelDisabled } = useLlmAvailabilityState();
  const [question, setQuestion] = useState(''),
    [attempt, setAttempt] = useState<KnowledgeAnswer | null>(null),
    [busy, setBusy] = useState<'ask' | 'save' | ''>(''),
    [error, setError] = useState(''),
    [progressError, setProgressError] = useState(''),
    [notice, setNotice] = useState(''),
    [preview, setPreview] = useState<QuestionPreview | null>(null),
    [saveKey, setSaveKey] = useState('');
  const [expandedCitation, setExpandedCitation] = useState('');
  const [openTrace, setOpenTrace] = useState('');
  const [trackedRequestId, setTrackedRequestId] = useState(
    () => window.sessionStorage.getItem(wikiQuestionTrackedKey) ?? '',
  );
  const [waiting, setWaiting] = useState(Boolean(trackedRequestId));
  const [selectedHistoryId, selectHistory] = useState('');
  const [historyAnswer, setHistoryAnswer] = useState<KnowledgeAnswer | null>(null);
  const [historyError, setHistoryError] = useState('');
  const [summaries, setSummaries] = useState<KnowledgeAnswerSummary[]>([]);
  const [fallback, setFallback] = useState<KnowledgeAnswer | null>(null);
  const [readRevision, refreshRead] = useState(0);
  const [listRevision, refreshList] = useState(0);
  const [incoming, setIncoming] = useState<string[]>([]);
  const prose = useRef<HTMLDivElement>(null);
  const pollGeneration = useRef(0);
  const generation = useRef(0);
  const citationGeneration = useRef(0);
  const citationConnection = useRef<AbortController | null>(null);
  const typed = useRef(false);
  const denied = useRef(new Set<string>());
  const localOperation = useRef('');
  const prefilledQuestion = useRef<number | undefined>(undefined);
  const consumedQuestion = useRef<number | undefined>(undefined);
  const consumedAnswer = useRef<number | undefined>(undefined);
  const missingTracked = useRef(false);
  const connection = useRef<AbortController | null>(null);
  const inFlight = busy !== '' || waiting || answering(attempt);
  const currentAnswer =
    !answering(attempt) && attempt?.status !== 'failed' && attempt?.sections.length ? attempt : null;
  const answer = selectedHistoryId ? (historyAnswer ?? (historyError ? fallback : null)) : (currentAnswer ?? fallback);
  const readOnly = Boolean(selectedHistoryId || answer?.id !== attempt?.id);
  const cancelCitation = useCallback(() => {
    citationGeneration.current++;
    citationConnection.current?.abort();
    citationConnection.current = null;
  }, []);
  useLayoutEffect(() => cancelCitation, [active, answer?.id, cancelCitation]);
  const remember = (id: string) => {
    if (/^[a-f0-9-]{36}$/i.test(id)) window.sessionStorage.setItem(wikiQuestionTrackedKey, id);
    else window.sessionStorage.removeItem(wikiQuestionTrackedKey);
    setTrackedRequestId(id);
  };
  const hideRestricted = (id: string) => {
    if (id) denied.current.add(id);
    setHistoryAnswer((previous) => (previous?.id === id ? null : previous));
    setFallback((previous) => (previous?.id === id ? null : previous));
    setAttempt((previous) => (previous?.id === id ? null : previous));
    setSummaries((previous) => previous.filter((row) => row.id !== id));
    setPreview(null);
    setIncoming([]);
  };
  useEffect(
    () => () => {
      generation.current++;
      connection.current?.abort();
    },
    [],
  );
  useEffect(() => {
    if (!active) return;
    if (trackedRequestId && (inFlight || progressError === interruptedStreamMessage)) {
      window.sessionStorage.setItem(wikiQuestionResumeKey, 'ask');
    } else if (!selectedHistoryId && (attempt || progressError)) {
      window.sessionStorage.removeItem(wikiQuestionResumeKey);
    }
  }, [active, attempt, progressError, inFlight, selectedHistoryId, trackedRequestId]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const load = async (recheck: boolean) => {
      let identity: string | null = null;
      try {
        const { items, latestSuccessfulId } = await listKnowledgeAnswers(20, controller.signal);
        if (controller.signal.aborted) return;
        setSummaries(items.filter(({ id }) => !denied.current.has(id)));
        identity = latestSuccessfulId;
        const previous = identity ? await knowledgeAnswer(identity, controller.signal) : null;
        if (!controller.signal.aborted)
          setFallback(previous && !denied.current.has(previous.id) ? usable(previous) : null);
      } catch (error) {
        if (controller.signal.aborted) return;
        setFallback(null);
        if (identity && (sourceUnavailable(error) || (error instanceof ApiError && error.status === 404))) {
          hideRestricted(identity);
          // A source can be withdrawn between reading the summary and opening the answer.
          if (recheck) await load(false);
        } else if (!identity) setSummaries([]);
      }
    };
    void load(true);
    return () => controller.abort();
  }, [active, listRevision, reviewChange]);
  useEffect(() => {
    if (!active) return;
    const turn = ++pollGeneration.current;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (id: string) => {
      if (document.visibilityState !== 'hidden') timer = setTimeout(() => void load(id), 400);
    };
    const live = () => turn === pollGeneration.current && !controller.signal.aborted;
    let misses = 0;
    let readFailures = 0;
    const load = async (id: string) => {
      // Opening the stream does not confirm persistence. Use its sections until the POST settles.
      if (localOperation.current === 'ask' || document.visibilityState === 'hidden') return;
      try {
        const result = id ? await knowledgeAnswer(id, controller.signal) : await currentKnowledgeAnswer();
        if (!live() || localOperation.current === 'ask') return;
        readFailures = 0;
        if (!result) {
          setAttempt(null);
          setWaiting(false);
          return;
        }
        if (!id && missingTracked.current && !answering(result)) {
          setFallback((previous) => usable(result) ?? previous);
          setWaiting(false);
          return;
        }
        if (denied.current.has(result.id)) {
          setWaiting(false);
          return;
        }
        setAttempt(result);
        if (!typed.current) setQuestion(result.question);
        setWaiting(false);
        if (answering(result)) {
          missingTracked.current = false;
          setProgressError('');
          if (!id) remember(result.id);
          else schedule(id);
        } else if (localOperation.current) {
          schedule(id);
        } else {
          if (id) refreshList((value) => value + 1);
          if (result.status === 'failed')
            setProgressError(
              result.error?.code === 'ANSWER_INTERRUPTED'
                ? '回答因服务中断而停止，可明确重试。'
                : result.error?.message || '回答失败，可明确重试。',
            );
          else setProgressError('');
        }
      } catch (problem) {
        if (!live()) return;
        if (id && problem instanceof ApiError && problem.status === 404) {
          if (misses++ < 2 || localOperation.current) {
            schedule(id);
            return;
          }
          missingTracked.current = true;
          window.sessionStorage.removeItem(wikiQuestionTrackedKey);
          setTrackedRequestId('');
        }
        if (sourceUnavailable(problem) || (problem instanceof ApiError && problem.status === 404)) {
          hideRestricted(id);
          if (sourceUnavailable(problem)) refreshList((value) => value + 1);
          if (!id) {
            setAttempt(null);
            setPreview(null);
            setIncoming([]);
          }
          if (!typed.current) setQuestion('');
        }
        if (
          !sourceUnavailable(problem) &&
          id &&
          !(problem instanceof ApiError && problem.status === 404) &&
          readFailures++ < 2
        ) {
          schedule(id);
          return;
        }
        setAttempt((previous) => (answering(previous) ? null : previous));
        setWaiting(false);
        setProgressError(
          sourceUnavailable(problem)
            ? '问答来源受限或缺失，旧回答已清除。'
            : missingTracked.current
              ? '未找到本次问答记录，可重新提问。'
              : '无法读取本次问答进度。',
        );
      }
    };
    const visible = () => {
      clearTimeout(timer);
      if (document.visibilityState !== 'hidden') void load(trackedRequestId);
    };
    document.addEventListener('visibilitychange', visible);
    visible();
    return () => {
      document.removeEventListener('visibilitychange', visible);
      controller.abort();
      clearTimeout(timer);
    };
  }, [active, trackedRequestId, reviewChange, readRevision]);
  useEffect(() => {
    if (!selectedHistoryId) return;
    setHistoryAnswer(null);
    if (!active) return;
    const controller = new AbortController();
    void knowledgeAnswer(selectedHistoryId, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setHistoryAnswer(denied.current.has(result.id) ? null : result);
        setHistoryError(denied.current.has(result.id) ? '历史问答来源受限或缺失。' : '');
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setHistoryAnswer(null);
        const unavailable = sourceUnavailable(e) || (e instanceof ApiError && e.status === 404);
        if (unavailable) {
          hideRestricted(selectedHistoryId);
          refreshList((value) => value + 1);
        }
        setHistoryError(unavailable ? '历史问答来源受限或缺失。' : '无法读取这条历史问答。');
      });
    return () => controller.abort();
  }, [active, selectedHistoryId, reviewChange]);
  const showHistory = (id: string) => {
    cancelCitation();
    setHistoryAnswer(null);
    setHistoryError('');
    setExpandedCitation('');
    setPreview(null);
    setError('');
    selectHistory(id);
  };
  const ask = async (retry = false, input = question) => {
    const text = input.trim();
    if (!text || modelDisabled || localOperation.current || inFlight) return;
    const id = retry && attempt ? attempt.id : crypto.randomUUID();
    const turn = ++generation.current;
    denied.current.delete(id);
    missingTracked.current = false;
    const controller = new AbortController();
    connection.current = controller;
    localOperation.current = 'ask';
    if (active) window.sessionStorage.setItem(wikiQuestionResumeKey, 'ask');
    remember(id);
    setWaiting(true);
    showHistory('');
    setIncoming([]);
    setOpenTrace('');
    setBusy('ask');
    setAttempt(null);
    setError('');
    setProgressError('');
    setNotice('');
    try {
      const result = await askKnowledge(
        { requestId: id, question: text, retry },
        (part) => {
          if (turn === generation.current && !denied.current.has(id)) setIncoming((previous) => [...previous, part]);
        },
        controller.signal,
      );
      if (turn !== generation.current) return;
      if (!denied.current.has(id)) setAttempt(result);
      refreshRead((value) => value + 1);
    } catch {
      if (turn === generation.current && !denied.current.has(id)) setProgressError(interruptedStreamMessage);
    } finally {
      if (turn === generation.current) {
        localOperation.current = '';
        connection.current = null;
        setBusy('');
        setWaiting(false);
      }
    }
  };
  const finishExternalQuestion = (id: number) => {
    consumedQuestion.current = id;
    onExternalQuestionHandled?.(id);
  };
  useEffect(() => {
    if (!externalQuestion || consumedQuestion.current === externalQuestion.id) return;
    const { id, question: incomingQuestion, autoSubmit } = externalQuestion;
    if (!active) {
      if (prefilledQuestion.current === id) finishExternalQuestion(id);
      return;
    }
    let current = true;
    queueMicrotask(() => {
      if (!current || consumedQuestion.current === id) return;
      if (prefilledQuestion.current !== id) {
        prefilledQuestion.current = id;
        typed.current = true;
        setQuestion(incomingQuestion);
      }
      if (autoSubmit) {
        if (availabilityLoading) return;
        if (!modelDisabled) {
          if (inFlight || localOperation.current) return;
          void ask(false, incomingQuestion);
        }
      }
      finishExternalQuestion(id);
    });
    return () => {
      current = false;
    };
  }, [active, ask, availabilityLoading, externalQuestion, finishExternalQuestion, inFlight, modelDisabled]);
  useEffect(() => {
    if (!active || !externalAnswer || consumedAnswer.current === externalAnswer.id) return;
    consumedAnswer.current = externalAnswer.id;
    showHistory(externalAnswer.answerId);
    onExternalAnswerHandled?.(externalAnswer.id);
  }, [active, externalAnswer, onExternalAnswerHandled]);
  const openPreview = (whole: boolean) => {
    if (!answer || readOnly || inFlight) return;
    setError('');
    let text = answerText(answer.sections);
    if (!whole) {
      const selected = window.getSelection();
      if (
        !selected?.rangeCount ||
        !prose.current?.contains(selected.anchorNode) ||
        !prose.current.contains(selected.focusNode) ||
        !selected.toString().trim()
      ) {
        setError('请先在本次回答正文中选择需要保存的文字。');
        return;
      }
      const fragment = document.createElement('div');
      fragment.append(selected.getRangeAt(0).cloneContents());
      fragment.querySelectorAll('[data-answer-citations]').forEach((node) => node.remove());
      text = fragment.textContent ?? '';
      if (!text.trim()) {
        setError('请选择回答正文，引用按钮不作为保存文字。');
        return;
      }
    }
    const selected = answerSelection(answer.sections, text);
    setPreview({
      title: '问答整理：' + answer.question.slice(0, 60),
      conclusion: selected.sections
        .filter((s) => s.kind === 'fact' || s.kind === 'conflict')
        .map((s) => s.text)
        .join('\n'),
      inferences: selected.sections
        .filter((s) => s.kind === 'inference' || s.kind === 'advice')
        .map((s) => s.text)
        .join('\n'),
      tags: [],
      selectedText: text,
      selectedSectionIds: selected.sectionIds,
      citationIds: selected.citationIds,
    });
    setSaveKey(crypto.randomUUID());
    setNotice('');
  };
  const edit = (patch: Partial<QuestionPreview>) => {
    setPreview((current) => (current ? { ...current, ...patch } : null));
    setSaveKey(crypto.randomUUID());
  };
  const save = async () => {
    if (!answer || !preview || readOnly || inFlight || localOperation.current) return;
    const turn = ++generation.current;
    localOperation.current = 'save';
    remember(answer.id);
    setBusy('save');
    setError('');
    refreshRead((value) => value + 1);
    try {
      const result = await saveKnowledgeAnswer(answer.id, { key: saveKey, resultRevision: answer.revision, preview });
      if (turn !== generation.current) return;
      setAttempt(result.answer);
      setNotice(
        result.status === 'no_change'
          ? '没有实质新增：' + result.reason
          : result.status === 'existing_draft'
            ? '此回答已有维护草稿，请打开对应草稿继续处理。'
            : '维护草稿已生成，正式知识尚未改变。',
      );
      setPreview(null);
    } catch (e) {
      if (turn !== generation.current) return;
      if (
        e instanceof ApiError &&
        (e.status === 403 || ['MEETING_SOURCE_RESTRICTED', 'KNOWLEDGE_SOURCE_MISSING'].includes(e.code))
      )
        hideRestricted(answer.id);
      setError(e instanceof Error ? e.message : '草稿生成失败，编辑预览已保留，可明确重试。');
    } finally {
      if (turn === generation.current) {
        localOperation.current = '';
        setBusy('');
        refreshRead((value) => value + 1);
      }
    }
  };
  const openCitation = async (id: string, trigger?: HTMLElement) => {
    if (!answer || !active) return;
    cancelCitation();
    const turn = citationGeneration.current;
    const controller = new AbortController();
    citationConnection.current = controller;
    const live = () => turn === citationGeneration.current && !controller.signal.aborted;
    setError('');
    try {
      const ref = await answerCitation(answer.id, id, controller.signal);
      if (!live()) return;
      if (!trigger && ref.kind !== 'raw') return;
      if (trigger && inspectSource({ kind: ref.kind, id: ref.recordId, quote: ref.quote, start: ref.start }, trigger))
        return;
      if (ref.kind === 'wiki')
        onOpenWiki(
          ref.recordId,
          ref.reviewRevision === undefined ? undefined : { ...ref, revision: ref.reviewRevision },
        );
      else
        onOpenRaw(ref.recordId, {
          rawId: ref.recordId,
          start: ref.start,
          end: ref.end,
          quote: ref.quote,
          bodySha256: ref.bodySha256,
          ...(ref.pageNumber !== undefined ? { pageNumber: ref.pageNumber } : {}),
        });
    } catch (e) {
      if (!live()) return;
      if (citationUnavailable(e)) {
        hideRestricted(answer.id);
        refreshList((value) => value + 1);
      }
      setError(e instanceof Error ? e.message : '引用当前不可访问，请重新核验。');
    } finally {
      if (live()) citationConnection.current = null;
    }
  };
  const refreshCitationReview = async (id: string, citationId: string) => {
    const turn = generation.current;
    const current = await knowledgeAnswer(id).catch(() => null);
    if (turn !== generation.current) return;
    if (!current) hideRestricted(id);
    else if (selectedHistoryId === id) setHistoryAnswer(current);
    else if (attempt?.id === id) setAttempt(current);
    else if (fallback?.id === id) setFallback(usable(current));
    if (!current) setError('这份回答的依据已不存在或当前无法访问。');
    else if (
      !(current.citations as DisplayAnswerCitation[]).find((citation) => citation.id === citationId)?.reviewRevision
    )
      setError('这条引用的依据已变化，请重新提问核验。');
  };
  const latest = answer?.saves[answer.saves.length - 1];
  const trace = selectedHistoryId ? historyAnswer : attempt;
  const completed = !inFlight && trace?.status === 'completed';
  const traceOpen = !!trace && openTrace === trace.id;
  const saveStatus =
    latest?.status === 'committed'
      ? '正式知识已更新'
      : answer?.draftId
        ? '维护草稿已生成'
        : latest?.status === 'no_change'
          ? '没有实质新增'
          : '';
  const submitDisabled = inFlight || !question.trim() || !!modelDisabled;
  const status =
    busy === 'save' || attempt?.stage === 'saving_draft'
      ? stages.saving_draft
      : inFlight
        ? attempt?.status === 'running' && attempt.stage
          ? stages[attempt.stage]
          : '正在检索候选知识页并读取必要原文，正在生成回答…'
        : trace?.status === 'failed'
          ? trace.error?.code === 'ANSWER_INTERRUPTED'
            ? '服务中断，可明确重试'
            : '回答失败，可明确重试'
          : trace?.status === 'partial'
            ? '部分回答，仍有依据缺口'
            : trace?.status === 'insufficient'
              ? '依据不足'
              : completed
                ? '回答完成'
                : '';
  const groups = answer ? parseWikiAnswer(answer.sections) : [];
  const citationLinks = (ids: string[]) =>
    answer &&
    ids.length > 0 && (
      <span className="answer-inline-citations" data-answer-citations="true">
        {ids.map((id) => {
          const index = answer.citations.findIndex((c) => c.id === id);
          return index >= 0 ? (
            <a
              key={id}
              onClick={(event) => {
                event.preventDefault();
                setExpandedCitation(answer.id + '/' + id);
                const target = document.getElementById('answer-citation-' + index);
                target?.scrollIntoView({ behavior: isMotionDisabled() ? 'auto' : 'smooth', block: 'nearest' });
                target?.focus({ preventScroll: true });
              }}
              href={'#answer-citation-' + index}
              aria-label={'查看引用依据 ' + (index + 1)}
            >
              [{index + 1}]
            </a>
          ) : null;
        })}
      </span>
    );
  return (
    <section className="panel wiki-question" aria-label="向知识库提问" aria-busy={inFlight}>
      <div className="panel-heading">
        <div>
          <h2>向知识库提问</h2>
          <p>可直接基于已导入的 Raw 原文与 Wiki 知识页提问。回答可选择整理成草稿，正式写入仍需审核。</p>
        </div>
      </div>
      <div className="wiki-question-body">
        <form
          className="wiki-question-prompt"
          onSubmit={(e) => {
            e.preventDefault();
            if (!submitDisabled) void ask();
          }}
        >
          <textarea
            aria-label="知识库问题"
            rows={3}
            maxLength={8000}
            value={question}
            onChange={(e) => {
              if (externalQuestion?.autoSubmit && consumedQuestion.current !== externalQuestion.id) {
                finishExternalQuestion(externalQuestion.id);
              }
              typed.current = true;
              setQuestion(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!e.repeat && !submitDisabled) e.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder="例如：已导入资料中的核心口径、金额或关键结论是什么？"
          />
          <div className="wiki-question-prompt-action">
            <button
              type="submit"
              className="primary-button"
              aria-keyshortcuts="Control+Enter Meta+Enter"
              disabled={submitDisabled}
            >
              {busy === 'ask' && <span className="answer-spinner" aria-hidden="true" />}
              {busy === 'ask' ? '提问中' : '提问'}
            </button>
          </div>
        </form>
        {modelDisabled && (
          <p className="field-help" role="status">
            原文已建立本地检索索引，可进行关键词查找；配置问答模型后可生成综合回答。{modelDisabled}
            {!availabilityLoading && '模型恢复可用后，可以手动提交上方问题。'}
          </p>
        )}
        {!inFlight && !answer && !error && !progressError && summaries.length === 0 && (
          <p className="field-help">尚未有问答记录。无需先有 Wiki，已导入并完成本地索引的 Raw 原文即可直接提问。</p>
        )}
        {summaries.length > 0 && (
          <details>
            <summary>最近问答记录</summary>
            <ul>
              {summaries.map((row) => (
                <li key={row.id}>
                  <button
                    type="button"
                    className="text-button"
                    aria-pressed={selectedHistoryId === row.id}
                    onClick={() => {
                      if (selectedHistoryId !== row.id) showHistory(row.id);
                    }}
                  >
                    {row.question}
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
        {selectedHistoryId && (
          <button className="text-button" onClick={() => showHistory('')}>
            {inFlight ? '回到当前进行中的问答' : '回到当前问答'}
          </button>
        )}
        {historyError && <p role="alert">{historyError}</p>}
        {status && (
          <div className="answer-status-bar">
            <div className="answer-status-summary" role="status">
              {busy === 'ask' && <span className="answer-spinner" aria-hidden="true" />}
              {completed && (
                <span className="answer-status-check" aria-hidden="true">
                  ✓
                </span>
              )}
              <BlurSwap swapKey={status}>
                <strong>{status}</strong>
              </BlurSwap>
              {!inFlight && trace && <span className="answer-status-badge">模型调用 {trace.attempts} 次</span>}
              {completed && trace && (
                <span className="answer-status-badge">
                  底层 Raw {supportingRawCount(trace)} 份 · 人工知识页 {trace.manualWikiIds.length} 个
                  <span
                    className="answer-status-help"
                    tabIndex={0}
                    aria-label="同一Raw的多个页面不计为独立多源"
                    title="同一Raw的多个页面不计为独立多源"
                  >
                    ?
                  </span>
                </span>
              )}
              {completed && saveStatus && <span className="answer-status-badge">{saveStatus}</span>}
            </div>
            {!inFlight && trace && (
              <button
                type="button"
                className="text-button answer-trace-toggle"
                aria-expanded={traceOpen}
                aria-controls={traceOpen ? 'answer-reading-trace' : undefined}
                onClick={() => setOpenTrace(traceOpen ? '' : trace.id)}
              >
                本次实际读取与依据范围{' '}
                <span>
                  （候选 Wiki {trace.candidateWikiIds.length} 页 · 实读 Wiki {trace.readWiki.length} 页 · 实读 Raw{' '}
                  {trace.readRaw.length} 段）
                </span>{' '}
                <span aria-hidden="true">{traceOpen ? '▴' : '▾'}</span>
              </button>
            )}
          </div>
        )}
        <SmoothCollapse open={!inFlight && traceOpen}>
          {trace && (
            <div id="answer-reading-trace" className="answer-reading-trace">
              <p>
                实引 Wiki {trace.usedWikiIds.length} 页 · 实引 Raw {trace.usedRawIds.length} 份
              </p>
              <p>
                实际支持底层 Raw {supportingRawCount(trace)} 份 · 本次鉴权读取根 Raw {authorizedRawCount(trace)} 份 ·
                人工知识页 {trace.manualWikiIds.length} 个
              </p>
              {trace.readWiki.length > 0 && (
                <div>
                  <h4>已读 Wiki</h4>
                  <ul>
                    {trace.readWiki.map((p) => (
                      <li key={p.id}>
                        {p.title} · v{p.revision}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {trace.readRaw.length > 0 && (
                <div>
                  <h4>已读 Raw 原文</h4>
                  <ul>
                    {trace.readRaw.map((r, index) => {
                      const firstImage = r.images?.[0];
                      const key = firstImage
                        ? `${r.rawId}-img-${firstImage.mediaId}-${firstImage.start}-${firstImage.end}-${index}`
                        : `${r.rawId}-${r.start}-${r.end}-${r.pageNumber ?? 'body'}-${index}`;
                      return (
                        <li key={key}>
                          {r.title}
                          {r.pageNumber !== undefined ? ` · 第 ${r.pageNumber} 页` : ''}
                          {firstImage
                            ? ` · 来源图片 ${firstImage.imageIndex} [${firstImage.start}, ${firstImage.end})，${firstImage.quote.length}字符`
                            : ` · 原文片段[${r.start}, ${r.end})，${r.quote.length}字符`}
                          ；必要性：{r.reason}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          )}
        </SmoothCollapse>
        {attempt?.status === 'failed' && question.trim() === attempt.question && (
          <div>
            <button
              className="secondary-button"
              disabled={inFlight || !!modelDisabled}
              title={modelDisabled}
              onClick={() => void ask(true)}
            >
              明确重试本次问题
            </button>
          </div>
        )}
        {(error || progressError) && (
          <div className="form-error" role="alert">
            {error || progressError}
          </div>
        )}
        {notice && (
          <p className="notice-success" role="status">
            {notice}
          </p>
        )}
        {busy === 'ask' && incoming.length > 0 && (
          <section aria-label="正在生成的回答">
            <h3>回答草稿 · 引用核对中</h3>
            {incoming.map((text, i) => (
              <p key={i}>{text}</p>
            ))}
          </section>
        )}
        {answer && (
          <BlurSwap block swapKey={answer.id}>
            <section className="answer-result" aria-label="回答">
              <header className="answer-toolbar">
                <h3>{selectedHistoryId && historyAnswer ? '历史问答 · 只读' : readOnly ? '最近成功答案' : '回答'}</h3>
                <div className="heading-actions">
                  <button
                    className="secondary-button answer-save-all"
                    disabled={inFlight || readOnly || !answer.citations.length || answer.status === 'insufficient'}
                    onClick={() => openPreview(true)}
                  >
                    保存全部预览
                  </button>
                  <button
                    className="secondary-button"
                    disabled={inFlight || readOnly || !answer.citations.length || answer.status === 'insufficient'}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => openPreview(false)}
                  >
                    保存选段预览
                  </button>
                  {answer.draftId && (
                    <button
                      className="primary-button"
                      disabled={inFlight || readOnly}
                      onClick={() => onOpenDraft(answer.draftId!)}
                    >
                      查看对应草稿
                    </button>
                  )}
                </div>
              </header>
              <div ref={prose} className="knowledge-answer-prose answer-prose" tabIndex={0}>
                {groups.map((group, index) => (
                  <div key={index} className={'answer-group answer-group-' + group.layout}>
                    {group.layout === 'fact' && (
                      <h4 data-answer-citations="true">
                        <span aria-hidden="true">📄</span> 来源事实
                      </h4>
                    )}
                    {group.kind === 'advice' && groups[index - 1]?.kind !== 'advice' && (
                      <div className="answer-advice-heading" data-answer-citations="true">
                        <h4>
                          <span aria-hidden="true">💡</span> 延伸经营建议
                        </h4>
                        {!!group.publicCitationIds?.length && (
                          <span className="answer-public-citations">
                            公共依据{citationLinks(group.publicCitationIds)}
                          </span>
                        )}
                      </div>
                    )}
                    {group.layout === 'prose' && <h4 data-answer-citations="true">{proseLabels[group.kind]}</h4>}
                    <div className={group.layout === 'advice-card' ? 'answer-advice-grid' : undefined}>
                      {group.paragraphs.map(({ sectionId, before, text, advice, citationIds }, paragraphIndex) => (
                        <Fragment key={paragraphIndex}>
                          <span hidden>{before}</span>
                          {advice ? (
                            <article className="answer-advice-card" data-answer-section={sectionId}>
                              <header>
                                <span className="answer-advice-index" data-answer-citations="true">
                                  {advice.index.padStart(2, '0')}
                                </span>
                                <h5>
                                  <span hidden>{advice.lead}</span>
                                  {advice.title}
                                  <span hidden>{advice.colon}</span>
                                </h5>
                                {citationLinks(citationIds)}
                              </header>
                              <p>
                                <span className="answer-advice-label" data-answer-citations="true">
                                  场景含义
                                </span>
                                <span>{advice.meaning}</span>
                              </p>
                              {advice.action && (
                                <p>
                                  <span className="answer-advice-label" data-answer-citations="true">
                                    营销动作
                                  </span>
                                  <span>{advice.action}</span>
                                </p>
                              )}
                            </article>
                          ) : (
                            <p className="answer-paragraph" data-answer-section={sectionId}>
                              {text}
                              {citationLinks(citationIds)}
                            </p>
                          )}
                        </Fragment>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              {latest?.status === 'committed' && (
                <p>
                  已正式更新的知识页：
                  {latest.wikiIds?.map((id) => (
                    <button key={id} className="text-button" onClick={() => onOpenWiki(id)}>
                      打开知识页
                    </button>
                  ))}
                </p>
              )}
            </section>
            <section className="answer-evidence" aria-label="引用依据">
              <h3>引用依据</h3>
              {answer.citations.length ? (
                <ol className="answer-citations">
                  {(answer.citations as DisplayAnswerCitation[]).map((c, index) => (
                    <li key={c.id} id={'answer-citation-' + index} tabIndex={-1}>
                      <div className="answer-citation-heading">
                        <span className="answer-citation-number">[{index + 1}]</span>
                        <span className={'answer-source-tag answer-source-' + c.kind}>
                          {c.media
                            ? `来源图片 ${c.media.imageIndex}`
                            : c.kind === 'raw'
                              ? c.pageNumber !== undefined
                                ? `PDF · 第 ${c.pageNumber} 页`
                                : 'Raw 原文'
                              : 'Wiki 知识页'}
                        </span>
                        {c.freshness && <WikiFreshnessBadge freshness={c.freshness} />}
                        {c.media ? (
                          <a
                            className="text-button"
                            href={mediaEvidenceHref(c.recordId, c.media)}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {c.title} · 图片解析 [{c.start}, {c.end})
                          </a>
                        ) : (
                          <button
                            type="button"
                            className="text-button"
                            onClick={(event) => void openCitation(c.id, event.currentTarget)}
                          >
                            {c.title}
                            {c.revision
                              ? ' · v' + c.revision
                              : c.pageNumber !== undefined
                                ? ` · 第 ${c.pageNumber} 页 · 原文[${c.start}, ${c.end})`
                                : ` · 原文[${c.start}, ${c.end})`}
                          </button>
                        )}
                      </div>
                      {(c.quote || (c.kind === 'raw' && !c.media)) && (
                        <div className="answer-citation-actions">
                          {c.quote && (
                            <button
                              type="button"
                              className="text-button"
                              aria-expanded={expandedCitation === answer.id + '/' + c.id}
                              onClick={() =>
                                setExpandedCitation(
                                  expandedCitation === answer.id + '/' + c.id ? '' : answer.id + '/' + c.id,
                                )
                              }
                            >
                              逐字引文
                            </button>
                          )}
                          {c.kind === 'raw' && !c.media && (
                            <button type="button" className="text-button" onClick={() => void openCitation(c.id)}>
                              打开原文
                            </button>
                          )}
                        </div>
                      )}
                      {c.quote && (
                        <SmoothCollapse open={expandedCitation === answer.id + '/' + c.id}>
                          <blockquote>{c.quote}</blockquote>
                        </SmoothCollapse>
                      )}
                      {c.kind === 'wiki' &&
                        c.freshness &&
                        c.reviewRevision !== undefined &&
                        !readOnly &&
                        onReviewed && (
                          <WikiReviewActions
                            id={c.recordId}
                            revision={c.reviewRevision}
                            cycleDays={c.freshness.cycleDays}
                            onConfirm={(revision) => confirmWikiAnswerCitation(answer.id, c.id, revision)}
                            onUpdated={onReviewed}
                            onOutdated={() => refreshCitationReview(answer.id, c.id)}
                          />
                        )}
                    </li>
                  ))}
                </ol>
              ) : (
                <p>本次没有可引用的资料。</p>
              )}
              <p className="answer-verification">
                <span aria-hidden="true">ℹ️</span>
                引用身份、版本和原句对应关系经程序核对；回答是否被原文语义支持，仍需你核验。
              </p>
            </section>
          </BlurSwap>
        )}
        {preview && answer && !readOnly && (
          <section className="answer-save-preview" aria-label="问答保存预览">
            <h3>保存预览</h3>
            <p>只有明确生成草稿才保存本次整理；不会创建Raw或问答Source。</p>
            <details>
              <summary>实际选择的回答原文</summary>
              <pre className="knowledge-answer-prose">{preview.selectedText}</pre>
            </details>
            <label className="field">
              建议主题
              <input
                value={preview.title}
                maxLength={300}
                disabled={inFlight}
                onChange={(e) => edit({ title: e.target.value })}
              />
            </label>
            <label className="field">
              结论 / 整理
              <textarea
                aria-label="保存结论"
                rows={5}
                maxLength={12000}
                value={preview.conclusion}
                disabled={inFlight}
                onChange={(e) => edit({ conclusion: e.target.value })}
              />
            </label>
            <label className="field">
              推断 / 建议（保持待核标签）
              <textarea
                aria-label="保存推断"
                rows={3}
                maxLength={12000}
                value={preview.inferences}
                disabled={inFlight}
                onChange={(e) => edit({ inferences: e.target.value })}
              />
            </label>
            <label className="field">
              标签（逗号分隔）
              <input
                value={preview.tags.join('，')}
                disabled={inFlight}
                onChange={(e) =>
                  edit({
                    tags: e.target.value
                      .split(/[，,、]/u)
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                }
              />
            </label>
            <label className="field">
              建议目标
              <select
                aria-label="保存建议目标"
                disabled={inFlight}
                value={preview.targetWikiId ?? ''}
                onChange={(e) =>
                  edit({
                    targetWikiId: e.target.value || undefined,
                    ...(e.target.value ? { title: answer.readWiki.find((p) => p.id === e.target.value)!.title } : {}),
                  })
                }
              >
                <option value="">由维护提议判断新建或更新</option>
                {answer.readWiki.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} · 重新读取后判断
                  </option>
                ))}
              </select>
            </label>
            <p>
              保留依据：{preview.citationIds.map((id) => answer.citations.find((c) => c.id === id)?.title).join('、')}
            </p>
            <div className="heading-actions">
              <button className="secondary-button" disabled={inFlight} onClick={() => setPreview(null)}>
                取消预览
              </button>
              <button
                className="primary-button"
                disabled={inFlight || !preview.title.trim() || !!modelDisabled}
                title={modelDisabled}
                onClick={() => void save()}
              >
                生成维护草稿
              </button>
            </div>
          </section>
        )}
      </div>
    </section>
  );
}
