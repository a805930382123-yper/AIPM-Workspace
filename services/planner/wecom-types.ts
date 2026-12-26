export type WecomInput = { text: string; kind: 'meeting' | 'task' };

export type WecomRow = {
  index: number;
  title: string;
  date: string | null;
  time: string | null;
  status: 'new' | 'existing' | 'changed' | 'cancelled' | 'review' | 'conflict' | 'invalid';
  action: 'add' | 'update' | 'remove' | 'pending' | null;
  selected: boolean;
  message: string;
  previous?: { title: string; date: string | null; time: string | null };
};

export type WecomPreview = { revision: string; today: string; rows: WecomRow[] };

export type WecomConfirm = WecomInput & {
  revision: string;
  today: string;
  operationId: string;
  selected: number[];
};

export type WecomResult = {
  added: number;
  updated: number;
  removed: number;
  pending: number;
  skipped: number;
  replayed: boolean;
};
