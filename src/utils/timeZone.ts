// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

// Author clock helpers using IANA timezone names from metadata (#1450).

import { normalizeTimeZone } from '../shared/metadataKeys.js';

const formatters = new Map<string, Intl.DateTimeFormat | null>();

function formatterFor(zone: string, hour12: boolean | null): Intl.DateTimeFormat | null {
  const key = `${hour12 === null ? 'locale' : hour12 ? 12 : 24}|${zone}`;
  let fmt = formatters.get(key);
  if (fmt === undefined) {
    try {
      fmt = new Intl.DateTimeFormat(undefined, {
        timeZone: zone,
        weekday: 'short',
        hour: 'numeric',
        minute: '2-digit',
        ...(hour12 === null ? {} : { hourCycle: hour12 ? ('h12' as const) : ('h23' as const) }),
      });
    } catch {
      fmt = null;
    }
    formatters.set(key, fmt);
  }
  return fmt;
}

export function is12Hour(format: string | null | undefined): boolean {
  return /h/.test(format ?? '');
}

export function timeInZone(
  when: string | number | Date | null | undefined,
  zone: string | null | undefined,
  hour12: boolean | null = false,
): string | null {
  if (!zone || when == null || when === '') return null;
  const date = when instanceof Date ? when : new Date(when);
  if (Number.isNaN(date.getTime())) return null;
  return formatterFor(zone, hour12)?.format(date) ?? null;
}

export function timeInTypedZone(
  when: string | number | Date,
  typed: string | null | undefined,
  hour12: boolean | null = false,
): string | null {
  const zone = normalizeTimeZone(typed);
  return zone ? timeInZone(when, zone, hour12) : null;
}

export function theirTimeTitle(
  name: string,
  when: string | number | Date | null | undefined,
  zone: string | null | undefined,
  hour12: boolean | null = false,
): string | undefined {
  const time = timeInZone(when, zone, hour12);
  return time ? `${name}'s time: ${time} (${zone})` : undefined;
}

export function knownTimeZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone');
  } catch {
    return [];
  }
}

export function zonesBut(zones: readonly string[], typed: string | null | undefined): string[] {
  const held = (typed ?? '').trim().toLowerCase();
  return held ? zones.filter((z) => z.toLowerCase() !== held) : [...zones];
}

export function deviceTimeZone(): string | null {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}
