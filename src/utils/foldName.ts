// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { foldTargetWith, type Casemapping } from '../shared/casemapping.js';
import { useNetworksStore } from '../stores/networks';

const MEMO_MAX = 20_000;
const memos = new Map<Casemapping | null, Map<string, string>>();

function folderWith(mapping: Casemapping | null): (name: string) => string {
  let memo = memos.get(mapping);
  if (!memo) memos.set(mapping, (memo = new Map()));
  const cache = memo;
  return (name) => {
    let folded = cache.get(name);
    if (folded === undefined) {
      if (cache.size >= MEMO_MAX) cache.clear();
      cache.set(name, (folded = foldTargetWith(mapping, name)));
    }
    return folded;
  };
}

export function folderFor(networkId: number | string | null | undefined): (name: string) => string {
  const mapping =
    networkId == null ? null : useNetworksStore.getState().states?.[networkId]?.casemapping;
  return folderWith(mapping ?? null);
}

export function foldName(networkId: number | string | null | undefined, name: string): string {
  return folderFor(networkId)(name);
}

export function sameName(
  networkId: number | string | null | undefined,
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (!a || !b) return false;
  return a === b || foldName(networkId, a) === foldName(networkId, b);
}

export function sameNameLoose(
  networkId: number | string | null | undefined,
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (!a || !b) return false;
  return sameName(networkId, a, b) || a.toLowerCase() === b.toLowerCase();
}
