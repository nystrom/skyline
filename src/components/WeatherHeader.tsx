/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from 'react';
import { WeatherData, UserSettings, DataSource, WeatherWarning } from '../types';
import { WeatherIcon } from './WeatherIcon';
import { Settings, Info, RefreshCw, X, AlertTriangle, ChevronDown } from 'lucide-react';
import type { DesignVariant } from './designs/DesignView';
import { motion, AnimatePresence } from 'motion/react';
import {
  convertTemp,
  convertWindSpeed,
  convertPrecipAccum,
  formatTimeAtLocation,
  formatTime24AtLocation,
} from '../utils/unitConverter';
import { WindDirectionArrow } from './WindDirectionArrow';
import { formatLocationLabel } from '../utils/savedLocation';
import { conditionCardStyle } from '../utils/conditionPalette';
import { LocationsScreen } from './LocationsScreen';
import { isInSwitzerland } from '../services/weather/swissForecast';
import type { WeatherDataLayer } from '../data/weatherDataLayer';

interface WeatherHeaderProps {
  weatherData: WeatherData;
  settings: UserSettings;
  updateSettings: (newSettings: Partial<UserSettings>) => void;
  isLoading: boolean;
  onRefresh: () => void;
  errorMsg: string | null;
  fetchWarnings?: string[];
  onDismissError?: () => void;
  onDismissWarnings?: () => void;
  dataSource: DataSource;
  onSelectNow?: () => void;
  onShowWarnings?: (warnings: WeatherWarning[]) => void;
  activeDesign?: DesignVariant | 'classic';
  onDesignChange?: (v: DesignVariant | 'classic') => void;
  overlayMode?: boolean;
  dataLayer: WeatherDataLayer;
}

