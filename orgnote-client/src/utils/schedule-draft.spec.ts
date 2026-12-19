import { expect, test } from 'vitest';
import { withPickedDay } from './schedule-draft';

test('withPickedDay sets the picked day and drops the inherited range end', () => {
  const picked = withPickedDay(
    { date: '2026-01-10T10:00', to: '2026-01-10T11:30', repeater: { type: '+', value: 1, unit: 'w' } },
    '2026-01-12',
  );

  expect(picked).toEqual({ date: '2026-01-12', repeater: { type: '+', value: 1, unit: 'w' } });
});

test('withPickedDay builds a schedule when there was none', () => {
  expect(withPickedDay(undefined, '2026-01-12')).toEqual({ date: '2026-01-12' });
});
