import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import type { WxDayForecast, WxHour, WxIconType, WxScenario } from './wxTypes';
import { fmtTemp } from './wxUtils';
import { convertWindSpeed } from '../../utils/unitConverter';
import type { UserSettings, WeatherWarning } from '../../types';

const HOURLY_VISIBLE = 48;
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Display", system-ui, sans-serif';
const MONO = '"SF Mono", "Menlo", ui-monospace, monospace';

const COND_LABEL: Record<string, string> = {
  clear: 'Clear', 'clear-night': 'Clear', partly: 'Partly cloudy', 'partly-night': 'Partly cloudy',
  cloudy: 'Cloudy', fog: 'Fog', drizzle: 'Drizzle', rain: 'Rain', heavy: 'Heavy rain', storm: 'Storm', snow: 'Snow',
};

const DIR_DEG: Record<string, number> = {
  N: 180, NNE: 202, NE: 225, ENE: 247, E: 270, ESE: 292, SE: 315, SSE: 337,
  S: 0, SSW: 22, SW: 45, WSW: 67, W: 90, WNW: 112, NW: 135, NNW: 157,
};

// ── hex color interpolation ───────────────────────────────────────────────────

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b]
    .map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0'))
    .join('');
}

function lerpHex(a: string, b: string, t: number): string {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  return rgbToHex(ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t);
}

// ── sky theme system ──────────────────────────────────────────────────────────

type GradStops = [string, string, string, string];

interface SkyTheme {
  stops: GradStops;
  lightBg: boolean;
}

function blendSky(a: SkyTheme, b: SkyTheme, t: number): SkyTheme {
  return {
    stops: a.stops.map((c, i) => lerpHex(c, b.stops[i], t)) as GradStops,
    lightBg: t < 0.5 ? a.lightBg : b.lightBg,
  };
}

function makeGrad(stops: GradStops): string {
  return `linear-gradient(170deg, ${stops[0]} 0%, ${stops[1]} 33%, ${stops[2]} 66%, ${stops[3]} 100%)`;
}

// Clear sky: Solarized Dark at night → warm dawn/sunrise → Solarized Light midday → golden/sunset
const SKY_CN: SkyTheme = { stops: ['#001520', '#002b36', '#073642', '#0d3f4e'], lightBg: false };
const SKY_DA: SkyTheme = { stops: ['#1e0a38', '#7a2c10', '#c86020', '#f5b050'], lightBg: false };
const SKY_SR: SkyTheme = { stops: ['#1a4a8a', '#c85000', '#e07000', '#f8d890'], lightBg: false };
const SKY_MN: SkyTheme = { stops: ['#1868aa', '#2888cc', '#80b8d8', '#f0e8d0'], lightBg: false };
const SKY_DY: SkyTheme = { stops: ['#156098', '#268bd2', '#6ab8da', '#eee8d5'], lightBg: true  };
const SKY_GL: SkyTheme = { stops: ['#1a4888', '#c84800', '#e07000', '#f8e090'], lightBg: false };
const SKY_SS: SkyTheme = { stops: ['#1a2868', '#8a3400', '#cc5000', '#f0b050'], lightBg: false };
const SKY_DK: SkyTheme = { stops: ['#0f0828', '#4a2070', '#88400a', '#c88030'], lightBg: false };

// Overcast/fog: muted gray day, near-black night
const SKY_CLD: SkyTheme = { stops: ['#4a6070', '#6a7e88', '#8a9ea8', '#b8ccd4'], lightBg: false };
const SKY_CLN: SkyTheme = { stops: ['#0c1418', '#141e24', '#1e2a30', '#25333a'], lightBg: false };

// Rain: gray day progressively darker for heavier precip; near-black night
const SKY_RL:  SkyTheme = { stops: ['#485e68', '#607880', '#7a9098', '#9aacb4'], lightBg: false };
const SKY_RM:  SkyTheme = { stops: ['#354850', '#485e68', '#607880', '#7a9098'], lightBg: false };
const SKY_RH:  SkyTheme = { stops: ['#1e2e36', '#2c3e48', '#3c5060', '#4a6070'], lightBg: false };
const SKY_RLN: SkyTheme = { stops: ['#0a0d0f', '#131a1c', '#1d2428', '#242e30'], lightBg: false };
const SKY_RHN: SkyTheme = { stops: ['#050608', '#090d0f', '#0e1316', '#131a1c'], lightBg: false };

// Snow: white/ice blue day, midnight blue night
const SKY_SND: SkyTheme = { stops: ['#a8c0cc', '#c0d4de', '#dde8ee', '#f0f7fc'], lightBg: true  };
const SKY_SNN: SkyTheme = { stops: ['#06080e', '#0a1220', '#0f1c32', '#162440'], lightBg: false };

function rainSkyPair(cond: WxIconType): { day: SkyTheme; night: SkyTheme } {
  if (cond === 'storm' || cond === 'heavy') return { day: SKY_RH, night: SKY_RHN };
  if (cond === 'rain') return { day: SKY_RM, night: SKY_RLN };
  return { day: SKY_RL, night: SKY_RLN };
}

function applyScheme(sky: SkyTheme, scheme: 'light' | 'dark'): SkyTheme {
  if (scheme === 'light') return sky.lightBg ? sky : blendSky(sky, SKY_DY, 0.62);
  return sky.lightBg ? blendSky(sky, SKY_CN, 0.62) : sky;
}

function blendDayNight(
  day: SkyTheme, night: SkyTheme,
  srMin: number, ssMin: number, nowMin: number, trans: number,
): SkyTheme {
  if (nowMin < srMin - trans) return night;
  if (nowMin < srMin + trans) return blendSky(night, day, (nowMin - (srMin - trans)) / (2 * trans));
  if (nowMin < ssMin - trans) return day;
  if (nowMin < ssMin + trans) return blendSky(day, night, (nowMin - (ssMin - trans)) / (2 * trans));
  return night;
}

