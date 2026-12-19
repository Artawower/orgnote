import { expect, test } from 'vitest';
import {
  formatInactiveTimestamp,
  formatOrgStamp,
} from '../shared/format-org-timestamp';

test('formatOrgStamp_formatsActiveDateOnly', () => {
  expect(
    formatOrgStamp(new Date(2026, 4, 13, 10, 53), {
      active: true,
      withTime: false,
    })
  ).toBe('<2026-05-13 Wed>');
});

test('formatOrgStamp_formatsActiveDateWithTimeAndDailyRepeater', () => {
  expect(
    formatOrgStamp(new Date(2026, 4, 13, 10, 53), {
      active: true,
      withTime: true,
      repeater: { type: '+', value: 1, unit: 'd' },
    })
  ).toBe('<2026-05-13 Wed 10:53 +1d>');
});

test('formatInactiveTimestamp_formatsInactiveTimestamp', () => {
  expect(formatInactiveTimestamp(new Date(2026, 4, 13, 10, 53))).toBe(
    '[2026-05-13 Wed 10:53]'
  );
});

test('formatOrgStamp_includesWarningSuffix_afterRepeater', () => {
  expect(
    formatOrgStamp(new Date(2026, 4, 13, 10, 53), {
      active: true,
      withTime: false,
      repeater: { type: '+', value: 1, unit: 'd' },
      warning: { type: '-', value: 2, unit: 'd' },
    })
  ).toBe('<2026-05-13 Wed +1d -2d>');
});

test('formatOrgStamp writes a time range on one day inside a single timestamp', () => {
  expect(
    formatOrgStamp(new Date(2026, 0, 10, 10, 0), {
      active: true,
      withTime: true,
      to: new Date(2026, 0, 10, 11, 30),
    })
  ).toBe('<2026-01-10 Sat 10:00-11:30>');
});

test('formatOrgStamp writes a range across days as two timestamps', () => {
  expect(
    formatOrgStamp(new Date(2026, 0, 10), {
      active: true,
      withTime: false,
      to: new Date(2026, 0, 12),
    })
  ).toBe('<2026-01-10 Sat>--<2026-01-12 Mon>');
});

test('formatOrgStamp writes the end with its own time precision', () => {
  expect(
    formatOrgStamp(new Date(2026, 0, 10), {
      active: true,
      withTime: false,
      to: new Date(2026, 0, 11, 15, 45),
      toWithTime: true,
    })
  ).toBe('<2026-01-10 Sat>--<2026-01-11 Sun 15:45>');
});
