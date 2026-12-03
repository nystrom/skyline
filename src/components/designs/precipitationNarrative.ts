import type { WxHour, WxIconType } from './wxTypes';

interface Options {
  timeZone?: string;
  clockFormat: '12h' | '24h';
  currentCondition: WxIconType;
}

const HOUR = 3_600_000;
type Precipitation = 'rain' | 'snow';
type Hour = Pick<WxHour, 'at' | 'cond' | 'mm' | 'prob'>;

function precipitation(hour: Hour): Precipitation | null {
  if (hour.cond === 'snow') return 'snow';
  return hour.mm >= 0.2 || hour.prob >= 35 ? 'rain' : null;
}

const rainConditions = new Set<WxIconType>(['rain', 'heavy', 'storm']);

function describeRange(start: number, end: number, today: number, options: Options): string {
  const { timeZone, clockFormat } = options;
  const timeOptions: Intl.DateTimeFormatOptions = {
    hour: clockFormat === '24h' ? '2-digit' : 'numeric',
    minute: '2-digit',
    hourCycle: clockFormat === '24h' ? 'h23' : 'h12',
    timeZone,
  };
  const date = new Intl.DateTimeFormat('en-US', {
    year: 'numeric', month: 'numeric', day: 'numeric', timeZone,
  });
  const day = (at: number) => {
    const parts = date.formatToParts(at);
    const number = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
    return Date.UTC(number('year'), number('month') - 1, number('day'));
  };
  const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone });
  const currentDay = day(today);
  const shortDay = (at: number) => {
    const target = day(at);
    if (target === currentDay) return 'Today';
    if (target === currentDay + HOUR * 24) return 'Tomorrow';
    return weekday.format(at);
  };

  const offset = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' });
  const getOffset = (at: number) => offset.formatToParts(at).find((part) => part.type === 'timeZoneName')?.value;
  const time = new Intl.DateTimeFormat('en-US', {
    ...timeOptions,
    // Disambiguate repeated clock hours on daylight saving transitions.
    ...(getOffset(start) !== getOffset(end) ? { timeZoneName: 'shortOffset' } : {}),
  });

  if (day(start) !== day(end)) {
    const endDay = shortDay(end);
    return `${shortDay(start)} ${time.format(start)} to ${endDay === 'Tomorrow' ? 'tomorrow' : endDay} ${time.format(end)}`;
  }
  return `${shortDay(start)}, ${time.format(start)}–${time.format(end)}`;
}

/** Summarize the first contiguous wet spell, without suggesting a precise onset or clearing time. */
export function precipitationNarrative(hours: readonly Hour[], options: Options) {
  const start = hours.findIndex((hour) => precipitation(hour) !== null);
  if (start < 0) return null;
  const first = hours[start];
  const kind = precipitation(first);
  if (kind === null) return null;
  let last = start;
  while (last + 1 < hours.length && hours[last + 1].at - hours[last].at === HOUR
        && precipitation(hours[last + 1]) === kind) last += 1;

  const spell = hours.slice(start, last + 1);
  const likely = spell.some((hour) => hour.mm >= 0.2 || hour.prob >= 50 || hour.cond === 'snow');
  const active = start === 0 && (kind === 'snow'
    ? options.currentCondition === 'snow'
    : rainConditions.has(options.currentCondition));
  const title = kind === 'rain' ? 'Rain' : 'Snow';

  // For a lone wet hour six or more hours away, show adjacent hours as timing
  // uncertainty when available. This is a display heuristic, not a probability interval.
  let from = first.at;
  let until = hours[last].at + HOUR;
  if (kind === 'rain' && last === start && first.at - hours[0].at >= 6 * HOUR) {
    const before = hours[start - 1];
    const after = hours[start + 1];
    if (first.at - before.at === HOUR && !precipitation(before)) from -= HOUR;
    if (after && after.at - first.at === HOUR && !precipitation(after)) until += HOUR;
  }

  return {
    headline: `${title} ${active ? 'now' : likely ? 'likely' : 'possible'}`,
    sub: describeRange(from, until, hours[0].at, options),
  };
}
