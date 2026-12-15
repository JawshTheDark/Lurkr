// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { create } from 'zustand';
import { socketSend } from '../services/socketBus';
import { idFor, useBuffersStore } from './buffers';
import { sameName } from '../utils/foldName';

export interface CategoryEntry {
  networkId: number;
  target: string;
  bufferId: number;
}

export interface Category {
  id: number;
  name: string;
  collapsed: boolean;
  buffers: CategoryEntry[];
}

export type SidebarSection = 'friends' | 'favorites';
export type SectionFolds = Partial<Record<SidebarSection, { collapsed?: boolean }>>;

export const CATEGORY_NAME_MAX = 64;

interface NameEditor {
  open: boolean;
  renameId: number | null;
  place: { networkId: number; target: string } | null;
}

interface CategoriesState {
  categories: Category[];
  sectionCollapsed: Record<SidebarSection, boolean>;
  editor: NameEditor;
  byId: (id: number) => Category | undefined;
  byName: (name: string) => Category | undefined;
  categoryOf: (networkId: number | string | null, target: string) => Category | undefined;
  sections: () => Category[];
  memberKeys: () => Set<string>;
  apply: (categories: Category[], sections?: SectionFolds) => void;
  create: (name: string, place?: { networkId: number; target: string } | null) => boolean;
  rename: (id: number, name: string) => boolean;
  remove: (id: number) => boolean;
  reorder: (ids: number[]) => boolean;
  setCollapsed: (id: number, collapsed: boolean) => void;
  setSectionCollapsed: (section: SidebarSection, collapsed: boolean) => void;
  place: (networkId: number | string, target: string, categoryId: number | null) => boolean;
  reorderBuffers: (categoryId: number, bufferIds: number[]) => boolean;
  openCreate: (place?: { networkId: number; target: string } | null) => void;
  openRename: (id: number) => void;
  closeEditor: () => void;
  dropBuffer: (networkId: number | string | null, target: string) => void;
  rekeyBuffer: (networkId: number | string | null, from: string, to: string) => void;
  reset: () => void;
}

export const useCategoriesStore = create<CategoriesState>((set, get) => ({
  categories: [],
  sectionCollapsed: { friends: false, favorites: false },
  editor: { open: false, renameId: null, place: null },

  byId: (id) => get().categories.find((c) => c.id === id),
  byName: (name) => {
    const want = name.trim().toLowerCase();
    return get().categories.find((c) => c.name.toLowerCase() === want);
  },
  categoryOf: (networkId, target) =>
    networkId == null
      ? undefined
      : get().categories.find((c) =>
          c.buffers.some(
            (e) => e.networkId === Number(networkId) && sameName(networkId, e.target, target),
          ),
        ),
  sections: () => {
    const findByTarget = useBuffersStore.getState().findByTarget;
    return get().categories.map((c) => ({
      ...c,
      buffers: c.buffers.flatMap((e) => {
        const buf = findByTarget(e.networkId, e.target);
        if (!buf || buf.kind === 'server' || buf.kind === 'system') return [];
        return [buf.target === e.target ? e : { ...e, target: buf.target }];
      }),
    }));
  },
  memberKeys: () =>
    new Set(
      get()
        .sections()
        .flatMap((c) => c.buffers.map((e) => `${e.networkId}::${e.target}`)),
    ),

  apply: (categories, sections) =>
    set((s) => {
      const nextSections = { ...s.sectionCollapsed };
      for (const section of ['friends', 'favorites'] as const) {
        const collapsed = sections?.[section]?.collapsed;
        if (typeof collapsed === 'boolean') nextSections[section] = collapsed;
      }
      return {
        sectionCollapsed: nextSections,
        categories: Array.isArray(categories)
          ? categories.map((c) => ({
              id: c.id,
              name: c.name,
              collapsed: !!c.collapsed,
              buffers: Array.isArray(c.buffers) ? [...c.buffers] : [],
            }))
          : [],
      };
    }),

  create: (name, place = null) =>
    socketSend({
      type: 'create-category',
      name,
      ...(place
        ? {
            networkId: place.networkId,
            target: place.target,
            bufferId: idFor(place.networkId, place.target),
          }
        : {}),
    }),
  rename: (id, name) => socketSend({ type: 'rename-category', id, name }),
  remove: (id) => socketSend({ type: 'delete-category', id }),
  reorder: (ids) => socketSend({ type: 'reorder-categories', ids }),
  setCollapsed: (id, collapsed) => {
    if (!socketSend({ type: 'set-category-collapsed', id, collapsed })) return;
    set((s) => ({
      categories: s.categories.map((c) => (c.id === id ? { ...c, collapsed } : c)),
    }));
  },
  setSectionCollapsed: (section, collapsed) => {
    if (!socketSend({ type: 'set-section-collapsed', section, collapsed })) return;
    set((s) => ({
      sectionCollapsed: { ...s.sectionCollapsed, [section]: collapsed },
    }));
  },
  place: (networkId, target, categoryId) =>
    socketSend({
      type: 'set-buffer-category',
      networkId,
      target,
      bufferId: idFor(networkId, target),
      categoryId,
    }),
  reorderBuffers: (categoryId, bufferIds) =>
    socketSend({ type: 'reorder-category-buffers', categoryId, bufferIds }),

  openCreate: (place = null) => set({ editor: { open: true, renameId: null, place } }),
  openRename: (id) => set({ editor: { open: true, renameId: id, place: null } }),
  closeEditor: () => set({ editor: { open: false, renameId: null, place: null } }),

  dropBuffer: (networkId, target) => {
    if (networkId == null) return;
    set((s) => ({
      categories: s.categories.map((c) => ({
        ...c,
        buffers: c.buffers.filter(
          (e) => !(e.networkId === Number(networkId) && sameName(networkId, e.target, target)),
        ),
      })),
    }));
  },
  rekeyBuffer: (networkId, from, to) => {
    if (networkId == null) return;
    const on = (e: CategoryEntry, name: string) =>
      e.networkId === Number(networkId) && sameName(networkId, e.target, name);
    set((s) => {
      const toFiled = s.categories.some((c) => c.buffers.some((e) => on(e, to) && !on(e, from)));
      return {
        categories: s.categories.map((c) => ({
          ...c,
          buffers: toFiled
            ? c.buffers.filter((e) => !on(e, from))
            : c.buffers.map((e) => (on(e, from) ? { ...e, target: to } : e)),
        })),
      };
    });
  },
  reset: () =>
    set({
      categories: [],
      sectionCollapsed: { friends: false, favorites: false },
      editor: { open: false, renameId: null, place: null },
    }),
}));