function computeSkyTheme(
  cond: WxIconType, srMin: number, ssMin: number, nowMin: number,
): SkyTheme {
  const isRain = cond === 'rain' || cond === 'heavy' || cond === 'storm';
  const isSnow = cond === 'snow';
  const isCloudy = cond === 'cloudy' || cond === 'fog';

  if (isRain) {
    const { day, night } = rainSkyPair(cond);
    return blendDayNight(day, night, srMin, ssMin, nowMin, 60);
  }
  if (isSnow) return blendDayNight(SKY_SND, SKY_SNN, srMin, ssMin, nowMin, 60);
  if (isCloudy) return blendDayNight(SKY_CLD, SKY_CLN, srMin, ssMin, nowMin, 60);

  // Clear/partly: smooth transitions through the full day arc
  const D90   = srMin - 90;
  const D30   = srMin - 30;
  const SR40  = srMin + 40;
  const SR100 = srMin + 100;
  const DAY_E = ssMin - 100;
  const GH    = ssMin - 40;
  const SS40  = ssMin + 40;
  const DK    = ssMin + 90;

  if (nowMin <= D90)   return SKY_CN;
  if (nowMin <= D30)   return blendSky(SKY_CN, SKY_DA, (nowMin - D90)   / (D30   - D90));
  if (nowMin <= srMin) return blendSky(SKY_DA, SKY_SR, (nowMin - D30)   / (srMin - D30));
  if (nowMin <= SR40)  return blendSky(SKY_SR, SKY_MN, (nowMin - srMin) / (SR40  - srMin));
  if (nowMin <= SR100) return blendSky(SKY_MN, SKY_DY, (nowMin - SR40)  / (SR100 - SR40));
  if (nowMin <= DAY_E) return SKY_DY;
  if (nowMin <= GH)    return blendSky(SKY_DY, SKY_GL, (nowMin - DAY_E) / (GH    - DAY_E));
  if (nowMin <= ssMin) return blendSky(SKY_GL, SKY_SS, (nowMin - GH)    / (ssMin - GH));
  if (nowMin <= SS40)  return blendSky(SKY_SS, SKY_DK, (nowMin - ssMin) / (SS40  - ssMin));
  if (nowMin <= DK)    return blendSky(SKY_DK, SKY_CN, (nowMin - SS40)  / (DK    - SS40));
  return SKY_CN;
}

// ── derived UI theme ──────────────────────────────────────────────────────────

interface V4Theme {
  grad: string;
  fg: string;
  fgMuted: string;
  fgDim: string;
  divider: string;
  glass: CSSProperties;
  accentBlue: string;
  barGrad: string;
  rangeBg: string;
  trackBg: string;
  curveColor: string;
  curveFill: string;
  lightBg: boolean;
}

function deriveV4Theme(sky: SkyTheme): V4Theme {
  const grad = makeGrad(sky.stops);
  if (sky.lightBg) {
    return {
      grad,
      fg: 'rgba(7,54,66,0.95)',
      fgMuted: 'rgba(7,54,66,0.68)',
      fgDim: 'rgba(7,54,66,0.42)',
      divider: 'rgba(7,54,66,0.08)',
      glass: {
        background: '#f7f1e4',
        border: '1px solid rgba(7,54,66,0.12)',
      },
      accentBlue: '#1562a8',
      barGrad: 'linear-gradient(90deg, #1562a8, #268bd2)',
      rangeBg: 'rgba(7,54,66,0.10)',
      trackBg: 'rgba(7,54,66,0.12)',
      curveColor: '#1a72b8',
      curveFill: '#268bd2',
      lightBg: true,
    };
  }
  return {
    grad,
    fg: 'rgba(224,238,255,0.96)',
    fgMuted: 'rgba(205,228,255,0.85)',
    fgDim: 'rgba(255,255,255,0.38)',
    divider: 'rgba(255,255,255,0.06)',
    glass: {
      background: '#121a2b',
      border: '1px solid rgba(255,255,255,0.14)',
    },
    accentBlue: '#68c8ff',
    barGrad: 'linear-gradient(90deg, #4490c0, #5ec4ff)',
    rangeBg: 'rgba(255,255,255,0.10)',
    trackBg: 'rgba(255,255,255,0.12)',
    curveColor: '#4da8e8',
    curveFill: '#5bbeff',
    lightBg: false,
  };
}

// ── icon helpers ──────────────────────────────────────────────────────────────

