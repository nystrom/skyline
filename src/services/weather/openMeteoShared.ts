/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { WeatherData } from '../../types';
import { fetchWithRateLimit } from '../http';
import { TARGET_FORECAST_DAYS } from './forecastConstants';
import { buildForecast, mergeOpenMeteoHourlyRaw } from './forecastNormalize';
import { getMoonriseMoonset } from './moonUtils';
import { coalesceNumber } from './numbers';
import type { ProviderRawBundle, StandardDailyPoint, WeatherLocationInput } from './sharedTypes';
import { wmoCodeToKind } from './weatherKind';
import { wmoToDesc, wmoToIcon } from './wmoUtils';
import { formatDayKeyAtLocation } from '../../utils/unitConverter';

const BASE_PARAMS =
  'current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m,is_day,cloud_cover&hourly=temperature_2m,relative_humidity_2m,weather_code,precipitation_probability,precipitation,is_day,cloud_cover,wind_speed_10m,wind_direction_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,sunrise,sunset,wind_speed_10m_max,wind_direction_10m_dominant&timezone=auto&forecast_days=16&wind_speed_unit=ms&timeformat=unixtime';

interface ExtensionDay {
  time: number;
  weather_code: number;
  temp_max: number;
  temp_min: number;
  precip_prob: number;
  precip_sum: number;
  sunrise: number;
  sunset: number;
  wind_speed: number;
  wind_deg: number;
}

function parseOpenMeteoRawBundle(
  primaryData: {
    current: Record<string, number>;
    hourly: Record<string, Array<number | null>>;
    daily: Record<string, number[]>;
  },
  extensionDays: ExtensionDay[],
  lat: number,
  lon: number,
  timeZone?: string,
  timeZoneOffsetMinutes?: number
): ProviderRawBundle {
  const current = primaryData.current;
  const hourly = primaryData.hourly;
  const daily = primaryData.daily;

  const rawHourly = mergeOpenMeteoHourlyRaw(hourly, wmoToDesc, wmoToIcon);

  const primaryDailyPoints: StandardDailyPoint[] = daily.time.map((t: number, i: number) => {
    const d = new Date(t * 1000);
    const locOpts = { timeZone, offsetMinutes: timeZoneOffsetMinutes };
    const dk = formatDayKeyAtLocation(d, locOpts);
    const extMatch = extensionDays.find((ext) => {
      const extDate = new Date(ext.time * 1000);
      return formatDayKeyAtLocation(extDate, locOpts) === dk;
    });
    const sunriseVal = extMatch
      ? new Date(extMatch.sunrise * 1000)
      : daily.sunrise?.[i]
        ? new Date(daily.sunrise[i] * 1000)
        : new Date(d.getTime() + 6 * 3600 * 1000);
    const sunsetVal = extMatch
      ? new Date(extMatch.sunset * 1000)
      : daily.sunset?.[i]
        ? new Date(daily.sunset[i] * 1000)
        : new Date(d.getTime() + 18 * 3600 * 1000);
    const { moonriseTime, moonsetTime } = getMoonriseMoonset(d, lat, lon, i);
    return {
      date: d,
      tempMin: coalesceNumber(daily.temperature_2m_min[i], NaN),
      tempMax: coalesceNumber(daily.temperature_2m_max[i], NaN),
      kind: wmoCodeToKind(coalesceNumber(daily.weather_code[i], 0)),
      description: wmoToDesc(coalesceNumber(daily.weather_code[i], 0)),
      iconName: wmoToIcon(coalesceNumber(daily.weather_code[i], 0), true),
      precipProb: coalesceNumber(daily.precipitation_probability_max[i]),
      precipAccum: coalesceNumber(daily.precipitation_sum?.[i]),
      windSpeed: coalesceNumber(daily.wind_speed_10m_max[i]),
      windDeg: coalesceNumber(daily.wind_direction_10m_dominant[i]),
      sunrise: sunriseVal,
      sunset: sunsetVal,
      moonrise: moonriseTime,
      moonset: moonsetTime,
    };
  });

  const validPrimary = primaryDailyPoints.filter(
    (d) => Number.isFinite(d.tempMin) && Number.isFinite(d.tempMax)
  );
  const lastValidT =
    validPrimary.length > 0 ? Math.floor(validPrimary[validPrimary.length - 1].date.getTime() / 1000) : 0;
  const mergedDailyPoints = [...validPrimary];
  extensionDays.forEach((ext) => {
    if (ext.time > lastValidT && mergedDailyPoints.length < TARGET_FORECAST_DAYS) {
      const d = new Date(ext.time * 1000);
      const { moonriseTime, moonsetTime } = getMoonriseMoonset(d, lat, lon, mergedDailyPoints.length);
      mergedDailyPoints.push({
        date: d,
        tempMin: ext.temp_min,
        tempMax: ext.temp_max,
        kind: wmoCodeToKind(ext.weather_code),
        description: wmoToDesc(ext.weather_code),
        iconName: wmoToIcon(ext.weather_code, true),
        precipProb: ext.precip_prob || 0,
        precipAccum: ext.precip_sum || 0,
        windSpeed: ext.wind_speed,
        windDeg: ext.wind_deg,
        sunrise: new Date(ext.sunrise * 1000),
        sunset: new Date(ext.sunset * 1000),
        moonrise: moonriseTime,
        moonset: moonsetTime,
      });
    }
  });

  const firstDay = mergedDailyPoints[0];
  const now = Date.now();
  // Open-Meteo's current values are model estimates, not station readings.
  // Prefer the temperature from the current forecast hour so it agrees with the timeline.
  const currentHour = rawHourly.find(({ time }) => time.getTime() <= now && now - time.getTime() < 3_600_000);
  const currentTemp = coalesceNumber(currentHour?.temp, coalesceNumber(current.temperature_2m));

  // When the model reports a fair-weather code (0–3) but cloud_cover contradicts it,
  // derive a more accurate code from cloud_cover. This corrects cases where the
  // MeteoSwiss ICON model lags reality (e.g. shows "overcast" when cloud_cover is low).
  const rawCode = coalesceNumber(current.weather_code, 0);
  const cloudCover = coalesceNumber(current.cloud_cover, NaN);
  const effectiveCode =
    rawCode <= 3 && Number.isFinite(cloudCover)
      ? cloudCover <= 20 ? 0 : cloudCover <= 50 ? 1 : cloudCover <= 80 ? 2 : 3
      : rawCode;

  return {
    rawHourly,
    dailyPoints: mergedDailyPoints,
    currentTemp,
    timeZone,
    timeZoneOffsetMinutes,
    current: {
      temp: currentTemp,
      description: wmoToDesc(effectiveCode),
      iconName: wmoToIcon(effectiveCode, current.is_day === 1),
      humidity: coalesceNumber(current.relative_humidity_2m, 60),
      windSpeed: coalesceNumber(current.wind_speed_10m),
      windDeg: coalesceNumber(current.wind_direction_10m),
      precipProb: firstDay ? Math.round(firstDay.precipProb) : 0,
      precipAccum: 0,
      feelsLike: currentTemp,
      sunriseTime: firstDay ? firstDay.sunrise : new Date(Date.now() - 15000),
      sunsetTime: firstDay ? firstDay.sunset : new Date(Date.now() + 15000),
      moonriseTime: firstDay?.moonrise,
      moonsetTime: firstDay?.moonset,
    },
  };
}

