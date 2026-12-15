// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { create } from 'zustand';
import { socketSend } from '../services/socketBus';
import { idFor, useBuffersStore } from './buffers';
import { isChannelTarget } from '../shared/channels';
import { sameName } from '../utils/foldName';

export interface FavoriteEntry {
  networkId: number;
  target: string;
  bufferId: number;
}

function isEntry(e: FavoriteEntry, networkId: number | string, target: string): boolean {
  return Number(e.networkId) === Number(networkId) && sameName(networkId, e.target, target);
}

interface FavoritesState {
  entries: FavoriteEntry[];
  isFavorite: (networkId: number | string, target: string) => boolean;
  favoriteKeys: () => Set<string>;
  sections: () => { friends: FavoriteEntry[]; channels: FavoriteEntry[] };
  orderInjection: () => {
    friends: FavoriteEntry[];
    channels: FavoriteEntry[];
    excludeKeys: Set<string>;
  };
  apply: (entries: FavoriteEntry[]) => void;
  favorite: (networkId: number | string, target: string) => void;
  unfavorite: (networkId: number | string, target: string) => void;
  reorder: (entriesOrIds: number[] | FavoriteEntry[]) => void;
  dropBuffer: (networkId: number | string | null, target: string) => void;
  rekeyBuffer: (networkId: number | string | null, from: string, to: string) => void;
  reset: () => void;
}

export const useFavoritesStore = create<FavoritesState>((set, get) => ({
  entries: [],
  isFavorite: (networkId, target) => get().entries.some((e) => isEntry(e, networkId, target)),
  favoriteKeys: () => {
    const secs = get().sections();
    return new Set([...secs.friends, ...secs.channels].map((e) => `${e.networkId}::${e.target}`));
  },
  sections: () => {
    const findByTarget = useBuffersStore.getState().findByTarget;
    const friends: FavoriteEntry[] = [];
    const channels: FavoriteEntry[] = [];
    for (const e of get().entries) {
      const nid = Number(e.networkId);
      const buf = findByTarget(nid, e.target);
      if (!buf) continue;
      if (buf.kind === 'server' || buf.kind === 'system') continue;
      const resolved =
        buf.target === e.target && e.networkId === nid ? e : { ...e, networkId: nid, target: buf.target };
      if (isChannelTarget(buf.target)) channels.push(resolved);
      else friends.push(resolved);
    }
    return { friends, channels };
  },
  orderInjection: () => {
    const secs = get().sections();
    return { friends: secs.friends, channels: secs.channels, excludeKeys: get().favoriteKeys() };
  },
  apply: (entries) => set({ entries: Array.isArray(entries) ? [...entries] : [] }),
  favorite: (networkId, target) => {
    socketSend({
      type: 'favorite-buffer',
      networkId,
      target,
      bufferId: idFor(networkId, target),
    });
  },
  unfavorite: (networkId, target) => {
    socketSend({
      type: 'unfavorite-buffer',
      networkId,
      target,
      bufferId: idFor(networkId, target),
    });
  },
  reorder: (entriesOrIds) => {
    const bufferIds = (entriesOrIds || [])
      .map((item) => (typeof item === 'number' ? item : item?.bufferId))
      .filter((id): id is number => typeof id === 'number' && Number.isFinite(id));
    socketSend({ type: 'reorder-favorites', bufferIds });
  },
  dropBuffer: (networkId, target) => {
    if (networkId == null) return;
    set((s) => ({
      entries: s.entries.filter((e) => !isEntry(e, networkId, target)),
    }));
  },
  rekeyBuffer: (networkId, from, to) => {
    if (networkId == null) return;
    const nid = Number(networkId);
    const toExists = get().entries.some((e) => isEntry(e, nid, to) && !isEntry(e, nid, from));
    set((s) => ({
      entries: toExists
        ? s.entries.filter((e) => !isEntry(e, nid, from))
        : s.entries.map((e) => (isEntry(e, nid, from) ? { ...e, networkId: nid, target: to } : e)),
    }));
  },
  reset: () => set({ entries: [] }),
}));
