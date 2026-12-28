// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { create } from 'zustand';

export type AboutTab = 'program' | 'network';

export type IrcPromptKind =
  | 'nick'
  | 'topic'
  | 'query'
  | 'whois'
  | 'whowas'
  | 'away'
  | 'invite'
  | 'mode'
  | 'kill'
  | 'relay'
  | 'rename'
  | 'raw';

let nextNonce = 1;

interface DesktopUiState {
  aboutOpen: boolean;
  aboutTab: AboutTab;
  commandsOpen: boolean;
  shortcutsOpen: boolean;
  promptKind: IrcPromptKind | null;
  profileEditorNetworkId: number | null;
  fishModalTarget: { networkId: number; target: string } | null;
  requestedSettingsSection: string | null;
  loginShowServerConfigNonce: number;
  pasteImageNonce: number;
  pendingChatAction: { action: string; arg?: string; nonce: number } | null;
  pendingComposeInsert: { text: string; nonce: number } | null;
  pendingThemeImport: { networkId: number | null; target: string; nonce: number } | null;
  pendingMessageJump: {
    networkId: number | null;
    target: string;
    messageId: number;
    nonce: number;
  } | null;

  openAbout: (tab?: AboutTab) => void;
  closeAbout: () => void;
  openCommands: () => void;
  closeCommands: () => void;
  openShortcuts: () => void;
  closeShortcuts: () => void;
  openPrompt: (kind: IrcPromptKind) => void;
  closePrompt: () => void;
  openProfileEditor: (networkId: number) => void;
  closeProfileEditor: () => void;
  openFishModal: (networkId: number, target: string) => void;
  closeFishModal: () => void;
  requestSettingsSection: (section: string | null) => void;
  triggerLoginServerConfig: () => void;
  triggerPasteImage: () => void;
  dispatchChatAction: (action: string, arg?: string) => void;
  consumeChatAction: (nonce: number) => void;
  insertIntoComposer: (text: string) => void;
  consumeComposeInsert: (nonce: number) => void;
  requestThemeImport: (networkId: number | null, target: string) => void;
  consumeThemeImport: (nonce: number) => void;
  requestMessageJump: (jump: {
    networkId: number | null;
    target: string;
    messageId: number;
  }) => number;
  consumeMessageJump: (nonce: number) => void;
  reset: () => void;
}

export const useDesktopUiStore = create<DesktopUiState>((set) => ({
  aboutOpen: false,
  aboutTab: 'program',
  commandsOpen: false,
  shortcutsOpen: false,
  promptKind: null,
  profileEditorNetworkId: null,
  fishModalTarget: null,
  requestedSettingsSection: null,
  loginShowServerConfigNonce: 0,
  pasteImageNonce: 0,
  pendingChatAction: null,
  pendingComposeInsert: null,
  pendingThemeImport: null,
  pendingMessageJump: null,

  openAbout: (tab = 'program') => set({ aboutOpen: true, aboutTab: tab }),
  closeAbout: () => set({ aboutOpen: false }),
  openCommands: () => set({ commandsOpen: true }),
  closeCommands: () => set({ commandsOpen: false }),
  openShortcuts: () => set({ shortcutsOpen: true }),
  closeShortcuts: () => set({ shortcutsOpen: false }),
  openPrompt: (kind) => set({ promptKind: kind }),
  closePrompt: () => set({ promptKind: null }),
  openProfileEditor: (networkId) => set({ profileEditorNetworkId: networkId }),
  closeProfileEditor: () => set({ profileEditorNetworkId: null }),
  openFishModal: (networkId, target) => set({ fishModalTarget: { networkId, target } }),
  closeFishModal: () => set({ fishModalTarget: null }),
  requestSettingsSection: (section) => set({ requestedSettingsSection: section }),
  triggerLoginServerConfig: () =>
    set((s) => ({ loginShowServerConfigNonce: s.loginShowServerConfigNonce + 1 })),
  triggerPasteImage: () => set((s) => ({ pasteImageNonce: s.pasteImageNonce + 1 })),
  dispatchChatAction: (action, arg) =>
    set({ pendingChatAction: { action, arg, nonce: nextNonce++ } }),
  consumeChatAction: (nonce) =>
    set((s) => (s.pendingChatAction?.nonce === nonce ? { pendingChatAction: null } : s)),
  insertIntoComposer: (text) => set({ pendingComposeInsert: { text, nonce: nextNonce++ } }),
  consumeComposeInsert: (nonce) =>
    set((s) => (s.pendingComposeInsert?.nonce === nonce ? { pendingComposeInsert: null } : s)),
  requestThemeImport: (networkId, target) =>
    set({ pendingThemeImport: { networkId, target, nonce: nextNonce++ } }),
  consumeThemeImport: (nonce) =>
    set((s) => (s.pendingThemeImport?.nonce === nonce ? { pendingThemeImport: null } : s)),
  requestMessageJump: (jump) => {
    const nonce = nextNonce++;
    set({ pendingMessageJump: { ...jump, nonce } });
    return nonce;
  },
  consumeMessageJump: (nonce) =>
    set((s) => (s.pendingMessageJump?.nonce === nonce ? { pendingMessageJump: null } : s)),
  reset: () =>
    set({
      aboutOpen: false,
      aboutTab: 'program',
      commandsOpen: false,
      shortcutsOpen: false,
      promptKind: null,
      fishModalTarget: null,
      requestedSettingsSection: null,
      pendingChatAction: null,
      pendingComposeInsert: null,
      pendingMessageJump: null,
    }),
}));
