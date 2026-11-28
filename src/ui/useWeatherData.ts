import { useSyncExternalStore } from 'react';
import type { WeatherDataLayer } from '../data/weatherDataLayer';

export function useWeatherData(dataLayer: WeatherDataLayer) {
  return useSyncExternalStore(dataLayer.subscribe, dataLayer.getSnapshot, dataLayer.getSnapshot);
}
