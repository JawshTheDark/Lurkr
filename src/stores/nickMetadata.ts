// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { create } from 'zustand';
import { socketSend } from '../services/socketBus';
import { dccChatPeer } from '../shared/channels';
import type { NickMetadataKey, NickMetadataValues } from '../shared/nickMetadata';

function makeKey(networkId: number | string, nick: string): string {
  return `${networkId}::${dccChatPeer(nick || '').toLowerCase()}`;
}

interface NickMetadataState {
  byKey: Record<string, NickMetadataValues>;
  valuesFor: (
    networkId: number | string | null | undefined,
    nick: string | null | undefined,
  ) => NickMetadataValues | null;
  applySnapshot: (networks: any[]) => void;
  applyUpdate: (
    networkId: number | string,
    nick: string,
    values: NickMetadataValues | null,
  ) => void;
  set: (
    networkId: number | string,
    nick: string,
    metaKey: NickMetadataKey,
    value: string | null,
  ) => void;
  reset: (networkId: number | string, nick: string, metaKey: NickMetadataKey) => void;
  resetAll: () => void;
}

export const useNickMetadataStore = create<NickMetadataState>((set, get) => ({
  byKey: {},
  valuesFor: (networkId, nick) => {
    if (networkId == null || !nick) return null;
    return get().byKey[makeKey(networkId, nick)] ?? null;
  },
  applySnapshot: (networks) => {
    const next: Record<string, NickMetadataValues> = {};
    for (const n of networks || []) {
      if (n?.networkId == null) continue;
      for (const entry of n.nickMetadata || []) {
        if (!entry?.nick || !entry.values) continue;
        next[makeKey(n.networkId, entry.nick)] = entry.values;
      }
    }
    set({ byKey: next });
  },
  applyUpdate: (networkId, nick, values) =>
    set((s) => {
      if (!networkId || !nick) return s;
      const k = makeKey(networkId, nick);
      const next = { ...s.byKey };
      if (values && Object.keys(values).length > 0) next[k] = values;
      else delete next[k];
      return { byKey: next };
    }),
  set: (networkId, nick, metaKey, value) => {
    if (!networkId || !nick) return;
    socketSend({
      type: 'set-nick-metadata',
      networkId,
      nick: dccChatPeer(nick),
      key: metaKey,
      value,
    });
  },
  reset: (networkId, nick, metaKey) => {
    if (!networkId || !nick) return;
    socketSend({
      type: 'set-nick-metadata',
      networkId,
      nick: dccChatPeer(nick),
      key: metaKey,
      reset: true,
    });
  },
  resetAll: () => set({ byKey: {} }),
}));
