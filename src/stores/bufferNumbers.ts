// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { create } from 'zustand';
import { socketSendWithAck, type AckResult } from '../services/socketBus';

export interface BufferNumberAnswer {
  number: number | null;
  had: number | null;
  takenFrom?: number | null;
}

export interface BufferNumberEntry {
  bufferId: number;
  number: number;
}

interface BufferNumbersState {
  entries: BufferNumberEntry[];
  numberOf: (bufferId: number | null | undefined) => number | null;
  bufferIdFor: (number: number) => number | null;
  apply: (entries: unknown) => void;
  set: (bufferId: number, number: number | null) => Promise<AckResult> | null;
  closeBuffer: (bufferId: number) => void;
  absorbBuffer: (absorbedId: number, survivorId: number) => void;
  reset: () => void;
}

export const useBufferNumbersStore = create<BufferNumbersState>((set, get) => ({
  entries: [],
  numberOf: (bufferId) =>
    bufferId == null
      ? null
      : (get().entries.find((e) => e.bufferId === bufferId)?.number ?? null),
  bufferIdFor: (number) => get().entries.find((e) => e.number === number)?.bufferId ?? null,
  apply: (entries) =>
    set({
      entries: Array.isArray(entries)
        ? entries.filter(
            (e): e is BufferNumberEntry =>
              typeof e?.bufferId === 'number' && typeof e?.number === 'number',
          )
        : [],
    }),
  set: (bufferId, number) =>
    socketSendWithAck({ type: 'set-buffer-number', bufferId, number }),
  closeBuffer: (bufferId) =>
    set((s) => ({
      entries: s.entries.filter((e) => e.bufferId !== bufferId),
    })),
  absorbBuffer: (absorbedId, survivorId) =>
    set((s) => {
      const kept = s.entries.some((e) => e.bufferId === survivorId);
      return {
        entries: kept
          ? s.entries.filter((e) => e.bufferId !== absorbedId)
          : s.entries.map((e) => (e.bufferId === absorbedId ? { ...e, bufferId: survivorId } : e)),
      };
    }),
  reset: () => set({ entries: [] }),
}));
