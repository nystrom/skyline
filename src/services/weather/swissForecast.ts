/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { RawHourlySlot, StandardDailyPoint } from './sharedTypes';
import { formatDayKeyAtLocation } from '../../utils/unitConverter';
import { fetchWithRateLimit } from '../http';
import { WeatherKind, wmoCodeToKind } from './weatherKind';
import { wmoToDesc, wmoToIcon } from './wmoUtils';
import {
  SWISS_DISK_KM,
  SWISS_DISK_REACH_KM,
  SWISS_HISTORY_HOURS,
  SWISS_MAX_POINTS,
  SWISS_POINTS,
  SWISS_HORIZON_HOURS,
  SWISS_MODEL,
  SWISS_OUTLINE,
  SWISS_RESIDUAL,
  SWISS_TRAINED,
} from './swissForecastMeta';

interface SwissWeights {
  SWISS_INPUT_MEAN: readonly number[];
  SWISS_INPUT_SCALE: readonly number[];
  SWISS_PRECIP_NET: readonly SwissLayer[];
  SWISS_TEMP_NET: readonly SwissLayer[];
  SWISS_CLOUD_NET: readonly SwissLayer[];
  SWISS_WIND_NET: readonly SwissLayer[];
}

let weightsPromise: Promise<SwissWeights> | null = null;

/** Start downloading the networks. The official forecast does not wait on this. */
export function preloadSwissWeights(): Promise<SwissWeights> {
  weightsPromise ??= import('./swissForecastWeights').then((weights) => ({
    SWISS_INPUT_MEAN: weights.SWISS_INPUT_MEAN,
    SWISS_INPUT_SCALE: weights.SWISS_INPUT_SCALE,
    SWISS_PRECIP_NET: weights.SWISS_PRECIP_NET,
    SWISS_TEMP_NET: weights.SWISS_TEMP_NET,
    SWISS_CLOUD_NET: weights.SWISS_CLOUD_NET,
    SWISS_WIND_NET: weights.SWISS_WIND_NET,
  }));
  return weightsPromise;
}

const EARTH_KM = 6371;

interface SwissLayer {
  weight: readonly (readonly number[])[];
  bias: readonly number[];
  activation: 'relu' | 'identity' | 'sigmoid';
}

interface DiskPoint {
  lat: number;
  lon: number;
  elevation: number;
  current: number[];
  timeZone: string;
}

export interface SwissDisk {
  /** Center, then N, NE, E, SE, S, SW, W, NW. */
  points: DiskPoint[];
  forecast: Map<number, number[][]>;
  /** Center, then the other stored locations clockwise from north. */
  samples: DiskPoint[];
  sampleForecast: Map<number, number[][]>;
  /** Actual conditions on samples for the history window, oldest first. */
  history: number[][][];
  /** Unix hour the history ends on. The corrected forecast covers the next 48 hours. */
  issuedAt: number;
}

const FAIR_KINDS = new Set<WeatherKind>([
  WeatherKind.Clear,
  WeatherKind.ScatteredClouds,
  WeatherKind.PartlyCloudy,
  WeatherKind.MostlyCloudy,
  WeatherKind.Overcast,
]);

function headReady(net: readonly SwissLayer[], weights: SwissWeights): boolean {
  const width = Number(weights.SWISS_INPUT_MEAN.length);
  const inputs = net[0]?.weight[0];
  return (
    SWISS_TRAINED &&
    width > 0 &&
    Number(weights.SWISS_INPUT_SCALE.length) === width &&
    inputs != null &&
    Number(inputs.length) === width
  );
}

function networksMatch(weights: SwissWeights): boolean {
  return [weights.SWISS_PRECIP_NET, weights.SWISS_TEMP_NET, weights.SWISS_CLOUD_NET, weights.SWISS_WIND_NET].some((net) => headReady(net, weights));
}
function sigmoid(z: number): number {
  if (z > 20) return 1;
  if (z < -20) return 0;
  return 1 / (1 + Math.exp(-z));
}

function activate(value: number, activation: SwissLayer['activation']): number {
  if (activation === 'relu') return Math.max(0, value);
  if (activation === 'sigmoid') return sigmoid(value);
  return value;
}

