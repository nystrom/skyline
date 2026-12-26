import assert from 'node:assert/strict';
import test from 'node:test';
import { getWeatherProvider } from '../src/services/weather/providerRegistry';
import { fetchAllWarnings } from '../src/services/weather/warningsService';
import type { SavedLocation, UserSettings } from '../src/types';
import { fetchWeatherForLocation, resolveProvider } from '../src/services/weather/weatherOrchestrator';

const settings: UserSettings = {
  apiKey: '', city: '', provider: 'auto', theme: 'system', tempUnit: 'C',
  windSpeedUnit: 'm/s', precipUnit: 'mm/h', clockFormat: '24h', units: 'metric',
  showSunMoonTimes: true, refreshIntervalMinutes: 10,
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
    const extended = {
      GB: 'ukmetoffice', UK: 'ukmetoffice', IE: 'meteireann', FR: 'meteofrance', DE: 'dwd',
      CA: 'eccc', AT: 'geosphere', ES: 'dwdeurope', PT: 'dwdeurope', NL: 'knmi',
    };
    for (const [country, provider] of Object.entries(extended)) {
      assert.equal(resolveProvider(country, auto), provider);
    }
    assert.equal(resolveProvider('AT', { ...auto, provider: 'ecmwf' }), 'ecmwf');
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


test('an empty primary alert feed does not hide an upcoming fallback alert', async (t) => {
  const berlin = { id: 'berlin', label: 'Berlin', country: 'DE', lat: 52.52, lon: 13.405 };
  const now = Math.floor(Date.now() / 1000);
  const configured = { ...settings, apiKey: '1234567890abcdef1234567890abcdef' };
  t.mock.method(getWeatherProvider('openweather'), 'fetchRaw', async () => { throw new Error('Forecast unavailable'); });
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const url = new URL(input);
    if (url.hostname === 'api.open-meteo.com') return Response.json(forecast(5, 8, 30));
    if (url.hostname === 'maps.dwd.de') return Response.json({ features: [] });
    if (url.pathname === '/data/3.0/onecall') return Response.json({ alerts: [
      { sender_name: 'Fallback weather agency', event: 'Ice warning', start: now + 3600, end: now + 7200 },
      { sender_name: 'Fallback weather agency', event: 'Expired warning', start: now - 7200, end: now - 3600 },
    ] });
    return new Response(null, { status: 404 });
  });
  const result = await fetchWeatherForLocation(berlin, configured, undefined, true);
  assert.equal(result.resolvedProvider, 'dwd');
  assert.deepEqual(result.data.alerts?.map(({ event }) => event), ['Ice warning']);
  assert.equal(result.data.current.warnings, undefined);
  assert.equal(result.data.alertStatus, 'partial');
});

test('official local alerts are matched to the forecast coordinates', async (t) => {
  const toronto = { label: 'Toronto', country: 'CA', lat: 43.65, lon: -79.38 };
  const rectangle = (x: number) => ({ type: 'Polygon', coordinates: [[[x, 43], [x + 1, 43], [x + 1, 44], [x, 44], [x, 43]]] });
  const valid = new Date(Date.now() - 3600000).toISOString();
  const expiration = new Date(Date.now() + 3600000).toISOString();
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    assert.equal(new URL(input).hostname, 'api.weather.gc.ca');
    return Response.json({ features: [
      { geometry: rectangle(-80), properties: { alert_name_en: 'Freezing rain warning', validity_datetime: valid, expiration_datetime: expiration } },
      { geometry: rectangle(-78), properties: { alert_name_en: 'Elsewhere', validity_datetime: valid, expiration_datetime: expiration } },
    ] });
  });
  const result = await fetchAllWarnings(toronto, settings);
  assert.equal(result.status, 'available');
  assert.deepEqual(result.warnings.map(({ event }) => event), ['Freezing rain warning']);
});

function metNorwaySeries() {
  const start = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  return { properties: { timeseries: Array.from({ length: 72 }, (_, i) => ({
    time: new Date(start + i * 3_600_000).toISOString(),
    data: {
      instant: { details: { air_temperature: 4, wind_speed: 2, wind_from_direction: 90, relative_humidity: 70 } },
      next_1_hours: { summary: { symbol_code: 'lightrain' }, details: { precipitation_amount: 0.2 } },
    },
  })) } };
}

