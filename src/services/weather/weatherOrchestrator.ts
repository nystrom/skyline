/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { SavedLocation, UserSettings, WeatherFetchResult, WeatherProvider, WeatherWarning } from '../../types';
import { geocodeLocation } from '../geocoding/geocodingService';
import { isApiKeyValid } from '../validation';
import { WEATHER_TIMEOUT_MS, withAbortTimeout } from '../http';
import { TARGET_FORECAST_DAYS } from './forecastConstants';
import {
  buildForecast,
  mergeDailyLayers,
  mergeRawHourlyLayers,
} from './forecastNormalize';
import type { ConcreteWeatherProvider } from './providerTypes';
import { getWeatherProvider } from './providerRegistry';
import type { ProviderRawBundle, WeatherLocationInput } from './sharedTypes';
import { fetchAllWarnings } from './warningsService';
import { adjustSwissForecast, fetchSwissDisk, isInSwitzerland, preloadSwissWeights } from './swissForecast';

const weatherCache: Record<string, { data: WeatherFetchResult; timestamp: number }> = {};
const inFlight = new Map<string, Promise<WeatherFetchResult>>();

function cacheKey(location: SavedLocation, provider: ConcreteWeatherProvider, model: boolean): string {
  return `${location.lat.toFixed(4)},${location.lon.toFixed(4)},${provider},${model ? 'model' : 'raw'}`;
}

export function resolveProvider(
  country: string | undefined,
  settings: UserSettings
): ConcreteWeatherProvider {
  if (settings.provider !== 'auto') {
    return settings.provider;
  }
  const c = country ? country.toUpperCase() : '';
  if (c === 'CH') return 'meteoswiss';
  if (c === 'US') return 'nws';
  if (settings.apiKey && isApiKeyValid(settings.apiKey)) return 'openweather';
  return 'arpae';
}

function buildProviderChain(
  primary: ConcreteWeatherProvider,
  settings: UserSettings
): ConcreteWeatherProvider[] {
  const chain: ConcreteWeatherProvider[] = [primary];
  const add = (id: ConcreteWeatherProvider) => {
    if (!chain.includes(id)) chain.push(id);
  };

  if (settings.provider === 'auto') {
    add('arpae');
    if (settings.apiKey && isApiKeyValid(settings.apiKey)) add('openweather');
  } else if (primary !== 'arpae') {
    add('arpae');
  }
  return chain;
}

async function correctedForecast(
  officialResult: WeatherFetchResult,
  ordered: { id: ConcreteWeatherProvider; bundle: ProviderRawBundle }[],
  location: WeatherLocationInput,
  warnings: WeatherWarning[] | undefined,
  diskPromise: Promise<Awaited<ReturnType<typeof fetchSwissDisk>>> | null,
  signal: AbortSignal | undefined,
  onPreview: ((result: WeatherFetchResult) => void) | undefined,
): Promise<WeatherFetchResult> {
  if (!diskPromise) return officialResult;
  onPreview?.(officialResult);
  try {
    const disk = await diskPromise;
    if (signal?.aborted || !disk) return officialResult;
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (signal?.aborted) return officialResult;
    const primary = ordered[0].bundle;
    const adjusted = await adjustSwissForecast(
      primary.rawHourly,
      primary.dailyPoints,
      disk,
      location.lat,
      location.lon,
      primary.timeZone,
      primary.timeZoneOffsetMinutes,
    );
    if (adjusted.hourly === primary.rawHourly && adjusted.daily === primary.dailyPoints) return officialResult;
    const today = adjusted.daily[0];
    const correctedOrdered = ordered.map((entry, index) => index === 0 ? {
      ...entry,
      bundle: {
        ...entry.bundle,
        rawHourly: adjusted.hourly,
        dailyPoints: adjusted.daily,
        current: today
          ? { ...entry.bundle.current, precipProb: Math.round(today.precipProb) }
          : entry.bundle.current,
      },
    } : entry);
    const corrected = buildMergedResult(ordered[0].id, location, correctedOrdered, warnings);
    corrected.data.official = officialResult.data;
    corrected.warnings = officialResult.warnings;
    return corrected;
  } catch (error) {
    console.warn('Swiss correction failed', error);
    return officialResult;
  }
}