function applyNet(layers: readonly SwissLayer[], raw: readonly number[], weights: SwissWeights): number[] {
  let values = raw.slice(1).map((value, index) => (value - weights.SWISS_INPUT_MEAN[index]) / weights.SWISS_INPUT_SCALE[index]);
  for (const layer of layers) {
    values = layer.bias.map((bias, row) => {
      const weights = layer.weight[row];
      let total = bias;
      for (let column = 0; column < weights.length; column++) total += weights[column] * values[column];
      return activate(total, layer.activation);
    });
  }
  return values;
}

function windAngle(speed: number, direction: number): number {
  if (speed === 0 && !Number.isFinite(direction)) return 0;
  if (!Number.isFinite(direction)) return NaN;
  const wrapped = direction % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped;
}

function wrapDegrees(degrees: number): number {
  const wrapped = degrees % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped;
}

function offsetPoint(lat: number, lon: number, bearingDeg: number, distanceKm: number): [number, number] {
  const distance = distanceKm / EARTH_KM;
  const bearing = (bearingDeg * Math.PI) / 180;
  const lat1 = (lat * Math.PI) / 180;
  const lon1 = (lon * Math.PI) / 180;
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(distance) + Math.cos(lat1) * Math.sin(distance) * Math.cos(bearing),
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(bearing) * Math.sin(distance) * Math.cos(lat1),
      Math.cos(distance) - Math.sin(lat1) * Math.sin(lat2),
    );
  return [(lat2 * 180) / Math.PI, (lon2 * 180) / Math.PI];
}

function diskPoints(lat: number, lon: number): Array<[number, number]> {
  const points: Array<[number, number]> = [[lat, lon]];
  for (let bearing = 0; bearing < 360; bearing += 45) {
    points.push(offsetPoint(lat, lon, bearing, SWISS_DISK_KM));
  }
  return points;
}

function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const φ1 = (lat1 * Math.PI) / 180;
  const φ2 = (lat2 * Math.PI) / 180;
  const dφ = ((lat2 - lat1) * Math.PI) / 180;
  const dλ = ((lon2 - lon1) * Math.PI) / 180;
  const half = Math.sin(dφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(dλ / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(half)));
}

function pointKey(lat: number, lon: number): string {
  return `${lat.toFixed(4)},${lon.toFixed(4)}`;
}

function dedupe(points: Array<[number, number]>): Array<[number, number]> {
  const seen = new Set<string>();
  const unique: Array<[number, number]> = [];
  for (const [lat, lon] of points) {
    const key = pointKey(lat, lon);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push([lat, lon]);
  }
  return unique;
}

/** Degrees clockwise from north. The trainer uses the same bearing. */
function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const φ1 = (lat1 * Math.PI) / 180;
  const φ2 = (lat2 * Math.PI) / 180;
  const Δλ = ((lon2 - lon1) * Math.PI) / 180;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  const degrees = (Math.atan2(y, x) * 180) / Math.PI;
  return degrees < 0 ? degrees + 360 : degrees;
}

/** Sin and cos of the local hour, then sin and cos of the local day of year. */
function localTimeFeatures(unixSeconds: number, timeZone: string): [number, number, number, number] {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(unixSeconds * 1000));
  const pick = (type: string) => Number(parts.find(part => part.type === type)?.value ?? '0');
  const hour = (pick('hour') % 24) + pick('minute') / 60 + pick('second') / 3600;
  const yearStart = Date.UTC(pick('year'), 0, 1);
  const day = (Date.UTC(pick('year'), pick('month') - 1, pick('day')) - yearStart) / 86_400_000 + hour / 24;
  const hourAngle = (2 * Math.PI * hour) / 24;
  const yearAngle = (2 * Math.PI * day) / 365.2425;
  return [Math.sin(hourAngle), Math.cos(hourAngle), Math.sin(yearAngle), Math.cos(yearAngle)];
}

