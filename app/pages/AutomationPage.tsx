import { SlidingIndicator, AnimatedNumber } from '../motion';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { AutomationRun, AutomationRunStatus, AutomationSchedule, CandidateFilter } from '../api';
import {
  ApiError,
  cancelAutomationRun,
  changeAutomationPause,
  editAutomationSchedule,
  runAutomationTask,
  savePipelineSettings,
  testReminderNotification,
  updateReminderSettings,
  updateWeeklyReviewSettings,
} from '../api';
import {
  PipelineSettingsDialog,
  ReminderSettingsDialog,
  ScheduleEditorDialog,
} from '../components/automation/AutomationDialogs';
import { InboxTab } from '../components/automation/InboxTab';
import { RunDetailContent, RunDetailDrawer } from '../components/automation/RunDetailView';
import { RunsTab } from '../components/automation/RunsTab';
import { WorkflowsTab } from '../components/automation/WorkflowsTab';
import {
  createScheduleEditor,
  describeError,
  reminderDeliveryLabels,
  type AutomationTab,
  type InboxCandidateFilter,
  type InboxSection,
  type PipelineSettingsEdit,
  type ReminderEditor,
  type ScheduleEditorState,
} from '../components/automation/automationMeta';
import { useAutomationPolling } from './automation/useAutomationPolling';
import { AutomationSummaryBar } from './automation/AutomationSummaryBar';
import '../automation.css';

const tabOrder: AutomationTab[] = ['workflows', 'inbox', 'runs'];

