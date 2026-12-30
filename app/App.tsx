import { WorkspaceMotionProvider, ToastProvider, FloatingToastViewport, BlurSwap, SlidingIndicator } from './motion';
import { InspectorDrawer, openWorkspaceSearch } from './components/InspectorDrawer';
import './inspector.css';
import type { RawCitationTarget } from './components/WikiQuestionPanel';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { HomeAction } from '../services/home/actions';
import type {
  CandidateFilter,
  ExtractionJob,
  Raw,
  RawListItem,
  RawProcessingState,
  Stats,
  WeeklyReviewTarget,
} from './api';
import { api, extractionJob, rawProcessing } from './api';
import { useLatestAsync } from './hooks/useLatestAsync';
import { parseLocation, type AppPage } from './router/routes';
import { useAppRoute, type AppRouteTarget } from './router/useAppRoute';
import { defaultHomeFilters } from './pages/home/homeFilters';
import type { WorkspaceTab } from './pages/product-blueprint/BlueprintWorkspace';
import type { WikiCheckEntry, WikiRouteEntry } from './pages/wiki/wikiShared';
import { startVisibilityPolling } from './hooks/visibilityPolling';
import type { AutomationTab } from './components/automation/automationMeta';
import { Icon } from './components/Icon';
import { Brand } from './components/Brand';
import { RecoveryNotice } from './components/RecoveryNotice';
import { QuickCaptureDialog } from './components/QuickCaptureDialog';

const loadNewsPage = () => import('./pages/NewsPage').then((module) => ({ default: module.NewsPage }));
const NewsPage = lazy(loadNewsPage);
const loadWikiPage = () => import('./pages/WikiPage').then((module) => ({ default: module.WikiPage }));
const WikiPage = lazy(loadWikiPage);
const loadSettingsPage = () => import('./pages/SettingsPage').then((module) => ({ default: module.SettingsPage }));
const SettingsPage = lazy(loadSettingsPage);
const loadDraftReviewPage = () =>
  import('./pages/DraftReviewPage').then((module) => ({ default: module.DraftReviewPage }));
const DraftReviewPage = lazy(loadDraftReviewPage);
const loadKnowledgeWorkflowPage = () =>
  import('./pages/KnowledgeWorkflowPage').then((module) => ({ default: module.KnowledgeWorkflowPage }));
const KnowledgeWorkflowPage = lazy(loadKnowledgeWorkflowPage);
const loadPromptLibraryPage = () =>
  import('./pages/PromptLibraryPage').then((module) => ({ default: module.PromptLibraryPage }));
const PromptLibraryPage = lazy(loadPromptLibraryPage);
const loadMeetingPage = () => import('./pages/MeetingPage').then((module) => ({ default: module.MeetingPage }));
const MeetingPage = lazy(loadMeetingPage);
const loadWorkItemsPage = () => import('./pages/WorkItemsPage').then((module) => ({ default: module.WorkItemsPage }));
const WorkItemsPage = lazy(loadWorkItemsPage);
const loadAutomationPage = () =>
  import('./pages/AutomationPage').then((module) => ({ default: module.AutomationPage }));
const AutomationPage = lazy(loadAutomationPage);
const loadProductBlueprintPage = () =>
  import('./pages/ProductBlueprintPage').then((module) => ({ default: module.ProductBlueprintPage }));
const ProductBlueprintPage = lazy(loadProductBlueprintPage);
const HomePage = lazy(() => import('./pages/HomePage').then(({ HomePage }) => ({ default: HomePage })));
const WorkspacePage = lazy(() => import('./pages/WorkspacePage'));

// A lazy destination installs its listeners after the chunk loads.
function RouteAction({ onMount }: { onMount: () => void }) {
  useEffect(onMount);
  return null;
}

const emptyStats: Stats = {
  rawCount: 0,
  wikiCount: 0,
  thisWeekNewCount: 0,
  pendingConfirmationCount: 0,
  openAuditCount: 0,
  promptCount: 0,
  weekStartsOn: '',
};

