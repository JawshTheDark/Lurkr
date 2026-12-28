// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { create } from 'zustand';
import { socketSend } from '../services/socketBus';
import { idFor, useBuffersStore } from './buffers';

interface NicklistCollapseState {
  byNetwork: Record<number | string, string[]>;
  byId: Record<number, boolean>;
  isCollapsed: (networkId: number | string, target: string) => boolean;
  setNetwork: (networkId: number | string, list: string[]) => void;
  applyChange: (
    networkIdOrObj:
      | number
      | string
      | { bufferId?: number | null; networkId?: number | string | null; target?: string; collapsed: boolean },
    target?: string,
    collapsed?: boolean,
  ) => void;
  applySnapshot: (networks: any[]) => void;
  toggle: (networkId: number | string, target: string) => void;
  dropBuffer: (networkId: number | string | null, target: string) => void;
  rekeyBuffer: (networkId: number | string | null, from: string, to: string) => void;
  absorbBuffer: (absorbedId: number, survivorId: number) => void;
  reset: () => void;
}

export const useNicklistCollapseStore = create<NicklistCollapseState>((set, get) => ({
  byNetwork: {},
  byId: {},
  isCollapsed: (networkId, target) => {
    const bid = idFor(networkId, target);
    if (bid != null && get().byId[bid]) return true;
    const lower = target.toLowerCase();
    return (get().byNetwork[networkId] || []).some((t) => t.toLowerCase() === lower);
  },
  setNetwork: (networkId, list) =>
    set((s) => ({
      byNetwork: { ...s.byNetwork, [networkId]: Array.isArray(list) ? [...list] : [] },
    })),
  applyChange: (networkIdOrObj, targetArg, collapsedArg) => {
    const obj =
      typeof networkIdOrObj === 'object' && networkIdOrObj !== null
        ? networkIdOrObj
        : {
            networkId: networkIdOrObj,
            target: targetArg || '',
            collapsed: !!collapsedArg,
            bufferId: undefined,
          };
    const buf =
      typeof obj.bufferId === 'number' ? useBuffersStore.getState().byId(obj.bufferId) : null;
    const resolvedTarget = obj.target || buf?.target || '';
    const resolvedNid = obj.networkId ?? buf?.networkId;
    set((s) => {
      const nextById = { ...s.byId };
      if (typeof obj.bufferId === 'number') {
        if (obj.collapsed) nextById[obj.bufferId] = true;
        else delete nextById[obj.bufferId];
      }
      if (resolvedNid == null || !resolvedTarget) return { byId: nextById };
      const lower = resolvedTarget.toLowerCase();
      const prev = s.byNetwork[resolvedNid] || [];
      const filtered = prev.filter((t) => t.toLowerCase() !== lower);
      const nextList = obj.collapsed ? [...filtered, resolvedTarget] : filtered;
      return {
        byId: nextById,
        byNetwork: { ...s.byNetwork, [resolvedNid]: nextList },
      };
    });
  },
  applySnapshot: (networks) => {
    const next: Record<number | string, string[]> = {};
    const nextById: Record<number, boolean> = {};
    const buffers = useBuffersStore.getState();
    for (const n of networks || []) {
      if (n?.networkId == null) continue;
      const list = new Set<string>();
      if (Array.isArray(n.nicklistCollapsed)) {
        for (const t of n.nicklistCollapsed) list.add(t);
      } else if (n.collapsedNicklists && typeof n.collapsedNicklists === 'object') {
        for (const [t, v] of Object.entries(n.collapsedNicklists)) {
          if (v) list.add(t);
        }
      }
      if (n.collapsedNicklistIds && typeof n.collapsedNicklistIds === 'object') {
        for (const [rawId, v] of Object.entries(n.collapsedNicklistIds)) {
          if (!v) continue;
          const id = Number(rawId);
          if (!Number.isInteger(id)) continue;
          nextById[id] = true;
          const buf = buffers.byId(id);
          if (buf?.target) list.add(buf.target);
        }
      }
      next[n.networkId] = Array.from(list);
    }
    set({ byNetwork: next, byId: nextById });
  },
  toggle: (networkId, target) => {
    const collapsed = !get().isCollapsed(networkId, target);
    socketSend({
      type: 'set-nicklist-collapsed',
      networkId,
      target,
      bufferId: idFor(networkId, target),
      collapsed,
    });
  },
  dropBuffer: (networkId, target) => {
    if (networkId == null) return;
    const lower = target.toLowerCase();
    set((s) => {
      const list = s.byNetwork[networkId];
      if (!list?.some((t) => t.toLowerCase() === lower)) return s;
      return {
        byNetwork: { ...s.byNetwork, [networkId]: list.filter((t) => t.toLowerCase() !== lower) },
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
      if (!(absorbedId in s.byId)) return s;
      const had = s.byId[absorbedId];
      const next = { ...s.byId };
      delete next[absorbedId];
      if (!(survivorId in next)) next[survivorId] = had;
      return { byId: next };
    });
  },
  reset: () => set({ byNetwork: {}, byId: {} }),
}));
