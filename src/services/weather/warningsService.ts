/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { UserSettings, WeatherAlertStatus, WeatherWarning } from '../../types';
import { fetchWithRateLimit } from '../http';
import { fetchCanadaWarnings, fetchDwdWarnings, fetchIrishWarnings, fetchPortugalWarnings, mapSeverityString } from './regionalWarnings';
import type { WeatherLocationInput } from './sharedTypes';

// A whitelist of European countries that Meteoalarm supports.
// Checking this avoids making useless requests for regions outside of Europe.
const EUROPEAN_COUNTRIES = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU',
  'IS', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'MD', 'ME', 'NL', 'MK', 'NO', 'PL',
  'PT', 'RO', 'RS', 'SK', 'SI', 'ES', 'SE', 'CH', 'GB', 'UK'
]);

export function officialAlertsUrl(country: string | undefined): string | undefined {
  const code = country?.toUpperCase() ?? '';
  if (code === 'CH') return 'https://www.meteoswiss.admin.ch/weather/hazards.html';
  if (code === 'US') return 'https://www.weather.gov/alerts';
  if (code === 'DE') return 'https://www.dwd.de/DE/wetter/warnungen/warnungen_node.html';
  if (code === 'CA') return 'https://weather.gc.ca/warnings/index_e.html';
  if (code === 'IE') return 'https://www.met.ie/warnings';
  if (code === 'GB' || code === 'UK') return 'https://www.metoffice.gov.uk/weather/warnings-and-advice/uk-warnings';
  if (code === 'PT') return 'https://www.ipma.pt/en/otempo/prev-sam/';
  if (code === 'ES') return 'https://www.aemet.es/en/eltiempo/prediccion/avisos';
  return EUROPEAN_COUNTRIES.has(code) ? 'https://www.meteoalarm.org/en/live/' : undefined;
}

/**
 * Fetch active weather alerts from the US National Weather Service (NWS).
 */
export async function fetchNWSWarnings(
  location: WeatherLocationInput,
  signal?: AbortSignal
): Promise<WeatherWarning[] | null> {
  const { lat, lon, country } = location;
  // NWS is only authoritative for the US.
  if (country && country.toUpperCase() !== 'US') {
    return null;
  }

  const url = `https://api.weather.gov/alerts/active?point=${lat.toFixed(4)},${lon.toFixed(4)}`;
  const headers = {
    Accept: 'application/geo+json',
    'User-Agent': 'SkylineWeatherDashboard/1.0',
  };

  const res = await fetchWithRateLimit('nws_alerts', url, { headers, signal });
  if (!res.ok) throw new Error('NWS alerts returned HTTP ' + res.status);

  const data = await res.json();
  if (!Array.isArray(data.features)) throw new Error('Invalid NWS alerts response');
  const features = data.features as Array<{ properties: Record<string, unknown> }>;

  return features.map((f) => {
    const p = f.properties;
    const onset = (p.onset as string) || (p.effective as string) || '';
    const expires = (p.ends as string) || (p.expires as string) || '';
    return {
      sender: (p.senderName as string) || 'NWS',
      event: (p.event as string) || 'Weather Alert',
      description: (p.description as string) || (p.headline as string) || '',
      starts: onset ? new Date(onset) : new Date(),
      ends: expires ? new Date(expires) : new Date(Date.now() + 24 * 3600 * 1000),
      severity: mapSeverityString(p.severity as string),
    };
  });
}

/**
 * Fetch active weather alerts from OpenWeather One Call 3.0 API if key is available.
 */
export async function fetchOpenWeatherWarnings(
  location: WeatherLocationInput,
  apiKey: string,
  signal?: AbortSignal
): Promise<WeatherWarning[] | null> {
  if (!apiKey || apiKey.trim() === '') {
    return null;
  }

  const { lat, lon } = location;
  const cleanKey = apiKey.trim();
  // One Call 3.0 supports the alerts block natively
  const url = `https://api.openweathermap.org/data/3.0/onecall?lat=${lat}&lon=${lon}&exclude=current,minutely,hourly,daily&appid=${cleanKey}`;

  const res = await fetchWithRateLimit('openweather_alerts', url, { signal });
  if (!res.ok) throw new Error('OpenWeather alerts returned HTTP ' + res.status);

  const data = await res.json();
  const alerts = (data.alerts as Array<{
    sender_name?: string;
    event?: string;
    description?: string;
    start?: number;
    end?: number;
  }>) || [];

  return alerts.map((a) => ({
    sender: a.sender_name || 'OpenWeatherMap',
    event: a.event || 'Weather Warning',
    description: a.description || '',
    starts: a.start ? new Date(a.start * 1000) : new Date(),
    ends: a.end ? new Date(a.end * 1000) : new Date(Date.now() + 24 * 3600 * 1000),
    severity: 'unknown',
  }));
}