export function App() {
  return (
    <WorkspaceMotionProvider>
      <ToastProvider>
        <Workspace />
        <FloatingToastViewport />
      </ToastProvider>
    </WorkspaceMotionProvider>
  );
}
function Workspace() {
  const {
    page: routePage,
    pageTitle,
    spaceId,
    navigationGeneration,
    getNavigationGeneration,
    navigate: navigateRoute,
  } = useAppRoute();
  const page = routePage === 'raw' ? 'wiki' : routePage;
  const [rawAnchorCleared, setRawAnchorCleared] = useState(false);
  const formDirty = useRef(false);
  const studioDirty = useRef(false);
  const blueprintBusy = useRef(false);
  const setBlueprintBusy = useCallback((busy: boolean) => {
    blueprintBusy.current = busy;
  }, []);
  const warnUnload = useCallback((event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = '';
  }, []);
  const setDirty = useCallback(
    (dirty: boolean) => {
      formDirty.current = dirty;
      if (dirty || studioDirty.current) window.addEventListener('beforeunload', warnUnload);
      else window.removeEventListener('beforeunload', warnUnload);
    },
    [warnUnload],
  );
  const setStudioDirty = useCallback(
    (dirty: boolean) => {
      studioDirty.current = dirty;
      setDirty(formDirty.current);
    },
    [setDirty],
  );
  const confirmLeave = useCallback(
    (stayInBlueprint = false) =>
      !blueprintBusy.current &&
      ((!formDirty.current && (stayInBlueprint || !studioDirty.current)) ||
        window.confirm('存在未保存的修改，确定离开当前页面吗？')),
    [],
  );
  const [pipelineEntry, setPipelineEntry] = useState<CandidateFilter>();
  const [raws, setRaws] = useState<RawListItem[]>([]);
  const [stats, setStats] = useState<Stats>(emptyStats);
  const [processing, setProcessing] = useState<RawProcessingState[]>([]);
  const [selectedRawId, setSelectedRawId] = useState<string | null>(null);
  const [pendingAudit, setPendingAudit] = useState<{
    wikiId: string;
    auditId: string;
    revision: number;
    wikiRevision: number;
  } | null>(null);
  const [openImport, setOpenImport] = useState(false);
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false);
  const [meetingCreate, setMeetingCreate] = useState(false);
  const [reviewDraftId, setReviewDraftId] = useState<string | null>(null);
  const [workflowId, setWorkflowId] = useState<string | null>(null);
  const wikiEntry = useMemo(() => {
    const entry = window.history.state?.wikiEntry as WikiRouteEntry | undefined;
    return routePage === 'raw'
      ? { ...entry, view: 'raw' as const, rawId: entry?.rawId ?? (window.history.state?.rawId as string | undefined) }
      : routePage === 'wiki'
        ? entry
        : undefined;
  }, [routePage, navigationGeneration, reviewDraftId, workflowId]);
  const [job, setJob] = useState<ExtractionJob | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [jobPollGeneration, setJobPollGeneration] = useState(0);
  const [homeActionsRevision, setHomeActionsRevision] = useState(0);
  const [workItemsRevision, setWorkItemsRevision] = useState(0);
  const [workItemTarget, setWorkItemTarget] = useState<{ id: string; focusMaterials: boolean } | null>(null);
  const [focusReminders, setFocusReminders] = useState(false);
  const [weeklyReviewWeekKey, setWeeklyReviewWeekKey] = useState<string>();
  const [weeklyReviewRequest, setWeeklyReviewRequest] = useState(0);
  const [meetingRequest, setMeetingRequest] = useState(0);
  const [homeFilterState, setHomeFilterState] = useState(defaultHomeFilters);
  const [automationRunEntry, setAutomationRunEntry] = useState<string>();
  const [automationTabEntry, setAutomationTabEntry] = useState<AutomationTab>();
  const [initialLoading, setInitialLoading] = useState(true);
  const [summaryRevision, setSummaryRevision] = useState(0);
  const [rawSelectionGeneration, setRawSelectionGeneration] = useState(0);
  const rawSelectionGenerationRef = useRef(0);
  const rawSelectionRef = useRef<string | null>(null);
  const explicitRawTarget = useRef<string | null>(wikiEntry?.rawId ?? null);
  const extractIntent = useRef<{
    jobId: string;
    rawId: string;
    pageGeneration: number;
    selectionGeneration?: number;
  } | null>(null);

  const { error: loadError, run: runRefresh } = useLatestAsync<void>({
    formatError: (e) => (e instanceof Error ? e.message : '无法连接本地服务。'),
  });

  const bumpRawSelectionGeneration = useCallback(() => {
    rawSelectionGenerationRef.current += 1;
    setRawSelectionGeneration(rawSelectionGenerationRef.current);
    return rawSelectionGenerationRef.current;
  }, []);

  const commitRawSelection = useCallback((id: string | null) => {
    rawSelectionRef.current = id;
    setSelectedRawId(id);
  }, []);

  const selectRaw = useCallback(
    (id: string | null) => {
      explicitRawTarget.current = null;
      bumpRawSelectionGeneration();
      commitRawSelection(id);
    },
    [bumpRawSelectionGeneration, commitRawSelection],
  );

  useLayoutEffect(() => {
    setRawAnchorCleared(false);
    if (wikiEntry?.rawId) {
      explicitRawTarget.current = wikiEntry.rawId;
      commitRawSelection(wikiEntry.rawId);
    }
  }, [wikiEntry, navigationGeneration, commitRawSelection]);

  const refresh = useCallback(
    async (preferredRawId?: string, preserveMissingTarget = false, reportFailure = false) => {
      const selectionGeneration = rawSelectionGenerationRef.current;
      const targetRawId =
        explicitRawTarget.current ?? (preferredRawId === undefined ? rawSelectionRef.current : preferredRawId);
      const preserveMissing = explicitRawTarget.current !== null || preserveMissingTarget;
      let settled = false;
      let failed = false;
      await runRefresh(async ({ signal, isCurrent }) => {
        try {
          const [raw, totals, states] = await Promise.all([
            api<{ items: RawListItem[] }>('/api/raw?summary=true', { signal }),
            api<Stats>('/api/stats', { signal }),
            rawProcessing(),
          ]);
          if (!isCurrent()) return;
          setRaws(raw.items);
          setStats(totals);
          setProcessing(states);
          setSummaryRevision((value) => value + 1);
          if (selectionGeneration === rawSelectionGenerationRef.current) {
            if (targetRawId && raw.items.some((item) => item.id === targetRawId)) commitRawSelection(targetRawId);
            else if (preserveMissing) commitRawSelection(targetRawId ?? null);
            else commitRawSelection(raw.items[0]?.id ?? null);
          }
          settled = true;
        } catch (error) {
          if (isCurrent()) {
            settled = true;
            failed = true;
          }
          throw error;
        }
      });
      if (settled) setInitialLoading(false);
      if (reportFailure && failed) throw new Error('Raw 已保存，列表未能刷新。');
    },
    [commitRawSelection, runRefresh],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.key.toLowerCase() !== 'n') return;
      const active = document.activeElement;
      if (active?.matches('input, textarea, select') || (active instanceof HTMLElement && active.isContentEditable))
        return;
      if (quickCaptureOpen || document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      setQuickCaptureOpen(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [quickCaptureOpen]);

  const onRawCaptured = async (raw: Raw, reportFailure = false) => {
    setRaws((previous) => (previous.some((item) => item.id === raw.id) ? previous : [raw, ...previous]));
    await refresh(undefined, false, reportFailure);
  };

  // B04: while any Raw is being processed, poll its job so the progress is real, and refresh
  // the lists as soon as it settles. Also picks up a job that was already running on reload.
  const observedJobId =
    activeJobId ??
    processing.find((state) => state.recoveryJobId)?.recoveryJobId ??
    processing.find((state) => state.status === 'processing' && state.jobId)?.jobId ??
    null;
  useEffect(() => {
    if (!observedJobId) return;
    let settled = false;
    return startVisibilityPolling(async (signal) => {
      if (settled) return;
      try {
        const next = await extractionJob(observedJobId);
        if (signal.aborted) return;
        setJob(next);
        if (next.execution ? next.execution === 'settled' : next.status !== 'running') {
          settled = true;
          setActiveJobId(null);
          setHomeActionsRevision((value) => value + 1);
          await refresh();
          const intent = extractIntent.current;
          if (
            !next.recovery &&
            next.status === 'completed' &&
            next.draftId &&
            intent?.jobId === next.jobId &&
            intent.pageGeneration === getNavigationGeneration() &&
            (intent.selectionGeneration === undefined ||
              intent.selectionGeneration === rawSelectionGenerationRef.current) &&
            page === 'wiki' &&
            (intent.selectionGeneration === undefined ||
              ((window.history.state?.wikiEntry?.view === 'raw' || window.history.state?.appPage === 'raw') &&
                rawSelectionRef.current === next.rawId))
          ) {
            setReviewDraftId(next.draftId);
            extractIntent.current = null;
          }
        }
      } catch {
        /* a transient read error must not stop the UI */
      }
    }, 1500);
  }, [observedJobId, page, jobPollGeneration, refresh, getNavigationGeneration]);

  useEffect(() => {
    const history = window.history;
    let previous = { url: window.location.href, state: history.state };
    const push = history.pushState;
    const replace = history.replaceState;
    // Keep the full active entry before popstate changes the browser's location.
    const remember = () => {
      previous = { url: window.location.href, state: history.state };
    };
    history.pushState = (...args) => {
      push.apply(history, args);
      remember();
    };
    history.replaceState = (...args) => {
      replace.apply(history, args);
      remember();
    };
    const guard = (event: PopStateEvent) => {
      const stayInBlueprint = parseLocation(window.location, event.state) === 'blueprint';
      if (!confirmLeave(stayInBlueprint)) {
        event.stopImmediatePropagation();
        history.pushState(previous.state, '', previous.url);
        return;
      }
      setDirty(false);
      setReviewDraftId(null);
      setWorkflowId(null);
      setPendingAudit(null);
      setOpenImport(false);
      explicitRawTarget.current = null;
      bumpRawSelectionGeneration();
      remember();
    };
    window.addEventListener('popstate', guard, true);
    return () => {
      window.removeEventListener('popstate', guard, true);
      window.removeEventListener('beforeunload', warnUnload);
      history.pushState = push;
      history.replaceState = replace;
    };
  }, [bumpRawSelectionGeneration, confirmLeave, setDirty, warnUnload]);
  const routeAction = useRef<CustomEvent | null>(null);
  const nav = (
    destination: AppPage,
    preferredRawId?: string,
    target?: AppRouteTarget,
    guardStudio = false,
    requestedWikiEntry?: WikiRouteEntry,
  ): boolean => {
    const overlay = Boolean(reviewDraftId || workflowId);
    if (!target && page === destination && !overlay && (page === 'blueprint' || page === 'prompt')) return true;
    if (!confirmLeave(!guardStudio && page === 'blueprint' && destination === 'blueprint')) return false;
    setDirty(false);
    routeAction.current = null;
    const entry: WikiRouteEntry | undefined =
      destination === 'raw'
        ? { view: 'raw', rawId: preferredRawId, ...requestedWikiEntry }
        : destination === 'wiki'
          ? (requestedWikiEntry ?? { view: 'hub' })
          : undefined;
    if (entry) {
      navigateRoute('wiki', {});
      window.history.replaceState({ ...window.history.state, wikiEntry: entry }, '');
    } else {
      navigateRoute(destination, target);
    }
    setPipelineEntry(undefined);
    setWorkItemTarget(null);
    setFocusReminders(false);
    setWeeklyReviewWeekKey(undefined);
    setAutomationRunEntry(undefined);
    setAutomationTabEntry(undefined);
    setPendingAudit(null);
    setOpenImport(false);
    setMeetingCreate(false);
    setReviewDraftId(null);
    setWorkflowId(null);
    bumpRawSelectionGeneration();
    explicitRawTarget.current = destination === 'raw' && preferredRawId !== undefined ? preferredRawId : null;
    if (explicitRawTarget.current !== null) commitRawSelection(explicitRawTarget.current);
    if (destination === 'home' || destination === 'raw' || destination === 'work')
      void refresh(preferredRawId, preferredRawId !== undefined);
    return true;
  };
  const openSpace = (id?: string) => {
    if (page !== 'workspace' || spaceId !== id) nav('workspace', undefined, { spaceId: id });
  };
  const openWikiCheck = (entry: WikiCheckEntry) =>
    nav('wiki', undefined, undefined, false, { view: 'manage', check: entry });
  const openWikiLint = () => openWikiCheck({ view: 'lint' });
  const openWikiInspection = (inspectionId?: string) => openWikiCheck({ view: 'active-check', inspectionId });
  const openRaw = (id: string, rawCitation?: RawCitationTarget) =>
    nav('raw', id, undefined, false, {
      view: 'raw',
      rawCitation,
      rawOriginal: !!rawCitation,
      returnToWiki: page === 'wiki' && !reviewDraftId && !workflowId,
    });
  const openRawOriginal = (id: string) => nav('raw', id, undefined, false, { view: 'raw', rawOriginal: true });
  const openWiki = (id?: string) =>
    nav('wiki', undefined, undefined, false, id ? { view: 'overview', wikiId: id } : undefined);
  const openWikiTool = (view: 'ask' | 'manage') =>
    nav('wiki', undefined, undefined, false, { view, manageView: view === 'manage' ? 'raw-to-wiki' : undefined });
  const openRawImport = () => {
    if (nav('raw')) setOpenImport(true);
  };
  const openWorkItem = (id: string, focusMaterials = false) => {
    if (!nav('work')) return false;
    setWorkItemTarget({ id, focusMaterials });
    return true;
  };
  const openReminders = () => {
    if (!nav('automation')) return;
    setFocusReminders(true);
  };
  const openWeeklyReview = (weekKey: string) => {
    if (!nav('home')) return;
    setWeeklyReviewWeekKey(weekKey);
    setWeeklyReviewRequest((value) => value + 1);
  };
  const openWeeklyPlan = (weekKey?: string) => {
    return nav(
      'blueprint',
      undefined,
      {
        query: (params) => {
          params.set('blueprintTab', 'weekly');
          if (weekKey) params.set('week', weekKey);
          else params.delete('week');
        },
      },
      true,
    );
  };
  const openBlueprint = (id: string, section?: WorkspaceTab) => {
    return nav(
      'blueprint',
      undefined,
      {
        query: (params) => {
          params.set('blueprint', id);
          params.delete('blueprintTab');
          params.delete('week');
          if (section) params.set('blueprintSection', section);
          else params.delete('blueprintSection');
        },
      },
      true,
    );
  };
  const openMeeting = (id: string) => {
    if (
      !nav('meeting', undefined, {
        query: (params) => {
          params.set('meeting', id);
          params.delete('minuteItem');
          params.delete('minuteView');
        },
      })
    )
      return false;
    setMeetingRequest((value) => value + 1);
    return true;
  };
  const openPrompt = (id?: string) => nav('prompt', undefined, id ? { promptId: id } : undefined);
  const openReviewReference = (target: WeeklyReviewTarget) => {
    const { kind, id } = target;
    if (kind === 'wiki') openWiki(id);
    else if (kind === 'work') openWorkItem(id);
    else if (kind === 'weekly-plan') openWeeklyPlan(target.weekKey);
    else if (kind === 'raw') nav('raw', id);
    else if (kind === 'inspection') openWikiInspection(id);
    else if (kind === 'run' || kind === 'lint') {
      if (!nav('automation')) return;
      setAutomationRunEntry(id);
    }
  };
  const handleJobStarted = (
    started: ExtractionJob,
    requestedPageGeneration = getNavigationGeneration(),
    requestedSelectionGeneration?: number,
  ) => {
    setJobPollGeneration((value) => value + 1);
    setJob(started);
    setActiveJobId(started.jobId);
    if (
      requestedPageGeneration !== getNavigationGeneration() ||
      (requestedSelectionGeneration !== undefined && requestedSelectionGeneration !== rawSelectionGenerationRef.current)
    ) {
      extractIntent.current = null;
      return;
    }
    extractIntent.current = {
      jobId: started.jobId,
      rawId: started.rawId,
      pageGeneration: requestedPageGeneration,
      ...(requestedSelectionGeneration === undefined ? {} : { selectionGeneration: requestedSelectionGeneration }),
    };
    if (!started.recovery && started.status === 'completed' && started.draftId) {
      setReviewDraftId(started.draftId);
      extractIntent.current = null;
    }
  };
  const openHomeAction = (item: HomeAction) => {
    const target = item.target;
    if (item.kind === 'raw-task' && target.rawId) nav('raw', target.rawId);
    else if (item.kind === 'draft' && target.draftId) {
      if (!nav('home')) return;
      setReviewDraftId(target.draftId);
    } else if (item.kind === 'workflow' && target.workflowId) {
      if (!nav('home')) return;
      setWorkflowId(target.workflowId);
    } else if (item.kind === 'audit' && target.wikiId && target.auditId && target.revision && target.wikiRevision) {
      if (!openWiki(target.wikiId)) return;
      setPendingAudit({
        wikiId: target.wikiId,
        auditId: target.auditId,
        revision: target.revision,
        wikiRevision: target.wikiRevision,
      });
    }
  };
  const persistWikiView = useCallback(
    (next: WikiRouteEntry) => {
      const previous = window.history.state?.wikiEntry as WikiRouteEntry | undefined;
      if (previous?.view === next.view && next.view === 'raw') return;
      bumpRawSelectionGeneration();
      if (next.view === 'raw') {
        const id = raws.find((raw) => raw.id === rawSelectionRef.current)?.id ?? raws[0]?.id ?? null;
        explicitRawTarget.current = null;
        setRawAnchorCleared(true);
        commitRawSelection(id);
        next = { ...next, rawId: id ?? undefined };
      }
      window.history.replaceState({ ...window.history.state, appPage: 'wiki', wikiEntry: next }, '');
    },
    [bumpRawSelectionGeneration, commitRawSelection, raws],
  );
  const currentBreadcrumb = workflowId ? '更新与综合审阅' : reviewDraftId ? 'AI 知识整理预览' : pageTitle;
  const canBreadcrumbBack = Boolean(workflowId || reviewDraftId || page === 'news' || page === 'workspace');
  const handleBreadcrumbBack = () => {
    if (workflowId || reviewDraftId) {
      if (!confirmLeave()) return;
      setDirty(false);
      if (workflowId) setWorkflowId(null);
      else setReviewDraftId(null);
    } else if (page === 'news' || page === 'workspace') nav('home');
  };
  const draftBackLabel =
    page === 'home' ? '返回工作台' : page === 'automation' ? '返回自动化' : page === 'wiki' ? '返回知识库' : '返回 Raw';
  const processingById: Record<string, RawProcessingState> = Object.fromEntries(
    processing.map((state) => [state.rawId, state]),
  );
  return (
    <div className="shell">
      <InspectorDrawer
        onNavigate={({ kind, id }) =>
          ({
            raw: (rawId: string) => openRaw(rawId),
            wiki: openWiki,
            work: openWorkItem,
            blueprint: openBlueprint,
            week: openWeeklyPlan,
            meeting: openMeeting,
            prompt: openPrompt,
          })[kind](id)
        }
      />
      <aside className="sidebar">
        <Brand />
        <div className="nav-caption">日常工作</div>
        <nav
          aria-label="主导航"
          onFocus={({ currentTarget, target }) => {
            if (currentTarget.scrollWidth > currentTarget.clientWidth && target.matches(':focus-visible')) {
              target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            }
          }}
        >
          <button className={`nav-item ${page === 'home' ? 'active' : ''}`} onClick={() => nav('home')}>
            {page === 'home' && <SlidingIndicator layoutId="workspace-sidebar-pill" className="nav-item-pill" />}
            <Icon name="home" />
            <span className="nav-label">今日工作</span>
          </button>
          <button
            type="button"
            className={`nav-item ${page === 'workspace' ? 'active' : ''}`}
            aria-current={page === 'workspace' ? 'page' : undefined}
            onClick={() => openSpace()}
          >
            {page === 'workspace' && <SlidingIndicator layoutId="workspace-sidebar-pill" className="nav-item-pill" />}
            <Icon name="file" />
            <span className="nav-label">工作空间</span>
          </button>
          <button
            onMouseEnter={() => void loadWorkItemsPage().catch(() => {})}
            className={`nav-item ${page === 'work' ? 'active' : ''}`}
            onClick={() => nav('work')}
          >
            {page === 'work' && <SlidingIndicator layoutId="workspace-sidebar-pill" className="nav-item-pill" />}
            <Icon name="work" />
            <span className="nav-label">工作事项</span>
          </button>
          <button
            onMouseEnter={() => void loadProductBlueprintPage().catch(() => {})}
            className={`nav-item ${page === 'blueprint' ? 'active' : ''}`}
            onClick={() => nav('blueprint')}
          >
            {page === 'blueprint' && <SlidingIndicator layoutId="workspace-sidebar-pill" className="nav-item-pill" />}
            <Icon name="blueprint" />
            <span className="nav-label">产品构想</span>
          </button>
          <button
            onMouseEnter={() => void loadAutomationPage().catch(() => {})}
            className={`nav-item ${page === 'automation' ? 'active' : ''}`}
            onClick={() => nav('automation')}
          >
            {page === 'automation' && <SlidingIndicator layoutId="workspace-sidebar-pill" className="nav-item-pill" />}
            <Icon name="automation" />
            <span className="nav-label">自动化</span>
          </button>
          <button
            onMouseEnter={() => void loadWikiPage().catch(() => {})}
            className={`nav-item ${page === 'wiki' ? 'active' : ''}`}
            onClick={() => nav('wiki')}
          >
            {page === 'wiki' && <SlidingIndicator layoutId="workspace-sidebar-pill" className="nav-item-pill" />}
            <Icon name="book" />
            <span className="nav-label">Wiki资料库</span>
          </button>
          <button
            onMouseEnter={() => void loadMeetingPage().catch(() => {})}
            className={`nav-item ${page === 'meeting' ? 'active' : ''}`}
            onClick={() => nav('meeting')}
          >
            {page === 'meeting' && <SlidingIndicator layoutId="workspace-sidebar-pill" className="nav-item-pill" />}
            <Icon name="calendar" />
            <span className="nav-label">会议档案</span>
          </button>
          <button
            onMouseEnter={() => void loadPromptLibraryPage().catch(() => {})}
            className={`nav-item ${page === 'prompt' ? 'active' : ''}`}
            onClick={() => nav('prompt')}
          >
            {page === 'prompt' && <SlidingIndicator layoutId="workspace-sidebar-pill" className="nav-item-pill" />}
            <Icon name="code" />
            <span className="nav-label">Prompt 工作台</span>
          </button>
        </nav>
        <div className="sidebar-bottom">
          <div className="nav-caption">偏好</div>
          <button
            onMouseEnter={() => void loadSettingsPage().catch(() => {})}
            className={`nav-item ${page === 'settings' ? 'active' : ''}`}
            onClick={() => nav('settings')}
          >
            {page === 'settings' && <SlidingIndicator layoutId="workspace-sidebar-pill" className="nav-item-pill" />}
            <Icon name="settings" />
            <span className="nav-label">设置</span>
          </button>
          <div className="local-state">
            <i />
            数据保存在本机
          </div>
        </div>
      </aside>
      <main className="main">
        <RecoveryNotice />
        <header className="topbar">
          <div className="breadcrumb">
            {canBreadcrumbBack ? (
              <button type="button" className="text-button breadcrumb-back" onClick={handleBreadcrumbBack}>
                日常工作
              </button>
            ) : (
              '日常工作'
            )}{' '}
            <span>/</span> <BlurSwap swapKey={currentBreadcrumb}>{currentBreadcrumb}</BlurSwap>
          </div>
          <div className="topbar-actions">
            <button
              type="button"
              className="secondary-button topbar-search-btn"
              aria-label="打开快搜"
              title="打开快搜（Ctrl+K）"
              aria-keyshortcuts="Control+K Meta+K"
              onClick={(e) => openWorkspaceSearch(e.currentTarget)}
            >
              <Icon name="search" />
              <span>搜索</span>
              <kbd aria-hidden="true">Ctrl+K</kbd>
            </button>
            <button
              type="button"
              className="secondary-button topbar-capture-btn"
              title="快速捕获到 Raw（Alt+N）"
              onClick={() => setQuickCaptureOpen(true)}
            >
              快速记一条
            </button>
            <div className="local-badge" title="本地工作区" aria-label="本地工作区">
              <i />
              <span>本地工作区</span>
            </div>
          </div>
        </header>
        {loadError && (
          <div className="global-error" role="alert">
            {loadError}
            <button onClick={() => void refresh()}>重新连接</button>
          </div>
        )}
        <Suspense fallback={<span className="loading-note">正在加载页面…</span>}>
          <div className="workspace-route" key={currentBreadcrumb}>
            {workflowId ? (
              <KnowledgeWorkflowPage
                workflowId={workflowId}
                onBack={handleBreadcrumbBack}
                onDirtyChange={setDirty}
                onOpenRaw={(id) => nav('raw', id)}
                onDone={async () => {
                  setWorkflowId(null);
                  await refresh();
                }}
              />
            ) : reviewDraftId ? (
              <DraftReviewPage
                key={reviewDraftId}
                draftId={reviewDraftId}
                backLabel={draftBackLabel}
                onBack={handleBreadcrumbBack}
                onDirtyChange={setDirty}
                onCommitted={refresh}
                onOpenWorkflow={(id) => {
                  if (confirmLeave()) setWorkflowId(id);
                }}
                onOpenWiki={openWiki}
                onOpenRaw={openRaw}
              />
            ) : (
              <>
                {page === 'home' && (
                  <HomePage
                    onOpenSpace={openSpace}
                    onOpenWeeklyPlan={openWeeklyPlan}
                    initialWeekKey={weeklyReviewWeekKey}
                    reviewRequest={weeklyReviewRequest}
                    filters={homeFilterState}
                    onFilterChange={setHomeFilterState}
                    onOpenBlueprint={openBlueprint}
                    onOpenMeeting={openMeeting}
                    onOpenReviewReference={openReviewReference}
                    onOpenAutomation={() => nav('automation')}
                    onOpenSettings={() => nav('settings')}
                    onOpenReminders={openReminders}
                    onOpenPipeline={(filter) => {
                      if (!nav('automation')) return;
                      setPipelineEntry(filter);
                    }}
                    onOpenNews={() => nav('news')}
                    actionsRevision={homeActionsRevision}
                    workItemsRevision={workItemsRevision}
                    onOpenWorkItem={openWorkItem}
                    onOpenAction={openHomeAction}
                    onCreateMeeting={() => {
                      if (!nav('meeting')) return;
                      setMeetingCreate(true);
                    }}
                    stats={stats}
                    items={raws}
                    onOpenRaw={(id) => nav('raw', id)}
                    onOpenWiki={openWiki}
                    onOpenPrompt={openPrompt}
                    onAskWiki={() => openWikiTool('ask')}
                    onImport={openRawImport}
                    onCreateWiki={() => {
                      if (!nav('wiki')) return;
                      routeAction.current = new CustomEvent('wiki:new');
                    }}
                    onCreatePrompt={() => {
                      if (!nav('prompt')) return;
                      routeAction.current = new CustomEvent('prompt:new');
                    }}
                    onGeneratePrompt={() => {
                      if (!nav('prompt')) return;
                      routeAction.current = new CustomEvent('prompt:generator');
                    }}
                    onLint={openWikiLint}
                    onOpenInspection={openWikiInspection}
                    onOpenWorkflow={setWorkflowId}
                    onGenerateFromRaw={() => openWikiTool('manage')}
                  />
                )}
                {page === 'workspace' && (
                  <WorkspacePage
                    spaceId={spaceId}
                    onOpen={openSpace}
                    onNew={() => openSpace()}
                    onSettings={() => nav('settings')}
                  />
                )}
                {page === 'automation' && (
                  <AutomationPage
                    initialTab={automationTabEntry}
                    initialRunId={automationRunEntry}
                    onOpenWeeklyReview={openWeeklyReview}
                    onOpenWeeklyPlan={openWeeklyPlan}
                    candidateFilter={pipelineEntry}
                    onOpenRaw={(id) => nav('raw', id)}
                    onOpenDraft={(id, returnTab) => {
                      setAutomationTabEntry(returnTab);
                      setReviewDraftId(id);
                    }}
                    onOpenWiki={(id) => openReviewReference({ kind: 'wiki', id })}
                    onOpenLint={openWikiLint}
                    onOpenInspection={openWikiInspection}
                    onOpenWorkItem={openWorkItem}
                    focusReminders={focusReminders}
                  />
                )}
                {page === 'news' && (
                  <NewsPage
                    onOpenSpace={openSpace}
                    onBack={() => nav('home')}
                    onRawChanged={refresh}
                    onOpenDraft={setReviewDraftId}
                    onOpenWiki={(id) => openReviewReference({ kind: 'wiki', id })}
                    onOpenRaw={openRawOriginal}
                  />
                )}
                {page === 'work' && (
                  <WorkItemsPage
                    key={navigationGeneration}
                    initialId={workItemTarget?.id ?? null}
                    initialFocusMaterials={workItemTarget?.focusMaterials}
                    onOpenBlueprint={openBlueprint}
                    raws={raws}
                    onOpenRaw={openRawOriginal}
                    onChanged={() => setWorkItemsRevision((value) => value + 1)}
                  />
                )}
                {page === 'blueprint' && (
                  <ProductBlueprintPage
                    onOpenWeeklyReview={openWeeklyReview}
                    navigationGeneration={navigationGeneration}
                    onOpenWorkItem={openWorkItem}
                    onDirtyChange={setDirty}
                    onStudioDirtyChange={setStudioDirty}
                    onBusyChange={setBlueprintBusy}
                    onOpenRaw={openRawOriginal}
                  />
                )}
                {page === 'wiki' && (
                  <WikiPage
                    onOpenSpace={openSpace}
                    entry={wikiEntry}
                    onViewChange={persistWikiView}
                    onInitialAuditHandled={() => setPendingAudit(null)}
                    initialAudit={pendingAudit}
                    onOpenRaw={openRaw}
                    onChanged={refresh}
                    summary={{ raws, stats, loading: initialLoading, error: loadError, revision: summaryRevision }}
                    processing={processingById}
                    onJobStarted={handleJobStarted}
                    navigationGeneration={navigationGeneration}
                    onOpenDraft={setReviewDraftId}
                    onOpenWorkflow={setWorkflowId}
                    onOpenSettings={() => nav('settings')}
                    rawPageProps={{
                      initialOriginal: !rawAnchorCleared && wikiEntry?.rawOriginal,
                      initialCitation: rawAnchorCleared ? null : wikiEntry?.rawCitation,
                      items: raws,
                      selectedId: selectedRawId,
                      onSelected: (id) => {
                        setRawAnchorCleared(true);
                        selectRaw(id);
                        window.history.replaceState(
                          {
                            ...window.history.state,
                            appPage: 'wiki',
                            wikiEntry: { view: 'raw', rawId: id, returnToWiki: wikiEntry?.returnToWiki },
                          },
                          '',
                        );
                      },
                      onOpenImport: () => setOpenImport(true),
                      onCommitted: onRawCaptured,
                      onBodySaved: (raw) => {
                        setRaws((previous) => previous.map((item) => (item.id === raw.id ? raw : item)));
                        void refresh();
                      },
                      openImport,
                      onCloseImport: () => setOpenImport(false),
                      onDeleted: async (id) => {
                        setRaws((previous) => previous.filter((item) => item.id !== id));
                        if (rawSelectionRef.current === id) selectRaw(null);
                        await refresh();
                      },
                      processing: processingById,
                      job,
                      onJobStarted: handleJobStarted,
                      navigationGeneration,
                      selectionGeneration: rawSelectionGeneration,
                      onOpenDraft: setReviewDraftId,
                      onOpenWorkflow: setWorkflowId,
                      onOpenWiki: openWiki,
                      onRefresh: refresh,
                    }}
                  />
                )}
                {page === 'prompt' && (
                  <PromptLibraryPage
                    selectId={window.history.state?.promptId}
                    selectionRequest={navigationGeneration}
                    onDirtyChange={setDirty}
                    onChanged={refresh}
                    onOpenWiki={(id) => openReviewReference({ kind: 'wiki', id })}
                  />
                )}
                {page === 'meeting' && (
                  <MeetingPage
                    key={meetingRequest}
                    initialCreate={meetingCreate}
                    onRawChanged={refresh}
                    onOpenRaw={(id) => nav('raw', id)}
                  />
                )}
                {page === 'settings' && (
                  <SettingsPage
                    onImported={refresh}
                    onOpenExampleTask={(task) => {
                      if (!nav('prompt')) return;
                      routeAction.current = new CustomEvent('prompt:generator', { detail: { task } });
                    }}
                  />
                )}
              </>
            )}
          </div>
          <RouteAction
            onMount={() => {
              if (routeAction.current) {
                window.dispatchEvent(routeAction.current);
                routeAction.current = null;
              }
            }}
          />
        </Suspense>
        {initialLoading && page === 'home' && <span className="loading-note">正在读取本机资料…</span>}
        {quickCaptureOpen && (
          <QuickCaptureDialog
            onClose={() => setQuickCaptureOpen(false)}
            onCaptured={(raw) => onRawCaptured(raw, true)}
            onOpenRaw={(id) => nav('raw', id)}
          />
        )}
      </main>
    </div>
  );
}
