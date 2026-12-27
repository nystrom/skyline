import assert from 'node:assert/strict';
import test from 'node:test';
import { applyConditionsHistory } from '../src/data/conditionsHistory';
import type { WeatherData, WeatherTimelineEvent } from '../src/types';

const HOUR = 3_600_000;
const start = Date.UTC(2026, 11, 27, 8);
const place = { id: 'z', label: 'Zurich', lat: 47.3769, lon: 8.5417 };

function forecast(temp: number): WeatherData {
  const events = [0, 1, 2].map((i) => ({
    id: `${i}`, type: 'hourly_status', time: new Date(start + i * HOUR), temp: 20, precipProb: 50, sources: ['yr'],
  })) as WeatherTimelineEvent[];
  return {
    current: { temp, windSpeed: 2, windDeg: NaN, humidity: 80, precipAccum: 0, description: 'Clear', iconName: 'sun' },
    daily: [{ timelineEvents: events }],
  } as unknown as WeatherData;
}

function memory() {
  const items = new Map<string, string>();
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) };
}

const hours = (data: WeatherData) => data.daily[0].timelineEvents.map((e) => [e.recorded ?? false, e.temp]);

test('past hours show what was saved at the time, and only for that place', () => {
  const storage = memory();
  applyConditionsHistory(storage, place, forecast(3), true, start + 60_000);
  const later = applyConditionsHistory(storage, place, forecast(5), true, start + 2 * HOUR);
  // The 09:00 load never happened, so that hour is not marked.
  assert.deepEqual(hours(later), [[true, 3], [false, 20], [true, 5]]);
  assert.ok(Number.isNaN(later.daily[0].timelineEvents[0].windDeg));

  const elsewhere = applyConditionsHistory(storage, { ...place, lat: 10 }, forecast(9), false, start + 2 * HOUR);
  assert.ok(hours(elsewhere).every(([recorded]) => !recorded));
});

test('stale data is not saved, and old samples are dropped', () => {
  const storage = memory();
  assert.ok(hours(applyConditionsHistory(storage, place, forecast(3), false, start)).every(([recorded]) => !recorded));
  applyConditionsHistory(storage, place, forecast(3), true, start);
  applyConditionsHistory(storage, place, forecast(4), true, start + 48 * HOUR);
  assert.deepEqual(hours(applyConditionsHistory(storage, place, forecast(4), false, start + 48 * HOUR))[0], [false, 20]);
});
