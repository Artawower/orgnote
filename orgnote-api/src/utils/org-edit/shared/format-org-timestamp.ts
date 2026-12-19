import type { OrgRepeater } from '../../../parser';
import type { OrgWarning } from '../types';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const pad2 = (value: number): string => String(value).padStart(2, '0');

const formatDateOnly = (date: Date): string =>
  `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;

const formatTime = (date: Date): string =>
  `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;

const dayName = (date: Date): string => DAY_NAMES[date.getDay()] ?? '';

const formatRepeater = (repeater: OrgRepeater | undefined): string =>
  repeater ? ` ${repeater.type}${repeater.value}${repeater.unit}` : '';

const formatWarning = (warning: OrgWarning | undefined): string =>
  warning ? ` ${warning.type}${warning.value}${warning.unit}` : '';

export interface FormatOrgStampOptions {
  active: boolean;
  withTime: boolean;
  repeater?: OrgRepeater;
  warning?: OrgWarning;
  to?: Date;
  toWithTime?: boolean;
}

const RANGE_SEPARATOR = '--';

const endHasTime = (options: FormatOrgStampOptions): boolean =>
  options.toWithTime ?? options.withTime;

const isTimeRangeOnOneDay = (date: Date, options: FormatOrgStampOptions): boolean =>
  !!options.to &&
  options.withTime &&
  endHasTime(options) &&
  formatDateOnly(date) === formatDateOnly(options.to);

const timeOf = (date: Date, options: FormatOrgStampOptions): string => {
  if (!options.withTime) return '';
  if (isTimeRangeOnOneDay(date, options)) return ` ${formatTime(date)}-${formatTime(options.to!)}`;
  return ` ${formatTime(date)}`;
};

export const formatOrgStamp = (
  date: Date,
  options: FormatOrgStampOptions
): string => {
  const brackets: [string, string] = options.active ? ['<', '>'] : ['[', ']'];
  const stamp = `${brackets[0]}${formatDateOnly(date)} ${dayName(date)}${timeOf(date, options)}${formatRepeater(options.repeater)}${formatWarning(options.warning)}${brackets[1]}`;
  if (!options.to || isTimeRangeOnOneDay(date, options)) return stamp;
  const end = formatOrgStamp(options.to, { active: options.active, withTime: endHasTime(options) });
  return `${stamp}${RANGE_SEPARATOR}${end}`;
};

export const formatInactiveTimestamp = (date: Date): string =>
  formatOrgStamp(date, { active: false, withTime: true });