function toLocationInput(loc: SavedLocation): WeatherLocationInput {
  return {
    lat: loc.lat,
    lon: loc.lon,
    label: loc.label,
    country: loc.country,
  };
}


async function fetchRawFromProvider(
  providerId: ConcreteWeatherProvider,
  location: SavedLocation,
  settings: UserSettings,
  signal?: AbortSignal
): Promise<ProviderRawBundle> {
  const adapter = getWeatherProvider(providerId);
  return withAbortTimeout(
    (abortSignal) =>
      adapter.fetchRaw(toLocationInput(location), {
        apiKey: settings.apiKey,
        signal: signal ?? abortSignal,
      }),
    WEATHER_TIMEOUT_MS
  );
}

function buildMergedResult(
  primaryId: ConcreteWeatherProvider,
  location: WeatherLocationInput,
  ordered: { id: ConcreteWeatherProvider; bundle: ProviderRawBundle }[],
  consolidatedWarnings?: WeatherWarning[]
): WeatherFetchResult {
  const primaryEntry = ordered[0];
  const mergedHourly = mergeRawHourlyLayers(ordered.map((entry) => entry.bundle.rawHourly));
  const mergedDaily = mergeDailyLayers(
    ordered.map((entry) => entry.bundle.dailyPoints),
    primaryEntry.bundle.timeZone,
    primaryEntry.bundle.timeZoneOffsetMinutes
  );

  const { data } = buildForecast({
    location,
    currentTemp: primaryEntry.bundle.currentTemp,
    current: primaryEntry.bundle.current,
    rawHourly: mergedHourly,
    dailyPoints: mergedDaily,
    targetDays: TARGET_FORECAST_DAYS,
    warnings: consolidatedWarnings,
    timeZone: primaryEntry.bundle.timeZone,
    timeZoneOffsetMinutes: primaryEntry.bundle.timeZoneOffsetMinutes,
  });

  data.resolvedProvider = primaryId;
  if (ordered.some((entry) => entry.bundle.official)) {
    const { data: official } = buildForecast({
      location,
      currentTemp: primaryEntry.bundle.currentTemp,
      current: primaryEntry.bundle.official?.current ?? primaryEntry.bundle.current,
      rawHourly: mergeRawHourlyLayers(ordered.map((entry) => entry.bundle.official?.rawHourly ?? entry.bundle.rawHourly)),
      dailyPoints: mergeDailyLayers(
        ordered.map((entry) => entry.bundle.official?.dailyPoints ?? entry.bundle.dailyPoints),
        primaryEntry.bundle.timeZone,
        primaryEntry.bundle.timeZoneOffsetMinutes,
      ),
      targetDays: TARGET_FORECAST_DAYS,
      warnings: consolidatedWarnings,
      timeZone: primaryEntry.bundle.timeZone,
      timeZoneOffsetMinutes: primaryEntry.bundle.timeZoneOffsetMinutes,
    });
    official.resolvedProvider = primaryId;
    data.official = official;
  }

  return {
    data,
    source: 'live',
    resolvedProvider: primaryId,
    warnings: [],
  };
}

