/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { WeatherData } from '../../types';
import { fetchWithRateLimit } from '../http';
import { buildForecast, mergeOpenMeteoHourlyRaw } from './forecastNormalize';
import { getMoonriseMoonset } from './moonUtils';
import { coalesceNumber } from './numbers';
import type { ProviderRawBundle, StandardDailyPoint, WeatherLocationInput } from './sharedTypes';
import { wmoCodeToKind } from './weatherKind';
import { wmoToDesc, wmoToIcon } from './wmoUtils';

const BASE_PARAMS =
  'current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m,is_day,cloud_cover&hourly=temperature_2m,relative_humidity_2m,weather_code,precipitation_probability,precipitation,is_day,cloud_cover,wind_speed_10m,wind_direction_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,sunrise,sunset,wind_speed_10m_max,wind_direction_10m_dominant&timezone=auto&forecast_days=16&wind_speed_unit=ms&timeformat=unixtime';

function parseOpenMeteoRawBundle(
  primaryData: {
    current: Record<string, number>;
    hourly: Record<string, Array<number | null>>;
    daily: Record<string, number[]>;
  },
  lat: number,
  lon: number,
  timeZone?: string,
  timeZoneOffsetMinutes?: number
): ProviderRawBundle {
  const current = primaryData.current;
  const hourly = primaryData.hourly;
  const daily = primaryData.daily;

  const rawHourly = mergeOpenMeteoHourlyRaw(hourly, wmoToDesc, wmoToIcon);

  const dailyPoints: StandardDailyPoint[] = daily.time.flatMap((t, i) => {
    const d = new Date(t * 1000);
    const tempMin = daily.temperature_2m_min?.[i];
    const tempMax = daily.temperature_2m_max?.[i];
    if (!Number.isFinite(tempMin) || !Number.isFinite(tempMax)) return [];
    const sunriseVal = new Date((daily.sunrise?.[i] ?? t + 6 * 3600) * 1000);
    const sunsetVal = new Date((daily.sunset?.[i] ?? t + 18 * 3600) * 1000);
    const { moonriseTime, moonsetTime } = getMoonriseMoonset(d, lat, lon, i);
    return [{
      date: d,
      tempMin,
      tempMax,
      kind: wmoCodeToKind(coalesceNumber(daily.weather_code[i], 0)),
      description: wmoToDesc(coalesceNumber(daily.weather_code[i], 0)),
      iconName: wmoToIcon(coalesceNumber(daily.weather_code[i], 0), true),
      precipProb: coalesceNumber(daily.precipitation_probability_max?.[i], NaN),
      precipAccum: coalesceNumber(daily.precipitation_sum?.[i]),
      windSpeed: coalesceNumber(daily.wind_speed_10m_max[i]),
      windDeg: coalesceNumber(daily.wind_direction_10m_dominant[i]),
      sunrise: sunriseVal,
      sunset: sunsetVal,
      moonrise: moonriseTime,
      moonset: moonsetTime,
    }];
  });

  const firstDay = dailyPoints[0];
  // The current reading has its own timestamp; the hourly forecast is a separate series.
  const currentTemp = current.temperature_2m;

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
    dailyPoints,
    currentTemp,
    timeZone,
    timeZoneOffsetMinutes,
    current: {
      temp: currentTemp,
      kind: wmoCodeToKind(effectiveCode),
      description: wmoToDesc(effectiveCode),
      iconName: wmoToIcon(effectiveCode, current.is_day === 1),
      humidity: coalesceNumber(current.relative_humidity_2m, 60),
      windSpeed: coalesceNumber(current.wind_speed_10m),
      windDeg: coalesceNumber(current.wind_direction_10m),
      precipProb: Math.round(coalesceNumber(firstDay?.precipProb)),
      precipAccum: 0,
      feelsLike: currentTemp,
      sunriseTime: firstDay ? firstDay.sunrise : new Date(Date.now() - 15000),
      sunsetTime: firstDay ? firstDay.sunset : new Date(Date.now() + 15000),
      moonriseTime: firstDay?.moonrise,
      moonsetTime: firstDay?.moonset,
    },
  };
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
        const current = json.current as { temperature_2m?: number };
        const hourly = json.hourly as { temperature_2m?: (number | null)[]; time?: number[] };
        const now = Date.now() / 1000;
        if (!Number.isFinite(current.temperature_2m) || !hourly.time?.some((t, i) =>
          t >= now - 3600 && Number.isFinite(hourly.temperature_2m?.[i]))) {
          lastError = `${options.errorLabel} returned no current forecast for this location`;
          continue;
        }
        primaryData = json;
        break;
      }
      lastError = `${options.errorLabel} status: ${res.status}`;
      // A quota refusal applies to every model, so asking for another only spends more.
      if (res.status === 429) break;
    } catch (e: unknown) {
      lastError = e instanceof Error ? e.message : String(e);
    }
  }

  if (!primaryData) {
    throw new Error(`${options.errorLabel} fetch failed. Details: ${lastError}`);
  }

  const tz = (primaryData as { timezone?: string })?.timezone;
  const offsetSec = (primaryData as { utc_offset_seconds?: number })?.utc_offset_seconds;
  const bundle = parseOpenMeteoRawBundle(
    primaryData as {
      current: Record<string, number>;
      hourly: Record<string, Array<number | null>>;
      daily: Record<string, number[]>;
    },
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
