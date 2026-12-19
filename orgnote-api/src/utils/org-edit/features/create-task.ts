import type { OrgRepeater } from '../../../parser';
import { editOrgDocument } from '../edit-org-document';
import { buildLocalDate } from '../shared/build-local-date';
import { formatOrgStamp } from '../shared/format-org-timestamp';

const PARENT_TASK_LEVEL = 1;
const MIN_SAFE_SUBTASK_LEVEL = PARENT_TASK_LEVEL + 1;

const promoteSubtaskHeadlines = (body: string): string => {
  if (!body.trim()) return body;
  return editOrgDocument(body, (doc) => {
    doc
      .headlines()
      .filter((h) => h.level < MIN_SAFE_SUBTASK_LEVEL)
      .forEach((h) => h.setLevel(MIN_SAFE_SUBTASK_LEVEL));
  });
};

export type OrgScheduleRepeater = Pick<OrgRepeater, 'type' | 'value' | 'unit'>;

export interface CreateTaskScheduleInput {
  date: string;
  to?: string;
  repeater?: OrgScheduleRepeater;
  warning?: OrgScheduleRepeater;
}

export interface CreateTaskInput {
  title: string;
  body?: string;
  scheduled?: CreateTaskScheduleInput;
  todoKeyword?: string;
  priority?: string;
  tags?: string[];
  isHabit?: boolean;
}

const DEFAULT_TODO_KEYWORD = 'TODO';

const normalizeContent = (content: string): string => {
  const trimmed = content.trimEnd();
  return trimmed ? `${trimmed}\n` : '';
};

const buildPriorityMark = (priority: string | undefined): string =>
  priority ? `[#${priority}] ` : '';

const buildTagsMark = (tags: string[] | undefined): string =>
  tags?.length ? ` :${tags.join(':')}:` : '';

const buildHeadlineLine = (input: CreateTaskInput): string => {
  const keyword = input.todoKeyword ?? DEFAULT_TODO_KEYWORD;
  const priorityMark = buildPriorityMark(input.priority);
  const tagsMark = buildTagsMark(input.tags);
  return `* ${keyword} ${priorityMark}${input.title.trim()}${tagsMark}\n`;
};

const hasTime = (isoDate: string): boolean => isoDate.includes('T');

const localDate = (isoDate: string): Date =>
  buildLocalDate({ date: isoDate, hasTime: hasTime(isoDate), active: true });

export const formatScheduledLine = (scheduled: CreateTaskScheduleInput): string => {
  const stamp = formatOrgStamp(localDate(scheduled.date), {
    active: true,
    withTime: hasTime(scheduled.date),
    repeater: scheduled.repeater,
    warning: scheduled.warning,
    to: scheduled.to ? localDate(scheduled.to) : undefined,
    toWithTime: scheduled.to ? hasTime(scheduled.to) : undefined,
  });
  return `SCHEDULED: ${stamp}\n`;
};

const buildPlanningBlock = (scheduled: CreateTaskScheduleInput | undefined): string =>
  scheduled ? formatScheduledLine(scheduled) : '';

const buildHabitBlock = (isHabit: boolean | undefined): string =>
  isHabit ? ':PROPERTIES:\n:STYLE: habit\n:END:\n' : '';

const buildBodyBlock = (body: string | undefined): string =>
  body ? `${promoteSubtaskHeadlines(body.trim())}\n` : '';

export const createTask = (content: string, input: CreateTaskInput): string => {
  const base = normalizeContent(content);
  const headline = buildHeadlineLine(input);
  const planning = buildPlanningBlock(input.scheduled);
  const habit = buildHabitBlock(input.isHabit);
  const body = buildBodyBlock(input.body);
  return `${base}${headline}${planning}${habit}${body}`;
};
