import { beforeAll, expect, test } from 'vitest';
import { initParserSync, parseOrgTimestamp } from '../index';
import { readParserWasm } from './wasm-bytes';

beforeAll(() => initParserSync(readParserWasm()));

test('parseOrgTimestamp_parsesActiveDateOnly', () => {
  const result = parseOrgTimestamp('<2026-05-13 Wed>');
  expect(result).toEqual({
    date: '2026-05-13',
    hasTime: false,
    active: true,
    repeater: undefined,
    warning: undefined,
  });
});

test('parseOrgTimestamp_parsesInactiveTimestamp_withTime', () => {
  const result = parseOrgTimestamp('[2026-05-13 Wed 10:30]');
  expect(result?.date).toBe('2026-05-13T10:30');
  expect(result?.hasTime).toBe(true);
  expect(result?.active).toBe(false);
});

test('parseOrgTimestamp_parsesRepeaterPlus', () => {
  expect(parseOrgTimestamp('<2026-05-13 Wed +1d>')?.repeater).toEqual({
    type: '+',
    value: 1,
    unit: 'd',
  });
});

test('parseOrgTimestamp_parsesRepeaterPlusPlus', () => {
  expect(parseOrgTimestamp('<2026-05-13 Wed ++2w>')?.repeater).toEqual({
    type: '++',
    value: 2,
    unit: 'w',
  });
});

test('parseOrgTimestamp_parsesRepeaterDotPlus', () => {
  expect(parseOrgTimestamp('<2026-05-13 Wed .+3m>')?.repeater).toEqual({
    type: '.+',
    value: 3,
    unit: 'm',
  });
});

test('parseOrgTimestamp_parsesWarning', () => {
  const result = parseOrgTimestamp('<2026-05-13 Wed -1d>');
  expect(result?.warning).toEqual({ type: '-', value: 1, unit: 'd' });
  expect(result?.repeater).toBeUndefined();
});

test('parseOrgTimestamp_parsesRepeaterAndWarning_together', () => {
  const result = parseOrgTimestamp('<2026-05-13 Wed +1d -2d>');
  expect(result?.repeater).toEqual({ type: '+', value: 1, unit: 'd' });
  expect(result?.warning).toEqual({ type: '-', value: 2, unit: 'd' });
});

test('parseOrgTimestamp_parsesAllRepeaterUnits', () => {
  expect(parseOrgTimestamp('<2026-05-13 Wed +1h>')?.repeater?.unit).toBe(
    'h'
  );
  expect(parseOrgTimestamp('<2026-05-13 Wed +1d>')?.repeater?.unit).toBe(
    'd'
  );
  expect(parseOrgTimestamp('<2026-05-13 Wed +1w>')?.repeater?.unit).toBe(
    'w'
  );
  expect(parseOrgTimestamp('<2026-05-13 Wed +1m>')?.repeater?.unit).toBe(
    'm'
  );
  expect(parseOrgTimestamp('<2026-05-13 Wed +1y>')?.repeater?.unit).toBe(
    'y'
  );
});

test('parseOrgTimestamp_acceptsDateWithoutDayName', () => {
  // Org Syntax makes the day name optional (parser deviation T18).
  expect(parseOrgTimestamp('<2026-05-13>')).toEqual({
    date: '2026-05-13',
    active: true,
    hasTime: false,
  });
});

test('parseOrgTimestamp_returnsUndefined_forMalformedInput', () => {
  expect(parseOrgTimestamp('')).toBeUndefined();
  expect(parseOrgTimestamp('not a date')).toBeUndefined();
  expect(parseOrgTimestamp('[2026-05-13 Wed>')).toBeUndefined();
  expect(parseOrgTimestamp('2026-05-13')).toBeUndefined();
});

test('parseOrgTimestamp_trimsSurroundingWhitespace', () => {
  expect(parseOrgTimestamp('  <2026-05-13 Wed>  ')?.date).toBe('2026-05-13');
});

test('parseOrgTimestamp reads a date range with the end in to', () => {
  expect(parseOrgTimestamp('<2026-05-13 Wed>--<2026-05-15 Fri>')).toMatchObject({
    date: '2026-05-13',
    to: '2026-05-15',
  });
});

test('parseOrgTimestamp reads a range whose end has its own time', () => {
  expect(parseOrgTimestamp('<2026-05-13 Wed>--<2026-05-14 Thu 15:45>')).toMatchObject({
    date: '2026-05-13',
    hasTime: false,
    to: '2026-05-14T15:45',
  });
});
