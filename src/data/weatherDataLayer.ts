import type { GeocodedLocation, SearchResult } from '../services/geocoding/types';
import { geocodeLocation, reverseGeocode, searchLocations } from '../services/geocoding/geocodingService';
import { isApiKeyValid } from '../services/validation';
import { fetchWeatherForLocation } from '../services/weather/weatherOrchestrator';
import type { DataSource, SavedLocation, UserSettings, WeatherData } from '../types';
import {
  geocodedToSaved,
  formatLocationLabel,
  SAVED_LOCATIONS_V2_KEY,
} from '../utils/savedLocation';
import { applyConditionsHistory } from './conditionsHistory';

const ACTIVE_LOCATION_KEY = 'sky_timeline_active_location';
const THEME_KEY = 'sky_timeline_theme';
const REFRESH_MINUTES_KEY = 'sky_timeline_refresh_minutes';
const SUN_MOON_KEY = 'sky_timeline_show_sun_moon_times';

export interface WeatherDataSnapshot {
  settings: UserSettings;
  weatherData: WeatherData | null;
  weatherLocation: SavedLocation | null;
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
  refresh(force?: boolean): Promise<void>;
  searchLocations(query: string, signal?: AbortSignal): Promise<SearchResult>;
  selectLocation(location: SavedLocation): void;
  selectGeocodedLocation(location: GeocodedLocation): void;
  selectCityByName(name: string, signal?: AbortSignal): Promise<void>;
  removeSavedLocation(id: string): void;
  useCurrentLocation(signal?: AbortSignal): Promise<void>;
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

function isResolvedLocation(location?: SavedLocation): location is SavedLocation {
  return !!location && !location.id?.startsWith('pending:') && Number.isFinite(location.lat) &&
    Number.isFinite(location.lon) && Math.abs(location.lat) <= 90 && Math.abs(location.lon) <= 180;
}

/** Falls back to the two older settings: hidden only if both had been turned off. */
function readShowSunMoonTimes(storage: StorageLike): boolean {
  const saved = storage.getItem(SUN_MOON_KEY);
  if (saved !== null) return saved !== 'false';
  return storage.getItem('sky_timeline_show_sunrise_sunset') !== 'false' ||
    storage.getItem('sky_timeline_show_moonrise_moonset') !== 'false';
}

function readSettings(storage: StorageLike, envApiKey: string): UserSettings {
  const activeLocation = readJson<SavedLocation>(storage, ACTIVE_LOCATION_KEY);
  const refresh = Number.parseInt(storage.getItem(REFRESH_MINUTES_KEY) || '10', 10);
  return {
    apiKey: storage.getItem('sky_timeline_openweather_key') || envApiKey,
    city: storage.getItem('sky_timeline_city') || '',
    activeLocation: isResolvedLocation(activeLocation) ? activeLocation : undefined,
    units: (storage.getItem('sky_timeline_units') as UserSettings['units']) || 'metric',
    provider: (storage.getItem('sky_timeline_provider') as UserSettings['provider']) || 'auto',
    theme: (storage.getItem(THEME_KEY) as UserSettings['theme']) || 'system',
    tempUnit: (storage.getItem('sky_timeline_temp_unit') as UserSettings['tempUnit']) || 'C',
    windSpeedUnit: (storage.getItem('sky_timeline_wind_speed_unit') as UserSettings['windSpeedUnit']) || 'm/s',
    precipUnit: (storage.getItem('sky_timeline_precip_unit') as UserSettings['precipUnit']) || 'mm/h',
    clockFormat: (storage.getItem('sky_timeline_clock_format') as UserSettings['clockFormat']) || '24h',
    showSunMoonTimes: readShowSunMoonTimes(storage),
    refreshIntervalMinutes: Number.isFinite(refresh) ? Math.min(120, Math.max(1, refresh)) : 10,
  };
}

function readSavedLocations(storage: StorageLike): SavedLocation[] {
  const locations = readJson<SavedLocation[]>(storage, SAVED_LOCATIONS_V2_KEY);
  return Array.isArray(locations) ? locations.filter(isResolvedLocation) : [];
}

export function createWeatherDataLayer(options: WeatherDataLayerOptions = {}): WeatherDataLayer {
  const storage = options.storage ?? window.localStorage;
  const geolocation = options.geolocation ?? navigator.geolocation;
  const listeners = new Set<() => void>();
  let loadController: AbortController | null = null;
  let loadingSettings: UserSettings | null = null;
  let refreshTimer: ReturnType<typeof setInterval> | null = null;
  let started = false;
  let startupLocationController: AbortController | null = null;

  let snapshot: WeatherDataSnapshot = {
    settings: readSettings(storage, options.envApiKey ?? ''),
    weatherData: null,
    weatherLocation: null,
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
      clockFormat: 'sky_timeline_clock_format', showSunMoonTimes: SUN_MOON_KEY,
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
    refreshTimer = setInterval(() => {
      if (!snapshot.isLoading) void layer.refresh(true);
    }, snapshot.settings.refreshIntervalMinutes * 60_000);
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
    geolocation.getCurrentPosition(resolve, (error) => reject(new Error(
      error.code === 1 ? 'Location access is off. Allow it in your browser or search for a place.' :
        'Couldn’t find your current location. Try again or search for a place.'
    )), { timeout: 10_000 });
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
      const controller = new AbortController();
      startupLocationController = controller;
      void layer.useCurrentLocation(controller.signal).catch(() => {
        if (controller.signal.aborted) return;
        setLocation({ id: '47.3769,8.5417', label: 'Zurich', lat: 47.3769, lon: 8.5417, country: 'CH' }, false);
      }).finally(() => {
        if (startupLocationController === controller) startupLocationController = null;
      });
    },
    dispose() {
      started = false;
      loadController?.abort();
      startupLocationController?.abort();
      if (refreshTimer) clearInterval(refreshTimer);
      refreshTimer = null;
      listeners.clear();
    },
    updateSettings(changes) {
      const previous = snapshot.settings;
      if (changes.activeLocation) startupLocationController?.abort();
      const settings = { ...previous, ...changes };
      persistSettings(changes, settings);
      emit({ settings });
      if (changes.refreshIntervalMinutes !== undefined) scheduleRefresh();
      const shouldReload = settings.city !== previous.city || settings.activeLocation?.id !== previous.activeLocation?.id;
      const providerChanged = settings.provider !== previous.provider || settings.apiKey !== previous.apiKey;
      if (started && (shouldReload || providerChanged)) void layer.refresh(providerChanged);
    },
    async refresh(force = false) {
      const settings = snapshot.settings;
      if (!force && loadController && !loadController.signal.aborted &&
          settings.activeLocation?.id === loadingSettings?.activeLocation?.id && settings.city === loadingSettings?.city) return;
      loadController?.abort();
      const controller = new AbortController();
      loadController = controller;
      loadingSettings = settings;
      emit({ isLoading: true, errorMsg: null, fetchWarnings: [] });
      let location = settings.activeLocation;
      const missingApiKey = settings.provider === 'openweather' && !isApiKeyValid(settings.apiKey);
      try {
        if (!location) {
          if (!settings.city) throw new Error('No location selected');
          location = geocodedToSaved(await geocodeLocation(settings.city, settings.apiKey, controller.signal));
        }
        if (missingApiKey) throw new Error('OpenWeather requires an API key');
        const result = await fetchWeatherForLocation(location, settings, controller.signal, force);
        if (controller.signal.aborted) return;
        let nextSettings = snapshot.settings;
        if (location.id !== nextSettings.activeLocation?.id) {
          const changes = { activeLocation: location, city: location.label };
          nextSettings = { ...nextSettings, ...changes };
          persistSettings(changes, nextSettings);
        }
        emit({
          settings: nextSettings,
          weatherData: applyConditionsHistory(storage, location, result.data, result.source === 'live'),
          weatherLocation: location,
          dataSource: result.source,
          fetchWarnings: result.warnings,
          isLoading: false,
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error(error);
        const label = location ? formatLocationLabel(location) : settings.city;
        emit({
          dataSource: snapshot.weatherData ? 'cached' : snapshot.dataSource,
          errorMsg: missingApiKey
            ? 'OpenWeather needs an API key. Add one in Settings or switch to Auto.'
            : label ? `Couldn’t load the forecast for ${label}.` : 'Choose a location to see its forecast.',
          isLoading: false,
        });
      } finally {
        if (loadController === controller) loadController = null;
      }
    },
    searchLocations: (query, signal) => searchLocations(query, snapshot.settings.apiKey, signal),
    selectLocation: (location) => setLocation(location, true),
    selectGeocodedLocation: (location) => setLocation(geocodedToSaved(location), true),
    async selectCityByName(name, signal) {
      const cleanName = name.trim();
      if (!cleanName) return;
      const location = await geocodeLocation(cleanName, snapshot.settings.apiKey, signal);
      signal?.throwIfAborted();
      layer.selectGeocodedLocation(location);
    },
    removeSavedLocation(id) {
      const savedLocations = snapshot.savedLocations.filter((location) => location.id !== id);
      storage.setItem(SAVED_LOCATIONS_V2_KEY, JSON.stringify(savedLocations));
      emit({ savedLocations });
    },
    async useCurrentLocation(signal) {
      const position = await currentCoordinates();
      signal?.throwIfAborted();
      const { latitude, longitude } = position.coords;
      const location = await reverseGeocode(latitude, longitude, snapshot.settings.apiKey, signal)
        .then((result) => result ? geocodedToSaved(result) : undefined)
        .catch(() => undefined);
      signal?.throwIfAborted();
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
