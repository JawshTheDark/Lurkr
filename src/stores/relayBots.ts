// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { create } from 'zustand';
import { socketSend } from '../services/socketBus';
import { parseRelayChain, relayedByOf, type RelayParse } from '../shared/parseRelay';
import { foldName } from '../utils/foldName';

export type RelayFormat = string;

function key(networkId: number | string, nick: string): string {
  return `${networkId}::${(nick || '').toLowerCase()}`;
}

export interface RelayBotEntry {
  nick: string;
  pattern: string;
  source: string;
}

export interface RelayBotLine {
  type?: string;
  nick?: string | null;
  self?: boolean;
  text?: string | null;
  body?: string | null;
  redaction?: { text?: string } | null;
  relay?: unknown;
}

interface RelayBotsState {
  byKey: Record<string, RelayBotEntry>;
  markOf: (
    networkId: number | string | null | undefined,
    nick: string | null | undefined,
  ) => RelayBotEntry | undefined;
  isRelay: (networkId: number | string | null | undefined, nick: string | null | undefined) => boolean;
  entryFor: (
    networkId: number | string | null | undefined,
    nick: string | null | undefined,
  ) => RelayBotEntry | null;
  unwrap: (networkId: number | string | null | undefined, line: RelayBotLine) => RelayParse | null;
  listForNetwork: (networkId: number) => RelayBotEntry[];
  applySnapshot: (networks: any[]) => void;
  applyUpdate: (
    networkId: number | string,
    nickOrBots: string | RelayBotEntry[],
    marked?: boolean,
    pattern?: string,
    source?: string,
  ) => void;
  setRelay: (
    networkId: number | string,
    nick: string,
    marked: boolean,
    pattern?: string,
    source?: string,
  ) => boolean;
  reset: () => void;
}

function findFolded(
  byKey: Record<string, RelayBotEntry>,
  networkId: number | string,
  nick: string,
): RelayBotEntry | undefined {
  const exact = byKey[key(networkId, nick)];
  if (exact) return exact;
  const targetFolded = foldName(networkId, nick);
  const prefix = `${networkId}::`;
  for (const [k, entry] of Object.entries(byKey)) {
    if (!k.startsWith(prefix)) continue;
    if (foldName(networkId, entry.nick) === targetFolded) return entry;
  }
  return undefined;
}

export const useRelayBotsStore = create<RelayBotsState>((set, get) => ({
  byKey: {},

  markOf: (networkId, nick) => {
    if (networkId == null || !nick) return undefined;
    return findFolded(get().byKey, networkId, nick);
  },

  isRelay: (networkId, nick) => !!get().markOf(networkId, nick),

  entryFor: (networkId, nick) => get().markOf(networkId, nick) ?? null,

  unwrap: (networkId, line) => {
    if (networkId == null || line.self || !line.nick) return null;
    if (line.type !== 'message' && line.type !== 'action') return null;
    const rawText = line.text || line.body || line.redaction?.text || '';
    const relayed = relayedByOf(line.relay);
    if (relayed) {
      return {
        source: relayed.source || null,
        nick: relayed.nick,
        text: rawText,
        bot: relayed.bot,
        ...(line.type === 'action' ? { action: true } : {}),
      };
    }
    const byKey = get().byKey;
    const mark = (n: string) => findFolded(byKey, networkId, n);
    const outer = mark(line.nick);
    if (!outer) return null;
    const parsed = parseRelayChain(rawText, outer, mark);
    return parsed && line.type === 'action' ? { ...parsed, action: true } : parsed;
  },

  listForNetwork: (networkId) => {
    const prefix = `${networkId}::`;
    const out: RelayBotEntry[] = [];
    for (const [k, entry] of Object.entries(get().byKey)) {
      if (k.startsWith(prefix)) out.push({ ...entry });
    }
    return out;
  },

  applySnapshot: (networks) => {
    const next: Record<string, RelayBotEntry> = {};
    for (const n of networks || []) {
      if (n?.networkId == null) continue;
      for (const entry of n.relayBots || []) {
        if (!entry?.nick) continue;
        next[key(n.networkId, entry.nick)] = {
          nick: entry.nick,
          pattern: entry.pattern || entry.format || '',
          source: entry.source || '',
        };
      }
    }
    set({ byKey: next });
  },

  applyUpdate: (networkId, nickOrBots, marked, pattern = '', source = '') => {
    if (networkId == null) return;
    if (Array.isArray(nickOrBots)) {
      set((s) => {
        const prefix = `${networkId}::`;
        const next: Record<string, RelayBotEntry> = {};
        for (const [k, v] of Object.entries(s.byKey)) {
          if (!k.startsWith(prefix)) next[k] = v;
        }
        for (const entry of nickOrBots) {
          if (!entry?.nick) continue;
          next[key(networkId, entry.nick)] = {
            nick: entry.nick,
            pattern: entry.pattern || '',
            source: entry.source || '',
          };
        }
        return { byKey: next };
      });
      return;
    }
    const nick = nickOrBots;
    if (!nick) return;
    const k = key(networkId, nick);
    set((s) => {
      const next = { ...s.byKey };
      if (marked) {
        next[k] = { nick, pattern: pattern || '', source: source || '' };
      } else {
        delete next[k];
      }
      return { byKey: next };
    });
  },

  setRelay: (networkId, nick, marked, pattern = '', source) => {
    if (!networkId || !nick) return false;
    const canonical = get().markOf(networkId, nick)?.nick ?? nick;
    return socketSend({
      type: 'set-relay-bot',
      networkId: Number(networkId),
      nick: canonical,
      marked,
      pattern,
      ...(source !== undefined ? { source } : {}),
    });
  },

  reset: () => set({ byKey: {} }),
}));
