import { afterEach, expect, test } from 'vitest';
import { clearAllMeasurements, EDITOR_SCOPE, getScopeReport } from 'src/boot/perf-timer';
import { recordParseTimings } from './parse-timings-report';

afterEach(() => clearAllMeasurements());

test('recordParseTimings adds the longest, p95 and total work of a parse to the editor report', () => {
  recordParseTimings({
    startTime: 10,
    outcome: 'stopped',
    documentLength: 4000,
    coveredLength: 1500,
    steps: 7,
    longestStep: 6,
    p95Step: 5,
    totalWork: 20,
  });

  expect(getScopeReport(EDITOR_SCOPE).measurements.map(({ name, duration }) => [name, duration])).toEqual([
    ['parse stopped 2K chars of 4K chars, 7 steps: longest step', 6],
    ['parse stopped 2K chars of 4K chars, 7 steps: p95 step', 5],
    ['parse stopped 2K chars of 4K chars, 7 steps: total work', 20],
  ]);
});
