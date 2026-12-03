import assert from 'node:assert/strict';
import test from 'node:test';
import { precipitationNarrative } from './precipitationNarrative';
import type { WxHour } from './wxTypes';

const HOUR = 3_600_000;
const defaults = { clockFormat: '24h', timeZone: 'Europe/Zurich', currentCondition: 'clear' } as const;

function forecast(start: string, values: Partial<WxHour>[]) {
  return values.map((value, i) => ({
    at: Date.parse(start) + i * HOUR,
    mm: 0,
    prob: 0,
    cond: 'clear' as const,
    ...value,
  }));
}

test('uses the first contiguous spell, not every wet hour that day', () => {
  const hours = forecast('2026-12-03T12:00Z', [{}, { mm: 1 }, { mm: 2 }, {}, { mm: 5 }]);
  assert.deepEqual(precipitationNarrative(hours, defaults), {
    headline: 'Rain likely',
    sub: 'Today, 14:00–16:00',
  });
});

test('widens an isolated rain hour at least six hours out', () => {
  const hours = forecast('2026-12-03T08:00Z', [{}, {}, {}, {}, {}, {}, { mm: 0.2 }, {}]);
  assert.deepEqual(precipitationNarrative(hours, defaults), {
    headline: 'Rain likely',
    sub: 'Today, 14:00–17:00',
  });
});

test('shows a possible window and respects a 12-hour clock across midnight', () => {
  const hours = forecast('2026-12-03T21:00Z', [{}, { prob: 40 }, { prob: 40 }, {}]);
  assert.deepEqual(precipitationNarrative(hours, { ...defaults, clockFormat: '12h' }), {
    headline: 'Rain possible',
    sub: 'Today 11:00 PM to tomorrow 1:00 AM',
  });
});

test('keeps present rain distinct from a forecast and does not call snow rain', () => {
  const wet = forecast('2026-12-03T12:00Z', [{ mm: 1 }, {}]);
  assert.equal(precipitationNarrative(wet, { ...defaults, currentCondition: 'rain' })?.headline, 'Rain now');
  assert.equal(precipitationNarrative(wet, defaults)?.headline, 'Rain likely');
  const snowy = forecast('2026-12-03T12:00Z', [{ cond: 'snow', mm: 1 }, {}]);
  assert.equal(precipitationNarrative(snowy, defaults)?.headline, 'Snow likely');
});

test('does not bridge missing forecast hours', () => {
  const start = '2026-12-03T12:00Z';
  const hours = forecast(start, [{ mm: 1 }, { mm: 1, at: Date.parse(start) + 2 * HOUR }]);
  assert.equal(precipitationNarrative(hours, defaults)?.sub, 'Today, 13:00–14:00');
});

test('labels both offsets when daylight saving time ends', () => {
  const hours = forecast('2026-10-25T00:00Z', [{ mm: 1 }, {}]);
  assert.equal(precipitationNarrative(hours, defaults)?.sub, 'Today, 02:00 GMT+2–02:00 GMT+1');
});

test('leaves an entirely dry forecast to the existing conditions summary', () => {
  assert.equal(precipitationNarrative(forecast('2026-12-03T12:00Z', [{}, {}]), defaults), null);
});