/**
 * Fetch active weather alerts from Meteoalarm via country-specific Atom feeds.
 * Parses XML using the browser's DOMParser and filters for location.
 */
export async function fetchMeteoalarmWarnings(
  location: WeatherLocationInput,
  signal?: AbortSignal
): Promise<WeatherWarning[] | null> {
  const country = location.country ? location.country.toUpperCase() : '';
  if (!country || !EUROPEAN_COUNTRIES.has(country)) {
    return null;
  }

  const countryName = new Intl.DisplayNames(['en'], { type: 'region' });
  const slug = ({ CZ: 'czech-republic', GB: 'united-kingdom', UK: 'united-kingdom', MK: 'north-macedonia' }[country]
    ?? countryName.of(country) ?? '').toLowerCase().replaceAll(' ', '-');
  const url = `https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-${slug}`;
  const res = await fetchWithRateLimit('meteoalarm_alerts', url, { signal });
  if (!res.ok) throw new Error('Meteoalarm alerts returned HTTP ' + res.status);

  const text = await res.text();
  // Using native browser DOMParser to convert XML string into an XML Document object.
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(text, 'text/xml');
  if (xmlDoc.documentElement.localName !== 'feed') throw new Error('Invalid Meteoalarm feed');
  const entries = xmlDoc.getElementsByTagName('entry');
  const warnings: WeatherWarning[] = [];

  const cityResolved = location.label.split(',')[0].trim().toLowerCase();

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const title = entry.getElementsByTagName('title')[0]?.textContent || '';
    const summary = entry.getElementsByTagName('summary')[0]?.textContent || '';
    // Support namespace query elements to read official CAP fields embedded in the feed entries.
    const capEvent =
      entry.getElementsByTagNameNS('*', 'event')[0]?.textContent ||
      entry.getElementsByTagName('cap:event')[0]?.textContent ||
      '';
    const capSeverity =
      entry.getElementsByTagNameNS('*', 'severity')[0]?.textContent ||
      entry.getElementsByTagName('cap:severity')[0]?.textContent ||
      '';
    const capAreaDesc =
      entry.getElementsByTagNameNS('*', 'areaDesc')[0]?.textContent ||
      entry.getElementsByTagName('cap:areaDesc')[0]?.textContent ||
      '';
    const capOnset =
      entry.getElementsByTagNameNS('*', 'onset')[0]?.textContent ||
      entry.getElementsByTagName('cap:onset')[0]?.textContent ||
      '';
    const capExpires =
      entry.getElementsByTagNameNS('*', 'expires')[0]?.textContent ||
      entry.getElementsByTagName('cap:expires')[0]?.textContent ||
      '';

    // Perform a localized check: alerts targeting the user's specific city.
    const isRelevant =
      title.toLowerCase().includes(cityResolved) ||
      summary.toLowerCase().includes(cityResolved) ||
      capAreaDesc.toLowerCase().includes(cityResolved);

    if (isRelevant) {
      warnings.push({
        sender: 'Meteoalarm',
        event: capEvent || title || 'Weather Warning',
        description: summary || title || '',
        starts: capOnset ? new Date(capOnset) : new Date(),
        ends: capExpires ? new Date(capExpires) : new Date(Date.now() + 24 * 3600 * 1000),
        severity: mapSeverityString(capSeverity),
      });
    }
  }

  return warnings;
}

/**
 * Fetch and consolidate alerts from all supported warning sources concurrently.
 */
export async function fetchAllWarnings(
  location: WeatherLocationInput,
  settings: UserSettings,
  signal?: AbortSignal
): Promise<{ warnings: WeatherWarning[]; status: WeatherAlertStatus }> {
  const results = await Promise.allSettled([
    fetchNWSWarnings(location, signal),
    fetchOpenWeatherWarnings(location, settings.apiKey, signal),
    fetchMeteoalarmWarnings(location, signal),
    fetchDwdWarnings(location, signal),
    fetchCanadaWarnings(location, signal),
    fetchIrishWarnings(location, signal),
    fetchPortugalWarnings(location, signal),
  ]);
  const available = results.filter((r) => r.status === 'fulfilled' && r.value !== null);
  const unavailable = results.some((r) => r.status === 'rejected');
  const status = available.length === 0 ? 'unavailable' : unavailable ? 'partial' : 'available';
  const seen = new Set<string>();
  const now = Date.now();
  const warnings = results.flatMap((r) => r.status === 'fulfilled' ? r.value ?? [] : []).filter((w) => {
    const key = `${w.sender}:${w.event}:${w.starts.getTime()}:${w.ends.getTime()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return Number.isFinite(w.starts.getTime()) && w.ends.getTime() > now && w.ends > w.starts;
  });
  return { warnings, status };
}
