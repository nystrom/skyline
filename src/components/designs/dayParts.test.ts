import assert from 'node:assert/strict';
import test from 'node:test';
import { pickPartIcon } from './weatherAdapter';

test('pickPartIcon returns undefined without hourly data', () => {
  assert.equal(pickPartIcon([]), undefined);
});

test('pickPartIcon prefers the most common condition', () => {
  assert.equal(pickPartIcon(['clear', 'clear', 'cloudy', 'partly', 'clear', 'cloudy']), 'clear');
});

test('pickPartIcon surfaces precipitation covering a third of the window', () => {
  assert.equal(pickPartIcon(['cloudy', 'cloudy', 'cloudy', 'cloudy', 'rain', 'rain']), 'rain');
  assert.equal(pickPartIcon(['cloudy', 'cloudy', 'rain', 'cloudy', 'cloudy', 'cloudy']), 'cloudy');
});

test('pickPartIcon picks the most severe precipitation type', () => {
  assert.equal(pickPartIcon(['rain', 'storm', 'cloudy']), 'storm');
});
