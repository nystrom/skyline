import type { GeocodedLocation, SearchResult } from '../services/geocoding/types';
import { geocodeLocation, reverseGeocode, searchLocations } from '../services/geocoding/geocodingService';
import { isApiKeyValid } from '../services/validation';
import { fetchWeatherForLocation } from '../services/weather/weatherOrchestrator';
import type { DataSource, SavedLocation, UserSettings, WeatherData } from '../types';
import {
  geocodedToSaved,
  SAVED_LOCATIONS_V2_KEY,
} from '../utils/savedLocation';

const ACTIVE_LOCATION_KEY = 'sky_timeline_active_location';
const THEME_KEY = 'sky_timeline_theme';
const REFRESH_MINUTES_KEY = 'sky_timeline_refresh_minutes';

export interface WeatherDataSnapshot {
  settings: UserSettings;
  weatherData: WeatherData | null;
  dataSource: DataSource;
  fetchWarnings: string[];
  isLoading: boolean;
  errorMsg: string | null;
  savedLocations: SavedLocation[];
}

export interface WeatherDataLayer {
  getSnapshot(): WeatherDataSnapshot;
  subscribe(listener: () => void): () => void;
  start(): void;
  dispose(): void;
  updateSettings(settings: Partial<UserSettings>): void;
  refresh(): Promise<void>;
  searchLocations(query: string, signal?: AbortSignal): Promise<SearchResult>;
  selectLocation(location: SavedLocation): void;
  selectGeocodedLocation(location: GeocodedLocation): void;
  selectCityByName(name: string): Promise<void>;
  removeSavedLocation(id: string): void;
  useCurrentLocation(): Promise<void>;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;
type GeolocationLike = Pick<Geolocation, 'getCurrentPosition'>;

export interface WeatherDataLayerOptions {
  storage?: StorageLike;
  geolocation?: GeolocationLike;
  envApiKey?: string;
}

function readJson<T>(storage: StorageLike, key: string): T | undefined {
  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) as T : undefined;
  } catch {
    return undefined;
  }
}

function readSettings(storage: StorageLike, envApiKey: string): UserSettings {
  const activeLocation = readJson<SavedLocation>(storage, ACTIVE_LOCATION_KEY);
  const refresh = Number.parseInt(storage.getItem(REFRESH_MINUTES_KEY) || '10', 10);
  return {
    apiKey: storage.getItem('sky_timeline_openweather_key') || envApiKey,
    city: storage.getItem('sky_timeline_city') || '',
    activeLocation: activeLocation?.lat != null && activeLocation?.lon != null ? activeLocation : undefined,
    units: (storage.getItem('sky_timeline_units') as UserSettings['units']) || 'metric',
    provider: (storage.getItem('sky_timeline_provider') as UserSettings['provider']) || 'auto',
    theme: (storage.getItem(THEME_KEY) as UserSettings['theme']) || 'system',
    tempUnit: (storage.getItem('sky_timeline_temp_unit') as UserSettings['tempUnit']) || 'C',
    windSpeedUnit: (storage.getItem('sky_timeline_wind_speed_unit') as UserSettings['windSpeedUnit']) || 'm/s',
    precipUnit: (storage.getItem('sky_timeline_precip_unit') as UserSettings['precipUnit']) || 'mm/h',
    clockFormat: (storage.getItem('sky_timeline_clock_format') as UserSettings['clockFormat']) || '24h',
    showSunriseSunset: storage.getItem('sky_timeline_show_sunrise_sunset') !== 'false',
    showMoonriseMoonset: storage.getItem('sky_timeline_show_moonrise_moonset') !== 'false',
    swissModel: storage.getItem('sky_timeline_swiss_model') !== 'false',
    refreshIntervalMinutes: Number.isFinite(refresh) ? Math.min(120, Math.max(1, refresh)) : 10,
  };
}