export async function fetchWeatherForLocation(
  location: SavedLocation,
  settings: UserSettings,
  signal?: AbortSignal,
  onPreview?: (result: WeatherFetchResult) => void,
): Promise<WeatherFetchResult> {
  const cacheDurationMs = Math.min(120, Math.max(1, settings.refreshIntervalMinutes || 10)) * 60_000;
  const primary = resolveProvider(location.country, settings);
  const chain =
    settings.provider === 'auto'
      ? buildProviderChain(primary, settings)
      : buildProviderChain(settings.provider as ConcreteWeatherProvider, settings);

  const model = settings.swissModel !== false;
  const key = cacheKey(location, primary, model);
  const cached = weatherCache[key];
  if (cached && Date.now() - cached.timestamp < cacheDurationMs) {
    return { ...cached.data, source: 'cached' };
  }

  const existing = inFlight.get(key);
  if (existing) return existing;

  const promise = (async (): Promise<WeatherFetchResult> => {
    const locInput = toLocationInput(location);
    const correcting = model && isInSwitzerland(locInput.lat, locInput.lon);
    const diskPromise = correcting ? fetchSwissDisk('swiss', locInput.lat, locInput.lon, signal) : null;
    if (correcting) void preloadSwissWeights();
    const [settled, warnings] = await Promise.all([
      Promise.allSettled(
        chain.map((providerId) => fetchRawFromProvider(providerId, location, settings, signal))
      ),
      fetchAllWarnings(locInput, settings, signal).catch(() => []),
    ]);

    const successful: { id: ConcreteWeatherProvider; bundle: ProviderRawBundle }[] = [];
    const errors: string[] = [];

    settled.forEach((result, index) => {
      const providerId = chain[index];
      if (result.status === 'fulfilled') {
        successful.push({ id: providerId, bundle: result.value });
      } else {
        const msg = result.reason instanceof Error ? result.reason.message : String(result.reason);
        errors.push(`${providerId}: ${msg}`);
        console.warn(`${providerId} failed:`, msg);
      }
    });

    if (successful.length === 0) {
      throw new Error(
        errors.length > 0
          ? `Weather fetch failed. ${errors.join(' ')}`
          : 'Weather fetch failed for all providers.'
      );
    }

    const primaryEntry = successful.find((entry) => entry.id === primary) ?? successful[0];
    const resolvedPrimaryId = primaryEntry.id;
    const ordered = [
      primaryEntry,
      ...successful.filter((entry) => entry.id !== resolvedPrimaryId),
    ];

    const officialResult = buildMergedResult(resolvedPrimaryId, locInput, ordered, warnings);

    // Fallback should be silent in the UI (keep console warnings above).
    // Only surface warnings when the intended primary provider succeeded.
    if (resolvedPrimaryId !== primary) {
      officialResult.warnings = [];
    } else if (errors.length > 0 && officialResult.warnings.length === 0) {
      officialResult.warnings.push(errors[0]);
    }

    const finalResult = await correctedForecast(officialResult, ordered, locInput, warnings, diskPromise, signal, onPreview);
    weatherCache[cacheKey(location, resolvedPrimaryId, model)] = {
      data: finalResult,
      timestamp: Date.now(),
    };
    return finalResult;
  })();

  inFlight.set(key, promise);
  try {
    return await promise;
  } finally {
    inFlight.delete(key);
  }
}

export async function fetchLiveWeather(
  city: string,
  apiKey: string,
  _units?: 'metric' | 'imperial',
  provider: WeatherProvider = 'openweather',
  signal?: AbortSignal
): Promise<import('../../types').WeatherData> {
  const geocoded = await geocodeLocation(city, apiKey, signal);
  const location: SavedLocation = {
    id: `${geocoded.lat.toFixed(4)},${geocoded.lon.toFixed(4)}`,
    label: geocoded.country ? `${geocoded.name}, ${geocoded.country}` : geocoded.name,
    lat: geocoded.lat,
    lon: geocoded.lon,
    country: geocoded.country,
    state: geocoded.state,
  };
  const settings: UserSettings = {
    apiKey,
    city,
    provider,
    theme: 'system',
    tempUnit: 'C',
    windSpeedUnit: 'm/s',
    clockFormat: '24h',
    showSunriseSunset: true,
    showMoonriseMoonset: true,
    swissModel: true,
    refreshIntervalMinutes: 10,
    units: 'metric',
    precipUnit: 'mm/h',
    activeLocation: location,
  };
  const result = await fetchWeatherForLocation(location, settings, signal);
  return result.data;
}
