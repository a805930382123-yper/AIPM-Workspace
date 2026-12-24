import { wikiQuestionResumeKey } from '../../api/wiki';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { AnswerCitation } from '../../../services/wiki/question-input';
import type {
  ExtractionJob,
  KnowledgeWorkflowSummary,
  RawProcessingState,
  RawSummary,
  Wiki,
  WikiSummary,
  WikiLintResult,
  WikiSchema,
  WikiType,
} from '../../api';
import { api, drafts, knowledgeWorkflows, startExtract } from '../../api';
import { useLlmDisabled } from '../../hooks/llmAvailability';
import {
  LEARNING_STEP_PRESETS,
  REVOKED_WIKI_NOTICE,
  emitSourceRevoked,
  isWikiRevokedError,
  templateBody,
  type WikiCheckEntry,
  type WikiCreatePreset,
  type WikiForm,
  type WikiSubView,
} from './wikiShared';
import type { LearningStepId } from '../../../services/wiki/learning-map';

function hasSectionContent(body: string) {
  return body
    .split(/\r?\n/)
    .some((line) => line.trim() && !/^#{1,6}\s/.test(line.trim()) && !/^<!--.*-->$/.test(line.trim()));
}

export function useWikiWorkspace({
  onChanged,
  onDetailLoadError,
  initialOpenId,
  initialCheck,
  onInitialAuditHandled,
  onInitialOpenHandled,
  processing = {},
  onJobStarted,
  navigationGeneration = 0,
  onOpenDraft,
}: {
  onChanged: () => void;
  onDetailLoadError?: (id: string) => void;
  initialOpenId?: string | null;
  initialCheck?: WikiCheckEntry | null;
  onInitialAuditHandled?: () => void;
  onInitialOpenHandled?: () => void;
  processing?: Record<string, RawProcessingState>;
  onJobStarted?: (job: ExtractionJob, pageGeneration?: number) => void;
  navigationGeneration?: number;
  onOpenDraft?: (id: string) => void;
}) {
  const modelDisabled = useLlmDisabled();
  const [activeSubView, setActiveSubView] = useState<WikiSubView>(
    () =>
      initialCheck?.view ??
      (!initialOpenId && window.sessionStorage.getItem(wikiQuestionResumeKey) ? 'ask' : 'overview'),
  );
  const [hasOpenedAsk, setHasOpenedAsk] = useState(activeSubView === 'ask');
  const [hasOpenedInspection, setHasOpenedInspection] = useState(initialCheck?.view === 'active-check');
  const [initialInspectionId] = useState(initialCheck?.view === 'active-check' ? initialCheck.inspectionId : undefined);
  const initialCheckTab = useRef<HTMLButtonElement>(null);
  const [inspectionCitation, setInspectionCitation] = useState<AnswerCitation | null>(null);
  const [detailTarget, setDetailTarget] = useState<{ id: string; edit?: boolean } | null>(null);
  const [detailReload, setDetailReload] = useState(0);
  const [detailLoadSeq, setDetailLoadSeq] = useState(0);
  const detailPanel = useRef<HTMLElement>(null);
  const [schema, setSchema] = useState<WikiSchema | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewChange, setReviewChange] = useState(0);
  const [raws, setRaws] = useState<RawSummary[]>([]);
  const [items, setItems] = useState<WikiSummary[]>([]);
  const [categoryCounts, setCategoryCounts] = useState<Record<string, number>>({});
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Wiki | null>(null);
  const [form, setForm] = useState<WikiForm | null>(null);
  const [baseRevision, setBaseRevision] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WikiSummary | null>(null);
  const [deleteReferences, setDeleteReferences] = useState<Array<{ id: string; title: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [lintResult, setLintResult] = useState<WikiLintResult | null>(null);
  const [lintBusy, setLintBusy] = useState(false);
  const [lintError, setLintError] = useState('');
  const [extractingRawId, setExtractingRawId] = useState<string | null>(null);
  const [extractError, setExtractError] = useState('');
  const [pendingDrafts, setPendingDrafts] = useState<
    Array<{ id: string; rawId: string; rawTitle: string; title: string; updatedAt: string }>
  >([]);
  const [pendingWorkflows, setPendingWorkflows] = useState<KnowledgeWorkflowSummary[]>([]);
  const pendingCreate = useRef(false);
  const pendingCreatePreset = useRef<WikiCreatePreset | null>(null);
  const workspaceGen = useRef(0);
  const listVersion = useRef(0);
  const listAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);
  const refreshAbortRef = useRef<AbortController | null>(null);
  const rawAbortRef = useRef<AbortController | null>(null);
  const reviewAbortRef = useRef<AbortController | null>(null);
  const saveReadbackAbortRef = useRef<AbortController | null>(null);
  const onDetailLoadErrorRef = useRef(onDetailLoadError);
  useEffect(() => {
    onDetailLoadErrorRef.current = onDetailLoadError;
  }, [onDetailLoadError]);
  const selectionVersion = useRef(0);
  const selectedIdRef = useRef<string | null>(null);
  const explicitOpenIdRef = useRef<string | null>(null);
  const onRevokeSelectionClear = useRef<(() => void) | null>(null);
  const selectId = (id: string | null) => {
    selectionVersion.current += 1;
    selectedIdRef.current = id;
    setSelectedId(id);
  };
  const updateQuery = (value: string) => {
    explicitOpenIdRef.current = null;
    setQuery(value);
  };
  const updateCategory = (value: string) => {
    explicitOpenIdRef.current = null;
    setCategory(value);
  };

  const refreshList = useCallback(async () => {
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    const myListVersion = ++listVersion.current;
    const myGen = workspaceGen.current;
    const params = new URLSearchParams({ summary: 'true' });
    if (query.trim()) params.set('q', query.trim());
    if (category) params.set('category', category);
    const data = await api<{ items: WikiSummary[]; categoryCounts: Record<string, number> }>(
      `/api/wiki?${params.toString()}`,
      { signal: controller.signal },
    );
    if (controller.signal.aborted || myListVersion !== listVersion.current || myGen !== workspaceGen.current) {
      return null;
    }
    setItems(data.items);
    setCategoryCounts(data.categoryCounts);
    return data.items;
  }, [query, category]);

  const refreshRaws = useCallback(async () => {
    rawAbortRef.current?.abort();
    const controller = new AbortController();
    rawAbortRef.current = controller;
    const myGen = workspaceGen.current;
    const rawData = await api<{ items: RawSummary[] }>('/api/raw?summary=true', { signal: controller.signal });
    if (controller.signal.aborted || myGen !== workspaceGen.current) return null;
    setRaws(rawData.items);
    return rawData.items;
  }, []);

  useEffect(() => {
    let active = true;
    api<WikiSchema>('/api/wiki/schema')
      .then((wikiSchema) => {
        if (active) setSchema(wikiSchema);
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : '无法读取 Wiki 规则。');
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const myGen = workspaceGen.current;
    void refreshRaws().catch((e) => {
      if ((e as { name?: string } | null)?.name === 'AbortError') return;
      if (myGen === workspaceGen.current) setError(e instanceof Error ? e.message : '无法读取 Raw 列表。');
    });
  }, [refreshRaws]);

  useEffect(() => {
    if (schema && pendingCreate.current) {
      pendingCreate.current = false;
      const preset = pendingCreatePreset.current ?? undefined;
      pendingCreatePreset.current = null;
      setForm(createBase(preset));
      detailPanel.current?.focus?.({ preventScroll: true });
      detailPanel.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [schema]);

  useEffect(() => {
    let active = true;
    const myGen = workspaceGen.current;
    const timer = window.setTimeout(async () => {
      try {
        const next = await refreshList();
        if (!active || !next || myGen !== workspaceGen.current) return;
        const requestedId = selectedIdRef.current;
        if (requestedId && next.some((item) => item.id === requestedId)) return;
        if (requestedId && explicitOpenIdRef.current === requestedId) return;
        const first = next[0];
        selectId(first?.id ?? null);
        if (!first) setSelected(null);
      } catch (e) {
        if ((e as { name?: string } | null)?.name === 'AbortError') return;
        if (active && myGen === workspaceGen.current) setError(e instanceof Error ? e.message : '无法读取 Wiki 列表。');
      } finally {
        if (active && myGen === workspaceGen.current) setLoading(false);
      }
    }, 80);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [refreshList]);

  useEffect(() => {
    detailAbortRef.current?.abort();
    if (!selectedId) {
      setSelected(null);
      return;
    }
    const controller = new AbortController();
    detailAbortRef.current = controller;
    const myGen = workspaceGen.current;
    let active = true;
    setSelected(null);
    api<Wiki>(`/api/wiki/${encodeURIComponent(selectedId)}`, { signal: controller.signal })
      .then((value) => {
        if (
          active &&
          !controller.signal.aborted &&
          selectedIdRef.current === selectedId &&
          myGen === workspaceGen.current
        ) {
          setSelected(value);
          setDetailLoadSeq((prev) => prev + 1);
        }
      })
      .catch((e) => {
        if (
          !active ||
          controller.signal.aborted ||
          selectedIdRef.current !== selectedId ||
          myGen !== workspaceGen.current
        )
          return;
        onDetailLoadErrorRef.current?.(selectedId);
        if (isWikiRevokedError(e)) {
          emitSourceRevoked({ kind: 'wiki', id: selectedId });
          return;
        }
        setDetailTarget(null);
        setError(e instanceof Error ? e.message : '无法读取 Wiki 页面。');
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [selectedId, detailReload]);

  useEffect(() => {
    let active = true;
    const refreshSelected = () => {
      if (!selectedId) return;
      refreshAbortRef.current?.abort();
      const controller = new AbortController();
      refreshAbortRef.current = controller;
      const version = selectionVersion.current;
      const gen = workspaceGen.current;
      const id = selectedId;
      void api<Wiki>(`/api/wiki/${encodeURIComponent(id)}`, { signal: controller.signal })
        .then((value) => {
          if (
            active &&
            !controller.signal.aborted &&
            version === selectionVersion.current &&
            gen === workspaceGen.current &&
            selectedIdRef.current === id
          ) {
            setSelected(value);
          }
        })
        .catch((e) => {
          if (
            !active ||
            controller.signal.aborted ||
            version !== selectionVersion.current ||
            gen !== workspaceGen.current ||
            selectedIdRef.current !== id
          )
            return;
          if ((e as { name?: string } | null)?.name === 'AbortError') return;
          if (isWikiRevokedError(e)) {
            emitSourceRevoked({ kind: 'wiki', id });
          }
        });
    };
    window.addEventListener('wiki:refresh', refreshSelected);
    return () => {
      active = false;
      refreshAbortRef.current?.abort();
      window.removeEventListener('wiki:refresh', refreshSelected);
    };
  }, [selectedId]);

  useEffect(() => {
    const onSourceRevoked = () => {
      workspaceGen.current += 1;
      listVersion.current += 1;
      selectionVersion.current += 1;
      listAbortRef.current?.abort();
      detailAbortRef.current?.abort();
      refreshAbortRef.current?.abort();
      rawAbortRef.current?.abort();
      reviewAbortRef.current?.abort();
      saveReadbackAbortRef.current?.abort();
      explicitOpenIdRef.current = null;
      selectedIdRef.current = null;
      pendingCreate.current = false;
      pendingCreatePreset.current = null;
      setSelected(null);
      setSelectedId(null);
      setItems([]);
      setCategoryCounts({});
      setRaws([]);
      setForm(null);
      setBaseRevision(null);
      setDetailTarget(null);
      setInspectionCitation(null);
      setDeleteTarget(null);
      setDeleteReferences([]);
      setNotice('');
      setError(REVOKED_WIKI_NOTICE);
      onRevokeSelectionClear.current?.();
      const myGen = workspaceGen.current;
      void refreshList()
        .catch((e) => {
          if ((e as { name?: string } | null)?.name === 'AbortError') return;
          if (myGen === workspaceGen.current) setError(e instanceof Error ? e.message : '无法读取 Wiki 列表。');
        })
        .finally(() => {
          if (myGen === workspaceGen.current) setLoading(false);
        });
      void refreshRaws().catch(() => undefined);
    };
    window.addEventListener('workspace-source-revoked', onSourceRevoked);
    return () => {
      window.removeEventListener('workspace-source-revoked', onSourceRevoked);
      listAbortRef.current?.abort();
      detailAbortRef.current?.abort();
      refreshAbortRef.current?.abort();
      rawAbortRef.current?.abort();
      reviewAbortRef.current?.abort();
      saveReadbackAbortRef.current?.abort();
    };
  }, [refreshList, refreshRaws]);

  useEffect(() => {
    const begin = () => startCreate();
    window.addEventListener('wiki:new', begin);
    return () => window.removeEventListener('wiki:new', begin);
  }, [schema]);

  useEffect(() => {
    const openGenerator = () => setActiveSubView('raw-to-wiki');
    window.addEventListener('wiki:generate', openGenerator);
    return () => window.removeEventListener('wiki:generate', openGenerator);
  }, []);

  const runLint = useCallback(async () => {
    setLintBusy(true);
    setLintError('');
    try {
      setLintResult(await api<WikiLintResult>('/api/wiki-lint'));
    } catch (e) {
      setLintError(e instanceof Error ? e.message : 'Lint 运行失败。');
    } finally {
      setLintBusy(false);
    }
  }, []);
  useEffect(() => {
    if (!initialCheck) return;
    setActiveSubView(initialCheck.view);
    if (initialCheck.view === 'active-check') setHasOpenedInspection(true);
    initialCheckTab.current?.focus();
    if (initialCheck.view === 'lint') void runLint();
  }, [initialCheck, runLint]);

  useEffect(() => {
    const lint = () => {
      setActiveSubView('lint');
      void runLint();
    };
    window.addEventListener('wiki:lint', lint);
    return () => {
      window.removeEventListener('wiki:lint', lint);
    };
  }, [runLint]);
  useEffect(() => {
    if (!initialOpenId) return;
    setActiveSubView('overview');
    setForm(null);
    setInspectionCitation(null);
    setError('');
    setNotice('');
    const id = initialOpenId;
    setDetailTarget({ id });
    explicitOpenIdRef.current = id;
    selectId(id);
    const mySelVersion = selectionVersion.current;
    const myGen = workspaceGen.current;
    let active = true;
    api<Wiki>(`/api/wiki/${encodeURIComponent(id)}`)
      .then((value) => {
        if (
          active &&
          selectedIdRef.current === id &&
          selectionVersion.current === mySelVersion &&
          workspaceGen.current === myGen
        )
          setSelected(value);
      })
      .catch((e) => {
        if (
          !active ||
          selectedIdRef.current !== id ||
          selectionVersion.current !== mySelVersion ||
          workspaceGen.current !== myGen
        )
          return;
        if (isWikiRevokedError(e)) {
          emitSourceRevoked({ kind: 'wiki', id });
          return;
        }
        setError('这条最近知识记录对应的 Wiki 已不存在或无法读取，请从知识库列表选择有效页面。');
      })
      .finally(() => {
        if (active) onInitialOpenHandled?.();
      });
    return () => {
      active = false;
    };
  }, [initialOpenId, onInitialOpenHandled]);

  useEffect(() => {
    const panel = detailPanel.current;
    if (activeSubView !== 'overview' || !detailTarget || selected?.id !== detailTarget.id || !panel) return;
    if (detailTarget.edit && !form) {
      startEdit(selected);
      return;
    }
    if (!detailTarget.edit && form) return;
    panel.focus({ preventScroll: true });
    const evidence = panel.querySelector('[data-inspection-evidence]');
    if (evidence) evidence.scrollIntoView({ block: 'center' });
    else panel.scrollIntoView({ block: 'start' });
    setDetailTarget(null);
  }, [activeSubView, detailTarget, selected, form]);

  useEffect(() => {
    let active = true;
    drafts({ status: 'pending_confirmation' })
      .then((value) => {
        if (active) setPendingDrafts(value);
      })
      .catch(() => {
        if (active) setExtractError('无法读取待审核草稿，请重试或刷新。');
      });
    return () => {
      active = false;
    };
  }, []);
  const generateFromRaw = async (raw: RawSummary) => {
    if (raw.origin) {
      setExtractError('Meeting 来源仅限本机，不可发送给 AI。');
      return;
    }
    const requestedPageGeneration = navigationGeneration;
    setExtractError('');
    setExtractingRawId(raw.id);
    try {
      const state = processing[raw.id];
      if (state?.status === 'pending_confirmation' && state.draftId) {
        onOpenDraft?.(state.draftId);
        return;
      }
      if (modelDisabled && state?.status !== 'processing') return;
      const job = await startExtract(raw.id);
      onJobStarted?.(job, requestedPageGeneration);
    } catch (problem) {
      setExtractError(problem instanceof Error ? problem.message : '无法启动知识提取。');
    } finally {
      setExtractingRawId(null);
    }
  };
  useEffect(() => {
    let active = true;
    knowledgeWorkflows()
      .then((items) => {
        if (active)
          setPendingWorkflows(
            items.filter((item) => item.status === 'pending_confirmation' || item.status === 'conflict'),
          );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  const activeTemplate = useMemo(() => (form ? schema?.pageTemplates[form.type] : undefined), [form, schema]);
  const createBase = (preset?: WikiCreatePreset): WikiForm => {
    const type: WikiType = preset?.type ?? 'concept';
    return {
      title: '',
      type,
      category: preset?.category ?? 'industry_basics',
      sources: [],
      tags: preset?.tags ? [...preset.tags] : [],
      aliases: [],
      knowledge_status: 'needs_verification',
      confidence: 'low',
      source_level: 'D',
      review_status: 'reviewed',
      body: templateBody(schema, type),
    };
  };
  function sanitizePreset(input?: unknown): WikiCreatePreset | undefined {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
    if (typeof Event !== 'undefined' && input instanceof Event) return undefined;
    if ('nativeEvent' in (input as Record<string, unknown>)) return undefined;
    const raw = input as WikiCreatePreset;
    const preset: WikiCreatePreset = {};
    if (typeof raw.category === 'string') preset.category = raw.category;
    if (typeof raw.type === 'string') preset.type = raw.type;
    if (Array.isArray(raw.tags)) preset.tags = raw.tags.filter((tag): tag is string => typeof tag === 'string');
    return Object.keys(preset).length ? preset : undefined;
  }
  function startCreate(presetInput?: WikiCreatePreset) {
    const preset = sanitizePreset(presetInput);
    detailAbortRef.current?.abort();
    onDetailLoadErrorRef.current?.(selectedIdRef.current ?? '');
    setActiveSubView('overview');
    setDetailTarget(null);
    explicitOpenIdRef.current = null;
    selectionVersion.current += 1;
    setError('');
    setNotice('');
    setBaseRevision(null);
    if (!schema) {
      pendingCreate.current = true;
      pendingCreatePreset.current = preset ?? null;
      setForm(null);
      return;
    }
    pendingCreate.current = false;
    pendingCreatePreset.current = null;
    setForm(createBase(preset));
    detailPanel.current?.focus?.({ preventScroll: true });
    detailPanel.current?.scrollIntoView?.({ block: 'start' });
  }
  function startCreateForStep(stepId: LearningStepId) {
    startCreate(LEARNING_STEP_PRESETS[stepId]);
  }
  function startEdit(item: Wiki) {
    detailAbortRef.current?.abort();
    onDetailLoadErrorRef.current?.(selectedIdRef.current ?? '');
    setError('');
    setNotice('');
    setBaseRevision(item.revision);
    const {
      id: _id,
      created: _created,
      updated: _updated,
      revision: _revision,
      domain: _domain,
      links: _links,
      ...fields
    } = item;
    delete fields.freshness;
    delete fields.backlinks;
    setForm(fields);
  }
  const chooseItem = (id: string) => {
    setDetailTarget(null);
    setInspectionCitation(null);
    onInitialAuditHandled?.();
    explicitOpenIdRef.current = null;
    setForm(null);
    if (selectedIdRef.current !== id) setSelected(null);
    setError('');
    setNotice('');
    selectId(id);
  };
  const openWiki = (id: string, citation?: AnswerCitation, options?: { forceReload?: boolean }) => {
    const sameSelected = selectedIdRef.current === id;
    chooseItem(id);
    explicitOpenIdRef.current = id;
    setInspectionCitation(citation ?? null);
    setDetailTarget({ id });
    setActiveSubView('overview');
    if (options?.forceReload && sameSelected) {
      setDetailReload((previous) => previous + 1);
    }
  };
  const applyReview = (page: Wiki) => {
    setSelected((current) =>
      current?.id === page.id && current.revision <= page.revision
        ? { ...page, links: current.links, backlinks: current.backlinks }
        : current,
    );
    setReviewChange((previous) => previous + 1);
    if (activeSubView === 'lint') void runLint();
    else setLintResult(null);
  };
  const refreshReviewPage = async (id: string) => {
    reviewAbortRef.current?.abort();
    const controller = new AbortController();
    reviewAbortRef.current = controller;
    const version = selectionVersion.current;
    const gen = workspaceGen.current;
    try {
      const page = await api<Wiki>(`/api/wiki/${encodeURIComponent(id)}`, { signal: controller.signal });
      if (
        !controller.signal.aborted &&
        version === selectionVersion.current &&
        gen === workspaceGen.current &&
        selectedIdRef.current === id
      ) {
        setSelected(page);
      }
    } catch (e) {
      if (
        controller.signal.aborted ||
        (e as { name?: string } | null)?.name === 'AbortError' ||
        version !== selectionVersion.current ||
        gen !== workspaceGen.current ||
        selectedIdRef.current !== id
      )
        return;
      if (isWikiRevokedError(e)) {
        emitSourceRevoked({ kind: 'wiki', id });
        return;
      }
      setSelected(null);
      setError('这条 Wiki 已不存在或当前无法访问。');
    }
  };
  const openLintEditor = (id: string) => {
    openWiki(id);
    setDetailTarget({ id, edit: true });
    setSelected(null);
    setDetailReload((previous) => previous + 1);
  };
  const switchSubView = (view: WikiSubView) => {
    if (view !== 'ask') window.sessionStorage.removeItem(wikiQuestionResumeKey);
    setActiveSubView(view);
    if (view === 'ask') setHasOpenedAsk(true);
    if (view === 'active-check') setHasOpenedInspection(true);
    if (view === 'lint' && !lintResult && !lintBusy && !lintError) void runLint();
  };
  const setField = <K extends keyof WikiForm>(key: K, value: WikiForm[K]) =>
    setForm((current) => (current ? { ...current, [key]: value } : current));

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!form) return;
    setError('');
    setNotice('');
    if (!hasSectionContent(form.body)) {
      setError('请在页面模板至少填写一段内容后保存。');
      return;
    }
    if (form.type === 'source' && form.sources.length !== 1) {
      setError('来源摘要需要选择且只选择一条 Raw。');
      return;
    }
    if (form.type === 'synthesis' && form.sources.length < 2) {
      setError('综合整理至少需要选择两条 Raw 来源。');
      return;
    }
    if (
      (form.knowledge_status === 'verified' || form.knowledge_status === 'source_supported') &&
      form.sources.length === 0
    ) {
      setError('此状态需要关联有效的 Raw 来源。');
      return;
    }
    if (form.knowledge_status === 'verified' && form.review_status !== 'reviewed') {
      setError('已核实知识必须标记为已人工审核。');
      return;
    }
    const targetId = baseRevision === null ? null : selectedId;
    const selectionAtSave = selectionVersion.current;
    const genAtSave = workspaceGen.current;
    let savedId: string | null = null;
    setBusy(true);
    try {
      const saved =
        baseRevision === null
          ? await api<Wiki>('/api/wiki', { method: 'POST', body: JSON.stringify(form) })
          : await api<Wiki>(`/api/wiki/${targetId}`, {
              method: 'PUT',
              body: JSON.stringify({ ...form, baseRevision }),
            });
      savedId = saved.id;
      if (workspaceGen.current !== genAtSave) return;
      saveReadbackAbortRef.current?.abort();
      const readbackController = new AbortController();
      saveReadbackAbortRef.current = readbackController;
      const fullDetail = await api<Wiki>(`/api/wiki/${saved.id}`, { signal: readbackController.signal });
      if (readbackController.signal.aborted || workspaceGen.current !== genAtSave) return;
      if (selectionVersion.current === selectionAtSave) {
        explicitOpenIdRef.current = null;
        setForm(null);
        selectId(saved.id);
        setSelected(fullDetail);
        setDetailLoadSeq((prev) => prev + 1);
      }
      setNotice('Wiki 已保存。');
      await refreshList();
      onChanged();
    } catch (e) {
      if ((e as { name?: string } | null)?.name === 'AbortError') return;
      if (workspaceGen.current !== genAtSave) return;
      const revokedId = savedId ?? targetId;
      if (revokedId && isWikiRevokedError(e)) {
        emitSourceRevoked({ kind: 'wiki', id: revokedId });
        return;
      }
      setError(e instanceof Error ? e.message : '保存失败。');
    } finally {
      setBusy(false);
    }
  };

  const deleteCheckInFlight = useRef(false);
  const requestDelete = async (item: WikiSummary) => {
    if (busy || deleteCheckInFlight.current) return;
    deleteCheckInFlight.current = true;
    const selectionAtRequest = selectionVersion.current;
    const genAtRequest = workspaceGen.current;
    setError('');
    setNotice('');
    try {
      const result = await api<{ items: Array<{ id: string; title: string }> }>(`/api/wiki/${item.id}/references`);
      if (selectionVersion.current !== selectionAtRequest || workspaceGen.current !== genAtRequest) return;
      setDeleteReferences(result.items);
      setDeleteTarget(item);
    } catch (e) {
      if (selectionVersion.current === selectionAtRequest && workspaceGen.current === genAtRequest)
        setError(e instanceof Error ? e.message : '读取关联页面失败。');
    } finally {
      deleteCheckInFlight.current = false;
    }
  };
  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const genAtDelete = workspaceGen.current;
    setError('');
    setBusy(true);
    try {
      await api(`/api/wiki/${deleteTarget.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ baseRevision: deleteTarget.revision }),
      });
      if (workspaceGen.current !== genAtDelete) return;
      explicitOpenIdRef.current = null;
      setDeleteTarget(null);
      selectId(null);
      setSelected(null);
      setNotice('Wiki 已移到回收区。');
      const next = await refreshList();
      if (workspaceGen.current !== genAtDelete) return;
      if (next && next[0]) selectId(next[0].id);
      onChanged();
    } catch (e) {
      if (workspaceGen.current !== genAtDelete) return;
      setError(e instanceof Error ? e.message : '删除失败。');
    } finally {
      setBusy(false);
    }
  };
  return {
    activeSubView,
    hasOpenedAsk,
    hasOpenedInspection,
    initialInspectionId,
    initialCheckTab,
    schema,
    reviewOpen,
    setReviewOpen,
    reviewChange,
    items,
    selectedId,
    lintResult,
    lintBusy,
    lintError,
    busy,
    runLint,
    openLintEditor,
    openWiki,
    applyReview,
    switchSubView,
    startCreate,
    startCreateForStep,
    deleteTarget,
    deleteReferences,
    setDeleteTarget,
    confirmDelete,
    chooseItem,
    error,
    setError,
    notice,
    setNotice,
    pendingWorkflows,
    pendingDrafts,
    query,
    updateQuery,
    categoryCounts,
    category,
    updateCategory,
    loading,
    detailPanel,
    form,
    raws,
    baseRevision,
    activeTemplate,
    setField,
    setForm,
    save,
    detailTarget,
    detailLoadSeq,
    selected,
    inspectionCitation,
    startEdit,
    requestDelete,
    refreshReviewPage,
    setActiveSubView,
    modelDisabled,
    extractError,
    processing,
    extractingRawId,
    generateFromRaw,
  };
}

export type WikiWorkspace = ReturnType<typeof useWikiWorkspace>;