function readSavedLocations(storage: StorageLike): SavedLocation[] {
  const locations = readJson<SavedLocation[]>(storage, SAVED_LOCATIONS_V2_KEY);
  return Array.isArray(locations) ? locations.filter((location) => location.lat != null && location.lon != null) : [];
}

export function createWeatherDataLayer(options: WeatherDataLayerOptions = {}): WeatherDataLayer {
  const storage = options.storage ?? window.localStorage;
  const geolocation = options.geolocation ?? navigator.geolocation;
  const listeners = new Set<() => void>();
  let loadController: AbortController | null = null;
  let refreshTimer: ReturnType<typeof setInterval> | null = null;
  let started = false;
  let lastLiveData: WeatherData | null = null;

  let snapshot: WeatherDataSnapshot = {
    settings: readSettings(storage, options.envApiKey ?? ''),
    weatherData: null,
    dataSource: 'live',
    fetchWarnings: [],
    isLoading: true,
    errorMsg: null,
    savedLocations: readSavedLocations(storage),
  };

  const emit = (patch: Partial<WeatherDataSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    listeners.forEach((listener) => listener());
  };

  const persistSettings = (changes: Partial<UserSettings>, settings: UserSettings) => {
    const keys: Partial<Record<keyof UserSettings, string>> = {
      apiKey: 'sky_timeline_openweather_key', city: 'sky_timeline_city', units: 'sky_timeline_units',
      provider: 'sky_timeline_provider', theme: THEME_KEY, tempUnit: 'sky_timeline_temp_unit',
      windSpeedUnit: 'sky_timeline_wind_speed_unit', precipUnit: 'sky_timeline_precip_unit',
      clockFormat: 'sky_timeline_clock_format', showSunriseSunset: 'sky_timeline_show_sunrise_sunset',
      showMoonriseMoonset: 'sky_timeline_show_moonrise_moonset', swissModel: 'sky_timeline_swiss_model',
      refreshIntervalMinutes: REFRESH_MINUTES_KEY,
    };
    for (const key of Object.keys(changes) as (keyof UserSettings)[]) {
      if (key === 'activeLocation') {
        if (settings.activeLocation) storage.setItem(ACTIVE_LOCATION_KEY, JSON.stringify(settings.activeLocation));
        continue;
      }
      const storageKey = keys[key];
      if (storageKey) storage.setItem(storageKey, String(settings[key]));
    }
  };

  const scheduleRefresh = () => {
    if (refreshTimer) clearInterval(refreshTimer);
    if (!started) return;
    refreshTimer = setInterval(() => void layer.refresh(), snapshot.settings.refreshIntervalMinutes * 60_000);
  };

  const setLocation = (location: SavedLocation, save: boolean) => {
    const savedLocations = save && !snapshot.savedLocations.some((item) => item.id === location.id)
      ? [location, ...snapshot.savedLocations]
      : snapshot.savedLocations;
    if (savedLocations !== snapshot.savedLocations) {
      storage.setItem(SAVED_LOCATIONS_V2_KEY, JSON.stringify(savedLocations));
    }
    layer.updateSettings({ activeLocation: location, city: location.label });
    emit({ savedLocations });
  };

  const currentCoordinates = () => new Promise<GeolocationPosition>((resolve, reject) => {
    if (!geolocation) {
      reject(new Error('Geolocation is not supported by this browser.'));
      return;
    }
    geolocation.getCurrentPosition(resolve, reject);
  });

  const layer: WeatherDataLayer = {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start() {
      if (started) return;
      started = true;
      scheduleRefresh();
      if (snapshot.settings.activeLocation || snapshot.settings.city) {
        void layer.refresh();
        return;
      }
      void layer.useCurrentLocation().catch(() => {
        setLocation({ id: '47.3769,8.5417', label: 'Zurich', lat: 47.3769, lon: 8.5417, country: 'CH' }, false);
      });
    },
    dispose() {
      started = false;
      loadController?.abort();
      if (refreshTimer) clearInterval(refreshTimer);
      refreshTimer = null;
      listeners.clear();
    },
    updateSettings(changes) {
      const previous = snapshot.settings;
      const settings = { ...previous, ...changes };
      persistSettings(changes, settings);
      emit({ settings });
      if (changes.refreshIntervalMinutes !== undefined) scheduleRefresh();
      const shouldReload = changes.apiKey !== undefined || changes.city !== undefined || changes.units !== undefined ||
        changes.provider !== undefined || changes.activeLocation !== undefined || changes.swissModel !== undefined;
      if (started && shouldReload) void layer.refresh();
    },
    async refresh() {
      loadController?.abort();
      const controller = new AbortController();
      loadController = controller;
      emit({ isLoading: true, errorMsg: null, fetchWarnings: [] });
      try {
        const settings = snapshot.settings;
        if (settings.provider === 'openweather' && !isApiKeyValid(settings.apiKey)) {
          throw new Error('OpenWeather requires an API key. Add a key or switch to Auto / a keyless provider.');
        }
        let location = settings.activeLocation;
        if (!location || location.lat === 0 || location.lon === 0) {
          if (!settings.city) throw new Error('No location set. Tap the location name to search.');
          location = geocodedToSaved(await geocodeLocation(settings.city, settings.apiKey, controller.signal));
        }
        const result = await fetchWeatherForLocation(location, settings, controller.signal, (preview) => {
          if (controller.signal.aborted) return;
          lastLiveData = preview.data;
          emit({
            weatherData: preview.data,
            dataSource: 'live',
            fetchWarnings: preview.warnings,
            errorMsg: null,
            isLoading: false,
          });
        });
        if (controller.signal.aborted) return;
        lastLiveData = result.data;
        emit({
          weatherData: result.data,
          dataSource: result.source === 'cached' ? 'cached' : 'live',
          fetchWarnings: result.warnings,
          isLoading: false,
        });
        if (location.id !== snapshot.settings.activeLocation?.id) {
          layer.updateSettings({ activeLocation: location, city: location.label });
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error(error);
        const message = error instanceof Error ? error.message : 'Failed to retrieve weather data.';
        emit({
          weatherData: lastLiveData,
          dataSource: lastLiveData ? 'cached' : snapshot.dataSource,
          errorMsg: lastLiveData ? `${message} Showing your last successful forecast.` : message,
          isLoading: false,
        });
      }
    },
    searchLocations: (query, signal) => searchLocations(query, snapshot.settings.apiKey, signal),
    selectLocation: (location) => setLocation(location, true),
    selectGeocodedLocation: (location) => setLocation(geocodedToSaved(location), true),
    async selectCityByName(name) {
      const cleanName = name.trim();
      if (!cleanName) return;
      try {
        layer.selectGeocodedLocation(await geocodeLocation(cleanName, snapshot.settings.apiKey));
      } catch {
        setLocation({ id: `pending:${cleanName}`, label: cleanName, lat: 0, lon: 0 }, true);
      }
    },
    removeSavedLocation(id) {
      const savedLocations = snapshot.savedLocations.filter((location) => location.id !== id);
      storage.setItem(SAVED_LOCATIONS_V2_KEY, JSON.stringify(savedLocations));
      emit({ savedLocations });
    },
    async useCurrentLocation() {
      const position = await currentCoordinates();
      const { latitude, longitude } = position.coords;
      const location = await reverseGeocode(latitude, longitude, snapshot.settings.apiKey)
        .then((result) => result ? geocodedToSaved(result) : undefined)
        .catch(() => undefined);
      setLocation(location ?? {
        id: `${latitude.toFixed(4)},${longitude.toFixed(4)}`,
        label: `${latitude.toFixed(2)}, ${longitude.toFixed(2)}`,
        lat: latitude,
        lon: longitude,
        country: 'GPS',
      }, true);
    },
  };

  return layer;
}
