interface ScheduleWithEnd {
  date: string;
  to?: string;
}

export const withPickedDay = <T extends ScheduleWithEnd>(schedule: T | undefined, date: string): T => {
  const next = { ...schedule, date } as T;
  delete next.to;
  return next;
};
