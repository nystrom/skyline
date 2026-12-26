/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ForecastProvider, WeatherData, WeatherWarning } from '../../types';
import type { WeatherKind } from './weatherKind';

export interface StandardHourlyPoint extends ForecastProvenance {
  time: Date;
  temp: number;
  kind: WeatherKind;
  description: string;
  iconName: string;
  windSpeed: number;
  windDeg: number;
  precipProb: number;
  precipAccum: number;
  humidity: number;
  /** True when this hour was synthesized to fill a gap in provider data. */
  interpolated?: boolean;
  /** True for hours before any provider's first reading; their values are placeholders. */
  missing?: boolean;
  warnings?: WeatherWarning[];
}

interface ForecastProvenance {
  provider?: ForecastProvider;
  precipProbProvider?: ForecastProvider;
}

export interface StandardDailyPoint extends ForecastProvenance {
  date: Date;
  tempMin: number;
  tempMax: number;
  kind: WeatherKind;
  description: string;
  iconName: string;
  precipProb: number;
  precipAccum: number;
  windSpeed: number;
  windDeg: number;
  moonrise?: Date;
  moonset?: Date;
  /** Set when peak time is known from observed hourly data; omit timeline peak event when null. */
  peakTempTime?: Date | null;
}

/** A day with the sun times that buildForecast calculates. */
export type DatedDailyPoint = StandardDailyPoint & { sunrise: Date; sunset: Date };

/** Current conditions as providers report them, without sun times. */
export type ProviderCurrent = Omit<WeatherData['current'], 'sunriseTime' | 'sunsetTime'>;

/** Raw hourly slot from a provider before gap-filling. */
export interface RawHourlySlot extends ForecastProvenance {
  time: Date;
  temp: number | null;
  weatherCode?: number | null;
  kind?: WeatherKind | null;
  description?: string | null;
  iconName?: string | null;
  isDay?: boolean | null;
  windSpeed: number | null;
  windDeg: number | null;
  precipProb: number | null;
  precipAccum: number | null;
  humidity: number | null;
  cloudCover?: number | null;
}

export interface WeatherLocationInput {
  state?: string;
  lat: number;
  lon: number;
  label: string;
  country?: string;
}

export interface ProviderRawBundle {
  supportingProviders?: ForecastProvider[];
  /** If the first point is still in the future, use another provider for current conditions. */
  currentValidAt?: Date;
  rawHourly: RawHourlySlot[];
  dailyPoints: StandardDailyPoint[];
  currentTemp: number;
  current: ProviderCurrent;
  timeZone?: string;
  timeZoneOffsetMinutes?: number;
  warnings?: WeatherWarning[];
}

export interface ForecastBuildInput {
  location: WeatherLocationInput;
  currentTemp: number;
  current: ProviderCurrent;
  rawHourly: RawHourlySlot[];
  dailyPoints: StandardDailyPoint[];
  timeZone?: string;
  timeZoneOffsetMinutes?: number;
  targetDays?: number;
  warnings?: WeatherWarning[];
}

export interface ForecastBuildResult {
  data: WeatherData;
  realForecastDays: number;
  displayDays: number;
}

export interface ProviderFetchContext {
  apiKey?: string;
  signal?: AbortSignal;
}
