import { wikiQuestionResumeKey } from '../../api/wiki';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { AnswerCitation } from '../../../services/wiki/question-input';
import type {
  ExtractionJob,
  KnowledgeWorkflowSummary,
  RawProcessingState,
  RawListItem,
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
  type WikiManageView,
  type WikiRouteEntry,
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
  entry,
  onViewChange,
  onNavigation,
  rawSummaries,
  summaryRevision = 0,
  onDetailLoadError,
  initialOpenId,
  initialCheck: requestedCheck,
  onInitialAuditHandled,
  onInitialOpenHandled,
  processing = {},
  onJobStarted,
  navigationGeneration = 0,
  onOpenDraft,
}: {
  onChanged: () => void;
  entry?: WikiRouteEntry;
  onViewChange?: (entry: WikiRouteEntry) => void;
  onNavigation: () => void;
  rawSummaries?: RawListItem[];
  summaryRevision?: number;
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
  const initialCheck = requestedCheck ?? entry?.check;
  const openId = initialOpenId ?? entry?.wikiId;
  const [activeSubView, changeSubView] = useState<WikiSubView>(() =>
    initialCheck
      ? 'manage'
      : openId
        ? 'overview'
        : (entry?.view ?? (window.sessionStorage.getItem(wikiQuestionResumeKey) ? 'ask' : 'hub')),
  );
  const [manageView, setManageView] = useState<WikiManageView>(initialCheck?.view ?? entry?.manageView ?? 'overview');
  const [hasOpenedAsk, setHasOpenedAsk] = useState(activeSubView === 'ask');
  const [initialInspectionId, setInitialInspectionId] = useState(
    initialCheck?.view === 'active-check' ? initialCheck.inspectionId : undefined,
  );
  const initialCheckTab = useRef<HTMLButtonElement>(null);
  const [inspectionCitation, setInspectionCitation] = useState<AnswerCitation | null>(null);
  const [detailTarget, setDetailTarget] = useState<{ id: string; edit?: boolean } | null>(null);
  const [detailReload, setDetailReload] = useState(0);
  const [detailLoadSeq, setDetailLoadSeq] = useState(0);
  const detailPanel = useRef<HTMLElement>(null);
  const [schema, setSchema] = useState<WikiSchema | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewChange, setReviewChange] = useState(0);
  const [fallbackRaws, setFallbackRaws] = useState<RawSummary[]>([]);
  const [revokedRawSummaries, setRevokedRawSummaries] = useState<RawListItem[]>();
  const raws = rawSummaries !== revokedRawSummaries ? (rawSummaries ?? fallbackRaws) : fallbackRaws;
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
  const [listError, setListError] = useState('');
  const [listRevision, setListRevision] = useState(0);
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

  const readingWiki = activeSubView === 'overview';
  const managing = activeSubView === 'manage';
  const showReviewQueue = readingWiki || (managing && manageView === 'overview');
  const needsSchema =
    readingWiki ||
    managing ||
    activeSubView === 'map' ||
    (activeSubView === 'hub' && Object.keys(categoryCounts).length > 0);
  const needsWikiList =
    readingWiki || activeSubView === 'hub' || activeSubView === 'map' || (managing && manageView === 'active-check');
  const listQuery = readingWiki ? query : '';
  const listCategory = readingWiki ? category : '';

  const refreshList = useCallback(
    async (controller = new AbortController()) => {
      listAbortRef.current?.abort();
      listAbortRef.current = controller;
      const { signal } = controller;
      const params = new URLSearchParams({ summary: 'true' });
      if (listQuery.trim()) params.set('q', listQuery.trim());
      if (listCategory) params.set('category', listCategory);
      const data = await api<{ items: WikiSummary[]; categoryCounts: Record<string, number> }>(
        '/api/wiki?' + params.toString(),
        { signal },
      );
      if (signal.aborted) return null;
      setItems(data.items);
      setCategoryCounts(data.categoryCounts);
      return data.items;
    },
    [listQuery, listCategory],
  );

  const loadSchema = needsSchema && !schema;
  useEffect(() => {
    if (!loadSchema) return;
    const controller = new AbortController();
    void api<WikiSchema>('/api/wiki/schema', { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setSchema(value);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '无法读取 Wiki 规则。');
      });
    return () => controller.abort();
  }, [loadSchema]);
  const loadFallbackRaws = (readingWiki || managing) && rawSummaries === undefined;
  const refreshRaws = useCallback(async (controller = new AbortController()) => {
    rawAbortRef.current?.abort();
    rawAbortRef.current = controller;
    const { items } = await api<{ items: RawSummary[] }>('/api/raw?summary=true', { signal: controller.signal });
    if (!controller.signal.aborted) setFallbackRaws(items);
  }, []);
  useEffect(() => {
    if (!loadFallbackRaws) return;
    const controller = new AbortController();
    void refreshRaws(controller).catch((e) => {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '无法读取原始资料。');
    });
    return () => controller.abort();
  }, [loadFallbackRaws, refreshRaws]);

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
    if (!needsWikiList) return;
    const controller = new AbortController();
    setLoading(true);
    setListError('');
    const timer = window.setTimeout(
      async () => {
        try {
          const next = await refreshList(controller);
          if (!next || !readingWiki) return;
          const requestedId = selectedIdRef.current;
          if (
            requestedId &&
            (next.some((item) => item.id === requestedId) || explicitOpenIdRef.current === requestedId)
          )
            return;
          const first = next[0];
          selectId(first?.id ?? null);
          if (!first) setSelected(null);
        } catch (e) {
          if (!controller.signal.aborted) setListError(e instanceof Error ? e.message : '无法读取 Wiki 列表。');
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
      },
      readingWiki ? 80 : 0,
    );
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [needsWikiList, readingWiki, refreshList, listRevision, summaryRevision]);

  useEffect(() => {
    detailAbortRef.current?.abort();
    if (!readingWiki || !selectedId) {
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
  }, [readingWiki, selectedId, detailReload]);

  useEffect(() => {
    if (!readingWiki) return;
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
  }, [readingWiki, selectedId]);

  useEffect(() => {
    const onSourceRevoked = () => {
      workspaceGen.current += 1;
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
      setRevokedRawSummaries(rawSummaries);
      setFallbackRaws([]);
      setForm(null);
      setBaseRevision(null);
      setDetailTarget(null);
      setInspectionCitation(null);
      setDeleteTarget(null);
      setDeleteReferences([]);
      setNotice('');
      setError(REVOKED_WIKI_NOTICE);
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
    return () => window.removeEventListener('workspace-source-revoked', onSourceRevoked);
  }, [rawSummaries, refreshList, refreshRaws]);

  useEffect(
    () => () => {
      listAbortRef.current?.abort();
      detailAbortRef.current?.abort();
      refreshAbortRef.current?.abort();
      rawAbortRef.current?.abort();
      reviewAbortRef.current?.abort();
      saveReadbackAbortRef.current?.abort();
    },
    [],
  );

  useEffect(() => {
    const begin = () => startCreate();
    window.addEventListener('wiki:new', begin);
    return () => window.removeEventListener('wiki:new', begin);
  }, [schema]);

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
  const persistView = useCallback(
    (next: WikiRouteEntry) => {
      onNavigation();
      changeSubView(next.view);
      if (next.view === 'ask') setHasOpenedAsk(true);
      onViewChange?.(next);
    },
    [onNavigation, onViewChange],
  );
  useLayoutEffect(() => {
    if (initialCheck) {
      changeSubView('manage');
      setManageView(initialCheck.view);
      setInitialInspectionId(initialCheck.view === 'active-check' ? initialCheck.inspectionId : undefined);
    } else if (openId) {
      changeSubView('overview');
    } else if (entry) {
      changeSubView(entry.view);
      if (entry.view === 'ask') setHasOpenedAsk(true);
      if (entry.view === 'manage') {
        setManageView(entry.manageView ?? 'overview');
        setInitialInspectionId(undefined);
      }
    }
  }, [entry, initialCheck, openId, navigationGeneration]);
  useEffect(() => {
    if (!initialCheck) return;
    initialCheckTab.current?.focus();
    if (initialCheck.view === 'lint') void runLint();
  }, [initialCheck, runLint, navigationGeneration]);

  useEffect(() => {
    const generate = () => {
      setManageView('raw-to-wiki');
      persistView({ view: 'manage', manageView: 'raw-to-wiki' });
    };
    const ask = () => persistView({ view: 'ask' });
    const lint = () => {
      setManageView('lint');
      persistView({ view: 'manage', manageView: 'lint' });
      void runLint();
    };
    window.addEventListener('wiki:generate', generate);
    window.addEventListener('wiki:ask', ask);
    window.addEventListener('wiki:lint', lint);
    return () => {
      window.removeEventListener('wiki:generate', generate);
      window.removeEventListener('wiki:ask', ask);
      window.removeEventListener('wiki:lint', lint);
    };
  }, [persistView, runLint]);
  useLayoutEffect(() => {
    if (!openId) return;
    setForm(null);
    setInspectionCitation(null);
    setError('');
    setNotice('');
    setDetailTarget({ id: openId });
    explicitOpenIdRef.current = openId;
    selectId(openId);
    onInitialOpenHandled?.();
  }, [openId, onInitialOpenHandled, navigationGeneration]);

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
    if (!showReviewQueue) return;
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
  }, [showReviewQueue, summaryRevision]);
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
    if (!showReviewQueue) return;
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
  }, [showReviewQueue, summaryRevision]);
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
  function startCreate(preset?: WikiCreatePreset) {
    detailAbortRef.current?.abort();
    onDetailLoadErrorRef.current?.(selectedIdRef.current ?? '');
    persistView({ view: 'overview' });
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
    onNavigation();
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
  const openWiki = (
    id: string,
    citation?: AnswerCitation,
    options?: { forceReload?: boolean; focusDetail?: boolean },
  ) => {
    const sameSelected = selectedIdRef.current === id;
    chooseItem(id);
    explicitOpenIdRef.current = id;
    setInspectionCitation(citation ?? null);
    if (options?.focusDetail !== false) setDetailTarget({ id });
    persistView({ view: 'overview', wikiId: id });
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
    if (managing && manageView === 'lint') void runLint();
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
    if (view === 'manage') setManageView('overview');
    persistView({ view });
  };
  const switchManageView = (view: WikiManageView) => {
    setManageView(view);
    persistView({ view: 'manage', manageView: view });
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
    manageView,
    switchManageView,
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
    listError,
    retryList: () => setListRevision((value) => value + 1),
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
    modelDisabled,
    extractError,
    processing,
    extractingRawId,
    generateFromRaw,
  };
}

export type WikiWorkspace = ReturnType<typeof useWikiWorkspace>;
