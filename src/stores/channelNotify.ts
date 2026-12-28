// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { create } from 'zustand';
import { socketSend } from '../services/socketBus';
import { idFor, useBuffersStore } from './buffers';

export type ChannelNotifyLevel = 'default' | 'all' | 'mute';

export interface ChannelNotifyBufferEntry {
  bufferId: number;
  networkId: number;
  target: string;
}

interface ChannelNotifyState {
  byNetwork: Record<number | string, Record<string, ChannelNotifyLevel>>;
  byId: Record<number, ChannelNotifyBufferEntry>;
  levelFor: (networkId: number | string, target: string) => ChannelNotifyLevel;
  setNetwork: (networkId: number | string, map: Record<string, ChannelNotifyLevel>) => void;
  applyChange: (
    networkIdOrObj:
      | number
      | string
      | { bufferId?: number | null; networkId: number | string; target?: string; notifyAlways: boolean },
    target?: string,
    notifyAlways?: boolean,
  ) => void;
  applySnapshot: (networks: any[]) => void;
  setLevel: (networkId: number | string, target: string, level: ChannelNotifyLevel) => void;
  dropBuffer: (networkId: number | string | null, target: string) => void;
  rekeyBuffer: (networkId: number | string | null, from: string, to: string) => void;
  absorbBuffer: (absorbedId: number, survivorId: number) => void;
  renameBuffer: (bufferId: number, to: string) => void;
  reset: () => void;
}

function normalizeChannelNotifyMap(raw: unknown): Record<string, ChannelNotifyLevel> {
  const out: Record<string, ChannelNotifyLevel> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const lower = k.toLowerCase();
    if (v === 'default' || v === 'all' || v === 'mute') {
      out[lower] = v;
    } else if (v && typeof v === 'object' && 'notifyAlways' in v) {
      if ((v as { notifyAlways?: unknown }).notifyAlways) out[lower] = 'all';
    }
  }
  return out;
}

export const useChannelNotifyStore = create<ChannelNotifyState>((set, get) => ({
  byNetwork: {},
  byId: {},
  levelFor: (networkId, target) => {
    const bid = idFor(networkId, target);
    if (bid != null && bid in get().byId) return 'all';
    return get().byNetwork[networkId]?.[target.toLowerCase()] ?? 'default';
  },
  setNetwork: (networkId, map) =>
    set((s) => ({
      byNetwork: { ...s.byNetwork, [networkId]: normalizeChannelNotifyMap(map) },
    })),
  applyChange: (networkIdOrObj, targetArg, notifyArg) => {
    const obj =
      typeof networkIdOrObj === 'object' && networkIdOrObj !== null
        ? networkIdOrObj
        : {
            networkId: networkIdOrObj,
            target: targetArg || '',
            notifyAlways: !!notifyArg,
            bufferId: undefined,
          };
    const buf =
      typeof obj.bufferId === 'number' ? useBuffersStore.getState().byId(obj.bufferId) : null;
    const resolvedTarget = obj.target || buf?.target || '';
    const resolvedNid = obj.networkId ?? buf?.networkId;
    if (resolvedNid == null) return;
    set((s) => {
      const nextById = { ...s.byId };
      if (typeof obj.bufferId === 'number') {
        if (obj.notifyAlways) {
          nextById[obj.bufferId] = {
            bufferId: obj.bufferId,
            networkId: Number(resolvedNid),
            target: resolvedTarget,
          };
        } else {
          delete nextById[obj.bufferId];
        }
      }
      if (!resolvedTarget) return { byId: nextById };
      const lower = resolvedTarget.toLowerCase();
      const m = { ...(s.byNetwork[resolvedNid] || {}) };
      if (obj.notifyAlways) m[lower] = 'all';
      else delete m[lower];
      return {
        byId: nextById,
        byNetwork: { ...s.byNetwork, [resolvedNid]: m },
      };
    });
  },
  applySnapshot: (networks) => {
    const next: Record<number | string, Record<string, ChannelNotifyLevel>> = {};
    const nextById: Record<number, ChannelNotifyBufferEntry> = {};
    for (const n of networks || []) {
      if (n?.networkId == null) continue;
      const map = normalizeChannelNotifyMap(n.channelNotify);
      if (Array.isArray(n.channelNotifyBuffers)) {
        for (const e of n.channelNotifyBuffers) {
          if (typeof e?.bufferId !== 'number') continue;
          const t = String(e.target ?? useBuffersStore.getState().byId(e.bufferId)?.target ?? '');
          nextById[e.bufferId] = {
            bufferId: e.bufferId,
            networkId: Number(n.networkId),
            target: t,
          };
          if (t) map[t.toLowerCase()] = 'all';
        }
      }
      next[n.networkId] = map;
    }
    set({ byNetwork: next, byId: nextById });
  },
  setLevel: (networkId, target, level) => {
    socketSend({
      type: 'set-channel-notify-always',
      networkId,
      target,
      bufferId: idFor(networkId, target),
      notifyAlways: level === 'all',
    });
  },
  dropBuffer: (networkId, target) => {
    if (networkId == null) return;
    const lower = target.toLowerCase();
    set((s) => {
      const m = s.byNetwork[networkId];
      if (!m || !(lower in m)) return s;
      const next = { ...m };
      delete next[lower];
      return { byNetwork: { ...s.byNetwork, [networkId]: next } };
    });
  },
  rekeyBuffer: (networkId, from, to) => {
    if (networkId == null) return;
    const fromL = from.toLowerCase();
    const toL = to.toLowerCase();
    set((s) => {
      const m = s.byNetwork[networkId];
      if (!m || !(fromL in m)) return s;
      const next = { ...m };
      if (!(toL in next)) next[toL] = next[fromL];
      delete next[fromL];
      return { byNetwork: { ...s.byNetwork, [networkId]: next } };
    });
  },
  absorbBuffer: (absorbedId, survivorId) => {
    set((s) => {
      const had = s.byId[absorbedId];
      if (!had) return s;
      const next = { ...s.byId };
      delete next[absorbedId];
      if (!(survivorId in next)) {
        next[survivorId] = { ...had, bufferId: survivorId };
      }
      return { byId: next };
    });
  },
  renameBuffer: (bufferId, to) => {
    set((s) => {
      const cur = s.byId[bufferId];
      if (!cur) return s;
      return { byId: { ...s.byId, [bufferId]: { ...cur, target: to } } };
    });
  },
  reset: () => set({ byNetwork: {}, byId: {} }),
}));
