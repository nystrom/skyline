/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import type { UserSettings } from './types';
import type { WeatherDataLayer } from './data/weatherDataLayer';
import { useWeatherData } from './ui/useWeatherData';
import { WeatherHeader } from './components/WeatherHeader';
import { ForecastCredits } from './components/ForecastCredits';
import { WeatherIcon } from './components/WeatherIcon';
import { DesignView } from './components/designs/DesignView';
import { formatLocationLabel } from './utils/savedLocation';

type EffectiveTheme = 'dark' | 'light';

function resolveEffectiveTheme(theme: UserSettings['theme']): EffectiveTheme {
  if (theme === 'dark' || theme === 'light') return theme;
  return window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ? 'dark' : 'light';
}

interface AppProps {
  dataLayer: WeatherDataLayer;
}

export default function App({ dataLayer }: AppProps) {
  const { settings, weatherData, weatherLocation, isLoading, errorMsg } = useWeatherData(dataLayer);
  const [colorScheme, setColorScheme] = useState(() => resolveEffectiveTheme(settings.theme));
  const [showCompactConditions, setShowCompactConditions] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const currentConditionsRef = useRef<HTMLDivElement>(null);
  const displayedLabel = weatherLocation ? formatLocationLabel(weatherLocation) : '';
  const requestedLabel = settings.activeLocation ? formatLocationLabel(settings.activeLocation) : settings.city;
  const switchingLocation = !!weatherLocation && weatherLocation.id !== settings.activeLocation?.id;
  const retry = () => void dataLayer.refresh(true);

  useEffect(() => {
    const apply = () => {
      const effective = resolveEffectiveTheme(settings.theme);
      document.documentElement.dataset.theme = effective;
      document.documentElement.classList.toggle('dark', effective === 'dark');
      setColorScheme(effective);
    };
    apply();
    if (settings.theme !== 'system' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', apply);
      return () => media.removeEventListener('change', apply);
    }
    media.addListener(apply);
    return () => media.removeListener(apply);
  }, [settings.theme]);

  useLayoutEffect(() => {
    const hero = currentConditionsRef.current;
    const header = headerRef.current;
    if (!hero || !header) return;
    const update = () => setShowCompactConditions(hero.getBoundingClientRect().bottom <= header.getBoundingClientRect().bottom);
    const resize = new ResizeObserver(update);
    resize.observe(hero);
    resize.observe(header);
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    update();
    return () => {
      resize.disconnect();
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [weatherLocation?.id, !!weatherData]);

  return (
    <div className="sky-dashboard">
      <header id="weather-header-overlay" ref={headerRef}>
        <WeatherHeader weatherData={weatherData} locationLabel={displayedLabel || requestedLabel} settings={settings}
          showCompactConditions={!!weatherData && showCompactConditions} isLoading={isLoading} onRefresh={retry} dataLayer={dataLayer} />
      </header>
      <main className="sky-dashboard-main">
        {errorMsg && (
          <div className="sky-forecast-status is-error" role="alert">
            <div>{errorMsg}{displayedLabel && <div>Showing the last forecast for {displayedLabel}.</div>}</div>
            <button type="button" className="sky-secondary-button" onClick={retry}>Retry</button>
          </div>
        )}
        {isLoading && switchingLocation && requestedLabel && (
          <div className="sky-forecast-status" role="status">Loading the forecast for {requestedLabel}. Showing {displayedLabel} for now.</div>
        )}
        {weatherData ? (
          <div key={weatherLocation?.id}>
            <DesignView weatherData={weatherData} settings={settings} design="v4"
              colorScheme={colorScheme} currentConditionsRef={currentConditionsRef} />
            <ForecastCredits providers={weatherData.forecastProviders ??
              (weatherData.resolvedProvider && weatherData.resolvedProvider !== 'auto' ? [weatherData.resolvedProvider] : [])} />
          </div>
        ) : (
          <section className="sky-empty-forecast" aria-label="Forecast">
            <WeatherIcon name="sun" size={32} className={isLoading ? 'animate-spin-slow' : undefined} />
            <h1>Skyline</h1>
            {isLoading && <p role="status">{requestedLabel ? `Loading the forecast for ${requestedLabel}…` : 'Finding your location…'}</p>}
            {!isLoading && <p>Choose a location in the header to see its forecast.</p>}
          </section>
        )}
      </main>
    </div>
  );
}
