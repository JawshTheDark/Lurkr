// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

export function listedWhenFolded(row: {
  highlighted: number;
  unread: boolean;
  active: boolean;
}): boolean {
  return row.highlighted > 0 || row.unread || row.active;
}

export function closedNetworkRows<T extends { highlighted: number }>(
  bufs: T[],
  rules: {
    isUnread: (buf: T) => boolean;
    isActive: (buf: T) => boolean;
  },
): T[] {
  return bufs.filter((buf) =>
    listedWhenFolded({
      highlighted: buf.highlighted,
      unread: rules.isUnread(buf),
      active: rules.isActive(buf),
    }),
  );
}
