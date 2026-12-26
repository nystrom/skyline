# Forecast providers

Auto starts with the country-level forecast defaults below before considering whether an OpenWeather API key is saved. These are practical defaults for Skyline's current conditions, hourly view, and extended daily forecast; they are not a ranking based on a historical accuracy benchmark. Model grid size and update frequency do not guarantee a more accurate reading for an individual town.

| Region | Auto primary | Why this source |
| --- | --- | --- |
| Switzerland | [MeteoSwiss ICON-CH1 / ICON-CH2](https://github.com/open-meteo/open-meteo/blob/main/Sources/App/MeteoSwiss/MeteoSwissDomain.swift), via Open-Meteo | The seamless series uses the finer, shorter-range CH1 forecast first, with CH2 extending regional coverage to about five days from the model run. |
| Italy | [ItaliaMeteo / ARPAE ICON-2I](https://www.agenziaitaliameteo.it/), via [Open-Meteo](https://github.com/open-meteo/open-meteo/blob/main/Sources/App/ItaliaMeteoArpae/ItaliaMeteoArpaeDomain.swift) | The Italian regional model provides roughly 2 km resolution and forecasts out to 72 hours from the model run. The older ARPAE COSMO API is retired. The replacement was tested for Alba and Palermo. |
| United States | [National Weather Service](https://www.weather.gov/documentation/services-web-api) | Local NWS offices publish point/hourly forecasts at roughly 2.5 km resolution. Where NWS point forecasts are unavailable, Skyline uses Open-Meteo. NWS current conditions in Skyline use its first hourly forecast, not a station reading. |
| United Kingdom | [Met Office UKV / global seamless](https://datahub.metoffice.gov.uk/) | Uses the high-resolution UK model first where available, then the Met Office global model. Tested London and Belfast. |
| Ireland | [Met Éireann HARMONIE](https://data.gov.ie/dataset/met-eireann-forecast-api) | The national hourly XML feed worked directly in the browser. Skyline uses its regional HARMONIE hours, not the later, coarser ECMWF intervals, so the global fallback can fill in the rest. Tested Dublin and Galway. |
| France | [Météo-France AROME HD](https://meteo.data.gouv.fr/) | High-resolution regional model, verified in Paris and Ajaccio. |
| Germany | [DWD ICON-D2](https://www.dwd.de/EN/ourservices/nwp_forecast_data/nwp_forecast_data.html) | Germany's high-resolution short-range model. Tested Berlin. |
| Canada | [ECCC GEM seamless](https://eccc-msc.github.io/open-data/msc-data/nwp_hrdps/readme_hrdps-datamart_en/) | Includes the 2.5 km HRDPS where available, with Canadian regional and global forecast coverage. Tested Toronto and Vancouver. |
| Austria | [GeoSphere Austria C-LAEF](https://data.hub.geosphere.at/) | High-resolution Alpine ensemble and the operational replacement for the retired AROME Austria feed. Tested Vienna and Innsbruck. |
| Spain | [DWD ICON-EU](https://www.dwd.de/EN/ourservices/nwp_forecast_data/nwp_forecast_data.html) | Keyless hourly forecasts for Madrid and the Canaries. AEMET's public forecast XML had no cross-origin access and its developer API requires a key. |
| Portugal | [DWD ICON-EU](https://www.dwd.de/EN/ourservices/nwp_forecast_data/nwp_forecast_data.html) | Keyless hourly forecasts for Lisbon and Madeira. [IPMA's public city API](https://api.ipma.pt/) is daily-only; the Azores fall outside ICON-EU coverage in live checks and use Open-Meteo Best Match. |
| Netherlands | [KNMI HARMONIE-AROME](https://dataplatform.knmi.nl/dataset/harmonie-arome-cy43-p1-1-0) | Uses the Dutch high-resolution domain, rather than the larger European grid. Tested Amsterdam. |


For these countries, Auto also requests **Open-Meteo Best Match** for missing hours and dates, up to **16 days total** when available. The regional source takes priority for overlapping forecast periods. If its first forecast hour is still ahead, Skyline can use the fallback for current conditions. If it is unavailable, Open-Meteo supplies the forecast. OpenWeather, when configured, is lower priority and any explicitly selected provider still takes precedence over Auto. Missing precipitation probabilities can be filled from lower-priority data without replacing the primary temperatures. The app doesn't add daily entries beyond what a provider supplies. Other countries keep the same OpenWeather / Open-Meteo default.

## Last-resort fallback

Most keyless sources above are served by Open-Meteo, so an Open-Meteo outage or its daily request limit takes them all out together. When every provider in the chain fails, Skyline asks [MET Norway Locationforecast](https://api.met.no/weatherapi/locationforecast/2.0/documentation) directly (global, keyless, [CC BY 4.0](https://api.met.no/doc/License)). It gives hourly steps for about two and a half days, then six-hourly steps to about nine days. It returns no time zone: Skyline uses the device's zone for nearby places and a longitude-based offset for distant ones. It can also be selected in Settings. Sunrise and sunset are calculated on the device for every provider with the NOAA solar equations, and tested against MET Norway's Sunrise API (`npm run test:sun`).

## Past hours

Today's earlier hours show measurements where a nearby station has them: National Weather Service stations in the US, and airport weather reports (METAR) from the [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/ASOS/) elsewhere, using a station within 75 km. They replace forecast values. Without a reading, the forecast provider's figure for that hour is used; with neither, the row shows "—". Canada needs the province to be known, and countries the Mesonet does not list this way (such as New Zealand) get no measurements.

## Weather alerts

Alert feeds are checked independently of forecast priority. Skyline keeps active and upcoming warnings from every applicable feed it can read, including a fallback feed when the primary feed is empty or unavailable. Sources include NWS (US), [DWD](https://maps.dwd.de/geoserver/dwd/wfs) (Germany), [ECCC](https://api.weather.gc.ca/collections/weather-alerts) (Canada), [Met Éireann](https://www.met.ie/warningsxml/rss.xml) (Ireland), [IPMA](https://api.ipma.pt/) (Portugal, when the warning district is known), OpenWeather One Call (when configured), and Meteoalarm where its feed permits browser access. Open-Meteo's point forecast API does not supply official warnings; selecting an Open-Meteo-hosted model does not replace the location's official alert feed. If coverage is unavailable or incomplete, Skyline reports that and links to official alerts where possible.

## Additional keyless providers in Settings

The following models are available under **Settings → Advanced → Weather provider** through the Open-Meteo point forecast API. Providers remain available as explicit choices even where Auto already selects them. When the selected model does not cover the location or forecast horizon, Open-Meteo Best Match fills the gaps. A footer below the forecast credits the data sources that contributed to it.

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

- **[Direct ECMWF Open Data](https://www.ecmwf.int/en/forecasts/datasets/open-data)** offers global model grids under CC BY 4.0. Ingesting the raw files is a backend task, not a drop-in point API for the static site.
- **[Australian Bureau of Meteorology](https://www.bom.gov.au/catalogue/data-feeds.shtml)** ACCESS is worth investigating; the Open-Meteo ACCESS model returned no temperatures in the Sydney spot check, so it is not a candidate to enable without further testing.
- **[WeatherAPI.com](https://www.weatherapi.com/pricing)** offers a limited free tier with a key and a three-day forecast; it is not a keyless replacement for the long-range fallback.

Open model data and free API hosting are different things. In particular, Open-Meteo's [hosted free API terms](https://open-meteo.com/en/terms) limit it to non-commercial use and impose quotas. Before expanding Auto, compare forecast errors against local observations over a representative set of stations, seasons, and lead times, and verify API access and licensing.

Run the routing and forecast-extension checks with `node --import tsx --test tests/weather-providers.test.ts`.