export const WeatherHeader: React.FC<WeatherHeaderProps> = ({
  weatherData,
  settings,
  updateSettings,
  isLoading,
  onRefresh,
  errorMsg,
  fetchWarnings = [],
  onDismissError,
  onDismissWarnings,
  dataSource,
  onSelectNow,
  onShowWarnings,
  activeDesign = 'classic',
  onDesignChange,
  overlayMode = false,
  dataLayer,
}) => {
  const tz = {
    timeZone: weatherData.timeZone,
    offsetMinutes: weatherData.timeZoneOffsetMinutes,
  };

  const upcomingConditionsLine = (): string | null => {
    const today = weatherData.daily[0];
    if (!today) return null;

    const now = new Date();
    const windowMs = 12 * 3600_000;
    const cutoff = now.getTime() + windowMs;

    const isRainy = (iconName: string, precipProb?: number) =>
      iconName.includes('rain') || (precipProb ?? 0) >= 60;
    const isSnowy = (iconName: string) => iconName.includes('snow');
    const isStormy = (iconName: string) => iconName.includes('lightning') || iconName.includes('thunder');
    const isHighWind = (windSpeed?: number) => (windSpeed ?? 0) >= 12;

    const labelFor = (iconName: string, precipProb?: number, windSpeed?: number): string | null => {
      if (isStormy(iconName)) return 'Storm';
      if (isSnowy(iconName)) return 'Snow';
      if (isRainy(iconName, precipProb)) return 'Rain';
      if (isHighWind(windSpeed)) return 'High winds';
      return null;
    };

    const currentLabel = labelFor(current.iconName, current.precipProb, current.windSpeed);

    const upcomingHours = today.timelineEvents
      .filter((e) => e.type === 'hourly_status')
      .filter((e) => e.time.getTime() > now.getTime() && e.time.getTime() <= cutoff);

    const formatDelta = (target: Date): string => {
      const minutes = Math.max(1, Math.round((target.getTime() - now.getTime()) / 60_000));
      if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
      const hours = Math.round(minutes / 60);
      return `${hours} hour${hours === 1 ? '' : 's'}`;
    };

    const formatAtTime = (target: Date): string =>
      formatTimeAtLocation(target, settings.clockFormat, tz);

    if (currentLabel) {
      const endEvent = upcomingHours.find(
        (e) => labelFor(e.iconName, e.precipProb, e.windSpeed) !== currentLabel
      );
      if (endEvent) {
        return `${currentLabel} ending in ${formatDelta(endEvent.time)}`;
      }
    }

    const startEvent = upcomingHours.find((e) => labelFor(e.iconName, e.precipProb, e.windSpeed) != null);
    if (!startEvent) return null;

    const label = labelFor(startEvent.iconName, startEvent.precipProb, startEvent.windSpeed);
    if (!label) return null;

    const minutes = (startEvent.time.getTime() - now.getTime()) / 60_000;
    if (minutes < 360) {
      return `${label} in ${formatDelta(startEvent.time)}`;
    }
    return `${label} at ${formatAtTime(startEvent.time)} today`;
  };

  const [showSettings, setShowSettings] = useState(false);
  const [showLocations, setShowLocations] = useState(false);
  const [draftSettings, setDraftSettings] = useState<UserSettings>(settings);
  const [currentTime, setCurrentTime] = useState(new Date());

  useEffect(() => {
    const clockTimer = setInterval(() => {
      setCurrentTime(new Date());
    }, 1000);
    return () => clearInterval(clockTimer);
  }, []);

  useEffect(() => {
    if (showSettings) {
      setDraftSettings(settings);
    }
  }, [settings, showSettings]);

  const handleToggleSettings = () => {
    if (!showSettings) {
      setDraftSettings(settings);
    }
    setShowSettings(!showSettings);
    setShowLocations(false);
  };

  const handleToggleLocations = () => {
    setShowLocations(!showLocations);
    setShowSettings(false);
  };

  const handleCancelSettings = () => {
    setShowSettings(false);
  };

  const handleSaveSettings = () => {
    updateSettings(draftSettings);
    setShowSettings(false);
  };

  useEffect(() => {
    if (!showSettings) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleCancelSettings();
        e.preventDefault();
      } else if (e.key === 'Enter') {
        handleSaveSettings();
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showSettings, draftSettings]);

  const formattedTime = formatTime24AtLocation(currentTime, tz);

  const current = weatherData.current;
  const headerLocationLabel = formatLocationLabel({
    label: settings.activeLocation?.label ?? weatherData.city,
    state: settings.activeLocation?.state,
    country: settings.activeLocation?.country ?? weatherData.country,
  });



  const buildDescription = (): string => {
    const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
    const desc = cap(current.description);
    const upcoming = upcomingConditionsLine();
    if (!upcoming) return desc;
    return `${desc}. ${cap(upcoming)}`;
  };


  const headerStyle = conditionCardStyle(current.iconName, current.description, current.kind);

  return (
    <div
      id="weather-header-container"
      className={overlayMode
        ? 'w-full shrink-0 relative'
        : 'w-full shrink-0 relative border-b border-[color:var(--sky-border)]'}
      style={overlayMode ? undefined : headerStyle}
    >
      {/* TOP BAR: location · time + controls */}
      <div className={overlayMode
        ? 'flex items-center justify-between gap-3 px-5 pt-[10px] pb-2'
        : 'flex items-center justify-between px-4 pt-3'}>
        <button
          onClick={handleToggleLocations}
          className={overlayMode
            ? 'flex items-center gap-[5px] min-w-0 text-[16px] font-medium text-[color:var(--v4-header-fg,rgba(255,255,255,0.96))] hover:opacity-80 transition-colors cursor-pointer leading-none tracking-[-0.3px]'
            : 'flex items-center gap-1 sky-mono text-[13px] font-bold tracking-wider uppercase text-[color:var(--sky-dim)] hover:text-[color:var(--sky-muted)] transition-colors cursor-pointer'}
          aria-label="Change location"
        >
          {overlayMode && (
            <svg width="10" height="13" viewBox="0 0 10 13" fill="currentColor" style={{ flexShrink: 0, opacity: 0.7 }}>
              <path d="M5 0C2.24 0 0 2.24 0 5c0 3.75 5 8 5 8s5-4.25 5-8c0-2.76-2.24-5-5-5zm0 6.8A1.8 1.8 0 115 3.2 1.8 1.8 0 015 6.8z" />
            </svg>
          )}
          <span className={overlayMode ? 'truncate' : undefined}>{headerLocationLabel}</span>
          {overlayMode
            ? <span style={{ fontSize: 10, opacity: 0.55, marginTop: 1 }}>▼</span>
            : <ChevronDown size={14} className="opacity-70 mt-[-1px] shrink-0" />}
        </button>
        {overlayMode && (
          <div className="flex items-baseline gap-1.5 min-w-0 flex-1 justify-end text-[color:var(--v4-header-fg,white)]">
            <span className="text-[22px] font-semibold tabular-nums tracking-tight leading-none">
              {convertTemp(current.temp, settings.tempUnit)}°
            </span>
            <span className="text-[13px] opacity-75 truncate">{current.description}</span>
          </div>
        )}
        <div className="flex items-center gap-2 shrink-0">
          {isLoading && (
            <RefreshCw size={13} className={overlayMode ? 'opacity-60 animate-spin' : 'text-[color:var(--sky-dim)] animate-spin'} />
          )}
          <button
            onClick={handleToggleSettings}
            aria-expanded={showSettings}
            aria-label="Settings"
            className={overlayMode
              ? 'flex items-center justify-center rounded-full text-[color:var(--v4-header-fg,white)] hover:bg-black/10 transition-colors cursor-pointer'
              : 'p-1.5 rounded-lg text-[color:var(--sky-dim)] hover:text-[color:var(--sky-muted)] hover:bg-[color:var(--sky-card)] transition-colors cursor-pointer'}
            style={overlayMode ? { width: 44, height: 44, background: 'color-mix(in srgb, var(--v4-header-fg, white) 14%, transparent)' } : undefined}
          >
            <Settings size={15} />
          </button>
        </div>
      </div>

      {/* SETTINGS DRAWER */}
      <AnimatePresence>
        {showSettings && (
          <motion.div
            initial={{ y: 24, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 24, opacity: 0 }}
            transition={{ duration: 0.22 }}
            className="fixed inset-0 z-50 flex items-end"
            style={{ background: 'rgba(0,0,0,0.48)' }}
            onClick={handleCancelSettings}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="sky-settings flex w-full max-h-[92dvh] flex-col rounded-t-3xl text-[color:var(--sky-fg)]"
              style={{ background: 'var(--sky-bg)', paddingBottom: 'env(safe-area-inset-bottom)' }}
            >
            <div className="flex min-h-0 flex-1 flex-col px-5 pt-4">
              <div className="flex items-center justify-between pb-2">
                <span className="text-lg font-semibold">Settings</span>
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={handleCancelSettings}
                  className="h-11 w-11 flex items-center justify-center bg-[color:var(--sky-card)] hover:bg-[color:var(--sky-card-2)] border border-[color:var(--sky-border)] text-[color:var(--sky-muted)] hover:text-[color:var(--sky-fg)] rounded-xl transition cursor-pointer"
                  title="Cancel changes (ESC)"
                  aria-label="Cancel settings changes"
                >
                  <X size={18} />
                </button>
              </div>
              <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pb-3">

              <span className="text-[10px] font-bold text-[color:var(--sky-dim)] tracking-wider uppercase block pt-1">
                Display Options
              </span>

              <div className="flex items-center justify-between text-sm">
                <span className="text-[color:var(--sky-muted)] font-medium">Theme</span>
                <select
                  value={draftSettings.theme}
                  onChange={(e) => setDraftSettings(prev => ({ ...prev, theme: e.target.value as UserSettings['theme'] }))}
                  className="bg-[color:var(--sky-card)] border border-[color:var(--sky-border)] rounded-xl text-sm px-3 py-1.5 text-[color:var(--sky-fg)] focus:outline-none cursor-pointer"
                >
                  <option value="system">System</option>
                  <option value="dark">Dark</option>
                  <option value="light">Light</option>
                </select>
              </div>

              <div className="flex items-center justify-between text-sm">
                <span className="text-[color:var(--sky-muted)] font-medium">Temperature</span>
                <div className="flex gap-1 bg-[color:var(--sky-card)] p-0.5 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setDraftSettings(prev => ({ ...prev, tempUnit: 'C' }))}
                    className={`px-3 py-1 rounded text-xs font-bold transition ${
                      draftSettings.tempUnit === 'C' ? 'bg-[color:var(--sky-fg)] text-[color:var(--sky-bg)]' : 'text-[color:var(--sky-dim)] hover:text-[color:var(--sky-fg)]'
                    }`}
                  >
                    °C
                  </button>
                  <button
                    type="button"
                    onClick={() => setDraftSettings(prev => ({ ...prev, tempUnit: 'F' }))}
                    className={`px-3 py-1 rounded text-xs font-bold transition ${
                      draftSettings.tempUnit === 'F' ? 'bg-[color:var(--sky-fg)] text-[color:var(--sky-bg)]' : 'text-[color:var(--sky-dim)] hover:text-[color:var(--sky-fg)]'
                    }`}
                  >
                    °F
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between text-sm">
                <span className="text-[color:var(--sky-muted)] font-medium">Clock</span>
                <div className="flex gap-1 bg-[color:var(--sky-card)] p-0.5 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setDraftSettings(prev => ({ ...prev, clockFormat: '24h' }))}
                    className={`px-3 py-1 rounded text-xs font-bold transition ${
                      draftSettings.clockFormat === '24h' ? 'bg-[color:var(--sky-fg)] text-[color:var(--sky-bg)]' : 'text-[color:var(--sky-dim)] hover:text-[color:var(--sky-fg)]'
                    }`}
                  >
                    24h
                  </button>
                  <button
                    type="button"
                    onClick={() => setDraftSettings(prev => ({ ...prev, clockFormat: '12h' }))}
                    className={`px-3 py-1 rounded text-xs font-bold transition ${
                      draftSettings.clockFormat === '12h' ? 'bg-[color:var(--sky-fg)] text-[color:var(--sky-bg)]' : 'text-[color:var(--sky-dim)] hover:text-[color:var(--sky-fg)]'
                    }`}
                  >
                    12h
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between text-sm">
                <span className="text-[color:var(--sky-muted)] font-medium">Wind Speed</span>
                <select
                  value={draftSettings.windSpeedUnit}
                  onChange={(e) => setDraftSettings(prev => ({ ...prev, windSpeedUnit: e.target.value as any }))}
                  className="bg-[color:var(--sky-card)] border border-[color:var(--sky-border)] rounded-xl text-sm sky-mono px-3 py-1.5 text-[color:var(--sky-fg)] focus:outline-none cursor-pointer"
                >
                  <option value="m/s">m/s</option>
                  <option value="kph">kph</option>
                  <option value="mph">mph</option>
                  <option value="knots">knots</option>
                </select>
              </div>

              <div className="flex items-center justify-between text-sm">
                <span className="text-[color:var(--sky-muted)] font-medium">Precip</span>
                <select
                  value={draftSettings.precipUnit}
                  onChange={(e) => setDraftSettings(prev => ({ ...prev, precipUnit: e.target.value as any }))}
                  className="bg-[color:var(--sky-card)] border border-[color:var(--sky-border)] rounded-xl text-sm sky-mono px-3 py-1.5 text-[color:var(--sky-fg)] focus:outline-none cursor-pointer"
                >
                  <option value="mm/h">mm/h</option>
                  <option value="cm/h">cm/h</option>
                  <option value="in/h">in/h</option>
                </select>
              </div>

              <div className="flex items-center justify-between text-sm">
                <span className="text-[color:var(--sky-muted)] font-medium">Auto refresh</span>
                <select
                  value={draftSettings.refreshIntervalMinutes}
                  onChange={(e) => setDraftSettings(prev => ({ ...prev, refreshIntervalMinutes: Number.parseInt(e.target.value, 10) }))}
                  className="bg-[color:var(--sky-card)] border border-[color:var(--sky-border)] rounded-xl text-sm sky-mono px-3 py-1.5 text-[color:var(--sky-fg)] focus:outline-none cursor-pointer"
                  aria-label="Forecast auto refresh interval"
                >
                  <option value={5}>5 min</option>
                  <option value={10}>10 min</option>
                  <option value={15}>15 min</option>
                  <option value={30}>30 min</option>
                  <option value={60}>60 min</option>
                </select>
              </div>

              {isInSwitzerland(weatherData.lat, weatherData.lon) && (
                <div className="flex items-center justify-between text-sm border-t border-[color:var(--sky-border)] pt-3">
                  <span className="text-[color:var(--sky-muted)]">Forecast model</span>
                  <label className="relative inline-flex items-center cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={draftSettings.swissModel !== false}
                      onChange={(e) => setDraftSettings(prev => ({ ...prev, swissModel: e.target.checked }))}
                      className="sr-only peer"
                      aria-label="Forecast model"
                    />
                    <div className="w-8 h-4 bg-[color:var(--sky-card-2)] rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-0.5 after:left-[2px] after:bg-[color:var(--sky-fg)] after:rounded-full after:h-3 after:w-3 after:transition-all peer-checked:bg-sky-500" />
                  </label>
                </div>
              )}

              <div className="space-y-2 border-t border-[color:var(--sky-border)] pt-3">
                <span className="text-[10px] font-bold text-[color:var(--sky-dim)] tracking-wider uppercase block">
                  Timeline Astro Events
                </span>

                <div className="flex items-center justify-between text-sm">
                  <span className="text-[color:var(--sky-muted)]">Sunrise / Sunset</span>
                  <label className="relative inline-flex items-center cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={draftSettings.showSunriseSunset}
                      onChange={(e) => setDraftSettings(prev => ({ ...prev, showSunriseSunset: e.target.checked }))}
                      className="sr-only peer"
                    />
                    <div className="w-8 h-4 bg-[color:var(--sky-card-2)] rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-0.5 after:left-[2px] after:bg-[color:var(--sky-fg)] after:rounded-full after:h-3 after:w-3 after:transition-all peer-checked:bg-sky-500" />
                  </label>
                </div>

                <div className="flex items-center justify-between text-sm">
                  <span className="text-[color:var(--sky-muted)]">Moonrise / Moonset</span>
                  <label className="relative inline-flex items-center cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={draftSettings.showMoonriseMoonset}
                      onChange={(e) => setDraftSettings(prev => ({ ...prev, showMoonriseMoonset: e.target.checked }))}
                      className="sr-only peer"
                    />
                    <div className="w-8 h-4 bg-[color:var(--sky-card-2)] rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-0.5 after:left-[2px] after:bg-[color:var(--sky-fg)] after:rounded-full after:h-3 after:w-3 after:transition-all peer-checked:bg-sky-500" />
                  </label>
                </div>
              </div>

              <div className="border-t border-[color:var(--sky-border)] pt-3 space-y-3">
                <span className="text-[10px] font-bold text-[color:var(--sky-dim)] tracking-wider uppercase block">
                  Advanced
                </span>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-[color:var(--sky-muted)] font-medium">Weather Provider</span>
                    <select
                      value={draftSettings.provider}
                      onChange={(e) => setDraftSettings(prev => ({ ...prev, provider: e.target.value as any }))}
                      className="bg-[color:var(--sky-card)] border border-[color:var(--sky-border)] rounded-xl text-sm sky-mono px-3 py-1.5 text-[color:var(--sky-fg)] focus:outline-none cursor-pointer"
                    >
                      <option value="auto">Auto (Keyless)</option>
                      <option value="openweather">OpenWeather</option>
                      <option value="meteoswiss">MeteoSwiss</option>
                      <option value="nws">NWS (US)</option>
                      <option value="arpae">Open-Meteo</option>
                    </select>
                  </div>
                </div>

                <div className="space-y-2 border-t border-[color:var(--sky-border)] pt-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[color:var(--sky-muted)]">OpenWeather API Key</span>
                    {draftSettings.apiKey && (
                      <button
                        type="button"
                        onClick={() => setDraftSettings(prev => ({ ...prev, apiKey: '' }))}
                        className="text-[10px] text-red-400 hover:underline cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <input
                    type="password"
                    placeholder="Paste API key..."
                    value={draftSettings.apiKey}
                    onChange={(e) => setDraftSettings(prev => ({ ...prev, apiKey: e.target.value.trim() }))}
                    className="w-full text-sm bg-[color:var(--sky-card)] border border-[color:var(--sky-border)] rounded-xl px-3 py-2 text-[color:var(--sky-fg)] placeholder-[color:var(--sky-dim)] focus:outline-none"
                  />
                </div>
              </div>
              </div>
              <div className="px-5 pb-4 pt-2">
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={handleSaveSettings}
                  className="h-12 w-full rounded-2xl bg-sky-500 text-base font-semibold text-white cursor-pointer"
                  title="Save changes (Enter)"
                  aria-label="Save settings changes"
                >
                  Save
                </button>
              </div>
            </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* LOCATIONS DRAWER */}
      <AnimatePresence>
        {showLocations && (
          <LocationsScreen
            dataLayer={dataLayer}
            onClose={() => setShowLocations(false)}
          />
        )}
      </AnimatePresence>

      {/* Warning banner */}
      {fetchWarnings.length > 0 && (
        <div className="mx-4 mt-2 p-3 bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-xl flex items-start justify-between gap-2">
          <div className="flex items-start gap-2 min-w-0">
            <Info size={13} className="text-amber-500 shrink-0 mt-0.5" />
            <div className="min-w-0">
              {fetchWarnings.map((w, i) => (
                <p key={i} className="leading-tight">{w}</p>
              ))}
            </div>
          </div>
          {onDismissWarnings && (
            <button
              onClick={onDismissWarnings}
              type="button"
              className="p-0.5 hover:bg-amber-100 rounded text-amber-500 transition cursor-pointer shrink-0"
              aria-label="Dismiss warning"
            >
              <X size={13} />
            </button>
          )}
        </div>
      )}

      {/* Error banner */}
      {errorMsg && (
        <div className="mx-4 mt-2 p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Info size={13} className="text-red-400 shrink-0" />
            <span className="leading-tight">{errorMsg}</span>
          </div>
          {onDismissError && (
            <button
              onClick={onDismissError}
              type="button"
              className="p-0.5 hover:bg-red-100 rounded text-red-400 transition cursor-pointer shrink-0"
              aria-label="Dismiss error"
            >
              <X size={13} />
            </button>
          )}
        </div>
      )}

      {!overlayMode && (
        <>
          {/* HERO: temperature left, icon right */}
          <div
            onClick={onSelectNow}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onSelectNow?.()}
            role="button"
            tabIndex={0}
            className="px-4 pt-1.5 pb-2 flex items-center justify-between cursor-pointer"
            aria-label="Jump to current conditions"
          >
            <div className="flex flex-col min-w-0">
              <div className="text-[80px] leading-none font-black tracking-tighter sky-title text-[color:var(--sky-fg)] tabular-nums">
                {convertTemp(current.temp, settings.tempUnit)}°
              </div>
              {weatherData.daily[0] && (
                <div className="flex items-center gap-3 mt-0.5">
                  <span className="sky-mono text-[13px]">
                    <span className="text-[9px] font-bold tracking-widest uppercase text-orange-400 mr-1">High</span>
                    <span className="font-bold text-[color:var(--sky-fg)]">{convertTemp(weatherData.daily[0].tempMax, settings.tempUnit)}°</span>
                  </span>
                  <span className="sky-mono text-[13px]">
                    <span className="text-[9px] font-bold tracking-widest uppercase text-sky-400 mr-1">Low</span>
                    <span className="font-bold text-[color:var(--sky-fg)]">{convertTemp(weatherData.daily[0].tempMin, settings.tempUnit)}°</span>
                  </span>
                </div>
              )}
              <p className="text-[14px] font-bold text-[color:var(--sky-muted)] leading-tight mt-1 max-w-[220px]">
                {buildDescription()}
              </p>
            </div>
            <div className="flex flex-col items-center gap-1 shrink-0 pl-3">
              <WeatherIcon name={current.iconName} size={72} className="text-amber-400" />
              {current.warnings && current.warnings.length > 0 && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onShowWarnings?.(current.warnings || []);
                  }}
                  className="text-red-500 hover:text-red-400 cursor-pointer animate-pulse focus:outline-none flex items-center justify-center p-1 rounded-full hover:bg-red-500/10 transition-colors"
                  aria-label="Show active warnings"
                >
                  <AlertTriangle size={20} />
                </button>
              )}
            </div>
          </div>

          {/* Stat chips – two rows */}
          <div className="px-4 pb-4 flex flex-col gap-2">
            {/* Row 1: chance, rate, wind */}
            <div className="flex gap-2">
              <div className="flex-1 bg-[color:var(--sky-card)] border border-[color:var(--sky-border)] rounded-xl px-2.5 py-2">
                <div className="text-[9px] font-bold tracking-widest uppercase sky-mono text-[color:var(--sky-dim)] leading-none mb-1">Chance</div>
                <div className="text-[13px] font-bold sky-mono text-[color:var(--sky-fg)]">{current.precipProb}%</div>
              </div>
              <div className="flex-1 bg-[color:var(--sky-card)] border border-[color:var(--sky-border)] rounded-xl px-2.5 py-2">
                <div className="text-[9px] font-bold tracking-widest uppercase sky-mono text-[color:var(--sky-dim)] leading-none mb-1">Rate</div>
                <div className="text-[13px] font-bold sky-mono text-[color:var(--sky-fg)]">{convertPrecipAccum(current.precipAccum ?? 0, settings.tempUnit)}</div>
              </div>
              <div className="flex-1 bg-[color:var(--sky-card)] border border-[color:var(--sky-border)] rounded-xl px-2.5 py-2">
                <div className="text-[9px] font-bold tracking-widest uppercase sky-mono text-[color:var(--sky-dim)] leading-none mb-1">Wind</div>
                <div className="flex items-center gap-1 text-[13px] font-bold sky-mono text-[color:var(--sky-fg)]">
                  <WindDirectionArrow deg={current.windSpeed <= 0 ? 0 : current.windDeg} size={10} transition />
                  {convertWindSpeed(current.windSpeed, settings.windSpeedUnit)} {settings.windSpeedUnit}
                </div>
              </div>
            </div>
            {/* Row 2: humidity, sunrise, sunset */}
            <div className="flex gap-2">
              <div className="flex-1 bg-[color:var(--sky-card)] border border-[color:var(--sky-border)] rounded-xl px-2.5 py-2">
                <div className="text-[9px] font-bold tracking-widest uppercase sky-mono text-[color:var(--sky-dim)] leading-none mb-1">Humidity</div>
                <div className="text-[13px] font-bold sky-mono text-[color:var(--sky-fg)]">{current.humidity}%</div>
              </div>
              {weatherData.daily[0] && (
                <div className="flex-1 bg-[color:var(--sky-card)] border border-[color:var(--sky-border)] rounded-xl px-2.5 py-2">
                  <div className="text-[9px] font-bold tracking-widest uppercase sky-mono text-[color:var(--sky-dim)] leading-none mb-1">Sunrise</div>
                  <div className="text-[13px] font-bold sky-mono text-[color:var(--sky-fg)]">
                    {formatTimeAtLocation(weatherData.daily[0].sunriseTime, settings.clockFormat, tz)}
                  </div>
                </div>
              )}
              {weatherData.daily[0] && (
                <div className="flex-1 bg-[color:var(--sky-card)] border border-[color:var(--sky-border)] rounded-xl px-2.5 py-2">
                  <div className="text-[9px] font-bold tracking-widest uppercase sky-mono text-[color:var(--sky-dim)] leading-none mb-1">Sunset</div>
                  <div className="text-[13px] font-bold sky-mono text-[color:var(--sky-fg)]">
                    {formatTimeAtLocation(weatherData.daily[0].sunsetTime, settings.clockFormat, tz)}
                  </div>
                </div>
              )}
            </div>
          </div>
        </>
      )}

    </div>
  );
};
