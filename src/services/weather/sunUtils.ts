/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import SunCalc from 'suncalc';

const HALF_DAY = 12 * 3_600_000;

/**
 * Sunrise and sunset, computed locally. In polar day or night there are none, so
 * return valid dates that span the whole day or none of it.
 */
export function getSunTimes(date: Date, lat: number, lon: number): { sunrise: Date; sunset: Date } {
  const { sunrise, sunset, solarNoon } = SunCalc.getTimes(date, lat, lon);
  if (Number.isFinite(sunrise.getTime()) && Number.isFinite(sunset.getTime())) return { sunrise, sunset };
  const halfLength = SunCalc.getPosition(solarNoon, lat, lon).altitude > 0 ? HALF_DAY : 0;
  return {
    sunrise: new Date(solarNoon.getTime() - halfLength),
    sunset: new Date(solarNoon.getTime() + halfLength),
  };
}
