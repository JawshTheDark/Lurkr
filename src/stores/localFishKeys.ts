// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

// Client-side (local) FiSH Blowfish keyring for environments without server-side
// FiSH support, peer `+OK ` decryption fallback, or local-only Blowfish keys.
// When the server already holds a FiSH key for a target (`useFishTargetsStore`),
// server encryption owns that target so we never double-encrypt.

import { create } from 'zustand';
import {
  decryptFish,
  encryptFish,
  fishBody,
  parseFishKey,
  type FishMode,
} from '../lib/fish/codec';
import {
  dh1080Secret,
  formatDh1080,
  generateDh1080,
  parseDh1080,
} from '../lib/fish/dh1080';
import { foldName, sameName } from '../utils/foldName';

const STORAGE_KEY = 'lurkr.localFishKeys.v1';

export interface LocalFishKeyEntry {
  networkId: number;
  target: string;
  key: string;
  mode: FishMode;
  modeOpen?: boolean;
  updatedAt: string;
}

interface PendingDhExchange {
  secret: bigint;
  createdAt: number;
}

const pendingLocalDh = new Map<string, PendingDhExchange>();

function loadPersisted(): Record<string, LocalFishKeyEntry> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, LocalFishKeyEntry> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (
        v &&
        typeof v === 'object' &&
        typeof (v as any).networkId === 'number' &&
        typeof (v as any).target === 'string' &&
        typeof (v as any).key === 'string' &&
        ((v as any).mode === 'cbc' || (v as any).mode === 'ecb')
      ) {
        out[k] = v as LocalFishKeyEntry;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function savePersisted(entries: Record<string, LocalFishKeyEntry>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    /* ignore storage quota/availability errors */
  }
}

function dhKey(networkId: number | string, nick: string): string {
  return `${Number(networkId)}::${foldName(networkId, nick)}`;
}

function findKeyInMap(
  entries: Record<string, LocalFishKeyEntry>,
  networkId: number | string | null | undefined,
  target: string,
): { storageKey: string; entry: LocalFishKeyEntry } | null {
  if (networkId == null || !target) return null;
  const nid = Number(networkId);
  for (const [k, entry] of Object.entries(entries)) {
    if (entry.networkId === nid && sameName(nid, entry.target, target)) {
      return { storageKey: k, entry };
    }
  }
  return null;
}

interface LocalFishKeysState {
  entries: Record<string, LocalFishKeyEntry>;
  autoAnswerDh1080: boolean;
  setAutoAnswerDh1080: (enabled: boolean) => void;
  hasKey: (networkId: number | string | null | undefined, target: string) => boolean;
  getKey: (networkId: number | string | null | undefined, target: string) => LocalFishKeyEntry | null;
  listForNetwork: (networkId: number | string) => LocalFishKeyEntry[];
  setKey: (
    networkId: number | string,
    target: string,
    input: string,
    opts?: { modeOpen?: boolean },
  ) => { ok: true; mode: FishMode; key: string } | { ok: false; reason: string };
  deleteKey: (networkId: number | string, target: string) => boolean;
  renameTarget: (networkId: number | string, from: string, to: string) => boolean;
  decryptText: (
    networkId: number | string | null | undefined,
    target: string,
    rawText: string,
    opts?: { fromPeer?: boolean },
  ) => { text: string; mode: FishMode; decrypted: true } | null;
  encryptText: (
    networkId: number | string | null | undefined,
    target: string,
    plainText: string,
  ) => { text: string; encrypted: boolean; plaintextEscape?: boolean } | null;
  beginLocalKeyx: (networkId: number | string, nick: string) => string;
  handleLocalKeyx: (
    networkId: number | string,
    nick: string,
    noticeText: string,
  ) =>
    | { kind: 'none' }
    | { kind: 'error'; reason: string }
    | { kind: 'keyed'; mode: FishMode; reply?: string; replaced: boolean };
  clearAll: () => void;
}

