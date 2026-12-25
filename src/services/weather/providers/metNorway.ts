/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * MET Norway's own global API. It is the last-resort fallback because it does not
 * depend on Open-Meteo, which serves most of the other keyless providers.
 */

import SunCalc from 'suncalc';
import { formatDayKeyAtLocation } from '../../../utils/unitConverter';
import { fetchWithRateLimit } from '../../http';
import { startOfZonedDay } from '../dateUtils';
import { buildForecast } from '../forecastNormalize';
import { getMoonriseMoonset } from '../moonUtils';
import { getSunTimes } from '../sunUtils';
import type { WeatherProviderAdapter } from '../providerTypes';
import type { ProviderRawBundle, RawHourlySlot, StandardDailyPoint, WeatherLocationInput } from '../sharedTypes';
import { WeatherKind, weatherKindToDesc, weatherKindToIcon } from '../weatherKind';

const HOUR = 3_600_000;

interface MetPeriod {
  summary?: { symbol_code?: string };
  details?: { precipitation_amount?: number; probability_of_precipitation?: number };
}

interface MetStep {
  time: string;
  data: {
    instant: { details: Record<string, number | undefined> };
    next_1_hours?: MetPeriod;
    next_6_hours?: MetPeriod;
  };
}

function symbolToKind(symbol: string): WeatherKind {
  const name = symbol.replace(/_(day|night|polartwilight)$/, '');
  if (name.includes('thunder')) return WeatherKind.Thunderstorm;
  if (name.includes('sleet')) return WeatherKind.Sleet;
  if (name.includes('snowshowers')) return WeatherKind.SnowShowers;
  if (name.includes('snow')) {
    if (name.startsWith('heavy')) return WeatherKind.SnowHeavy;
    return name.startsWith('light') ? WeatherKind.SnowLight : WeatherKind.SnowModerate;
  }
  if (name.includes('rainshowers')) return WeatherKind.Showers;
  if (name.includes('rain')) {
    if (name.startsWith('heavy')) return WeatherKind.RainHeavy;
    return name.startsWith('light') ? WeatherKind.RainLight : WeatherKind.RainModerate;
  }
  if (name === 'fog') return WeatherKind.Fog;
  if (name === 'cloudy') return WeatherKind.Overcast;
  if (name === 'partlycloudy') return WeatherKind.PartlyCloudy;
  if (name === 'fair') return WeatherKind.ScatteredClouds;
  return WeatherKind.Clear;
}

/**
 * The API gives no time zone. The device's zone is right for nearby places; for
 * distant ones, approximate with a whole-hour offset from the longitude.
 */
function locationTime(lon: number): { timeZone?: string; offsetMinutes?: number } {
  const solarOffset = Math.round(lon / 15) * 60;
  const deviceOffset = -new Date().getTimezoneOffset();
  return Math.abs(deviceOffset - solarOffset) <= 120
    ? { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }
    : { offsetMinutes: solarOffset };
}

