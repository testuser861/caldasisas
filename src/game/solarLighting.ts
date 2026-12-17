import type { WeatherState, WeatherType } from './types';

export const SOLAR_START_HOURS = 10.25;
export const SOLAR_HOURS_PER_SIM_SEC = 0.02; // ~1200 sim seconds (20 min) per gradual 24h day/night cycle

export type RgbTuple = [number, number, number];

export interface Vec3Tuple {
  x: number;
  y: number;
  z: number;
}

export interface SolarLightingState {
  solarHours: number;
  sunElevation: number; // [-1, 1]
  moonElevation: number; // [-1, 1], exact opposite of sunElevation
  daylight01: number; // 0 = night, 1 = full day
  twilight01: number; // golden hour warm glow near sunrise/sunset
  nightAmount: number; // 0 = bright day, 1 = moonlit night
  rainAmount: number; // 0..1
  sunDir: Vec3Tuple; // true sun direction unit vector
  moonDir: Vec3Tuple; // true moon direction unit vector (strictly opposite sunDir)
  keyLightDir: Vec3Tuple; // unit direction toward active shadow-casting celestial light (sun or moon)
  sunDiscVisible: boolean;
  sunDiscIntensity: number;
  moonDiscVisible: boolean;
  moonDiscIntensity: number;
  starVisibility: number;
  skyTopRgb: RgbTuple;
  skyHorizonRgb: RgbTuple;
  fogRgb: RgbTuple;
  fogDensity: number;
  keyLightRgb: RgbTuple;
  keyLightIntensity: number;
  hemiSkyRgb: RgbTuple;
  hemiGroundRgb: RgbTuple;
  hemiIntensity: number;
  environmentIntensity: number;
  exposure: number;
  unlitTintRgb: RgbTuple;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function lerpRgbInto(out: RgbTuple, a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  out[0] = lerp(a[0], b[0], t);
  out[1] = lerp(a[1], b[1], t);
  out[2] = lerp(a[2], b[2], t);
  return out;
}

function normalizeVec3(x: number, y: number, z: number): Vec3Tuple {
  const len = Math.hypot(x, y, z) || 1;
  return { x: x / len, y: y / len, z: z / len };
}

export function wrapSolarHours(hours: number): number {
  const mod = hours % 24;
  return mod < 0 ? mod + 24 : mod;
}

function shortestSolarDelta(fromHours: number, toHours: number): number {
  let diff = wrapSolarHours(toHours) - wrapSolarHours(fromHours);
  if (diff > 12) diff -= 24;
  if (diff < -12) diff += 24;
  return diff;
}

/**
 * Advances solar time gradually and continuously with simulation time.
 * When manually toggling weather into or out of 'night', smoothly glides the sun/moon
 * along the sky arc to match the chosen state.
 */
export function stepSolarTime(
  solarHours: number,
  weather: WeatherState,
  simDt: number
): number {
  if (simDt <= 0) return wrapSolarHours(solarHours);
  const cur = wrapSolarHours(solarHours);
  const activeWeather: WeatherType = weather.blend > 0.5 ? weather.next : weather.current;

  if (weather.current === 'night' && weather.next !== 'night') {
    const needsMorningGlide = cur < 9.4 || cur >= 19.2;
    if (needsMorningGlide) {
      const targetMorning = 9.5;
      const diff = shortestSolarDelta(cur, targetMorning);
      const step = Math.sign(diff) * Math.min(Math.abs(diff), simDt * 11.0);
      return wrapSolarHours(cur + step);
    }
  } else if (activeWeather === 'night') {
    const needsNightGlide = cur >= 5.8 && cur < 22.4;
    if (needsNightGlide) {
      const targetNight = 22.5;
      const diff = shortestSolarDelta(cur, targetNight);
      const step = Math.sign(diff) * Math.min(Math.abs(diff), simDt * 11.0);
      return wrapSolarHours(cur + step);
    }
  }

  return wrapSolarHours(cur + simDt * SOLAR_HOURS_PER_SIM_SEC);
}

/**
 * Computes sun direction along an equatorial Andean solar arc and places the Moon
 * strictly on the opposite side of the sky (-sunDir):
 * - Sun rises East (+X) ~06:00, zenith (+Y) ~12:00, sets West (-X) ~18:00.
 * - Moon rises East (+X) ~18:00, zenith (+Y) ~00:00, sets West (-X) ~06:00.
 */
export function computeSolarArc(solarHours: number): {
  sunDir: Vec3Tuple;
  moonDir: Vec3Tuple;
  keyLightDir: Vec3Tuple;
  sunElevation: number;
  moonElevation: number;
  sunLightWeight: number;
  moonLightWeight: number;
  daylight01: number;
  twilight01: number;
  solarNight01: number;
} {
  const h = wrapSolarHours(solarHours);
  const hourAngle = ((h - 12) / 24) * Math.PI * 2;
  const rawX = -Math.sin(hourAngle);
  const rawY = Math.cos(hourAngle) * Math.cos(0.24);
  const rawZ = 0.28 + Math.sin(hourAngle) * 0.14;

  const sunDir = normalizeVec3(rawX, rawY, rawZ);
  const moonDir: Vec3Tuple = {
    x: -sunDir.x,
    y: -sunDir.y,
    z: -sunDir.z,
  };
  const sunElevation = sunDir.y;
  const moonElevation = moonDir.y;

  const daylight01 = smoothstep(-0.08, 0.28, sunElevation);
  const solarNight01 = 1 - smoothstep(-0.16, 0.14, sunElevation);
  const twilight01 =
    smoothstep(-0.18, 0.03, sunElevation) * (1 - smoothstep(0.05, 0.36, sunElevation));

  // Smooth fade-out / fade-in at horizon so directional shadow handoff between sun and moon has zero pop
  const sunLightWeight = smoothstep(0.015, 0.22, sunElevation);
  const moonLightWeight = smoothstep(0.015, 0.22, moonElevation);

  const useSunKey = sunElevation >= 0;
  const activeBody = useSunKey ? sunDir : moonDir;
  const keyLightDir = normalizeVec3(activeBody.x, Math.max(0.12, activeBody.y), activeBody.z);

  return {
    sunDir,
    moonDir,
    keyLightDir,
    sunElevation,
    moonElevation,
    sunLightWeight,
    moonLightWeight,
    daylight01,
    twilight01,
    solarNight01,
  };
}

// Normalized sRGB color anchors (0..1)
const DAY_SKY_TOP: RgbTuple = [0.114, 0.306, 0.847]; // #1d4ed8
const DAY_SKY_HORIZON: RgbTuple = [0.729, 0.902, 0.992]; // #bae6fd
const DAY_FOG: RgbTuple = [0.647, 0.847, 0.953]; // #a5d8f3
const DAY_SUN: RgbTuple = [1.0, 0.955, 0.86];
const DAY_HEMI_SKY: RgbTuple = [0.576, 0.773, 0.992];
const DAY_HEMI_GND: RgbTuple = [0.302, 0.420, 0.263];

const TWILIGHT_SKY_TOP: RgbTuple = [0.16, 0.21, 0.46];
const TWILIGHT_SKY_HORIZON: RgbTuple = [0.96, 0.56, 0.34];
const TWILIGHT_FOG: RgbTuple = [0.68, 0.48, 0.42];
const TWILIGHT_SUN: RgbTuple = [1.0, 0.66, 0.36];
const TWILIGHT_HEMI_SKY: RgbTuple = [0.78, 0.52, 0.45];
const TWILIGHT_HEMI_GND: RgbTuple = [0.22, 0.19, 0.18];

// Soft moonlit night palette: buildings/streets remain clearly readable in gentle silver-blue moonlight
const NIGHT_SKY_TOP: RgbTuple = [0.015, 0.032, 0.095];
const NIGHT_SKY_HORIZON: RgbTuple = [0.055, 0.105, 0.24];
const NIGHT_FOG: RgbTuple = [0.038, 0.070, 0.165];
const NIGHT_MOON: RgbTuple = [0.62, 0.76, 0.98];
const NIGHT_HEMI_SKY: RgbTuple = [0.22, 0.34, 0.58];
const NIGHT_HEMI_GND: RgbTuple = [0.05, 0.07, 0.12];

const RAIN_SKY_TOP: RgbTuple = [0.18, 0.23, 0.31];
const RAIN_SKY_HORIZON: RgbTuple = [0.45, 0.52, 0.60];
const RAIN_FOG: RgbTuple = [0.40, 0.47, 0.55];

const STORM_SKY_TOP: RgbTuple = [0.055, 0.085, 0.15];
const STORM_SKY_HORIZON: RgbTuple = [0.17, 0.23, 0.32];
const STORM_FOG: RgbTuple = [0.13, 0.18, 0.26];

const FOG_SKY_TOP: RgbTuple = [0.56, 0.62, 0.70];
const FOG_SKY_HORIZON: RgbTuple = [0.77, 0.81, 0.86];
const FOG_FOG: RgbTuple = [0.73, 0.77, 0.83];

const WHITE_RGB: RgbTuple = [1, 1, 1];
const TWILIGHT_UNLIT_TINT: RgbTuple = [0.88, 0.76, 0.72];
const NIGHT_UNLIT_TINT: RgbTuple = [0.16, 0.21, 0.32];

function weatherModulation(kind: WeatherType): {
  rainAlpha: number;
  overcast: number;
  storm: number;
  fog: number;
  forcedNight: number;
  fogDensityBase: number;
} {
  switch (kind) {
    case 'clear':
      return { rainAlpha: 0, overcast: 0, storm: 0, fog: 0, forcedNight: 0, fogDensityBase: 0.00105 };
    case 'rain':
      return { rainAlpha: 0.44, overcast: 0.72, storm: 0, fog: 0, forcedNight: 0.16, fogDensityBase: 0.0024 };
    case 'storm':
      return { rainAlpha: 0.68, overcast: 0.9, storm: 1, fog: 0, forcedNight: 0.42, fogDensityBase: 0.0033 };
    case 'fog':
      return { rainAlpha: 0, overcast: 0.55, storm: 0, fog: 1, forcedNight: 0.06, fogDensityBase: 0.0046 };
    case 'night':
      return { rainAlpha: 0, overcast: 0.04, storm: 0, fog: 0, forcedNight: 1, fogDensityBase: 0.00185 };
  }
}

/**
 * Computes full sun-and-moon-driven global lighting (directional sun/moon, hemisphere fill, IBL intensity,
 * sky gradient, fog, and unlit LOD2/horizon tint) with a gradual realistic day/night cycle and soft moonlight.
 */
export function computeSolarLightingState(
  solarHours: number,
  weather: WeatherState
): SolarLightingState {
  const arc = computeSolarArc(solarHours);
  const wa = weatherModulation(weather.current);
  const wb = weatherModulation(weather.next);
  const bt = clamp01(weather.blend);

  const rainAlpha = lerp(wa.rainAlpha, wb.rainAlpha, bt);
  const overcast = lerp(wa.overcast, wb.overcast, bt);
  const storm = lerp(wa.storm, wb.storm, bt);
  const fogCover = lerp(wa.fog, wb.fog, bt);
  const forcedNight = lerp(wa.forcedNight, wb.forcedNight, bt);
  const fogDensity = lerp(wa.fogDensityBase, wb.fogDensityBase, bt);

  const nightAmount = clamp01(Math.max(arc.solarNight01, forcedNight));
  const twilight = arc.twilight01 * (1 - forcedNight * 0.85);
  const sunElevationFactor = clamp01(arc.sunElevation * 1.15);

  const skyTopRgb: RgbTuple = [0, 0, 0];
  const skyHorizonRgb: RgbTuple = [0, 0, 0];
  const fogRgb: RgbTuple = [0, 0, 0];
  const keyLightRgb: RgbTuple = [0, 0, 0];
  const hemiSkyRgb: RgbTuple = [0, 0, 0];
  const hemiGroundRgb: RgbTuple = [0, 0, 0];
  const unlitTintRgb: RgbTuple = [1, 1, 1];

  // Base clear day -> twilight -> moonlit night curve
  lerpRgbInto(skyTopRgb, NIGHT_SKY_TOP, DAY_SKY_TOP, 1 - nightAmount);
  lerpRgbInto(skyTopRgb, skyTopRgb, TWILIGHT_SKY_TOP, twilight * 0.82);

  lerpRgbInto(skyHorizonRgb, NIGHT_SKY_HORIZON, DAY_SKY_HORIZON, 1 - nightAmount);
  lerpRgbInto(skyHorizonRgb, skyHorizonRgb, TWILIGHT_SKY_HORIZON, twilight * 0.88);

  lerpRgbInto(fogRgb, NIGHT_FOG, DAY_FOG, 1 - nightAmount);
  lerpRgbInto(fogRgb, fogRgb, TWILIGHT_FOG, twilight * 0.82);

  // Key directional color: warm sun by day/twilight, cool silver-blue moonlight at night
  const useMoonColor = arc.moonLightWeight > arc.sunLightWeight || forcedNight > 0.7;
  if (useMoonColor) {
    keyLightRgb[0] = NIGHT_MOON[0];
    keyLightRgb[1] = NIGHT_MOON[1];
    keyLightRgb[2] = NIGHT_MOON[2];
  } else {
    lerpRgbInto(keyLightRgb, TWILIGHT_SUN, DAY_SUN, clamp01(arc.sunElevation * 3.0));
  }

  lerpRgbInto(hemiSkyRgb, NIGHT_HEMI_SKY, DAY_HEMI_SKY, 1 - nightAmount);
  lerpRgbInto(hemiSkyRgb, hemiSkyRgb, TWILIGHT_HEMI_SKY, twilight * 0.75);

  lerpRgbInto(hemiGroundRgb, NIGHT_HEMI_GND, DAY_HEMI_GND, 1 - nightAmount);
  lerpRgbInto(hemiGroundRgb, hemiGroundRgb, TWILIGHT_HEMI_GND, twilight * 0.7);

  lerpRgbInto(unlitTintRgb, NIGHT_UNLIT_TINT, WHITE_RGB, 1 - nightAmount);
  lerpRgbInto(unlitTintRgb, unlitTintRgb, TWILIGHT_UNLIT_TINT, twilight * 0.65);

  const perceptualDay = Math.pow(1 - nightAmount, 2.0);

  // Weather atmospheric damping (darkens overcast/storm/fog layers coherently with time of day)
  if (overcast > 0.01) {
    const dimDay = 0.14 + perceptualDay * 0.86;
    const targetTop: RgbTuple = [
      lerp(RAIN_SKY_TOP[0], STORM_SKY_TOP[0], storm) * dimDay,
      lerp(RAIN_SKY_TOP[1], STORM_SKY_TOP[1], storm) * dimDay,
      lerp(RAIN_SKY_TOP[2], STORM_SKY_TOP[2], storm) * dimDay,
    ];
    const targetHor: RgbTuple = [
      lerp(RAIN_SKY_HORIZON[0], STORM_SKY_HORIZON[0], storm) * dimDay,
      lerp(RAIN_SKY_HORIZON[1], STORM_SKY_HORIZON[1], storm) * dimDay,
      lerp(RAIN_SKY_HORIZON[2], STORM_SKY_HORIZON[2], storm) * dimDay,
    ];
    const targetFog: RgbTuple = [
      lerp(RAIN_FOG[0], STORM_FOG[0], storm) * dimDay,
      lerp(RAIN_FOG[1], STORM_FOG[1], storm) * dimDay,
      lerp(RAIN_FOG[2], STORM_FOG[2], storm) * dimDay,
    ];
    lerpRgbInto(skyTopRgb, skyTopRgb, targetTop, overcast * 0.85);
    lerpRgbInto(skyHorizonRgb, skyHorizonRgb, targetHor, overcast * 0.85);
    lerpRgbInto(fogRgb, fogRgb, targetFog, overcast * 0.88);
    if (fogCover > 0.01) {
      lerpRgbInto(
        skyTopRgb,
        skyTopRgb,
        [FOG_SKY_TOP[0] * dimDay, FOG_SKY_TOP[1] * dimDay, FOG_SKY_TOP[2] * dimDay],
        fogCover * 0.72
      );
      lerpRgbInto(
        skyHorizonRgb,
        skyHorizonRgb,
        [FOG_SKY_HORIZON[0] * dimDay, FOG_SKY_HORIZON[1] * dimDay, FOG_SKY_HORIZON[2] * dimDay],
        fogCover * 0.78
      );
      lerpRgbInto(
        fogRgb,
        fogRgb,
        [FOG_FOG[0] * dimDay, FOG_FOG[1] * dimDay, FOG_FOG[2] * dimDay],
        fogCover * 0.82
      );
    }
    const cloudTintScale = 1 - overcast * 0.28;
    unlitTintRgb[0] *= cloudTintScale;
    unlitTintRgb[1] *= cloudTintScale;
    unlitTintRgb[2] *= cloudTintScale;
  }

  // Lightning flash lift during storms
  const flash = clamp01(weather.lightningFlash);
  if (flash > 0.02) {
    lerpRgbInto(skyTopRgb, skyTopRgb, DAY_SKY_HORIZON, flash * 0.65);
    lerpRgbInto(skyHorizonRgb, skyHorizonRgb, DAY_SKY_HORIZON, flash * 0.75);
  }

  // Directional key light: bright sun above horizon cross-fading smoothly into soft moonlight opposite the sun
  const weatherAtten = 1 - overcast * (0.58 + storm * 0.16);
  const sunPower = (1.35 + sunElevationFactor * 1.15) * arc.sunLightWeight * (1 - forcedNight * 0.9);
  const effectiveMoonWeight = Math.max(arc.moonLightWeight, forcedNight * 0.9);
  const moonPower = 0.44 * effectiveMoonWeight;
  const keyLightIntensity = Math.max(sunPower, moonPower) * weatherAtten + flash * 3.2;

  // Hemisphere ambient fill stays soft and readable at night under moonlight instead of pitch black
  const baseHemiPower = lerp(0.18, 0.62 + sunElevationFactor * 0.26, perceptualDay);
  const hemiIntensity = baseHemiPower * (1 - overcast * 0.22) + flash * 0.8;

  // Subtle lunar skylight IBL so buildings stay darker than daytime (making headlights stand out) yet readable
  const baseEnvIntensity = lerp(0.08, 0.68 + sunElevationFactor * 0.24, perceptualDay);
  const environmentIntensity = baseEnvIntensity * (1 - overcast * 0.35) + flash * 0.35;

  const exposure = lerp(0.98, 1.08, 1 - nightAmount);
  const clearSkyFactor = clamp01(1 - overcast * 0.88);
  const sunDiscIntensity =
    clearSkyFactor * smoothstep(-0.04, 0.16, arc.sunElevation) * (1 - forcedNight * 0.95);
  const moonDiscIntensity =
    clearSkyFactor * Math.max(smoothstep(-0.04, 0.16, arc.moonElevation), forcedNight * 0.85);
  const starVisibility = clearSkyFactor * smoothstep(0.28, 0.92, nightAmount);

  return {
    solarHours: wrapSolarHours(solarHours),
    sunElevation: arc.sunElevation,
    moonElevation: arc.moonElevation,
    daylight01: arc.daylight01,
    twilight01: twilight,
    nightAmount,
    rainAmount: Math.min(1, rainAlpha * 1.25),
    sunDir: arc.sunDir,
    moonDir: arc.moonDir,
    keyLightDir: arc.keyLightDir,
    sunDiscVisible: sunDiscIntensity > 0.02,
    sunDiscIntensity,
    moonDiscVisible: moonDiscIntensity > 0.02,
    moonDiscIntensity,
    starVisibility,
    skyTopRgb,
    skyHorizonRgb,
    fogRgb,
    fogDensity,
    keyLightRgb,
    keyLightIntensity,
    hemiSkyRgb,
    hemiGroundRgb,
    hemiIntensity,
    environmentIntensity,
    exposure,
    unlitTintRgb,
  };
}
