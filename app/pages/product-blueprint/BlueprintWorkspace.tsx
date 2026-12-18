import { BlurSwap, SlidingIndicator } from '../../motion';
import { StudioPanel } from './StudioPanel';
import { BlueprintCanvas } from './BlueprintCanvas';
import { equalFields } from '../../equalFields';
import type { StudioSessions } from './studioSessionStore';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, dateText } from '../../api/client';
import {
  createBlueprint,
  deleteBlueprint,
  exportBlueprint,
  getBlueprint,
  listBlueprints,
  saveBlueprint,
} from '../../api/product-blueprints';
import type { Blueprint, BlueprintDetail } from '../../../services/product-blueprints/types';
import { blueprintStageLabels as statusLabels } from '../../../services/product-blueprints/snapshot-types';
import { Background, Users, Values, Features, Concept } from './Sections';
import { Field } from './Fields';
import { BlueprintAiPanel } from './BlueprintAiPanel';
import { BlueprintSnapshotsPanel } from './BlueprintSnapshotsPanel';
import { BlueprintVerificationPanel } from './BlueprintVerificationPanel';
import { updateRouteQuery } from '../../router/routes';
import { recordRecentTarget } from '../home/recentTargets';
import '../../product-blueprint.css';

type Section = 'background' | 'users' | 'values' | 'features' | 'concept';
export type WorkspaceTab = Section | 'ai' | 'verification' | 'snapshots';
const tabs: [Section, string][] = [
  ['background', '背景'],
  ['users', '使用者'],
  ['values', '价值'],
  ['features', '功能'],
  ['concept', '构想'],
];
const extraTabs = [
  ['ai', 'AI 草稿'],
  ['verification', '假设验证'],
  ['snapshots', '阶段评审'],
] as const;
const sectionKeys: Record<Section, (keyof Blueprint)[]> = {
  background: ['title', 'oneLiner', 'status', 'context', 'links'],
  users: ['personas', 'scenarios', 'pains', 'alternatives'],
  concept: ['vision', 'milestones'],
  values: ['values'],
  features: ['features'],
};
function sectionData(b: Blueprint, section: Section) {
  if (section === 'background')
    return { meta: { title: b.title, oneLiner: b.oneLiner, status: b.status }, context: b.context, links: b.links };
  if (section === 'users')
    return { personas: b.personas, scenarios: b.scenarios, pains: b.pains, alternatives: b.alternatives };
  if (section === 'concept') return { vision: b.vision, milestones: b.milestones };
  return b[section];
}
function mergeSection(draft: Blueprint, saved: Blueprint, section: Section): Blueprint {
  const savedPains = new Map(saved.pains.map((pain) => [pain.id, pain]));
  const managed = new Map(
    saved.decisions?.filter((decision) => decision.verificationSource).map((decision) => [decision.id, decision]),
  );
  const decisions = (draft.decisions ?? []).map((decision) => managed.get(decision.id) ?? decision);
  for (const [id, decision] of managed) if (!decisions.some((row) => row.id === id)) decisions.push(decision);
  draft = {
    ...draft,
    updatedAt: saved.updatedAt,
    pains: draft.pains.map((pain) => {
      const next = savedPains.get(pain.id);
      if (!next) return pain;
      if (next.evidenceRedacted && next.text === '') return next;
      // Older responses hid the quote but kept the editable pain text.
      if (next.evidenceRedacted && pain.evidence?.rawId === next.evidence?.rawId)
        return { ...pain, evidence: next.evidence, evidenceRedacted: true };
      return !next.evidenceRedacted && pain.evidenceRedacted ? next : pain;
    }),
    verifications: saved.verifications,
    decisions: decisions.length ? decisions : draft.decisions,
  };
  if (section === 'background')
    return {
      ...draft,
      title: saved.title,
      oneLiner: saved.oneLiner,
      status: saved.status,
      context: saved.context,
      links: saved.links,
      revision: saved.revision,
    };
  if (section === 'users')
    return {
      ...draft,
      personas: saved.personas,
      scenarios: saved.scenarios,
      pains: saved.pains,
      alternatives: saved.alternatives,
      revision: saved.revision,
    };
  if (section === 'concept')
    return { ...draft, vision: saved.vision, milestones: saved.milestones, revision: saved.revision };
  return { ...draft, [section]: saved[section], revision: saved.revision };
}
function setSelectedId(id: string | null) {
  const params = new URLSearchParams(window.location.search);
  if (id) params.set('blueprint', id);
  else params.delete('blueprint');
  const query = params.toString();
  window.history.replaceState(
    { ...window.history.state, appPage: 'blueprint' },
    '',
    window.location.pathname + (query ? '?' + query : '') + window.location.hash,
  );
}
export function BlueprintWorkspace({
  onOpenRaw,
  onOpenWorkItem,
  onDirtyChange,
  onBusyChange,
  onOpenWeek,
  studioSessions,
  onStudioChange,
}: {
  onOpenRaw: (id: string) => void;
  onOpenWorkItem: (id: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  onBusyChange: (busy: boolean) => void;
  onOpenWeek: (week: string) => void;
  studioSessions: StudioSessions;
  onStudioChange: () => void;
}) {
  const [items, setItems] = useState<Blueprint[]>([]);
  const [listErrors, setListErrors] = useState<{ id: string; message: string }[]>([]);
  const [detail, setDetail] = useState<BlueprintDetail | null>(null);
  const [draft, setDraft] = useState<Blueprint | null>(null);
  const [tab, setTab] = useState<WorkspaceTab>(() => {
    const section = new URLSearchParams(window.location.search).get('blueprintSection');
    return [...tabs, ...extraTabs].find(([key]) => key === section)?.[0] ?? 'background';
  });
  const [canvas, setCanvas] = useState(
    () =>
      ![...tabs, ...extraTabs].some(
        ([key]) => key === new URLSearchParams(window.location.search).get('blueprintSection'),
      ),
  );
  const detailRequest = useRef(0);
  const [studioKey, setStudioKey] = useState(0);
  const [restricted, setRestricted] = useState<[string, string][]>([]);
  const [review, setReview] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [title, setTitle] = useState('');
  const [oneLiner, setOneLiner] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<{
    raw: [string, string][];
    wiki: [string, string][];
    workItems: [string, string][];
  }>({ raw: [], wiki: [], workItems: [] });
  const saved = detail?.blueprint;
  const dirty = (section: Section) =>
    !!draft && !!saved && sectionKeys[section].some((key) => !equalFields(draft[key], saved[key]));
  const anyDirty = !!draft && !!saved && !equalFields(draft, saved);
  const hasUnsavedChanges = anyDirty || Boolean(review?.trim());
  const selectTab = (next: WorkspaceTab, showSection = true) => {
    setTab(next);
    updateRouteQuery((params) => {
      if (showSection) params.set('blueprintSection', next);
      else params.delete('blueprintSection');
    });
  };
  const openedId = detail?.blueprint.id;
  useEffect(() => {
    if (openedId) recordRecentTarget('blueprint', openedId);
  }, [openedId]);
  useEffect(() => {
    onDirtyChange(hasUnsavedChanges);
  }, [hasUnsavedChanges, onDirtyChange]);
  useEffect(() => {
    onBusyChange(busy);
  }, [busy, onBusyChange]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (hasUnsavedChanges) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasUnsavedChanges]);
  const refresh = async () => {
    const result = await listBlueprints();
    setItems(result.items);
    setListErrors(result.errors || []);
  };
  const fail = (e: unknown) => {
    const references =
      e instanceof ApiError
        ? (e.details as { references?: { collection: string; id: string; field: string }[] } | undefined)?.references
        : undefined;
    setError(
      (e instanceof Error ? e.message : '操作失败') +
        (references?.length
          ? '。引用方：' + references.map((r) => r.collection + ' / ' + r.id + ' / ' + r.field).join('；')
          : ''),
    );
  };
  useEffect(() => {
    if (!canvas) return;
    const ac = new AbortController();
    void api<{ restrictedRawIds?: string[] }>('/api/product-blueprints/sources?studio=true', { signal: ac.signal })
      .then((result) => {
        if (!ac.signal.aborted) setRestricted((result.restrictedRawIds ?? []).map((id) => [id, '受限 Raw']));
      })
      .catch(() => {});
    return () => ac.abort();
  }, [canvas]);
  const open = async (id: string) => {
    if (hasUnsavedChanges && !window.confirm('存在未保存的修改，确定离开当前构想吗？')) return;
    const request = ++detailRequest.current;
    setError('');
    setBusy(true);
    try {
      const next = await getBlueprint(id);
      if (request !== detailRequest.current) return;
      setDetail(next);
      setDraft(next.blueprint);
      setReview(null);
      selectTab('background', false);
      setSelectedId(id);
      setCanvas(true);
      setStudioKey((v) => v + 1);
    } catch (e) {
      if (request === detailRequest.current) fail(e);
    } finally {
      if (request === detailRequest.current) setBusy(false);
    }
  };
  useEffect(() => {
    void refresh().catch(fail);
    void api<{
      raw: { id: string; title: string }[];
      wiki: { id: string; title: string }[];
      workItems: { id: string; title: string }[];
    }>('/api/product-blueprints/sources')
      .then(({ raw, wiki, workItems }) =>
        setChoices({
          raw: raw.filter((i) => i.title).map((i) => [i.id, i.title]),
          wiki: wiki.filter((i) => i.title).map((i) => [i.id, i.title]),
          workItems: workItems.filter((i) => i.title).map((i) => [i.id, i.title]),
        }),
      )
      .catch(fail);
    const id = new URLSearchParams(window.location.search).get('blueprint');
    const request = ++detailRequest.current;
    if (id)
      void getBlueprint(id)
        .then((next) => {
          if (request !== detailRequest.current) return;
          setDetail(next);
          setDraft(next.blueprint);
          setStudioKey((v) => v + 1);
        })
        .catch((error) => {
          if (request === detailRequest.current) fail(error);
        });
    return () => {
      detailRequest.current++;
      onDirtyChange(false);
      onBusyChange(false);
    };
  }, []);
  const save = async () => {
    if (!draft || !detail || tab === 'ai' || tab === 'verification' || tab === 'snapshots') return;
    setBusy(true);
    setError('');
    try {
      const next = await saveBlueprint(draft.id, detail.blueprint.revision, tab, sectionData(draft, tab));
      setDetail(next);
      setDraft((current) => (current ? mergeSection(current, next.blueprint, tab) : current));
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const create = async () => {
    detailRequest.current++;
    setBusy(true);
    setError('');
    try {
      const next = await createBlueprint(title, oneLiner);
      setDetail(next);
      setDraft(next.blueprint);
      setSelectedId(next.blueprint.id);
      selectTab('background', false);
      setCanvas(true);
      setStudioKey((v) => v + 1);
      setTitle('');
      setOneLiner('');
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const back = () => {
    if (hasUnsavedChanges && !window.confirm('存在未保存的修改，确定返回列表吗？')) return;
    detailRequest.current++;
    setCanvas(true);
    setStudioKey((v) => v + 1);
    setDetail(null);
    setDraft(null);
    setReview(null);
    selectTab('background', false);
    setSelectedId(null);
    setError('');
  };
  const remove = async () => {
    if (!detail || !window.confirm('确定删除此构想并移入回收目录吗？')) return;
    setBusy(true);
    setError('');
    try {
      await deleteBlueprint(detail.blueprint.id, detail.blueprint.revision);
      studioSessions.delete(detail.blueprint.id);
      onStudioChange();
      setCanvas(true);
      setStudioKey((v) => v + 1);
      setDetail(null);
      setDraft(null);
      setReview(null);
      selectTab('background', false);
      setSelectedId(null);
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const download = async (prd = false) => {
    if (!detail) return;
    try {
      const content = await exportBlueprint(detail.blueprint.id, prd);
      const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = detail.blueprint.title + (prd ? '-PRD.md' : '.md');
      a.click();
      URL.revokeObjectURL(href);
    } catch (e) {
      fail(e);
    }
  };
  const locate = (collection: string, id: string) => {
    const next: Section = ['personas', 'scenarios', 'pains', 'alternatives'].includes(collection)
      ? 'users'
      : collection === 'values'
        ? 'values'
        : collection === 'features'
          ? 'features'
          : 'concept';
    setCanvas(false);
    selectTab(next);
    window.setTimeout(() => {
      const node = document.getElementById('pb-' + id);
      node?.scrollIntoView({ block: 'center' });
      node?.focus();
    }, 0);
  };
  const applyDetail = (next: BlueprintDetail) => {
    setDetail(next);
    setDraft(next.blueprint);
    setItems((current) => current.map((item) => (item.id === next.blueprint.id ? next.blueprint : item)));
    setChoices((current) => {
      const items = new Map(current.workItems);
      for (const { id, available, title } of next.sources.workItems) if (available && title) items.set(id, title);
      return { ...current, workItems: [...items] };
    });
  };
  const saveDocument = async () => {
    if (!draft || !saved || busy || !anyDirty) return;
    setBusy(true);
    setError('');
    try {
      const next = await saveBlueprint(draft.id, saved.revision, 'document', draft);
      applyDetail(next);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    const saveKey = (event: KeyboardEvent) => {
      if (draft && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void saveDocument();
      }
    };
    window.addEventListener('keydown', saveKey);
    return () => window.removeEventListener('keydown', saveKey);
  });
  return (
    <div className="pb-page">
      <header className="pb-heading">
        <div>
          <h1>产品构想</h1>
          <p>从背景和使用者出发，逐步梳理价值、功能与整体构想。</p>
        </div>
        {detail && (
          <button type="button" disabled={busy} onClick={back}>
            返回列表
          </button>
        )}
      </header>
      {error && (
        <div className="global-error" role="alert">
          {error}
        </div>
      )}
      {canvas && (
        <StudioPanel
          key={studioKey}
          detail={detail}
          sessions={studioSessions}
          onSessionChange={onStudioChange}
          choices={choices}
          restricted={restricted}
          dirty={hasUnsavedChanges}
          busy={busy}
          setBusy={setBusy}
          create={async (brief) => {
            const request = ++detailRequest.current;
            const next = await createBlueprint(brief.trim().slice(0, 80), '', { brief: brief.trim() });
            if (request !== detailRequest.current) return next;
            applyDetail(next);
            setItems((current) => [next.blueprint, ...current]);
            setSelectedId(next.blueprint.id);
            return next;
          }}
          apply={applyDetail}
        />
      )}
      {!detail || !draft ? (
        <>
          <section className="pb-panel">
            <h2>新建构想</h2>
            <Field label="名称" value={title} onChange={setTitle} />
            <Field label="一句话定义（可选）" value={oneLiner} onChange={setOneLiner} />
            <button type="button" className="primary-button" disabled={busy} onClick={() => void create()}>
              新建构想
            </button>
          </section>
          <section className="pb-panel">
            <div className="pb-card-head">
              <h2>构想列表</h2>
              <label>
                <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />{' '}
                显示已归档
              </label>
            </div>
            {listErrors.map((e) => (
              <p role="alert" key={e.id}>
                记录 {e.id} 无法读取：{e.message}
              </p>
            ))}
            {items.filter((i) => showArchived || i.status !== 'archived').length === 0 && (
              <p>还没有构想，可以从上方新建。</p>
            )}
            {items
              .filter((i) => showArchived || i.status !== 'archived')
              .map((item) => (
                <button type="button" className="pb-list-item" key={item.id} onClick={() => void open(item.id)}>
                  <strong>{item.title}</strong>
                  <span>{item.oneLiner || '尚未填写一句话定义'}</span>
                  <span>
                    {statusLabels[item.status]} · 更新于 {dateText(item.updatedAt)}
                  </span>
                </button>
              ))}
          </section>
        </>
      ) : (
        <>
          <div className="pb-toolbar">
            <div>
              <h2>{detail.blueprint.title}</h2>
              <span>
                {statusLabels[detail.blueprint.status]} · 修订 {detail.blueprint.revision}
              </span>
            </div>
            <div>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (!canvas) selectTab('background', false);
                  else selectTab(tab);
                  setCanvas(!canvas);
                }}
              >
                {canvas ? '切换旧表单' : '产品全景画布'}
              </button>
              <button type="button" disabled={busy || !anyDirty} onClick={() => void saveDocument()}>
                保存整份构想
              </button>
              <button type="button" disabled={busy || anyDirty} onClick={() => void download(true)}>
                导出 PRD
              </button>
              <button type="button" disabled={busy || anyDirty} onClick={() => void download()}>
                下载 Markdown
              </button>{' '}
              <button type="button" disabled={busy} onClick={() => void remove()}>
                删除构想
              </button>
            </div>
          </div>
          <div className="pb-layout">
            <div>
              <nav className="pb-tabs" aria-label="构想分区">
                {tabs.map(([s, label]) => (
                  <button
                    type="button"
                    disabled={busy}
                    key={s}
                    className={tab === s ? 'active' : ''}
                    aria-pressed={tab === s}
                    onClick={() => {
                      setCanvas(false);
                      selectTab(s);
                    }}
                  >
                    {tab === s && <SlidingIndicator layoutId="blueprint-section-tabs" />}
                    <span className="tab-label">
                      {label}
                      {dirty(s) ? ' •' : ''}
                    </span>
                  </button>
                ))}
                {extraTabs.map(([key, label]) => (
                  <button
                    type="button"
                    key={key}
                    disabled={busy}
                    aria-pressed={tab === key}
                    className={tab === key ? 'active' : ''}
                    onClick={() => {
                      setCanvas(false);
                      selectTab(key);
                    }}
                  >
                    {tab === key && <SlidingIndicator layoutId="blueprint-section-tabs" />}
                    <span className="tab-label">
                      {label}
                      {key === 'snapshots' && review?.trim() ? ' •' : ''}
                    </span>
                  </button>
                ))}
              </nav>
              <BlurSwap block swapKey={canvas ? 'canvas' : tab}>
                {canvas ? (
                  <fieldset disabled={busy} className="pb-canvas-frame">
                    <BlueprintCanvas draft={draft} change={setDraft} checks={detail.checks} />
                  </fieldset>
                ) : tab === 'ai' ? (
                  <BlueprintAiPanel
                    key={detail.blueprint.id}
                    detail={detail}
                    dirty={anyDirty}
                    onBusyChange={setBusy}
                    onDetailChange={applyDetail}
                    onRefreshDetail={async () => {
                      const next = await getBlueprint(detail.blueprint.id);
                      setDetail(next);
                      setDraft(next.blueprint);
                    }}
                    onOpenRaw={onOpenRaw}
                    onOpenTarget={(receipt) => {
                      if (receipt.week) onOpenWeek(receipt.week);
                      else if (receipt.target === 'blueprint') selectTab('concept');
                      else locate(receipt.target, receipt.id);
                    }}
                  />
                ) : tab === 'verification' ? (
                  <BlueprintVerificationPanel
                    key={detail.blueprint.id}
                    detail={detail}
                    dirty={anyDirty}
                    onBusyChange={setBusy}
                    onDetailChange={applyDetail}
                    onOpenWorkItem={onOpenWorkItem}
                    onOpenRaw={onOpenRaw}
                  />
                ) : tab === 'snapshots' ? (
                  <BlueprintSnapshotsPanel
                    key={detail.blueprint.id}
                    blueprint={detail.blueprint}
                    dirty={anyDirty}
                    review={review}
                    onReviewChange={setReview}
                    onBusyChange={setBusy}
                  />
                ) : (
                  <section className="pb-panel">
                    <div className="pb-card-head">
                      <h2>{tabs.find(([s]) => s === tab)?.[1]}</h2>
                      <span>{dirty(tab) ? '未保存' : '已保存'}</span>
                    </div>
                    <fieldset className="pb-form" disabled={busy}>
                      {tab === 'background' && (
                        <Background
                          draft={draft}
                          saved={draft}
                          detail={detail}
                          choices={choices}
                          change={setDraft}
                          onOpenRaw={onOpenRaw}
                        />
                      )}
                      {tab === 'users' && (
                        <Users
                          draft={draft}
                          saved={draft}
                          detail={detail}
                          choices={choices}
                          change={setDraft}
                          onOpenRaw={onOpenRaw}
                        />
                      )}
                      {tab === 'values' && (
                        <Values draft={draft} saved={draft} detail={detail} change={setDraft} onOpenRaw={onOpenRaw} />
                      )}
                      {tab === 'features' && (
                        <Features draft={draft} saved={draft} detail={detail} change={setDraft} onOpenRaw={onOpenRaw} />
                      )}
                      {tab === 'concept' && (
                        <Concept draft={draft} saved={draft} detail={detail} change={setDraft} onOpenRaw={onOpenRaw} />
                      )}
                    </fieldset>
                    <div className="pb-save">
                      <button
                        type="button"
                        className="primary-button"
                        disabled={busy || !dirty(tab)}
                        onClick={() => void save()}
                      >
                        保存{tabs.find(([s]) => s === tab)?.[1]}
                      </button>
                    </div>
                  </section>
                )}
              </BlurSwap>
            </div>
            <aside className="pb-panel pb-checks">
              <h2>追溯检查</h2>
              <p>基于已保存内容，仅作提示。</p>
              {detail.checks.length === 0 ? (
                <p>当前没有提示。</p>
              ) : (
                detail.checks.map((c, i) => (
                  <button
                    type="button"
                    disabled={busy}
                    key={c.code + c.id + i}
                    onClick={() => locate(c.collection, c.id)}
                  >
                    <strong>{c.code}</strong> {c.message}
                  </button>
                ))
              )}
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
