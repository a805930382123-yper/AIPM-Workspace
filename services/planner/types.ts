export type PlannerItem = {
  id: string;
  source: 'local' | 'weekly';
  title: string;
  date: string;
  time: string | null;
  kind: 'task' | 'meeting';
  done: boolean;
  completedAt: string | null;
  scheduledWeek?: string;
  imported?: boolean;
};

export type PlannerWeekly = { id: string; title: string; scheduledWeek: string };

export type PlannerPending = Pick<PlannerItem, 'id' | 'title' | 'time' | 'kind'>;

export type PlannerView = {
  from: string;
  to: string;
  today: string;
  revision: string;
  weeklyRevision: string | null;
  weeklyError?: string;
  items: PlannerItem[];
  overdue: PlannerItem[];
  unscheduled: PlannerWeekly[];
  pending?: PlannerPending[];
  stats: { todayOpen: number; todayMeetings: number; weekDone: number };
};

export type PlannerCommand =
  | { type: 'create'; title: string; date: string; time?: string | null; kind?: 'task' | 'meeting' }
  | { type: 'edit'; id: string; title: string; date: string; time: string | null; kind: 'task' | 'meeting' }
  | { type: 'move'; id: string; date: string; confirmCarry?: boolean }
  | { type: 'remove'; id: string }
  | { type: 'complete'; id: string; done: boolean }
  | { type: 'order'; date: string; ids: string[] };

export type PlannerRequest = {
  baseRevision: string;
  baseWeeklyRevision: string | null;
  operationId: string;
  command: PlannerCommand;
};

export type PlannerResult = { replayed: boolean; id?: string };
