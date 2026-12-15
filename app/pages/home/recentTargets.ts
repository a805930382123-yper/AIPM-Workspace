import { recentKinds, type RecentKind, type RecentRef } from '../../../services/home/today-model';
import { validWeekKey } from '../../../services/weekly-plans/week';

const key = 'aipm.recentTargets';
type Pointer = RecentRef & { accessedAt: number };

export function readRecentTargets(): Pointer[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(key) ?? '[]');
    if (!Array.isArray(stored)) return [];
    return stored
      .flatMap((row: Partial<Pointer> | null) => {
        if (
          !row ||
          !row.kind ||
          !recentKinds.includes(row.kind) ||
          typeof row.id !== 'string' ||
          !(row.kind === 'weekly-plan'
            ? validWeekKey(row.id)
            : /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(row.id)) ||
          typeof row.accessedAt !== 'number' ||
          !Number.isFinite(row.accessedAt) ||
          row.accessedAt < 0 ||
          row.accessedAt > Date.now()
        )
          return [];
        return [{ kind: row.kind, id: row.id, accessedAt: row.accessedAt }];
      })
      .sort((a, b) => b.accessedAt - a.accessedAt)
      .slice(0, 10);
  } catch {
    return [];
  }
}

const refKey = ({ kind, id }: RecentRef) => kind + ':' + id;

export function recordRecentTarget(kind: RecentKind, id: string) {
  try {
    const next = { kind, id, accessedAt: Date.now() };
    window.localStorage.setItem(
      key,
      JSON.stringify([next, ...readRecentTargets().filter((row) => refKey(row) !== refKey(next))].slice(0, 10)),
    );
  } catch {
    // Opening a target does not depend on browser storage.
  }
}

export function pruneRecentTargets(checked: Pointer[], visible: RecentRef[]) {
  const allowed = new Set(visible.map(refKey));
  const removed = new Set(
    checked.filter((row) => !allowed.has(refKey(row))).map((row) => refKey(row) + ':' + row.accessedAt),
  );
  if (!removed.size) return;
  try {
    window.localStorage.setItem(
      key,
      JSON.stringify(readRecentTargets().filter((row) => !removed.has(refKey(row) + ':' + row.accessedAt))),
    );
  } catch {
    // The verified response still controls what is displayed.
  }
}
