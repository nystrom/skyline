import type { ForecastProvider } from '../../types';

export type WxIconType =
  | 'clear'
  | 'clear-night'
  | 'partly'
  | 'partly-night'
  | 'cloudy'
  | 'fog'
  | 'rain'
  | 'heavy'
  | 'storm'
  | 'snow';

export interface WxSky {
  grad: string;
  text: 'light' | 'dark';
  accent: string;
  soft: string;
  line: string;
  glass: string;
}

export interface WxHour {
  label: string;
  at: number;
  dayLabel: string;  // "Today", "Tomorrow", "Mon", etc.
  dateStr: string;   // "Jun 6"
  night: boolean;
  t: number;
  prob: number;
  mm: number;
  windMs: number;
  windDeg: number;
  cond: WxIconType;
  intensity: string | null;
  sources: ForecastProvider[];
  /** No data for this hour; show a dash. */
  missing?: boolean;
  /** Shows conditions saved in the browser. */
  recorded?: boolean;
}

export type WxDayPart = 'morning' | 'afternoon' | 'night';

export interface WxDayForecast {
  /** Local calendar day, YYYY-MM-DD. */
  key: string;
  day: string;
  dateNum: number;
  dateLabel: string;
  cond: WxIconType;
  /** Representative condition per part of the day (local time); absent when no hourly data covers it. */
  parts: Partial<Record<WxDayPart, WxIconType>>;
  prob: number;
  hiC: number;
  loC: number;
  note?: string;
  hours: WxHour[];
}

export interface WxPrecip {
  kind: 'none' | 'rain' | 'snow';
  active: boolean;
  startsInMin?: number;
  startLabel?: string;
  endLabel?: string;
  durationLabel?: string;
  peakMm?: number;
  peakLabel?: string;
  headline: string;
  line: string;
}

export interface WxSevere {
  level: string;
  title: string;
  detail: string;
  sub: string;
  color: string;
}

export interface WxMarker {
  kind: 'sunrise' | 'sunset' | 'moonrise' | 'moonset';
  label: string;
  at: number;
  dateLabel: string;
  /** SunCalc phase at `at`. 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter. */
  moonPhase?: number;
  /** Southern hemisphere: the bright limb is mirrored from the northern diagram. */
  southern?: boolean;
}

export interface WxScenario {
  key: string;
  place: string;
  nowLabel: string;
  dateLabel: string;
  tempC: number;
  feelsC: number;
  cond: WxIconType;
  condLabel: string;
  hiC: number;
  loC: number;
  windKmh: number;
  windDeg: number;
  windDir: string;
  humidity: number;
  sunrise: string;
  sunset: string;
  /** Minutes after midnight in the location timezone. */
  nowMin: number;
  sunriseMin: number;
  sunsetMin: number;
  markers: WxMarker[];
  sky: WxSky;
  precip: WxPrecip;
  severe: WxSevere | null;
  hourly: WxHour[];
  daily: WxDayForecast[];
}

export type DesignVariant = 'minimal' | 'atmospheric' | 'bold' | 'v4';
