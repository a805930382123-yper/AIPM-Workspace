import { useEffect, useRef, useState } from 'react';
import type { LearningMapStep, LearningResumeTarget, LearningStepId } from '../../../services/wiki/learning-map';
import type { WikiLearningPathState } from './useWikiLearningMap';
import { LEARNING_STEP_LABELS } from './wikiShared';

function resumeLabel(target: LearningResumeTarget): string {
  const stepTitle = LEARNING_STEP_LABELS[target.stepId] ?? target.stepId;
  if (target.reason === 'last_read') return `继续上次阅读 · ${stepTitle}：${target.title}`;
  if (target.reason === 'next_unlearned') return `继续学习（下一篇未学）· ${stepTitle}：${target.title}`;
  return `已学完 · 回顾：${stepTitle}：${target.title}`;
}

function stepStatusLabel(step: LearningMapStep): string {
  if (step.hasGap) return '待补充缺口';
  if (step.completed) return '已学完';
  if (step.learnedCount > 0) return `已学 ${step.learnedCount}/${step.totalCount}`;
  return `待学习 · ${step.totalCount} 篇`;
}

export function WikiLearningPath({
  learning,
  stockoutHint,
  onClearStockoutHint,
  onOpenItem,
  onCompareMetric,
  onCreateForStep,
  onGenerateFromRaw,
}: {
  learning: WikiLearningPathState;
  stockoutHint: string;
  onClearStockoutHint: () => void;
  onOpenItem: (stepId: LearningStepId, wikiId: string) => void;
  onCompareMetric?: (item: { id: string; title: string }) => void;
  onCreateForStep: (stepId: LearningStepId) => void;
  onGenerateFromRaw: () => void;
}) {
  const {
    map,
    loading,
    error,
    setError,
    conflictNotice,
    setConflictNotice,
    feedback,
    setFeedback,
    pendingIds,
    expanded,
    setExpanded,
    focusedStep,
    focusNonce,
    focusStep,
    refresh,
    setLearned,
  } = learning;
  const [expandedSteps, setExpandedSteps] = useState<Partial<Record<LearningStepId, boolean>>>({});
  const stepRefs = useRef<Partial<Record<LearningStepId, HTMLElement | null>>>({});

  useEffect(() => {
    if (!expanded || !focusedStep) return;
    const node = stepRefs.current[focusedStep];
    node?.scrollIntoView?.({ block: 'nearest' });
    node?.focus?.({ preventScroll: true });
  }, [expanded, focusedStep, focusNonce]);

  const toggleStepMore = (stepId: LearningStepId) => {
    setExpandedSteps((prev) => ({ ...prev, [stepId]: !prev[stepId] }));
  };

  return (
    <section className="panel wiki-learning-path" aria-label="示范学习路径">
      <div className="learning-path-header">
        <div className="learning-path-heading">
          <div className="learning-path-title-row">
            <h2>示范学习路径：渠道 → 门店 → 动销指标 → 缺货案例</h2>
            <span className="learning-path-subtitle">学习地图 · 示范路径</span>
          </div>
          <p className="learning-path-desc">
            按渠道、门店、指标及非指标类缺货案例自动聚合；学习状态单独保存，不影响 Wiki 正文与审核状态
          </p>
        </div>
        <div className="learning-path-actions">
          {map && (
            <span className="learning-path-summary" data-learning-summary>
              已完成 {map.summary.completedSteps} / {map.summary.totalSteps} 步 · 已学 {map.summary.learnedCount} /{' '}
              {map.summary.totalVisibleCount} 篇
            </span>
          )}
          <button
            type="button"
            className="secondary-button"
            aria-expanded={expanded}
            aria-controls="wiki-learning-path-grid"
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? '收起路径' : '展开路径'}
          </button>
        </div>
      </div>

      {map && (
        <div className="learning-path-bar">
          <div className="learning-step-capsules" role="group" aria-label="学习路径步骤">
            {map.steps.map((step, index) => (
              <button
                type="button"
                key={step.id}
                className={`learning-step-capsule ${step.completed ? 'completed' : step.hasGap ? 'gap' : 'active'} ${focusedStep === step.id && expanded ? 'focused' : ''}`}
                data-learning-capsule={step.id}
                onClick={() => focusStep(step.id)}
              >
                <span className="learning-capsule-index">{index + 1}</span>
                <span>{step.title}</span>
                <small>{stepStatusLabel(step)}</small>
              </button>
            ))}
          </div>
          {map.resumeTarget ? (
            <button
              type="button"
              className="primary-button learning-resume-button"
              onClick={() => onOpenItem(map.resumeTarget!.stepId, map.resumeTarget!.wikiId)}
            >
              {resumeLabel(map.resumeTarget)}
            </button>
          ) : (
            <span className="learning-empty-hint" role="status">
              当前路径尚无可读材料，可按步骤补充第一篇 Wiki
            </span>
          )}
        </div>
      )}

      {loading && !map && (
        <p className="learning-path-status" role="status">
          正在读取示范学习路径…
        </p>
      )}
      {error && (
        <div className="wiki-message error-message learning-path-notice" role="alert">
          <span>{error}</span>
          <div className="learning-notice-actions">
            <button type="button" className="text-button" onClick={() => void refresh()}>
              重试
            </button>
            <button type="button" className="text-button" onClick={() => setError('')}>
              关闭
            </button>
          </div>
        </div>
      )}
      {conflictNotice && (
        <div className="wiki-message learning-path-notice" role="status">
          <span>{conflictNotice}</span>
          <button type="button" className="text-button" onClick={() => setConflictNotice('')}>
            关闭
          </button>
        </div>
      )}
      {stockoutHint && (
        <div className="wiki-message learning-path-notice" role="status" data-stockout-hint>
          <span>{stockoutHint}</span>
          <button type="button" className="text-button" onClick={onClearStockoutHint}>
            关闭
          </button>
        </div>
      )}
      {feedback && (
        <div className="wiki-message success-message learning-path-notice" role="status">
          <span>{feedback}</span>
          <button type="button" className="text-button" onClick={() => setFeedback('')}>
            关闭
          </button>
        </div>
      )}

      {expanded && map && (
        <div className="learning-path-grid" id="wiki-learning-path-grid">
          {map.steps.map((step, index) => {
            const showAll = Boolean(expandedSteps[step.id]);
            const visibleItems = showAll ? step.items : step.items.slice(0, 3);
            const hiddenCount = Math.max(0, step.items.length - 3);
            return (
              <article
                key={step.id}
                ref={(node) => {
                  stepRefs.current[step.id] = node;
                }}
                tabIndex={-1}
                className={`learning-step-card ${step.completed ? 'completed' : step.hasGap ? 'gap' : ''} ${focusedStep === step.id ? 'focused' : ''}`}
                data-learning-step={step.id}
              >
                <div className="learning-step-head">
                  <span className="learning-step-order">第 {index + 1} 步</span>
                  <span className={`learning-step-badge ${step.completed ? 'completed' : step.hasGap ? 'gap' : ''}`}>
                    {stepStatusLabel(step)}
                  </span>
                </div>
                <h3>{step.title}</h3>
                <p className="learning-step-desc">{step.description}</p>
                {step.hasGap ? (
                  <div className="learning-gap-box">
                    <p>{step.gapHint}</p>
                    <div className="learning-gap-actions">
                      <button type="button" className="secondary-button" onClick={() => onCreateForStep(step.id)}>
                        补充此步 Wiki
                      </button>
                      <button type="button" className="text-button" onClick={onGenerateFromRaw}>
                        从 Raw 生成 Wiki 草稿
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <ul className="learning-item-list">
                      {visibleItems.map((item) => {
                        const isBusy = Boolean(pendingIds[item.id]);
                        return (
                          <li key={item.id} className="learning-item-row" data-learning-item={item.id}>
                            <button
                              type="button"
                              className="learning-item-open"
                              onClick={() => onOpenItem(step.id, item.id)}
                            >
                              <span>{item.title}</span>
                              {item.isDemo && <span className="demo-badge">演示数据</span>}
                            </button>
                            <div className="learning-item-actions">
                              <button
                                type="button"
                                className={`secondary-button learning-mark-button ${item.learned ? 'learned' : ''}`}
                                aria-pressed={item.learned}
                                disabled={isBusy}
                                onClick={() => void setLearned(item.id, !item.learned)}
                              >
                                {item.learned ? '取消已学' : '标为已学'}
                              </button>
                              {step.id === 'sellthrough-metric' && onCompareMetric && (
                                <button
                                  type="button"
                                  className="text-button"
                                  onClick={() => onCompareMetric({ id: item.id, title: item.title })}
                                >
                                  口径对比
                                </button>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                    {hiddenCount > 0 && (
                      <button
                        type="button"
                        className="text-button learning-more-button"
                        aria-expanded={showAll}
                        onClick={() => toggleStepMore(step.id)}
                      >
                        {showAll ? '收起' : `展开其余 ${hiddenCount} 篇`}
                      </button>
                    )}
                  </>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