test('MET Norway answers only when Open-Meteo cannot', async (t) => {
  const zurich = { id: 'zurich', label: 'Zurich', country: 'CH', lat: 47.3769, lon: 8.5417 };
  let openMeteoStatus = 429;
  const hosts: string[] = [];
  const models = new Set<string | null>();
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const url = new URL(input);
    hosts.push(url.hostname);
    if (url.hostname === 'api.open-meteo.com') {
      models.add(url.searchParams.get('models'));
      return openMeteoStatus === 200 ? Response.json(forecast(5, 8, 30))
        : Response.json({ error: true, reason: 'Daily API request limit exceeded.' }, { status: openMeteoStatus });
    }
    if (url.hostname === 'api.met.no') return Response.json(metNorwaySeries());
    return new Response(null, { status: 404 });
  });

  const fallback = await fetchWeatherForLocation(zurich, settings, undefined, true);
  assert.equal(fallback.resolvedProvider, 'yr');
  assert.equal(fallback.data.current.temp, 4);
  assert.ok(fallback.data.daily[0].timelineEvents.some((event) => event.type === 'hourly_status'));
  // A quota refusal is not retried with another MeteoSwiss model.
  assert.deepEqual([...models].sort(), ['best_match', 'meteoswiss_icon_seamless']);

  openMeteoStatus = 200;
  hosts.length = 0;
  const primary = await fetchWeatherForLocation(zurich, settings, undefined, true);
  assert.equal(primary.resolvedProvider, 'meteoswiss');
  assert.ok(!hosts.includes('api.met.no'));
});

test('hourly rows survive a forecast that crosses New Year', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 30, 12) });
  t.mock.method(globalThis, 'fetch', async (input: string) =>
    new URL(input).hostname === 'api.open-meteo.com'
      ? Response.json(forecast(5, 8, 30))
      : new Response(null, { status: 404 }));

  const { data } = await fetchWeatherForLocation(alba, settings, undefined, true);
  assert.equal(data.daily.length, 5);
  for (const day of data.daily) {
    assert.ok(day.timelineEvents.some((event) => event.type === 'hourly_status'), day.shortDate);
  }
});

test('sunrise and sunset are calculated from the date and place', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 26, 12) });
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const url = new URL(input);
    if (url.hostname !== 'api.open-meteo.com') return new Response(null, { status: 404 });
    assert.doesNotMatch(url.searchParams.get('daily') ?? '', /sunrise|sunset/);
    return Response.json(forecast(5, 8, 30));
  });

  const { data } = await fetchWeatherForLocation(alba, settings, undefined, true);
  // Late December in Alba: sunrise about 07:00 UTC, sunset about 15:50 UTC.
  assert.equal(data.current.sunriseTime.getUTCHours(), 7);
  assert.equal(data.current.sunsetTime.getUTCHours(), 15);
  for (const day of data.daily) {
    assert.ok(day.timelineEvents.some((event) => event.type === 'sunrise'));
  }
});

test('each hour records which provider supplied it', async (t) => {
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const url = new URL(input);
    if (url.hostname !== 'api.open-meteo.com') return new Response(null, { status: 404 });
    return Response.json(url.searchParams.get('models') === 'italia_meteo_arpae_icon_2i'
      ? forecast(2, 2, 10)
      : forecast(5, 8, 30));
  });

  const { data } = await fetchWeatherForLocation(alba, settings, undefined, true);
  const sources = (day: number) => [...new Set(data.daily[day].timelineEvents
    .filter((event) => event.type === 'hourly_status')
    .flatMap((event) => event.sources ?? []))];
  assert.deepEqual(sources(0), ['italiameteo']);
  assert.deepEqual(sources(4), ['arpae']);
});

test('a variable wind direction is not reported as north', async (t) => {
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    if (new URL(input).hostname !== 'api.open-meteo.com') return new Response(null, { status: 404 });
    const body = forecast(3, 8, 30);
    const noDirection = body.hourly.time.map(() => null);
    return Response.json({ ...body,
      current: { ...body.current, wind_direction_10m: null },
      hourly: { ...body.hourly, wind_direction_10m: noDirection },
    });
  });

  const { data } = await fetchWeatherForLocation(alba, settings, undefined, true);
  assert.ok(Number.isNaN(data.current.windDeg));
  const hours = data.daily[1].timelineEvents.filter((event) => event.type === 'hourly_status');
  assert.ok(hours.length && hours.every((event) => Number.isNaN(event.windDeg)));
});

test('hours before the first reading are marked as missing, not copied', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 26, 12) });
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    if (new URL(input).hostname !== 'api.open-meteo.com') return new Response(null, { status: 404 });
    const body = forecast(3, 8, 30);
    const from = body.hourly.time.findIndex((time) => time >= Date.now() / 1000);
    return Response.json({ ...body, hourly: Object.fromEntries(
      Object.entries(body.hourly).map(([key, values]) => [key, (values as unknown[]).slice(from)])) });
  });

  const { data } = await fetchWeatherForLocation(alba, settings, undefined, true);
  const today = data.daily[0].timelineEvents.filter((event) => event.type === 'hourly_status');
  const missing = today.filter((event) => event.missing);
  assert.ok(missing.length > 0);
  assert.ok(missing.every((event) => event.time.getTime() < Date.now() && event.sources?.length === 0));
  assert.ok(today.filter((event) => event.time.getTime() >= Date.now()).every((event) => !event.missing));
});