/** Center, then every catalog location inside the disk, clockwise from north. */
function modelPoints(lat: number, lon: number): Array<[number, number]> {
  const nearby = SWISS_POINTS
    .map(([pointLat, pointLon]) => ({
      lat: pointLat,
      lon: pointLon,
      distance: distanceKm(lat, lon, pointLat, pointLon),
      bearing: bearingDeg(lat, lon, pointLat, pointLon),
    }))
    .filter(point => point.distance <= SWISS_DISK_REACH_KM && point.distance > 0.5)
    .sort((a, b) => a.bearing - b.bearing || a.distance - b.distance || a.lat - b.lat || a.lon - b.lon);
  const ordered: Array<[number, number]> = [[lat, lon]];
  for (const point of nearby) ordered.push([point.lat, point.lon]);
  return ordered.slice(0, SWISS_MAX_POINTS);
}

function inRing(lon: number, lat: number, ring: readonly (readonly number[])[]): boolean {
  let inside = false;
  let previous = ring.length - 1;
  for (let index = 0; index < ring.length; index++) {
    const [xi, yi] = ring[index];
    const [xj, yj] = ring[previous];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    previous = index;
  }
  return inside;
}

export function isInSwitzerland(lat: number, lon: number): boolean {
  return SWISS_OUTLINE.some(ring => inRing(lon, lat, ring));
}

interface ForecastResponse {
  latitude: number;
  longitude: number;
  elevation?: number;
  timezone?: string;
  current?: Record<string, number | null>;
  hourly?: Record<string, Array<number | null>>;
}

function isFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function orderLikeDisk(points: ForecastResponse[], requested: Array<[number, number]>): ForecastResponse[] | null {
  if (points.length !== requested.length) return null;
  const used = new Set<number>();
  return requested.map(([lat, lon]) => {
    let nearest = -1;
    let nearestDistance = Infinity;
    points.forEach((point, index) => {
      if (used.has(index)) return;
      const distance = (point.latitude - lat) ** 2 + (point.longitude - lon) ** 2;
      if (distance < nearestDistance) {
        nearest = index;
        nearestDistance = distance;
      }
    });
    used.add(nearest);
    return points[nearest];
  });
}

function currentValues(point: ForecastResponse): number[] | null {
  const current = point.current;
  if (!current) return null;
  const temp = current.temperature_2m;
  const precip = current.precipitation;
  const humidity = current.relative_humidity_2m;
  const cloud = current.cloud_cover;
  const pressure = current.surface_pressure;
  if (!isFiniteNumber(temp) || !isFiniteNumber(precip) || !isFiniteNumber(humidity) || !isFiniteNumber(cloud) || !isFiniteNumber(pressure)) {
    return null;
  }
  const direction = windAngle(current.wind_speed_10m ?? NaN, current.wind_direction_10m ?? NaN);
  if (!Number.isFinite(direction)) return null;
  return [temp, precip, humidity, cloud, direction, pressure];
}

function hourValues(point: ForecastResponse, hour: number): number[] | null {
  const hourly = point.hourly;
  if (!hourly) return null;
  const temp = hourly.temperature_2m?.[hour];
  const precip = hourly.precipitation?.[hour];
  const humidity = hourly.relative_humidity_2m?.[hour];
  const cloud = hourly.cloud_cover?.[hour];
  const pressure = hourly.surface_pressure?.[hour];
  if (!isFiniteNumber(temp) || !isFiniteNumber(precip) || !isFiniteNumber(humidity) || !isFiniteNumber(cloud) || !isFiniteNumber(pressure)) {
    return null;
  }
  const direction = windAngle(hourly.wind_speed_10m?.[hour] ?? NaN, hourly.wind_direction_10m?.[hour] ?? NaN);
  if (!Number.isFinite(direction)) return null;
  return [temp, precip, humidity, cloud, direction, pressure];
}

interface PlacedPoint {
  lat: number;
  lon: number;
  elevation: number;
  timeZone: string;
  current: number[] | null;
  hourly: Map<number, number[]>;
}

