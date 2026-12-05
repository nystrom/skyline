import type { ForecastProvider } from '../../types';

interface ProviderInfo {
  label: string;
  href: string;
  model?: string;
  viaOpenMeteo?: boolean;
}

export const providerCatalog: Record<ForecastProvider, ProviderInfo> = {
  meteoswiss: { label: 'MeteoSwiss (Switzerland)', href: 'https://www.meteoswiss.admin.ch/', viaOpenMeteo: true },
  italiameteo: { label: 'ItaliaMeteo / ARPAE (Italy)', href: 'https://www.agenziaitaliameteo.it/', viaOpenMeteo: true },
  nws: { label: 'National Weather Service (US)', href: 'https://www.weather.gov/' },
  meteofrance: { label: 'Météo-France AROME (France)', href: 'https://meteo.data.gouv.fr/', model: 'meteofrance_arome_france_hd' },
  dwd: { label: 'DWD ICON-D2 (Germany)', href: 'https://www.dwd.de/EN/ourservices/opendata/opendata.html', model: 'icon_d2' },
  ukmetoffice: { label: 'Met Office (UK)', href: 'https://datahub.metoffice.gov.uk/', model: 'ukmo_seamless' },
  eccc: { label: 'ECCC GEM (Canada)', href: 'https://eccc-msc.github.io/open-data/', model: 'gem_seamless' },
  jma: { label: 'JMA (Japan)', href: 'https://www.jma.go.jp/bosai/forecast/', model: 'jma_seamless' },
  metnorway: { label: 'MET Norway (Nordics)', href: 'https://api.met.no/weatherapi/locationforecast/2.0/documentation', model: 'metno_nordic' },
  noaahrrr: { label: 'NOAA HRRR (US, short range)', href: 'https://rapidrefresh.noaa.gov/hrrr/', model: 'gfs_hrrr' },
  ecmwf: { label: 'ECMWF IFS (global)', href: 'https://www.ecmwf.int/en/forecasts/datasets/open-data', model: 'ecmwf_ifs025' },
  arpae: { label: 'Open-Meteo', href: 'https://open-meteo.com/' },
  openweather: { label: 'OpenWeather', href: 'https://openweathermap.org/' },
};

export const forecastProviderIds = Object.keys(providerCatalog) as ForecastProvider[];
