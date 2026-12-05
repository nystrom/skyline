import assert from 'node:assert/strict';
import test from 'node:test';
import type { SavedLocation, UserSettings } from '../src/types';
import { fetchWeatherForLocation, resolveProvider } from '../src/services/weather/weatherOrchestrator';

const settings: UserSettings = {
  apiKey: '', city: '', provider: 'auto', theme: 'system', tempUnit: 'C',
  windSpeedUnit: 'm/s', precipUnit: 'mm/h', clockFormat: '24h', units: 'metric',
  showSunriseSunset: true, showMoonriseMoonset: true, refreshIntervalMinutes: 10,
};

const alba: SavedLocation = { id: 'alba', label: 'Alba', country: 'IT', lat: 44.7007, lon: 8.0358 };
const hour = 3600;
const day = 24 * hour;

function forecast(days: number, temp: number | null, precipProb: number | null) {
  const now = Math.floor(Date.now() / 1000);
  const midnight = now - now % day;
  const times = Array.from({ length: days * 24 }, (_, i) => midnight + i * hour);
  const dates = times.filter((_, i) => i % 24 === 0);
  return {
    timezone: 'UTC', utc_offset_seconds: 0,
    current: { time: now, temperature_2m: temp, is_day: 1 },
    hourly: { time: times, temperature_2m: times.map(() => temp), precipitation_probability: times.map(() => precipProb) },
    daily: {
      time: dates,
      temperature_2m_min: dates.map(() => temp), temperature_2m_max: dates.map(() => temp),
      precipitation_probability_max: dates.map(() => precipProb), weather_code: dates.map(() => 0),
      wind_speed_10m_max: dates.map(() => 0), wind_direction_10m_dominant: dates.map(() => 0),
    },
  };
}

test('Auto selects regional providers regardless of OpenWeather credentials; explicit choice wins', () => {
  for (const apiKey of ['', '1234567890abcdef1234567890abcdef']) {
    const auto = { ...settings, apiKey };
    assert.equal(resolveProvider('ch', auto), 'meteoswiss');
    assert.equal(resolveProvider('IT', auto), 'italiameteo');
    assert.equal(resolveProvider('US', auto), 'nws');
    assert.equal(resolveProvider('IT', { ...auto, provider: 'arpae' }), 'arpae');
  }
});

test('Auto preserves the regional forecast and appends only available days; empty regional data falls back', async (t) => {
  let regionalTemp: number | null = 2;
  let regionalProbability: number | null = null;
  let globalDays = 16;
  const models: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const url = new URL(input);
    if (url.hostname !== 'api.open-meteo.com') return new Response(null, { status: 404 });
    const model = url.searchParams.get('models');
    assert.ok(model);
    models.push(model);
    return Response.json(model === 'italia_meteo_arpae_icon_2i'
      ? forecast(5, regionalTemp, regionalProbability)
      : forecast(globalDays, 8, 30));
  });

  const blend = await fetchWeatherForLocation(alba, settings, undefined, true);
  assert.equal(blend.resolvedProvider, 'italiameteo');
  assert.equal(blend.data.current.temp, 2);
  assert.deepEqual(blend.data.forecastProviders, ['italiameteo', 'arpae']);
  assert.deepEqual(models.sort(), ['best_match', 'italia_meteo_arpae_icon_2i']);
  assert.deepEqual(blend.data.daily.map((date) => date.tempMax), [2, 2, 2, 2, 2, ...Array(11).fill(8)]);
  assert.equal(blend.data.daily[0].precipProb, 30);
  const hourly = (i: number) => blend.data.daily[i].timelineEvents.filter((event) => event.type === 'hourly_status');
  assert.ok(hourly(4).length && hourly(4).every((event) => event.temp === 2 && event.precipProb === 30));
  assert.ok(hourly(5).length && hourly(5).every((event) => event.temp === 8));

  globalDays = 5;
  regionalProbability = 15;
  const regionalOnly = await fetchWeatherForLocation(alba, settings, undefined, true);
  assert.deepEqual(regionalOnly.data.forecastProviders, ['italiameteo']);

  regionalTemp = null;
  globalDays = 12;
  const fallback = await fetchWeatherForLocation(alba, settings, undefined, true);
  assert.equal(fallback.resolvedProvider, 'arpae');
  assert.equal(fallback.data.current.temp, 8);
  assert.deepEqual(fallback.data.forecastProviders, ['arpae']);
  assert.equal(fallback.data.daily.length, 12);
});
