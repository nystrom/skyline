/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/** Measured conditions for hours that have already passed. */

import type { ForecastProvider } from '../../types';
import { timedFetch } from '../http';
import type { RawHourlySlot, WeatherLocationInput } from './sharedTypes';
import { nwsUrlToKind, WeatherKind, weatherKindToDesc } from './weatherKind';

const HOUR = 3_600_000;
/** Enough to reach local midnight, including a long daylight-saving day. */
const LOOKBACK = 27 * HOUR;
const TIMEOUT_MS = 6_000;

export interface Observation {
  time: Date;
  temp: number;
  /** Absent when the report gave a temperature but no sky or weather. */
  kind?: WeatherKind;
  description?: string;
  windSpeed: number | null;
  windDeg: number;
  humidity: number | null;
  precipAccum: number | null;
}

/**
 * One slot per past clock hour, from the reading nearest the top of it. The
 * current hour is left to the forecast.
 */
export function toHourlySlots(readings: Observation[], provider: ForecastProvider, now = Date.now()): RawHourlySlot[] {
  const nearest = new Map<number, Observation>();
  for (const reading of readings) {
    const at = reading.time.getTime();
    const hour = Math.round(at / HOUR) * HOUR;
    if (hour + HOUR > now) continue;
    const held = nearest.get(hour);
    if (!held || Math.abs(at - hour) < Math.abs(held.time.getTime() - hour)) nearest.set(hour, reading);
  }
  const skies = readings.filter((reading) => reading.kind !== undefined);
  return [...nearest].sort(([a], [b]) => a - b).flatMap(([hour, reading]) => {
    const distance = (other: Observation) => Math.abs(other.time.getTime() - hour);
    const sky = reading.kind !== undefined ? reading
      : skies.filter((other) => distance(other) <= HOUR).sort((a, b) => distance(a) - distance(b))[0];
    if (!sky) return [];
    // A chance of rain means nothing for an hour that has happened, so none is borrowed from a forecast.
    return [{ ...reading, kind: sky.kind, description: sky.description, time: new Date(hour), precipProb: 0, provider }];
  });
}

interface NwsReading {
  properties: {
    timestamp: string;
    textDescription?: string;
    icon?: string | null;
    temperature?: { value: number | null };
    windSpeed?: { value: number | null };
    windDirection?: { value: number | null };
    relativeHumidity?: { value: number | null };
    precipitationLastHour?: { value: number | null };
  };
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await timedFetch(url, { signal }, TIMEOUT_MS);
  if (!response.ok) throw new Error(`Observations returned HTTP ${response.status}`);
  return response.json() as Promise<T>;
}

function parseNwsReadings(features: NwsReading[]): Observation[] {
  return features.flatMap(({ properties: p }) => {
    const temp = p.temperature?.value;
    if (temp == null) return [];
    const speed = p.windSpeed?.value;
    return [{
      time: new Date(p.timestamp),
      temp,
      kind: p.icon ? nwsUrlToKind(p.icon) : undefined,
      description: p.textDescription || undefined,
      windSpeed: speed == null ? null : speed / 3.6,
      windDeg: p.windDirection?.value ?? NaN,
      humidity: p.relativeHumidity?.value ?? null,
      precipAccum: p.precipitationLastHour?.value ?? null,
    }];
  });
}

/** Readings from the closest National Weather Service station that has any. */
async function fetchNwsObservations({ lat, lon }: WeatherLocationInput, signal?: AbortSignal) {
  const point = await getJson<{ properties: { observationStations: string } }>(
    `https://api.weather.gov/points/${lat.toFixed(4)},${lon.toFixed(4)}`, signal);
  const stations = await getJson<{ features: { id: string }[] }>(point.properties.observationStations, signal);
  const start = new Date(Date.now() - LOOKBACK).toISOString().replace(/\.\d+Z$/, 'Z');
  for (const { id } of stations.features.slice(0, 3)) {
    const { features } = await getJson<{ features: NwsReading[] }>(`${id}/observations?start=${start}&limit=500`, signal);
    const slots = toHourlySlots(parseNwsReadings(features), 'nws');
    if (slots.length > 0) return slots;
  }
  return [];
}

/**
 * Airport weather reports (METAR) collected by the Iowa Environmental Mesonet.
 * They cover most of the world and need no key.
 */
const MESONET = 'https://mesonet.agron.iastate.edu';
/** Beyond this, another town's weather would be passed off as this one's. */
const MAX_STATION_KM = 75;

const CANADIAN_PROVINCES: Record<string, string> = {
  alberta: 'AB', 'british columbia': 'BC', manitoba: 'MB', 'new brunswick': 'NB',
  'newfoundland and labrador': 'NL', 'northwest territories': 'NT', 'nova scotia': 'NS', nunavut: 'NU',
  ontario: 'ON', 'prince edward island': 'PE', quebec: 'QC', 'québec': 'QC', saskatchewan: 'SK', yukon: 'YT',
};

function stationNetwork({ country, state }: WeatherLocationInput): string | undefined {
  let code = country?.trim().toUpperCase();
  if (code === 'UK') code = 'GB';
  if (!code || !/^[A-Z]{2}$/.test(code)) return undefined;
  if (code !== 'CA') return `${code}__ASOS`;
  const province = CANADIAN_PROVINCES[state?.trim().toLowerCase() ?? ''];
  return province && `CA_${province}_ASOS`;
}

function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * rad / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lon2 - lon1) * rad / 2) ** 2;
  return 12_742 * Math.asin(Math.sqrt(a));
}

