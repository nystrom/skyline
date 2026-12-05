/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { WeatherProviderAdapter } from '../providerTypes';
import type { ProviderFetchContext, WeatherLocationInput } from '../sharedTypes';
import { fetchOpenMeteoForecast, fetchOpenMeteoRawBundle, openMeteoForecastUrl } from '../openMeteoShared';

function options({ lat, lon }: WeatherLocationInput, { signal }: ProviderFetchContext) {
  return {
    rateLimitKey: 'italia_meteo',
    primaryUrls: [openMeteoForecastUrl(lat, lon, 'italia_meteo_arpae_icon_2i')],
    errorLabel: 'ItaliaMeteo / ARPAE',
    signal,
  };
}

export const italiaMeteoAdapter: WeatherProviderAdapter = {
  id: 'italiameteo',
  fetchRaw: (location, ctx) => fetchOpenMeteoRawBundle(location, options(location, ctx)),
  fetch: (location, ctx) => fetchOpenMeteoForecast(location, options(location, ctx)),
};
