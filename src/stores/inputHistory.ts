// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { create } from 'zustand';
import type { PendingReply } from './replies';
import { bufferKey, idFor, useBuffersStore } from './buffers';

export interface InputHistoryEntry {
  text: string;
  reply?: PendingReply | null;
}

const MAX_HISTORY = 100;

interface InputHistoryState {
  byBuffer: Record<string, InputHistoryEntry[]>;
  byId: Record<number, InputHistoryEntry[]>;
  forBuffer: (networkId: number | string, target: string) => InputHistoryEntry[];
  seed: (items: Array<{ networkId: number; target: string; entries: InputHistoryEntry[] }>) => void;
  seedBuffer: (
    networkId: number | string | null,
    target: string,
    lines: string[],
    replies?: Array<PendingReply | null>,
    bufferId?: number | null,
  ) => void;
  add: (
    networkId: number | string | null,
    target: string,
    entry: InputHistoryEntry,
    bufferId?: number | null,
  ) => void;
  dropBuffer: (networkId: number | string | null, target: string, bufferId?: number | null) => void;
  rekeyBuffer: (networkId: number | string | null, from: string, to: string) => void;
  absorbBuffer: (absorbedId: number, survivorId: number) => void;
  reset: () => void;
}

export const useInputHistoryStore = create<InputHistoryState>((set, get) => ({
  byBuffer: {},
  byId: {},
  forBuffer: (networkId, target) => {
    const bid = idFor(networkId, target);
    if (bid != null && get().byId[bid]) return get().byId[bid]!;
    return get().byBuffer[bufferKey(networkId, target)] || [];
  },
  seed: (items) => {
    const next: Record<string, InputHistoryEntry[]> = {};
    for (const item of items || []) {
      if (item?.networkId != null && item.target) {
        next[`${item.networkId}::${item.target}`] = Array.isArray(item.entries)
          ? item.entries.slice(-MAX_HISTORY)
          : [];
      }
    }
    set({ byBuffer: next });
  },
  seedBuffer: (networkId, target, lines, replies, bufferId) => {
    const entries: InputHistoryEntry[] = (lines || []).map((text, idx) => ({
      text,
      reply: replies?.[idx] ?? null,
    })).slice(-MAX_HISTORY);
    const buf =
      typeof bufferId === 'number'
        ? useBuffersStore.getState().byId(bufferId)
        : useBuffersStore.getState().findByTarget(networkId, target);
    const resolvedId = typeof bufferId === 'number' ? bufferId : buf?.id;
    const resolvedNid = buf?.networkId ?? networkId;
    const resolvedTarget = buf?.target ?? target;
    set((s) => ({
      byBuffer:
        resolvedTarget
          ? { ...s.byBuffer, [bufferKey(resolvedNid, resolvedTarget)]: entries }
          : s.byBuffer,
      byId:
        typeof resolvedId === 'number'
          ? { ...s.byId, [resolvedId]: entries }
          : s.byId,
    }));
  },
  add: (networkId, target, entry, bufferId) => {
    const buf =
      typeof bufferId === 'number'
        ? useBuffersStore.getState().byId(bufferId)
        : useBuffersStore.getState().findByTarget(networkId, target);
    const resolvedId = typeof bufferId === 'number' ? bufferId : buf?.id;
    const resolvedNid = buf?.networkId ?? networkId;
    const resolvedTarget = buf?.target ?? target;
    const k = resolvedTarget ? bufferKey(resolvedNid, resolvedTarget) : '';
    set((s) => {
      const base =
        (typeof resolvedId === 'number' ? s.byId[resolvedId] : undefined) ??
        (k ? s.byBuffer[k] : undefined) ??
        [];
      const next = [...base, entry].slice(-MAX_HISTORY);
      return {
        byBuffer: k ? { ...s.byBuffer, [k]: next } : s.byBuffer,
        byId: typeof resolvedId === 'number' ? { ...s.byId, [resolvedId]: next } : s.byId,
      };
    });
  },
  dropBuffer: (networkId, target, bufferId) => {
    const bid = typeof bufferId === 'number' ? bufferId : idFor(networkId, target);
    const k = bufferKey(networkId, target);
    set((s) => {
      const nextByBuf = { ...s.byBuffer };
      delete nextByBuf[k];
      const nextById = { ...s.byId };
      if (bid != null) delete nextById[bid];
      return { byBuffer: nextByBuf, byId: nextById };
    });
  },
  rekeyBuffer: (networkId, from, to) => {
    if (networkId == null) return;
    const fromKey = bufferKey(networkId, from);
    const toKey = bufferKey(networkId, to);
    set((s) => {
      if (!(fromKey in s.byBuffer)) return s;
      const nextByBuf = { ...s.byBuffer };
      if (!(toKey in nextByBuf)) nextByBuf[toKey] = nextByBuf[fromKey]!;
      delete nextByBuf[fromKey];
      return { byBuffer: nextByBuf };
    });
  },
  absorbBuffer: (absorbedId, survivorId) => {
    set((s) => {
      const had = s.byId[absorbedId];
      if (!had) return s;
      const nextById = { ...s.byId };
      delete nextById[absorbedId];
      if (!(survivorId in nextById)) nextById[survivorId] = had;
      return { byId: nextById };
    });
  },
  reset: () => set({ byBuffer: {}, byId: {} }),
}));
