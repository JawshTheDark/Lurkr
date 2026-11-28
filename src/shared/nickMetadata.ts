// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

// Private user overrides laid on top of peer IRCv3 metadata (#1449).

import { METADATA_COLOR_KEY, METADATA_TZ_KEY } from './metadataKeys.js';

export const NICK_METADATA_KEYS = [
  'display-name',
  'avatar',
  METADATA_COLOR_KEY,
  METADATA_TZ_KEY,
] as const;
export type NickMetadataKey = (typeof NICK_METADATA_KEYS)[number];

export const NICK_METADATA_HIDEABLE: ReadonlySet<string> = new Set(['display-name', 'avatar']);

export type NickMetadataValues = Record<string, string | null>;

export function isNickMetadataKey(key: unknown): key is NickMetadataKey {
  return typeof key === 'string' && (NICK_METADATA_KEYS as readonly string[]).includes(key);
}

export function parseColorSlot(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || !/^\d{1,4}$/.test(value)) return null;
  return Number(value);
}

interface OverlaidFields {
  displayName?: string;
  avatarUrl?: string | null;
  color?: string;
  tz?: string;
}

/**
 * Layer user-authored private nick metadata overrides on top of a peer's wire metadata.
 */
export function effectiveMetadata<T extends OverlaidFields>(
  wire: T | null | undefined,
  mine: NickMetadataValues | null | undefined,
): (T & { colorSlot?: number }) | null {
  if (!mine || Object.keys(mine).length === 0) return wire ?? null;
  const out = { ...wire } as T & { colorSlot?: number };
  if (Object.hasOwn(mine, 'display-name')) {
    const name = mine['display-name'];
    if (name) out.displayName = name;
    else delete out.displayName;
  }
  if (Object.hasOwn(mine, 'avatar') && mine.avatar === null) delete out.avatarUrl;
  const slot = parseColorSlot(mine[METADATA_COLOR_KEY]);
  if (slot !== null) out.colorSlot = slot;
  const zone = mine[METADATA_TZ_KEY];
  if (zone) out.tz = zone;
  return Object.keys(out).length ? out : null;
}
