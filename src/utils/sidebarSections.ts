// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { useFavoritesStore } from '../stores/favorites';
import { useCategoriesStore } from '../stores/categories';
import type { FavoritesOrder } from './bufferOrder';

export function sidebarSectionOrder(): FavoritesOrder {
  const favorites = useFavoritesStore.getState().orderInjection();
  const categories = useCategoriesStore.getState();
  return {
    friends: favorites.friends,
    channels: favorites.channels,
    categories: categories.sections(),
    excludeKeys: new Set([...favorites.excludeKeys, ...categories.memberKeys()]),
  };
}
