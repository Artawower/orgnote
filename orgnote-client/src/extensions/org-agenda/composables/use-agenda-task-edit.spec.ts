import { expect, test, vi } from 'vitest';
import { parseOrgWithMeta } from 'orgnote-api/parser';
import { withPickedDay } from 'src/utils/schedule-draft';
import type { AgendaTaskView } from './use-agenda-tasks';
import type { AgendaTaskDraft } from '../types';
import { useAgendaTaskEdit } from './use-agenda-task-edit';

const file = vi.hoisted(() => ({ content: '' }));

vi.mock('src/boot/api', () => ({ api: {} }));
vi.mock('../services/apply-agenda-file-mutation', () => ({
  applyAgendaFileMutation: vi.fn(async (_api: unknown, _path: string, mutate: (c: string) => string) => {
    file.content = mutate(file.content);
  }),
}));

const TASK_FILE = '* TODO Fake meeting\nSCHEDULED: <2026-01-10 Sat 10:00-11:30>\n';

const openedTask = (): AgendaTaskView => {
  const heading = parseOrgWithMeta(TASK_FILE).meta?.headings?.[0];
  return {
    id: 'fake-task',
    kind: 'headline-todo',
    state: 'todo',
    text: 'Fake meeting',
    start: 0,
    tags: [],
    scheduled: heading?.scheduled,
    filePath: 'fake.org',
    viewDate: new Date(2026, 0, 10),
  };
};

const editorDraft = (task: AgendaTaskView): AgendaTaskDraft => ({
  title: 'Fake meeting',
  body: '',
  tags: [],
  scheduled: task.scheduled && { date: task.scheduled.date, to: task.scheduled.to },
});

test('useAgendaTaskEdit keeps a moved range through a later body-only save', async () => {
  file.content = TASK_FILE;
  const task = openedTask();
  const draft = editorDraft(task);
  draft.scheduled = withPickedDay(draft.scheduled, '2026-01-12');
  const { saveTask } = useAgendaTaskEdit();

  await saveTask(task, 'fake.org', draft);
  expect(file.content).toContain('SCHEDULED: <2026-01-12 Mon 10:00-11:30>');
  await saveTask(task, 'fake.org', { ...draft, body: 'Fake note' });

  expect(file.content).toContain('SCHEDULED: <2026-01-12 Mon 10:00-11:30>');
  expect(file.content).toContain('Fake note');
});

test('useAgendaTaskEdit leaves an unchanged range alone on a body-only save', async () => {
  file.content = TASK_FILE;
  const task = openedTask();
  const { saveTask } = useAgendaTaskEdit();

  await saveTask(task, 'fake.org', { ...editorDraft(task), body: 'Fake note' });

  expect(file.content).toContain('SCHEDULED: <2026-01-10 Sat 10:00-11:30>');
});
