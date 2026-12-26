import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement, type Ref } from 'react';
import { ArrowLeft, ArrowRight, ChevronRight } from 'lucide-react';
import { SkyDialog } from '../SkyDialog';
import { officialAlertsUrl } from '../../services/weather/warningsService';
import type { WxDayForecast, WxDayPart, WxHour, WxIconType, WxMarker, WxScenario } from './wxTypes';
import { fmtTemp } from './wxUtils';
import { precipitationNarrative } from './precipitationNarrative';
import { convertWindSpeed, formatDayKeyAtLocation, formatShortDateAtLocation, formatTimeAtLocation } from '../../utils/unitConverter';
import type { UserSettings, WeatherAlertStatus, WeatherWarning } from '../../types';
import { ForecastCredits } from '../ForecastCredits';

const HOURLY_VISIBLE = 48;
const HOUR_W = 46;
const HOUR_STEP = 50;
const TRACK_START = 12;
const TEMP_CURVE_H = 26;
const hourLeft = (i: number) => TRACK_START + i * HOUR_STEP;
const hourCenter = (i: number) => hourLeft(i) + HOUR_W / 2;
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Display", system-ui, sans-serif';
const MONO = '"SF Mono", "Menlo", ui-monospace, monospace';

const DAY_PART_COLUMNS: { part: WxDayPart; label: string; short: string }[] = [
  { part: 'morning', label: 'Morning', short: 'AM' },
  { part: 'afternoon', label: 'Afternoon', short: 'PM' },
  { part: 'night', label: 'Night', short: 'Night' },
];

