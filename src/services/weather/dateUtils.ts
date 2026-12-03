/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export function dayKey(date: Date): string {
  return date.toLocaleDateString('en-US', { year: 'numeric', month: '2-digit', day: '2-digit' });
}

export function hourKey(date: Date): number {
  const d = new Date(date);
  d.setMinutes(0, 0, 0);
  return d.getTime();
}

export function startOfLocalDay(date: Date): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

/** Midnight at the location, so a timestamp later in the day still opens that local day. */
export function startOfZonedDay(
  date: Date,
  timeZone?: string,
  offsetMinutes?: number
): Date {
  if (timeZone) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? '0');
    const elapsedMs = ((pick('hour') % 24) * 3600 + pick('minute') * 60 + pick('second')) * 1000 + date.getMilliseconds();
    return new Date(date.getTime() - elapsedMs);
  }
  if (typeof offsetMinutes === 'number') {
    const shifted = date.getTime() + offsetMinutes * 60_000;
    const start = Math.floor(shifted / 86_400_000) * 86_400_000;
    return new Date(start - offsetMinutes * 60_000);
  }
  return startOfLocalDay(date);
}

export function interpolateLinear(a: number, b: number, ratio: number): number {
  return a + (b - a) * ratio;
}

export function interpolateAngleDeg(a: number, b: number, ratio: number): number {
  let diff = ((b - a + 540) % 360) - 180;
  return (a + diff * ratio + 360) % 360;
}
