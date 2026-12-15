// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import {
  categoryIdOfGroup,
  FAVORITES_GROUP_ID,
  flattenBufferOrder,
  FRIENDS_GROUP_ID,
} from './bufferOrder';
import { sidebarSectionOrder } from './sidebarSections';
import { hidesMutedRow } from './mutedRows';
import { listedWhenFolded } from './networkFold';
import { useBuffersStore } from '../stores/buffers';
import { useCategoriesStore } from '../stores/categories';
import { useIgnoresStore } from '../stores/ignores';
import { useNetworksStore } from '../stores/networks';
import { usePinsStore } from '../stores/pins';
import { SYSTEM_KEY } from '../lib/virtualBuffers';

export function cycleActiveBuffer(direction: -1 | 1): void {
  const networksStore = useNetworksStore.getState();
  const buffersStore = useBuffersStore.getState();
  const pinsStore = usePinsStore.getState();
  const ignoresStore = useIgnoresStore.getState();
  const categoriesStore = useCategoriesStore.getState();

  const rawEntries = flattenBufferOrder({
    networks: networksStore.networks,
    buffers: buffersStore,
    pins: pinsStore,
    favorites: sidebarSectionOrder(),
  });

  const isVisibleRow = (entry: (typeof rawEntries)[number]): boolean => {
    const networkId = Number(entry.networkId);
    if (entry.target.startsWith(':server:')) return true;
    const categoryId = categoryIdOfGroup(entry.groupId);
    const folded =
      categoryId != null
        ? !!categoriesStore.byId(categoryId)?.collapsed
        : entry.groupId === FRIENDS_GROUP_ID
          ? categoriesStore.sectionCollapsed.friends
          : entry.groupId === FAVORITES_GROUP_ID
            ? categoriesStore.sectionCollapsed.favorites
            : networksStore.isFolded(networkId) && entry.groupId === entry.networkId;
    const net = networksStore.networkById(networkId);
    const hideMuted = !!net?.hide_muted;
    const muted = ignoresStore.isChannelUnreadMuted(networkId, entry.target);
    const buf = buffersStore.byKey(entry.key);
    const highlighted = buf?.highlighted ?? 0;
    const active = entry.key === networksStore.activeKey;
    if (
      folded &&
      !listedWhenFolded({
        highlighted,
        unread: (buf?.unread ?? 0) > 0 && !muted,
        active,
      })
    ) {
      return false;
    }
    return !hidesMutedRow({
      hideMuted,
      muted,
      highlighted,
      active,
      kept: entry.groupId !== entry.networkId || pinsStore.isPinned(networkId, entry.target),
    });
  };

  const entries = rawEntries.filter(isVisibleRow);

  if (entries.length === 0) {
    if (buffersStore.buffers[SYSTEM_KEY]) {
      buffersStore.activate(null, '*status');
    }
    return;
  }

  const activeKey = networksStore.activeKey;
  const idx = activeKey ? entries.findIndex((e) => e.key === activeKey) : -1;
  const targetIdx =
    idx === -1
      ? direction > 0
        ? 0
        : entries.length - 1
      : (idx + direction + entries.length) % entries.length;
  const next = entries[targetIdx];
  if (next) {
    buffersStore.activate(Number(next.networkId), next.target);
  }
}