export function parseMetNorwayForecast(
  steps: MetStep[],
  { lat, lon }: WeatherLocationInput,
  now = Date.now(),
): ProviderRawBundle {
  const { timeZone, offsetMinutes } = locationTime(lon);
  const days = new Map<number, (RawHourlySlot & { temp: number; kind: WeatherKind })[]>();
  const rawHourly: (RawHourlySlot & { temp: number; kind: WeatherKind; iconName: string })[] = [];

  for (const { time: stamp, data } of steps) {
    const details = data.instant.details;
    const temp = details.air_temperature;
    // The last step of the series has no period summary.
    const period = data.next_1_hours ?? data.next_6_hours;
    if (temp === undefined || !period?.summary?.symbol_code) continue;
    const time = new Date(stamp);
    const kind = symbolToKind(period.summary.symbol_code);
    const isDay = SunCalc.getPosition(time, lat, lon).altitude > -0.0145;
    const amount = period.details?.precipitation_amount;
    const slot = {
      time, temp, kind, isDay, iconName: weatherKindToIcon(kind, isDay),
      cloudCover: details.cloud_area_fraction ?? null,
      windSpeed: details.wind_speed ?? null,
      windDeg: details.wind_from_direction ?? null,
      humidity: details.relative_humidity ?? null,
      precipProb: period.details?.probability_of_precipitation ?? null,
      // Six-hour totals are spread over their hours so they are not overstated.
      precipAccum: amount === undefined ? null : data.next_1_hours ? amount : amount / 6,
    };
    rawHourly.push(slot);
    const day = startOfZonedDay(time, timeZone, offsetMinutes).getTime();
    const grouped = days.get(day);
    if (grouped) grouped.push(slot);
    else days.set(day, [slot]);
  }

  const current = rawHourly.filter(({ time }) => time.getTime() <= now).at(-1) ?? rawHourly[0];
  if (!current || Math.abs(current.time.getTime() - now) >= 2 * HOUR) {
    throw new Error('MET Norway returned no forecast near the current time');
  }

  const today = formatDayKeyAtLocation(new Date(now), { timeZone, offsetMinutes });
  const dailyPoints: StandardDailyPoint[] = Array.from(days, ([start, slots]) => {
    const date = new Date(start);
    const noon = start + 12 * HOUR;
    const midday = slots.reduce((best, slot) =>
      Math.abs(slot.time.getTime() - noon) < Math.abs(best.time.getTime() - noon) ? slot : best);
    const wettest = slots.reduce((best, slot) => (slot.precipAccum ?? 0) > (best.precipAccum ?? 0) ? slot : best);
    const { kind } = (wettest.precipAccum ?? 0) > 0 ? wettest : midday;
    const probabilities = slots.flatMap(({ precipProb }) => precipProb === null ? [] : [precipProb]);
    const { sunrise, sunset } = getSunTimes(new Date(noon), lat, lon);
    const { moonriseTime, moonsetTime } = getMoonriseMoonset(date, lat, lon);
    return {
      date, sunrise, sunset, moonrise: moonriseTime, moonset: moonsetTime,
      tempMin: Math.min(...slots.map((slot) => slot.temp)),
      tempMax: Math.max(...slots.map((slot) => slot.temp)),
      kind, description: weatherKindToDesc(kind), iconName: weatherKindToIcon(kind, true),
      precipProb: probabilities.length ? Math.max(...probabilities) : NaN,
      precipAccum: slots.reduce((total, slot) => total + (slot.precipAccum ?? 0), 0),
      windSpeed: midday.windSpeed ?? 0, windDeg: midday.windDeg ?? 0,
    };
  }).filter(({ date }) => formatDayKeyAtLocation(date, { timeZone, offsetMinutes }) >= today);
  const day = dailyPoints[0];
  if (!day) throw new Error('MET Norway returned no daily forecast');

  return {
    rawHourly, dailyPoints, timeZone, timeZoneOffsetMinutes: offsetMinutes, currentTemp: current.temp,
    current: {
      temp: current.temp, feelsLike: current.temp, kind: current.kind, description: weatherKindToDesc(current.kind),
      iconName: current.iconName, humidity: current.humidity ?? 60, windSpeed: current.windSpeed ?? 0,
      windDeg: current.windDeg ?? 0, precipProb: current.precipProb ?? 0, precipAccum: current.precipAccum ?? 0,
      sunriseTime: day.sunrise, sunsetTime: day.sunset, moonriseTime: day.moonrise, moonsetTime: day.moonset,
    },
  };
}

async function fetchRaw(location: WeatherLocationInput, { signal }: { signal?: AbortSignal }): Promise<ProviderRawBundle> {
  const { lat, lon } = location;
  const url = `https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`;
  const response = await fetchWithRateLimit('met_norway', url, { signal });
  if (!response.ok) throw new Error(`MET Norway forecast returned HTTP ${response.status}`);
  const json = await response.json() as { properties: { timeseries: MetStep[] } };
  return parseMetNorwayForecast(json.properties.timeseries, location);
}

export const metNorwayAdapter: WeatherProviderAdapter = {
  id: 'yr',
  fetchRaw,
  async fetch(location, ctx) {
    return buildForecast({ location, ...await fetchRaw(location, ctx) }).data;
  },
};
