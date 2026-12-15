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
  dropBuffer: (networkId: number | string | null, target: string) => void;
  rekeyBuffer: (networkId: number | string | null, from: string, to: string) => void;
  reset: () => void;
}

function makeBufferKey(networkId: number | string | null, target: string): string {
  return networkId == null ? target : `${networkId}::${target}`;
}

export const useRecentBuffersStore = create<RecentBuffersState>((set, get) => ({
  keys: [],
  record: (key) =>
    set((s) => {
      const lower = key.toLowerCase();
      const deduped = s.keys.filter((entry) => entry === key || entry.toLowerCase() !== lower);
      const r: RecentBuffers = { keys: deduped };
      const changed = recordRecent(r, key) || deduped.length !== s.keys.length;
      if (!changed) return s;
      return { keys: r.keys };
    }),
  rank: (key) => {
    const keys = get().keys;
    const exact = keys.indexOf(key);
    if (exact !== -1) return exact;
    const lower = key.toLowerCase();
    const ci = keys.findIndex((entry) => entry.toLowerCase() === lower);
    return ci === -1 ? Infinity : ci;
  },
  dropBuffer: (networkId, target) => {
    const lower = makeBufferKey(networkId, target).toLowerCase();
    set((s) => {
      const keys = s.keys.filter((entry) => entry.toLowerCase() !== lower);
      return keys.length === s.keys.length ? s : { keys };
    });
  },
  rekeyBuffer: (networkId, from, to) => {
    const fromLower = makeBufferKey(networkId, from).toLowerCase();
    const toKey = makeBufferKey(networkId, to);
    set((s) => {
      if (!s.keys.some((entry) => entry.toLowerCase() === fromLower)) return s;
      const seen = new Set<string>();
      const keys: string[] = [];
      for (const entry of s.keys) {
        const mapped = entry.toLowerCase() === fromLower ? toKey : entry;
        const ml = mapped.toLowerCase();
        if (seen.has(ml)) continue;
        seen.add(ml);
        keys.push(mapped);
      }
      return { keys };
    });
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
