// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

// Resolve arbitrary CSS colors (hex, var(), oklch(), color-mix(), etc.) to sRGB
// against the active document theme.

import { parseComputedRgb, parseHex, type RGB } from './color';

export function resolveCssColor(value: string, host: HTMLElement | null): RGB | null {
  const v = value.trim();
  if (!v) return null;
  const hex = parseHex(v);
  if (hex) return hex;
  if (!host || typeof document === 'undefined') return null;
  if (typeof CSS !== 'undefined' && CSS.supports && !CSS.supports('color', v)) return null;
  const probe = document.createElement('span');
  probe.style.color = v;
  if (!probe.style.color) return null;
  host.appendChild(probe);
  const computedColor = getComputedStyle(probe).color;
  host.removeChild(probe);
  const rgb = parseComputedRgb(computedColor);
  if (rgb) return rgb;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = computedColor;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    if (d[3] === 0) return null;
    return { r: d[0], g: d[1], b: d[2] };
  } catch {
    return null;
  }
}

let epochCount = 0;
export function bumpThemeEpoch(): void {
  epochCount += 1;
}

export function getThemeEpoch(): number {
  return epochCount;
}

const resolved = new Map<string, RGB | null>();
let resolvedEpoch = -1;

export function themeColor(value: string | null | undefined): RGB | null {
  const v = value?.trim();
  if (!v) return null;
  const hex = parseHex(v);
  if (hex) return hex;
  if (epochCount !== resolvedEpoch) {
    resolved.clear();
    resolvedEpoch = epochCount;
  }
  if (resolved.has(v)) return resolved.get(v) ?? null;
  const rgb = typeof document === 'undefined' ? null : resolveCssColor(v, document.body);
  resolved.set(v, rgb);
  return rgb;
}