function placePoint(point: ForecastResponse): PlacedPoint | null {
  if (!isFiniteNumber(point.elevation) || !point.hourly?.time || !point.timezone) return null;
  const hourly = new Map<number, number[]>();
  point.hourly.time.forEach((time, hour) => {
    const values = hourValues(point, hour);
    if (values) hourly.set(time, values);
  });
  return {
    lat: point.latitude,
    lon: point.longitude,
    elevation: point.elevation,
    timeZone: point.timezone,
    current: currentValues(point),
    hourly,
  };
}

function coversSample(point: PlacedPoint, issuedAt: number): point is PlacedPoint & { current: number[] } {
  if (!point.current) return false;
  for (let age = 1; age < SWISS_HISTORY_HOURS; age++) {
    if (!point.hourly.has(issuedAt - age * 3600)) return false;
  }
  for (let lead = 1; lead <= SWISS_HORIZON_HOURS; lead++) {
    if (!point.hourly.has(issuedAt + lead * 3600)) return false;
  }
  return true;
}

function readDisk(
  payload: ForecastResponse[],
  compass: Array<[number, number]>,
  wanted: Array<[number, number]>,
): SwissDisk | null {
  const requested = dedupe([...compass, ...wanted]);
  const ordered = orderLikeDisk(payload, requested);
  if (!ordered) return null;
  const placed = new Map<string, PlacedPoint>();
  requested.forEach((coord, index) => {
    const point = placePoint(ordered[index]);
    if (point) placed.set(pointKey(coord[0], coord[1]), point);
  });

  const compassPoints = compass.map(coord => placed.get(pointKey(coord[0], coord[1])) ?? null);
  const stencilReady = compassPoints.every(point => point?.current);
  const points: DiskPoint[] = [];
  const forecast = new Map<number, number[][]>();
  if (stencilReady) {
    for (const point of compassPoints) {
      if (!point?.current) return null;
      points.push({
        lat: point.lat,
        lon: point.lon,
        elevation: point.elevation,
        current: point.current,
        timeZone: point.timeZone,
      });
    }
    const times = new Set<number>();
    for (const point of compassPoints) {
      if (!point) continue;
      for (const time of point.hourly.keys()) times.add(time);
    }
    for (const time of times) {
      const values = compassPoints.map(point => point?.hourly.get(time) ?? null);
      if (values.every((row): row is number[] => row != null)) forecast.set(time, values);
    }
  }

  const observed = ordered[0].current?.time;
  const observedAt = isFiniteNumber(observed) ? observed : NaN;
  const issuedAt = Number.isFinite(observedAt) ? Math.floor(observedAt / 3600) * 3600 : NaN;
  const selected: Array<PlacedPoint & { current: number[] }> = [];
  if (Number.isFinite(issuedAt)) {
    for (const coord of wanted) {
      const point = placed.get(pointKey(coord[0], coord[1]));
      if (point && coversSample(point, issuedAt)) selected.push(point);
    }
  }
  const center = placed.get(pointKey(wanted[0][0], wanted[0][1]));
  const kept = center && coversSample(center, issuedAt) ? selected : [];
  const samples = kept.map(point => ({
    lat: point.lat,
    lon: point.lon,
    elevation: point.elevation,
    current: point.current,
    timeZone: point.timeZone,
  }));
  const sampleForecast = new Map<number, number[][]>();
  const history: number[][][] = [];
  if (kept.length) {
    for (let age = SWISS_HISTORY_HOURS - 1; age >= 0; age--) {
      history.push(age === 0
        ? kept.map(point => point.current.slice())
        : kept.map(point => point.hourly.get(issuedAt - age * 3600) as number[]));
    }
    for (let lead = 1; lead <= SWISS_HORIZON_HOURS; lead++) {
      sampleForecast.set(
        issuedAt + lead * 3600,
        kept.map(point => point.hourly.get(issuedAt + lead * 3600) as number[]),
      );
    }
  }
  if (!points.length && !samples.length) return null;
  return { points, forecast, samples, sampleForecast, history, issuedAt };
}

