export type PersonalWeekly = {
  weekKey: string;
  start: string;
  end: string;
  partialWeek: boolean;
  basis: string;
  revision: string;
  note: string;
  lines: string[];
  facts: Array<{ id: string; title: string; date: string; kind: 'task' | 'meeting' | 'weekly' | 'work' }>;
  warnings: string[];
  changed: boolean;
  preparedAt?: string;
};

export type PersonalSave = { weekKey: string; basis: string; revision: string; note: string };
