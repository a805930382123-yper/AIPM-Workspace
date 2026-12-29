import type { Ref } from 'react';
import { formatTime } from '../work-items/workItemShared';
import { sourceKey } from './SpaceSources';
import type { useDiscussionEvidence } from './useDiscussionEvidence';

const notices = {
  empty: '没有找到能核对的相关原话。可以关联一份已知资料后再查。',
  link: '目前只有链接。可以联系记录持有人核对当前版本。',
  failed: '暂时无法读取依据。可以稍后从参考资料重试。',
  changed: '依据或工作空间已变化。请从参考资料重新查找。',
};

export function DiscussionEvidence({
  id,
  panel,
  evidence,
  discussing,
  original,
  onAnswer,
  onReveal,
}: {
  id: string;
  panel: Ref<HTMLElement>;
  evidence: ReturnType<typeof useDiscussionEvidence>;
  discussing: boolean;
  original: string;
  onAnswer: () => void;
  onReveal: (trigger: HTMLButtonElement, request: Promise<boolean | undefined> | undefined) => void;
}) {
  const { result, pending, following, reading, omitted } = evidence;
  if (!result && !pending) return null;

  return (
    <section
      className="p8-evidence"
      id={id}
      ref={panel}
      aria-label="本轮讨论的相关依据"
      aria-busy={pending ? true : undefined}
      tabIndex={-1}
    >
      {pending && <p role="status">{pending === 'manual' ? '正在本机查找相关依据…' : '正在核对当前依据…'}</p>}
      {result?.kind === 'hint' && (
        <div className="p8-evidence-hint">
          <p role="status">{result.hint}</p>
          <div className="p8-evidence-actions">
            <button
              type="button"
              className="p2-text"
              disabled={Boolean(pending)}
              onClick={(event) => onReveal(event.currentTarget, evidence.open())}
            >
              查看依据
            </button>
            <button type="button" className="p2-text" onClick={evidence.dismiss}>
              略过
            </button>
          </div>
        </div>
      )}
      {result?.kind === 'details' && (
        <>
          {discussing && following && (
            <div className="p8-evidence-guide">
              {following.impact && <p>{following.impact}</p>}
              <p id={`${id}-question`}>
                <strong>{following.resolved ? '下一步核对' : '待核实的问题'}</strong> {following.question}
              </p>
              <div className="p8-evidence-actions">
                <button type="button" className="p2-quiet" onClick={onAnswer}>
                  接着回答这个问题
                </button>
                <button type="button" className="p2-text" onClick={evidence.dismiss}>
                  回到原问题
                </button>
              </div>
              <details>
                <summary>对比原来的问题</summary>
                <p>{original}</p>
              </details>
            </div>
          )}
          <div className="p8-evidence-heading">
            <h3>相关依据</h3>
            <span>{result.scope === 'current' ? '本空间已关联资料' : '本空间与同一合作方的资料'}</span>
          </div>
          <ul className="p8-evidence-items">
            {result.items
              .filter((item) => !omitted?.includes(sourceKey(item.ref)))
              .map((item, index) => {
                const key = sourceKey(item.ref);
                const expanded = reading === key;
                const originalId = `${id}-original-${index}`;
                const date =
                  /T.+(?:Z|[+-]\d{2}:\d{2})$/u.test(item.date) && Number.isFinite(Date.parse(item.date))
                    ? formatTime(item.date)
                    : item.date;
                return (
                  <li key={key}>
                    <h4>{item.title}</h4>
                    <p className="p8-evidence-meta">
                      {[item.attached ? '已关联' : '同一合作方', item.label, date, item.version]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    {expanded ? (
                      <blockquote id={originalId}>
                        {item.before}
                        <mark>{item.quote}</mark>
                        {item.after}
                      </blockquote>
                    ) : (
                      <blockquote>{item.quote}</blockquote>
                    )}
                    <div className="p8-evidence-actions">
                      <button
                        type="button"
                        className="p2-text"
                        disabled={Boolean(pending)}
                        aria-expanded={expanded}
                        aria-controls={expanded ? originalId : undefined}
                        aria-label={`${expanded ? '收起上下文' : '核对原话'} · ${item.title}`}
                        onClick={() => void evidence.read(key)}
                      >
                        {expanded ? '收起上下文' : '核对原话'}
                      </button>
                      {result.items.length > 1 && (
                        <button
                          type="button"
                          className="p2-text"
                          aria-label={`略过这份 · ${item.title}`}
                          onClick={() => evidence.omit(key)}
                        >
                          略过这份
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
          </ul>
          <div className="p8-evidence-actions">
            {discussing && !following && result.guide?.question && !omitted?.length && (
              <button
                type="button"
                className="p2-quiet"
                disabled={Boolean(pending)}
                onClick={(event) => onReveal(event.currentTarget, evidence.follow())}
              >
                顺着这条讨论
              </button>
            )}
            <button type="button" className="p2-text" onClick={evidence.dismiss}>
              撤下依据
            </button>
          </div>
        </>
      )}
      {result && result.kind !== 'hint' && result.kind !== 'details' && <p role="status">{notices[result.kind]}</p>}
    </section>
  );
}
