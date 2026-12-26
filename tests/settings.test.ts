import assert from 'node:assert/strict';
import test from 'node:test';
import { createWeatherDataLayer } from '../src/data/weatherDataLayer';

function setup(initial: Record<string, string>) {
  const values = new Map(Object.entries(initial));
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  const layer = () => createWeatherDataLayer({ storage, geolocation: { getCurrentPosition() {} } });
  return { layer };
}

test('the combined sun and moon setting honours the two older ones', () => {
  const shown = (sun?: string, moon?: string) => setup({
    ...(sun && { sky_timeline_show_sunrise_sunset: sun }),
    ...(moon && { sky_timeline_show_moonrise_moonset: moon }),
  }).layer().getSnapshot().settings.showSunMoonTimes;

  assert.equal(shown(), true);
  assert.equal(shown('false'), true);
  assert.equal(shown(undefined, 'false'), true);
  assert.equal(shown('false', 'false'), false);
});

test('a saved choice wins over the older settings', () => {
  const { layer } = setup({ sky_timeline_show_sunrise_sunset: 'false', sky_timeline_show_moonrise_moonset: 'false' });
  layer().updateSettings({ showSunMoonTimes: true });
  assert.equal(layer().getSnapshot().settings.showSunMoonTimes, true);
});
