// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

export type ExportScope = 'buffer' | 'network' | 'all';

export function parseExportScope(argLine: string): ExportScope | null {
  const arg = argLine.trim().toLowerCase();
  if (!arg) return 'buffer';
  if (arg === 'network' || arg === 'net') return 'network';
  if (arg === 'all') return 'all';
  return null;
}
