// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

// Tiered sort for the quick switcher (#393): highlighted (#1734), recent,
// pinned, unread, then alphabetical. Each buffer lands in the highest tier it
// qualifies for.

export interface SwitcherItem {
  key: string;
  pinned: boolean;
  unread: number;
  highlighted?: number;
  sortKey: string;
}

export interface SmartSortOptions {
  // 0 = most recent, Infinity = unvisited this session.
  recencyRank: (key: string) => number;
}

const TIER_HIGHLIGHT = 0;
const TIER_RECENT = 1;
const TIER_PINNED = 2;
const TIER_UNREAD = 3;
const TIER_ALPHA = 4;

export function smartSortRows<T extends SwitcherItem>(rows: T[], opts: SmartSortOptions): T[] {
  const { recencyRank } = opts;

  const tierOf = (r: T): number => {
    if ((r.highlighted ?? 0) > 0) return TIER_HIGHLIGHT;
    if (recencyRank(r.key) !== Infinity) return TIER_RECENT;
    if (r.pinned) return TIER_PINNED;
    if (r.unread > 0) return TIER_UNREAD;
    return TIER_ALPHA;
  };

  return [...rows].sort((a, b) => {
    const ta = tierOf(a);
    const tb = tierOf(b);
    if (ta !== tb) return ta - tb;
    if (ta === TIER_RECENT) return recencyRank(a.key) - recencyRank(b.key);
    if (ta === TIER_HIGHLIGHT) {
      const ha = a.highlighted ?? 0;
      const hb = b.highlighted ?? 0;
      if (ha !== hb) return hb - ha;
    }
    if (ta === TIER_UNREAD && a.unread !== b.unread) return b.unread - a.unread;
    return a.sortKey.localeCompare(b.sortKey);
  });
}

export interface SwitcherMatchable {
  label: string;
  networkName: string;
}

export function matchSwitcherRows<T extends SwitcherMatchable>(
  rows: T[],
  q: string,
): { byName: T[]; byNetwork: T[] } {
  const words = q.split(/\s+/).filter(Boolean);
  const byName: T[] = [];
  const byNetwork: T[] = [];
  for (const r of rows) {
    const label = r.label.toLowerCase();
    if (words.every((w) => label.includes(w))) {
      byName.push(r);
      continue;
    }
    const net = r.networkName.toLowerCase();
    if (words.every((w) => label.includes(w) || net.includes(w))) byNetwork.push(r);
  }
  return { byName, byNetwork };
}
