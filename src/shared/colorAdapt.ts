// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

// OKLCH palette adaptation for peer/own IRCv3 `color` metadata (#1452).
// Preserves hue while clamping lightness and chroma into the active nick palette's range.

export interface Rgb8 {
  r: number;
  g: number;
  b: number;
}

type Lab = [number, number, number];

function linear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** sRGB (8-bit) to OKLab (Bjorn Ottosson's matrices). */
export function srgbToOklab({ r, g, b }: Rgb8): Lab {
  const lr = linear(r);
  const lg = linear(g);
  const lb = linear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToLinear([l, a, b]: Lab): [number, number, number] {
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
}

function inGamut(lab: Lab): boolean {
  return oklabToLinear(lab).every((c) => c >= -1e-4 && c <= 1 + 1e-4);
}

function gamma(linearChannel: number): number {
  const c = Math.min(1, Math.max(0, linearChannel));
  return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
}

function fromLch(l: number, c: number, h: number): Lab {
  return [l, c * Math.cos(h), c * Math.sin(h)];
}

function maxChroma(l: number, h: number): number {
  let lo = 0;
  let hi = 0.4;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (inGamut(fromLch(l, mid, h))) lo = mid;
    else hi = mid;
  }
  return lo;
}

function toLchs(rgb: Rgb8): { l: number; c: number; h: number; s: number } {
  const [l, a, b] = srgbToOklab(rgb);
  const c = Math.hypot(a, b);
  if (c < 0.01) return { l, c: 0, h: 0, s: 0 };
  const h = Math.atan2(b, a);
  const most = maxChroma(l, h);
  return { l, c, h, s: most > 0 ? Math.min(1, c / most) : 0 };
}

/**
 * Adapt `target` to the palette's lightness range and chroma ceiling while keeping hue.
 */
export function adaptToPalette(target: Rgb8, palette: ReadonlyArray<Rgb8 | null>): Rgb8 | null {
  const tones = palette.filter((entry): entry is Rgb8 => !!entry).map(toLchs);
  if (!tones.length) return null;
  const lightest = Math.max(...tones.map((t) => t.l));
  const darkest = Math.min(...tones.map((t) => t.l));
  const vivid = Math.max(...tones.map((t) => t.c));
  const { l: ownL, h, s } = toLchs(target);
  const l = Math.min(lightest, Math.max(darkest, ownL));
  const c = Math.min(s * maxChroma(l, h), vivid);
  const [r, g, b] = oklabToLinear(fromLch(l, c, h));
  return { r: gamma(r), g: gamma(g), b: gamma(b) };
}

export function rgbToHex({ r, g, b }: Rgb8): string {
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Index of the palette entry nearest in OKLab hue-chroma tint to `target`, or -1 for
 * greys or empty palettes.
 */
export function snapToPalette(target: Rgb8, palette: ReadonlyArray<Rgb8 | null>): number {
  const adapted = adaptToPalette(target, palette);
  if (!adapted) return -1;
  const [, ta, tb] = srgbToOklab(adapted);
  if (Math.hypot(ta, tb) < 0.01) return -1;
  let best = -1;
  let bestDistance = Infinity;
  for (let i = 0; i < palette.length; i++) {
    const entry = palette[i];
    if (!entry) continue;
    const [, a, b] = srgbToOklab(entry);
    const distance = (a - ta) ** 2 + (b - tb) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = i;
    }
  }
  return best;
}
