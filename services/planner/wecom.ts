import { createHash } from 'node:crypto';
import { isRecord, isUuid } from '../storage/record-validators.ts';
import type { PlannerItem } from './types.ts';
import { fields, invalid, isDate, isDigest, isKind, type LocalEntry, type PlannerEntry } from './validation.ts';
import { parseWecom } from './wecom-parse.ts';
import type { WecomConfirm, WecomInput, WecomRow } from './wecom-types.ts';

const maxLines = 400;
const maxRows = 100;

function parseInput(value: Record<string, unknown>): WecomInput {
  const { text, kind } = value;
  if (!isKind(kind)) invalid('请选择导入日程或待办。');
  if (typeof text !== 'string' || text.length > 16_384 || !text.trim()) invalid('请粘贴文本，每批最多 16384 个字符。');
  if (text.split(/\r\n|\r|\n/u).length > maxLines) invalid('每批最多 400 行，请分批导入。');
  return { text, kind };
}

export function wecomInput(value: unknown): WecomInput {
  if (!isRecord(value)) invalid('请提供企微导入请求。');
  fields(value, ['text', 'kind']);
  return parseInput(value);
}

export function wecomConfirm(value: unknown): WecomConfirm {
  if (!isRecord(value)) invalid('请提供企微导入请求。');
  fields(value, ['text', 'kind', 'revision', 'today', 'operationId', 'selected']);
  const input = parseInput(value);
  const { revision, today, operationId, selected } = value;
  if (!isDigest(revision) || !isDate(today)) invalid('请重新预览导入内容。');
  if (!isUuid(operationId)) invalid('操作 ID 必须是有效的 UUID。');
  if (
    !Array.isArray(selected) ||
    selected.length > maxRows ||
    !selected.every((index) => Number.isInteger(index) && index >= 1 && index <= maxLines) ||
    new Set(selected).size !== selected.length
  )
    invalid('请选择有效且不重复的预览行。');
  return {
    ...input,
    revision,
    today,
    operationId: operationId.toLowerCase(),
    selected: selected.slice().sort((a, b) => a - b),
  };
}

type Schedule = Pick<WecomRow, 'title' | 'date' | 'time'>;
type Suggestion = { row: WecomRow; id?: string; metadata: NonNullable<LocalEntry['wecom']> };
const schedule = ({ title, date, time }: Schedule): Schedule => ({ title, date, time });
const scheduleKey = ({ title, date, time }: Schedule) => JSON.stringify([title.normalize('NFC'), date, time]);

export function wecomPlan(
  input: WecomInput,
  today: string,
  revision: string,
  entries: PlannerEntry[],
  visibleWeeklyEntries: PlannerItem[],
) {
  const parsed = parseWecom(input.text, today);
  if (parsed.length > maxRows) invalid('每批最多 100 条事项，请分批导入。');
  if (!parsed.length) invalid('文本没有可预览的日程或待办。');
  const ambiguousIds = new Set(parsed.flatMap((row) => (row.key ? [] : row.sourceIds)));
  const batchBySource = new Map<string, Set<string>>();
  const batchByTitle = new Map<string, Set<string>>();
  const keysWithSource = new Set<string>();
  for (const row of parsed) {
    if (row.key) {
      const versions = batchBySource.get(row.key) ?? new Set<string>();
      versions.add(JSON.stringify([scheduleKey(row), row.cancelled, row.error ?? null]));
      batchBySource.set(row.key, versions);
    }
    if (row.error || row.cancelled) continue;
    const title = row.title.normalize('NFC');
    const key = scheduleKey(row);
    const versions = batchByTitle.get(title) ?? new Set<string>();
    versions.add(key);
    batchByTitle.set(title, versions);
    if (row.key) keysWithSource.add(key);
  }

  const local = entries.filter((entry) => entry.title !== undefined);
  const bySource = new Map(local.flatMap((entry) => (entry.wecom?.key ? [[entry.wecom.key, entry] as const] : [])));
  const fingerprints = new Set(local.flatMap((entry) => (entry.wecom?.fingerprint ? [entry.wecom.fingerprint] : [])));
  const current = [...local, ...visibleWeeklyEntries];
  const exact = new Set(current.map(scheduleKey));
  const byTitle = new Map(current.map((entry) => [entry.title.normalize('NFC'), entry]));
  const seen = new Set<string>();
  const suggestions = parsed.map((parsed): Suggestion => {
    const values = schedule(parsed);
    const { key, cancelled, index } = parsed;
    const signature = key ? 'id:' + key : scheduleKey(values);
    const metadata = key ? { key } : { fingerprint: createHash('sha256').update(signature).digest('hex') };
    const match = key ? bySource.get(key) : undefined;
    const format = (
      status: WecomRow['status'],
      message: string,
      action: WecomRow['action'] = null,
      selected = false,
      previous?: Schedule,
    ) => ({
      row: {
        ...values,
        title: values.title.slice(0, 120) || match?.title || (cancelled ? '已取消' : ''),
        index,
        status,
        action,
        selected,
        message,
        ...(previous ? { previous } : {}),
      },
      ...(match ? { id: match.id } : {}),
      metadata,
    });
    if (key && batchBySource.get(key)!.size > 1)
      return format('conflict', '同一来源在本批有矛盾的内容，请修改后重试。');
    if (parsed.error) return format('invalid', parsed.error);
    if (parsed.sourceIds.some((id) => ambiguousIds.has(id)))
      return format('conflict', '此来源在本批包含无法确定的标记，请修改后重试。');
    if (seen.has(signature) || (!key && keysWithSource.has(signature))) return format('existing', '本批已有相同事项。');
    seen.add(signature);
    const details =
      (parsed.ranged ? '仅保留开始时间。' : '') + (parsed.inferredYear ? '未写年份，按上海当前年份解析。' : '');
    if (match) {
      const previous = schedule(match);
      if (!cancelled && scheduleKey(previous) === scheduleKey(values) && match.kind === input.kind)
        return format('existing', '已存在相同来源的安排。');
      if (match.wecom?.protected || match.completedAt)
        return format('conflict', '本地安排已有手动修改或完成记录，已保留。', null, false, previous);
      if (cancelled) return format('cancelled', '确认后移除这条本地安排。', 'remove', false, previous);
      const kindChange =
        match.kind === input.kind
          ? ''
          : match.kind === 'meeting'
            ? '事项类型由日程改为待办。'
            : '事项类型由待办改为日程。';
      return format('changed', '确认后更新这条本地安排。' + kindChange + details, 'update', false, previous);
    }
    if (cancelled) return format('cancelled', '该来源没有可以取消的本地安排。');
    if (!key && exact.has(signature)) return format('existing', '已有相同标题、日期和时间的安排。');
    if (metadata.fingerprint && fingerprints.has(metadata.fingerprint))
      return format('existing', '这条内容已导入，已保留当前本地安排。');
    const similar = !key && byTitle.get(values.title.normalize('NFC'));
    if (similar || (!key && batchByTitle.get(values.title.normalize('NFC'))!.size > 1))
      return format(
        'review',
        '发现同名异时事项，请核对后决定是否新增。' + details,
        values.date ? 'add' : 'pending',
        false,
        similar ? schedule(similar) : undefined,
      );
    if (!values.date) return format('review', '没有日期，可暂存到未排期。' + details, 'pending');
    return format('new', (values.time ? '可新增安排。' : '按全天安排。') + details, 'add', true);
  });
  const token = createHash('sha256')
    .update(JSON.stringify([revision, today, input.kind, input.text, visibleWeeklyEntries.map(schedule)]))
    .digest('hex');
  return { token, suggestions };
}
