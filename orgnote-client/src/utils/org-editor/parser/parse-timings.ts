import { to } from 'orgnote-api/utils';

export type ParseOutcome = 'complete' | 'stopped' | 'abandoned' | 'failed';

export interface StepSummary {
  startTime: number;
  steps: number;
  longestStep: number;
  p95Step: number;
  totalWork: number;
}

export interface ParseTimings extends StepSummary {
  outcome: ParseOutcome;
  documentLength: number;
  coveredLength: number;
}

const P95 = 0.95;

const percentile = (sorted: readonly number[], fraction: number): number =>
  sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0;

export class StepTimer {
  private readonly durations: number[] = [];
  private readonly startTime = performance.now();

  get isEmpty(): boolean {
    return this.durations.length === 0;
  }

  time<T>(step: () => T): T {
    const start = performance.now();
    const result = to(step)();
    this.durations.push(performance.now() - start);
    if (result.isErr()) throw result.error;
    return result.value;
  }

  summary(): StepSummary {
    const sorted = [...this.durations].sort((a, b) => a - b);
    return {
      startTime: this.startTime,
      steps: sorted.length,
      longestStep: sorted.at(-1) ?? 0,
      p95Step: percentile(sorted, P95),
      totalWork: sorted.reduce((sum, duration) => sum + duration, 0),
    };
  }
}
