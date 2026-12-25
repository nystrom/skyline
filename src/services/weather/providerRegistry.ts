/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ConcreteWeatherProvider } from './providerTypes';
import type { WeatherProviderAdapter } from './providerTypes';
import { forecastProviderIds, providerCatalog } from './providerCatalog';
import { fetchOpenMeteoForecast, fetchOpenMeteoRawBundle, openMeteoForecastUrl } from './openMeteoShared';
import { italiaMeteoAdapter } from './providers/italiaMeteo';
import { metEireannAdapter } from './providers/metEireann';
import { metNorwayAdapter } from './providers/metNorway';
import { meteoSwissAdapter } from './providers/meteoSwiss';
import { nwsAdapter } from './providers/nws';
import { openMeteoGlobalAdapter } from './providers/openMeteoGlobal';
import { openWeatherAdapter } from './providers/openWeather';

const registry = new Map<ConcreteWeatherProvider, WeatherProviderAdapter>([
  ['openweather', openWeatherAdapter],
  ['meteoswiss', meteoSwissAdapter],
  ['italiameteo', italiaMeteoAdapter],
  ['nws', nwsAdapter],
  ['meteireann', metEireannAdapter],
  ['yr', metNorwayAdapter],
  ['arpae', openMeteoGlobalAdapter],
]);

for (const id of forecastProviderIds) {
  const { model, label } = providerCatalog[id];
  if (!model) continue;
  const options = (lat: number, lon: number, signal?: AbortSignal) => ({
    rateLimitKey: 'open_meteo_regional', primaryUrls: [openMeteoForecastUrl(lat, lon, model)], errorLabel: label, signal,
  });
  registry.set(id, {
    id,
    fetchRaw: (location, { signal }) => fetchOpenMeteoRawBundle(location, options(location.lat, location.lon, signal)),
    fetch: (location, { signal }) => fetchOpenMeteoForecast(location, options(location.lat, location.lon, signal)),
  });
}

export function getWeatherProvider(id: ConcreteWeatherProvider): WeatherProviderAdapter {
  const adapter = registry.get(id);
  if (!adapter) throw new Error(`Unknown weather provider: ${id}`);
  return adapter;
}
