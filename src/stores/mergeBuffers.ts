// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { create } from 'zustand';

export interface MergePromptState {
  open: boolean;
  networkId: number | null;
  intoId: number | null;
  fromName: string;
}

const NO_PROMPT: MergePromptState = { open: false, networkId: null, intoId: null, fromName: '' };

interface MergeBuffersState {
  prompt: MergePromptState;
  openPrompt: (seed?: Partial<Omit<MergePromptState, 'open'>>) => void;
  closePrompt: () => void;
  reset: () => void;
}

export const useMergeBuffersStore = create<MergeBuffersState>((set) => ({
  prompt: { ...NO_PROMPT },
  openPrompt: (seed = {}) => set({ prompt: { ...NO_PROMPT, ...seed, open: true } }),
  closePrompt: () => set({ prompt: { ...NO_PROMPT } }),
  reset: () => set({ prompt: { ...NO_PROMPT } }),
}));
