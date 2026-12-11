import { EDITOR_SCOPE, recordDuration } from 'src/boot/perf-timer';
import type { ParseTimings } from '../parser';

const CHARS_PER_K = 1000;

const kChars = (length: number): string => `${Math.round(length / CHARS_PER_K)}K chars`;

const parseLabel = ({ outcome, coveredLength, documentLength, steps }: ParseTimings): string =>
  `parse ${outcome} ${kChars(coveredLength)} of ${kChars(documentLength)}, ${steps} steps`;

export const recordParseTimings = (timings: ParseTimings): void => {
  const prefix = parseLabel(timings);
  const entries: [string, number][] = [
    ['longest step', timings.longestStep],
    ['p95 step', timings.p95Step],
    ['total work', timings.totalWork],
  ];
  entries.forEach(([name, duration]) =>
    recordDuration(EDITOR_SCOPE, `${prefix}: ${name}`, { startTime: timings.startTime, duration }),
  );
};