function weatherIcon(cond: WxIconType | string, size: number): ReactElement {
  const sw = Math.max(1.5, size / 20);
  let inner = '';
  switch (cond) {
    case 'clear':
      inner = `<circle cx="32" cy="32" r="13" fill="rgba(255,215,80,0.22)" stroke="#ffd750" stroke-width="${sw}"/><g stroke="#ffd750" stroke-width="${sw}" stroke-linecap="round"><line x1="32" y1="8" x2="32" y2="14"/><line x1="32" y1="50" x2="32" y2="56"/><line x1="8" y1="32" x2="14" y2="32"/><line x1="50" y1="32" x2="56" y2="32"/><line x1="15.5" y1="15.5" x2="19.8" y2="19.8"/><line x1="44.2" y1="44.2" x2="48.5" y2="48.5"/><line x1="48.5" y1="15.5" x2="44.2" y2="19.8"/><line x1="19.8" y1="44.2" x2="15.5" y2="48.5"/></g>`;
      break;
    case 'clear-night':
      inner = `<path d="M38 12 C26 14 18 23 18 34 C18 46 28 55 40 54 C48 53 54 48 56 41 C50 44 42 43 37 38 C30 32 29 22 34 15 C35.5 13 36.8 12.3 38 12 Z" fill="rgba(160,185,255,0.15)" stroke="rgba(160,185,255,0.85)" stroke-width="${sw}" stroke-linejoin="round"/><circle cx="48" cy="16" r="1.8" fill="rgba(200,215,255,0.8)"/><circle cx="54" cy="22" r="1.2" fill="rgba(200,215,255,0.6)"/><circle cx="44" cy="8" r="1.4" fill="rgba(200,215,255,0.7)"/>`;
      break;
    case 'partly':
    case 'partly-night':
      inner = `<circle cx="25" cy="23" r="10" fill="rgba(255,215,80,0.18)" stroke="#ffd750" stroke-width="${sw}"/><g stroke="#ffd750" stroke-width="${sw * 0.85}" stroke-linecap="round"><line x1="25" y1="7" x2="25" y2="12"/><line x1="10" y1="23" x2="15" y2="23"/><line x1="13.5" y1="11.5" x2="16.7" y2="14.7"/><line x1="36.5" y1="11.5" x2="33.3" y2="14.7"/></g><path d="M52 50 H22 C16.5 50 12 45.5 12 40 C12 34.5 16.5 30 22 30 C22.5 30 23 30.05 23.5 30.1 C24.5 25.5 28.6 22 33.5 22 C39.3 22 44 26.7 44 32.5 C44 32.9 44 33.3 43.95 33.7 C47.4 34.2 50 37.1 50 40.6 C50 46 52 50 52 50 Z" fill="rgba(220,235,255,0.16)" stroke="rgba(220,235,255,0.72)" stroke-width="${sw}"/>`;
      break;
    case 'cloudy':
      inner = `<path d="M54 44 H18 C11.4 44 6 38.6 6 32 C6 25.4 11.4 20 18 20 C18.6 20 19.2 20.06 19.8 20.15 C21.5 14.4 26.8 10 33 10 C40.7 10 47 16.3 47 24 C47 24.6 46.97 25.2 46.9 25.8 C51.4 26.7 55 30.7 55 35.5 C55 40.2 54 44 54 44 Z" fill="rgba(200,220,255,0.14)" stroke="rgba(200,220,255,0.68)" stroke-width="${sw}" stroke-linejoin="round"/>`;
      break;
    case 'drizzle':
    case 'rain':
      inner = `<path d="M50 36 H18 C12.5 36 8 31.5 8 26 C8 20.5 12.5 16 18 16 C18.5 16 19 16.04 19.5 16.12 C21 10.9 25.8 7 31.5 7 C38.4 7 44 12.6 44 19.5 C44 20 43.97 20.5 43.9 21 C47.9 21.8 51 25.4 51 29.7 C51 33.2 50 36 50 36 Z" fill="rgba(180,215,255,0.14)" stroke="rgba(180,215,255,0.70)" stroke-width="${sw}" stroke-linejoin="round"/><g stroke="#78ccff" stroke-width="${sw}" stroke-linecap="round"><line x1="22" y1="43" x2="20" y2="51"/><line x1="32" y1="43" x2="30" y2="51"/><line x1="42" y1="43" x2="40" y2="51"/><line x1="27" y1="47" x2="25" y2="55"/><line x1="37" y1="47" x2="35" y2="55"/></g>`;
      break;
    case 'heavy':
      inner = `<path d="M50 33 H18 C12.5 33 8 28.5 8 23 C8 17.5 12.5 13 18 13 C18.5 13 19 13.04 19.5 13.12 C21 7.9 25.8 4 31.5 4 C38.4 4 44 9.6 44 16.5 C44 17 43.97 17.5 43.9 18 C47.9 18.8 51 22.4 51 26.7 C51 30 50 33 50 33 Z" fill="rgba(120,180,240,0.16)" stroke="rgba(120,180,240,0.72)" stroke-width="${sw}" stroke-linejoin="round"/><g stroke="#78ccff" stroke-width="${sw * 1.2}" stroke-linecap="round"><line x1="20" y1="40" x2="17" y2="52"/><line x1="30" y1="40" x2="27" y2="52"/><line x1="40" y1="40" x2="37" y2="52"/><line x1="25" y1="46" x2="22" y2="58"/><line x1="35" y1="46" x2="32" y2="58"/><line x1="45" y1="40" x2="42" y2="52"/></g>`;
      break;
    case 'storm':
      inner = `<path d="M52 33 H18 C12.5 33 8 28.5 8 23 C8 17.5 12.5 13 18 13 C18.5 13 19 13.04 19.5 13.12 C21 7.9 25.8 4 31.5 4 C38.4 4 44 9.6 44 16.5 C44 17 43.97 17.5 43.9 18 C47.9 18.8 52 22.4 52 26.7 C52 30 52 33 52 33 Z" fill="rgba(80,95,130,0.24)" stroke="rgba(180,200,240,0.52)" stroke-width="${sw}" stroke-linejoin="round"/><polyline points="34,36 28,46 33,46 26,58 38,44 32,44 38,36" fill="rgba(255,210,50,0.18)" stroke="#ffd832" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round"/>`;
      break;
    case 'snow':
      inner = `<path d="M50 30 H18 C12.5 30 8 25.5 8 20 C8 14.5 12.5 10 18 10 C18.5 10 19 10.04 19.5 10.12 C21 4.9 25.8 1 31.5 1 C38.4 1 44 6.6 44 13.5 C44 14 43.97 14.5 43.9 15 C47.9 15.8 51 19.4 51 23.7 C51 27 50 30 50 30 Z" fill="rgba(200,230,255,0.16)" stroke="rgba(220,236,255,0.8)" stroke-width="${sw}" stroke-linejoin="round"/><g stroke="rgba(230,242,255,0.95)" stroke-width="${sw * 0.7}" stroke-linecap="round"><line x1="22" y1="38" x2="22" y2="50"/><line x1="17" y1="41" x2="27" y2="47"/><line x1="27" y1="41" x2="17" y2="47"/><line x1="36" y1="40" x2="36" y2="52"/><line x1="31" y1="43" x2="41" y2="49"/><line x1="41" y1="43" x2="31" y2="49"/><line x1="48" y1="36" x2="48" y2="46"/><line x1="44" y1="38" x2="52" y2="44"/><line x1="52" y1="38" x2="44" y2="44"/></g>`;
      break;
    case 'fog':
      inner = `<g stroke="rgba(220,230,240,0.9)" stroke-width="${sw * 1.4}" stroke-linecap="round"><path d="M10 24 H40"/><path d="M18 32 H54"/><path d="M8 40 H46"/><path d="M22 48 H50"/></g>`;
      break;
    default:
      inner = `<circle cx="32" cy="32" r="12" fill="rgba(200,225,255,0.14)" stroke="rgba(200,225,255,0.58)" stroke-width="${size / 20}"/>`;
  }
  return (
    <svg
      width={size} height={size} viewBox="0 0 64 64" fill="none"
      style={{ display: 'block', overflow: 'visible' }}
      dangerouslySetInnerHTML={{ __html: inner }}
    />
  );
}

