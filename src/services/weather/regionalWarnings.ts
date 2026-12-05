import type { WeatherWarning } from '../../types';
import { fetchWithRateLimit } from '../http';
import type { WeatherLocationInput } from './sharedTypes';

export function mapSeverityString(severityStr?: string): WeatherWarning['severity'] {
  const severity = severityStr?.toLowerCase().trim() ?? '';
  if (/extreme|red|critical|violet/.test(severity)) return 'extreme';
  if (/severe|high|orange/.test(severity)) return 'severe';
  if (/moderate/.test(severity)) return 'moderate';
  if (/minor|yellow/.test(severity)) return 'minor';
  return 'unknown';
}

type Point = [number, number];
type Polygon = Point[][];
type AlertGeometry = { type: 'Polygon'; coordinates: Polygon } | { type: 'MultiPolygon'; coordinates: Polygon[] };
type AlertFeature = { geometry?: AlertGeometry; properties?: Record<string, string | null> };

function insideRing(point: Point, ring: Point[]): boolean {
  const [x, y] = point;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[j];
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

function containsPoint(point: Point, geometry?: AlertGeometry): boolean {
  const polygons = geometry?.type === 'Polygon' ? [geometry.coordinates]
    : geometry?.type === 'MultiPolygon' ? geometry.coordinates : [];
  return polygons.some(([outer, ...holes]) => outer && insideRing(point, outer) && !holes.some((hole) => insideRing(point, hole)));
}

function bounds({ lat, lon }: WeatherLocationInput): string {
  return [lon - 0.01, lat - 0.01, lon + 0.01, lat + 0.01].map((v) => v.toFixed(4)).join(',');
}

async function alertFeatures(key: string, url: URL, location: WeatherLocationInput, signal?: AbortSignal) {
  const res = await fetchWithRateLimit(key, url.href, { signal });
  if (!res.ok) throw new Error(`${key} returned HTTP ${res.status}`);
  const data = await res.json() as { features?: AlertFeature[] };
  if (!Array.isArray(data.features)) throw new Error(`Invalid ${key} response`);
  return data.features.flatMap(({ geometry, properties }) =>
    properties && containsPoint([location.lon, location.lat], geometry) ? [properties] : []);
}

export async function fetchDwdWarnings(location: WeatherLocationInput, signal?: AbortSignal): Promise<WeatherWarning[] | null> {
  if (location.country?.toUpperCase() !== 'DE') return null;
  const url = new URL('https://maps.dwd.de/geoserver/dwd/wfs');
  url.search = new URLSearchParams({ service: 'WFS', version: '2.0.0', request: 'GetFeature',
    typeNames: 'dwd:Warnungen_Gemeinden_vereinigt', outputFormat: 'application/json', srsName: 'CRS:84', bbox: `${bounds(location)},CRS:84` }).toString();
  const features = await alertFeatures('dwd_alerts', url, location, signal);
  return features.filter((p) => p.STATUS === 'Actual' && p.MSGTYPE !== 'Cancel').map((p) => ({
    sender: 'Deutscher Wetterdienst', event: p.HEADLINE || p.EVENT || 'DWD warning',
    description: [p.DESCRIPTION, p.INSTRUCTION].filter(Boolean).join('\n\n'),
    starts: new Date(p.ONSET || p.EFFECTIVE || ''), ends: new Date(p.EXPIRES || ''),
    severity: mapSeverityString(p.SEVERITY ?? undefined),
  }));
}

export async function fetchCanadaWarnings(location: WeatherLocationInput, signal?: AbortSignal): Promise<WeatherWarning[] | null> {
  if (location.country?.toUpperCase() !== 'CA') return null;
  const url = new URL('https://api.weather.gc.ca/collections/weather-alerts/items');
  url.search = new URLSearchParams({ f: 'json', bbox: bounds(location), limit: '100' }).toString();
  const features = await alertFeatures('eccc_alerts', url, location, signal);
  return features.filter((p) => !/ended|cancel/.test(p.status_en ?? '')).map((p) => ({
    sender: 'Environment and Climate Change Canada', event: p.alert_name_en || 'Weather alert',
    description: p.alert_text_en || '', starts: new Date(p.validity_datetime || p.publication_datetime || ''),
    ends: new Date(p.event_end_datetime || p.expiration_datetime || ''),
    severity: mapSeverityString(p.risk_colour_en ?? undefined),
  }));
}

export async function fetchIrishWarnings(location: WeatherLocationInput, signal?: AbortSignal): Promise<WeatherWarning[] | null> {
  if (location.country?.toUpperCase() !== 'IE') return null;
  const response = await fetchWithRateLimit('met_eireann_alerts', 'https://www.met.ie/warningsxml/rss.xml', { signal });
  if (!response.ok) throw new Error(`Met Éireann alerts returned HTTP ${response.status}`);
  const parse = (xml: string) => new DOMParser().parseFromString(xml, 'text/xml');
  const rss = parse(await response.text());
  if (rss.documentElement.localName !== 'rss') throw new Error('Invalid Met Éireann RSS feed');
  // Marine-only notices do not apply to inland forecast locations. CAP items
  // contain the area and validity period, unlike the RSS title and summary.
  const links = new Set<string>();
  for (const item of rss.querySelectorAll('channel > item')) {
    const title = item.querySelector('title')?.textContent ?? '';
    const link = item.querySelector('link')?.textContent?.trim() ?? '';
    if (!/Small Craft|Gale Warning|Marine Warning/i.test(title) && /^https:\/\/cap\.met\.ie\/[\w.-]+\.xml$/.test(link)) links.add(link);
  }
  const point: Point = [location.lon, location.lat];
  const locationTerms = location.label.split(',').slice(0, -1).map((part) => part.trim().toLowerCase());
  locationTerms.push(location.label.split(',')[0].trim().toLowerCase());
  const warnings = await Promise.all([...links].map(async (link) => {
    const rs = await fetchWithRateLimit('met_eireann_alerts', link, { signal });
    if (!rs.ok) throw new Error(`Met Éireann CAP returned HTTP ${rs.status}`);
    const doc = parse(await rs.text());
    if (doc.documentElement.localName !== 'alert') throw new Error('Invalid Met Éireann CAP item');
    const value = (node: Element, name: string) => node.getElementsByTagNameNS('*', name)[0]?.textContent?.trim() ?? '';
    const root = doc.documentElement;
    if (value(root, 'status') !== 'Actual' || value(root, 'msgType') === 'Cancel') return null;
    const infos = Array.from(root.getElementsByTagNameNS('*', 'info'));
    const info = infos.find((node) => value(node, 'language').startsWith('en')) ?? infos[0];
    if (!info) return null;
    const areas = Array.from(info.getElementsByTagNameNS('*', 'area'));
    if (!areas.some((area) => {
      const polygons = Array.from(area.getElementsByTagNameNS('*', 'polygon'));
      if (polygons.length) return polygons.some((polygon) => {
        const ring: Point[] = (polygon.textContent ?? '').trim().split(/\s+/).map((pair) => {
          const [lat, lon] = pair.split(',').map(Number);
          return [lon, lat];
        });
        return ring.length >= 3 && insideRing(point, ring);
      });
      const description = value(area, 'areaDesc').toLowerCase();
      return /^(all of )?(the (republic of )?)?ireland$/.test(description) ||
        locationTerms.some((term) => term.length > 2 && description.includes(term));
    })) return null;
    return {
      sender: 'Met Éireann', event: value(info, 'headline') || value(info, 'event') || 'Weather warning',
      description: value(info, 'description').replace(/<[^>]*>/g, ' ').trim(),
      starts: new Date(value(info, 'onset') || value(info, 'effective')), ends: new Date(value(info, 'expires')),
      severity: mapSeverityString(value(info, 'severity')),
    };
  }));
  return warnings.filter((warning) => warning !== null);
}

export async function fetchPortugalWarnings(location: WeatherLocationInput, signal?: AbortSignal): Promise<WeatherWarning[] | null> {
  if (location.country?.trim().toUpperCase() !== 'PT') return null;
  const base = 'https://api.ipma.pt/open-data';
  const get = async (path: string) => {
    const response = await fetchWithRateLimit('ipma_alerts', `${base}/${path}`, { signal });
    if (!response.ok) throw new Error(`IPMA returned HTTP ${response.status}`);
    return response.json();
  };
  const normalize = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
    .replace(/\s+(district|region)$/, '').trim().replace(/^lisbon$/, 'lisboa');
  const city = normalize(location.label.split(',')[0]);
  const district = normalize(location.state ?? location.label.split(',')[1] ?? '');
  const areas = (await get('distrits-islands.json')).data as Array<{ local: string; idAreaAviso: string; idDistrito: number }>;
  if (!Array.isArray(areas)) throw new Error('Invalid IPMA area list');
  const match = areas.find(({ local }) => normalize(local) === city) ??
    areas.find(({ local, idDistrito }) => idDistrito <= 18 && normalize(local) === district);
  if (!match) throw new Error('No IPMA warning district for this location');
  const warnings = await get('forecast/warnings/warnings_www.json') as Array<{
    idAreaAviso: string; awarenessLevelID: string; awarenessTypeName: string;
    startTime: string; endTime: string; text: string;
  }>;
  if (!Array.isArray(warnings)) throw new Error('Invalid IPMA warning list');
  const date = (text: string) => new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(text) ? text : `${text}Z`);
  return warnings.filter((w) => w.idAreaAviso === match.idAreaAviso && w.awarenessLevelID !== 'green').map((w) => ({
    sender: 'IPMA', event: w.awarenessTypeName, description: w.text,
    starts: date(w.startTime), ends: date(w.endTime), severity: mapSeverityString(w.awarenessLevelID),
  }));
}
