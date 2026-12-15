// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { useSettingsStore } from '../stores/settings';
import {
  formatDateTime,
  formatLocaleDate,
  formatTimeOfDay,
  formatTimestamp,
  parseServerTimestamp,
} from './timestamp';
import { is12Hour } from './timeZone';

function messageTimeFormat(): string {
  const settings = useSettingsStore.getState();
  const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
  const modern = isMobile || settings.effective('look.message.layout') === 'modern';
  return String(
    settings.effective(modern ? 'look.buffer.time_format_modern' : 'look.buffer.time_format') ?? '',
  );
}

export function userHour12(): boolean | undefined {
  const format = messageTimeFormat();
  return /[Hh]/.test(format) ? is12Hour(format) : undefined;
}

function tokenDate(iso: string): string {
  const format = String(useSettingsStore.getState().effective('look.buffer.date_format') ?? '');
  const t = parseServerTimestamp(iso);
  return format && Number.isFinite(t) ? formatTimestamp(new Date(t).toISOString(), format) : '';
}

export function userDate(iso: string): string {
  return tokenDate(iso) || formatLocaleDate(iso);
}

export function userDateTime(iso: string): string {
  const date = tokenDate(iso);
  if (!date) return formatDateTime(iso, userHour12());
  return `${date} ${formatTimeOfDay(iso, userHour12())}`;
}
