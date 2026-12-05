# Forecast providers

Auto selects a regional source in Switzerland, Italy, and the United States before considering whether an OpenWeather API key is saved. These are practical defaults for Skyline's current conditions, hourly view, and extended daily forecast; they are not a ranking based on a historical accuracy benchmark. Model grid size and update frequency do not guarantee a more accurate reading for an individual town.

| Region | Auto primary | Why this source |
| --- | --- | --- |
| Switzerland | [MeteoSwiss ICON-CH1 / ICON-CH2](https://github.com/open-meteo/open-meteo/blob/main/Sources/App/MeteoSwiss/MeteoSwissDomain.swift), via Open-Meteo | The seamless series uses the finer, shorter-range CH1 forecast first, with CH2 extending regional coverage to about five days from the model run. |
| Italy | [ItaliaMeteo / ARPAE ICON-2I](https://www.agenziaitaliameteo.it/), via [Open-Meteo](https://github.com/open-meteo/open-meteo/blob/main/Sources/App/ItaliaMeteoArpae/ItaliaMeteoArpaeDomain.swift) | The Italian regional model provides roughly 2 km resolution and forecasts out to 72 hours from the model run. The older ARPAE COSMO API is retired. The replacement was tested for Alba and Palermo. |
| United States | [National Weather Service](https://www.weather.gov/documentation/services-web-api) | Local NWS offices publish point/hourly forecasts at roughly 2.5 km resolution. Where NWS point forecasts are unavailable, Skyline uses Open-Meteo. NWS current conditions in Skyline use its first hourly forecast, not a station reading. |

For these three countries, Auto also requests **Open-Meteo Best Match** for missing hours and dates, up to **16 days total** when available. The local source supplies current conditions and takes priority for overlapping forecast periods. If it is unavailable, Open-Meteo supplies the forecast. OpenWeather, when configured, is lower priority and any explicitly selected provider still takes precedence over Auto. Missing precipitation probabilities can be filled from lower-priority data without replacing the primary temperatures. The app doesn't add daily entries beyond what a provider supplies. Other countries' Auto choices have not changed.

## Additional keyless providers in Settings

The following models are available under **Settings → Advanced → Weather provider** through the Open-Meteo point forecast API. They are manual choices, not new Auto rules. When the selected model does not cover the location or forecast horizon, Open-Meteo Best Match fills the gaps. A footer below the forecast credits the data sources that contributed to it.

| Region | Model |
| --- | --- |
| France | [Météo-France](https://meteo.data.gouv.fr/) AROME (`meteofrance_arome_france_hd`), tested in Paris |
| Germany | [DWD](https://www.dwd.de/EN/ourservices/opendata/opendata.html) ICON-D2 (`icon_d2`), tested in Berlin |
| UK | [Met Office](https://datahub.metoffice.gov.uk/) UKV / global seamless (`ukmo_seamless`), tested in London |
| Canada | [Environment and Climate Change Canada](https://eccc-msc.github.io/open-data/msc-data/nwp_hrdps/readme_hrdps-datamart_en/) GEM seamless / 2.5 km HRDPS (`gem_seamless`), tested in Toronto |
| Japan | [Japan Meteorological Agency](https://www.jma.go.jp/bosai/forecast/) MSM / GSM seamless (`jma_seamless`), tested in Tokyo |
| Nordics | [MET Norway](https://api.met.no/weatherapi/locationforecast/2.0/documentation) Nordic forecast (`metno_nordic`), tested in Oslo |
| United States | [NOAA HRRR](https://rapidrefresh.noaa.gov/hrrr/) (`gfs_hrrr`), tested in Boston; useful for short-range forecasts |
| Global | [ECMWF IFS](https://www.ecmwf.int/en/forecasts/datasets/open-data) (`ecmwf_ifs025`), tested in Cape Town |

## Other options worth evaluating

- **[Direct MET Norway Locationforecast](https://api.met.no/weatherapi/locationforecast/2.0/documentation)** offers global point forecasts with additional Nordic coverage. The public endpoint responded in Oslo and Cape Town. Check [identification, caching, and attribution requirements](https://api.met.no/doc/TermsOfService) before integrating it.
- **[Direct ECMWF Open Data](https://www.ecmwf.int/en/forecasts/datasets/open-data)** offers global model grids under CC BY 4.0. Ingesting the raw files is a backend task, not a drop-in point API for the static site.
- **[Australian Bureau of Meteorology](https://www.bom.gov.au/catalogue/data-feeds.shtml)** ACCESS is worth investigating; the Open-Meteo ACCESS model returned no temperatures in the Sydney spot check, so it is not a candidate to enable without further testing.
- **[WeatherAPI.com](https://www.weatherapi.com/pricing)** offers a limited free tier with a key and a three-day forecast; it is not a keyless replacement for the long-range fallback.

Open model data and free API hosting are different things. In particular, Open-Meteo's [hosted free API terms](https://open-meteo.com/en/terms) limit it to non-commercial use and impose quotas. Before expanding Auto, compare forecast errors against local observations over a representative set of stations, seasons, and lead times, and verify API access and licensing.

Run the routing and forecast-extension checks with `node --import tsx --test tests/weather-providers.test.ts`.