async function fetchExtensionDays(lat: number, lon: number, rateLimitKey: string): Promise<ExtensionDay[]> {
  try {
    const extUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,sunrise,sunset,wind_speed_10m_max,wind_direction_10m_dominant&timezone=auto&forecast_days=16&wind_speed_unit=ms&timeformat=unixtime&models=best_match`;
    const extRes = await fetchWithRateLimit(rateLimitKey, extUrl);
    if (!extRes.ok) return [];
    const extData = await extRes.json();
    if (!extData?.daily) return [];
    return extData.daily.time.map((t: number, i: number) => ({
      time: t,
      weather_code: extData.daily.weather_code?.[i] ?? 0,
      temp_max: extData.daily.temperature_2m_max?.[i] ?? 15,
      temp_min: extData.daily.temperature_2m_min?.[i] ?? 10,
      precip_prob: extData.daily.precipitation_probability_max?.[i] ?? 0,
      precip_sum: extData.daily.precipitation_sum?.[i] ?? 0,
      sunrise: extData.daily.sunrise?.[i] ?? t + 6 * 3600,
      sunset: extData.daily.sunset?.[i] ?? t + 18 * 3600,
      wind_speed: extData.daily.wind_speed_10m_max?.[i] ?? 0,
      wind_deg: extData.daily.wind_direction_10m_dominant?.[i] ?? 0,
    }));
  } catch (e) {
    console.warn('Open-Meteo extension fetch failed', e);
    return [];
  }
}

export async function fetchOpenMeteoRawBundle(
  location: WeatherLocationInput,
  options: {
    rateLimitKey: string;
    primaryUrls: string[];
    errorLabel: string;
    signal?: AbortSignal;
  }
): Promise<ProviderRawBundle> {
  const { lat, lon } = location;
  const extensionPromise = fetchExtensionDays(lat, lon, options.rateLimitKey);
  let primaryData: Record<string, unknown> | null = null;
  let lastError = '';

  for (const url of options.primaryUrls) {
    try {
      const res = await fetchWithRateLimit(options.rateLimitKey, url, { signal: options.signal });
      if (res.ok) {
        const json = (await res.json()) as Record<string, unknown>;
        if (json.error === true) {
          lastError =
            typeof json.reason === 'string' ? json.reason : `${options.errorLabel} returned no data`;
          continue;
        }
        if (!json.hourly || !json.daily || !json.current) {
          lastError = `${options.errorLabel} response missing forecast fields`;
          continue;
        }
        primaryData = json;
        break;
      }
      lastError = `${options.errorLabel} status: ${res.status}`;
    } catch (e: unknown) {
      lastError = e instanceof Error ? e.message : String(e);
    }
  }

  if (!primaryData) {
    throw new Error(`${options.errorLabel} fetch failed. Details: ${lastError}`);
  }

  const extensionDays = await extensionPromise;
  const tz = (primaryData as { timezone?: string })?.timezone;
  const offsetSec = (primaryData as { utc_offset_seconds?: number })?.utc_offset_seconds;
  const bundle = parseOpenMeteoRawBundle(
    primaryData as {
      current: Record<string, number>;
      hourly: Record<string, Array<number | null>>;
      daily: Record<string, number[]>;
    },
    extensionDays,
    lat,
    lon,
    tz,
    typeof offsetSec === 'number' ? offsetSec / 60 : undefined
  );
  return bundle;
}

export async function fetchOpenMeteoForecast(
  location: WeatherLocationInput,
  options: {
    rateLimitKey: string;
    primaryUrls: string[];
    errorLabel: string;
    signal?: AbortSignal;
  }
): Promise<WeatherData> {
  const bundle = await fetchOpenMeteoRawBundle(location, options);
  const { data } = buildForecast({
    location,
    ...bundle,
  });
  return data;
}

export function openMeteoForecastUrl(lat: number, lon: number, models?: string): string {
  const base = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&${BASE_PARAMS}`;
  return models ? `${base}&models=${models}` : base;
}
