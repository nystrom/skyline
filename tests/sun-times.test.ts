/**
 * Checks the on-device sunrise and sunset against MET Norway's Sunrise API.
 *
 *   npm run test:sun          compare with the recorded answers (offline)
 *   npm run test:sun:live     ask the API again
 *   npm run test:sun:record   ask the API and save its answers
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { startOfZonedDay } from '../src/services/weather/dateUtils';
import { getSunTimes } from '../src/services/weather/sunUtils';

const PLACES = [
  { name: 'Zurich', lat: 47.3769, lon: 8.5417, zone: 'Europe/Zurich' },
  { name: 'Washington', lat: 38.8951, lon: -77.0364, zone: 'America/New_York' },
  { name: 'Quito', lat: -0.1807, lon: -78.4678, zone: 'America/Guayaquil' },
  { name: 'Sydney', lat: -33.8688, lon: 151.2093, zone: 'Australia/Sydney' },
  { name: 'Auckland', lat: -36.8485, lon: 174.7633, zone: 'Pacific/Auckland' },
  { name: 'Honolulu', lat: 21.3069, lon: -157.8583, zone: 'Pacific/Honolulu' },
  { name: 'Kathmandu', lat: 27.7172, lon: 85.324, zone: 'Asia/Kathmandu' },
  { name: 'Ushuaia', lat: -54.8019, lon: -68.303, zone: 'America/Argentina/Ushuaia' },
  { name: 'Reykjavik', lat: 64.1466, lon: -21.9426, zone: 'Atlantic/Reykjavik' },
  { name: 'Tromsø', lat: 69.6492, lon: 18.9553, zone: 'Europe/Oslo' },
  { name: 'Utqiagvik', lat: 71.2906, lon: -156.7887, zone: 'America/Anchorage' },
];
// Solstices, equinoxes, New Year on both sides and a leap day.
const DATES = ['2026-03-20', '2026-06-21', '2026-09-23', '2026-12-21', '2026-12-31', '2027-01-01', '2028-02-29'];

const FIXTURE = new URL('./fixtures/met-norway-sun.json', import.meta.url);
const mode = process.env.SUN_API; // unset, "live" or "record"

interface Reference {
  sunrise: string | null;
  sunset: string | null;
  /** Whether the sun is above the horizon at solar noon; tells polar day from polar night. */
  sunUpAtNoon: boolean;
}

const recorded: Record<string, Reference> = mode ? {} : JSON.parse(readFileSync(FIXTURE, 'utf8'));

function localNoon(date: string, lon: number, zone: string): Date {
  const nearNoon = new Date(Date.parse(`${date}T12:00:00Z`) - (lon / 15) * 3_600_000);
  return new Date(startOfZonedDay(nearNoon, zone).getTime() + 12 * 3_600_000);
}

async function askApi(lat: number, lon: number, date: string, zone: string): Promise<Reference> {
  // The API needs the UTC offset so that `date` means the local date.
  const name = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
    .formatToParts(localNoon(date, lon, zone)).find((part) => part.type === 'timeZoneName')!.value;
  const offset = name.replace('GMT', '') || '+00:00';
  const url = `https://api.met.no/weatherapi/sunrise/3.0/sun?lat=${lat}&lon=${lon}&date=${date}&offset=${encodeURIComponent(offset)}`;
  const response = await fetch(url, { headers: { 'User-Agent': 'skyline-sun-tests' } });
  assert.ok(response.ok, `Sunrise API returned HTTP ${response.status}`);
  const { properties } = await response.json();
  return {
    sunrise: properties.sunrise.time,
    sunset: properties.sunset.time,
    sunUpAtNoon: properties.solarnoon.visible,
  };
}

/** The sun crosses the horizon at a shallow angle near the poles, so small errors take longer there. */
function toleranceMinutes(lat: number): number {
  return Math.abs(lat) < 60 ? 2 : 10;
}

for (const { name, lat, lon, zone } of PLACES) {
  test(`${name}: sunrise and sunset match MET Norway`, async (t) => {
    for (const date of DATES) {
      await t.test(date, async () => {
        const key = `${name} ${date}`;
        const expected = mode ? await askApi(lat, lon, date, zone) : recorded[key];
        assert.ok(expected, `No recorded answer for ${key}`);
        if (mode === 'record') recorded[key] = expected;
        const actual = getSunTimes(localNoon(date, lon, zone), lat, lon);

        if (!expected.sunrise && !expected.sunset) {
          const hours = (actual.sunset.getTime() - actual.sunrise.getTime()) / 3_600_000;
          assert.equal(hours, expected.sunUpAtNoon ? 24 : 0, 'polar day or night');
          return;
        }
        for (const event of ['sunrise', 'sunset'] as const) {
          // A day can have only one of the two at the edge of polar day or night.
          if (!expected[event]) continue;
          const off = (actual[event].getTime() - Date.parse(expected[event])) / 60_000;
          assert.ok(Math.abs(off) <= toleranceMinutes(lat),
            `${event}: ${actual[event].toISOString()} is ${off.toFixed(1)} min from ${expected[event]}`);
        }
      });
    }
  });
}

test.after(() => {
  if (mode === 'record') writeFileSync(FIXTURE, `${JSON.stringify(recorded, null, 2)}\n`);
});