const COND_LABEL: Record<string, string> = {
  clear: 'Clear', 'clear-night': 'Clear', partly: 'Partly cloudy', 'partly-night': 'Partly cloudy',
  cloudy: 'Cloudy', fog: 'Fog', drizzle: 'Drizzle', rain: 'Rain', heavy: 'Heavy rain', storm: 'Storm', snow: 'Snow',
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

function relLuma(hex: string): number {
  const lin = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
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

interface IconInk {
  sun: string;
  sunFill: string;
  cloud: string;
  cloudFill: string;
  rain: string;
  moon: string;
  moonFill: string;
  bolt: string;
  fog: string;
}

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
  onSky: string;
  icon: IconInk;
}

function skyChrome(stops: GradStops): Pick<V4Theme, 'onSky'> {
  const pale = relLuma(lerpHex(stops[0], stops[1], 0.4)) > 0.42;
  return { onSky: pale ? '#073642' : '#ffffff' };
}

const ICON_ON_LIGHT: IconInk = {
  sun: '#a85f00',
  sunFill: 'rgba(232,148,16,0.42)',
  cloud: '#24384c',
  cloudFill: 'rgba(70,98,128,0.38)',
  rain: '#0c5ea8',
  moon: '#24356e',
  moonFill: 'rgba(36,53,110,0.18)',
  bolt: '#a85f00',
  fog: '#24384c',
};

const ICON_ON_DARK: IconInk = {
  sun: '#ffd24a',
  sunFill: 'rgba(255,210,74,0.34)',
  cloud: '#f3f8ff',
  cloudFill: 'rgba(214,230,255,0.34)',
  rain: '#9ad8ff',
  moon: '#e4ecff',
  moonFill: 'rgba(190,210,255,0.28)',
  bolt: '#ffe14a',
  fog: '#f3f8ff',
};

function deriveV4Theme(sky: SkyTheme): V4Theme {
  const grad = makeGrad(sky.stops);
  const chrome = skyChrome(sky.stops);
  if (sky.lightBg) {
    return {
      grad,
      fg: '#073642',
      fgMuted: 'rgba(7,54,66,0.78)',
      fgDim: 'rgba(7,54,66,0.64)',
      divider: 'rgba(7,54,66,0.16)',
      glass: {
        background: '#f7f1e4',
        border: '1px solid rgba(7,54,66,0.16)',
      },
      accentBlue: '#0e5ea8',
      barGrad: 'linear-gradient(90deg, #0e5ea8, #1a7ec4)',
      rangeBg: 'rgba(7,54,66,0.18)',
      trackBg: 'rgba(7,54,66,0.16)',
      curveColor: '#0e5ea8',
      curveFill: '#1a7ec4',
      lightBg: true,
      icon: ICON_ON_LIGHT,
      ...chrome,
    };
  }
  return {
    grad,
    fg: '#eef4ff',
    fgMuted: 'rgba(232,242,255,0.84)',
    fgDim: 'rgba(232,242,255,0.70)',
    divider: 'rgba(255,255,255,0.16)',
    glass: {
      background: '#121a2b',
      border: '1px solid rgba(255,255,255,0.20)',
    },
    accentBlue: '#8fd4ff',
    barGrad: 'linear-gradient(90deg, #3d9ad4, #8fd4ff)',
    rangeBg: 'rgba(255,255,255,0.20)',
    trackBg: 'rgba(255,255,255,0.16)',
    curveColor: '#8fd4ff',
    curveFill: '#5ec4ff',
    lightBg: false,
    icon: ICON_ON_DARK,
    ...chrome,
  };
}

// ── icon helpers ──────────────────────────────────────────────────────────────

function weatherIcon(cond: WxIconType | string, size: number, ink: IconInk): ReactElement {
  const sw = Math.max(2, size / 18);
  const cloud = (d: string) =>
    `<path d="${d}" fill="${ink.cloudFill}" stroke="${ink.cloud}" stroke-width="${sw}" stroke-linejoin="round"/>`;
  let inner = '';
  switch (cond) {
    case 'clear':
      inner = `<circle cx="32" cy="32" r="13" fill="${ink.sunFill}" stroke="${ink.sun}" stroke-width="${sw}"/><g stroke="${ink.sun}" stroke-width="${sw}" stroke-linecap="round"><line x1="32" y1="8" x2="32" y2="14"/><line x1="32" y1="50" x2="32" y2="56"/><line x1="8" y1="32" x2="14" y2="32"/><line x1="50" y1="32" x2="56" y2="32"/><line x1="15.5" y1="15.5" x2="19.8" y2="19.8"/><line x1="44.2" y1="44.2" x2="48.5" y2="48.5"/><line x1="48.5" y1="15.5" x2="44.2" y2="19.8"/><line x1="19.8" y1="44.2" x2="15.5" y2="48.5"/></g>`;
      break;
    case 'clear-night':
      inner = `<path d="M38 12 C26 14 18 23 18 34 C18 46 28 55 40 54 C48 53 54 48 56 41 C50 44 42 43 37 38 C30 32 29 22 34 15 C35.5 13 36.8 12.3 38 12 Z" fill="${ink.moonFill}" stroke="${ink.moon}" stroke-width="${sw}" stroke-linejoin="round"/><circle cx="48" cy="16" r="1.8" fill="${ink.moon}"/><circle cx="54" cy="22" r="1.2" fill="${ink.moon}"/><circle cx="44" cy="8" r="1.4" fill="${ink.moon}"/>`;
      break;
    case 'partly':
      inner = `<circle cx="25" cy="23" r="10" fill="${ink.sunFill}" stroke="${ink.sun}" stroke-width="${sw}"/><g stroke="${ink.sun}" stroke-width="${sw * 0.85}" stroke-linecap="round"><line x1="25" y1="7" x2="25" y2="12"/><line x1="10" y1="23" x2="15" y2="23"/><line x1="13.5" y1="11.5" x2="16.7" y2="14.7"/><line x1="36.5" y1="11.5" x2="33.3" y2="14.7"/></g>${cloud('M52 50 H22 C16.5 50 12 45.5 12 40 C12 34.5 16.5 30 22 30 C22.5 30 23 30.05 23.5 30.1 C24.5 25.5 28.6 22 33.5 22 C39.3 22 44 26.7 44 32.5 C44 32.9 44 33.3 43.95 33.7 C47.4 34.2 50 37.1 50 40.6 C50 46 52 50 52 50 Z')}`;
      break;
    case 'partly-night':
      inner = `<path d="M30 8 C21 10 15 17 15 25 C15 34 22 41 31 40 C37 39.4 42 35 43.5 29.5 C38.5 32 32.5 31 28.2 26.8 C23 22.2 22.6 15 26.2 11.2 C27.4 9.6 28.6 8.6 30 8 Z" fill="${ink.moonFill}" stroke="${ink.moon}" stroke-width="${sw}" stroke-linejoin="round"/><circle cx="46" cy="12" r="1.5" fill="${ink.moon}"/>${cloud('M52 50 H22 C16.5 50 12 45.5 12 40 C12 34.5 16.5 30 22 30 C22.5 30 23 30.05 23.5 30.1 C24.5 25.5 28.6 22 33.5 22 C39.3 22 44 26.7 44 32.5 C44 32.9 44 33.3 43.95 33.7 C47.4 34.2 50 37.1 50 40.6 C50 46 52 50 52 50 Z')}`;
      break;
    case 'cloudy':
      inner = cloud('M54 44 H18 C11.4 44 6 38.6 6 32 C6 25.4 11.4 20 18 20 C18.6 20 19.2 20.06 19.8 20.15 C21.5 14.4 26.8 10 33 10 C40.7 10 47 16.3 47 24 C47 24.6 46.97 25.2 46.9 25.8 C51.4 26.7 55 30.7 55 35.5 C55 40.2 54 44 54 44 Z');
      break;
    case 'drizzle':
    case 'rain':
      inner = `${cloud('M50 36 H18 C12.5 36 8 31.5 8 26 C8 20.5 12.5 16 18 16 C18.5 16 19 16.04 19.5 16.12 C21 10.9 25.8 7 31.5 7 C38.4 7 44 12.6 44 19.5 C44 20 43.97 20.5 43.9 21 C47.9 21.8 51 25.4 51 29.7 C51 33.2 50 36 50 36 Z')}<g stroke="${ink.rain}" stroke-width="${sw}" stroke-linecap="round"><line x1="22" y1="43" x2="20" y2="51"/><line x1="32" y1="43" x2="30" y2="51"/><line x1="42" y1="43" x2="40" y2="51"/><line x1="27" y1="47" x2="25" y2="55"/><line x1="37" y1="47" x2="35" y2="55"/></g>`;
      break;
    case 'heavy':
      inner = `${cloud('M50 33 H18 C12.5 33 8 28.5 8 23 C8 17.5 12.5 13 18 13 C18.5 13 19 13.04 19.5 13.12 C21 7.9 25.8 4 31.5 4 C38.4 4 44 9.6 44 16.5 C44 17 43.97 17.5 43.9 18 C47.9 18.8 51 22.4 51 26.7 C51 30 50 33 50 33 Z')}<g stroke="${ink.rain}" stroke-width="${sw * 1.2}" stroke-linecap="round"><line x1="20" y1="40" x2="17" y2="52"/><line x1="30" y1="40" x2="27" y2="52"/><line x1="40" y1="40" x2="37" y2="52"/><line x1="25" y1="46" x2="22" y2="58"/><line x1="35" y1="46" x2="32" y2="58"/><line x1="45" y1="40" x2="42" y2="52"/></g>`;
      break;
    case 'storm':
      inner = `${cloud('M52 33 H18 C12.5 33 8 28.5 8 23 C8 17.5 12.5 13 18 13 C18.5 13 19 13.04 19.5 13.12 C21 7.9 25.8 4 31.5 4 C38.4 4 44 9.6 44 16.5 C44 17 43.97 17.5 43.9 18 C47.9 18.8 52 22.4 52 26.7 C52 30 52 33 52 33 Z')}<polyline points="34,36 28,46 33,46 26,58 38,44 32,44 38,36" fill="${ink.sunFill}" stroke="${ink.bolt}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round"/>`;
      break;
    case 'snow':
      inner = `${cloud('M50 30 H18 C12.5 30 8 25.5 8 20 C8 14.5 12.5 10 18 10 C18.5 10 19 10.04 19.5 10.12 C21 4.9 25.8 1 31.5 1 C38.4 1 44 6.6 44 13.5 C44 14 43.97 14.5 43.9 15 C47.9 15.8 51 19.4 51 23.7 C51 27 50 30 50 30 Z')}<g stroke="${ink.cloud}" stroke-width="${sw * 0.75}" stroke-linecap="round"><line x1="22" y1="38" x2="22" y2="50"/><line x1="17" y1="41" x2="27" y2="47"/><line x1="27" y1="41" x2="17" y2="47"/><line x1="36" y1="40" x2="36" y2="52"/><line x1="31" y1="43" x2="41" y2="49"/><line x1="41" y1="43" x2="31" y2="49"/><line x1="48" y1="36" x2="48" y2="46"/><line x1="44" y1="38" x2="52" y2="44"/><line x1="52" y1="38" x2="44" y2="44"/></g>`;
      break;
    case 'fog':
      inner = `<g stroke="${ink.fog}" stroke-width="${sw * 1.35}" stroke-linecap="round"><path d="M10 24 H40"/><path d="M18 32 H54"/><path d="M8 40 H46"/><path d="M22 48 H50"/></g>`;
      break;
    default:
      inner = `<circle cx="32" cy="32" r="12" fill="${ink.cloudFill}" stroke="${ink.cloud}" stroke-width="${sw}"/>`;
  }
  return (
    <svg
      width={size} height={size} viewBox="0 0 64 64" fill="none"
      style={{ display: 'block', overflow: 'visible' }}
      dangerouslySetInnerHTML={{ __html: inner }}
    />
  );
}

function moonPhaseName(phase: number): string {
  const p = ((phase % 1) + 1) % 1;
  if (p < 0.03 || p > 0.97) return 'New moon';
  if (p < 0.22) return 'Waxing crescent';
  if (p < 0.28) return 'First quarter';
  if (p < 0.47) return 'Waxing gibbous';
  if (p < 0.53) return 'Full moon';
  if (p < 0.72) return 'Waning gibbous';
  if (p < 0.78) return 'Last quarter';
  return 'Waning crescent';
}

/** Lit portion of a northern-hemisphere phase diagram. Null is a new moon. */
function moonLitPath(phase: number, cx: number, cy: number, r: number): string | null {
  const p = ((phase % 1) + 1) % 1;
  if (p < 0.02 || p > 0.98) return null;
  const n = (v: number) => v.toFixed(2);
  if (p > 0.48 && p < 0.52) {
    return `M ${n(cx - r)} ${n(cy)} a ${n(r)} ${n(r)} 0 1 0 ${n(r * 2)} 0 a ${n(r)} ${n(r)} 0 1 0 ${n(-r * 2)} 0`;
  }
  const waxing = p <= 0.5;
  const crescent = p < 0.25 || p > 0.75;
  const rx = Math.max(Math.abs(Math.cos(p * Math.PI * 2)) * r, 0.04);
  const limb = waxing ? 1 : 0;
  const term = waxing === crescent ? 0 : 1;
  return `M ${n(cx)} ${n(cy - r)} A ${n(r)} ${n(r)} 0 0 ${limb} ${n(cx)} ${n(cy + r)} A ${n(rx)} ${n(r)} 0 0 ${term} ${n(cx)} ${n(cy - r)} Z`;
}

const RISE_CHEVRON = 'M4.6 15.1 8 12.4 11.4 15.1';
const SET_CHEVRON = 'M4.6 12.4 8 15.1 11.4 12.4';

function directionChevron(setting: boolean, color: string): ReactElement {
  return (
    <path
      d={setting ? SET_CHEVRON : RISE_CHEVRON}
      fill="none"
      stroke={color}
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
}

function astroGlyph(kind: WxMarker['kind'], color: string, moonPhase = 0, southern = false): ReactElement {
  const setting = kind === 'moonset' || kind === 'sunset';
  if (kind === 'moonrise' || kind === 'moonset') {
    const cx = 8;
    const cy = 5.5;
    const r = 4.15;
    const lit = moonLitPath(moonPhase, cx, cy, r);
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
        <g transform={southern ? 'translate(16 0) scale(-1 1)' : undefined}>
          <circle cx={cx} cy={cy} r={r} fill={color} opacity={0.2} />
          <circle cx={cx} cy={cy} r={r} fill="none" stroke={color} strokeWidth="1.1" />
          {lit && <path d={lit} fill={color} />}
        </g>
        {directionChevron(setting, color)}
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      <circle cx="8" cy="6.2" r="2.7" fill={color} />
      {setting
        ? null
        : <g stroke={color} strokeWidth="1.3" strokeLinecap="round"><path d="M8 1.1v1.5M3.6 2.8l1.1 1.1M12.4 2.8 11.3 3.9M1.5 6.2h1.6M12.9 6.2h1.6" /></g>}
      {directionChevron(setting, color)}
    </svg>
  );
}

/** An arrow pointing where the wind is going (`deg` is where it comes from), or a same-sized placeholder when calm or variable. */
function WindArrow({ deg, calm, color, size = 14 }: { deg: number; calm: boolean; color: string; size?: number }): ReactElement {
  const still = calm || !Number.isFinite(deg);
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" data-wind={still ? 'none' : 'arrow'}
      style={{ display: 'inline-block', transform: still ? undefined : `rotate(${deg + 180}deg)`, verticalAlign: 'middle', flexShrink: 0, marginTop: -1 }}>
      {still ? (
        <>
          <circle cx="8" cy="8" r="4.5" fill="none" stroke={color} strokeWidth="1.5" />
          <circle cx="8" cy="8" r="1.25" fill={color} />
        </>
      ) : <path d="M8 2 L11.2 12 L8 10 L4.8 12 Z" fill={color} />}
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

/** The providers behind a set of hours, in order of first appearance. */
function sourcesOf(hours: WxHour[]) {
  return [...new Set(hours.flatMap((hour) => hour.sources))];
}

function conditionSpell(hours: WxHour[], clockFormat: UserSettings['clockFormat'], timeZone?: string, offsetMinutes?: number): Narrative {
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
    ? `until ${formatTimeAtLocation(new Date(until.at), clockFormat, { timeZone, offsetMinutes })}${until.dayLabel === 'Tomorrow' ? ' tomorrow' : ''}`
    : 'for the next several hours';
  return { headline: `${start} ${when}`, sub: '' };
}

type WindUnit = UserSettings['windSpeedUnit'];
type PrecipUnit = UserSettings['precipUnit'];

export interface HomeV4Props {
  s: WxScenario;
  units: 'C' | 'F';
  windSpeedUnit: WindUnit;
  precipUnit: PrecipUnit;
  clockFormat: UserSettings['clockFormat'];
  timeZone?: string;
  timeZoneOffsetMinutes?: number;
  country: string;
  alertStatus: WeatherAlertStatus;
  currentConditionsRef?: Ref<HTMLDivElement>;
  colorScheme: 'light' | 'dark';
  showSunMoonTimes: boolean;
  warnings: WeatherWarning[];
}

type Detail =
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

function hourDayCaption(h: WxHour): string {
  const name = h.dayLabel === 'Today' || h.dayLabel === 'Tomorrow' ? h.dayLabel : h.dayLabel.slice(0, 3);
  return `${name}, ${h.dateStr}`;
}

export function HomeV4({
  s, units, windSpeedUnit, precipUnit, clockFormat, timeZone, timeZoneOffsetMinutes, country, alertStatus, currentConditionsRef,
  colorScheme, showSunMoonTimes, warnings,
}: HomeV4Props): ReactElement {
  const sky = applyScheme(computeSkyTheme(s.cond, s.sunriseMin, s.sunsetMin, s.nowMin), colorScheme);
  const theme = deriveV4Theme(sky);
  const [detail, setDetail] = useState<Detail | null>(null);
  const dayHoursRef = useRef<HTMLUListElement>(null);
  // Today's list opens at the current hour. This runs after the dialog is shown, so it has a layout.
  useLayoutEffect(() => {
    const list = dayHoursRef.current;
    const current = list?.querySelector<HTMLElement>('[aria-current="time"]');
    if (list && current) list.scrollTop = current.offsetTop - list.offsetTop;
  }, [detail]);
  const hoursRef = useRef<HTMLDivElement>(null);
  const hourlyId = useId();
  const curveId = useId();
  const [scrollEdges, setScrollEdges] = useState({ start: true, end: false });
  const [focusedHour, setFocusedHour] = useState(0);
  const drag = useRef<{ x: number; scroll: number; active: boolean } | null>(null);
  const suppressClick = useRef(false);
  const hours = s.hourly.slice(0, HOURLY_VISIBLE);
  const [dayInView, setDayInView] = useState(() => (hours[0] ? hourDayCaption(hours[0]) : ''));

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

  const fmt = (c: number) => `${fmtTemp(c, units)}°`;

  const isSevere = !!s.severe;
  const narrative: Narrative = isSevere
    ? { headline: s.severe!.title, sub: s.severe!.sub }
    : precipitationNarrative(hours, { clockFormat, timeZone, currentCondition: s.cond }) ?? conditionSpell(hours, clockFormat, timeZone, timeZoneOffsetMinutes);
  const curMm = hours[0]?.mm ?? 0;

  // hourly temp curve; sun and moon are lines on this same card
  const temps = hours.map((hour) => hour.t);
  const tMin = Math.min(...temps) - 1;
  const tMax = Math.max(...temps) + 1;
  const mapY = (t: number) => 6 + ((tMax - t) / (tMax - tMin || 1)) * (TEMP_CURVE_H - 12);

  // 7-day range geometry
  const allHi = s.daily.map((d) => d.hiC);
  const allLo = s.daily.map((d) => d.loC);
  const gLo = Math.min(...allLo) - 2;
  const gHi = Math.max(...allHi) + 2;
  const span = gHi - gLo;


  const nowMs = Date.now();
  const hourlyWindow = hours.length * 60;
  const markers = s.markers.flatMap((marker) => {
    if (!showSunMoonTimes) return [];
    const minutesFromNow = (marker.at - nowMs) / 60000;
    if (minutesFromNow <= 0 || minutesFromNow >= hourlyWindow) return [];
    return [{ ...marker, minutesFromNow }];
  });
  const markerX = (at: number): number | null => {
    if (hours.length === 0) return null;
    const last = hours.length - 1;
    if (at <= hours[0].at) return hourCenter(0);
    if (at >= hours[last].at) return hourCenter(last);
    let i = 0;
    while (i < last && hours[i + 1].at < at) i += 1;
    const spanMs = hours[i + 1].at - hours[i].at;
    const t = spanMs === 0 ? 0 : (at - hours[i].at) / spanMs;
    return hourCenter(i) + (hourCenter(i + 1) - hourCenter(i)) * t;
  };
  const hoursKey = hours.map((h) => h.at).join(',');
  useLayoutEffect(() => {
    const el = hoursRef.current;
    if (!el) return;
    const update = () => {
      const left = el.scrollLeft;
      const right = left + el.clientWidth;
      const start = left <= 1;
      const end = right >= el.scrollWidth - 1;
      setScrollEdges((prev) => prev.start === start && prev.end === end ? prev : { start, end });
      const seen: string[] = [];
      for (let i = 0; i < hours.length; i++) {
        const x0 = hourLeft(i);
        const x1 = x0 + HOUR_W;
        if (x1 <= left + 4 || x0 >= right - 4) continue;
        const caption = hourDayCaption(hours[i]);
        if (seen[seen.length - 1] !== caption) seen.push(caption);
      }
      if (seen.length > 0) setDayInView(seen.join(' · '));
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      ro.disconnect();
    };
  }, [hoursKey]);
  const trackW = hours.length ? hourLeft(hours.length - 1) + HOUR_W + TRACK_START : 0;
  const lanes: number[] = [];
  const markerLayout = markers.sort((a, b) => a.at - b.at).flatMap((marker) => {
    const x = markerX(marker.at);
    if (x == null) return [];
    const labelX = Math.max(34, Math.min(trackW - 34, x));
    let lane = lanes.findIndex((right) => right <= labelX - 34);
    if (lane === -1) lane = lanes.length;
    lanes[lane] = labelX + 34;
    return [{ ...marker, x, labelX, lane }];
  });
  const scrollHours = (direction: -1 | 0 | 1) => {
    const el = hoursRef.current;
    if (!el) return;
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
    if (!direction) el.scrollTo({ left: 0, behavior });
    else el.scrollBy({ left: direction * Math.max(1, Math.floor(el.clientWidth / HOUR_STEP) - 1) * HOUR_STEP, behavior });
  };
  const tempPath = smoothPath(hours.map((hour, i) => [hourCenter(i), mapY(hour.t)]));
  const fillPath = hours.length > 0
    ? `${tempPath} L ${hourCenter(hours.length - 1)} ${TEMP_CURVE_H} L ${hourCenter(0)} ${TEMP_CURVE_H} Z`
    : '';

  const detailHour = detail?.kind === 'hour'
    ? hours.find((hour) => hour.at === detail.hour.at) ?? detail.hour
    : null;
  const detailDay = detail?.kind === 'day'
    ? s.daily.find((day) => day.day === detail.day.day && day.dateNum === detail.day.dateNum) ?? detail.day
    : null;
  const alertLink = officialAlertsUrl(country);
  const alertStatusText = alertStatus === 'unavailable' ? 'Weather alerts unavailable.'
    : alertStatus === 'partial' ? 'Some weather alert sources are unavailable.' : null;
  const dateTime = (d: Date) => {
    const tz = { timeZone, offsetMinutes: timeZoneOffsetMinutes };
    return `${formatShortDateAtLocation(d, tz)} at ${formatTimeAtLocation(d, clockFormat, tz)}`;
  };

  const dayKey = (d: Date) => formatDayKeyAtLocation(d, { timeZone, offsetMinutes: timeZoneOffsetMinutes });
  const todayKey = dayKey(new Date());
  const today = s.daily.find((day) => day.key === todayKey) ?? s.daily[0];
  // An alert that ends at midnight does not belong to the day that starts then.
  const dayAlerts = detailDay
    ? warnings.filter((w) => dayKey(w.starts) <= detailDay.key && dayKey(new Date(w.ends.getTime() - 1)) >= detailDay.key)
    : [];
  const isToday = detailDay != null && detailDay.key === today?.key;
  // Today's view also points to alerts that start on a later day, so none go unseen.
  const laterAlerts = isToday ? warnings.filter((w) => dayKey(w.starts) > detailDay.key) : [];
  const currentHourAt = isToday ? detailDay.hours.find((hour) => hour.at + 3_600_000 > nowMs)?.at : undefined;
  const alertText = (w: WeatherWarning) => (
    <>
      <div style={{ fontSize: 15, fontWeight: 650 }}>{w.event}</div>
      <div style={{ marginTop: 2, color: 'var(--sky-muted)', fontSize: 13 }}>
        {w.sender && <>{w.sender}{' · '}</>}
        {dateTime(w.starts)}
        {' – '}
        {dateTime(w.ends)}
      </div>
    </>
  );

  return (
    <div className="v4-page" style={{ fontFamily: FONT, color: theme.fg, '--v4-panel-text': theme.fg,
      '--v4-panel-muted': theme.fgMuted, '--v4-control': theme.rangeBg, '--v4-heading': theme.onSky } as CSSProperties}>
      <div className="v4-now" ref={currentConditionsRef}>
        <h1 className="v4-section-heading">Current conditions</h1>
        <div className="v4-current-card" style={theme.glass}>
          <div className="v4-current-body">
            <div className="v4-current-reading">
              <div className="v4-temp-row">
                <span className="v4-temp">{fmtTemp(s.tempC, units)}</span>
                <span className="v4-temp-unit" style={{ color: theme.accentBlue }}>°{units}</span>
              </div>
              <div className="v4-high-low">Low {fmt(s.loC)} <span aria-hidden="true">·</span> High {fmt(s.hiC)}</div>
            </div>
            <div className="v4-current-icon">
              {weatherIcon(s.cond, 64, theme.icon)}
              <span>{s.condLabel}</span>
            </div>
          </div>
          {/* The button's hit area covers the whole card. */}
          <button type="button" className="v4-summary-button" aria-haspopup="dialog" onClick={(event) => {
            event.currentTarget.focus();
            if (today) setDetail({ kind: 'day', day: today });
          }}>
            <span>{narrative.headline}{narrative.sub && <small>{narrative.sub}</small>}
              {!s.severe && warnings.length > 0 && <small>{warnings.length} weather {warnings.length === 1 ? 'alert' : 'alerts'}</small>}
            </span>
            <ChevronRight size={18} aria-hidden="true" />
          </button>
          {warnings.length === 0 && alertStatusText && (
            <p className="v4-summary-status">{alertStatusText}{alertLink && <>{' '}<a href={alertLink} target="_blank" rel="noreferrer">Check official alerts</a></>}</p>
          )}
          <div className="v4-current-stats" style={{ borderColor: theme.divider }}>
            <span>Humidity <strong>{s.humidity}%</strong></span>
            <span>Wind <WindArrow deg={s.windDeg} calm={convertWindSpeed(s.windKmh / 3.6, windSpeedUnit) === 0} color={theme.fgMuted} size={16} /> <strong>{windText(s.windKmh / 3.6, windSpeedUnit)}</strong></span>
            {curMm > 0 && <span>Precipitation <strong>{precipText(curMm, precipUnit)}</strong></span>}
          </div>
        </div>
      </div>

      <section className="v4-hours" aria-labelledby={`${hourlyId}-heading`}>
        <h2 id={`${hourlyId}-heading`} className="v4-section-heading">Next 48 hours</h2>
        <div className="v4-hour-card" style={theme.glass}>
          <div className="v4-hour-toolbar">
            <div className="v4-hour-caption">{dayInView || 'Hourly forecast unavailable'}</div>
            {hours.length > 0 && <div className="v4-hour-controls" aria-label="Hourly navigation" role="group">
              <button type="button" className="v4-now-button" aria-disabled={scrollEdges.start} aria-controls={hourlyId}
                aria-label="Back to now" onClick={() => !scrollEdges.start && scrollHours(0)}>Now</button>
              <button type="button" aria-label="Earlier hours" aria-disabled={scrollEdges.start} aria-controls={hourlyId}
                onClick={() => !scrollEdges.start && scrollHours(-1)}><ArrowLeft size={17} aria-hidden="true" /></button>
              <button type="button" aria-label="Later hours" aria-disabled={scrollEdges.end} aria-controls={hourlyId}
                onClick={() => !scrollEdges.end && scrollHours(1)}><ArrowRight size={17} aria-hidden="true" /></button>
            </div>}
          </div>
          {hours.length > 0 && <div id={hourlyId} ref={hoursRef} className="v4-hour-scroll" tabIndex={0}
            role="region" aria-label="Hourly forecast chart"
            onPointerDown={(event) => {
              suppressClick.current = false;
              if (event.pointerType === 'mouse' && event.button === 0) {
                drag.current = { x: event.clientX, scroll: event.currentTarget.scrollLeft, active: false };
              }
            }}
            onPointerMove={(event) => {
              const gesture = drag.current;
              if (!gesture || event.pointerType !== 'mouse' || !(event.buttons & 1)) return;
              const delta = gesture.x - event.clientX;
              if (!gesture.active && Math.abs(delta) < 6) return;
              if (!gesture.active) {
                gesture.active = true;
                suppressClick.current = true;
                event.currentTarget.setPointerCapture(event.pointerId);
                event.currentTarget.dataset.dragging = '';
              }
              event.currentTarget.scrollLeft = gesture.scroll + delta;
            }}
            onPointerUp={(event) => { drag.current = null; delete event.currentTarget.dataset.dragging; }}
            onLostPointerCapture={(event) => { drag.current = null; delete event.currentTarget.dataset.dragging; }}
            onPointerCancel={(event) => { drag.current = null; delete event.currentTarget.dataset.dragging; }}
            onClickCapture={(event) => {
              if (event.detail !== 0 && suppressClick.current) { event.preventDefault(); event.stopPropagation(); }
              suppressClick.current = false;
            }}
            onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const el: HTMLDivElement = event.currentTarget;
              if (event.target === el) {
                if (event.key === 'Home') scrollHours(0);
                else if (event.key === 'End') el.scrollLeft = el.scrollWidth;
                else scrollHours(event.key === 'ArrowRight' ? 1 : -1);
                return;
              }
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? hours.length - 1 :
                Math.max(0, Math.min(hours.length - 1, focusedHour + (event.key === 'ArrowRight' ? 1 : -1)));
              const button = el.querySelector<HTMLElement>(`[data-hour-index="${next}"]`);
              button?.focus({ preventScroll: true });
              if (hourLeft(next) < el.scrollLeft) el.scrollLeft = hourLeft(next) - TRACK_START;
              else if (hourLeft(next) + HOUR_W > el.scrollLeft + el.clientWidth) {
                el.scrollLeft = hourLeft(next) + HOUR_W + TRACK_START - el.clientWidth;
              }
            }}>
            <div className="v4-hour-track" style={{ width: trackW, height: lanes.length ? 108 + 25 * lanes.length : 104 }}>
              <svg width={trackW} height={TEMP_CURVE_H} className="v4-temperature-curve" aria-hidden="true">
                <defs>
                  <linearGradient id={curveId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={theme.curveFill} stopOpacity={0.38} />
                    <stop offset="100%" stopColor={theme.curveFill} stopOpacity={0.04} />
                  </linearGradient>
                </defs>
                <path d={fillPath} fill={`url(#${curveId})`} />
                <path d={tempPath} fill="none" stroke={theme.curveColor} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {hours.map((h, i) => (
                <button key={h.at} type="button" className={`v4-hour-slot${i === 0 ? ' is-now' : ''}`} data-hour-index={i}
                  aria-haspopup="dialog" tabIndex={i === focusedHour ? 0 : -1} onFocus={() => setFocusedHour(i)}
                  aria-label={`${i === 0 ? 'Now, ' + s.nowLabel : h.dayLabel + ' ' + h.label}, ${fmt(h.t)}, ${COND_LABEL[h.cond] ?? h.cond}${h.prob >= 15 ? `, ${h.prob}% chance of precipitation` : ''}`}
                  onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); setDetail({ kind: 'hour', hour: h }); }}
                  style={{ left: hourLeft(i), width: HOUR_W }}>
                  <span className="v4-hour-time">{i === 0 ? 'Now' : h.label}</span>
                  {weatherIcon(h.cond, 23, theme.icon)}
                  <strong>{fmt(h.t)}</strong>
                  {h.prob >= 15 && <span className="v4-hour-precip" style={{ color: theme.accentBlue }}>{h.prob}%</span>}
                </button>
              ))}
              {markerLayout.map((m) => {
                const sun = m.kind === 'sunrise' || m.kind === 'sunset';
                const color = sun ? (theme.lightBg ? '#884000' : '#ffd166') : (theme.lightBg ? '#1d4f91' : '#d5e4ff');
                const name = { sunrise: 'Sunrise', sunset: 'Sunset', moonrise: 'Moonrise', moonset: 'Moonset' }[m.kind];
                const phase = m.moonPhase == null ? '' : `, ${moonPhaseName(m.moonPhase)}`;
                return <div key={`${m.kind}-${m.at}`}>
                  <span className="v4-astro-tick" style={{ left: m.x, background: color }} />
                  <span className="v4-astro-label" role="img" aria-label={`${name} ${m.label}${phase}`}
                    style={{ left: m.labelX, top: 108 + m.lane * 25, color }}>
                    {astroGlyph(m.kind, color, m.moonPhase ?? 0, m.southern ?? false)}{m.label}
                  </span>
                </div>;
              })}
            </div>
          </div>}
        </div>
      </section>

      <section className="v4-days" aria-label="Daily forecast">
      <h2 className="v4-section-heading">{s.daily.length}-day forecast</h2>
      <div className="v4-day-card" style={theme.glass}>
        <div className="v4-day-head" aria-hidden="true" style={{ color: theme.fgDim, borderBottom: `1px solid ${theme.divider}` }}>
          <div className="v4-day-head-label" />
          <div className="v4-day-parts">
            {DAY_PART_COLUMNS.map(({ part, short }) => <span key={part} className="v4-day-part">{short}</span>)}
          </div>
        </div>
        {s.daily.slice(0, 16).map((d, i, arr) => {
          const lp2 = ((d.loC - gLo) / span * 100).toFixed(1);
          const wp2 = ((d.hiC - d.loC) / span * 100).toFixed(1);
          return (
            <button key={i} type="button" className="v4-day-row" aria-haspopup="dialog" onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              setDetail({ kind: 'day', day: d });
            }} style={{
              display: 'flex', alignItems: 'center', gap: 6, padding: '11px 14px', width: '100%',
              border: 'none', background: 'transparent', color: 'inherit', font: 'inherit', cursor: 'pointer', textAlign: 'left',
              borderBottom: i < arr.length - 1 ? `1px solid ${theme.divider}` : 'none',
            }}>
              <div style={{ fontSize: 14, fontWeight: i === 0 ? 600 : 400, color: theme.fg, width: 78, flexShrink: 0 }}>
                {d.day} {d.dateNum}
              </div>
              <div className="v4-day-parts">
                {DAY_PART_COLUMNS.map(({ part, label }) => {
                  const cond = d.parts[part];
                  return (
                    <span key={part} className="v4-day-part" role="img"
                      aria-label={`${label}: ${cond ? COND_LABEL[cond] ?? cond : 'no data'}`} title={`${label}: ${cond ? COND_LABEL[cond] ?? cond : 'no data'}`}>
                      {cond ? weatherIcon(cond, 24, theme.icon) : <span style={{ color: theme.fgDim }}>–</span>}
                    </span>
                  );
                })}
              </div>
              <div style={{ fontSize: 10.5, color: d.prob < 12 ? theme.fgDim : theme.accentBlue, fontFamily: MONO, width: 30, textAlign: 'right', flexShrink: 0 }}>
                {d.prob >= 12 ? `${d.prob}%` : ''}
              </div>
              <div style={{ flex: 1 }} />
              <div style={{ fontSize: 13, color: theme.fgMuted, fontFamily: MONO, width: 24, textAlign: 'right', flexShrink: 0 }}>
                {fmt(d.loC)}
              </div>
              <div style={{ width: 'clamp(36px, 14vw, 95px)', height: 6, background: theme.rangeBg, borderRadius: 3, position: 'relative', overflow: 'hidden' }}>
                <div style={{ position: 'absolute', top: 0, height: '100%', borderRadius: 2, background: theme.barGrad, left: `${lp2}%`, width: `${wp2}%` }} />
              </div>
              <div style={{ fontSize: 12.5, fontWeight: 500, color: theme.fg, fontFamily: MONO, width: 28, flexShrink: 0 }}>
                {fmt(d.hiC)}
              </div>
            </button>
          );
        })}
      </div>
      </section>

      {detail && (
        <SkyDialog
          title={detail.kind === 'hour' && detailHour
            ? `${detailHour.at === hours[0]?.at ? 'Now · ' + s.nowLabel : detailHour.dayLabel + ' · ' + detailHour.label}`
            : `${detailDay?.day ?? ''} ${detailDay?.dateLabel ?? ''}`}
          onClose={() => setDetail(null)}>
            {detail.kind === 'hour' && detailHour && (
              <div style={{ display: 'flex', gap: 14, alignItems: 'center', paddingBottom: 10 }}>
                {weatherIcon(detailHour.cond, 48, theme.icon)}
                <div>
                  <div style={{ fontSize: 16 }}>{COND_LABEL[detailHour.cond] ?? detailHour.cond}</div>
                  <div style={{ marginTop: 4, fontSize: 22, fontWeight: 650 }}>{fmt(detailHour.t)}</div>
                  <div style={{ marginTop: 4, color: 'var(--sky-muted)', fontSize: 14 }}>
                    {detailHour.prob}% chance · {detailHour.mm > 0 ? precipText(detailHour.mm, precipUnit) : 'Dry'} · {windText(detailHour.windMs, windSpeedUnit)}
                  </div>
                </div>
              </div>
            )}
            {detail.kind === 'day' && detailDay && (
              <div className="v4-day-detail">
                {(dayAlerts.length > 0 || laterAlerts.length > 0 || (isToday && alertStatusText)) && (
                  <section className="v4-day-alerts" aria-label="Weather alerts">
                    {dayAlerts.map((w, i) => (
                      <div key={`${w.event}-${i}`} className="v4-day-alert">
                        {alertText(w)}
                        {w.description && <div className="v4-day-alert-description">{w.description}</div>}
                      </div>
                    ))}
                    {laterAlerts.map((w, i) => {
                      const day = s.daily.find((d) => d.key === dayKey(w.starts));
                      return day ? (
                        <button key={`${w.event}-later-${i}`} type="button" className="v4-day-alert is-later" onClick={() => setDetail({ kind: 'day', day })}>
                          <span>{alertText(w)}</span>
                          <ChevronRight size={18} aria-hidden="true" />
                        </button>
                      ) : <div key={`${w.event}-later-${i}`} className="v4-day-alert">{alertText(w)}</div>;
                    })}
                    {isToday && alertStatusText && <p className="v4-alert-note">{alertStatusText}{alertLink && <>{' '}<a href={alertLink} target="_blank" rel="noreferrer">Check official alerts</a></>}</p>}
                  </section>
                )}
                <div className="v4-day-detail-summary">
                  {weatherIcon(detailDay.cond, 48, theme.icon)}
                  <div>
                    <div style={{ fontSize: 16 }}>{detailDay.note || COND_LABEL[detailDay.cond] || detailDay.cond}</div>
                    <div style={{ marginTop: 4, fontSize: 18 }}>
                      Low {fmt(detailDay.loC)} · High {fmt(detailDay.hiC)}
                    </div>
                    <div style={{ marginTop: 4, color: 'var(--sky-muted)', fontSize: 14 }}>
                      {detailDay.prob}% chance of precipitation
                    </div>
                  </div>
                </div>
                <h3>Hourly forecast</h3>
                {detailDay.hours.length > 0 ? (
                  <>
                  <ul ref={dayHoursRef} className={`v4-day-hours${isToday ? ' is-today' : ''}`} aria-label={`Hourly forecast for ${detailDay.dateLabel}`}>
                    {detailDay.hours.map((hour) => hour.missing ? (
                      <li key={hour.at} className="is-missing" aria-label={`${hour.label}: no data`}>
                        <time>{hour.label}</time>
                        <span>—</span>
                        <span />
                        <span />
                        <strong>—</strong>
                      </li>
                    ) : (
                      <li key={hour.at} aria-current={hour.at === currentHourAt ? 'time' : undefined} aria-label={`${hour.label}: ${COND_LABEL[hour.cond] ?? hour.cond}, ${fmt(hour.t)}, ${hour.prob}% chance of precipitation, wind ${windText(hour.windMs, windSpeedUnit)}`}>
                        <time>{hour.label}</time>
                        <span className="v4-day-hour-condition">
                          <span aria-hidden="true">{weatherIcon(hour.cond, 26, theme.icon)}</span>
                          <span>{COND_LABEL[hour.cond] ?? hour.cond}</span>
                        </span>
                        <span className="v4-day-hour-precip" data-dry={hour.prob < 15 ? '' : undefined}>
                          {hour.prob >= 15 ? `${hour.prob}%` : '—'}
                        </span>
                        <span className="v4-day-hour-wind">
                          <WindArrow deg={hour.windDeg} calm={convertWindSpeed(hour.windMs, windSpeedUnit) === 0} color="currentColor" size={14} />
                          {windText(hour.windMs, windSpeedUnit)}
                        </span>
                        <strong>{fmt(hour.t)}</strong>
                      </li>
                    ))}
                  </ul>
                  <ForecastCredits providers={sourcesOf(detailDay.hours)} label={`Data sources for ${detailDay.dateLabel}`} />
                  </>
                ) : (
                  <p className="v4-day-hours-empty">Hourly forecast unavailable for this day.</p>
                )}
              </div>
            )}
        </SkyDialog>
      )}
    </div>
  );
}