export function AutomationPage({
  onOpenRaw,
  onOpenDraft,
  onOpenWiki,
  onOpenLint,
  onOpenInspection,
  onOpenWorkItem,
  onOpenWeeklyPlan,
  onOpenWeeklyReview,
  initialTab,
  initialRunId,
  focusReminders,
  candidateFilter,
}: {
  onOpenRaw: (id: string) => void;
  onOpenDraft: (id: string, returnTab?: AutomationTab) => void;
  onOpenWiki?: (id: string) => void;
  onOpenLint?: () => void;
  onOpenInspection?: (id?: string) => void;
  onOpenWorkItem?: (id: string, focusMaterials?: boolean) => void;
  onOpenWeeklyPlan?: (weekKey: string) => void;
  onOpenWeeklyReview?: (weekKey: string) => void;
  initialTab?: AutomationTab;
  initialRunId?: string;
  focusReminders?: boolean;
  candidateFilter?: CandidateFilter;
}) {
  const resolvedInitialTab: AutomationTab =
    initialTab ?? (initialRunId ? 'runs' : candidateFilter || focusReminders ? 'inbox' : 'workflows');

  const [tab, setTab] = useState<AutomationTab>(resolvedInitialTab);
  const handleOpenDraft = (id: string) => onOpenDraft(id, tab);
  const [inboxSection, setInboxSection] = useState<InboxSection>(() => (focusReminders ? 'reminders' : 'candidates'));
  const [inboxFilter, setInboxFilter] = useState<InboxCandidateFilter>(candidateFilter ?? 'all');
  const [inboxFocus, setInboxFocus] = useState<InboxSection | null>(() =>
    focusReminders ? 'reminders' : candidateFilter ? 'candidates' : null,
  );
  const [inboxFocusTick, setInboxFocusTick] = useState(() => (focusReminders || candidateFilter ? 1 : 0));

  const [candidateDate, setCandidateDate] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  const [remindersRevision, setRemindersRevision] = useState(0);
  const [pipelineRevision, setPipelineRevision] = useState(0);
  const [pipelineSettingsRevision, setPipelineSettingsRevision] = useState(0);
  const [weeklyRevision, setWeeklyRevision] = useState(0);

  const [typeFilter, setTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<AutomationRunStatus | ''>('');
  const [limit, setLimit] = useState(50);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(initialRunId ?? null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const runTriggerRef = useRef<HTMLElement | null>(null);

  const [editor, setEditor] = useState<ScheduleEditorState | null>(null);
  const [pipelineSettingsEdit, setPipelineSettingsEdit] = useState<PipelineSettingsEdit | null>(null);
  const [pipelineSettingsPending, setPipelineSettingsPending] = useState(false);
  const [pipelineSettingsWriteError, setPipelineSettingsWriteError] = useState('');
  const [reminderEditor, setReminderEditor] = useState<ReminderEditor | null>(null);
  const [reminderSettingsPending, setReminderSettingsPending] = useState(false);
  const [reminderSettingsFeedback, setReminderSettingsFeedback] = useState<{
    area: 'settings' | 'test';
    text: string;
    error?: boolean;
  } | null>(null);

  const [pauseConfirmation, setPauseConfirmation] = useState<boolean | null>(null);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<{ area: string; message: string } | null>(null);

  const [weeklyPending, setWeeklyPending] = useState(false);
  const [weeklyError, setWeeklyError] = useState('');
  const [weeklyConflict, setWeeklyConflict] = useState(false);

  const showHealth = Boolean(onOpenLint || onOpenInspection);
  const showReminders = Boolean(onOpenWorkItem);

  const prevDeepLink = useRef({ candidateFilter, focusReminders, initialRunId });
  useEffect(() => {
    const prev = prevDeepLink.current;
    prevDeepLink.current = { candidateFilter, focusReminders, initialRunId };
    if (initialRunId && initialRunId !== prev.initialRunId) {
      setSelectedRunId(initialRunId);
      setTab('runs');
    } else if (focusReminders && !prev.focusReminders) {
      setTab('inbox');
      setInboxSection('reminders');
      setInboxFocus('reminders');
      setInboxFocusTick((value) => value + 1);
    } else if (candidateFilter && candidateFilter !== prev.candidateFilter) {
      setInboxFilter(candidateFilter);
      setTab('inbox');
      setInboxSection('candidates');
      setInboxFocus('candidates');
      setInboxFocusTick((value) => value + 1);
    }
  }, [candidateFilter, focusReminders, initialRunId]);

  const {
    status,
    setStatus,
    schedules,
    history,
    setHistory,
    health,
    remindersView,
    setRemindersView,
    candidates,
    setCandidates,
    pipelineSettings,
    setPipelineSettings,
    weeklyList,
    setWeeklyList,
    readErrors,
    setReadErrors,
    detail,
    setDetail,
    tasks,
    hasPipeline,
  } = useAutomationPolling({
    showHealth,
    showReminders,
    refresh,
    remindersRevision,
    pipelineRevision,
    pipelineSettingsRevision,
    weeklyRevision,
    candidateDate,
    typeFilter,
    statusFilter,
    limit,
    selectedRunId,
  });

  useEffect(() => {
    if (!selectedRunId) return;
    detailHeading.current?.scrollIntoView?.({ block: 'nearest' });
    detailHeading.current?.focus();
  }, [selectedRunId, tab]);

  const write = async (area: string, operation: (token: string) => Promise<void>) => {
    if (!status || pending) return;
    setPending(true);
    setActionError(null);
    try {
      await operation(status.writeToken);
    } catch (error) {
      const conflict = area === 'editor' && error instanceof ApiError && error.status === 409;
      setActionError({
        area,
        message: conflict ? '计划已被其他操作修改。你的输入已保留，可先核对最新计划。' : describeError(error),
      });
    } finally {
      setRefresh((value) => value + 1);
      setPending(false);
    }
  };

  const chooseRun = (id: string, run: AutomationRun | null = null, trigger?: HTMLElement | null) => {
    const active = document.activeElement;
    runTriggerRef.current = trigger ?? (active instanceof HTMLElement && active !== document.body ? active : null);
    if (id !== selectedRunId) setDetail(run);
    setSelectedRunId(id);
    setReadErrors((current) => ({ ...current, detail: '' }));
  };

  const closeRunDetail = () => {
    const trigger = runTriggerRef.current;
    runTriggerRef.current = null;
    setSelectedRunId(null);
    setDetail(null);
    if (trigger?.isConnected) trigger.focus();
  };

  const viewInRuns = () => {
    runTriggerRef.current = null;
    setTab('runs');
    setInboxFocus(null);
  };

  const selectTab = (next: AutomationTab) => {
    if (next !== tab) {
      runTriggerRef.current = null;
      setSelectedRunId(null);
      setDetail(null);
    }
    setTab(next);
    setInboxFocus(null);
  };

  const openInbox = (target: InboxSection, filter?: InboxCandidateFilter) => {
    if (filter) setInboxFilter(filter);
    setInboxSection(target);
    setTab('inbox');
    setInboxFocus(target);
    setInboxFocusTick((value) => value + 1);
  };

  const openPipelineSettings = () => {
    if (!pipelineSettings) return;
    setPipelineSettingsWriteError('');
    setPipelineSettingsEdit({ ...pipelineSettings, topics: pipelineSettings.topics.join('\n') });
  };

  const submitPipelineSettings = async (event: FormEvent) => {
    event.preventDefault();
    if (!pipelineSettingsEdit || !status?.writeToken || pipelineSettingsPending) return;
    setPipelineSettingsPending(true);
    setPipelineSettingsWriteError('');
    try {
      const saved = await savePipelineSettings(
        {
          ...pipelineSettingsEdit,
          topics: pipelineSettingsEdit.topics
            .split(/\r?\n/u)
            .map((topic) => topic.trim())
            .filter(Boolean),
        },
        status.writeToken,
      );
      setPipelineSettings(saved);
      setPipelineSettingsEdit(null);
      setPipelineRevision((value) => value + 1);
    } catch (error) {
      const conflict = error instanceof ApiError && error.status === 409;
      setPipelineSettingsWriteError(
        conflict
          ? '流水线设置已被其他操作修改（409 版本冲突）。你的输入已保留，可加载最新设置。'
          : describeError(error),
      );
    } finally {
      setPipelineSettingsPending(false);
      setPipelineSettingsRevision((value) => value + 1);
    }
  };

  const openReminderSettings = () => {
    if (!remindersView) return;
    setReminderSettingsFeedback(null);
    setReminderEditor({
      ...remindersView.settings,
      revision: remindersView.revision,
      staleDays: String(remindersView.settings.staleDays),
      maxToastsPerRun: String(remindersView.settings.maxToastsPerRun),
    });
  };

  const submitReminderSettings = async (event: FormEvent) => {
    event.preventDefault();
    if (!reminderEditor || !status?.writeToken || reminderSettingsPending) return;
    setReminderSettingsPending(true);
    setReminderSettingsFeedback(null);
    try {
      const next = await updateReminderSettings(
        {
          ...reminderEditor,
          staleDays: Number(reminderEditor.staleDays),
          maxToastsPerRun: Number(reminderEditor.maxToastsPerRun),
        },
        status.writeToken,
      );
      setRemindersView(next);
      setReminderEditor(null);
    } catch (error) {
      const conflict = error instanceof ApiError && error.status === 409;
      setReminderSettingsFeedback({
        area: 'settings',
        error: true,
        text: conflict ? '设置已更新。请核对最新设置后再保存。' : describeError(error),
      });
    } finally {
      setRemindersRevision((value) => value + 1);
      setReminderSettingsPending(false);
    }
  };

  const sendTestReminder = async () => {
    if (!status?.writeToken || reminderSettingsPending) return;
    setReminderSettingsPending(true);
    setReminderSettingsFeedback(null);
    try {
      const delivery = await testReminderNotification(status.writeToken);
      setReminderSettingsFeedback({
        area: 'test',
        error: delivery.deliveryStatus === 'failed',
        text: `测试通知 · ${reminderDeliveryLabels[delivery.deliveryStatus]}${delivery.deliveryError ? `。${delivery.deliveryError}` : ''}`,
      });
    } catch (error) {
      setReminderSettingsFeedback({ area: 'test', error: true, text: describeError(error) });
    } finally {
      setRemindersRevision((value) => value + 1);
      setReminderSettingsPending(false);
    }
  };

  const toggleWeeklyAi = async (enabled: boolean, revision: number) => {
    if (!status?.writeToken || weeklyPending) return;
    setWeeklyPending(true);
    setWeeklyError('');
    setWeeklyConflict(false);
    try {
      const settings = await updateWeeklyReviewSettings({ revision, aiSummaryEnabled: enabled }, status.writeToken);
      setWeeklyList((current) => (current ? { ...current, settings } : current));
    } catch (error) {
      const conflict =
        error instanceof ApiError && (error.status === 409 || error.code === 'WEEKLY_REVIEW_REVISION_CONFLICT');
      if (conflict) setWeeklyConflict(true);
      setWeeklyError(
        conflict ? '周报设置已被其他操作修改（409 版本冲突），请重新读取设置后再试。' : describeError(error),
      );
    } finally {
      setWeeklyPending(false);
    }
  };

  const reloadWeekly = () => {
    setWeeklyConflict(false);
    setWeeklyError('');
    setWeeklyRevision((value) => value + 1);
  };

  const closeEditor = () => {
    setEditor(null);
    setActionError(null);
  };

  const submitSchedule = (event: FormEvent, schedule: AutomationSchedule) => {
    event.preventDefault();
    if (!editor) return;
    void write('editor', async (token) => {
      await editAutomationSchedule(
        schedule.type,
        {
          revision: editor.revision,
          enabled: editor.enabled,
          catchUp: editor.catchUp,
          plan:
            editor.kind === 'interval'
              ? { kind: 'interval', minutes: Number(editor.minutes) }
              : editor.kind === 'weekly'
                ? { kind: 'weekly', weekday: editor.weekday, time: editor.time, timezone: 'Asia/Shanghai' }
                : { kind: 'daily', time: editor.time, timezone: 'Asia/Shanghai' },
        },
        token,
      );
      setEditor(null);
    });
  };

  const taskName = (type: string) =>
    type === 'pipeline.organize' ? '资讯入库与整理' : (tasks.find((task) => task.type === type)?.name ?? type);
  const showError = (area: string) =>
    actionError?.area === area && (
      <p className="form-error" role="alert">
        {actionError.message}
      </p>
    );
  const currentDetail = detail?.id === selectedRunId ? detail : null;
  const editorTask = editor ? (tasks.find((task) => task.type === editor.type) ?? null) : null;

  const pendingCandidates = hasPipeline ? (candidates?.counts.pending ?? 0) : 0;
  const unreadReminders = showReminders ? (remindersView?.unreadCount ?? 0) : 0;
  const pendingTotal = pendingCandidates + unreadReminders;

  return (
    <div className="page automation-page">
      <div className="page-heading">
        <div>
          <h1>自动化</h1>
          <p className="subheading">
            仅在工作台进程运行时执行。关机或休眠期间错过的任务，启动后按计划设置最多补跑一次。
          </p>
        </div>
        <button type="button" className="secondary-button" onClick={() => setRefresh((value) => value + 1)}>
          刷新
        </button>
      </div>

      <AutomationSummaryBar
        status={status}
        statusError={readErrors.status}
        pendingTotal={pendingTotal}
        pending={pending}
        pauseConfirmation={pauseConfirmation}
        onRequestPause={setPauseConfirmation}
        onConfirmPause={() => {
          if (pauseConfirmation === null) return;
          void write('pause', async (token) => {
            setStatus(await changeAutomationPause(pauseConfirmation, token));
            setPauseConfirmation(null);
          });
        }}
        onCancelPause={() => {
          setPauseConfirmation(null);
          setActionError(null);
        }}
        pauseError={showError('pause')}
      />

      <div
        className="automation-tabs"
        role="tablist"
        aria-label="自动化视图"
        onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const idx = tabOrder.indexOf(tab);
          const next =
            event.key === 'Home'
              ? 'workflows'
              : event.key === 'End'
                ? 'runs'
                : tabOrder[(idx + (event.key === 'ArrowRight' ? 1 : tabOrder.length - 1)) % tabOrder.length]!;
          selectTab(next);
          event.currentTarget.querySelector<HTMLButtonElement>(`#automation-tab-${next}`)?.focus();
        }}
      >
        <button
          type="button"
          role="tab"
          id="automation-tab-workflows"
          aria-controls="automation-panel-workflows"
          aria-selected={tab === 'workflows'}
          tabIndex={tab === 'workflows' ? 0 : -1}
          onClick={() => selectTab('workflows')}
        >
          {tab === 'workflows' && <SlidingIndicator layoutId="automation-main-tabs" />}
          <span className="tab-label">流程与计划</span>
        </button>
        <button
          type="button"
          role="tab"
          id="automation-tab-inbox"
          aria-controls="automation-panel-inbox"
          aria-selected={tab === 'inbox'}
          tabIndex={tab === 'inbox' ? 0 : -1}
          onClick={() => selectTab('inbox')}
        >
          {tab === 'inbox' && <SlidingIndicator layoutId="automation-main-tabs" />}
          <span className="tab-label">待处理收件箱</span>
          {pendingTotal > 0 && (
            <span className="automation-tab-badge">
              <AnimatedNumber value={pendingTotal} />
            </span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          id="automation-tab-runs"
          aria-controls="automation-panel-runs"
          aria-selected={tab === 'runs'}
          tabIndex={tab === 'runs' ? 0 : -1}
          onClick={() => selectTab('runs')}
        >
          {tab === 'runs' && <SlidingIndicator layoutId="automation-main-tabs" />}
          <span className="tab-label">运行记录</span>
        </button>
      </div>

      <div
        role="tabpanel"
        id="automation-panel-workflows"
        aria-labelledby="automation-tab-workflows"
        hidden={tab !== 'workflows'}
      >
        {tab === 'workflows' && (
          <WorkflowsTab
            schedules={schedules}
            schedulesError={readErrors.schedules}
            runErrorText={actionError?.area === 'run' ? actionError.message : ''}
            pending={pending}
            hasStatus={Boolean(status)}
            writeToken={status?.writeToken}
            health={health}
            healthError={readErrors.health}
            showHealth={showHealth}
            candidates={candidates}
            hasPipelineSettings={Boolean(pipelineSettings)}
            remindersView={remindersView}
            showReminders={showReminders}
            weeklyList={weeklyList}
            weeklyError={weeklyError}
            weeklyReadError={readErrors.weekly}
            weeklyPending={weeklyPending}
            weeklyConflict={weeklyConflict}
            onEditSchedule={(schedule) => {
              setEditor(createScheduleEditor(schedule));
              setActionError(null);
            }}
            onRunTask={(type, trigger) => {
              void write('run', async (token) => {
                const run = await runAutomationTask(type, token);
                chooseRun(run.id, run, trigger);
              });
            }}
            onOpenRun={(id, trigger) => chooseRun(id, null, trigger)}
            onOpenInbox={openInbox}
            onOpenPipelineSettings={openPipelineSettings}
            onOpenReminderSettings={openReminderSettings}
            onOpenLint={onOpenLint}
            onOpenInspection={onOpenInspection}
            onOpenWeeklyReview={onOpenWeeklyReview}
            onToggleWeeklyAi={(enabled, revision) => void toggleWeeklyAi(enabled, revision)}
            onReloadWeekly={reloadWeekly}
          />
        )}
      </div>

      <div role="tabpanel" id="automation-panel-inbox" aria-labelledby="automation-tab-inbox" hidden={tab !== 'inbox'}>
        {tab === 'inbox' && (
          <InboxTab
            showReminders={showReminders}
            hasPipeline={hasPipeline}
            section={inboxSection}
            onSectionChange={setInboxSection}
            focusTarget={inboxFocus}
            focusTick={inboxFocusTick}
            token={status?.writeToken}
            paused={status?.paused}
            candidates={candidates}
            candidatesReadError={readErrors.candidates}
            candidateDate={candidateDate}
            onCandidateDateChange={(nextDate) => {
              setCandidateDate(nextDate);
              setCandidates(undefined);
            }}
            candidateFilter={inboxFilter}
            onCandidateFilterChange={setInboxFilter}
            pipelineSettings={pipelineSettings}
            pipelineSettingsError={readErrors.pipelineSettings}
            onOpenPipelineSettings={openPipelineSettings}
            onPipelineChanged={() => setPipelineRevision((value) => value + 1)}
            remindersView={remindersView}
            remindersReadError={readErrors.reminders}
            onRemindersViewChange={setRemindersView}
            onRemindersChanged={() => setRemindersRevision((value) => value + 1)}
            onOpenReminderSettings={openReminderSettings}
            onOpenWorkItem={onOpenWorkItem}
            onOpenWeeklyPlan={onOpenWeeklyPlan}
            onOpenRaw={onOpenRaw}
            onOpenDraft={handleOpenDraft}
            onOpenWiki={onOpenWiki}
            onOpenRun={(id, trigger) => chooseRun(id, null, trigger)}
          />
        )}
      </div>

      <div role="tabpanel" id="automation-panel-runs" aria-labelledby="automation-tab-runs" hidden={tab !== 'runs'}>
        {tab === 'runs' && (
          <RunsTab
            tasks={tasks}
            hasPipeline={hasPipeline}
            typeFilter={typeFilter}
            statusFilter={statusFilter}
            limit={limit}
            history={history}
            historyError={readErrors.history}
            selectedRunId={selectedRunId}
            detail={currentDetail}
            detailError={readErrors.detail}
            cancelError={actionError?.area === 'cancel' ? actionError.message : ''}
            pending={pending}
            hasStatus={Boolean(status)}
            detailHeading={detailHeading}
            taskName={taskName}
            onTypeFilterChange={(next) => {
              setHistory(null);
              setTypeFilter(next);
            }}
            onStatusFilterChange={(next) => {
              setHistory(null);
              setStatusFilter(next);
            }}
            onLimitChange={(next) => {
              setHistory(null);
              setLimit(next);
            }}
            onSelectRun={(id, run, trigger) => chooseRun(id, run, trigger)}
            onCancelRun={(id) =>
              void write('cancel', async (token) => {
                setDetail(await cancelAutomationRun(id, token));
              })
            }
            onCloseDetail={closeRunDetail}
            onOpenRaw={onOpenRaw}
            onOpenDraft={handleOpenDraft}
            onOpenLint={onOpenLint}
            onOpenInspection={onOpenInspection}
            onOpenWeeklyReview={onOpenWeeklyReview}
          />
        )}
      </div>

      {tab !== 'runs' && selectedRunId && (
        <RunDetailDrawer pending={pending} onClose={closeRunDetail}>
          <RunDetailContent
            detail={currentDetail}
            readError={readErrors.detail}
            cancelError={actionError?.area === 'cancel' ? actionError.message : ''}
            pending={pending}
            hasStatus={Boolean(status)}
            detailHeading={detailHeading}
            taskName={taskName}
            onCancel={(id) =>
              void write('cancel', async (token) => {
                setDetail(await cancelAutomationRun(id, token));
              })
            }
            onClose={closeRunDetail}
            onViewInRuns={viewInRuns}
            onOpenRaw={onOpenRaw}
            onOpenDraft={handleOpenDraft}
            onOpenLint={onOpenLint}
            onOpenInspection={onOpenInspection}
            onOpenWeeklyReview={onOpenWeeklyReview}
          />
        </RunDetailDrawer>
      )}

      {editor && editorTask && (
        <ScheduleEditorDialog
          task={editorTask}
          editor={editor}
          pending={pending}
          canWrite={Boolean(status)}
          errorMessage={actionError?.area === 'editor' ? actionError.message : ''}
          onChange={setEditor}
          onReloadLatest={() => {
            setEditor(createScheduleEditor(editorTask));
            setActionError(null);
          }}
          onSubmit={(event) => submitSchedule(event, editorTask)}
          onClose={closeEditor}
        />
      )}

      {pipelineSettingsEdit && (
        <PipelineSettingsDialog
          latest={pipelineSettings}
          edit={pipelineSettingsEdit}
          pending={pipelineSettingsPending}
          canWrite={Boolean(status?.writeToken)}
          readError={readErrors.pipelineSettings}
          writeError={pipelineSettingsWriteError}
          onChange={setPipelineSettingsEdit}
          onReload={() => {
            if (!pipelineSettings) return;
            setPipelineSettingsWriteError('');
            setPipelineSettingsEdit({ ...pipelineSettings, topics: pipelineSettings.topics.join('\n') });
          }}
          onSubmit={(event) => void submitPipelineSettings(event)}
          onClose={() => {
            setPipelineSettingsEdit(null);
            setPipelineSettingsWriteError('');
          }}
        />
      )}

      {reminderEditor && (
        <ReminderSettingsDialog
          latest={remindersView}
          editor={reminderEditor}
          pending={reminderSettingsPending}
          canWrite={Boolean(status?.writeToken)}
          feedback={reminderSettingsFeedback}
          onChange={(patch) => {
            setReminderEditor((current) => (current ? { ...current, ...patch } : current));
            setReminderSettingsFeedback(null);
          }}
          onReload={() => {
            if (!remindersView) return;
            setReminderSettingsFeedback(null);
            setReminderEditor({
              ...remindersView.settings,
              revision: remindersView.revision,
              staleDays: String(remindersView.settings.staleDays),
              maxToastsPerRun: String(remindersView.settings.maxToastsPerRun),
            });
          }}
          onSubmit={(event) => void submitReminderSettings(event)}
          onSendTest={() => void sendTestReminder()}
          onClose={() => {
            setReminderEditor(null);
            setReminderSettingsFeedback(null);
          }}
        />
      )}
    </div>
  );
}
