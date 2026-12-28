// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import React, { useEffect, useMemo, useState } from 'react';
import {
  Menu,
  Users,
  Search,
  Settings,
  HelpCircle,
  Hash,
  User,
  Server,
  Shield,
  ShieldOff,
  KeyRound,
  PanelLeftOpen,
  Lock,
  Terminal,
} from 'lucide-react';
import { useBuffersStore, type BufferMessage } from '../stores/buffers';
import { useFishTargetsStore } from '../stores/fishTargets';
import { useLocalFishKeysStore } from '../stores/localFishKeys';
import { useBufferNumbersStore } from '../stores/bufferNumbers';
import { usePinsStore } from '../stores/pins';
import { useRecentBuffersStore } from '../stores/recentBuffers';
import { activeBufferFrom, isNetworkOper, useNetworksStore, type Network } from '../stores/networks';
import { useOperStore } from '../stores/oper';
import { useSearchStore } from '../stores/search';
import { useReactionsStore } from '../stores/reactions';
import { useNicklistCollapseStore } from '../stores/nicklistCollapse';
import { useSettingsStore } from '../stores/settings';
import { useDesktopUiStore } from '../stores/desktopUi';
import { isChannelTarget } from '../shared/channels';
import { parseBufferNumber } from '../shared/bufferNumbers';
import { SYSTEM_KEY, isVirtualKey, virtualConfig } from '../lib/virtualBuffers';
import { cycleActiveBuffer } from '../utils/cycleBuffers';
import { matchSwitcherRows, smartSortRows } from '../utils/switcherSort';
import { buildCapabilityContext, formatServerSummary } from '../lib/networkCapabilities';
import { useViewport } from '../hooks/useViewport';
import { BufferList } from '../components/BufferList';
import { ConnectionBanner } from '../components/ConnectionBanner';
import { ScrollingTopic } from '../components/ScrollingTopic';
import { MessageList } from '../components/MessageList';
import { MessageInput } from '../components/MessageInput';
import { MemberList } from '../components/MemberList';
import { StatusBar } from '../components/StatusBar';
import { UploadsModal } from '../components/UploadsModal';
import { ReactionPickerModal } from '../components/ReactionPickerModal';
import { NetworkModal } from '../components/NetworkModal';
import { JoinChannelModal } from '../components/JoinChannelModal';
import { ChannelListModal } from '../components/ChannelListModal';
import { ChannelModal } from '../components/ChannelModal';
import { SearchModal } from '../components/SearchModal';
import { HighlightsModal } from '../components/HighlightsModal';
import { BookmarksModal } from '../components/BookmarksModal';
import { IgnoreModal } from '../components/IgnoreModal';
import { WhoisModal } from '../components/WhoisModal';
import { ProfileEditorModal } from '../components/ProfileEditorModal';
import { DccModal } from '../components/DccModal';
import { FishKeyModal } from '../components/FishKeyModal';
import { OperToolbar } from '../components/OperToolbar';
import { OperConsoleModal } from '../components/OperConsoleModal';
import { AppModal } from '../components/AppModal';

