// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

// IRCv3 metadata keys (#607, #1189, #1450, #1452).

export const METADATA_KEY_RE = /^[a-z0-9_./-]+$/;

export const METADATA_COLOR_KEY = 'color';
export const METADATA_TZ_KEY = 'timezone';

export const METADATA_SUB_KEYS = [
  'display-name',
  'avatar',
  'pronouns',
  'homepage',
  'status',
  METADATA_COLOR_KEY,
  METADATA_TZ_KEY,
];

export const METADATA_VALUE_MAX_CHARS: Readonly<Record<string, number>> = {
  'display-name': 64,
  pronouns: 64,
  status: 200,
  homepage: 2048,
  avatar: 2048,
  [METADATA_COLOR_KEY]: 64,
  [METADATA_TZ_KEY]: 64,
};

/**
 * A metadata colour as `#rrggbb`, lower case, or null when it isn't hex.
 */
export function normalizeMetadataColor(value: string | null | undefined): string | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((value ?? '').trim());
  if (!m) return null;
  const hex = m[1].toLowerCase();
  return `#${hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex}`;
}

const TIME_ZONE_RE = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/;

let zonesByLower: Map<string, string> | null = null;
function listedZone(lower: string): string | undefined {
  if (!zonesByLower) {
    zonesByLower = new Map();
    try {
      for (const zone of Intl.supportedValuesOf('timeZone')) {
        zonesByLower.set(zone.toLowerCase(), zone);
      }
    } catch {
      // Runtime without Intl.supportedValuesOf('timeZone')
    }
  }
  return zonesByLower.get(lower);
}

/**
 * Validate and normalize an IANA time zone name while preserving canonical spellings
 * such as `Europe/Kyiv` and rejecting bare numeric offsets.
 */
export function normalizeTimeZone(value: string | null | undefined): string | null {
  const zone = (value ?? '').trim();
  if (!zone || zone.length > 64 || !TIME_ZONE_RE.test(zone)) return null;
  let canonical: string;
  try {
    canonical = new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
  const lower = zone.toLowerCase();
  return listedZone(lower) ?? (canonical.toLowerCase() === lower ? canonical : zone);
}

export const METADATA_EXTRA_VALUE_MAX_CHARS = 512;

export type OwnMetadataWrite = { key: string; value: string | null } | 'clear';

/**
 * Why own IRCv3 metadata cannot currently be changed, or null when permitted.
 */
export function ownMetadataRefusal(
  connected: boolean,
  limits: { maxKeys: number | null } | null | undefined,
): string | null {
  if (!connected) return 'not connected';
  if (!limits) return "this network doesn't support IRCv3 metadata";
  if (limits.maxKeys === 0) return "this network doesn't keep metadata for you";
  return null;
}