export async function fetchSwissDisk(rateLimitKey: string, lat: number, lon: number, signal?: AbortSignal): Promise<SwissDisk | null> {
  const compass = diskPoints(lat, lon);
  const wanted = modelPoints(lat, lon);
  const requested = dedupe([...compass, ...wanted]);
  const latitudes = requested.map(([pointLat]) => pointLat.toFixed(5)).join(',');
  const longitudes = requested.map(([, pointLon]) => pointLon.toFixed(5)).join(',');
  const fields = 'temperature_2m,precipitation,relative_humidity_2m,cloud_cover,wind_speed_10m,wind_direction_10m,surface_pressure';
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${latitudes}&longitude=${longitudes}` +
    `&current=${fields}&hourly=${fields}&past_days=2&forecast_days=16&timezone=auto&timeformat=unixtime` +
    `&wind_speed_unit=ms&models=${SWISS_MODEL}`;
  try {
    const response = await fetchWithRateLimit(rateLimitKey, url, { signal });
    if (!response.ok) return null;
    const payload = (await response.json()) as ForecastResponse | ForecastResponse[];
    return readDisk(Array.isArray(payload) ? payload : [payload], compass, wanted);
  } catch {
    return null;
  }
}

function pushNumber(row: number[], value: number, mean: readonly number[]): void {
  row.push(Number.isFinite(value) ? value : mean[row.length - 1]);
}

function pushAbsent(row: number[], count: number, mean: readonly number[]): void {
  for (let index = 0; index < count; index++) row.push(mean[row.length - 1]);
}

function featureRow(lat: number, lon: number, disk: SwissDisk, mean: readonly number[]): number[] | null {
  const center = disk.samples[0];
  if (disk.history.length !== SWISS_HISTORY_HOURS || !center?.timeZone || !Number.isFinite(disk.issuedAt)) return null;
  const row = [1, lat, lon, ...localTimeFeatures(disk.issuedAt, center.timeZone)];
  for (let slot = 0; slot < SWISS_MAX_POINTS; slot++) {
    const point = disk.samples[slot];
    if (point) row.push(1, point.lat, point.lon, point.elevation, ...localTimeFeatures(disk.issuedAt, point.timeZone));
    else {
      row.push(0);
      pushAbsent(row, 7, mean);
    }
  }
  for (const hour of disk.history) {
    for (let slot = 0; slot < SWISS_MAX_POINTS; slot++) {
      const values = hour[slot];
      if (values) for (const value of values) pushNumber(row, value, mean);
      else pushAbsent(row, 6, mean);
    }
  }
  for (let lead = 1; lead <= SWISS_HORIZON_HOURS; lead++) {
    const hour = disk.sampleForecast.get(disk.issuedAt + lead * 3600);
    for (let slot = 0; slot < SWISS_MAX_POINTS; slot++) {
      const values = hour?.[slot];
      if (values) for (const value of values) pushNumber(row, value, mean);
      else pushAbsent(row, 6, mean);
    }
  }
  return row;
}

function cloudCode(cloud: number): number {
  if (cloud <= 20) return 0;
  if (cloud <= 50) return 1;
  if (cloud <= 80) return 2;
  return 3;
}

function withRevisedCloud(slot: RawHourlySlot, cloud: number): RawHourlySlot {
  const next = { ...slot, cloudCover: cloud };
  if (slot.kind != null && !FAIR_KINDS.has(slot.kind)) return next;
  const code = cloudCode(cloud);
  return {
    ...next,
    weatherCode: code,
    kind: wmoCodeToKind(code),
    description: wmoToDesc(code),
    iconName: wmoToIcon(code, slot.isDay !== false),
  };
}

export async function adjustSwissForecast(
  hourly: RawHourlySlot[],
  daily: StandardDailyPoint[],
  disk: SwissDisk,
  lat: number,
  lon: number,
  timeZone?: string,
  timeZoneOffsetMinutes?: number,
): Promise<{ hourly: RawHourlySlot[]; daily: StandardDailyPoint[] }> {
  const weights = await preloadSwissWeights();
  if (!networksMatch(weights)) return { hourly, daily };
  const row = featureRow(lat, lon, disk, weights.SWISS_INPUT_MEAN);
  if (!row || row.length !== weights.SWISS_INPUT_MEAN.length + 1) return { hourly, daily };
  const tempOut = headReady(weights.SWISS_TEMP_NET, weights) ? applyNet(weights.SWISS_TEMP_NET, row, weights) : null;
  const windOut = headReady(weights.SWISS_WIND_NET, weights) ? applyNet(weights.SWISS_WIND_NET, row, weights) : null;
  const precipOut = headReady(weights.SWISS_PRECIP_NET, weights) ? applyNet(weights.SWISS_PRECIP_NET, row, weights) : null;
  const cloudOut = headReady(weights.SWISS_CLOUD_NET, weights) ? applyNet(weights.SWISS_CLOUD_NET, row, weights) : null;

  const revisedHourly = hourly.map(slot => {
    const unix = Math.round(slot.time.getTime() / 1000);
    const lead = (unix - disk.issuedAt) / 3600;
    if (lead < 1 || lead > SWISS_HORIZON_HOURS || lead !== Math.trunc(lead)) return slot;
    const index = lead - 1;
    const centerForecast = disk.forecast.get(unix)?.[0];
    const temp = tempOut
      ? (SWISS_RESIDUAL && centerForecast ? centerForecast[0] : 0) + tempOut[index]
      : slot.temp;
    const windDeg = windOut
      ? wrapDegrees((SWISS_RESIDUAL && centerForecast ? centerForecast[4] : 0) + windOut[index])
      : slot.windDeg;
    let precipProb = slot.precipProb;
    let precipAccum = slot.precipAccum;
    if (precipOut) {
      precipProb = Math.round(sigmoid(precipOut[index]) * 100);
      precipAccum = Math.max(0, precipOut[SWISS_HORIZON_HOURS + index]);
    }
    const revised = { ...slot, temp, windDeg, precipProb, precipAccum };
    if (!cloudOut) return revised;
    const cloud = Math.min(100, Math.max(0, cloudOut[index]));
    return withRevisedCloud(revised, cloud);
  });

  const loc = { timeZone, offsetMinutes: timeZoneOffsetMinutes };
  const byDay = revisedHourly.reduce((acc, slot) => {
    const key = formatDayKeyAtLocation(slot.time, loc);
    const hours = acc.get(key);
    if (hours) hours.push(slot);
    else acc.set(key, [slot]);
    return acc;
  }, new Map<string, RawHourlySlot[]>());

  const revisedDaily = daily.map(day => {
    const hours = byDay.get(formatDayKeyAtLocation(day.date, loc));
    if (!hours?.length) return day;
    const temps = hours.map(hour => hour.temp).filter(isFiniteNumber);
    const probs = hours.map(hour => hour.precipProb).filter(isFiniteNumber);
    const amounts = hours.map(hour => hour.precipAccum).filter(isFiniteNumber);
    const windiest = hours.reduce<RawHourlySlot | null>((best, hour) => {
      if (!isFiniteNumber(hour.windSpeed)) return best;
      if (!best || !isFiniteNumber(best.windSpeed) || hour.windSpeed > best.windSpeed) return hour;
      return best;
    }, null);
    const clouds = hours.map(hour => hour.cloudCover).filter(isFiniteNumber);
    const fair = day.kind != null && FAIR_KINDS.has(day.kind) && clouds.length > 0;
    const code = fair ? cloudCode(Math.max(...clouds)) : null;
    return {
      ...day,
      tempMin: temps.length ? Math.min(...temps) : day.tempMin,
      tempMax: temps.length ? Math.max(...temps) : day.tempMax,
      precipProb: probs.length ? Math.max(...probs) : day.precipProb,
      precipAccum:
        headReady(weights.SWISS_PRECIP_NET, weights) && amounts.length
          ? amounts.reduce((sum, value) => sum + value, 0)
          : day.precipAccum,
      windSpeed: windiest && isFiniteNumber(windiest.windSpeed) ? windiest.windSpeed : day.windSpeed,
      windDeg: windiest && isFiniteNumber(windiest.windDeg) ? windiest.windDeg : day.windDeg,
      ...(code == null
        ? {}
        : {
            kind: wmoCodeToKind(code),
            iconName: wmoToIcon(code, true),
            description: wmoToDesc(code),
          }),
    };
  });

  return { hourly: revisedHourly, daily: revisedDaily };
}
