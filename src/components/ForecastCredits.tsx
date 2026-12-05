import type { WeatherData } from '../types';
import { providerCatalog } from '../services/weather/providerCatalog';

export function ForecastCredits({ weather }: { weather: WeatherData }) {
  const resolved = weather.resolvedProvider;
  const providers = weather.forecastProviders ?? (resolved && resolved !== 'auto' ? [resolved] : []);
  if (!providers.length) return null;
  const viaOpenMeteo = providers.some((id) => providerCatalog[id].model || providerCatalog[id].viaOpenMeteo);
  const sources = viaOpenMeteo && !providers.includes('arpae') ? [...providers, 'arpae' as const] : providers;
  const creditsOpenMeteo = sources.includes('arpae');

  return (
    <footer className="sky-forecast-credits" aria-label="Forecast data sources">
      Forecast data:{' '}
      {sources.map((id, i) => (
        <span key={id}>
          {i > 0 && ' · '}
          <a href={providerCatalog[id].href}>{providerCatalog[id].label}</a>
        </span>
      ))}
      {creditsOpenMeteo && <>{' · '}<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>{' · Combined and formatted by Skyline'}</>}
    </footer>
  );
}
