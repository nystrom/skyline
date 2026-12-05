/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import SunCalc from 'suncalc';
import { fetchWithRateLimit } from '../../http';
import { startOfZonedDay } from '../dateUtils';
import { buildForecast } from '../forecastNormalize';
import { getMoonriseMoonset } from '../moonUtils';
import type { WeatherProviderAdapter } from '../providerTypes';
import type { ProviderRawBundle, RawHourlySlot, StandardDailyPoint, WeatherLocationInput } from '../sharedTypes';
import { WeatherKind, weatherKindToDesc, weatherKindToIcon } from '../weatherKind';

const HOUR = 3_600_000;
const TIME_ZONE = 'Europe/Dublin';

type IrishHour = RawHourlySlot & { temp: number; kind: WeatherKind; iconName: string };

function readNumber(node: Element | null | undefined, attribute: string): number | null {
  const value = node?.getAttribute(attribute);
  return value?.trim() && Number.isFinite(Number(value)) ? Number(value) : null;
}

function condition(symbol: string, cloudCover: number | null): WeatherKind {
  const name = symbol.toLowerCase();
  if (name.includes('thunder')) return WeatherKind.Thunderstorm;
  if (name.includes('hail')) return WeatherKind.IcePellets;
  if (name.includes('sleet') || (name.includes('rain') && name.includes('snow'))) return WeatherKind.Sleet;
  if (name.includes('snow')) return name.includes('heavy') ? WeatherKind.SnowHeavy : WeatherKind.SnowModerate;
  if (name.includes('drizzle')) return WeatherKind.Drizzle;
  if (name.includes('rain')) return name.includes('heavy') ? WeatherKind.RainHeavy : WeatherKind.RainLight;
  if (name.includes('fog')) return WeatherKind.Fog;
  if (name.includes('partly')) return WeatherKind.PartlyCloudy;
  if (name.includes('cloud') || (cloudCover ?? 0) >= 80) return WeatherKind.Overcast;
  if ((cloudCover ?? 0) >= 25) return WeatherKind.PartlyCloudy;
  return WeatherKind.Clear;
}