function WindArrow({ deg, color }: { deg: number; color: string }): ReactElement {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16"
      style={{ display: 'inline-block', transform: `rotate(${deg}deg)`, verticalAlign: 'middle', flexShrink: 0, marginTop: -1 }}>
      <path d="M8 2 L11.2 12 L8 10 L4.8 12 Z" fill={color} />
    </svg>
  );
}

function smoothPath(pts: [number, number][]): string {
  if (pts.length < 2) return '';
  let d = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return d;
}

interface Narrative { headline: string; sub: string }
interface RainSegment { startIdx: number; endIdx: number; peakMm: number; dayLabel: string; startLabel: string; clearLabel: string }

function conditionWord(cond: string): string {
  if (cond === 'fog') return 'Foggy';
  if (cond === 'cloudy') return 'Cloudy';
  if (cond === 'partly' || cond === 'partly-night') return 'Partly cloudy';
  if (cond === 'snow') return 'Snowy';
  if (cond === 'storm') return 'Stormy';
  if (cond === 'heavy') return 'Heavy rain';
  if (cond === 'rain' || cond === 'drizzle') return 'Rainy';
  return 'Clear';
}

function conditionSpell(hours: WxHour[]): Narrative {
  const window = hours.slice(0, 18);
  const first = window[0];
  if (!first) return { headline: 'No forecast available', sub: '' };
  const start = conditionWord(first.cond);
  let end = 0;
  while (end < window.length && conditionWord(window[end].cond) === start) end += 1;
  if (start === 'Clear') {
    return { headline: end >= 12 ? 'Clear through the next half day' : 'Clear for the next few hours', sub: '' };
  }
  const until = window[end];
  const when = until
    ? `until ${until.dayLabel === 'Tomorrow' ? 'tomorrow ' : ''}${until.label}`
    : 'for the next several hours';
  return { headline: `${start} ${when}`, sub: '' };
}

function buildNarrative(hours: WxHour[]): Narrative {
  if (hours.length === 0) return { headline: 'No forecast available', sub: '' };

  const isRainy = (h: WxHour) => h.mm >= 0.2 || h.prob >= 35;

  function precipWord(mm: number): string {
    if (mm >= 6) return 'heavy rain';
    if (mm >= 2) return 'moderate rain';
    if (mm >= 0.2) return 'light rain';
    return 'showers';
  }

  function cap(s: string): string { return s.charAt(0).toUpperCase() + s.slice(1); }

  function tomorrowPhrase(label: string): string {
    const m = /(\d+)(?::\d+)?\s*(AM|PM)?/i.exec(label);
    if (!m) return 'tomorrow';
    const h = parseInt(m[1], 10);
    const ap = (m[2] ?? '').toUpperCase();
    const h24 = ap === 'PM' && h !== 12 ? h + 12 : ap === 'AM' && h === 12 ? 0 : h;
    if (h24 >= 5 && h24 < 12) return 'tomorrow morning';
    if (h24 >= 12 && h24 < 17) return 'tomorrow afternoon';
    if (h24 >= 17 && h24 < 21) return 'tomorrow evening';
    return 'tomorrow night';
  }

  const segments: RainSegment[] = [];
  let inRain = false;
  let segStart = 0;
  for (let i = 0; i <= hours.length; i++) {
    const rainy = i < hours.length && isRainy(hours[i]);
    if (!inRain && rainy) { inRain = true; segStart = i; }
    else if (inRain && !rainy) {
      const seg = hours.slice(segStart, i);
      segments.push({
        startIdx: segStart, endIdx: i - 1,
        peakMm: Math.max(...seg.map((h) => h.mm)),
        dayLabel: hours[segStart].dayLabel,
        startLabel: hours[segStart].label,
        clearLabel: i < hours.length ? hours[i].label : '',
      });
      inRain = false;
    }
  }

  if (segments.length === 0) return conditionSpell(hours);

  const first = segments[0];
  const word = precipWord(first.peakMm);
  const nowRaining = first.startIdx === 0;

  if (nowRaining) {
    if (segments.length >= 2) {
      const second = segments[1];
      if (second.startIdx - first.endIdx <= 3 && second.peakMm >= first.peakMm * 2 && second.peakMm >= 2) {
        return {
          headline: `${cap(word)} now, turning ${precipWord(second.peakMm)} by ${second.startLabel}`,
          sub: second.clearLabel ? `Clearing by ${second.clearLabel}` : '',
        };
      }
    }
    if (!first.clearLabel) return { headline: cap(word), sub: '' };
    const tmrSeg = segments.find((sg) => sg.dayLabel === 'Tomorrow');
    const sub = tmrSeg ? `${cap(precipWord(tmrSeg.peakMm))} again ${tomorrowPhrase(tmrSeg.startLabel)}` : '';
    return { headline: `${cap(word)}, clearing by ${first.clearLabel}`, sub };
  }

  const hoursAway = first.startIdx;
  const isTomorrow = first.dayLabel === 'Tomorrow';
  let timePhrase: string;
  if (isTomorrow) {
    timePhrase = tomorrowPhrase(first.startLabel);
  } else if (hoursAway === 1) {
    timePhrase = 'in about an hour';
  } else if (hoursAway <= 3) {
    timePhrase = `in ${hoursAway}h`;
  } else {
    timePhrase = `around ${first.startLabel}`;
  }

  if (segments.length >= 2 && !isTomorrow) {
    const second = segments[1];
    if (second.dayLabel !== 'Tomorrow' && second.peakMm >= first.peakMm * 2 && second.peakMm >= 2) {
      return {
        headline: `${cap(word)} ${timePhrase}, heavier by ${second.startLabel}`,
        sub: second.clearLabel ? `Clearing by ${second.clearLabel}` : '',
      };
    }
  }

  if (!isTomorrow && first.clearLabel) {
    const tmrSeg = segments.find((sg) => sg.dayLabel === 'Tomorrow');
    if (tmrSeg) {
      return {
        headline: `${cap(word)} ${timePhrase}, clearing by ${first.clearLabel}`,
        sub: `${cap(precipWord(tmrSeg.peakMm))} ${tomorrowPhrase(tmrSeg.startLabel)}`,
      };
    }
  }

  return { headline: `${cap(word)} ${timePhrase}`, sub: first.clearLabel ? `Clearing by ${first.clearLabel}` : '' };
}