export const useLocalFishKeysStore = create<LocalFishKeysState>((set, get) => ({
  entries: loadPersisted(),
  autoAnswerDh1080: false,
  setAutoAnswerDh1080: (enabled) => set({ autoAnswerDh1080: enabled }),

  hasKey: (networkId, target) => findKeyInMap(get().entries, networkId, target) !== null,

  getKey: (networkId, target) => findKeyInMap(get().entries, networkId, target)?.entry ?? null,

  listForNetwork: (networkId) => {
    const nid = Number(networkId);
    return Object.values(get().entries)
      .filter((e) => e.networkId === nid)
      .sort((a, b) => a.target.localeCompare(b.target));
  },

  setKey: (networkId, target, input, opts) => {
    const parsed = parseFishKey(input);
    if (!parsed.ok) return parsed;
    const nid = Number(networkId);
    const trimmedTarget = target.trim();
    if (!trimmedTarget) return { ok: false, reason: 'missing target' };
    set((s) => {
      const next = { ...s.entries };
      const existing = findKeyInMap(next, nid, trimmedTarget);
      if (existing) delete next[existing.storageKey];
      const storageKey = `${nid}::${foldName(nid, trimmedTarget)}`;
      next[storageKey] = {
        networkId: nid,
        target: trimmedTarget,
        key: parsed.key,
        mode: parsed.mode,
        modeOpen: opts?.modeOpen ?? false,
        updatedAt: new Date().toISOString(),
      };
      savePersisted(next);
      return { entries: next };
    });
    return { ok: true, mode: parsed.mode, key: parsed.key };
  },

  deleteKey: (networkId, target) => {
    const found = findKeyInMap(get().entries, networkId, target);
    if (!found) return false;
    set((s) => {
      const next = { ...s.entries };
      delete next[found.storageKey];
      savePersisted(next);
      return { entries: next };
    });
    return true;
  },

  renameTarget: (networkId, from, to) => {
    const found = findKeyInMap(get().entries, networkId, from);
    if (!found) return false;
    const nid = Number(networkId);
    const destExists = findKeyInMap(get().entries, nid, to);
    set((s) => {
      const next = { ...s.entries };
      delete next[found.storageKey];
      if (!destExists || destExists.storageKey === found.storageKey) {
        const storageKey = `${nid}::${foldName(nid, to)}`;
        next[storageKey] = { ...found.entry, target: to, updatedAt: new Date().toISOString() };
      }
      savePersisted(next);
      return { entries: next };
    });
    return true;
  },

  decryptText: (networkId, target, rawText, opts) => {
    const entry = findKeyInMap(get().entries, networkId, target)?.entry;
    if (!entry) return null;
    const body = fishBody(rawText);
    if (!body) return null;
    const decoded = decryptFish(entry.key, body);
    if (!decoded) return null;
    if (entry.modeOpen && opts?.fromPeer && entry.mode !== decoded.mode) {
      get().setKey(entry.networkId, entry.target, `${decoded.mode}:${entry.key}`, {
        modeOpen: false,
      });
    }
    return { text: decoded.text, mode: decoded.mode, decrypted: true };
  },

  encryptText: (networkId, target, plainText) => {
    const entry = findKeyInMap(get().entries, networkId, target)?.entry;
    if (!entry) return null;
    if (plainText.startsWith('+p ')) {
      return { text: plainText.slice(3), encrypted: false, plaintextEscape: true };
    }
    const existingBody = fishBody(plainText);
    if (existingBody && decryptFish(entry.key, existingBody)) {
      return { text: plainText, encrypted: true };
    }
    return {
      text: encryptFish(entry.key, entry.mode, plainText),
      encrypted: true,
    };
  },

  beginLocalKeyx: (networkId, nick) => {
    const kp = generateDh1080();
    pendingLocalDh.set(dhKey(networkId, nick), {
      secret: kp.secret,
      createdAt: Date.now(),
    });
    return formatDh1080('init', kp.publicKey, true);
  },

  handleLocalKeyx: (networkId, nick, noticeText) => {
    const msg = parseDh1080(noticeText);
    if (!msg) return { kind: 'none' };
    const k = dhKey(networkId, nick);
    const mode: FishMode = msg.cbc ? 'cbc' : 'ecb';
    const hadKey = get().hasKey(networkId, nick);

    if (msg.kind === 'init') {
      const kp = generateDh1080();
      const shared = dh1080Secret(kp.secret, msg.publicKey);
      if (!shared) return { kind: 'error', reason: 'malformed public key' };
      const setRes = get().setKey(networkId, nick, `${mode}:${shared}`, {
        modeOpen: !msg.cbc,
      });
      if (!setRes.ok) return { kind: 'error', reason: setRes.reason };
      return {
        kind: 'keyed',
        mode,
        reply: formatDh1080('finish', kp.publicKey, msg.cbc),
        replaced: hadKey,
      };
    }

    const pending = pendingLocalDh.get(k);
    if (!pending) return { kind: 'error', reason: 'unexpected DH1080 reply' };
    pendingLocalDh.delete(k);
    const shared = dh1080Secret(pending.secret, msg.publicKey);
    if (!shared) return { kind: 'error', reason: 'malformed public key' };
    const setRes = get().setKey(networkId, nick, `${mode}:${shared}`, {
      modeOpen: !msg.cbc,
    });
    if (!setRes.ok) return { kind: 'error', reason: setRes.reason };
    return { kind: 'keyed', mode, replaced: hadKey };
  },

  clearAll: () => {
    pendingLocalDh.clear();
    savePersisted({});
    set({ entries: {} });
  },
}));
