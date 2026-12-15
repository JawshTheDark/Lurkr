// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { create } from 'zustand';
import { sameName } from '../utils/foldName';

interface FishTargetsState {
  byNetwork: Record<number | string, string[]>;
  hasKey: (networkId: number | string | null, target: string) => boolean;
  applySnapshot: (networks: any[]) => void;
  applyChange: (networkId: number | string, targets: unknown) => void;
  reset: () => void;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

export const useFishTargetsStore = create<FishTargetsState>((set, get) => ({
  byNetwork: {},
  hasKey: (networkId, target) => {
    if (networkId == null) return false;
    const names = get().byNetwork[networkId];
    return !!names?.some((name) => sameName(networkId, name, target));
  },
  applySnapshot: (networks) => {
    const next: Record<number | string, string[]> = {};
    for (const n of networks || []) {
      if (n?.networkId != null) next[n.networkId] = stringList(n.fishTargets);
    }
    set({ byNetwork: next });
  },
  applyChange: (networkId, targets) => {
    set((s) => ({
      byNetwork: {
        ...s.byNetwork,
        [networkId]: stringList(targets),
      },
    }));
  },
  reset: () => set({ byNetwork: {} }),
}));
