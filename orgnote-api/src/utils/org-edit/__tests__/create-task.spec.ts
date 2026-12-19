import { expect, test } from 'vitest';
import { createTask } from '../features/create-task';

test('createTask_writesPlainTask', () => {
  const result = createTask('', { title: 'Buy milk' });

  expect(result).toBe('* TODO Buy milk\n');
});

test('createTask_writesScheduledRepeater', () => {
  const result = createTask('', {
    title: 'Daily review',
    scheduled: {
      date: '2026-06-16',
      repeater: { type: '+', value: 1, unit: 'd' },
    },
  });

  expect(result).toBe('* TODO Daily review\nSCHEDULED: <2026-06-16 Tue +1d>\n');
});

test('createTask_writesScheduledRange', () => {
  const result = createTask('', {
    title: 'Conference',
    scheduled: { date: '2026-06-16', to: '2026-06-18' },
  });

  expect(result).toBe(
    '* TODO Conference\nSCHEDULED: <2026-06-16 Tue>--<2026-06-18 Thu>\n',
  );
});

test('createTask_writesHabitProperties', () => {
  const result = createTask('', {
    title: 'Drink water',
    isHabit: true,
    scheduled: {
      date: '2026-06-16',
      repeater: { type: '.+', value: 1, unit: 'd' },
    },
  });

  expect(result).toBe(
    '* TODO Drink water\nSCHEDULED: <2026-06-16 Tue .+1d>\n:PROPERTIES:\n:STYLE: habit\n:END:\n',
  );
});

test('createTask writes a same-day time range inside one timestamp', () => {
  expect(
    createTask('', {
      title: 'Fake meeting',
      scheduled: { date: '2026-01-10T10:00', to: '2026-01-10T11:30' },
    })
  ).toBe('* TODO Fake meeting\nSCHEDULED: <2026-01-10 Sat 10:00-11:30>\n');
});

test('createTask keeps the time of a range end when only the end has one', () => {
  expect(
    createTask('', { title: 'Fake trip', scheduled: { date: '2026-01-10', to: '2026-01-11T15:45' } })
  ).toBe('* TODO Fake trip\nSCHEDULED: <2026-01-10 Sat>--<2026-01-11 Sun 15:45>\n');
});