/** Present weather outranks cloud cover; undefined when the report has neither. */
function metarKind(weather: string, clouds: string[]): WeatherKind | undefined {
  // "VC" means nearby rather than at the station.
  const here = weather.split(/\s+/).filter((code) => code && !code.startsWith('VC')).join(' ');
  const heavy = here.includes('+');
  const light = here.includes('-');
  if (here.includes('TS')) return WeatherKind.Thunderstorm;
  if (here.includes('FZRA') || here.includes('FZDZ')) return WeatherKind.FreezingRain;
  if (here.includes('PL')) return WeatherKind.IcePellets;
  if (here.includes('SN') && here.includes('RA')) return WeatherKind.Sleet;
  if (here.includes('SN') || here.includes('SG')) {
    return heavy ? WeatherKind.SnowHeavy : light ? WeatherKind.SnowLight : WeatherKind.SnowModerate;
  }
  if (here.includes('SHRA')) return WeatherKind.Showers;
  if (here.includes('RA')) return heavy ? WeatherKind.RainHeavy : light ? WeatherKind.RainLight : WeatherKind.RainModerate;
  if (here.includes('DZ')) return WeatherKind.Drizzle;
  if (here.includes('FG')) return WeatherKind.Fog;
  if (here.includes('BR')) return WeatherKind.Mist;
  if (here.includes('HZ')) return WeatherKind.Hazy;
  if (clouds.some((c) => c === 'OVC' || c === 'VV')) return WeatherKind.Overcast;
  if (clouds.includes('BKN')) return WeatherKind.MostlyCloudy;
  if (clouds.includes('SCT')) return WeatherKind.PartlyCloudy;
  if (clouds.includes('FEW')) return WeatherKind.ScatteredClouds;
  if (clouds.some((c) => ['CLR', 'SKC', 'NSC', 'NCD'].includes(c))) return WeatherKind.Clear;
  return undefined;
}

export function parseMetarCsv(csv: string): (Observation & { station: string })[] {
  const [header, ...rows] = csv.trim().split('\n');
  const columns = header.split(',');
  return rows.flatMap((row) => {
    const cells = row.split(',');
    const cell = (name: string) => cells[columns.indexOf(name)]?.trim() ?? '';
    const number = (name: string) => cell(name) === '' || !Number.isFinite(Number(cell(name))) ? null : Number(cell(name));
    const temp = number('tmpc');
    const kind = metarKind(cell('wxcodes'), [cell('skyc1'), cell('skyc2'), cell('skyc3')]);
    if (temp === null) return [];
    const knots = number('sknt');
    return [{
      station: cell('station'),
      time: new Date(`${cell('valid').replace(' ', 'T')}:00Z`),
      temp,
      kind,
      description: kind === undefined ? undefined : weatherKindToDesc(kind),
      windSpeed: knots === null ? null : knots * 0.514444,
      windDeg: number('drct') ?? NaN,
      humidity: number('relh'),
      precipAccum: number('p01m'),
    }];
  });
}

async function fetchMetarObservations(location: WeatherLocationInput, signal?: AbortSignal) {
  const network = stationNetwork(location);
  if (!network) return [];
  const stations = await getJson<{ features: {
    id: string; geometry: { coordinates: [number, number] }; properties: { online?: boolean };
  }[] }>(`${MESONET}/geojson/network/${network}.geojson`, signal);
  const nearby = stations.features
    .filter((station) => station.properties.online !== false)
    .map((station) => ({ id: station.id,
      km: distanceKm(location.lat, location.lon, station.geometry.coordinates[1], station.geometry.coordinates[0]) }))
    .filter(({ km }) => km <= MAX_STATION_KM)
    .sort((a, b) => a.km - b.km);
  const fields = ['tmpc', 'skyc1', 'skyc2', 'skyc3', 'wxcodes', 'sknt', 'drct', 'relh', 'p01m'];
  if (nearby.length === 0) return [];
  const candidates = nearby.slice(0, 4);
  const url = `${MESONET}/cgi-bin/request/asos.py?${candidates.map(({ id }) => `station=${encodeURIComponent(id)}`).join('&')}`
    + `&${fields.map((f) => `data=${f}`).join('&')}`
    + `&hours=${LOOKBACK / HOUR}&tz=Etc/UTC&format=onlycomma&missing=empty&report_type=3&report_type=4`;
  let response = await timedFetch(url, { signal }, TIMEOUT_MS);
  if (response.status === 429) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    response = await timedFetch(url, { signal }, TIMEOUT_MS);
  }
  if (!response.ok) throw new Error(`Observations returned HTTP ${response.status}`);
  const readings = parseMetarCsv(await response.text());
  // The closest station may have gone quiet (some close overnight), so prefer
  // one that is still reporting and otherwise keep whichever got furthest.
  let best: RawHourlySlot[] = [];
  const latest = (slots: RawHourlySlot[]) => slots.at(-1)?.time.getTime() ?? 0;
  for (const { id } of candidates) {
    const slots = toHourlySlots(readings.filter((reading) => reading.station === id), 'metar');
    if (latest(slots) > latest(best)) best = slots;
    if (Date.now() - latest(best) < 3 * HOUR) break;
  }
  return best;
}

/** Never throws: a forecast without measurements is still a forecast. */
export async function fetchObservedHours(location: WeatherLocationInput, signal?: AbortSignal): Promise<RawHourlySlot[]> {
  try {
    if (location.country?.trim().toUpperCase() === 'US') return await fetchNwsObservations(location, signal);
    return await fetchMetarObservations(location, signal);
  } catch (error) {
    console.warn('Observations unavailable:', error instanceof Error ? error.message : error);
    return [];
  }
}
