// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

export function hidesMutedRow(row: {
  hideMuted: boolean;
  muted: boolean;
  highlighted: number;
  active: boolean;
  kept: boolean;
}): boolean {
  if (!row.hideMuted || !row.muted) return false;
  return row.highlighted === 0 && !row.active && !row.kept;
}
