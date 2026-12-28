// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { create } from 'zustand';
import { socketSend } from '../services/socketBus';
import { idFor, useBuffersStore } from './buffers';

interface PinsState {
  byNetwork: Record<number | string, string[]>;
  idsByNetwork: Record<number | string, number[]>;
  forNetwork: (networkId: number | string) => string[];
  isPinned: (networkId: number | string, target: string) => boolean;
  isPinnedId: (bufferId: number | null | undefined) => boolean;
  setNetwork: (networkId: number | string, pinnedOrIds: unknown) => void;
  setNetworkIds: (networkId: number | string, pinnedIds: unknown) => void;
  applySnapshot: (networks: any[]) => void;
  pin: (networkId: number | string, target: string) => void;
  unpin: (networkId: number | string, target: string) => void;
  reorder: (networkId: number | string, targetsOrIds: Array<string | number>) => void;
  dropBuffer: (networkId: number | string | null, target: string) => void;
  rekeyBuffer: (networkId: number | string | null, from: string, to: string) => void;
  absorbBuffer: (absorbedId: number, survivorId: number) => void;
  renameBuffer: (bufferId: number, to: string) => void;
  reset: () => void;
}

function resolveTargets(
  networkId: number | string,
  pinned: unknown,
  pinnedIds: unknown,
): { names: string[]; ids: number[] } {
  const buffers = useBuffersStore.getState();
  const ids = Array.isArray(pinnedIds)
    ? pinnedIds.filter((id): id is number => typeof id === 'number')
    : [];
  const rawNames = Array.isArray(pinned)
    ? pinned.filter((t): t is string => typeof t === 'string')
    : [];
  if (ids.length > 0) {
    const names: string[] = [];
    ids.forEach((id, idx) => {
      const buf = buffers.byId(id);
      const name = buf?.target ?? rawNames[idx];
      if (name) names.push(name);
    });
    return { names: names.length > 0 ? names : rawNames, ids };
  }
  const derivedIds = rawNames
    .map((name) => idFor(networkId, name))
    .filter((id): id is number => typeof id === 'number');
  return { names: rawNames, ids: derivedIds };
}

export const usePinsStore = create<PinsState>((set, get) => ({
  byNetwork: {},
  idsByNetwork: {},
  forNetwork: (networkId) => get().byNetwork[networkId] || [],
  isPinnedId: (bufferId) =>
    bufferId != null && Object.values(get().idsByNetwork).some((ids) => ids.includes(bufferId)),
  isPinned: (networkId, target) => {
    const bid = idFor(networkId, target);
    if (bid != null && get().isPinnedId(bid)) return true;
    const lower = target.toLowerCase();
    return (get().byNetwork[networkId] || []).some((t) => t.toLowerCase() === lower);
  },
  setNetwork: (networkId, pinnedOrIds) => {
    if (Array.isArray(pinnedOrIds) && pinnedOrIds.some((x) => typeof x === 'number')) {
      get().setNetworkIds(networkId, pinnedOrIds);
      return;
    }
    const { names, ids } = resolveTargets(networkId, pinnedOrIds, undefined);
    set((s) => ({
      byNetwork: { ...s.byNetwork, [networkId]: names },
      idsByNetwork: { ...s.idsByNetwork, [networkId]: ids },
    }));
  },
  setNetworkIds: (networkId, pinnedIds) => {
    const { names, ids } = resolveTargets(networkId, undefined, pinnedIds);
    set((s) => ({
      byNetwork: { ...s.byNetwork, [networkId]: names },
      idsByNetwork: { ...s.idsByNetwork, [networkId]: ids },
    }));
  },
  applySnapshot: (networks) => {
    const nextNames: Record<number | string, string[]> = {};
    const nextIds: Record<number | string, number[]> = {};
    for (const n of networks || []) {
      if (n?.networkId != null) {
        const resolved = resolveTargets(n.networkId, n.pinned, n.pinnedIds);
        nextNames[n.networkId] = resolved.names;
        nextIds[n.networkId] = resolved.ids;
      }
    }
    set({ byNetwork: nextNames, idsByNetwork: nextIds });
  },
  pin: (networkId, target) => {
    socketSend({ type: 'pin-buffer', networkId, target, bufferId: idFor(networkId, target) });
  },
  unpin: (networkId, target) => {
    socketSend({ type: 'unpin-buffer', networkId, target, bufferId: idFor(networkId, target) });
  },
  reorder: (networkId, targetsOrIds) => {
    if (targetsOrIds.length > 0 && typeof targetsOrIds[0] === 'number') {
      socketSend({ type: 'reorder-pins', networkId, bufferIds: targetsOrIds });
      return;
    }
    const targets = targetsOrIds.filter((t): t is string => typeof t === 'string');
    const bufferIds = targets
      .map((t) => idFor(networkId, t))
      .filter((id): id is number => typeof id === 'number');
    socketSend({
      type: 'reorder-pins',
      networkId,
      targets,
      ...(bufferIds.length === targets.length && bufferIds.length > 0 ? { bufferIds } : {}),
    });
  },
  dropBuffer: (networkId, target) => {
    if (networkId == null) return;
    const lower = target.toLowerCase();
    const bid = idFor(networkId, target);
    set((s) => {
      const list = s.byNetwork[networkId];
      const idList = s.idsByNetwork[networkId];
      const hasName = !!list?.some((t) => t.toLowerCase() === lower);
      const hasId = bid != null && !!idList?.includes(bid);
      if (!hasName && !hasId) return s;
      return {
        byNetwork: hasName
          ? { ...s.byNetwork, [networkId]: list!.filter((t) => t.toLowerCase() !== lower) }
          : s.byNetwork,
        idsByNetwork: hasId
          ? { ...s.idsByNetwork, [networkId]: idList!.filter((id) => id !== bid) }
          : s.idsByNetwork,
      };
    });
  },
  rekeyBuffer: (networkId, from, to) => {
    if (networkId == null) return;
    const fromL = from.toLowerCase();
    const toL = to.toLowerCase();
    set((s) => {
      const list = s.byNetwork[networkId];
      if (!list?.some((t) => t.toLowerCase() === fromL)) return s;
      const toExists = list.some((t) => t.toLowerCase() === toL);
      const updated = toExists
        ? list.filter((t) => t.toLowerCase() !== fromL)
        : list.map((t) => (t.toLowerCase() === fromL ? to : t));
      return { byNetwork: { ...s.byNetwork, [networkId]: updated } };
    });
  },
  absorbBuffer: (absorbedId, survivorId) => {
    set((s) => {
      let changed = false;
      const nextIds = { ...s.idsByNetwork };
      for (const [nid, ids] of Object.entries(nextIds)) {
        if (!ids.includes(absorbedId)) continue;
        changed = true;
        nextIds[nid] = ids.includes(survivorId)
          ? ids.filter((id) => id !== absorbedId)
          : ids.map((id) => (id === absorbedId ? survivorId : id));
      }
      return changed ? { idsByNetwork: nextIds } : s;
    });
  },
  renameBuffer: (bufferId, to) => {
    const buf = useBuffersStore.getState().byId(bufferId);
    if (!buf?.networkId) return;
    const nid = buf.networkId;
    set((s) => {
      const ids = s.idsByNetwork[nid] || [];
      const idx = ids.indexOf(bufferId);
      if (idx === -1) return s;
      const list = [...(s.byNetwork[nid] || [])];
      if (idx < list.length) list[idx] = to;
      return { byNetwork: { ...s.byNetwork, [nid]: list } };
    });
  },
  reset: () => set({ byNetwork: {}, idsByNetwork: {} }),
}));
