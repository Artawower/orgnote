import { parseISO } from 'date-fns';
import type { OrgRepeater } from 'orgnote-api/parser';
import { editOrgDocument, formatScheduledLine } from 'orgnote-api/utils';
import type { OrgPlanningDate, OrgPlanningSetOptions } from 'orgnote-api/utils';

export interface TaskScheduleInput {
  date: string;
  to?: string;
  clearEnd?: boolean;
  repeater?: OrgRepeater;
  warning?: OrgRepeater;
}

const scheduleFields = (schedule: TaskScheduleInput | undefined): unknown[] =>
  schedule ? [schedule.date, schedule.to, schedule.repeater, schedule.warning] : [];

export const isSameSchedule = (
  a: TaskScheduleInput | undefined,
  b: TaskScheduleInput | undefined,
): boolean => JSON.stringify(scheduleFields(a)) === JSON.stringify(scheduleFields(b));

const lineEndAfter = (content: string, start: number): number => {
  const lineEnd = content.indexOf('\n', start);
  return lineEnd === -1 ? content.length : lineEnd + 1;
};

const isHeadlineLine = (line: string): boolean => /^\*+\s/.test(line);

const shouldInsertPlanningBeforeMutation = (
  content: string,
  headlineStart: number,
  scheduled: TaskScheduleInput | undefined,
): boolean => {
  if (!scheduled) return false;
  const insertAt = lineEndAfter(content, headlineStart);
  const nextLineEnd = content.indexOf('\n', insertAt);
  const nextLine = content.slice(insertAt, nextLineEnd === -1 ? undefined : nextLineEnd);
  return insertAt === content.length || isHeadlineLine(nextLine);
};

const insertScheduledLine = (
  content: string,
  headlineStart: number,
  scheduled: TaskScheduleInput,
): string => {
  const insertAt = lineEndAfter(content, headlineStart);
  const prefix = insertAt === content.length && !content.endsWith('\n') ? '\n' : '';
  const { date, to, repeater, warning, clearEnd } = scheduled;
  const line = formatScheduledLine({ date, to: clearEnd ? undefined : to, repeater, warning });
  return `${content.slice(0, insertAt)}${prefix}${line}${content.slice(insertAt)}`;
};

const hasClock = (isoDate: string): boolean => isoDate.includes('T');

const clockOf = (isoDate: string): string => isoDate.split('T')[1] ?? '';

const startOf = (scheduled: TaskScheduleInput, existing: OrgPlanningDate | undefined): Date =>
  hasClock(scheduled.date) || !existing?.hasTime
    ? parseISO(scheduled.date)
    : parseISO(`${scheduled.date}T${clockOf(existing.date)}`);

const endOf = (scheduled: TaskScheduleInput): Pick<OrgPlanningSetOptions, 'to' | 'toWithTime'> => {
  if (scheduled.clearEnd) return { to: null };
  if (!scheduled.to) return {};
  return { to: parseISO(scheduled.to), toWithTime: hasClock(scheduled.to) };
};

export const changeTaskScheduled = (
  content: string,
  headlineStart: number,
  scheduled: TaskScheduleInput | undefined,
): string => {
  if (scheduled && shouldInsertPlanningBeforeMutation(content, headlineStart, scheduled)) {
    return insertScheduledLine(content, headlineStart, scheduled);
  }

  return editOrgDocument(content, (doc) => {
    const headline = doc.headlineAt(headlineStart);
    if (!headline) return;
    if (!scheduled) {
      headline.scheduled.clear();
      return;
    }
    const existing = headline.scheduled.value;
    headline.scheduled.set(startOf(scheduled, existing), {
      withTime: hasClock(scheduled.date) || !!existing?.hasTime,
      repeater: scheduled.repeater ?? null,
      warning: scheduled.warning ?? null,
      ...endOf(scheduled),
    });
  });
};