export function parseMetEireannForecast(xml: string, location: WeatherLocationInput, now = Date.now()): ProviderRawBundle {
  const document = new DOMParser().parseFromString(xml, 'text/xml');
  const regional = document.querySelector('meta model[name="harmonie"]');
  const regionalFrom = Date.parse(regional?.getAttribute('from') ?? '');
  const regionalTo = Date.parse(regional?.getAttribute('to') ?? '');
  if (!Number.isFinite(regionalFrom) || !Number.isFinite(regionalTo)) throw new Error('Met Éireann regional model is unavailable');

  const instants = new Map<number, Element>();
  const intervals = new Map<number, Element>();
  for (const entry of document.querySelectorAll('product > time[datatype="forecast"]')) {
    const from = Date.parse(entry.getAttribute('from') ?? '');
    const to = Date.parse(entry.getAttribute('to') ?? '');
    const point = entry.querySelector('location');
    if (!point || !Number.isFinite(to) || to < regionalFrom || to > regionalTo) continue;
    if (from === to) instants.set(to, point);
    if (to - from === HOUR) intervals.set(to, point);
  }

  const { lat, lon } = location;
  const dailyHours = new Map<number, IrishHour[]>();
  const rawHourly: IrishHour[] = [];
  for (const [at, point] of Array.from(instants).sort(([a], [b]) => a - b)) {
    const temp = readNumber(point.querySelector('temperature'), 'value');
    if (temp === null) continue;
    const interval = intervals.get(at);
    const precip = interval?.querySelector('precipitation');
    const time = new Date(at);
    const cloudCover = readNumber(point.querySelector('cloudiness'), 'percent');
    const kind = condition(interval?.querySelector('symbol')?.getAttribute('id') ?? '', cloudCover);
    const isDay = SunCalc.getPosition(time, lat, lon).altitude > -0.0145;
    const slot: IrishHour = {
      time, temp, kind, isDay, iconName: weatherKindToIcon(kind, isDay), cloudCover,
      windSpeed: readNumber(point.querySelector('windSpeed'), 'mps'),
      windDeg: readNumber(point.querySelector('windDirection'), 'deg'),
      humidity: readNumber(point.querySelector('humidity'), 'value'),
      precipProb: readNumber(precip, 'probability'),
      precipAccum: readNumber(precip, 'value'),
    };
    rawHourly.push(slot);
    const day = startOfZonedDay(time, TIME_ZONE).getTime();
    const grouped = dailyHours.get(day);
    if (grouped) grouped.push(slot);
    else dailyHours.set(day, [slot]);
  }

  const current = rawHourly.filter(({ time }) => time.getTime() <= now).at(-1) ?? rawHourly[0];
  if (!current || Math.abs(current.time.getTime() - now) >= HOUR) {
    throw new Error('Met Éireann returned no forecast near the current time');
  }

  const dailyPoints: StandardDailyPoint[] = Array.from(dailyHours, ([start, slots]) => {
    const date = new Date(start);
    const representative = slots.reduce((best, slot) => (slot.precipAccum ?? 0) > (best.precipAccum ?? 0) ? slot : best);
    const probabilities = slots.flatMap(({ precipProb }) => precipProb === null ? [] : [precipProb]);
    const { sunrise, sunset } = SunCalc.getTimes(new Date(start + 12 * HOUR), lat, lon);
    const { moonriseTime, moonsetTime } = getMoonriseMoonset(date, lat, lon);
    return {
      date, sunrise, sunset, moonrise: moonriseTime, moonset: moonsetTime,
      tempMin: Math.min(...slots.map((slot) => slot.temp)), tempMax: Math.max(...slots.map((slot) => slot.temp)),
      kind: representative.kind, description: weatherKindToDesc(representative.kind), iconName: weatherKindToIcon(representative.kind, true),
      precipProb: probabilities.length ? Math.max(...probabilities) : NaN,
      precipAccum: slots.reduce((total, slot) => total + (slot.precipAccum ?? 0), 0),
      windSpeed: representative.windSpeed ?? 0, windDeg: representative.windDeg ?? 0,
    };
  });
  const currentDay = startOfZonedDay(current.time, TIME_ZONE).getTime();
  const today = dailyPoints.find(({ date }) => date.getTime() === currentDay)!;
  return {
    rawHourly, dailyPoints, timeZone: TIME_ZONE, currentTemp: current.temp, currentValidAt: current.time,
    current: {
      temp: current.temp, feelsLike: current.temp, kind: current.kind, description: weatherKindToDesc(current.kind),
      iconName: current.iconName, humidity: current.humidity ?? 60, windSpeed: current.windSpeed ?? 0,
      windDeg: current.windDeg ?? 0, precipProb: current.precipProb ?? 0, precipAccum: current.precipAccum ?? 0,
      sunriseTime: today.sunrise, sunsetTime: today.sunset, moonriseTime: today.moonrise, moonsetTime: today.moonset,
    },
  };
}

async function fetchRaw(location: WeatherLocationInput, { signal }: { signal?: AbortSignal }): Promise<ProviderRawBundle> {
  const { lat, lon } = location;
  const url = `https://openaccess.pf.api.met.ie/metno-wdb2ts/locationforecast?lat=${lat.toFixed(4)};long=${lon.toFixed(4)}`;
  const response = await fetchWithRateLimit('met_eireann', url, { signal });
  if (!response.ok) throw new Error(`Met Éireann forecast returned HTTP ${response.status}`);
  return parseMetEireannForecast(await response.text(), location);
}

export const metEireannAdapter: WeatherProviderAdapter = {
  id: 'meteireann',
  fetchRaw,
  async fetch(location, ctx) {
    return buildForecast({ location, ...await fetchRaw(location, ctx) }).data;
  },
};