function Label({ children, color }: { children: ReactNode; color: string }): ReactElement {
  return (
    <div style={{ fontSize: 9, fontFamily: MONO, textTransform: 'uppercase', letterSpacing: '0.8px', color }}>
      {children}
    </div>
  );
}

type WindUnit = UserSettings['windSpeedUnit'];
type PrecipUnit = UserSettings['precipUnit'];

export interface HomeV4Props {
  s: WxScenario;
  units: 'C' | 'F';
  windSpeedUnit: WindUnit;
  precipUnit: PrecipUnit;
  colorScheme: 'light' | 'dark';
  showSunriseSunset: boolean;
  showMoonriseMoonset: boolean;
  warnings: WeatherWarning[];
}

type Detail =
  | { kind: 'summary' }
  | { kind: 'hour'; hour: WxHour }
  | { kind: 'day'; day: WxDayForecast };

function windText(ms: number, unit: WindUnit): string {
  return `${convertWindSpeed(ms, unit)} ${unit}`;
}

function precipText(mmh: number, unit: PrecipUnit): string {
  if (unit === 'cm/h') return `${(mmh / 10).toFixed(2)} cm/h`;
  if (unit === 'in/h') return `${(mmh / 25.4).toFixed(2)} in/h`;
  return `${mmh.toFixed(1)} mm/h`;
}

