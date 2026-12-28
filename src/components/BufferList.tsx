// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Bell,
  Bookmark,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderPlus,
  FolderUp,
  GripVertical,
  Hash,
  Lock,
  MessageSquare,
  MoreVertical,
  Pencil,
  Pin,
  Plus,
  Search,
  Server,
  Settings,
  Shield,
  Star,
  Terminal,
  Download,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useNetworksStore, canDisconnect, isNetworkOper, type Network } from '../stores/networks';
import { executeOperRaw, useOperStore } from '../stores/oper';
import { useBuffersStore, bufferKey, type Buffer } from '../stores/buffers';
import { useFavoritesStore } from '../stores/favorites';
import { usePinsStore } from '../stores/pins';
import { useCategoriesStore, type Category } from '../stores/categories';
import { useDraftStore } from '../stores/drafts';
import { useFishTargetsStore } from '../stores/fishTargets';
import { useLocalFishKeysStore } from '../stores/localFishKeys';
import { useBufferNumbersStore } from '../stores/bufferNumbers';
import { useHighlightsStore } from '../stores/highlights';
import { useDccStore } from '../stores/dcc';
import { useConfigStore } from '../stores/config';
import { useAuthStore } from '../stores/auth';
import { useIgnoresStore } from '../stores/ignores';
import { useSettingsStore } from '../stores/settings';
import { useDesktopUiStore } from '../stores/desktopUi';
import { ownMetadataRefusal } from '../lib/commands/metadata';
import { SYSTEM_KEY } from '../lib/virtualBuffers';
import { closedNetworkRows } from '../utils/networkFold';
import { hidesMutedRow } from '../utils/mutedRows';
import { sameName } from '../utils/foldName';
import { socketSend } from '../services/socketBus';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';

interface BufferListProps {
  onOpenNetworkModal: (network?: Network) => void;
  onOpenJoinChannel: (networkId: number) => void;
  onOpenChannelList: (networkId: number) => void;
  onOpenChannelSettings?: (networkId: number, target: string) => void;
  onOpenSearch: () => void;
  onOpenUploads: () => void;
  onOpenHighlights: () => void;
  onOpenBookmarks: () => void;
  onSelectBuffer?: () => void;
}

type DragPayload =
  | { kind: 'network'; id: number }
  | { kind: 'category'; id: number }
  | { kind: 'cat-buf'; categoryId: number; bufferId: number }
  | { kind: 'favorite'; section: 'friends' | 'channels'; bufferId: number }
  | { kind: 'pin'; networkId: number; target: string };

