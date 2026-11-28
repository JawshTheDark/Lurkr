// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { adaptToPalette, rgbToHex, snapToPalette } from '../shared/colorAdapt';
import { useNetworksStore } from '../stores/networks';
import { useSettingsStore } from '../stores/settings';
import { getDefault } from '../utils/settingsRegistry';
import { nickColor, type NickColorHash } from '../utils/nickColor';
import { parseHex } from './color';
import { themeColor } from './cssColor';

const FALLBACK_MIRC_PALETTE = [
  '#ffffff',
  '#000000',
  '#6799f3',
  '#a9dc76',
  '#ff6188',
  '#ed6c89',
  '#ab9df2',
  '#fc9867',
  '#ffd866',
  '#b3db82',
  '#78dce8',
  '#a0f1ff',
  '#7ba4ff',
  '#ff7494',
  '#7f7f7f',
  '#d2d2d2',
];

export function getMircPalette(): string[] {
  const raw = useSettingsStore.getState().effective('look.color.mirc_colors');
  const def = getDefault('look.color.mirc_colors');
  const base = Array.isArray(def) ? def.map(String) : FALLBACK_MIRC_PALETTE;
  if (!Array.isArray(raw) || raw.length === 0) return base;
  return base.map((fallback, idx) => {
    const val = raw[idx];
    return typeof val === 'string' && val.trim() ? val.trim() : fallback;
  });
}

export function resolveNickPalette(): string[] {
  const settings = useSettingsStore.getState();
  const fallbackPalette = Array.isArray(getDefault('look.nick.colors'))
    ? (getDefault('look.nick.colors') as string[])
    : ['#a99dec'];
  const paletteRaw = settings.effective('look.nick.colors');
  const palette = Array.isArray(paletteRaw)
    ? paletteRaw.map((c) => String(c).trim()).filter(Boolean)
    : [];
  return palette.length > 0 ? palette : fallbackPalette;
}

export function adaptNickColor(
  hex: string | null | undefined,
  palette: readonly string[] = resolveNickPalette(),
): string | null {
  if (!hex) return null;
  const rgb = parseHex(hex);
  if (!rgb) return null;
  const paletteRgb = palette.map((entry) => themeColor(entry));
  const adapted = adaptToPalette(rgb, paletteRgb);
  return adapted ? rgbToHex(adapted) : null;
}

export function snapNickColorToPalette(
  hex: string | null | undefined,
  palette: readonly string[] = resolveNickPalette(),
): number {
  if (!hex) return -1;
  const rgb = parseHex(hex);
  if (!rgb) return -1;
  const paletteRgb = palette.map((entry) => themeColor(entry));
  return snapToPalette(rgb, paletteRgb);
}

export interface ResolveThemedNickColorOpts {
  networkId?: number | string | null;
  relayed?: boolean;
}

export function resolveThemedNickColor(
  nick: string | null | undefined,
  isSelf = false,
  opts?: ResolveThemedNickColorOpts,
): string | null {
  if (!nick) return null;
  const settings = useSettingsStore.getState();
  const palette = resolveNickPalette();

  if (isSelf) {
    if (opts?.networkId != null && !opts.relayed) {
      const wire = useNetworksStore.getState().wireMetadataFor(opts.networkId, nick);
      const ownAdapted = adaptNickColor(wire?.color, palette);
      if (ownAdapted) return ownAdapted;
    }
    const selfColor = settings.effective('look.nick.self_color');
    if (typeof selfColor === 'string' && selfColor.trim()) {
      return selfColor.trim();
    }
    return 'var(--fg)';
  }

  if (opts?.networkId != null && !opts.relayed) {
    const meta = useNetworksStore.getState().metadataFor(opts.networkId, nick);
    if (meta?.colorSlot != null && palette.length > 0) {
      return palette[meta.colorSlot % palette.length];
    }
    const metaAdapted = adaptNickColor(meta?.color, palette);
    if (metaAdapted) return metaAdapted;
  }

  const hashSetting = settings.effective('look.nick.color_hash');
  if (hashSetting === false) {
    return null;
  }
  const hash: NickColorHash = hashSetting === 'sum' ? 'sum' : 'djb2-32';
  const stopCharsRaw = settings.effective('look.nick.color_stop_chars');
  const stopChars = typeof stopCharsRaw === 'string' ? stopCharsRaw : '_-|`';
  return nickColor(nick, {
    palette,
    stopChars,
    hash,
  });
}
