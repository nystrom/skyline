/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useRef, useState } from 'react';
import { Check, Crosshair, MapPin, Search, Trash2, X } from 'lucide-react';
import type { SavedLocation } from '../types';
import type { GeocodedLocation, SearchResult } from '../services/geocoding/types';
import { isCoordinateQuery } from '../services/geocoding/geocodingService';
import { geocodedToSaved, formatLocationLabel } from '../utils/savedLocation';
import type { WeatherDataLayer } from '../data/weatherDataLayer';
import { useWeatherData } from '../ui/useWeatherData';
import { SkyDialog } from './SkyDialog';

interface Props {
  dataLayer: WeatherDataLayer;
  onClose: () => void;
}

export function LocationsScreen({ dataLayer, onClose }: Props) {
  const { settings, savedLocations } = useWeatherData(dataLayer);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState<{ query: string; apiKey: string; result: SearchResult } | null>(null);
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [action, setAction] = useState<'gps' | 'coordinates' | null>(null);
  const [locationError, setLocationError] = useState<string | null>(null);
  const actionRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const query = searchInput.trim();
  const coordinates = isCoordinateQuery(query);
  const suggest = query.length >= 2 && !coordinates;
  const { apiKey } = settings;
  const result = search?.query === query && search.apiKey === apiKey ? search.result : null;
  const pending = suggest && !result;
  const rank = (place: GeocodedLocation) => {
    const lower = place.name.toLowerCase();
    return lower === query.toLowerCase() ? 0 : lower.startsWith(query.toLowerCase()) ? 1 : 2;
  };
  const results = result?.ok ? [...result.results].sort((a, b) => rank(a) - rank(b)) : [];

  useEffect(() => {
    if (!suggest) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(async () => {
      const result = await dataLayer.searchLocations(query, controller.signal);
      if (!controller.signal.aborted) setSearch({ query, apiKey, result });
    }, 300);
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [dataLayer, query, suggest, apiKey, searchAttempt]);

  useEffect(() => () => actionRef.current?.abort(), []);

  const select = (location: SavedLocation) => {
    actionRef.current?.abort();
    dataLayer.selectLocation(location);
    onClose();
  };

  const runAction = async (kind: 'gps' | 'coordinates') => {
    actionRef.current?.abort();
    const controller = new AbortController();
    actionRef.current = controller;
    setAction(kind);
    setLocationError(null);
    try {
      if (kind === 'gps') await dataLayer.useCurrentLocation(controller.signal);
      else await dataLayer.selectCityByName(query, controller.signal);
      if (!controller.signal.aborted) onClose();
    } catch (error) {
      if (!controller.signal.aborted) setLocationError(error instanceof Error ? error.message : 'Couldn’t find that location.');
    } finally {
      if (!controller.signal.aborted) setAction(null);
    }
  };

  const changeSearch = (value: string) => {
    if (value.trim() !== query) setSearch(null);
    setSearchInput(value);
    setLocationError(null);
  };

  return (
    <SkyDialog title="Locations" onClose={onClose} closeLabel="Close location selector" className="sky-locations">
      <form className="sky-location-search" onSubmit={(event) => {
        event.preventDefault();
        if (action) return;
        if (coordinates) void runAction('coordinates');
        else if (results[0]) select(geocodedToSaved(results[0]));
        else if (result && !result.ok) {
          setSearch(null);
          setSearchAttempt((n) => n + 1);
        }
      }}>
        <div className="sky-search-input">
          <Search size={17} aria-hidden="true" />
          <input ref={inputRef} type="search" aria-label="Search for a location" placeholder="City or place"
            autoComplete="off" value={searchInput} onChange={(event) => changeSearch(event.target.value)} />
          {searchInput && <button type="button" aria-label="Clear search" onClick={() => { changeSearch(''); inputRef.current?.focus(); }}>
            <X size={16} aria-hidden="true" />
          </button>}
        </div>
        <button type="button" className="sky-icon-button" disabled={!!action} onClick={() => void runAction('gps')}
          title="Use my current location" aria-label="Use my current location">
          <Crosshair size={19} aria-hidden="true" />
        </button>
        <button type="submit" className="sky-primary-button" disabled={!!action || pending || (!coordinates && (!result || (result.ok && !results.length)))}>
          {result && !result.ok ? 'Retry' : 'Go'}
        </button>
      </form>
      {action && <p className="sky-location-note" role="status">{action === 'gps' ? 'Finding your location…' : 'Looking up coordinates…'}</p>}
      {locationError && <p className="sky-location-note is-error" role="alert">{locationError}</p>}
      {suggest && (
        <section className="sky-location-section" aria-label="Matching locations" aria-busy={pending}>
          <h3>Matching locations</h3>
          {pending ? <p className="sky-location-note" role="status">Searching…</p>
            : result && !result.ok ? <p className="sky-location-note is-error" role="alert">{result.error}</p>
            : results.length === 0 ? <p className="sky-location-note" role="status">No matches found. Try a different city or add the country.</p>
            : <ul className="sky-location-list">{results.map((place) => {
              const saved = geocodedToSaved(place);
              return (<li key={saved.id}>
                <button type="button" className="sky-location-row" onClick={() => select(saved)}>
                  <MapPin size={17} aria-hidden="true" />
                  <span>{place.name}<small>{[place.state, place.country].filter(Boolean).join(', ')}</small></span>
                </button>
              </li>);
            })}</ul>}
        </section>
      )}
      <section className="sky-location-section" aria-label="Saved locations">
        <h3>Saved locations</h3>
        {!savedLocations.length ? <p className="sky-location-note">Search for a place or use your current location to add it here.</p>
          : <ul className="sky-location-list">{savedLocations.map((location) => {
            const label = formatLocationLabel(location);
            const selected = settings.activeLocation?.id === location.id;
            return (
              <li key={location.id}>
                <button type="button" className="sky-location-row" onClick={() => select(location)} aria-current={selected || undefined}>
                  {selected ? <Check size={17} aria-hidden="true" /> : <MapPin size={17} aria-hidden="true" />}
                  <span>{label}</span>
                </button>
                <button type="button" className="sky-icon-button sky-remove-location" aria-label={`Remove ${label} from saved locations`}
                  onClick={() => { dataLayer.removeSavedLocation(location.id); inputRef.current?.focus(); }}>
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </li>
            );
          })}</ul>}
      </section>
    </SkyDialog>
  );
}