function reorderArray<T>(list: readonly T[], fromIdx: number, toIdx: number): T[] {
  if (fromIdx < 0 || toIdx < 0 || fromIdx >= list.length || toIdx >= list.length || fromIdx === toIdx) {
    return [...list];
  }
  const next = [...list];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

export const BufferList: React.FC<BufferListProps> = ({
  onOpenNetworkModal,
  onOpenJoinChannel,
  onOpenChannelList,
  onOpenChannelSettings,
  onOpenSearch,
  onOpenUploads,
  onOpenHighlights,
  onOpenBookmarks,
  onSelectBuffer,
}) => {
  const navigate = useNavigate();
  const networks = useNetworksStore((s) => s.networks);
  const states = useNetworksStore((s) => s.states);
  const heldCollapsed = useNetworksStore((s) => s.heldCollapsed);
  void heldCollapsed;
  const activeKey = useNetworksStore((s) => s.activeKey);
  const buffers = useBuffersStore((s) => s.buffers);
  const favorites = useFavoritesStore((s) => s.entries);
  const pinsByNet = usePinsStore((s) => s.byNetwork);
  const categories = useCategoriesStore((s) => s.categories);
  const sectionCollapsed = useCategoriesStore((s) => s.sectionCollapsed);
  const fishByNet = useFishTargetsStore((s) => s.byNetwork);
  void fishByNet;
  const localFishEntries = useLocalFishKeysStore((s) => s.entries);
  void localFishEntries;
  const bufferNumberEntries = useBufferNumbersStore((s) => s.entries);
  void bufferNumberEntries;
  const drafts = useDraftStore((s) => s.drafts);
  const replies = useDraftStore((s) => s.replies);
  const highlightUnread = useHighlightsStore((s) => s.unread);
  const channelHighlights = useBuffersStore((s) => s.channelHighlights());
  const dccEnabled = useConfigStore((s) => s.features.dcc);
  const dccActiveCount = useDccStore((s) => s.activeCount());
  const isAdmin = useAuthStore((s) => s.isAdmin());
  useIgnoresStore((s) => s.global);
  useIgnoresStore((s) => s.byNetwork);
  const isMemberIgnored = useIgnoresStore((s) => s.isMemberIgnored);
  const showTyping = useSettingsStore(
    (s) => s.effective('chat.show_typing_notifications') !== false,
  );
  const hasAnyTyping = useMemo(
    () => Object.values(buffers).some((b) => Object.keys(b.typing || {}).length > 0),
    [buffers],
  );
  const [typingNow, setTypingNow] = useState(() => Date.now());
  useEffect(() => {
    if (!hasAnyTyping || !showTyping) return;
    setTypingNow(Date.now());
    const timer = setInterval(() => setTypingNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasAnyTyping, showTyping]);

  const [editMode, setEditMode] = useState(false);
  const [dragState, setDragState] = useState<DragPayload | null>(null);
  const [ctx, setCtx] = useState<{
    open: boolean;
    x: number;
    y: number;
    items: ContextMenuItem[];
  }>({ open: false, x: 0, y: 0, items: [] });

  const { friends, favChannels, favKeys, categorySections, excludeKeys } = useMemo(() => {
    const fKeys = new Set(favorites.map((e) => `${e.networkId}::${e.target.toLowerCase()}`));
    const secs = useFavoritesStore.getState().sections();
    const catSecs = useCategoriesStore.getState().sections();
    const catKeys = new Set(
      catSecs.flatMap((c) => c.buffers.map((b) => `${b.networkId}::${b.target.toLowerCase()}`)),
    );
    return {
      friends: secs.friends,
      favChannels: secs.channels,
      favKeys: fKeys,
      categorySections: catSecs,
      excludeKeys: new Set([...fKeys, ...catKeys]),
    };
  }, [favorites, categories, buffers]);
  void favKeys;

  const selectBuf = (networkId: number | null, target: string) => {
    useBuffersStore.getState().activate(networkId, target);
    onSelectBuffer?.();
  };

  const isRowMuted = (buf: Buffer) =>
    buf.networkId != null &&
    buf.kind === 'channel' &&
    useIgnoresStore.getState().isChannelUnreadMuted(buf.networkId, buf.target);

  const openCategoryMenuAt = (x: number, y: number, cat: Category) => {
    const catIdx = categories.findIndex((c) => c.id === cat.id);
    const moveCatBy = (delta: number) => {
      const nextIdx = catIdx + delta;
      if (catIdx < 0 || nextIdx < 0 || nextIdx >= categories.length) return;
      const reordered = reorderArray(
        categories.map((c) => c.id),
        catIdx,
        nextIdx,
      );
      useCategoriesStore.getState().reorder(reordered);
    };
    const items: ContextMenuItem[] = [
      {
        label: 'Rename Category…',
        onClick: () => useCategoriesStore.getState().openRename(cat.id),
      },
      ...(categories.length > 1
        ? [
            ...(catIdx > 0 ? [{ label: 'Move Category Up', onClick: () => moveCatBy(-1) }] : []),
            ...(catIdx >= 0 && catIdx < categories.length - 1
              ? [{ label: 'Move Category Down', onClick: () => moveCatBy(1) }]
              : []),
          ]
        : []),
      { divider: true },
      {
        label: 'Delete Category',
        danger: true,
        onClick: () => useCategoriesStore.getState().remove(cat.id),
      },
    ];
    setCtx({ open: true, x, y, items });
  };

  const openNetMenu = (e: React.MouseEvent, net: Network) => {
    e.preventDefault();
    const st = states[net.id]?.state;
    const connected = canDisconnect(st);
    const hideMuted = !!net.hide_muted;
    const items: ContextMenuItem[] = [
      {
        label: 'Join Channel…',
        disabled: st !== 'connected',
        onClick: () => onOpenJoinChannel(net.id),
      },
      {
        label: 'Channel List (/LIST)',
        disabled: st !== 'connected',
        onClick: () => onOpenChannelList(net.id),
      },
      { divider: true },
      connected
        ? {
            label: 'Disconnect',
            onClick: () => void useNetworksStore.getState().disconnect(net.id),
          }
        : {
            label: 'Connect',
            onClick: () => void useNetworksStore.getState().connect(net.id),
          },
      {
        label: 'Reconnect',
        onClick: () => void useNetworksStore.getState().reconnect(net.id),
      },
      { divider: true },
      {
        label: 'Hide Muted Channels',
        checked: hideMuted,
        onClick: () => useNetworksStore.getState().setHideMuted(net.id, !hideMuted),
      },
      ...(st === 'connected'
        ? isNetworkOper(states[net.id])
          ? [
              { divider: true },
              {
                label: 'Oper Control Center…',
                onClick: () => useOperStore.getState().openModal({ tab: 'bans', networkId: net.id }),
              },
              {
                label: 'Oper: Broadcast / DEFCON…',
                onClick: () =>
                  useOperStore.getState().openModal({ tab: 'broadcast', networkId: net.id }),
              },
              {
                label: 'Oper: Server & Routing…',
                onClick: () =>
                  useOperStore.getState().openModal({ tab: 'server', networkId: net.id }),
              },
              {
                label: 'Drop Oper (-o)',
                danger: true,
                onClick: () => {
                  const ownNick = states[net.id]?.nick || net.nick;
                  if (ownNick) void executeOperRaw(net.id, `MODE ${ownNick} -o`, 'Dropped IRC Operator (-o)');
                },
              },
            ]
          : [
              { divider: true },
              {
                label: 'Oper Login (/oper)…',
                onClick: () => useOperStore.getState().openModal({ tab: 'auth', networkId: net.id }),
              },
            ]
        : []),
      { divider: true },
      ...(networks.length > 1
        ? (() => {
            const idx = networks.findIndex((n) => n.id === net.id);
            const moveBy = (delta: number) => {
              const nextIdx = idx + delta;
              if (idx < 0 || nextIdx < 0 || nextIdx >= networks.length) return;
              const ids = networks.map((n) => n.id);
              const [moved] = ids.splice(idx, 1);
              ids.splice(nextIdx, 0, moved);
              void useNetworksStore.getState().reorder(ids);
            };
            return [
              ...(idx > 0 ? [{ label: 'Move Network Up', onClick: () => moveBy(-1) }] : []),
              ...(idx >= 0 && idx < networks.length - 1
                ? [{ label: 'Move Network Down', onClick: () => moveBy(1) }]
                : []),
            ];
          })()
        : []),
      {
        label: 'Edit IRCv3 Profile…',
        disabled: Boolean(ownMetadataRefusal(states[net.id])),
        onClick: () => useDesktopUiStore.getState().openProfileEditor(net.id),
      },
      {
        label: 'Edit Network…',
        onClick: () => onOpenNetworkModal(net),
      },
      {
        label: 'Delete Network',
        danger: true,
        onClick: () => {
          if (window.confirm(`Delete network "${net.name}"?`)) {
            void useNetworksStore.getState().remove(net.id);
          }
        },
      },
    ];
    setCtx({ open: true, x: e.clientX, y: e.clientY, items });
  };

  const openBufMenu = (e: React.MouseEvent, buf: Buffer) => {
    e.preventDefault();
    if (buf.networkId == null) return;
    const nid = buf.networkId;
    const isFav = useFavoritesStore.getState().isFavorite(nid, buf.target);
    const isPin = usePinsStore.getState().isPinned(nid, buf.target);
    const items: ContextMenuItem[] = [];

    if (buf.kind === 'channel') {
      if (buf.joined) {
        items.push({
          label: 'Part Channel',
          onClick: () => socketSend({ type: 'part', networkId: nid, channel: buf.target }),
        });
      } else {
        items.push({
          label: 'Join Channel',
          onClick: () => useBuffersStore.getState().joinOrActivate(nid, buf.target),
        });
      }
      if (onOpenChannelSettings) {
        items.push({
          label: 'Channel Settings…',
          onClick: () => onOpenChannelSettings(nid, buf.target),
        });
      }
    }

    if (buf.kind === 'channel' || buf.kind === 'dm') {
      items.push(
        isFav
          ? {
              label: 'Unfavorite',
              onClick: () => useFavoritesStore.getState().unfavorite(nid, buf.target),
            }
          : {
              label: 'Favorite',
              onClick: () => useFavoritesStore.getState().favorite(nid, buf.target),
            },
      );
      items.push(
        isPin
          ? {
              label: 'Unpin',
              onClick: () => usePinsStore.getState().unpin(nid, buf.target),
            }
          : {
              label: 'Pin to top',
              onClick: () => usePinsStore.getState().pin(nid, buf.target),
            },
      );
      items.push({
        label: 'Blowfish Encryption…',
        onClick: () => useDesktopUiStore.getState().openFishModal(nid, buf.target),
      });

      const inCategory = useCategoriesStore.getState().categoryOf(nid, buf.target);
      const categoryChildren: ContextMenuItem[] = categories.map((cat) => {
        const here = inCategory?.id === cat.id;
        return {
          label: cat.name,
          checked: here,
          disabled: here,
          onClick: () => useCategoriesStore.getState().place(nid, buf.target, cat.id),
        };
      });
      if (categoryChildren.length > 0) categoryChildren.push({ divider: true });
      categoryChildren.push({
        label: 'New Category…',
        onClick: () => useCategoriesStore.getState().openCreate({ networkId: nid, target: buf.target }),
      });
      if (inCategory) {
        categoryChildren.push({
          label: `Remove from ${inCategory.name}`,
          onClick: () => useCategoriesStore.getState().place(nid, buf.target, null),
        });
      }
      items.push({ divider: true }, { label: 'Category', children: categoryChildren });
    }

    if (buf.kind === 'server') {
      const net = networks.find((n) => n.id === nid);
      if (net) {
        items.push({
          label: 'Hide Muted Channels',
          checked: !!net.hide_muted,
          onClick: () => useNetworksStore.getState().setHideMuted(nid, !net.hide_muted),
        });
      }
    }

    if (buf.kind === 'channel' && isNetworkOper(states[nid])) {
      items.push(
        { divider: true },
        {
          label: 'Oper: Force Mode (SAMODE)…',
          onClick: () =>
            useOperStore.getState().openModal({
              tab: 'users',
              networkId: nid,
              userAction: 'SAMODE',
              targetChannel: buf.target,
            }),
        },
        {
          label: 'Oper: Force Join User…',
          onClick: () =>
            useOperStore.getState().openModal({
              tab: 'users',
              networkId: nid,
              userAction: 'SAJOIN',
              targetChannel: buf.target,
            }),
        },
        {
          label: `Oper: CHANKILL ${buf.target}…`,
          danger: true,
          onClick: () =>
            useOperStore.getState().openModal({
              tab: 'services',
              networkId: nid,
              serviceName: 'OperServ',
              serviceCmd: `CHANKILL ${buf.target} `,
            }),
        },
      );
    }

    items.push(
      { divider: true },
      {
        label: 'Clear Buffer (/clear)',
        onClick: () => useBuffersStore.getState().clearBuffer(nid, buf.target),
      },
    );

    if (buf.kind !== 'server') {
      items.push({
        label: 'Close Buffer',
        danger: true,
        onClick: () =>
          socketSend({
            type: 'close-buffer',
            bufferId: buf.id,
            networkId: nid,
            target: buf.target,
          }),
      });
    }

    setCtx({ open: true, x: e.clientX, y: e.clientY, items });
  };

  const renderBufferRow = (
    buf: Buffer,
    options?: {
      labelOverride?: string;
      showNetTag?: string;
      drag?: DragPayload;
      onDropOn?: (source: DragPayload) => void;
      onMoveUp?: () => void;
      onMoveDown?: () => void;
    },
  ) => {
    const labelOverride = options?.labelOverride;
    const resolvedLabel =
      labelOverride ||
      (buf.kind === 'server'
        ? networks.find((n) => n.id === buf.networkId)?.name || buf.target
        : buf.kind === 'system'
          ? 'System Console'
          : buf.target);
    const showNetTag = options?.showNetTag;
    const k = bufferKey(buf.networkId, buf.target);
    const isActive = activeKey === k;
    const hasDraft = !!(drafts[k] || replies[k]);
    const isPinned =
      buf.networkId != null &&
      (pinsByNet[buf.networkId] || []).some((p) => sameName(buf.networkId, p, buf.target));
    const hasServerFish =
      buf.networkId != null && useFishTargetsStore.getState().hasKey(buf.networkId, buf.target);
    const localFish =
      buf.networkId != null ? useLocalFishKeysStore.getState().getKey(buf.networkId, buf.target) : null;
    const hasFish = hasServerFish || !!localFish;
    const bufNumber =
      buf.id != null ? useBufferNumbersStore.getState().numberOf(buf.id) : null;
    const muted = isRowMuted(buf);
    const netOffline =
      buf.networkId != null &&
      states[buf.networkId]?.state !== undefined &&
      states[buf.networkId]?.state !== 'connected';
    const inactiveChannel = buf.kind === 'channel' && !buf.joined;
    const rowColor = isActive
      ? 'var(--buffer-accent, var(--fg))'
      : buf.highlighted > 0
        ? 'var(--buffer-highlight)'
        : buf.unread > 0 && !muted
          ? 'var(--buffer-unread)'
          : muted
            ? 'var(--buffer-muted, var(--fg-muted))'
            : inactiveChannel || netOffline
              ? 'var(--buffer-offline, var(--fg-muted))'
              : 'var(--buffer-name, var(--fg))';

    return (
      <div
        key={`${showNetTag || 'net'}:${k}`}
        draggable={editMode && !!options?.drag}
        onDragStart={(e) => {
          if (!editMode || !options?.drag) return;
          e.stopPropagation();
          setDragState(options.drag);
        }}
        onDragOver={(e) => {
          if (!editMode || !dragState || !options?.onDropOn) return;
          e.preventDefault();
          e.stopPropagation();
        }}
        onDrop={(e) => {
          if (!editMode || !dragState || !options?.onDropOn) return;
          e.preventDefault();
          e.stopPropagation();
          options.onDropOn(dragState);
          setDragState(null);
        }}
        onDragEnd={() => setDragState(null)}
        onClick={() => selectBuf(buf.networkId, buf.target)}
        onContextMenu={(e) => openBufMenu(e, buf)}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          padding: '5px 8px',
          borderRadius: '5px',
          cursor: 'pointer',
          background: isActive ? 'var(--buffer-selected-bg, var(--alt-bg))' : 'transparent',
          color: rowColor,
          fontWeight: buf.unread > 0 && !muted ? 600 : 400,
          fontSize: '0.9em',
        }}
      >
        {editMode && options?.drag && (
          <GripVertical
            size={12}
            aria-hidden="true"
            style={{ color: 'var(--fg-muted)', flexShrink: 0, cursor: 'grab' }}
          />
        )}
        <span style={{ color: 'var(--fg-muted)', display: 'flex', flexShrink: 0 }}>
          {buf.kind === 'channel' ? (
            <Hash size={14} />
          ) : buf.kind === 'server' ? (
            <Server size={14} />
          ) : buf.kind === 'system' ? (
            <Terminal size={14} />
          ) : (
            <MessageSquare size={14} />
          )}
        </span>
        <span
          style={{
            flex: 1,
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            opacity: inactiveChannel ? 0.6 : 1,
          }}
        >
          {resolvedLabel}
          {showNetTag && (
            <span style={{ color: 'var(--fg-muted)', fontSize: '0.8em', marginLeft: '4px' }}>
              ({showNetTag})
            </span>
          )}
        </span>
        {bufNumber != null && (
          <span
            title={`Buffer #${bufNumber} (/go ${bufNumber})`}
            style={{
              fontSize: '10px',
              opacity: 0.65,
              fontFamily: 'var(--font-mono, monospace)',
              flexShrink: 0,
            }}
          >
            {bufNumber}
          </span>
        )}
        {isPinned && <Pin size={11} style={{ color: 'var(--fg-muted)', flexShrink: 0 }} />}
        {hasFish && (
          <span
            title={
              hasServerFish
                ? 'Encrypted with Server FiSH key'
                : `Encrypted with Local Blowfish (${localFish?.mode.toUpperCase()})`
            }
            style={{ display: 'flex', flexShrink: 0 }}
          >
            <Lock size={11} style={{ color: 'var(--good)' }} aria-label="Encrypted with FiSH" />
          </span>
        )}
        {hasDraft && <Pencil size={11} style={{ color: 'var(--accent)', flexShrink: 0 }} />}
        {(() => {
          if (!showTyping || buf.networkId === null || buf.target.startsWith(':')) return null;
          const netId = buf.networkId;
          const ownNick = states[netId]?.nick;
          const entries = Object.entries(buf.typing || {}).filter(
            ([nick, info]) =>
              info &&
              info.expiresAt > typingNow &&
              (!ownNick || nick.toLowerCase() !== ownNick.toLowerCase()) &&
              !isMemberIgnored(netId, buf.target, {
                nick,
                userhost: info.userhost ?? null,
              }),
          );
          if (entries.length === 0) return null;
          const active = entries.some(([, info]) => info.state === 'active');
          const names = entries.map(([nick]) => nick).join(', ');
          return (
            <span
              className="typing-dots"
              data-testid="buffer-typing-dots"
              title={active ? `${names} typing…` : `${names} entered text`}
              aria-label={active ? `${names} typing` : `${names} entered text`}
              style={{
                flexShrink: 0,
                color: active ? 'var(--accent)' : 'var(--fg-muted)',
              }}
            >
              <span className={`typing-dot${active ? ' typing-dot-active' : ''}`} />
              <span className={`typing-dot${active ? ' typing-dot-active' : ''}`} />
              <span className={`typing-dot${active ? ' typing-dot-active' : ''}`} />
            </span>
          );
        })()}
        {editMode && (options?.onMoveUp || options?.onMoveDown) && (
          <span
            style={{ display: 'inline-flex', gap: '2px', flexShrink: 0 }}
            onClick={(e) => e.stopPropagation()}
          >
            {options.onMoveUp && (
              <button
                type="button"
                className="icon-btn"
                title="Move up"
                onClick={options.onMoveUp}
                style={{ padding: '1px' }}
              >
                <ArrowUp size={11} />
              </button>
            )}
            {options.onMoveDown && (
              <button
                type="button"
                className="icon-btn"
                title="Move down"
                onClick={options.onMoveDown}
                style={{ padding: '1px' }}
              >
                <ArrowDown size={11} />
              </button>
            )}
          </span>
        )}
        {buf.highlighted > 0 ? (
          <span
            style={{
              background: 'var(--buffer-highlight)',
              color: '#000',
              borderRadius: '10px',
              padding: '0 6px',
              fontSize: '0.75em',
              fontWeight: 700,
            }}
          >
            {buf.highlighted}
          </span>
        ) : buf.unread > 0 && !muted ? (
          <span
            style={{
              background: 'var(--alt-bg)',
              color: 'var(--buffer-unread)',
              border: '1px solid var(--buffer-border, var(--border))',
              borderRadius: '10px',
              padding: '0 6px',
              fontSize: '0.75em',
            }}
          >
            {buf.unread}
          </span>
        ) : null}
      </div>
    );
  };

  const sysBuf = buffers[SYSTEM_KEY];
  const hasChannelHighlights = channelHighlights > 0;
  const bellAlert = hasChannelHighlights || highlightUnread > 0;

  return (
    <div
      className={`buffer-list ${editMode ? 'editing' : ''}`}
      style={{
        width: '100%',
        flex: 1,
        minHeight: 0,
        height: '100%',
        background: 'var(--buffer-bg, var(--bg-soft))',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      {/* Top toolbar */}
      <div
        style={{
          padding: '8px',
          borderBottom: '1px solid var(--buffer-border, var(--border))',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          rowGap: '4px',
          columnGap: '4px',
        }}
      >
        <strong style={{ fontSize: '1em', letterSpacing: '0.02em', flexShrink: 0, color: 'var(--buffer-header, var(--fg))' }}>
          Lurker
        </strong>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: '2px',
            minWidth: 0,
          }}
        >
          <button type="button" title="Search (Ctrl+F)" onClick={onOpenSearch} className="icon-btn">
            <Search size={15} />
          </button>
          <button type="button" title="Uploads" onClick={onOpenUploads} className="icon-btn">
            <FolderUp size={15} />
          </button>
          <button
            type="button"
            data-testid="activity-bell-btn"
            title={
              hasChannelHighlights
                ? `Activity — ${channelHighlights} highlight${channelHighlights === 1 ? '' : 's'}`
                : 'Highlights & Activity'
            }
            onClick={onOpenHighlights}
            className="icon-btn"
            style={{
              position: 'relative',
              color: hasChannelHighlights ? 'var(--buffer-highlight)' : undefined,
            }}
          >
            <Bell size={15} />
            {bellAlert && (
              <span
                style={{
                  position: 'absolute',
                  top: '2px',
                  right: '2px',
                  width: '7px',
                  height: '7px',
                  borderRadius: '50%',
                  background: hasChannelHighlights ? 'var(--buffer-highlight)' : 'var(--accent)',
                }}
              />
            )}
          </button>
          <button type="button" title="Bookmarks" onClick={onOpenBookmarks} className="icon-btn">
            <Bookmark size={15} />
          </button>
          <button
            type="button"
            title={editMode ? 'Done reordering' : 'Edit sidebar layout'}
            aria-label={editMode ? 'Done reordering' : 'Edit sidebar layout'}
            onClick={() => setEditMode((v) => !v)}
            className="icon-btn"
            style={{ color: editMode ? 'var(--accent)' : undefined }}
          >
            <ArrowUpDown size={15} />
          </button>
          <button
            type="button"
            title="New Category"
            aria-label="New Category"
            onClick={() => useCategoriesStore.getState().openCreate(null)}
            className="icon-btn"
          >
            <FolderPlus size={15} />
          </button>
          {dccEnabled && (
            <button
              type="button"
              title="DCC Transfers & Files"
              onClick={() => useDccStore.getState().openModal('transfers')}
              className="icon-btn"
              style={{ position: 'relative' }}
            >
              <Download size={15} />
              {dccActiveCount > 0 && (
                <span
                  style={{
                    position: 'absolute',
                    top: '2px',
                    right: '2px',
                    width: '7px',
                    height: '7px',
                    borderRadius: '50%',
                    background: 'var(--good)',
                  }}
                />
              )}
            </button>
          )}
          <button type="button" title="Settings" onClick={() => navigate('/settings')} className="icon-btn">
            <Settings size={15} />
          </button>
          {isAdmin && (
            <button type="button" title="Admin" onClick={() => navigate('/admin')} className="icon-btn">
              <Shield size={15} />
            </button>
          )}
        </div>
      </div>

      {editMode && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '5px 8px',
            borderBottom: '1px solid var(--buffer-border, var(--border))',
            fontSize: '0.75em',
            color: 'var(--fg-muted)',
          }}
        >
          <span>Drag or use arrows to reorder</span>
          <button
            type="button"
            onClick={() => setEditMode(false)}
            style={{
              background: 'var(--accent)',
              color: '#fff',
              border: 'none',
              borderRadius: '4px',
              padding: '2px 8px',
              fontSize: '0.95em',
              cursor: 'pointer',
            }}
          >
            Done
          </button>
        </div>
      )}

      {/* Scrollable buffer tree */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '8px 6px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {sysBuf && renderBufferRow(sysBuf, { labelOverride: 'System Console' })}

        {friends.length > 0 && (() => {
          const folded = sectionCollapsed.friends;
          const allFriends = friends
            .map((f) => ({
              entry: f,
              buf: buffers[bufferKey(f.networkId, f.target)],
            }))
            .filter((x): x is { entry: (typeof friends)[number]; buf: Buffer } => !!x.buf);
          const visibleFriends = folded
            ? closedNetworkRows(
                allFriends.map((x) => x.buf),
                {
                  isUnread: (b) => b.unread > 0 && !isRowMuted(b),
                  isActive: (b) => activeKey === bufferKey(b.networkId, b.target),
                },
              )
            : allFriends.map((x) => x.buf);
          const reorderFavs = (fromId: number, toId: number) => {
            const fullIds = favorites.map((e) => e.bufferId);
            const fromIdx = fullIds.indexOf(fromId);
            const toIdx = fullIds.indexOf(toId);
            if (fromIdx === -1 || toIdx === -1) return;
            useFavoritesStore.getState().reorder(reorderArray(fullIds, fromIdx, toIdx));
          };
          return (
            <div>
              <div
                onClick={() => useCategoriesStore.getState().setSectionCollapsed('friends', !folded)}
                style={{
                  fontSize: '0.72em',
                  fontWeight: 700,
                  color: 'var(--buffer-header, var(--fg-muted))',
                  padding: '2px 8px',
                  textTransform: 'uppercase',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  cursor: 'pointer',
                }}
              >
                {folded ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                <span>Friends</span>
              </div>
              {visibleFriends.map((b, i) => {
                const netName = networks.find((n) => n.id === b.networkId)?.name;
                return renderBufferRow(b, {
                  showNetTag: netName,
                  drag: b.id != null ? { kind: 'favorite', section: 'friends', bufferId: b.id } : undefined,
                  onDropOn: (src) => {
                    if (src.kind === 'favorite' && b.id != null) reorderFavs(src.bufferId, b.id);
                  },
                  onMoveUp:
                    i > 0 && b.id != null && visibleFriends[i - 1].id != null
                      ? () => reorderFavs(b.id!, visibleFriends[i - 1].id!)
                      : undefined,
                  onMoveDown:
                    i < visibleFriends.length - 1 && b.id != null && visibleFriends[i + 1].id != null
                      ? () => reorderFavs(b.id!, visibleFriends[i + 1].id!)
                      : undefined,
                });
              })}
            </div>
          );
        })()}

        {favChannels.length > 0 && (() => {
          const folded = sectionCollapsed.favorites;
          const allFavs = favChannels
            .map((c) => buffers[bufferKey(c.networkId, c.target)])
            .filter((b): b is Buffer => !!b);
          const visibleFavs = folded
            ? closedNetworkRows(allFavs, {
                isUnread: (b) => b.unread > 0 && !isRowMuted(b),
                isActive: (b) => activeKey === bufferKey(b.networkId, b.target),
              })
            : allFavs;
          const reorderFavs = (fromId: number, toId: number) => {
            const fullIds = favorites.map((e) => e.bufferId);
            const fromIdx = fullIds.indexOf(fromId);
            const toIdx = fullIds.indexOf(toId);
            if (fromIdx === -1 || toIdx === -1) return;
            useFavoritesStore.getState().reorder(reorderArray(fullIds, fromIdx, toIdx));
          };
          return (
            <div>
              <div
                onClick={() => useCategoriesStore.getState().setSectionCollapsed('favorites', !folded)}
                style={{
                  fontSize: '0.72em',
                  fontWeight: 700,
                  color: 'var(--buffer-header, var(--fg-muted))',
                  padding: '2px 8px',
                  textTransform: 'uppercase',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  cursor: 'pointer',
                }}
              >
                {folded ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                <Star size={10} /> Favorites
              </div>
              {visibleFavs.map((b, i) => {
                const netName = networks.find((n) => n.id === b.networkId)?.name;
                return renderBufferRow(b, {
                  showNetTag: netName,
                  drag: b.id != null ? { kind: 'favorite', section: 'channels', bufferId: b.id } : undefined,
                  onDropOn: (src) => {
                    if (src.kind === 'favorite' && b.id != null) reorderFavs(src.bufferId, b.id);
                  },
                  onMoveUp:
                    i > 0 && b.id != null && visibleFavs[i - 1].id != null
                      ? () => reorderFavs(b.id!, visibleFavs[i - 1].id!)
                      : undefined,
                  onMoveDown:
                    i < visibleFavs.length - 1 && b.id != null && visibleFavs[i + 1].id != null
                      ? () => reorderFavs(b.id!, visibleFavs[i + 1].id!)
                      : undefined,
                });
              })}
            </div>
          );
        })()}

        {categorySections.map((cat, catIdx) => {
          const resolvedBufs = cat.buffers
            .map((e) => buffers[bufferKey(e.networkId, e.target)])
            .filter((b): b is Buffer => !!b);
          const visibleCatBufs = cat.collapsed
            ? closedNetworkRows(resolvedBufs, {
                isUnread: (b) => b.unread > 0 && !isRowMuted(b),
                isActive: (b) => activeKey === bufferKey(b.networkId, b.target),
              })
            : resolvedBufs;
          const reorderCatBufs = (fromId: number, toId: number) => {
            const fullIds = cat.buffers.map((b) => b.bufferId);
            const fromIdx = fullIds.indexOf(fromId);
            const toIdx = fullIds.indexOf(toId);
            if (fromIdx === -1 || toIdx === -1) return;
            useCategoriesStore.getState().reorderBuffers(cat.id, reorderArray(fullIds, fromIdx, toIdx));
          };

          return (
            <div
              key={`cat:${cat.id}`}
              className="net category"
              draggable={editMode}
              onDragStart={(e) => {
                if (!editMode) return;
                e.stopPropagation();
                setDragState({ kind: 'category', id: cat.id });
              }}
              onDragOver={(e) => {
                if (editMode && dragState?.kind === 'category') e.preventDefault();
              }}
              onDrop={(e) => {
                if (!editMode || dragState?.kind !== 'category') return;
                e.preventDefault();
                const ids = categories.map((c) => c.id);
                const fromIdx = ids.indexOf(dragState.id);
                if (fromIdx !== -1 && fromIdx !== catIdx) {
                  useCategoriesStore.getState().reorder(reorderArray(ids, fromIdx, catIdx));
                }
                setDragState(null);
              }}
              onDragEnd={() => setDragState(null)}
            >
              <div
                className="net-head category-head"
                onClick={() => useCategoriesStore.getState().setCollapsed(cat.id, !cat.collapsed)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  openCategoryMenuAt(e.clientX, e.clientY, cat);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '4px 6px',
                  cursor: 'pointer',
                  fontSize: '0.82em',
                  fontWeight: 700,
                  color: 'var(--buffer-header, var(--fg-muted))',
                }}
              >
                {editMode && <GripVertical size={12} style={{ color: 'var(--fg-muted)', flexShrink: 0 }} />}
                {cat.collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                <Folder size={13} style={{ flexShrink: 0 }} />
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--buffer-header, var(--fg))' }}>
                  {cat.name}
                </span>
                <button
                  type="button"
                  title="Category menu"
                  aria-label={`Category options for ${cat.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    openCategoryMenuAt(rect.left, rect.bottom + 2, cat);
                  }}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--fg-muted)',
                    cursor: 'pointer',
                    padding: '2px',
                    display: 'flex',
                  }}
                >
                  <MoreVertical size={13} />
                </button>
              </div>
              <div style={{ paddingLeft: '8px', display: 'flex', flexDirection: 'column', gap: '1px' }}>
                {visibleCatBufs.map((b, i) => {
                  const netName = networks.find((n) => n.id === b.networkId)?.name;
                  return renderBufferRow(b, {
                    showNetTag: netName,
                    drag: b.id != null ? { kind: 'cat-buf', categoryId: cat.id, bufferId: b.id } : undefined,
                    onDropOn: (src) => {
                      if (src.kind === 'cat-buf' && src.categoryId === cat.id && b.id != null) {
                        reorderCatBufs(src.bufferId, b.id);
                      }
                    },
                    onMoveUp:
                      i > 0 && b.id != null && visibleCatBufs[i - 1].id != null
                        ? () => reorderCatBufs(b.id!, visibleCatBufs[i - 1].id!)
                        : undefined,
                    onMoveDown:
                      i < visibleCatBufs.length - 1 && b.id != null && visibleCatBufs[i + 1].id != null
                        ? () => reorderCatBufs(b.id!, visibleCatBufs[i + 1].id!)
                        : undefined,
                  });
                })}
              </div>
            </div>
          );
        })}

        {networks.map((net, netIdx) => {
          const st = states[net.id]?.state;
          const folded = useNetworksStore.getState().isFolded(net.id);
          const hideMuted = !!net.hide_muted;
          const netBufs = Object.values(buffers).filter((b) => b.networkId === net.id);
          const pinned = pinsByNet[net.id] || [];

          const serverBuf = netBufs.find((b) => b.kind === 'server');
          const unExcludedBufs = netBufs.filter(
            (b) => b.kind !== 'server' && !excludeKeys.has(`${net.id}::${b.target.toLowerCase()}`),
          );
          const pinnedBufs: Buffer[] = [];
          const pinnedTargetsLower = new Set<string>();
          for (const pinTarget of pinned) {
            const match = unExcludedBufs.find((b) => sameName(net.id, b.target, pinTarget));
            if (match) {
              pinnedBufs.push(match);
              pinnedTargetsLower.add(match.target.toLowerCase());
            }
          }
          const unpinnedBufs = unExcludedBufs
            .filter((b) => !pinnedTargetsLower.has(b.target.toLowerCase()))
            .filter((b) => {
              const active = activeKey === bufferKey(b.networkId, b.target);
              return !hidesMutedRow({
                hideMuted,
                muted: isRowMuted(b),
                highlighted: b.highlighted,
                active,
                kept: false,
              });
            })
            .sort((a, b) => {
              if (a.kind !== b.kind) return a.kind === 'channel' ? -1 : 1;
              return a.target.toLowerCase().localeCompare(b.target.toLowerCase());
            });

          const openRows = [...pinnedBufs, ...unpinnedBufs];
          const shownNetBufs = folded
            ? closedNetworkRows(openRows, {
                isUnread: (b) => b.unread > 0 && !isRowMuted(b),
                isActive: (b) => activeKey === bufferKey(b.networkId, b.target),
              })
            : openRows;

          const reorderPin = (fromTarget: string, toTarget: string) => {
            const fromIdx = pinned.findIndex((p) => sameName(net.id, p, fromTarget));
            const toIdx = pinned.findIndex((p) => sameName(net.id, p, toTarget));
            if (fromIdx === -1 || toIdx === -1) return;
            usePinsStore.getState().reorder(net.id, reorderArray(pinned, fromIdx, toIdx));
          };

          return (
            <div
              key={net.id}
              draggable={editMode}
              onDragStart={(e) => {
                if (!editMode) return;
                e.stopPropagation();
                setDragState({ kind: 'network', id: net.id });
              }}
              onDragOver={(e) => {
                if (editMode && dragState?.kind === 'network') e.preventDefault();
              }}
              onDrop={(e) => {
                if (!editMode || dragState?.kind !== 'network') return;
                e.preventDefault();
                const ids = networks.map((n) => n.id);
                const fromIdx = ids.indexOf(dragState.id);
                if (fromIdx !== -1 && fromIdx !== netIdx) {
                  void useNetworksStore.getState().reorder(reorderArray(ids, fromIdx, netIdx));
                }
                setDragState(null);
              }}
              onDragEnd={() => setDragState(null)}
            >
              <div
                onClick={() => useNetworksStore.getState().setCollapsed(net.id, !folded)}
                onContextMenu={(e) => openNetMenu(e, net)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '4px 6px',
                  cursor: 'pointer',
                  fontSize: '0.82em',
                  fontWeight: 700,
                  color: 'var(--buffer-header, var(--fg-muted))',
                }}
              >
                {editMode && <GripVertical size={12} style={{ color: 'var(--fg-muted)', flexShrink: 0 }} />}
                {folded ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                <span
                  style={{
                    width: '7px',
                    height: '7px',
                    borderRadius: '50%',
                    background:
                      st === 'connected'
                        ? 'var(--buffer-connected, var(--good))'
                        : st === 'connecting' || st === 'reconnecting'
                          ? 'var(--buffer-connecting, var(--warn))'
                          : 'var(--buffer-disconnected, var(--bad))',
                    flexShrink: 0,
                  }}
                />
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--buffer-header, var(--fg))' }}>
                  {net.name}
                </span>
                {folded && serverBuf && serverBuf.highlighted > 0 ? (
                  <button
                    type="button"
                    title={`Open ${net.name} server buffer`}
                    onClick={(e) => {
                      e.stopPropagation();
                      selectBuf(net.id, serverBuf.target);
                    }}
                    style={{
                      background: 'var(--buffer-highlight)',
                      color: '#000',
                      border: 'none',
                      borderRadius: '10px',
                      padding: '0 6px',
                      fontSize: '0.75em',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {serverBuf.highlighted}
                  </button>
                ) : folded && serverBuf && serverBuf.unread > 0 ? (
                  <button
                    type="button"
                    title={`Open ${net.name} server buffer`}
                    onClick={(e) => {
                      e.stopPropagation();
                      selectBuf(net.id, serverBuf.target);
                    }}
                    style={{
                      background: 'var(--alt-bg)',
                      color: 'var(--buffer-unread)',
                      border: '1px solid var(--buffer-border, var(--border))',
                      borderRadius: '10px',
                      padding: '0 6px',
                      fontSize: '0.75em',
                      cursor: 'pointer',
                    }}
                  >
                    {serverBuf.unread}
                  </button>
                ) : null}
                <button
                  type="button"
                  title="Join channel"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenJoinChannel(net.id);
                  }}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--fg-muted)',
                    cursor: 'pointer',
                    padding: '2px',
                    display: 'flex',
                  }}
                >
                  <Plus size={13} />
                </button>
              </div>
              <div style={{ paddingLeft: '8px', display: 'flex', flexDirection: 'column', gap: '1px' }}>
                {!folded && serverBuf && renderBufferRow(serverBuf, { labelOverride: net.name })}
                {shownNetBufs.map((b, i) => {
                  const isPinRow = !folded && i < pinnedBufs.length;
                  return renderBufferRow(b, {
                    drag: isPinRow ? { kind: 'pin', networkId: net.id, target: b.target } : undefined,
                    onDropOn: isPinRow
                      ? (src) => {
                          if (src.kind === 'pin' && src.networkId === net.id) {
                            reorderPin(src.target, b.target);
                          }
                        }
                      : undefined,
                    onMoveUp:
                      isPinRow && i > 0
                        ? () => reorderPin(b.target, pinnedBufs[i - 1].target)
                        : undefined,
                    onMoveDown:
                      isPinRow && i < pinnedBufs.length - 1
                        ? () => reorderPin(b.target, pinnedBufs[i + 1].target)
                        : undefined,
                  });
                })}
              </div>
            </div>
          );
        })}

        <button
          type="button"
          onClick={() => onOpenNetworkModal()}
          style={{
            margin: '6px',
            padding: '7px 10px',
            borderRadius: '5px',
            border: '1px dashed var(--buffer-border, var(--border))',
            background: 'transparent',
            color: 'var(--fg-muted)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '6px',
            fontSize: '0.85em',
          }}
        >
          <Plus size={14} /> Add Network
        </button>
      </div>

      <ContextMenu
        open={ctx.open}
        x={ctx.x}
        y={ctx.y}
        items={ctx.items}
        onClose={() => setCtx((c) => ({ ...c, open: false }))}
      />
    </div>
  );
};
