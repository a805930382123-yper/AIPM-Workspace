import { createHash } from 'node:crypto';
import { dayMs, isDate, isTitle } from './validation.ts';

type Field = 'title' | 'timing' | 'end' | 'recurrence' | 'extra' | 'raw' | 'markers';
type Part = { field: Field; text: string };
export type ParsedWecomRow = {
  index: number;
  title: string;
  date: string | null;
  time: string | null;
  key?: string;
  sourceIds: string[];
  cancelled: boolean;
  ranged: boolean;
  inferredYear: boolean;
  error?: string;
};

const titleFields = '标题|主题|日程标题|待办标题|会议标题|会议主题|任务标题|事项';
const timeFields = '日期|日程日期|时间|日程时间|会议时间|开始时间|起止时间|截止时间';
const extraFields =
  '地点|会议地点|参会人|参会人员|参加人|参与人|参与者|受邀人|邀请人|组织者|主持人|发起人|创建人|负责人|联系人|联系方式|联系电话|手机号|手机|电话|邮箱|链接|会议链接|邀请链接|会议号|会议密码|备注|说明|描述';
const fieldPattern = new RegExp(
  '^(' + [titleFields, timeFields, '结束时间|重复|重复规则', extraFields].join('|') + ')\\s*[:：]\\s*',
  'u',
);
const inlineExtra = new RegExp('(?:\\s+|[；;，,])(?:(?:' + extraFields + ')\\s*[:：]|https?://\\S+)', 'iu');
const sourceMarker = /[[［]\s*(?:(ID|实例)\s*[:：]\s*([^［[\]］]*)|(已取消))\s*[\]］]/giu;
const markerStart = /[[［]\s*(?:ID\s*[:：]|实例\s*[:：]|已取消)/iu;
const recurrence = /^(?:每(?:天|日|周|星期|月|年|隔|逢|个)|工作日(?:\s|\d))|[（(【[](?:每天|每周|每月|重复)/u;
const recurringTail = /每(?:天|日|周|星期|月|年)(?:[一二三四五六日天])?\s*重复|重复\s*[:：]\s*(?:每|工作日)/u;
const weekday = '一二三四五六日';
const relativeWeek = /^(本|下)(?:周|星期)([一二三四五六日天])/u;
const relativeDay = /^(今天|明天|后天|昨天)/u;
const absoluteDate = /^(?:(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d|[-/.]\d)|(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日)/u;
const uncertainDate =
  /^(?:\d{1,4}[-/.]\d|\d{1,4}[年月日号]|(?:下|本|这|上)(?:周|星期)(?:\s|$)|(?:周|星期)[一二三四五六日天]|待定(?:\s|$))/u;
const weekdayNote =
  /^\s*[(（]\s*(?:(?:周|星期|礼拜)([一二三四五六日天])|(Sun(?:day)?|Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?)\.?)\s*[)）]/iu;
const clock = /^(\d{1,2})[:：](\d{2})(?!\d)/u;
const clockSuffix = /^\s*(?:[+-]\d|:\d|[(（]?\s*(?:[ap]\.?m\.?|UTC|GMT|Z)(?![a-z]))/iu;
const uncertainTime = /^(?:\d{1,2}\s*[:：点时]|上午|下午|早上|晚上|中午|凌晨|跨日|跨天|次日)/u;
const timeRange = /^\s*[-–—~～至到]\s*/u;
const unsupportedTime = '时间不明确或跨日，请改成同一天内有效的时间。';

function takeDate(text: string, today: string): { date: string | null; length: number; inferredYear?: boolean } {
  const full = absoluteDate.exec(text);
  if (full) {
    const [, isoYear, isoMonth, isoDay, cnYear, cnMonth, cnDay] = full;
    const date =
      (isoYear ?? cnYear ?? today.slice(0, 4)) +
      '-' +
      (isoMonth ?? cnMonth).padStart(2, '0') +
      '-' +
      (isoDay ?? cnDay).padStart(2, '0');
    return { date: isDate(date) ? date : null, length: full[0].length, inferredYear: !isoYear && !cnYear };
  }
  const week = relativeWeek.exec(text);
  const day = relativeDay.exec(text);
  if (!week && !day) return { date: null, length: 0 };
  const start = Date.parse(today);
  const offset = week
    ? (week[1] === '下' ? 7 : 0) +
      weekday.indexOf(week[2] === '天' ? '日' : week[2]) -
      ((new Date(start).getUTCDay() + 6) % 7)
    : ['昨天', '今天', '明天', '后天'].indexOf(day![1]) - 1;
  return { date: new Date(start + offset * dayMs).toISOString().slice(0, 10), length: (week ?? day)![0].length };
}

function readTiming(text: string, today: string, precedingDate: string | null) {
  let rest = text.trim();
  const taken = takeDate(rest, today);
  let error = taken.length && !taken.date ? '日期无效，请核对日期。' : undefined;
  if (!taken.length && uncertainDate.test(rest)) error = '日期不明确，请补充完整日期或指定星期。';
  rest = rest.slice(taken.length).trimStart();
  const note = taken.length && weekdayNote.exec(rest);
  if (note) {
    const notedDay = note[1]
      ? (weekday.indexOf(note[1] === '天' ? '日' : note[1]) + 1) % 7
      : ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(note[2].slice(0, 3).toLowerCase());
    if (taken.date && new Date(taken.date).getUTCDay() !== notedDay) error = '日期与括注的星期不一致，请核对日期。';
    rest = rest.slice(note[0].length).trimStart();
  }
  let time: string | null = null;
  let timed = false;
  let ranged = false;
  const start = clock.exec(rest);
  if (start) {
    timed = true;
    if (+start[1] > 23 || +start[2] > 59) error = unsupportedTime;
    else time = start[1].padStart(2, '0') + ':' + start[2];
    rest = rest.slice(start[0].length);
    const separator = timeRange.exec(rest);
    if (separator) {
      ranged = true;
      rest = rest.slice(separator[0].length);
      const endDate = takeDate(rest, today);
      if (endDate.length) {
        if (!endDate.date || endDate.date !== (taken.date ?? precedingDate)) error = unsupportedTime;
        rest = rest.slice(endDate.length).trimStart();
      }
      const end = clock.exec(rest);
      const endTime = end && end[1].padStart(2, '0') + ':' + end[2];
      if (!end || +end[1] > 23 || +end[2] > 59 || !time || !endTime || endTime <= time) error = unsupportedTime;
      if (end) rest = rest.slice(end[0].length);
    }
    if (clockSuffix.test(rest)) error = unsupportedTime;
  } else if (rest.startsWith('全天')) {
    timed = true;
    rest = rest.slice(2);
  }
  rest = rest.trim();
  if (uncertainTime.test(rest) || (taken.length && /^(?:T\d|起至|[-–—~～至到]\s*\d)/u.test(rest)))
    error = unsupportedTime;
  if (taken.length && !timed && /\d{1,2}[:：]\d/u.test(rest)) error = unsupportedTime;
  if ((timed || taken.length) && takeDate(rest, today).length) error = '输入包含多个日期，请每条只填写一个日期。';
  return { date: taken.date, time, timed, ranged, rest, error, inferredYear: taken.inferredYear };
}

function parseRow(index: number, parts: Part[], today: string): ParsedWecomRow {
  const row: ParsedWecomRow = {
    index,
    title: '',
    date: null,
    time: null,
    sourceIds: [],
    cancelled: false,
    ranged: false,
    inferredYear: false,
  };
  const ids = new Set<string>();
  const instances = new Set<string>();
  let timed = false;
  let end: ReturnType<typeof readTiming> | undefined;
  for (const part of parts) {
    // Read markers before discarding attachment text, including markers after a link or location.
    const unmarked = part.text.replace(sourceMarker, (_match, label, value, cancelled, offset: number) => {
      if (/https?:\/\/\S*$/iu.test(part.text.slice(0, offset))) row.error = '链接与来源标记相连，请用空格分开。';
      if (cancelled) row.cancelled = true;
      else {
        const key = value.trim();
        if (!/^[\p{L}\p{N}_.:@/-]{1,128}$/u.test(key)) row.error = '来源标记无效。';
        else (label.toUpperCase() === 'ID' ? ids : instances).add(key);
      }
      return ' ';
    });
    if (markerStart.test(unmarked)) row.error = '来源标记未完整结束。';
    if (part.field !== 'title' && recurringTail.test(unmarked)) row.error = '请逐个标明重复事项的实例和日期。';
    if (part.field === 'extra') continue;
    const text = unmarked.split(inlineExtra, 1)[0].trim();
    if (part.field === 'recurrence') {
      if (!/^(?:否|无|不重复)$/u.test(text)) row.error = '请逐个标明重复事项的实例和日期。';
      continue;
    }
    if (part.field !== 'title' && recurrence.test(text)) row.error = '请逐个标明重复事项的实例和日期。';
    if (part.field === 'title') row.title = text;
    if (part.field === 'markers' || part.field === 'title') continue;
    const parsed = readTiming(text, today, row.date);
    if (parsed.error) row.error = parsed.error;
    if (part.field === 'raw') {
      row.title = parsed.rest;
      if (recurrence.test(row.title)) row.error = '请逐个标明重复事项的实例和日期。';
    } else if (parsed.rest || (!parsed.date && !parsed.timed)) row.error = '请检查日期和时间字段。';
    if (part.field === 'end') {
      if (end) row.error = '请只填写一个结束时间。';
      end = parsed;
      continue;
    }
    if (row.date && parsed.date && row.date !== parsed.date) row.error = '输入包含多个日期。';
    if (timed && parsed.timed && row.time !== parsed.time) row.error = '输入包含多个开始时间。';
    row.date ??= parsed.date;
    if (parsed.timed && !timed) row.time = parsed.time;
    timed ||= parsed.timed;
    row.ranged ||= parsed.ranged;
    row.inferredYear ||= !!parsed.inferredYear;
  }
  if (end) {
    if ((end.date && end.date !== row.date) || !row.time || !end.time || end.ranged || end.time <= row.time)
      row.error = unsupportedTime;
    else row.ranged = true;
  }
  const [id] = ids;
  const [instance] = instances;
  row.sourceIds = [...ids];
  if (ids.size > 1) row.error = '同一条包含矛盾的来源 ID。';
  else if (instances.size > 1) row.error = '同一条包含矛盾的实例键。';
  else if (instance && !id) row.error = '实例键需要与来源 ID 一起填写。';
  else if (row.cancelled && !id) row.error = '取消需要明确的来源 ID。';
  else if (id)
    row.key = createHash('sha256')
      .update(JSON.stringify([id, instance]))
      .digest('hex');
  if (!isTitle(row.title) && !(row.cancelled && row.title === '')) row.error ??= '请提供 1 至 120 个字符的标题。';
  return row;
}

export function parseWecom(text: string, today: string): ParsedWecomRow[] {
  const rows: ParsedWecomRow[] = [];
  let parts: Part[] = [];
  let start = 0;
  const finish = () => {
    if (parts.length) rows.push(parseRow(start, parts, today));
    parts = [];
  };
  for (const [offset, line] of text.split(/\r\n|\r|\n/u).entries()) {
    const trimmed = line.trim().replace(/^(?:[-•]\s+|\d+\.\s+|\d+、\s*)/u, '');
    if (!trimmed) {
      finish();
      continue;
    }
    const label = fieldPattern.exec(trimmed);
    let field: Field = 'raw';
    if (label) {
      if (titleFields.split('|').includes(label[1])) field = 'title';
      else if (timeFields.split('|').includes(label[1])) field = 'timing';
      else if (label[1] === '结束时间') field = 'end';
      else if (label[1].startsWith('重复')) field = 'recurrence';
      else field = 'extra';
    } else if (/^https?:\/\/\S/iu.test(trimmed)) {
      field = 'extra';
    } else if (!trimmed.replace(sourceMarker, '').trim()) {
      field = 'markers';
    }
    const hasTitle = parts.some((part) => part.field === 'title' || part.field === 'raw');
    if (field === 'extra' && !hasTitle) {
      if (markerStart.test(trimmed)) {
        const row = parseRow(offset + 1, [{ field, text: trimmed }], today);
        row.error = '请将附属信息上的来源标记放到对应事项的标题或时间行。';
        finish();
        rows.push(row);
      }
      continue;
    }
    if ((field === 'raw' || field === 'title' || field === 'markers') && hasTitle) finish();
    if (!parts.length) start = offset + 1;
    parts.push({ field, text: trimmed.slice(label?.[0].length ?? 0) });
    if (field === 'markers' && /[[［]\s*已取消\s*[\]］]/u.test(trimmed)) finish();
  }
  finish();
  return rows;
}
