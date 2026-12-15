// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { create } from 'zustand';
import { useReactionsStore } from './reactions';
import { useDraftStore } from './drafts';
import type { Redaction } from '../shared/redaction';

export interface RedactedFrame {
  networkId: number;
  bufferId: number;
  target: string;
  messageId: number;
  by: string;
  reason?: string;
  self: boolean;
  time: string;
  text?: string;
}

export interface DeletePromptState {
  open: boolean;
  messageId: number | null;
  networkId: number | null;
  target: string;
  nick: string;
  text: string;
}

const NO_PROMPT: DeletePromptState = {
  open: false,
  messageId: null,
  networkId: null,
  target: '',
  nick: '',
  text: '',
};

interface RedactionsState {
  byMessage: Record<number, Redaction>;
  prompt: DeletePromptState;
  revealed: Record<number, boolean>;
  get: (
    message: { id?: number | string | null; redaction?: Redaction } | null | undefined,
  ) => Redaction | undefined;
  isRevealed: (id: number | string | null | undefined) => boolean;
  openPrompt: (message: {
    id?: number | string | null;
    networkId?: number | null;
    target?: string | null;
    nick?: string | null;
    text?: string | null;
  }) => void;
  closePrompt: () => void;
  toggleRevealed: (id: number | string) => void;
  noteFromEvents: (
    events: Array<{ id?: number | string | null; redaction?: Redaction }>,
    networkId: number | null | undefined,
  ) => void;
  applyFrame: (frame: RedactedFrame) => void;
  applySync: (frame: { redactions?: Record<string, Redaction> }) => void;
  noteDeleted: (id: number, redaction: Redaction) => void;
  reset: () => void;
}

export const useRedactionsStore = create<RedactionsState>((set, get) => ({
  byMessage: {},
  prompt: { ...NO_PROMPT },
  revealed: {},

  get: (message) => {
    if (!message || message.id == null) return undefined;
    const id = Number(message.id);
    return (Number.isFinite(id) ? get().byMessage[id] : undefined) ?? message.redaction;
  },

  isRevealed: (id) => {
    if (id == null) return false;
    const num = Number(id);
    return Number.isFinite(num) && !!get().revealed[num];
  },

  openPrompt: (message) => {
    if (message?.id == null) return;
    set({
      prompt: {
        open: true,
        messageId: Number(message.id),
        networkId: message.networkId ?? null,
        target: message.target ?? '',
        nick: message.nick ?? '',
        text: message.text ?? '',
      },
    });
  },

  closePrompt: () => set({ prompt: { ...NO_PROMPT } }),

  toggleRevealed: (id) => {
    const key = Number(id);
    if (!Number.isFinite(key)) return;
    set((s) => {
      const next = { ...s.revealed };
      if (next[key]) delete next[key];
      else next[key] = true;
      return { revealed: next };
    });
  },

  noteFromEvents: (events, networkId) => {
    if (!Array.isArray(events) || networkId == null) return;
    set((s) => {
      const next = { ...s.byMessage };
      let changed = false;
      for (const e of events) {
        if (e?.id == null) continue;
        const id = Number(e.id);
        if (!Number.isFinite(id)) continue;
        if (e.redaction) {
          next[id] = e.redaction;
          changed = true;
        } else if (id in next) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? { byMessage: next } : s;
    });
  },

  applyFrame: (frame) => {
    const id = Number(frame.messageId);
    if (!Number.isFinite(id)) return;
    const redaction: Redaction = { by: frame.by, time: frame.time };
    if (frame.reason) redaction.reason = frame.reason;
    if (typeof frame.text === 'string') redaction.text = frame.text;
    get().noteDeleted(id, redaction);
  },

  applySync: (frame) => {
    for (const [key, redaction] of Object.entries(frame.redactions ?? {})) {
      const id = Number(key);
      if (Number.isFinite(id) && redaction) get().noteDeleted(id, redaction);
    }
  },

  noteDeleted: (id, redaction) => {
    set((s) => ({ byMessage: { ...s.byMessage, [id]: redaction } }));
    const reactions = useReactionsStore.getState();
    reactions.deleteForMessage(id);
    if (reactions.picker.open && Number(reactions.picker.messageId) === id) {
      reactions.closePicker();
    }
    const drafts = useDraftStore.getState();
    for (const [key, reply] of Object.entries(drafts.replies)) {
      if (reply && Number(reply.messageId) === id) drafts.setReplyForKey(key, null);
    }
  },

  reset: () => set({ byMessage: {}, prompt: { ...NO_PROMPT }, revealed: {} }),
}));
