import { afterEach, expect, test, vi } from 'vitest';
import { StepTimer } from './parse-timings';

afterEach(() => vi.restoreAllMocks());

const fakeClock = (ticks: number[]): void => {
  let index = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => ticks[index++] ?? 0);
};

test('StepTimer summarises step durations with the longest, p95 and total work', () => {
  fakeClock([100, 0, 2, 10, 15, 20, 21]);
  const timer = new StepTimer();
  const results = [timer.time(() => 'a'), timer.time(() => 'b'), timer.time(() => 'c')];

  expect(results).toEqual(['a', 'b', 'c']);
  expect(timer.summary()).toEqual({
    startTime: 100,
    steps: 3,
    longestStep: 5,
    p95Step: 5,
    totalWork: 8,
  });
});

test('StepTimer of a parse without steps reports zeros', () => {
  const summary = new StepTimer().summary();

  expect([summary.steps, summary.longestStep, summary.p95Step, summary.totalWork]).toEqual([0, 0, 0, 0]);
});

test('StepTimer records a step that throws and rethrows its error', () => {
  fakeClock([0, 10, 17]);
  const timer = new StepTimer();

  expect(() =>
    timer.time(() => {
      throw new Error('fake failure');
    }),
  ).toThrow('fake failure');
  expect(timer.summary().totalWork).toBe(7);
});
