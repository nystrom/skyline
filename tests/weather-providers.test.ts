import assert from 'node:assert/strict';
import test from 'node:test';
import { getWeatherProvider } from '../src/services/weather/providerRegistry';
import { parseMetarCsv, toHourlySlots } from '../src/services/weather/observations';
import { WeatherKind } from '../src/services/weather/weatherKind';
import { mergeRawHourlyLayers } from '../src/services/weather/forecastNormalize';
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

test('past hours show station readings in place of the forecast', async (t) => {
  const now = Date.UTC(2026, 11, 26, 18, 30);
  t.mock.timers.enable({ apis: ['Date'], now });
  const reading = (iso: string, temperature: number) => ({ properties: {
    timestamp: iso, textDescription: 'Cloudy', icon: 'https://api.weather.gov/icons/land/day/ovc',
    temperature: { value: temperature }, windSpeed: { value: 36 }, windDirection: { value: 270 },
  } });
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const url = new URL(input);
    if (url.hostname === 'api.open-meteo.com') return Response.json(forecast(3, 8, 30));
    if (url.pathname.startsWith('/points/')) {
      return Response.json({ properties: { observationStations: 'https://api.weather.gov/stations-list' } });
    }
    if (url.pathname === '/stations-list') return Response.json({ features: [{ id: 'https://api.weather.gov/stations/KTEST' }] });
    if (url.pathname === '/stations/KTEST/observations') return Response.json({ features: [
      reading('2026-12-26T14:52:00+00:00', -3),
      reading('2026-12-26T14:30:00+00:00', 20),
    ] });
    return new Response(null, { status: 404 });
  });

  const washington = { id: 'dc', label: 'Washington', country: 'US', lat: 38.8951, lon: -77.0364 };
  const { data } = await fetchWeatherForLocation(washington, { ...settings, provider: 'arpae' }, undefined, true);
  const hour = (utc: number) => data.daily[0].timelineEvents.find((event) =>
    event.type === 'hourly_status' && event.time.getTime() === Date.UTC(2026, 11, 26, utc))!;
  // The reading nearest 15:00 replaces the forecast for that hour.
  assert.equal(hour(15).temp, -3);
  assert.equal(hour(15).windSpeed, 10);
  assert.deepEqual(hour(15).sources, ['nws']);
  assert.ok(data.forecastProviders?.includes('nws'));
  assert.equal(hour(16).temp, 8);
});

test('airport reports are read into conditions, wind and temperature', () => {
  const [rain, calm, ...rest] = parseMetarCsv([
    'station,valid,tmpc,skyc1,skyc2,skyc3,wxcodes,sknt,drct,relh,p01m',
    'LSZH,2026-12-26 15:50,6.00,FEW,BKN,,-RA VCSH,10.00,210.00,93.29,0.20',
    'LSZH,2026-12-26 16:20,5.00,SCT,,,,0.00,,93.00,0.00',
    'LSZH,2026-12-26 16:50,,OVC,,,,2.00,200.00,93.00,0.00',
  ].join('\n'));
  assert.equal(rest.length, 0, 'a report without a temperature is skipped');
  assert.equal(rain.time.toISOString(), '2026-12-26T15:50:00.000Z');
  assert.equal(rain.kind, 'rain_light');
  assert.equal(Math.round(rain.windSpeed!), 5);
  assert.equal(calm.kind, 'partly_cloudy');
  assert.ok(Number.isNaN(calm.windDeg));
});

test('a report without a sky condition keeps its temperature', () => {
  const at = (iso: string, temp: number, kind?: WeatherKind) => ({
    time: new Date(iso), temp, kind, windSpeed: 1, windDeg: 0, humidity: 50, precipAccum: 0,
  });
  const slots = toHourlySlots([
    at('2026-12-26T04:52:00Z', 1),
    at('2026-12-26T05:52:00Z', 0.5, WeatherKind.Clear),
    at('2026-12-26T09:00:00Z', 2),
  ], 'metar', Date.parse('2026-12-26T12:00:00Z'));
  assert.deepEqual(slots.map((slot) => [slot.time.getUTCHours(), slot.temp, slot.kind]),
    // 09:00 has no sky report within an hour, so it is left out.
    [[5, 1, 'clear'], [6, 0.5, 'clear']]);
});

test('a report without wind takes the forecast wind, not calm', () => {
  const slot = (windSpeed: number | null, temp: number) => ({
    time: new Date('2026-12-26T05:00:00Z'), temp, windSpeed, windDeg: windSpeed === null ? NaN : 90,
    precipProb: 0, precipAccum: 0, humidity: 50,
  });
  const [merged] = mergeRawHourlyLayers([[slot(null, 1)], [slot(4, 9)]]);
  assert.deepEqual([merged.temp, merged.windSpeed, merged.windDeg], [1, 4, 90]);
});
