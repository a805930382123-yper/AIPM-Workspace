export type WeeklyTaskLinks = {
  blueprintId?: string;
  milestoneId?: string;
  featureId?: string;
  hypothesisId?: string;
  workItemId?: string;
};
export type WeeklyTaskStatus = 'todo' | 'doing' | 'done' | 'abandoned' | 'split';
export type WeeklyTaskAiSource = { blueprintId: string; runId: string; itemId: string };
export type WeeklyTaskHistory = {
  operationId: string;
  type: 'create_task' | 'update_task' | 'carry_task' | 'abandon_task' | 'split_task';
  at: string;
  fromWeek: string;
  toWeek?: string;
  reason?: string;
  parentId?: string;
  childIds?: string[];
  changes?: Record<string, unknown>;
};
export type WeeklyTask = {
  id: string;
  ownerWeek: string;
  scheduledWeek: string;
  title: string;
  expectedOutput: string;
  actualOutput: string;
  estimateDays: number;
  status: WeeklyTaskStatus;
  links: WeeklyTaskLinks;
  parentId?: string;
  createdAt: string;
  updatedAt: string;
  history: WeeklyTaskHistory[];
  aiSource?: WeeklyTaskAiSource;
};
export type WeeklyTaskLinkLabel = { available: boolean; title?: string; message?: string };
export type WeeklyTaskView = WeeklyTask & {
  linkLabels: Partial<Record<keyof WeeklyTaskLinks, WeeklyTaskLinkLabel>>;
};
type TaskFields = Pick<WeeklyTask, 'title' | 'expectedOutput' | 'actualOutput' | 'estimateDays' | 'links'>;
export type WeeklyPlanCommand =
  | { type: 'set_week'; goal: string; availableDays: number }
  | ({ type: 'create_task' } & TaskFields)
  | ({ type: 'update_task'; ownerWeek: string; taskId: string; status: 'todo' | 'doing' | 'done' } & TaskFields)
  | { type: 'carry_task'; ownerWeek: string; taskId: string; targetWeek: string; reason: string }
  | { type: 'abandon_task'; ownerWeek: string; taskId: string; reason: string }
  | {
      type: 'split_task';
      ownerWeek: string;
      taskId: string;
      reason: string;
      children: { title: string; expectedOutput: string; estimateDays: number; scheduledWeek: string }[];
    };
export type WeeklyPlanRequest = { operationId: string; baseRevision: string; command: WeeklyPlanCommand };
export type WeeklyPlanSources = {
  blueprints: {
    id: string;
    title: string;
    milestones: { id: string; title: string; targetWeek: string; featureIds: string[] }[];
    features: { id: string; title: string }[];
    hypotheses: { id: string; title: string }[];
  }[];
  workItems: { id: string; title: string }[];
  errors: { id: string; message: string }[];
};
export type WeeklyPlanWarning = {
  code:
    | 'week_overload'
    | 'milestone_late'
    | 'milestone_overdue'
    | 'milestone_unplanned'
    | 'capacity_unknown'
    | 'capacity_shortfall'
    | 'link_unavailable';
  message: string;
  taskIds: string[];
  blueprintId?: string;
  milestoneId?: string;
  targetWeek?: string;
  requiredDays?: number;
  capacityDays?: number;
};
export type WeeklyPlanDeparture = WeeklyTaskHistory & { taskId: string; ownerWeek: string; title: string };
export type WeeklyPlanView = {
  weekKey: string;
  currentWeek: string;
  revision: string;
  goal: string;
  availableDays: number | null;
  tasks: WeeklyTaskView[];
  overdueTasks: WeeklyTaskView[];
  departures: WeeklyPlanDeparture[];
  warnings: WeeklyPlanWarning[];
  summary: {
    total: number;
    done: number;
    plannedDays: number;
    availableDays: number | null;
    overloaded: boolean | null;
  };
};
export type WeeklyPlanResult = { view: WeeklyPlanView; taskIds: string[]; replayed: boolean };
export type WeeklyPlanOperation = { operationId: string; requestDigest: string; taskIds: string[]; at: string };
export type WeeklyPlanRecord = {
  schemaVersion: 1;
  weekKey: string;
  revision: number;
  goal: string;
  availableDays: number | null;
  tasks: WeeklyTask[];
  operations: WeeklyPlanOperation[];
};
