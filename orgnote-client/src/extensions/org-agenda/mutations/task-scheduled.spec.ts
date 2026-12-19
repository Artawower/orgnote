import { expect, test } from 'vitest';
import { parseOrgWithMeta } from 'orgnote-api/parser';
import { withPickedDay } from 'src/utils/schedule-draft';
import { changeTaskScheduled, isSameSchedule } from './task-scheduled';

const HEADLINE = '* TODO My task';
const WITH_SCHEDULED = '* TODO My task\nSCHEDULED: <2026-05-17 Sun>\nbody';

test('changeTaskScheduled_addsScheduled_whenNotPresent', () => {
  const result = changeTaskScheduled(HEADLINE, 0, { date: '2026-05-17' });
  expect(result).toContain('SCHEDULED: <2026-05-17 Sun>');
});

test('changeTaskScheduled_replacesScheduled_whenAlreadyPresent', () => {
  const result = changeTaskScheduled(WITH_SCHEDULED, 0, { date: '2026-06-01' });
  expect(result).toContain('SCHEDULED: <2026-06-01 Mon>');
  expect(result).not.toContain('2026-05-17');
});

test('changeTaskScheduled_removesScheduled_whenDateUndefined', () => {
  const result = changeTaskScheduled(WITH_SCHEDULED, 0, undefined);
  expect(result).not.toContain('SCHEDULED:');
  expect(result).toContain('body');
});

test('changeTaskScheduled_preservesDeadline_whenChangingScheduled', () => {
  const content = '* TODO My task\nSCHEDULED: <2026-05-17 Sun>\nDEADLINE: <2026-05-20 Wed>\nbody';
  const result = changeTaskScheduled(content, 0, { date: '2026-06-01' });
  expect(result).toContain('DEADLINE: <2026-05-20 Wed>');
  expect(result).toContain('SCHEDULED: <2026-06-01 Mon>');
});

test('changeTaskScheduled_noChange_whenNoScheduledAndUndefined', () => {
  expect(changeTaskScheduled(HEADLINE, 0, undefined)).toBe(HEADLINE);
});

test('changeTaskScheduled_preservesBody_whenAddingScheduled', () => {
  const content = '* TODO My task\nbody content';
  const result = changeTaskScheduled(content, 0, { date: '2026-05-17' });
  expect(result).toContain('body content');
  expect(result).toContain('SCHEDULED:');
});

test('changeTaskScheduled_onlyModifiesTargetHeadline_withOffset', () => {
  const content = '* TODO First\nSCHEDULED: <2026-05-10 Sun>\n* TODO Second\nbody';
  const secondStart = content.indexOf('* TODO Second');
  const result = changeTaskScheduled(content, secondStart, { date: '2026-06-01' });
  expect(result).toContain('SCHEDULED: <2026-05-10 Sun>');
  expect(result).toContain('SCHEDULED: <2026-06-01 Mon>');
});

test('changeTaskScheduled_preservesRepeater_whenProvided', () => {
  const result = changeTaskScheduled(WITH_SCHEDULED, 0, {
    date: '2026-06-01',
    repeater: { type: '+', value: 1, unit: 'w' },
  });
  expect(result).toContain('SCHEDULED: <2026-06-01 Mon +1w>');
});

test('changeTaskScheduled_clearsRepeater_whenOmitted', () => {
  const content = '* TODO My task\nSCHEDULED: <2026-05-17 Sun +1d>\nbody';
  const result = changeTaskScheduled(content, 0, { date: '2026-06-01' });
  expect(result).toContain('SCHEDULED: <2026-06-01 Mon>');
  expect(result).not.toContain('+1d');
});

test('changeTaskScheduled_setsDate_onNestedHeadline', () => {
  const prefix = '* Root\n\n';
  const content = `${prefix}** TODO My nested task`;
  const headlineStart = prefix.length;
  const result = changeTaskScheduled(content, headlineStart, { date: '2026-06-01' });
  expect(result).toContain('SCHEDULED: <2026-06-01 Mon>');
  expect(result.indexOf('** TODO')).toBe(prefix.length);
});

test('changeTaskScheduled keeps a same-day time range when the task is edited', () => {
  const content = '* TODO Fake meeting\nSCHEDULED: <2026-01-10 Sat 10:00-11:30>\n';

  expect(
    changeTaskScheduled(content, 0, { date: '2026-01-10T10:00', to: '2026-01-10T11:30' }),
  ).toBe(content);
});

