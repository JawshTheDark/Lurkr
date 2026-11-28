// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { create } from 'zustand';
import { api } from '../api';
import { recordRecent, type RecentBuffers } from '../utils/recentBuffers';
import type { NetworkPreset } from '../utils/builtinNetworks';

export type { NetworkPreset };

interface RecentBuffersState {
  keys: string[];
  record: (key: string) => void;
  rank: (key: string) => number;
  reset: () => void;
}

export const useRecentBuffersStore = create<RecentBuffersState>((set, get) => ({
  keys: [],
  record: (key) =>
    set((s) => {
      const r: RecentBuffers = { keys: [...s.keys] };
      if (!recordRecent(r, key)) return s;
      return { keys: r.keys };
    }),
  rank: (key) => {
    const idx = get().keys.indexOf(key);
    return idx === -1 ? Infinity : idx;
  },
  reset: () => set({ keys: [] }),
}));

function countOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

interface NetworkPresetsState {
  presets: NetworkPreset[];
  allowUserDefined: boolean;
  loaded: boolean;
  fetchAll: () => Promise<void>;
  reset: () => void;
}

export const useNetworkPresetsStore = create<NetworkPresetsState>((set, get) => ({
  presets: [],
  allowUserDefined: true,
  loaded: false,
  fetchAll: async () => {
    if (get().loaded) return;
    try {
      const data = await api<{ presets?: Array<Record<string, unknown>>; allowUserDefined?: boolean }>(
        '/api/network-presets',
      );
      const presets: NetworkPreset[] = (data.presets ?? []).map((p) => ({
        instanceId: Number(p.id),
        name: String(p.name || ''),
        host: String(p.host || ''),
        port: Number(p.port || 6697),
        tls: !!p.tls,
        saslLikelyRequired: !!p.saslLikelyRequired,
        recommendedChannels: Array.isArray(p.channels)
          ? p.channels.filter((c): c is string => typeof c === 'string')
          : [],
        website: '',
        users: countOrNull(p.users),
        channels: countOrNull(p.channelCount),
        tags: Array.isArray(p.tags)
          ? p.tags.filter((t): t is string => typeof t === 'string')
          : [],
        isInstance: true,
      }));
      set({
        presets,
        allowUserDefined: data.allowUserDefined !== false,
        loaded: true,
      });
    } catch {
      set({ loaded: true });
    }
  },
  reset: () => set({ presets: [], allowUserDefined: true, loaded: false }),
}));
