/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import { MapPin, Search, X, Trash2, RefreshCw, Crosshair } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import type { SavedLocation } from '../types';
import type { GeocodedLocation } from '../services/geocoding/types';
import { geocodedToSaved, formatLocationLabel } from '../utils/savedLocation';
import type { WeatherDataLayer } from '../data/weatherDataLayer';
import { useWeatherData } from '../ui/useWeatherData';

interface LocationsScreenProps {
  dataLayer: WeatherDataLayer;
  onClose: () => void;
}

export const LocationsScreen: React.FC<LocationsScreenProps> = ({
  dataLayer,
  onClose,
}) => {
  const { settings, savedLocations } = useWeatherData(dataLayer);
  const [searchInput, setSearchInput] = useState('');
  const [searchResults, setSearchResults] = useState<GeocodedLocation[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);

  // Listen for Escape key to close the locations screen
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  // Debounced search logic
  useEffect(() => {
    const cleanSearch = searchInput.trim();
    if (cleanSearch.length <= 2) {
      searchAbortRef.current?.abort();
      setSearchResults([]);
      setSearchError(null);
      setIsSearching(false);
      return;
    }

    const delayDebounceFn = setTimeout(async () => {
      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;
      setIsSearching(true);
      setSearchError(null);

      const result = await dataLayer.searchLocations(cleanSearch, controller.signal);
      if (controller.signal.aborted) return;

      if (result.ok) {
        setSearchResults(result.results);
        setSearchError(null);
      } else {
        setSearchResults([]);
        setSearchError('error' in result ? result.error : 'Search failed');
      }
      setIsSearching(false);
    }, 400);

    return () => {
      clearTimeout(delayDebounceFn);
      searchAbortRef.current?.abort();
    };
  }, [dataLayer, searchInput, settings.apiKey]);

  const selectLocation = (loc: SavedLocation) => {
    dataLayer.selectLocation(loc);
    setSearchInput('');
    setSearchResults([]);
    setSearchError(null);

    onClose();
  };

  const selectFromGeocoded = (loc: GeocodedLocation) => {
    selectLocation(geocodedToSaved(loc));
  };

  const selectCityByName = async (name: string) => {
    const cleanName = name.trim();
    if (!cleanName) return;
    try {
      await dataLayer.selectCityByName(cleanName);
      onClose();
    } catch (e) {
      console.error('Geocode failed', e);
    }
  };

  const handleDeleteSavedLocation = (e: React.MouseEvent, locationToDelete: SavedLocation) => {
    e.stopPropagation();
    dataLayer.removeSavedLocation(locationToDelete.id);
  };

  const handleUseGeolocation = () => {
    setLocating(true);
    setLocationError(null);
    void dataLayer.useCurrentLocation()
      .then(onClose)
      .catch((error) => {
        console.error('Error getting location', error);
        setLocationError(error instanceof Error ? error.message : 'Could not access current location.');
      })
      .finally(() => setLocating(false));
  };

  return (
    <motion.div
      initial={{ y: '8%' }}
      animate={{ y: 0 }}
      exit={{ y: '8%' }}
      transition={{ duration: 0.22 }}
      className="fixed inset-0 z-50 flex flex-col text-[color:var(--sky-fg)]"
      style={{
        background: 'var(--sky-bg)',
        paddingTop: 'env(safe-area-inset-top)',
        paddingBottom: 'env(safe-area-inset-bottom)',
      }}
    >
      <div className="px-4 pt-4 flex flex-col min-h-0 flex-1 overflow-hidden">
        {/* Header Bar */}
        <div className="flex items-center justify-between mb-3 shrink-0">
        <div className="flex items-center gap-2">
          <MapPin size={18} className="text-[color:var(--sky-accent)] animate-pulse" />
          <h3 className="text-lg font-semibold tracking-tight text-[color:var(--sky-fg)]">
            Locations
          </h3>
        </div>
        <button
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onClose}
          className="h-11 w-11 flex items-center justify-center bg-[color:var(--sky-card)] hover:bg-[color:var(--sky-card-2)] border border-[color:var(--sky-border)] text-[color:var(--sky-muted)] hover:text-[color:var(--sky-fg)] rounded-xl transition cursor-pointer"
          title="Dismiss Selector"
          aria-label="Close location selector"
        >
          <X size={18} />
        </button>
      </div>

      {/* Search Input Box */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (searchInput.trim()) {
            void selectCityByName(searchInput);
          }
        }}
        className="mb-3 flex gap-1.5 shrink-0"
      >
        <div className="relative flex-1">
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[color:var(--sky-dim)] pointer-events-none" />
          <input
            id="locations-screen-city-input"
            type="text"
            placeholder="City or place"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            className="w-full text-sm pl-9 pr-8 py-2.5 bg-[color:var(--sky-card)] border border-[color:var(--sky-border)] rounded-xl text-[color:var(--sky-fg)] placeholder-[color:var(--sky-dim)] focus:outline-none focus:border-[color:var(--sky-accent)] focus:ring-1 focus:ring-[color:var(--sky-accent)]"
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => setSearchInput('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-[color:var(--sky-dim)] hover:text-[color:var(--sky-muted)] cursor-pointer"
            >
              <X size={14} />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={handleUseGeolocation}
          disabled={locating}
          className="h-11 w-11 flex items-center justify-center bg-[color:var(--sky-card)] hover:bg-[color:var(--sky-card-2)] border border-[color:var(--sky-border)] text-[color:var(--sky-accent)] rounded-xl transition cursor-pointer shrink-0 disabled:opacity-70"
          title="Use my current location"
          aria-label="Detect my GPS location"
        >
          {locating ? <RefreshCw size={17} className="animate-spin" /> : <Crosshair size={17} />}
        </button>
        <button
          type="submit"
          className="px-4 py-2 bg-[color:var(--sky-accent-2)] hover:brightness-110 text-black rounded-xl text-sm font-bold transition duration-150 cursor-pointer"
        >
          Go
        </button>
      </form>
      {locationError && (
        <p className="mb-3 text-sm text-[color:var(--sky-danger)]">{locationError}</p>
      )}

      {/* Search Results Area */}
      {searchInput.trim().length > 2 && (
        <div className="mb-4 min-h-0 max-h-[45%] overflow-y-auto scrollbar-none space-y-1 border border-[color:var(--sky-border)] rounded-xl p-1.5 bg-[color:var(--sky-card)]">
          <span className="text-[10px] text-[color:var(--sky-dim)] sky-mono tracking-wider uppercase px-2 block mb-1">
            Matching locations
          </span>
          {isSearching && searchResults.length === 0 && !searchError ? (
            <div className="text-center py-4">
              <RefreshCw size={18} className="text-[color:var(--sky-accent)] animate-spin mx-auto mb-1" />
              <p className="text-[10px] text-[color:var(--sky-dim)] sky-mono">Searching...</p>
            </div>
          ) : searchError ? (
            <div className="text-center py-3 px-2">
              <p className="text-xs text-[color:var(--sky-danger)] font-medium">{searchError}</p>
            </div>
          ) : searchResults.length === 0 ? (
            <div className="text-center py-3 px-2">
              <p className="text-xs text-[color:var(--sky-dim)]">No matches found.</p>
            </div>
          ) : (
            [...searchResults]
              .map((loc, index) => ({ loc, index }))
              .sort((a, b) => {
                const q = searchInput.trim().toLowerCase();
                const rank = (name: string, index: number) => {
                  const n = name.toLowerCase();
                  const bucket = n === q ? 0 : n.startsWith(q) ? 1 : 2;
                  return bucket * 100 + index;
                };
                return rank(a.loc.name, a.index) - rank(b.loc.name, b.index);
              })
              .map(({ loc }, idx) => {
              const saved = geocodedToSaved(loc);
              const isCurrent = settings.activeLocation?.id === saved.id;
              return (
                <div
                  key={`${loc.lat}-${loc.lon}-${idx}`}
                  onClick={() => selectFromGeocoded(loc)}
                  className={`group flex items-center justify-between p-2.5 rounded-xl cursor-pointer border transition-all duration-150 ${
                    isCurrent
                      ? 'bg-[color:rgba(124,246,255,0.12)] border-[color:rgba(124,246,255,0.35)]'
                      : 'bg-[color:var(--sky-card)] border-transparent hover:border-[color:var(--sky-border)]'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <MapPin size={13} className="text-[color:var(--sky-dim)] shrink-0" />
                    <div className="text-left min-w-0">
                      <span className="text-base font-semibold text-[color:var(--sky-fg)] block truncate">{loc.name}</span>
                      <span className="text-[13px] text-[color:var(--sky-muted)] block truncate">
                        {loc.state ? `${loc.state}, ` : ''}
                        {loc.country}
                      </span>
                    </div>
                  </div>
                  <span className="text-xs text-[color:var(--sky-accent-2)] font-bold opacity-70 group-hover:opacity-100 transition pr-1">＋</span>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Saved Locations Area */}
      <div className="flex-1 flex flex-col min-h-0">
        <span className="text-[10px] text-[color:var(--sky-dim)] sky-mono tracking-wider uppercase mb-2">
          Saved locations · {savedLocations.length}
        </span>

        <div className="flex-1 overflow-y-auto scrollbar-none pr-0.5 space-y-1.5">
          {savedLocations.length === 0 ? (
            <div className="text-center py-10 px-4 border border-dashed border-[color:var(--sky-border-2)] rounded-2xl">
              <p className="text-xs text-[color:var(--sky-dim)] font-medium">No saved cities yet.</p>
              <p className="text-[10px] text-[color:var(--sky-dim)] mt-1 font-mono">Use search to add new points.</p>
            </div>
          ) : (
            savedLocations.map((loc) => {
              const isCurrent = settings.activeLocation?.id === loc.id;
              const displayLabel = formatLocationLabel(loc);
              return (
                <div
                  key={loc.id}
                  onClick={() => selectLocation(loc)}
                  className={`group flex items-center justify-between p-3 rounded-2xl cursor-pointer border transition-all duration-150 ${
                    isCurrent
                      ? 'bg-[color:rgba(124,255,183,0.12)] border-[color:rgba(124,255,183,0.34)] text-[color:var(--sky-fg)]'
                      : 'bg-[color:var(--sky-card)] border-transparent hover:border-[color:var(--sky-border)] text-[color:var(--sky-muted)] hover:text-[color:var(--sky-fg)]'
                  }`}
                >
                  <span className="text-xs font-bold capitalize select-none truncate pr-2">{displayLabel}</span>
                  <div className="flex items-center gap-2 shrink-0">
                    {isCurrent && (
                      <span className="text-[8px] bg-[color:var(--sky-card-2)] text-[color:var(--sky-accent-2)] sky-mono font-black px-1.5 py-0.5 rounded leading-none">
                        ACTIVE
                      </span>
                    )}
                    <button
                      onClick={(e) => handleDeleteSavedLocation(e, loc)}
                      className="p-1 hover:bg-[color:rgba(255,107,134,0.14)] text-[color:var(--sky-dim)] hover:text-[color:var(--sky-danger)] rounded-lg transition duration-150 cursor-pointer"
                      title={`Remove ${displayLabel} from list`}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
      </div>
    </motion.div>
  );
};
