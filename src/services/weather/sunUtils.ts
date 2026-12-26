/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Sunrise and sunset computed locally with the NOAA solar calculator equations
 * (https://gml.noaa.gov/grad/solcalc/calcdetails.html).
 * tests/sun-times.test.ts compares them with MET Norway's Sunrise API.
 */

const DAY = 86_400_000;
const MINUTE = 60_000;
/** Zenith of the sun's centre when its upper edge touches the horizon, with refraction. */
const HORIZON_ZENITH = 90.833;

const rad = (degrees: number) => degrees * Math.PI / 180;
const deg = (radians: number) => radians * 180 / Math.PI;

/** The sun's declination (radians) and the equation of time (minutes) at an instant. */
function solarPosition(ms: number): { declination: number; equationOfTime: number } {
  const t = (ms / DAY + 2440587.5 - 2451545) / 36525; // Julian centuries since J2000
  const meanLongitude = rad((280.46646 + t * (36000.76983 + t * 0.0003032)) % 360);
  const anomaly = rad(357.52911 + t * (35999.05029 - 0.0001537 * t));
  const eccentricity = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const center = Math.sin(anomaly) * (1.914602 - t * (0.004817 + 0.000014 * t))
    + Math.sin(2 * anomaly) * (0.019993 - 0.000101 * t)
    + Math.sin(3 * anomaly) * 0.000289;
  const node = rad(125.04 - 1934.136 * t);
  const longitude = meanLongitude + rad(center - 0.00569 - 0.00478 * Math.sin(node));
  const obliquity = rad(23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60
    + 0.00256 * Math.cos(node));
  const y = Math.tan(obliquity / 2) ** 2;
  const equationOfTime = 4 * deg(
    y * Math.sin(2 * meanLongitude)
    - 2 * eccentricity * Math.sin(anomaly)
    + 4 * eccentricity * y * Math.sin(anomaly) * Math.cos(2 * meanLongitude)
    - 0.5 * y * y * Math.sin(4 * meanLongitude)
    - 1.25 * eccentricity * eccentricity * Math.sin(2 * anomaly));
  return { declination: Math.asin(Math.sin(obliquity) * Math.sin(longitude)), equationOfTime };
}

/** Cosine of the hour angle at sunrise. Outside -1..1 the sun never crosses the horizon. */
function cosHourAngle(lat: number, declination: number): number {
  return Math.cos(rad(HORIZON_ZENITH)) / (Math.cos(rad(lat)) * Math.cos(declination))
    - Math.tan(rad(lat)) * Math.tan(declination);
}

/**
 * Sunrise and sunset for the day at `lon` that contains `date` (pass local noon).
 * In polar day or night there are none, so return valid dates that span the whole
 * day or none of it.
 */
export function getSunTimes(date: Date, lat: number, lon: number): { sunrise: Date; sunset: Date } {
  // Midnight UTC of the calendar day in local mean solar time.
  const day = Math.floor((date.getTime() + lon * 4 * MINUTE) / DAY) * DAY;
  const solarNoon = (at: number) => day + (720 - 4 * lon - solarPosition(at).equationOfTime) * MINUTE;
  const noon = solarNoon(day + DAY / 2 - lon * 4 * MINUTE);

  const atNoon = cosHourAngle(lat, solarPosition(noon).declination);
  if (atNoon < -1 || atNoon > 1) {
    const halfLength = atNoon < -1 ? DAY / 2 : 0;
    return { sunrise: new Date(noon - halfLength), sunset: new Date(noon + halfLength) };
  }

  const event = (direction: -1 | 1) => {
    let at = noon;
    // The sun moves during the day, so solve again at the estimated time.
    for (let pass = 0; pass < 3; pass++) {
      const cos = cosHourAngle(lat, solarPosition(at).declination);
      const hourAngle = deg(Math.acos(Math.min(1, Math.max(-1, cos))));
      at = solarNoon(at) + direction * hourAngle * 4 * MINUTE;
    }
    return new Date(at);
  };
  return { sunrise: event(-1), sunset: event(1) };
}
