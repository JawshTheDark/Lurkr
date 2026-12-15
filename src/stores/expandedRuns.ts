// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { create } from 'zustand';

export type RunKeys = Set<string | number>;

interface ExpandedRunsState {
  runs: RunKeys[];
  setRuns: (updater: (prev: RunKeys[]) => RunKeys[]) => void;
  reset: () => void;
}

export const useExpandedRunsStore = create<ExpandedRunsState>((set) => ({
  runs: [],
  setRuns: (updater) => set((s) => ({ runs: updater(s.runs) })),
  reset: () => set({ runs: [] }),
}));

export function runKeys(rows: readonly { key: string | number }[]): (string | number)[] {
  const ids = rows.filter((r) => typeof r.key === 'number').map((r) => r.key);
  return ids.length > 0 ? ids : rows.map((r) => r.key);
}
