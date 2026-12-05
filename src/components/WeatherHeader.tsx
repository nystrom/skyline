/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useId, useState, type ReactNode } from 'react';
import { ChevronDown, MapPin, RefreshCw, Settings } from 'lucide-react';
import type { UserSettings, WeatherData } from '../types';
import type { WeatherDataLayer } from '../data/weatherDataLayer';
import { forecastProviderIds, providerCatalog } from '../services/weather/providerCatalog';
import { convertTemp } from '../utils/unitConverter';
import { WeatherIcon } from './WeatherIcon';
import { LocationsScreen } from './LocationsScreen';
import { SkyDialog } from './SkyDialog';

interface Props {
  weatherData: WeatherData | null;
  locationLabel: string;
  settings: UserSettings;
  isLoading: boolean;
  showCompactConditions: boolean;
  onRefresh: () => void;
  dataLayer: WeatherDataLayer;
}

function SettingSelect<T extends string | number>({ label, value, choices, onChange }: {
  label: string;
  value: T;
  choices: ReadonlyArray<readonly [T, string]>;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className="sky-setting-row">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(event) => {
        const next = choices.find(([key]) => String(key) === event.target.value);
        if (next) onChange(next[0]);
      }}>
        {choices.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
      </select>
    </div>
  );
}

function SettingGroup({ label, children }: { label: string; children: ReactNode }) {
  return <fieldset className="sky-setting-group"><legend>{label}</legend>{children}</fieldset>;
}

function SettingsDialog({ settings, onSave, onClose }: {
  settings: UserSettings;
  onSave: (changes: Partial<UserSettings>) => void;
  onClose: () => void;
}) {
  const formId = useId();
  const apiKeyId = useId();
  const [apiKeyVisible, setApiKeyVisible] = useState(false);
  const [draft, setDraft] = useState<Partial<UserSettings>>({});
  const values = { ...settings, ...draft };
  const set = <K extends keyof UserSettings,>(key: K) => (value: UserSettings[K]) =>
    setDraft((prev) => ({ ...prev, [key]: value }));

  return (
    <SkyDialog title="Settings" closeLabel="Cancel settings changes" onClose={onClose}
      footer={<button type="submit" form={formId} className="sky-primary-button" aria-label="Save settings changes">Save</button>}>
      <form id={formId} className="sky-settings" onSubmit={(event) => { event.preventDefault(); onSave(draft); }}>
        <SettingGroup label="Display">
          <SettingSelect label="Theme" value={values.theme} onChange={set('theme')} choices={[
            ['system', 'System'], ['dark', 'Dark'], ['light', 'Light'],
          ]} />
          <SettingSelect label="Temperature" value={values.tempUnit} onChange={set('tempUnit')} choices={[
            ['C', '°C'], ['F', '°F'],
          ]} />
          <SettingSelect label="Clock" value={values.clockFormat} onChange={set('clockFormat')} choices={[
            ['24h', '24-hour'], ['12h', '12-hour'],
          ]} />
          <SettingSelect label="Wind speed" value={values.windSpeedUnit} onChange={set('windSpeedUnit')} choices={[
            ['m/s', 'm/s'], ['kph', 'km/h'], ['mph', 'mph'], ['knots', 'knots'],
          ]} />
          <SettingSelect label="Precipitation" value={values.precipUnit} onChange={set('precipUnit')} choices={[
            ['mm/h', 'mm/h'], ['cm/h', 'cm/h'], ['in/h', 'in/h'],
          ]} />
          <SettingSelect label="Auto refresh" value={values.refreshIntervalMinutes} onChange={set('refreshIntervalMinutes')}
            choices={Array.from(new Set([5, 10, 15, 30, 60, values.refreshIntervalMinutes])).sort((a, b) => a - b).map((min) => [min, `${min} min`])} />
        </SettingGroup>
        <SettingGroup label="Hourly timeline">
          <label className="sky-setting-row">Sunrise and sunset
            <input type="checkbox" checked={values.showSunriseSunset} onChange={(event) => set('showSunriseSunset')(event.target.checked)} />
          </label>
          <label className="sky-setting-row">Moonrise and moonset
            <input type="checkbox" checked={values.showMoonriseMoonset} onChange={(event) => set('showMoonriseMoonset')(event.target.checked)} />
          </label>
        </SettingGroup>
        <details className="sky-setting-group" onToggle={(event) => {
          if (!event.currentTarget.open) setApiKeyVisible(false);
        }}>
          <summary>Advanced</summary>
          <SettingSelect label="Weather provider" value={values.provider} onChange={set('provider')} choices={[
            ['auto', 'Auto'], ...forecastProviderIds.map((id) => [id, providerCatalog[id].label] as const),
          ]} />
          <div className="sky-settings-key">
            <label htmlFor={apiKeyId}>OpenWeather API key</label>
            <div className="sky-settings-key-row">
              <input id={apiKeyId} type={apiKeyVisible ? 'text' : 'password'} autoComplete="off" autoCapitalize="none"
                spellCheck={false} placeholder="Paste API key…" value={values.apiKey}
                onChange={(event) => set('apiKey')(event.target.value.trim())} />
              <button type="button" className="sky-secondary-button" aria-controls={apiKeyId}
                aria-label={`${apiKeyVisible ? 'Hide' : 'Show'} OpenWeather API key`}
                onClick={() => setApiKeyVisible((visible) => !visible)}>
                {apiKeyVisible ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>
        </details>
      </form>
    </SkyDialog>
  );
}

export function WeatherHeader({ weatherData, locationLabel, settings, isLoading, showCompactConditions, onRefresh, dataLayer }: Props) {
  const [panel, setPanel] = useState<'settings' | 'locations' | null>(null);
  const close = () => setPanel(null);
  const current = weatherData?.current;

  return (
    <>
      <div id="weather-header-container" className="sky-header-inner">
        <div className="sky-header-place">
          <button type="button" onClick={(event) => { event.currentTarget.focus(); setPanel('locations'); }}
            aria-haspopup="dialog" aria-label={`Change location${locationLabel ? `: ${locationLabel}` : ''}`} className="sky-location-trigger">
            <MapPin size={17} aria-hidden="true" />
            <span>{locationLabel || 'Choose location'}</span>
            <ChevronDown size={15} aria-hidden="true" />
          </button>
          {showCompactConditions && current && (
            <span className="sky-compact-conditions" role="img" aria-label={`${convertTemp(current.temp, settings.tempUnit)} degrees, ${current.description}`}>
              <span>{convertTemp(current.temp, settings.tempUnit)}°</span>
              <WeatherIcon name={current.iconName} size={22} />
            </span>
          )}
        </div>
        <div className="sky-header-actions">
          {weatherData && (
            <button type="button" aria-label="Refresh forecast" className="sky-icon-button" onClick={onRefresh} disabled={isLoading}>
              <RefreshCw size={16} aria-hidden="true" className={isLoading ? 'animate-spin' : undefined} />
            </button>
          )}
          <button type="button" aria-haspopup="dialog" aria-label="Settings" className="sky-icon-button"
            onClick={(event) => { event.currentTarget.focus(); setPanel('settings'); }}>
            <Settings size={17} aria-hidden="true" />
          </button>
        </div>
      </div>
      {panel === 'settings' && <SettingsDialog settings={settings} onClose={close} onSave={(changes) => {
        dataLayer.updateSettings(changes);
        close();
      }} />}
      {panel === 'locations' && <LocationsScreen dataLayer={dataLayer} onClose={close} />}
    </>
  );
}
