/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Conditions seen on earlier loads, kept in the browser. They are the only
 * source for hours that have passed: forecasts are not shown as history.
 */

import type { SavedLocation, WeatherData, WeatherTimelineEvent } from '../types';

const KEY = 'sky_timeline_conditions_history';
const HOUR = 3_600_000;
/** One sample is kept per quarter hour. */
const SLOT = HOUR / 4;
/** Only today is listed, so a long day is enough. */
const KEEP = 27 * HOUR;

type Sample = Pick<WeatherTimelineEvent,
  'kind' | 'description' | 'iconName' | 'temp' | 'windSpeed' | 'windDeg' | 'humidity' | 'precipAccum' | 'sources'> & { at: number };

type History = Record<string, Sample[]>;
type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function read(storage: StorageLike): History {
  try {
    const value = JSON.parse(storage.getItem(KEY) || '{}');
    return value && typeof value === 'object' ? value as History : {};
  } catch {
    return {};
  }
}

const hourly = (event: WeatherTimelineEvent) => event.type === 'hourly_status';
const within = (at: number, event: WeatherTimelineEvent) => at >= event.time.getTime() && at < event.time.getTime() + HOUR;

/**
 * Saves the current conditions when `live`, then returns the forecast with every
 * hour that has a saved sample showing it and marked `recorded`.
 */
export function applyConditionsHistory(
  storage: StorageLike, location: SavedLocation, data: WeatherData, live: boolean, now = Date.now(),
): WeatherData {
  const history = read(storage);
  const place = `${location.lat.toFixed(2)},${location.lon.toFixed(2)}`;

  if (live) {
    const { current } = data;
    const forecast = data.daily.flatMap((day) => day.timelineEvents).find((event) => hourly(event) && within(now, event));
    const sample: Sample = {
      at: now,
      kind: current.kind,
      description: current.description,
      iconName: current.iconName,
      temp: Math.round(current.temp),
      windSpeed: current.windSpeed,
      windDeg: current.windDeg,
      humidity: current.humidity,
      precipAccum: current.precipAccum,
      sources: forecast?.sources?.length ? forecast.sources : data.forecastProviders,
    };
    history[place] = [...(history[place] ?? []).filter((item) => Math.floor(item.at / SLOT) !== Math.floor(now / SLOT)), sample];
    for (const [key, samples] of Object.entries(history)) {
      history[key] = samples.filter((item) => item.at > now - KEEP);
      if (history[key].length === 0) delete history[key];
    }
    try {
      storage.setItem(KEY, JSON.stringify(history));
    } catch {
      // Full or blocked storage only costs the history.
    }
  }

  const samples = history[place] ?? [];
  return {
    ...data,
    daily: data.daily.map((day) => ({
      ...day,
      timelineEvents: day.timelineEvents.map((event) => {
        if (!hourly(event)) return event;
        const seen = samples.filter((item) => within(item.at, event)).sort((a, b) => b.at - a.at)[0];
        if (!seen) return event;
        const { at: _, windDeg, ...values } = seen;
        // JSON turns an unknown direction (NaN) into null. A chance of rain means nothing once observed.
        return { ...event, ...values, windDeg: windDeg ?? NaN, precipProb: 0, missing: false, recorded: true };
      }),
    })),
  };
}