export const ChatView: React.FC = () => {
  const { isMobile } = useViewport();
  const activeKey = useNetworksStore((s) => s.activeKey);
  const networks = useNetworksStore((s) => s.networks);
  const states = useNetworksStore((s) => s.states);
  const profiles = useNetworksStore((s) => s.profiles);
  const activeBuffer = useMemo(
    () => activeBufferFrom(activeKey, networks),
    [activeKey, networks],
  );
  const activeNetState = activeBuffer ? states[activeBuffer.networkId] : null;
  const activeProfile = activeBuffer ? profiles[activeBuffer.networkId] : undefined;
  const operSoftwareLabel = useMemo(() => {
    if (!activeNetState) return '';
    return formatServerSummary(buildCapabilityContext(activeNetState, activeProfile)).softwareLabel;
  }, [activeNetState, activeProfile]);
  const isOper = isNetworkOper(activeNetState);
  const operToolbarVisible = useOperStore((s) => s.toolbarVisible);
  const buffers = useBuffersStore((s) => s.buffers);
  const fishByNet = useFishTargetsStore((s) => s.byNetwork);
  void fishByNet;
  const localFishEntries = useLocalFishKeysStore((s) => s.entries);
  void localFishEntries;
  const bufferNumberEntries = useBufferNumbersStore((s) => s.entries);
  void bufferNumberEntries;
  const pinsByNet = usePinsStore((s) => s.byNetwork);
  void pinsByNet;
  const recentKeys = useRecentBuffersStore((s) => s.keys);
  void recentKeys;
  const hasServerFish = activeBuffer
    ? useFishTargetsStore.getState().hasKey(activeBuffer.networkId, activeBuffer.target)
    : false;
  const activeLocalFish = activeBuffer
    ? useLocalFishKeysStore.getState().getKey(activeBuffer.networkId, activeBuffer.target)
    : null;
  const isFishEncrypted =
    !!activeBuffer &&
    !activeBuffer.target.startsWith(':server:') &&
    (hasServerFish || !!activeLocalFish);
  const virtualCfg = virtualConfig(activeKey);
  const activeBufferObj = isVirtualKey(activeKey)
    ? buffers[activeKey!]
    : activeBuffer
      ? buffers[`${activeBuffer.networkId}::${activeBuffer.target}`]
      : undefined;
  const nicklistCollapsed = useNicklistCollapseStore((s) =>
    activeBuffer ? s.isCollapsed(activeBuffer.networkId, activeBuffer.target) : false,
  );

  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [mobileMembersOpen, setMobileMembersOpen] = useState(false);

  const [uploadsOpen, setUploadsOpen] = useState(false);
  const [networkModal, setNetworkModal] = useState<{ open: boolean; network?: Network | null }>({
    open: false,
    network: null,
  });
  const [joinModalNetId, setJoinModalNetId] = useState<number | null>(null);
  const [chanlistNetId, setChanlistNetId] = useState<number | null>(null);
  const [channelModalTarget, setChannelModalTarget] = useState<{
    networkId: number;
    target: string;
  } | null>(null);
  const [highlightsOpen, setHighlightsOpen] = useState(false);
  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const [ignoreOpen, setIgnoreOpen] = useState(false);
  const [reactionTarget, setReactionTarget] = useState<BufferMessage | null>(null);

  const settingsValues = useSettingsStore((s) => s.values);
  const showChannelList = useMemo(() => {
    void settingsValues;
    return useSettingsStore.getState().effective('look.layout.show_channel_list') !== false;
  }, [settingsValues]);
  const pendingChatAction = useDesktopUiStore((s) => s.pendingChatAction);

  // Quick Switcher (Ctrl/Cmd+K)
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [switcherQuery, setSwitcherQuery] = useState('');
  const [switcherIdx, setSwitcherIdx] = useState(0);

  useEffect(() => {
    setSwitcherIdx(0);
  }, [switcherQuery, switcherOpen]);

  useEffect(() => {
    if (!pendingChatAction) return;
    const { action, nonce } = pendingChatAction;
    useDesktopUiStore.getState().consumeChatAction(nonce);
    switch (action) {
      case 'network:new':
        setNetworkModal({ open: true, network: null });
        break;
      case 'network:edit':
        if (activeBuffer?.network) {
          setNetworkModal({ open: true, network: activeBuffer.network });
        }
        break;
      case 'channel:join':
        if (activeBuffer) setJoinModalNetId(activeBuffer.networkId);
        else if (networks[0]) setJoinModalNetId(networks[0].id);
        break;
      case 'channel:list':
        if (activeBuffer) setChanlistNetId(activeBuffer.networkId);
        else if (networks[0]) setChanlistNetId(networks[0].id);
        break;
      case 'switcher:open':
        setSwitcherQuery('');
        setSwitcherOpen(true);
        break;
      case 'uploads:open':
        setUploadsOpen(true);
        break;
      case 'highlights:open':
        setHighlightsOpen(true);
        break;
      case 'bookmarks:open':
        setBookmarksOpen(true);
        break;
      case 'ignores:open':
        setIgnoreOpen(true);
        break;
      case 'irc:channel-settings':
        if (activeBuffer && isChannelTarget(activeBuffer.target)) {
          setChannelModalTarget({
            networkId: activeBuffer.networkId,
            target: activeBuffer.target,
          });
        }
        break;
      case 'composer:paste-image':
        useDesktopUiStore.getState().triggerPasteImage();
        break;
    }
  }, [pendingChatAction, activeBuffer, networks]);

  useEffect(() => {
    if (window.lurkerDesktop?.onMenuAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const lower = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && lower === 'k') {
        e.preventDefault();
        setSwitcherQuery('');
        setSwitcherOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && lower === 'f') {
        e.preventDefault();
        useSearchStore.getState().openSearch({
          networkId: activeBuffer?.networkId ?? null,
          target: activeBuffer?.target ?? null,
        });
      } else if ((e.ctrlKey || e.metaKey) && lower === 'j') {
        const nid = activeBuffer?.networkId ?? networks[0]?.id ?? null;
        if (nid !== null) {
          e.preventDefault();
          setJoinModalNetId(nid);
        }
      } else if ((e.ctrlKey || e.metaKey) && lower === 'l') {
        const nid = activeBuffer?.networkId ?? networks[0]?.id ?? null;
        if (nid !== null) {
          e.preventDefault();
          setChanlistNetId(nid);
        }
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowUp') {
        e.preventDefault();
        cycleActiveBuffer(-1);
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowDown') {
        e.preventDefault();
        cycleActiveBuffer(1);
      } else if (e.key === 'F1') {
        e.preventDefault();
        useDesktopUiStore.getState().openCommands();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeBuffer?.networkId, activeBuffer?.target, networks]);

  const switcherItems = useMemo(() => {
    void fishByNet;
    void localFishEntries;
    void bufferNumberEntries;
    void pinsByNet;
    void recentKeys;

    const allRows = Object.values(buffers).map((b) => {
      const key = b.networkId == null ? b.target : `${b.networkId}::${b.target}`;
      const isServer = b.target.startsWith(':server:');
      const netName =
        b.networkId == null
          ? 'Lurkr'
          : isServer
            ? 'Server'
            : networks.find((n) => n.id === b.networkId)?.name || '';
      const label =
        b.networkId == null
          ? virtualConfig(b.target)?.label || 'System Console'
          : isServer
            ? networks.find((n) => n.id === b.networkId)?.name || 'Server'
            : b.target;
      const number =
        b.id != null ? useBufferNumbersStore.getState().numberOf(b.id) : null;
      const pinned =
        b.networkId != null && usePinsStore.getState().isPinned(b.networkId, b.target);
      const fish =
        b.networkId != null &&
        !isServer &&
        (useFishTargetsStore.getState().hasKey(b.networkId, b.target) ||
          useLocalFishKeysStore.getState().hasKey(b.networkId, b.target));
      return {
        buf: b,
        key,
        number,
        pinned,
        unread: b.unread || 0,
        highlighted: b.highlighted || 0,
        fish,
        label,
        networkName: netName,
        sortKey: `${label.toLowerCase()}::${netName.toLowerCase()}`,
      };
    });

    const sorted = smartSortRows(allRows, {
      recencyRank: (k) => useRecentBuffersStore.getState().rank(k),
    });

    const qTrim = switcherQuery.trim();
    if (!qTrim) return sorted.slice(0, 30);

    const num = parseBufferNumber(qTrim);
    const byNumber = num !== null ? sorted.filter((r) => r.number === num) : [];
    const rest = num !== null ? sorted.filter((r) => r.number !== num) : sorted;
    const { byName, byNetwork } = matchSwitcherRows(rest, qTrim.toLowerCase());
    return [...byNumber, ...byName, ...byNetwork].slice(0, 30);
  }, [
    buffers,
    networks,
    switcherQuery,
    fishByNet,
    localFishEntries,
    bufferNumberEntries,
    pinsByNet,
    recentKeys,
  ]);

  const isChannel = activeBuffer ? isChannelTarget(activeBuffer.target) : false;
  const showMembersDesktop = !isMobile && isChannel && !nicklistCollapsed;

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[var(--bg-primary)] text-[var(--text-primary)]">
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Desktop Sidebar */}
        {!isMobile && (
          showChannelList ? (
            <aside className="w-[268px] shrink-0 border-r border-[var(--border)] bg-[var(--bg-secondary)] flex flex-col min-h-0">
              <BufferList
                onOpenNetworkModal={(net) => setNetworkModal({ open: true, network: net || null })}
                onOpenJoinChannel={(nid) => setJoinModalNetId(nid)}
                onOpenChannelList={(nid) => setChanlistNetId(nid)}
                onOpenChannelSettings={(nid, target) =>
                  setChannelModalTarget({ networkId: nid, target })
                }
                onOpenSearch={() =>
                  useSearchStore.getState().openSearch({
                    networkId: activeBuffer?.networkId ?? null,
                    target: activeBuffer?.target ?? null,
                  })
                }
                onOpenUploads={() => setUploadsOpen(true)}
                onOpenHighlights={() => setHighlightsOpen(true)}
                onOpenBookmarks={() => setBookmarksOpen(true)}
              />
            </aside>
          ) : (
            <div className="w-9 shrink-0 border-r border-[var(--border)] bg-[var(--bg-secondary)] flex flex-col items-center pt-2">
              <button
                type="button"
                onClick={() =>
                  void useSettingsStore.getState().setValue('look.layout.show_channel_list', true)
                }
                className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title="Show Channel List Sidebar"
              >
                <PanelLeftOpen className="w-4 h-4" />
              </button>
            </div>
          )
        )}

        {/* Mobile Sidebar Drawer */}
        {isMobile && mobileSidebarOpen && (
          <div className="fixed inset-0 z-40 flex">
            <div
              className="fixed inset-0 bg-black/50"
              onClick={() => setMobileSidebarOpen(false)}
            />
            <aside className="relative z-10 w-72 max-w-[85vw] bg-[var(--bg-secondary)] border-r border-[var(--border)] flex flex-col h-full">
              <BufferList
                onOpenNetworkModal={(net) => {
                  setMobileSidebarOpen(false);
                  setNetworkModal({ open: true, network: net || null });
                }}
                onOpenJoinChannel={(nid) => {
                  setMobileSidebarOpen(false);
                  setJoinModalNetId(nid);
                }}
                onOpenChannelList={(nid) => {
                  setMobileSidebarOpen(false);
                  setChanlistNetId(nid);
                }}
                onOpenChannelSettings={(nid, target) => {
                  setMobileSidebarOpen(false);
                  setChannelModalTarget({ networkId: nid, target });
                }}
                onOpenSearch={() => {
                  setMobileSidebarOpen(false);
                  useSearchStore.getState().openSearch({
                    networkId: activeBuffer?.networkId ?? null,
                    target: activeBuffer?.target ?? null,
                  });
                }}
                onOpenUploads={() => {
                  setMobileSidebarOpen(false);
                  setUploadsOpen(true);
                }}
                onOpenHighlights={() => {
                  setMobileSidebarOpen(false);
                  setHighlightsOpen(true);
                }}
                onOpenBookmarks={() => {
                  setMobileSidebarOpen(false);
                  setBookmarksOpen(true);
                }}
                onSelectBuffer={() => setMobileSidebarOpen(false)}
              />
            </aside>
          </div>
        )}

        {/* Main Chat Area */}
        <main className="flex-1 flex flex-col min-w-0 min-h-0">
          {/* Header */}
          <header
            className="h-12 shrink-0 border-b border-[var(--border)] px-3 flex items-center justify-between gap-3"
            style={{
              background: 'var(--header-bg, var(--bg-secondary))',
              color: 'var(--header-fg, var(--text-primary))',
            }}
          >
            <div className="flex items-center gap-2 flex-1 min-w-0">
              {isMobile && (
                <button
                  type="button"
                  onClick={() => setMobileSidebarOpen(true)}
                  className="rounded-lg p-1.5 shrink-0 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  <Menu className="w-4 h-4" />
                </button>
              )}

              {virtualCfg ? (
                <div className="flex items-center gap-2 flex-1 min-w-0">
                  <Terminal className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  <span data-testid="header-channel-name" className="font-semibold text-sm truncate">
                    System Console
                  </span>
                </div>
              ) : activeBuffer ? (
                <div className="flex items-center gap-2 flex-1 min-w-0">
                  {isChannel ? (
                    <Hash className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  ) : activeBuffer.target === '*status' || activeBuffer.target.startsWith(':server:') ? (
                    <Server className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  ) : (
                    <User className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  )}
                  <span
                    data-testid="header-channel-name"
                    className={
                      activeBufferObj?.topic
                        ? 'font-semibold text-sm shrink-0 whitespace-nowrap'
                        : 'font-semibold text-sm truncate'
                    }
                  >
                    {activeBuffer.target.startsWith(':server:')
                      ? activeBuffer.network?.name || 'Server'
                      : activeBuffer.target}
                  </span>
                  {isFishEncrypted && (
                    <button
                      type="button"
                      onClick={() =>
                        useDesktopUiStore
                          .getState()
                          .openFishModal(activeBuffer.networkId, activeBuffer.target)
                      }
                      title={
                        hasServerFish
                          ? 'Encrypted with Server FiSH key (click to manage)'
                          : `Encrypted with Local Blowfish ${activeLocalFish?.mode.toUpperCase()} (click to manage)`
                      }
                      className="inline-flex items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400 hover:bg-emerald-500/25 shrink-0"
                    >
                      <Lock className="w-2.5 h-2.5" aria-label="Encrypted with FiSH" />
                      FiSH
                    </button>
                  )}
                  {activeBufferObj?.topic && (
                    <ScrollingTopic
                      topic={activeBufferObj.topic}
                      networkId={activeBuffer.networkId}
                      target={activeBuffer.target}
                    />
                  )}
                </div>
              ) : (
                <span className="text-sm font-semibold text-[var(--text-secondary)]">
                  Lurkr
                </span>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {activeBuffer && (
                <>
                  {!activeBuffer.target.startsWith(':server:') && (
                    <button
                      type="button"
                      onClick={() =>
                        useDesktopUiStore
                          .getState()
                          .openFishModal(activeBuffer.networkId, activeBuffer.target)
                      }
                      className={`rounded-lg p-1.5 transition-colors ${
                        isFishEncrypted
                          ? 'text-emerald-400 hover:bg-emerald-500/15'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                      }`}
                      title="Blowfish Encryption (/blowfish)"
                      aria-label="Blowfish Encryption"
                    >
                      <Lock className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      useSearchStore.getState().openSearch({
                        networkId: activeBuffer.networkId,
                        target: activeBuffer.target,
                      })
                    }
                    className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    title="Search (Ctrl+F)"
                  >
                    <Search className="w-4 h-4" />
                  </button>
                  {isChannel && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          activeBuffer &&
                          setChannelModalTarget({
                            networkId: activeBuffer.networkId,
                            target: activeBuffer.target,
                          })
                        }
                        className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        title="Channel Settings"
                      >
                        <Settings className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (isMobile) {
                            setMobileMembersOpen((v) => !v);
                          } else {
                            useNicklistCollapseStore
                              .getState()
                              .toggle(activeBuffer.networkId, activeBuffer.target);
                          }
                        }}
                        className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        title="Toggle Member List"
                      >
                        <Users className="w-4 h-4" />
                      </button>
                    </>
                  )}
                </>
              )}
              {activeBuffer && activeNetState?.state === 'connected' && (
                isOper ? (
                  <button
                    type="button"
                    data-testid="header-oper-toggle"
                    onClick={() => useOperStore.getState().toggleToolbar()}
                    className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold transition-colors ${
                      operToolbarVisible
                        ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                        : 'text-amber-400 hover:bg-[var(--bg-hover)]'
                    }`}
                    title={operSoftwareLabel ? `Toggle Oper Toolbar — ${operSoftwareLabel}` : 'Toggle Oper Toolbar'}
                  >
                    <Shield className="w-3.5 h-3.5" />
                    <span>OPER</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="header-oper-login"
                    onClick={() =>
                      useOperStore.getState().openModal({
                        tab: 'auth',
                        networkId: activeBuffer.networkId,
                      })
                    }
                    className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    title="Oper Login (/oper)"
                  >
                    <KeyRound className="w-4 h-4" />
                  </button>
                )
              )}
              <button
                type="button"
                onClick={() => setIgnoreOpen(true)}
                className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title="Ignore Rules"
              >
                <ShieldOff className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => useDesktopUiStore.getState().openShortcuts()}
                className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title="Keyboard Shortcuts"
              >
                <HelpCircle className="w-4 h-4" />
              </button>
            </div>
          </header>

          <OperToolbar
            networkId={activeBuffer?.networkId ?? null}
            target={activeBuffer?.target ?? ''}
            netState={activeNetState}
          />

          <ConnectionBanner />

          {/* Message Area */}
          {(activeBuffer || virtualCfg) && activeBufferObj ? (
            <>
              <div className="flex-1 min-h-0 flex flex-col">
                <MessageList
                  buffer={activeBufferObj}
                  onOpenReactionPicker={(msg) => setReactionTarget(msg)}
                />
              </div>
              {(!virtualCfg || virtualCfg.hasInput) && (
                <MessageInput
                  networkId={activeBuffer?.networkId ?? null}
                  target={virtualCfg ? SYSTEM_KEY : activeBuffer!.target}
                  onOpenUploadsModal={() => setUploadsOpen(true)}
                  autoFocus
                />
              )}
            </>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3">
              <Server className="w-10 h-10 text-[var(--accent)] opacity-60" />
              <h2 className="text-lg font-semibold">
                {networks.length === 0 ? 'Welcome to Lurkr' : 'Select a channel or conversation'}
              </h2>
              <p className="text-xs text-[var(--text-muted)] max-w-sm">
                {networks.length === 0
                  ? 'Add an IRC network to start chatting, or press Ctrl+K to switch buffers.'
                  : 'Pick a buffer from the sidebar or press Ctrl+K to jump anywhere.'}
              </p>
              {networks.length === 0 && (
                <button
                  type="button"
                  onClick={() => setNetworkModal({ open: true, network: null })}
                  className="rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white hover:opacity-90"
                >
                  Add IRC Network
                </button>
              )}
            </div>
          )}
        </main>

        {/* Desktop Member List */}
        {showMembersDesktop && activeBuffer && (
          <div className="w-[210px] shrink-0 bg-[var(--bg-secondary)] flex flex-col min-h-0">
            <MemberList networkId={activeBuffer.networkId} target={activeBuffer.target} />
          </div>
        )}

        {/* Mobile Member List Drawer */}
        {isMobile && mobileMembersOpen && activeBuffer && isChannel && (
          <div className="fixed inset-0 z-40 flex justify-end">
            <div
              className="fixed inset-0 bg-black/50"
              onClick={() => setMobileMembersOpen(false)}
            />
            <div className="relative z-10 w-64 max-w-[80vw] bg-[var(--bg-secondary)] flex flex-col h-full">
              <MemberList networkId={activeBuffer.networkId} target={activeBuffer.target} />
            </div>
          </div>
        )}
      </div>

      {/* Status Bar */}
      <StatusBar onOpenUploads={() => setUploadsOpen(true)} />

      {/* Modals */}
      <UploadsModal open={uploadsOpen} onClose={() => setUploadsOpen(false)} />

      <ReactionPickerModal
        open={!!reactionTarget}
        onClose={() => setReactionTarget(null)}
        onSelect={(emoji) => {
          if (reactionTarget && activeBuffer) {
            useReactionsStore
              .getState()
              .toggle(
                activeBuffer.networkId,
                activeBuffer.target,
                Number(reactionTarget.id),
                emoji,
              );
          }
        }}
      />

      <NetworkModal
        open={networkModal.open}
        editingNetwork={networkModal.network}
        onClose={() => setNetworkModal({ open: false, network: null })}
      />

      <JoinChannelModal
        open={joinModalNetId !== null}
        networkId={joinModalNetId}
        onClose={() => setJoinModalNetId(null)}
      />

      <ChannelListModal
        open={chanlistNetId !== null}
        networkId={chanlistNetId}
        onClose={() => setChanlistNetId(null)}
      />

      <ChannelModal
        open={channelModalTarget !== null}
        networkId={channelModalTarget?.networkId ?? null}
        target={channelModalTarget?.target ?? ''}
        onClose={() => setChannelModalTarget(null)}
      />

      <SearchModal />
      <HighlightsModal open={highlightsOpen} onClose={() => setHighlightsOpen(false)} />
      <BookmarksModal open={bookmarksOpen} onClose={() => setBookmarksOpen(false)} />
      <IgnoreModal
        open={ignoreOpen}
        networkId={activeBuffer?.networkId ?? null}
        onClose={() => setIgnoreOpen(false)}
      />
      <WhoisModal />
      <ProfileEditorModal />
      <OperConsoleModal />
      <DccModal />
      <FishKeyModal />

      {/* Quick Switcher (Ctrl/Cmd+K) */}
      <AppModal
        open={switcherOpen}
        onClose={() => setSwitcherOpen(false)}
        title="Quick Buffer Switcher"
        maxWidth="max-w-md"
      >
        <div className="space-y-3">
          <input
            type="text"
            autoFocus
            value={switcherQuery}
            onChange={(e) => setSwitcherQuery(e.target.value)}
            onKeyDown={(e) => {
              if (!switcherItems.length) return;
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSwitcherIdx((i) => (i + 1) % switcherItems.length);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSwitcherIdx((i) => (i - 1 + switcherItems.length) % switcherItems.length);
              } else if (e.key === 'Enter') {
                e.preventDefault();
                const picked = switcherItems[switcherIdx] ?? switcherItems[0];
                if (picked) {
                  useBuffersStore.getState().activate(picked.buf.networkId, picked.buf.target);
                  setSwitcherOpen(false);
                }
              }
            }}
            placeholder="Jump to channel, DM, or buffer number..."
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
          />
          <div className="max-h-72 overflow-y-auto space-y-1">
            {switcherItems.map((row, idx) => {
              const b = row.buf;
              const isSelected = idx === switcherIdx;
              return (
                <button
                  key={row.key}
                  type="button"
                  onMouseEnter={() => setSwitcherIdx(idx)}
                  onClick={() => {
                    useBuffersStore.getState().activate(b.networkId, b.target);
                    setSwitcherOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs ${
                    isSelected
                      ? 'bg-[var(--accent)]/15 border border-[var(--accent)]/35'
                      : 'border border-transparent hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <span className="flex items-center gap-1.5 min-w-0">
                    {row.number != null && (
                      <span className="rounded bg-[var(--bg-secondary)] px-1.5 py-0.5 text-[10px] font-mono text-[var(--fg-muted)] shrink-0">
                        #{row.number}
                      </span>
                    )}
                    <span className="font-medium text-[var(--text-primary)] truncate">
                      {row.label}
                    </span>
                    {row.fish && (
                      <Lock className="w-3 h-3 text-emerald-400 shrink-0" aria-label="FiSH encrypted" />
                    )}
                  </span>
                  <span className="flex items-center gap-2 shrink-0">
                    {row.highlighted > 0 && (
                      <span className="rounded-full bg-[var(--buffer-highlight,var(--bad))] px-1.5 py-0.5 text-[10px] font-semibold text-white">
                        {row.highlighted}
                      </span>
                    )}
                    {row.unread > 0 && row.highlighted === 0 && (
                      <span className="rounded-full bg-[var(--accent)]/20 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                        {row.unread}
                      </span>
                    )}
                    <span className="text-[var(--text-muted)]">{row.networkName}</span>
                  </span>
                </button>
              );
            })}
            {switcherItems.length === 0 && (
              <p className="m-0 py-4 text-center text-xs text-[var(--text-muted)]">
                No matching buffers
              </p>
            )}
          </div>
        </div>
      </AppModal>
    </div>
  );
};
