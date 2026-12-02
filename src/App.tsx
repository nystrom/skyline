/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect } from 'react';
import type { UserSettings, WeatherWarning } from './types';
import type { WeatherDataLayer } from './data/weatherDataLayer';
import { useWeatherData } from './ui/useWeatherData';
import { WeatherHeader } from './components/WeatherHeader';
import { formatTimeAtLocation } from './utils/unitConverter';
import { WeatherIcon } from './components/WeatherIcon';
import { AnimatePresence, motion } from 'motion/react';
import { AlertTriangle, X } from 'lucide-react';
import { DesignView } from './components/designs/DesignView';

type EffectiveTheme = 'dark' | 'light';

function resolveEffectiveTheme(theme: UserSettings['theme']): EffectiveTheme {
  if (theme === 'dark' || theme === 'light') return theme;
  return window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ? 'dark' : 'light';
}

function applyThemeToDocument(effective: EffectiveTheme) {
  const root = document.documentElement;
  root.dataset.theme = effective;
  if (effective === 'dark') root.classList.add('dark');
  else root.classList.remove('dark');
}

interface AppProps {
  dataLayer: WeatherDataLayer;
}

export default function App({ dataLayer }: AppProps) {
  const { settings, weatherData, dataSource, isLoading, errorMsg } = useWeatherData(dataLayer);
  const [selectedWarnings, setSelectedWarnings] = useState<WeatherWarning[] | null>(null);
  const [colorScheme, setColorScheme] = useState<EffectiveTheme>(() => resolveEffectiveTheme(settings.theme));
  const updateSettings = (changes: Partial<UserSettings>) => dataLayer.updateSettings(changes);

  useEffect(() => {
    const apply = () => {
      const next = resolveEffectiveTheme(settings.theme);
      applyThemeToDocument(next);
      setColorScheme(next);
    };
    apply();

    if (settings.theme !== 'system') return;
    if (typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(prefers-color-scheme: dark)');

    const onChange = () => apply();
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    }

    // Safari fallback
    const legacy = mql as unknown as { addListener: (cb: () => void) => void; removeListener: (cb: () => void) => void };
    legacy.addListener(onChange);
    return () => legacy.removeListener(onChange);
  }, [settings.theme]);

  const displayData = weatherData;

  return (
    <div
      id="app-root-container"
      className="sky-app min-h-screen flex justify-center items-start md:items-center md:py-8 antialiased"
    >
      <div
        id="phone-skin-container"
        className="sky-phone w-full max-w-sm flex flex-col min-h-screen md:min-h-0 md:max-h-[820px] md:rounded-3xl overflow-hidden relative"
      >
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden relative">
          {displayData ? (
            <div
              id="weather-timeline-container"
              key={`${displayData.lat},${displayData.lon}`}
              className="flex-1 min-h-0 overflow-y-auto scrollbar-none relative z-10"
            >
              <div className="relative min-h-dvh" style={{ background: 'var(--v4-sky, transparent)' }}>
                <div id="weather-header-overlay" className="sticky top-0 z-50">
                  <WeatherHeader
                    weatherData={displayData}
                    settings={settings}
                    updateSettings={updateSettings}
                    isLoading={isLoading}
                    onRefresh={() => void dataLayer.refresh()}
                    errorMsg={null}
                    dataSource={dataSource}
                    onSelectNow={() => {}}
                    onShowWarnings={(warnings) => setSelectedWarnings(warnings)}
                    dataLayer={dataLayer}
                    overlayMode
                  />
                </div>
                <DesignView
                  weatherData={displayData}
                  settings={settings}
                  design="v4"
                  colorScheme={colorScheme}
                  onWarningTap={(ws) => setSelectedWarnings(ws)}
                  onSwissModel={(enabled) => updateSettings({ swissModel: enabled })}
                />
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center min-h-[400px]">
              <div className="flex items-center gap-2">
                <WeatherIcon name="sun" size={22} className="animate-spin-slow text-[color:var(--sky-accent)]" />
                <span className="sky-title text-lg font-bold tracking-tight text-[color:var(--sky-fg)]">
                  Skyline
                </span>
              </div>
              {errorMsg && (
                <p className="mt-4 max-w-xs text-sm text-[color:var(--sky-muted)]">{errorMsg}</p>
              )}
            </div>
          )}

          <AnimatePresence>
            {selectedWarnings && selectedWarnings.length > 0 && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setSelectedWarnings(null)}
                className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4"
              >
                <motion.div
                  initial={{ scale: 0.95, y: 15 }}
                  animate={{ scale: 1, y: 0 }}
                  exit={{ scale: 0.95, y: 15 }}
                  drag="y"
                  dragConstraints={{ top: 0, bottom: 0 }}
                  dragElastic={{ top: 0.1, bottom: 0.4 }}
                  dragMomentum={false}
                  onDragEnd={(_, info) => {
                    if (info.velocity.y > 400 || info.offset.y > 80) setSelectedWarnings(null);
                  }}
                  onClick={(e) => e.stopPropagation()}
                  className="bg-[color:var(--sky-bg)] border border-[color:var(--sky-border)] w-full max-w-sm rounded-3xl p-6 shadow-2xl flex flex-col max-h-[70%] overflow-hidden relative"
                >
                  <div className="flex items-center justify-between pb-4 border-b border-[color:var(--sky-border)] shrink-0">
                    <div className="flex items-center gap-2 text-red-500">
                      <AlertTriangle size={20} className="animate-pulse" />
                      <span className="sky-title text-base font-black tracking-tight uppercase">
                        Weather Alerts
                      </span>
                    </div>
                    <button
                      onClick={() => setSelectedWarnings(null)}
                      className="p-1 rounded-full hover:bg-[color:var(--sky-card)] text-[color:var(--sky-muted)] cursor-pointer"
                      aria-label="Close warnings"
                    >
                      <X size={18} />
                    </button>
                  </div>

                  <div className="flex-1 overflow-y-auto pt-4 space-y-4 pr-1 scrollbar-none">
                    {selectedWarnings.map((w, idx) => (
                      <div key={idx} className="bg-[color:var(--sky-card)] border border-[color:var(--sky-border)] rounded-2xl p-4 space-y-2">
                        <div className="flex justify-between items-start gap-2">
                          <h4 className="text-red-500 font-extrabold text-[14px] leading-tight capitalize">
                            {w.event}
                          </h4>
                          {w.severity && w.severity !== 'unknown' && (
                            <span className={`text-[8px] font-extrabold tracking-widest uppercase sky-mono px-1.5 py-0.5 rounded border ${
                              w.severity === 'extreme' ? 'bg-red-500/10 text-red-500 border-red-500/20' :
                              w.severity === 'severe' ? 'bg-orange-500/10 text-orange-500 border-orange-500/20' :
                              'bg-yellow-500/10 text-yellow-500 border-yellow-500/20'
                            }`}>
                              {w.severity}
                            </span>
                          )}
                        </div>
                        <p className="text-[10px] sky-mono text-[color:var(--sky-dim)] leading-tight">
                          Issued by: {w.sender || 'Unknown Agency'}
                        </p>
                        <p className="text-[10px] sky-mono text-[color:var(--sky-dim)] leading-tight">
                          {formatTimeAtLocation(w.starts, settings.clockFormat, {
                            timeZone: displayData?.timeZone,
                            offsetMinutes: displayData?.timeZoneOffsetMinutes
                          })} - {formatTimeAtLocation(w.ends, settings.clockFormat, {
                            timeZone: displayData?.timeZone,
                            offsetMinutes: displayData?.timeZoneOffsetMinutes
                          })}
                        </p>
                        <div className="text-[12px] font-medium leading-relaxed text-[color:var(--sky-fg)] whitespace-pre-wrap pt-2 border-t border-[color:var(--sky-border)]/50">
                          {w.description}
                        </div>
                      </div>
                    ))}
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}
