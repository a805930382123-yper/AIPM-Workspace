import { validWeekKey } from '../automation/weekly-review-snapshot.ts';
export { validWeekKey };
const DAY = 86_400_000;
export function weekMonday(weekKey: string): number {
  const jan4 = Date.parse(weekKey.slice(0, 4) + '-01-04T00:00:00Z');
  return jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * DAY + (Number(weekKey.slice(6)) - 1) * 7 * DAY;
}
export function currentWeek(now = new Date()): string {
  const local = new Date(now.getTime() + 8 * 3_600_000);
  const midnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const monday = midnight - ((local.getUTCDay() + 6) % 7) * DAY;
  const year = new Date(monday + 3 * DAY).getUTCFullYear().toString().padStart(4, '0');
  const first = weekMonday(year + '-W01');
  return year + '-W' + (Math.round((monday - first) / (7 * DAY)) + 1).toString().padStart(2, '0');
}
export function weeksBetween(first: string, last: string): number {
  return Math.round((weekMonday(last) - weekMonday(first)) / (7 * DAY)) + 1;
}