export function HomeV4({
  s, units, windSpeedUnit, precipUnit, colorScheme, showSunriseSunset, showMoonriseMoonset, warnings,
}: HomeV4Props): ReactElement {
  const sky = applyScheme(computeSkyTheme(s.cond, s.sunriseMin, s.sunsetMin, s.nowMin), colorScheme);
  const theme = deriveV4Theme(sky);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const hoursRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const top = sky.stops[0];
    const n = parseInt(top.slice(1), 16);
    const lum = 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
    root.style.setProperty('--v4-sky', theme.grad);
    root.style.setProperty('--v4-sky-top', top);
    root.style.setProperty('--v4-header-fg', lum > 160 ? '#073642' : 'rgba(255,255,255,0.96)');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', top);
    return () => {
      root.style.removeProperty('--v4-sky');
      root.style.removeProperty('--v4-sky-top');
      root.style.removeProperty('--v4-header-fg');
    };
  }, [theme.grad, sky.stops[0], sky.stops[1], sky.stops[2], sky.stops[3]]);

  useEffect(() => {
    if (!detail) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDetail(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detail]);

  const hours = s.hourly.slice(0, HOURLY_VISIBLE);
  const fmt = (c: number) => `${fmtTemp(c, units)}°`;

  const isSevere = !!s.severe;
  const narrative: Narrative = isSevere
    ? { headline: s.severe!.title, sub: s.severe!.sub }
    : buildNarrative(hours);
  const curMm = hours[0]?.mm ?? 0;

  // hourly temp curve, with sunrise and moon columns in the same row
  const HOUR_W = 72;
  const MARK_W = 76;
  const GAP = 6;
  const SVG_H = 48;
  const temps = hours.map((h) => h.t);
  const tMin = Math.min(...temps) - 1;
  const tMax = Math.max(...temps) + 1;
  const mapY = (t: number) => 6 + ((tMax - t) / (tMax - tMin || 1)) * (SVG_H - 12);

  // 7-day range geometry
  const allHi = s.daily.map((d) => d.hiC);
  const allLo = s.daily.map((d) => d.loC);
  const gLo = Math.min(...allLo) - 2;
  const gHi = Math.max(...allHi) + 2;
  const span = gHi - gLo;

  const windDeg = DIR_DEG[s.windDir] ?? s.windDeg ?? 0;

  const nowMs = Date.now();
  const hourlyWindow = hours.length * 60;
  const markers = s.markers.flatMap((marker) => {
    const sun = marker.kind === 'sunrise' || marker.kind === 'sunset';
    if (sun && !showSunriseSunset) return [];
    if (!sun && !showMoonriseMoonset) return [];
    const minutesFromNow = (marker.at - nowMs) / 60000;
    if (minutesFromNow <= 0 || minutesFromNow >= hourlyWindow) return [];
    return [{ ...marker, minutesFromNow }];
  });
  const sortedMarks = [...markers].sort((a, b) => a.minutesFromNow - b.minutesFromNow);
  type TimelineSlot =
    | { type: 'hour'; hour: WxHour; i: number }
    | { type: 'mark'; ev: (typeof sortedMarks)[number] };
  const slots: TimelineSlot[] = [];
  let markCursor = 0;
  hours.forEach((hour, i) => {
    const boundary = (i + 0.5) * 60;
    while (markCursor < sortedMarks.length && sortedMarks[markCursor].minutesFromNow <= boundary) {
      slots.push({ type: 'mark', ev: sortedMarks[markCursor++] });
    }
    slots.push({ type: 'hour', hour, i });
  });
  while (markCursor < sortedMarks.length) slots.push({ type: 'mark', ev: sortedMarks[markCursor++] });

  let cursor = 16;
  const pts: [number, number][] = [];
  const slotLeft: number[] = [];
  for (const slot of slots) {
    const width = slot.type === 'hour' ? HOUR_W : MARK_W;
    slotLeft.push(cursor);
    if (slot.type === 'hour') pts.push([cursor + width / 2, mapY(slot.hour.t)]);
    cursor += width + GAP;
  }
  const trackW = Math.max(cursor + 20, 1);
  const lp = smoothPath(pts);
  const fp = pts.length > 0
    ? `${lp} L ${pts[pts.length - 1][0]} ${SVG_H} L ${pts[0][0]} ${SVG_H} Z`
    : '';

  const sheetBg = theme.lightBg ? '#f6f1e6' : '#121a2b';
  const sheetFg = theme.lightBg ? '#073642' : '#e7f0ff';
  const sheetMuted = theme.lightBg ? 'rgba(7,54,66,0.62)' : 'rgba(231,240,255,0.68)';

  return (
    <div className="v4-page" style={{
      minHeight: '100dvh',
      background: theme.grad,
      fontFamily: FONT,
      color: theme.fg,
      paddingTop: 8,
      paddingBottom: 'calc(96px + env(safe-area-inset-bottom))',
      paddingLeft: 'env(safe-area-inset-left)',
      paddingRight: 'env(safe-area-inset-right)',
      WebkitFontSmoothing: 'antialiased',
    }}>
      <div className="v4-now">
      {/* hero */}
      <div style={{ padding: '10px 16px 0' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, borderRadius: 18, padding: '16px 20px', ...theme.glass }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
              <div className="v4-temp" style={{ fontSize: 100, fontWeight: 900, lineHeight: 1, letterSpacing: -5, color: theme.fg, fontVariantNumeric: 'tabular-nums' }}>
                {fmtTemp(s.tempC, units)}
              </div>
              <div style={{ fontSize: 30, fontWeight: 600, color: theme.accentBlue, marginTop: 12 }}>
                °{units}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 6, fontSize: 13, fontFamily: MONO }}>
              <span style={{ color: theme.fgMuted }}>High {fmt(s.hiC)}</span>
              <span style={{ color: theme.fgDim }}>·</span>
              <span style={{ color: theme.fgDim }}>Low {fmt(s.loC)}</span>
            </div>
            <button
              type="button"
              onClick={() => setDetail({ kind: 'summary' })}
              style={{
                marginTop: 10, padding: 0, border: 'none', background: 'transparent', color: theme.fg,
                font: 'inherit', fontSize: 15, lineHeight: 1.35, textAlign: 'left', cursor: 'pointer', maxWidth: 220,
              }}
            >
              {narrative.headline}
              {narrative.sub ? <div style={{ marginTop: 4, color: theme.fgDim, fontSize: 13 }}>{narrative.sub}</div> : null}
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {weatherIcon(s.cond, 72)}
            <div style={{ fontSize: 16, color: theme.fgMuted, letterSpacing: '-0.2px', textAlign: 'center' }}>
              {s.condLabel}
            </div>
          </div>
        </div>
      </div>

      {/* meta strip: humidity + wind */}
      <div style={{ display: 'flex', margin: '16px 16px 0', borderRadius: 14, overflow: 'hidden', ...theme.glass }}>
        <div style={{ flex: 1, padding: '10px 14px', borderRight: `1px solid ${theme.divider}` }}>
          <Label color={theme.fgDim}>Humidity</Label>
          <div style={{ fontSize: 14, fontWeight: 500, color: theme.fgMuted, marginTop: 3, fontVariantNumeric: 'tabular-nums' }}>
            {s.humidity}%
          </div>
        </div>
        <div style={{ flex: 1, padding: '10px 14px' }}>
          <Label color={theme.fgDim}>Wind</Label>
          <div style={{ fontSize: 14, fontWeight: 500, color: theme.fgMuted, marginTop: 3, display: 'flex', alignItems: 'center', gap: 5 }}>
            <WindArrow deg={windDeg} color={theme.fgMuted} />
            {windText(s.windKmh / 3.6, windSpeedUnit)}
          </div>
        </div>
      </div>

      {/* precip strip: chance + rate */}
      <div style={{ display: 'flex', margin: '8px 16px 0', borderRadius: 14, overflow: 'hidden', ...theme.glass }}>
        <div style={{ flex: 1, padding: '10px 14px', borderRight: `1px solid ${theme.divider}` }}>
          <Label color={theme.fgDim}>Chance</Label>
          <div style={{ fontSize: 14, fontWeight: 500, color: curMm > 0 ? theme.accentBlue : theme.fgMuted, marginTop: 3, fontVariantNumeric: 'tabular-nums' }}>
            {hours[0]?.prob ?? 0}%
          </div>
        </div>
        <div style={{ flex: 1, padding: '10px 14px' }}>
          <Label color={theme.fgDim}>Rate</Label>
          <div style={{ fontSize: 14, fontWeight: 500, color: curMm > 0 ? theme.accentBlue : theme.fgMuted, marginTop: 3, fontVariantNumeric: 'tabular-nums' }}>
            {curMm > 0 ? precipText(curMm, precipUnit) : 'Dry'}
          </div>
        </div>
      </div>
      </div>

      <div className="v4-hours">
      <div className="scrollbar-none" style={{ display: 'flex', gap: 8, overflowX: 'auto', padding: '12px 16px 0' }}>
        {s.daily.slice(0, 16).map((d) => {
          const on = (selectedDate ?? s.daily[0]?.dateLabel) === d.dateLabel;
          return (
            <button
              key={d.dateLabel}
              type="button"
              onClick={() => {
                setSelectedDate(d.dateLabel);
                const hourIndex = hours.findIndex((h) => h.dateStr === d.dateLabel);
                const slotIndex = slots.findIndex((slot) => slot.type === 'hour' && slot.i === hourIndex);
                if (slotIndex >= 0) {
                  hoursRef.current?.scrollTo({ left: Math.max(0, slotLeft[slotIndex] - 12), behavior: 'smooth' });
                }
              }}
              style={{
                flex: '0 0 auto', border: 'none', borderRadius: 999, minHeight: 40, padding: '8px 14px',
                background: on ? theme.fg : 'transparent',
                color: on ? (theme.lightBg ? '#f6f1e6' : '#121a2b') : theme.fg,
                boxShadow: on ? 'none' : `inset 0 0 0 1px ${theme.divider}`,
                font: 'inherit', fontSize: 14, fontWeight: 650, cursor: 'pointer',
              }}
            >
              {d.day} {d.dateNum}
            </button>
          );
        })}
      </div>
      {/* hourly section header */}
      <div style={{ display: 'flex', alignItems: 'center', padding: '16px 24px 8px' }}>
        <div style={{ fontSize: 9.5, fontFamily: MONO, textTransform: 'uppercase', letterSpacing: '1.2px', color: theme.fgDim }}>
          Hourly · 48h
        </div>
      </div>

      {/* hourly card with temp curve */}
      <div style={{ margin: '0 16px', borderRadius: 14, overflow: 'hidden', ...theme.glass }}>
        <div ref={hoursRef} className="scrollbar-none" style={{ overflowX: 'auto', overflowY: 'hidden' }}>
          <div style={{ position: 'relative', width: trackW, height: 132 }}>
            <svg
              width={trackW} height={SVG_H}
              style={{ position: 'absolute', top: 28, left: 0, pointerEvents: 'none' }}
            >
              <defs>
                <linearGradient id="v4sg" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={theme.curveFill} stopOpacity={0.22} />
                  <stop offset="100%" stopColor={theme.curveFill} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <path d={fp} fill="url(#v4sg)" />
              <path d={lp} fill="none" stroke={theme.curveColor} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {slots.map((slot, slotIndex) => {
              const left = slotLeft[slotIndex];
              if (slot.type === 'mark') {
                const sun = slot.ev.kind === 'sunrise' || slot.ev.kind === 'sunset';
                const labelColor = sun
                  ? (slot.ev.kind === 'sunrise' ? (theme.lightBg ? '#9a6000' : '#ffd166') : (theme.lightBg ? '#884000' : '#f4a62a'))
                  : (theme.lightBg ? '#3a4a88' : '#c9d6ff');
                const name = slot.ev.kind === 'sunrise' ? 'Sunrise' : slot.ev.kind === 'sunset' ? 'Sunset' : slot.ev.kind === 'moonrise' ? 'Moonrise' : 'Moonset';
                return (
                  <div key={`${slot.ev.kind}-${slot.ev.at}`} style={{
                    position: 'absolute', left, top: 8, width: MARK_W, textAlign: 'center', color: labelColor,
                    fontFamily: MONO, fontSize: 11, lineHeight: 1.25,
                  }}>
                    <div style={{ fontSize: 13 }}>{name}</div>
                    <div style={{ marginTop: 36, fontWeight: 650 }}>{slot.ev.label}</div>
                  </div>
                );
              }
              const h = slot.hour;
              return (
                <button key={`h-${slot.i}`} type="button" onClick={() => setDetail({ kind: 'hour', hour: h })} style={{
                  position: 'absolute', left, top: 6, width: HOUR_W, display: 'flex', flexDirection: 'column', alignItems: 'center',
                  background: 'transparent', border: 'none', color: 'inherit', font: 'inherit', cursor: 'pointer', padding: 0,
                }}>
                  <div style={{ fontSize: 12, color: slot.i === 0 ? theme.fg : theme.fgDim, fontWeight: slot.i === 0 ? 700 : 500, fontFamily: MONO }}>
                    {slot.i === 0 ? 'Now' : h.label}
                  </div>
                  <div style={{ marginTop: 28 }}>{weatherIcon(h.cond, 28)}</div>
                  <div style={{ fontSize: 16, fontWeight: 650, color: theme.fg, marginTop: 4 }}>{fmt(h.t)}</div>
                  <div style={{ fontSize: 11, color: theme.accentBlue, fontFamily: MONO, minHeight: 14 }}>
                    {h.prob >= 15 ? `${h.prob}%` : ''}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
        {markers.map((m) => {
          const name = m.kind === 'sunrise' ? 'Sunrise' : m.kind === 'sunset' ? 'Sunset' : m.kind === 'moonrise' ? 'Moonrise' : 'Moonset';
          return (
            <div key={`${m.kind}-${m.at}`} style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              padding: '12px 16px', borderTop: `1px solid ${theme.divider}`, fontSize: 15,
            }}>
              <span>{name}</span>
              <span style={{ fontFamily: MONO, fontWeight: 650 }}>{m.label}</span>
            </div>
          );
        })}
      </div>
      </div>

      <div className="v4-days">
      {/* daily section header */}
      <div style={{ display: 'flex', alignItems: 'center', padding: '16px 24px 8px' }}>
        <div style={{ fontSize: 9.5, fontFamily: MONO, textTransform: 'uppercase', letterSpacing: '1.2px', color: theme.fgDim }}>
          {s.daily.length}-Day Forecast
        </div>
      </div>

      {/* daily card */}
      <div style={{ margin: '0 16px 8px', borderRadius: 14, overflow: 'hidden', ...theme.glass }}>
        {s.daily.slice(0, 16).map((d, i, arr) => {
          const lp2 = ((d.loC - gLo) / span * 100).toFixed(1);
          const wp2 = ((d.hiC - d.loC) / span * 100).toFixed(1);
          return (
            <button key={i} type="button" onClick={() => setDetail({ kind: 'day', day: d })} style={{
              display: 'flex', alignItems: 'center', gap: 6, padding: '11px 14px', width: '100%',
              border: 'none', background: 'transparent', color: 'inherit', font: 'inherit', cursor: 'pointer', textAlign: 'left',
              borderBottom: i < arr.length - 1 ? `1px solid ${theme.divider}` : 'none',
            }}>
              <div style={{ fontSize: 14, fontWeight: i === 0 ? 600 : 400, color: theme.fg, width: 78, flexShrink: 0 }}>
                {d.day} {d.dateNum}
              </div>
              <div style={{ width: 24, display: 'flex', justifyContent: 'center', flexShrink: 0 }}>
                {weatherIcon(d.cond, 28)}
              </div>
              <div style={{ fontSize: 10.5, color: d.prob < 12 ? theme.fgDim : theme.accentBlue, fontFamily: MONO, width: 30, textAlign: 'right', flexShrink: 0 }}>
                {d.prob >= 12 ? `${d.prob}%` : ''}
              </div>
              <div style={{ flex: 1 }} />
              <div style={{ fontSize: 12.5, color: theme.fgDim, fontFamily: MONO, width: 24, textAlign: 'right' }}>
                {fmt(d.loC)}
              </div>
              <div style={{ width: 52, height: 4, background: theme.rangeBg, borderRadius: 2, position: 'relative', overflow: 'hidden' }}>
                <div style={{ position: 'absolute', top: 0, height: '100%', borderRadius: 2, background: theme.barGrad, left: `${lp2}%`, width: `${wp2}%` }} />
              </div>
              <div style={{ fontSize: 12.5, fontWeight: 500, color: theme.fg, fontFamily: MONO, width: 24 }}>
                {fmt(d.hiC)}
              </div>
            </button>
          );
        })}
      </div>
      </div>

      {detail && (
        <div
          onClick={() => setDetail(null)}
          style={{
            position: 'fixed', inset: 0, zIndex: 80,
            background: 'rgba(0,0,0,0.48)',
            display: 'flex', alignItems: 'flex-end', justifyContent: 'center',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            style={{
              width: 'min(100%, 440px)',
              background: sheetBg,
              color: sheetFg,
              borderRadius: '22px 22px 0 0',
              padding: '14px 18px calc(18px + env(safe-area-inset-bottom))',
              boxShadow: '0 -12px 40px rgba(0,0,0,0.28)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <div style={{ fontSize: 18, fontWeight: 650, letterSpacing: '-0.3px' }}>
                {detail.kind === 'summary' ? 'Forecast' : detail.kind === 'hour' ? (detail.hour.label || 'Now') : `${detail.day.day} ${detail.day.dateLabel}`}
              </div>
              <button
                type="button"
                aria-label="Close"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => setDetail(null)}
                style={{
                  width: 44, height: 44, borderRadius: 14, border: 'none', cursor: 'pointer',
                  background: theme.lightBg ? 'rgba(7,54,66,0.08)' : 'rgba(255,255,255,0.08)',
                  color: sheetFg, fontSize: 22, lineHeight: 1,
                }}
              >
                ×
              </button>
            </div>
            {detail.kind === 'summary' && (
              <div style={{ paddingBottom: 8 }}>
                <div style={{ fontSize: 16, lineHeight: 1.4 }}>{narrative.headline}</div>
                {narrative.sub && <div style={{ marginTop: 6, color: sheetMuted, fontSize: 14 }}>{narrative.sub}</div>}
                {warnings.length === 0 ? (
                  <div style={{ marginTop: 12, color: sheetMuted, fontSize: 14 }}>No weather warnings.</div>
                ) : (
                  <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
                    {warnings.map((w, i) => (
                      <div key={`${w.event}-${i}`}>
                        <div style={{ fontSize: 15, fontWeight: 650 }}>{w.event}</div>
                        <div style={{ marginTop: 2, color: sheetMuted, fontSize: 13 }}>
                          {w.starts.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}
                          {' – '}
                          {w.ends.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}
                        </div>
                        {w.description ? (
                          <div style={{ marginTop: 4, color: sheetMuted, fontSize: 14, lineHeight: 1.4 }}>{w.description}</div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {detail.kind === 'hour' && (
              <div style={{ display: 'flex', gap: 14, alignItems: 'center', paddingBottom: 10 }}>
                {weatherIcon(detail.hour.cond, 48)}
                <div>
                  <div style={{ fontSize: 16 }}>{COND_LABEL[detail.hour.cond] ?? detail.hour.cond}</div>
                  <div style={{ marginTop: 4, fontSize: 22, fontWeight: 650 }}>{fmt(detail.hour.t)}</div>
                  <div style={{ marginTop: 4, color: sheetMuted, fontSize: 14 }}>
                    {detail.hour.prob}% chance · {detail.hour.mm > 0 ? precipText(detail.hour.mm, precipUnit) : 'Dry'} · {windText(detail.hour.windMs, windSpeedUnit)}
                  </div>
                </div>
              </div>
            )}
            {detail.kind === 'day' && (
              <div style={{ display: 'flex', gap: 14, alignItems: 'center', paddingBottom: 10 }}>
                {weatherIcon(detail.day.cond, 48)}
                <div>
                  <div style={{ fontSize: 16 }}>{detail.day.note || COND_LABEL[detail.day.cond] || detail.day.cond}</div>
                  <div style={{ marginTop: 4, fontSize: 18 }}>
                    High {fmt(detail.day.hiC)} · Low {fmt(detail.day.loC)}
                  </div>
                  <div style={{ marginTop: 4, color: sheetMuted, fontSize: 14 }}>
                    {detail.day.prob}% chance of precipitation
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

    </div>
  );
}
