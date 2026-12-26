import { useId, useState, type FormEvent } from 'react';
import { memoryLimits, type MemoryCommand } from '../../../services/memory/types';
import type { SpaceRef, SpaceView } from '../../../services/workspaces/types';
import { dateText } from '../../api/client';
import { SpaceDialog } from './SpaceDialog';
import { sourceKey } from './SpaceSources';
import { useMemory } from './useMemory';
import '../p4.css';

type Edit = { kind: 'preference' | 'experience'; id: string; text: string };

export function MemoryPanel({
  memory,
  workspace,
  locked = false,
  onAttach,
  onClose,
}: {
  memory: ReturnType<typeof useMemory>;
  workspace?: SpaceView;
  locked?: boolean;
  onAttach?: (ref: SpaceRef) => Promise<boolean>;
  onClose: () => void;
}) {
  const uid = useId();
  const { view, choices, setChoices, loading } = memory;
  const [preference, setPreference] = useState('');
  const [experience, setExperience] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [product, setProduct] = useState<string | null>(null);
  const [edit, setEdit] = useState<Edit>();
  const [attaching, setAttaching] = useState(false);
  const [feedback, setFeedback] = useState('');
  const busy = loading || attaching;
  const scope = view?.space?.scope;
  const sourceRefs = view?.space?.sourceRefs ?? [];
  const sources = workspace?.sources.filter(
    (item) => !item.unavailable && sourceRefs.some((ref) => sourceKey(ref) === sourceKey(item.ref)),
  );
  const selectedSource = sources?.find(({ ref }) => sourceKey(ref) === sourceId);

  async function save(command: MemoryCommand) {
    setFeedback('');
    return memory.execute(command);
  }

  function close() {
    if (attaching) return;
    if (
      (preference.trim() || experience.trim() || edit || product !== null) &&
      !window.confirm('放弃未保存的记忆修改？')
    )
      return;
    onClose();
  }

  function entryControls(kind: Edit['kind'], id: string, text: string, paused: boolean) {
    return (
      <div className="p4-actions">
        <button className="text-button" type="button" disabled={busy} onClick={() => setEdit({ kind, id, text })}>
          编辑
        </button>
        <button
          className="text-button"
          type="button"
          disabled={busy}
          onClick={() =>
            void save({ type: kind === 'preference' ? 'pause-preference' : 'pause-experience', id, paused: !paused })
          }
        >
          {paused ? '恢复' : '暂停'}
        </button>
        <button
          className="text-button"
          type="button"
          disabled={busy}
          onClick={() => {
            if (window.confirm(kind === 'preference' ? '删除这条个人偏好？' : '删除这条已确认经验？'))
              void save({ type: kind === 'preference' ? 'delete-preference' : 'delete-experience', id });
          }}
        >
          删除
        </button>
      </div>
    );
  }

  function editForm(kind: Edit['kind'], id: string) {
    if (edit?.id !== id || edit.kind !== kind) return null;
    return (
      <form
        className="p4-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (
            edit.text.trim() &&
            (await save({ type: kind === 'preference' ? 'edit-preference' : 'edit-experience', id, text: edit.text }))
          )
            setEdit(undefined);
        }}
      >
        <label>
          {kind === 'preference' ? '修改个人偏好' : '更正工作经验'}
          <textarea
            rows={2}
            required
            maxLength={memoryLimits[kind]}
            value={edit.text}
            disabled={busy}
            onChange={(event) => setEdit({ ...edit, text: event.target.value })}
          />
        </label>
        <div className="p4-actions">
          <button className="secondary-button" type="button" disabled={busy} onClick={() => setEdit(undefined)}>
            取消编辑
          </button>
          <button className="primary-button" disabled={busy || !edit.text.trim()}>
            保存修改
          </button>
        </div>
      </form>
    );
  }

  return (
    <SpaceDialog title={workspace ? '工作记忆' : '个人记忆'} className="p4-dialog" onClose={close}>
      <div className="p4-content">
        <p className="p4-note">记忆仅保存在本机。个人偏好用于核对本机建议，引用原依据后仍需逐条勾选并确认发送预览。</p>
        {memory.error && (
          <p className="form-error" role="alert">
            {memory.error}{' '}
            <button type="button" className="text-button" onClick={() => void memory.reload()}>
              重新读取
            </button>
          </p>
        )}
        {busy && <p role="status">{attaching ? '正在核对原依据…' : '正在核对记忆…'}</p>}
        {feedback && <p role="status">{feedback}</p>}
        {view && (
          <>
            <div className="p4-bar">
              <span>{view.paused ? '记忆已暂停，可继续管理已有条目。' : '记忆已开启'}</span>
              <button
                className="secondary-button"
                type="button"
                disabled={busy}
                onClick={() => void save({ type: 'set-paused', paused: !view.paused })}
              >
                {view.paused ? '恢复记忆' : '暂停记忆'}
              </button>
            </div>
            <section aria-labelledby={`${uid}-preferences`} className="p4-section">
              <h3 id={`${uid}-preferences`}>个人偏好</h3>
              <form
                className="p4-form p4-inline-form"
                onSubmit={async (event: FormEvent<HTMLFormElement>) => {
                  event.preventDefault();
                  if (preference.trim() && (await save({ type: 'add-preference', text: preference })))
                    setPreference('');
                }}
              >
                <label>
                  写一句通用偏好
                  <input
                    maxLength={memoryLimits.preference}
                    value={preference}
                    disabled={busy}
                    placeholder="例如，先列结论，再展开细节"
                    onChange={(event) => setPreference(event.target.value)}
                  />
                </label>
                <button className="secondary-button" disabled={busy || !preference.trim()}>
                  确认偏好
                </button>
              </form>
              {view.preferences.length > 0 && (
                <ul className="p4-items">
                  {view.preferences.map(({ id, text, paused }) => (
                    <li key={id}>
                      {workspace && !view.paused && !paused ? (
                        <label className="p4-check">
                          <input
                            type="checkbox"
                            checked={choices.includes(id)}
                            disabled={busy}
                            aria-label={`在本机建议旁核对：${text}`}
                            onChange={(event) =>
                              setChoices((ids) =>
                                event.target.checked ? [...ids, id] : ids.filter((value) => value !== id),
                              )
                            }
                          />
                          <span>{text}</span>
                        </label>
                      ) : (
                        <p>
                          {text}
                          {paused && <small> · 已暂停</small>}
                        </p>
                      )}
                      {editForm('preference', id) ?? entryControls('preference', id, text, paused)}
                    </li>
                  ))}
                </ul>
              )}
              {workspace && !view.paused && view.preferences.some(({ paused }) => !paused) && (
                <p className="p4-muted">勾选后，可在这个工作空间的本机建议旁核对。</p>
              )}
            </section>
            {view.space && (
              <section className="p4-section" aria-labelledby={`${uid}-experience`}>
                <h3 id={`${uid}-experience`}>当前范围的工作经验</h3>
                <p>
                  {scope
                    ? `${scope.kind === 'customer' ? '合作方' : '产品'} · ${scope.label}`
                    : view.space.canSetProduct
                      ? '当前工作尚未建立经验的适用范围。'
                      : '暂时无法复用工作经验。请核对原依据的访问权限和合作方名称，确认涉及的资料属于同一家合作方。'}
                </p>
                {view.space.canSetProduct && (
                  <details>
                    <summary>{scope ? '管理产品范围' : '指定产品范围'}</summary>
                    <form
                      className="p4-form p4-inline-form"
                      onSubmit={async (event) => {
                        event.preventDefault();
                        if (product?.trim() && (await save({ type: 'set-product-scope', product }))) {
                          setProduct(null);
                          setSourceId('');
                        }
                      }}
                    >
                      <label>
                        产品名称
                        <input
                          maxLength={memoryLimits.product}
                          value={product ?? scope?.label ?? ''}
                          disabled={busy}
                          onChange={(event) => setProduct(event.target.value)}
                        />
                      </label>
                      <button className="secondary-button" disabled={busy || !product?.trim()}>
                        保存范围
                      </button>
                      {scope && (
                        <button
                          className="text-button"
                          type="button"
                          disabled={busy}
                          onClick={async () => {
                            if (await save({ type: 'set-product-scope', product: null })) {
                              setProduct(null);
                              setSourceId('');
                            }
                          }}
                        >
                          清除范围
                        </button>
                      )}
                    </form>
                  </details>
                )}
                {!view.paused && scope && (
                  <details>
                    <summary>确认一条工作经验</summary>
                    {sources?.length ? (
                      <form
                        className="p4-form"
                        onSubmit={async (event) => {
                          event.preventDefault();
                          if (
                            selectedSource &&
                            experience.trim() &&
                            (await save({ type: 'add-experience', ref: selectedSource.ref, text: experience }))
                          ) {
                            setExperience('');
                            setSourceId('');
                          }
                        }}
                      >
                        <label>
                          从已关联的参考资料选取原依据
                          <select
                            disabled={busy}
                            value={selectedSource ? sourceId : ''}
                            onChange={(event) => setSourceId(event.target.value)}
                          >
                            <option value="">选择原依据</option>
                            {sources.map(({ ref, title }) => (
                              <option key={sourceKey(ref)} value={sourceKey(ref)}>
                                {title}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          写一句经你确认的经验
                          <textarea
                            rows={2}
                            maxLength={memoryLimits.experience}
                            value={experience}
                            disabled={busy}
                            onChange={(event) => setExperience(event.target.value)}
                          />
                        </label>
                        <div className="p4-actions">
                          <button className="secondary-button" disabled={busy || !selectedSource || !experience.trim()}>
                            确认经验
                          </button>
                        </div>
                      </form>
                    ) : (
                      <p className="p4-muted">请先在工作空间的参考资料中加入获准的原依据。</p>
                    )}
                  </details>
                )}
                <ul className="p4-items">
                  {view.space.experiences.map((item) => {
                    if (item.status === 'unavailable')
                      return (
                        <li key={item.id}>
                          <p>原依据已不可用。</p>
                          <button
                            className="text-button"
                            type="button"
                            disabled={busy}
                            onClick={() => void save({ type: 'delete-experience', id: item.id })}
                          >
                            删除不可用经验
                          </button>
                        </li>
                      );
                    const ref = item.status === 'active' && !view.paused ? item.source.ref : undefined;
                    const attached =
                      ref &&
                      workspace?.sources.some(
                        (source) => !source.unavailable && sourceKey(source.ref) === sourceKey(ref),
                      );
                    const controls =
                      editForm('experience', item.id) ??
                      entryControls('experience', item.id, item.text, item.status === 'paused' && item.ownPaused);
                    return (
                      <li key={item.id}>
                        {ref ? (
                          <>
                            <p>{item.text}</p>
                            <p className="p4-muted">
                              原依据 · {item.source.title} · 确认于 {dateText(item.confirmedAt)}
                            </p>
                            {attached ? (
                              <p className="p4-muted">原依据已在参考资料中。</p>
                            ) : (
                              <button
                                className="secondary-button"
                                type="button"
                                disabled={busy || locked}
                                onClick={async () => {
                                  setFeedback('');
                                  setAttaching(true);
                                  const fresh = await memory.reload();
                                  const checked = fresh?.space?.experiences.find(
                                    (candidate) =>
                                      candidate.id === item.id &&
                                      candidate.status === 'active' &&
                                      sourceKey(candidate.source.ref) === sourceKey(ref),
                                  );
                                  const linked = !fresh?.paused && checked ? await onAttach?.(ref) : false;
                                  setAttaching(false);
                                  setFeedback(
                                    linked
                                      ? '原依据已加入参考资料。'
                                      : '原依据未能加入。请重新核对范围、权限和工作空间版本。',
                                  );
                                }}
                              >
                                引用原依据
                              </button>
                            )}
                            {controls}
                          </>
                        ) : (
                          <details>
                            <summary>管理已暂停的经验</summary>
                            <p>{item.text}</p>
                            <p className="p4-muted">
                              原依据 · {item.source.title} · 确认于 {dateText(item.confirmedAt)}
                            </p>
                            {controls}
                          </details>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {view.space.experiences.length === 0 && scope && (
                  <p className="p4-muted">这个范围还没有已确认的工作经验。</p>
                )}
              </section>
            )}
            {!view.paused && Boolean(view.space?.candidates.length) && (
              <section className="p4-section" aria-labelledby={`${uid}-suggestions`}>
                <h3 id={`${uid}-suggestions`}>待确认的偏好建议</h3>
                <ul className="p4-items">
                  {view.space?.candidates.map(({ id, text, reason }) => (
                    <li key={id}>
                      <p>{text}</p>
                      <p className="p4-muted">{reason}</p>
                      <div className="p4-actions">
                        <button
                          className="secondary-button"
                          type="button"
                          disabled={busy}
                          onClick={() => void save({ type: 'accept-candidate', id })}
                        >
                          采纳为偏好
                        </button>
                        <button
                          className="text-button"
                          type="button"
                          disabled={busy}
                          onClick={() => void save({ type: 'reject-candidate', id })}
                        >
                          不再建议
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </SpaceDialog>
  );
}

export function MemorySettings() {
  const [open, setOpen] = useState(false);
  const memory = useMemory(open);
  return (
    <section className="panel settings-panel">
      <div className="panel-heading">
        <div>
          <h2>个人记忆</h2>
          <p>管理本机偏好，或暂停新的记忆建议和复用。</p>
        </div>
        <button className="secondary-button" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          管理记忆
        </button>
      </div>
      {open && <MemoryPanel memory={memory} onClose={() => setOpen(false)} />}
    </section>
  );
}
