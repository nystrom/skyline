/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { SavedLocation, UserSettings, WeatherFetchResult, WeatherProvider, WeatherWarning } from '../../types';
import { formatDayKeyAtLocation } from '../../utils/unitConverter';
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
import { fetchObservedHours } from './observations';
import type { ProviderRawBundle, RawHourlySlot, WeatherLocationInput } from './sharedTypes';
import { fetchAllWarnings } from './warningsService';

/** Served outside Open-Meteo, so it still works when Open-Meteo is down or over quota. */
const LAST_RESORT: ConcreteWeatherProvider = 'yr';

const weatherCache: Record<string, { data: WeatherFetchResult; timestamp: number }> = {};
const inFlight = new Map<string, { promise: Promise<WeatherFetchResult>; signal?: AbortSignal }>();

function cacheKey(location: SavedLocation, provider: ConcreteWeatherProvider): string {
  return `${location.lat.toFixed(4)},${location.lon.toFixed(4)},${provider}`;
}

const regionalForecasts = new Map<string, ConcreteWeatherProvider>([
  ['CH', 'meteoswiss'], ['IT', 'italiameteo'], ['US', 'nws'],
  ['GB', 'ukmetoffice'], ['UK', 'ukmetoffice'], ['IE', 'meteireann'],
  ['FR', 'meteofrance'], ['DE', 'dwd'], ['CA', 'eccc'], ['AT', 'geosphere'],
  ['ES', 'dwdeurope'], ['PT', 'dwdeurope'], ['NL', 'knmi'],
]);

export function resolveProvider(
  country: string | undefined,
  settings: UserSettings
): ConcreteWeatherProvider {
  if (settings.provider !== 'auto') return settings.provider;
  const regional = country && regionalForecasts.get(country.trim().toUpperCase());
  if (regional) return regional;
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

function toLocationInput(loc: SavedLocation): WeatherLocationInput {
  return {
    lat: loc.lat,
    lon: loc.lon,
    label: loc.label,
    country: loc.country,
    state: loc.state,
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
  consolidatedWarnings?: WeatherWarning[],
  observed: RawHourlySlot[] = [],
): WeatherFetchResult {
  const primaryBundle = ordered[0].bundle;
  const now = Date.now();
  const currentEntry = ordered.find(({ bundle }) => !bundle.currentValidAt || bundle.currentValidAt.getTime() <= now)
    ?? ordered[0];
  // Measurements come first, so they replace forecast values for past hours.
  const mergedHourly = mergeRawHourlyLayers([observed, ...ordered.map(({ id, bundle }) =>
    bundle.rawHourly.map((slot) => ({ ...slot, provider: id })))]);
  const mergedDaily = mergeDailyLayers(
    ordered.map(({ id, bundle }) => bundle.dailyPoints.map((day) => ({ ...day, provider: id }))),
    primaryBundle.timeZone,
    primaryBundle.timeZoneOffsetMinutes,
  );

  const { data } = buildForecast({
    location,
    currentTemp: currentEntry.bundle.currentTemp,
    current: currentEntry.bundle.current,
    rawHourly: mergedHourly,
    dailyPoints: mergedDaily,
    targetDays: TARGET_FORECAST_DAYS,
    warnings: consolidatedWarnings,
    timeZone: primaryBundle.timeZone,
    timeZoneOffsetMinutes: primaryBundle.timeZoneOffsetMinutes,
  });

  const tz = { timeZone: data.timeZone, offsetMinutes: data.timeZoneOffsetMinutes };
  const shownDates = new Set(data.daily.map(({ date }) => formatDayKeyAtLocation(date, tz)));
  const contributors = new Set<ConcreteWeatherProvider>([currentEntry.id]);
  const addSources = ({ provider, precipProbProvider }: Pick<ProviderRawBundle['rawHourly'][number], 'provider' | 'precipProbProvider'>) => {
    if (provider) contributors.add(provider);
    if (precipProbProvider) contributors.add(precipProbProvider);
  };
  for (const day of mergedDaily) {
    if (shownDates.has(formatDayKeyAtLocation(day.date, tz))) addSources(day);
  }
  for (const slot of mergedHourly) {
    if (Number.isFinite(slot.temp) && shownDates.has(formatDayKeyAtLocation(slot.time, tz))) addSources(slot);
  }
  const forecastProviders = ordered.filter(({ id }) => contributors.has(id)).map(({ id }) => id);
  const supporting = ordered.flatMap(({ id, bundle }) => contributors.has(id) ? bundle.supportingProviders ?? [] : []);
  const measured = observed.flatMap(({ provider }) => provider && contributors.has(provider) ? [provider] : []);
  data.forecastProviders = [...new Set([...forecastProviders, ...supporting, ...measured])];
  data.resolvedProvider = primaryId;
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
  force = false,
): Promise<WeatherFetchResult> {
  signal?.throwIfAborted();
  const cacheDurationMs = Math.min(120, Math.max(1, settings.refreshIntervalMinutes || 10)) * 60_000;
  const primary = resolveProvider(location.country, settings);
  const chain = buildProviderChain(primary, settings);

  // Cache the blend under its requested chain, not the provider that happened
  // to answer, so a fallback cannot mask a later explicit provider selection.
  const key = cacheKey(location, primary) + ':' + chain.join(',');
  const cached = weatherCache[key];
  if (!force && cached && Date.now() - cached.timestamp < cacheDurationMs) {
    return { ...cached.data, source: 'cached' };
  }

  const existing = inFlight.get(key);
  if (!force && existing && existing.signal === signal) return existing.promise;

  const promise = (async (): Promise<WeatherFetchResult> => {
    const locInput = toLocationInput(location);
    const [settled, alerts, observed] = await Promise.all([
      Promise.allSettled(
        chain.map((providerId) => fetchRawFromProvider(providerId, location, settings, signal))
      ),
      fetchAllWarnings(locInput, settings, signal),
      fetchObservedHours(locInput, signal),
    ]);

    signal?.throwIfAborted();
    const attempted = [...chain];
    // Only ask when nothing else answered.
    if (!attempted.includes(LAST_RESORT) && settled.every(({ status }) => status === 'rejected')) {
      attempted.push(LAST_RESORT);
      settled.push(...await Promise.allSettled([fetchRawFromProvider(LAST_RESORT, location, settings, signal)]));
      signal?.throwIfAborted();
    }
    const successful: { id: ConcreteWeatherProvider; bundle: ProviderRawBundle }[] = [];
    const errors: string[] = [];

    settled.forEach((result, index) => {
      const providerId = attempted[index];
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

    const result = buildMergedResult(resolvedPrimaryId, locInput, ordered, alerts.warnings, observed);
    result.data.alertStatus = alerts.status;
    result.data.alerts = alerts.warnings;

    // Fallback should be silent in the UI (keep console warnings above).
    // Only surface warnings when the intended primary provider succeeded.
    if (resolvedPrimaryId !== primary) {
      result.warnings = [];
    } else if (errors.length > 0 && result.warnings.length === 0) {
      result.warnings.push(errors[0]);
    }

    if (resolvedPrimaryId === primary && errors.length === 0) {
      weatherCache[key] = { data: result, timestamp: Date.now() };
    }
    return result;
  })();

  inFlight.set(key, { promise, signal });
  try {
    return await promise;
  } finally {
    if (inFlight.get(key)?.promise === promise) inFlight.delete(key);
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
    showSunMoonTimes: true,
    refreshIntervalMinutes: 10,
    units: 'metric',
    precipUnit: 'mm/h',
    activeLocation: location,
  };
  const result = await fetchWeatherForLocation(location, settings, signal);
  return result.data;
}