test('changeTaskScheduled writes a moved time range on its new day', () => {
  const content = '* TODO Fake meeting\nSCHEDULED: <2026-01-10 Sat 10:00-11:30>\n';

  expect(
    changeTaskScheduled(content, 0, { date: '2026-01-12T14:00', to: '2026-01-12T15:00' }),
  ).toBe('* TODO Fake meeting\nSCHEDULED: <2026-01-12 Mon 14:00-15:00>\n');
});

test('changeTaskScheduled inserts a schedule with a time range for a task without planning', () => {
  expect(
    changeTaskScheduled('* TODO Fake meeting\n', 0, { date: '2026-01-10T10:00', to: '2026-01-10T11:30' }),
  ).toBe('* TODO Fake meeting\nSCHEDULED: <2026-01-10 Sat 10:00-11:30>\n');
});

test('isSameSchedule compares schedule fields and ignores parser-only fields', () => {
  const parsed = { date: '2026-01-10T10:00', to: '2026-01-10T11:30', active: true, hasTime: true };

  expect(isSameSchedule({ date: '2026-01-10T10:00', to: '2026-01-10T11:30' }, parsed)).toBe(true);
  expect(isSameSchedule({ date: '2026-01-10T10:00' }, parsed)).toBe(false);
  expect(isSameSchedule(undefined, undefined)).toBe(true);
});

const TIMED_RANGE = '* TODO Fake meeting\nSCHEDULED: <2026-01-10 Sat 10:00-11:30>\n';

test('changeTaskScheduled keeps a time range when only the repeater changes', () => {
  expect(
    changeTaskScheduled(TIMED_RANGE, 0, { date: '2026-01-10', repeater: { type: '+', value: 1, unit: 'w' } }),
  ).toBe('* TODO Fake meeting\nSCHEDULED: <2026-01-10 Sat 10:00-11:30 +1w>\n');
});

test('changeTaskScheduled keeps the clock and range when a day is picked', () => {
  expect(changeTaskScheduled(TIMED_RANGE, 0, { date: '2026-01-12' })).toBe(
    '* TODO Fake meeting\nSCHEDULED: <2026-01-12 Mon 10:00-11:30>\n',
  );
});

test('changeTaskScheduled moves the range end with a day picked in the editor draft', () => {
  const draft = withPickedDay({ date: '2026-01-10T10:00', to: '2026-01-10T11:30' }, '2026-01-12');

  expect(changeTaskScheduled(TIMED_RANGE, 0, draft)).toBe(
    '* TODO Fake meeting\nSCHEDULED: <2026-01-12 Mon 10:00-11:30>\n',
  );
});

test('changeTaskScheduled clears the range end only when asked to', () => {
  expect(changeTaskScheduled(TIMED_RANGE, 0, { date: '2026-01-10T10:00', clearEnd: true })).toBe(
    '* TODO Fake meeting\nSCHEDULED: <2026-01-10 Sat 10:00>\n',
  );
});

test('changeTaskScheduled writes a new time range under a task with a body', () => {
  expect(
    changeTaskScheduled('* TODO Fake\nbody\n', 0, { date: '2026-01-10T10:00', to: '2026-01-10T11:30' }),
  ).toContain('SCHEDULED: <2026-01-10 Sat 10:00-11:30>');
});

test('changeTaskScheduled turns a date-only schedule into a time range', () => {
  expect(
    changeTaskScheduled('* TODO Fake\nSCHEDULED: <2026-01-09 Fri>\nbody\n', 0, {
      date: '2026-01-10T10:00',
      to: '2026-01-10T11:30',
    }),
  ).toBe('* TODO Fake\nSCHEDULED: <2026-01-10 Sat 10:00-11:30>\nbody\n');
});

test('isSameSchedule treats an unchanged mixed-precision range as the same schedule', () => {
  const scheduled = parseOrgWithMeta('* TODO Fake\nSCHEDULED: <2026-01-10 Sat>--<2026-01-11 Sun 15:45>\n').meta
    ?.headings?.[0]?.scheduled;
  const draft = scheduled && { date: scheduled.date, to: scheduled.to, repeater: scheduled.repeater, warning: scheduled.warning };

  expect(scheduled?.to).toBe('2026-01-11T15:45');
  expect(isSameSchedule(draft, scheduled)).toBe(true);
});
