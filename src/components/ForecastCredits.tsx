import type { ForecastProvider } from '../types';
import { providerCatalog } from '../services/weather/providerCatalog';

export function ForecastCredits({ providers, label = 'Forecast data sources' }: {
  providers: ForecastProvider[];
  label?: string;
}) {
  if (!providers.length) return null;
  const viaOpenMeteo = providers.some((id) => providerCatalog[id].model || providerCatalog[id].viaOpenMeteo);
  const sources = viaOpenMeteo && !providers.includes('arpae') ? [...providers, 'arpae' as const] : providers;
  const creditsOpenMeteo = sources.includes('arpae');

  return (
    <footer className="sky-forecast-credits" aria-label={label}>
      Forecast data:{' '}
      {sources.map((id, i) => (
        <span key={id}>
          {i > 0 && ' · '}
          <a href={providerCatalog[id].href}>{providerCatalog[id].label}</a>
        </span>
      ))}
      {(creditsOpenMeteo || sources.includes('yr')) && <>{' · '}<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a></>}
      {sources.includes('meteireann') && <>{' · '}<a href="https://www.met.ie/cms/assets/uploads/2018/05/Met-%C3%89ireann-Open-Data-Custom-Licence_Final.odt">Met Éireann Open Data Licence</a></>}
      {(creditsOpenMeteo || sources.includes('meteireann') || sources.includes('yr')) && ' · Combined and formatted by Skyline'}
    </footer>
  );
}
