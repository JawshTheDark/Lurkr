// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bookmark,
  ChevronDown,
  ChevronRight,
  Copy,
  Lock,
  Reply,
  SmilePlus,
  Trash2,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import { useBuffersStore, historyCountBy, type Buffer, type BufferMessage } from '../stores/buffers';
import { useNetworksStore, tagSupport } from '../stores/networks';
import { useNickMetadataStore } from '../stores/nickMetadata';
import { useSettingsStore } from '../stores/settings';
import { useIgnoresStore } from '../stores/ignores';
import { useReactionsStore } from '../stores/reactions';
import { useRedactionsStore } from '../stores/redactions';
import { useBookmarksStore } from '../stores/bookmarks';
import { useRepliesStore } from '../stores/replies';
import { useExpandedRunsStore, runKeys } from '../stores/expandedRuns';
import { useUploadsStore } from '../stores/uploads';
import { useAuthStore } from '../stores/auth';
import { useRelayBotsStore } from '../stores/relayBots';
import { useWhoisStore } from '../stores/whois';
import { useDesktopUiStore } from '../stores/desktopUi';
import { useScrollStateStore } from '../stores/scrollState';
import { useFishTargetsStore } from '../stores/fishTargets';
import { useLocalFishKeysStore } from '../stores/localFishKeys';
import { socketSend } from '../services/socketBus';
import { formatTimestamp, formatDate } from '../utils/timestamp';
import { userDate, userHour12 } from '../utils/userClock';
import {
  consolidateRows,
  limitPhrase,
  modePhrase,
  type ConsolidationGroup,
  type ConsolidationRow,
} from '../utils/consolidate';
import { copyTextToClipboard } from '../utils/clipboard';
import { openExternalUrl } from '../lib/externalUrl';
import { resolveThemedNickColor } from '../lib/nickTheme';
import { theirTimeTitle } from '../utils/timeZone';
import { buildIgnoreSubmenuItem } from '../lib/ignoreMenu';
import { jumpToMessage } from '../lib/jumpToMessage';
import { setReaderPlace } from '../lib/readerPlace';
import { setUnreadDividerShown } from '../lib/unreadDivider';
import { fishBody } from '../lib/fish/codec';
import { replyExcerpt, stripReplyAddress } from '../utils/replyText';
import { isChannelTarget } from '../shared/channels';
import { currentLayoutValue } from '../shared/settingsRenames';
import { describeMode } from '../shared/modeNarration';
import { redactionLabel } from '../shared/redaction';
import { eventMark, messageLogLine } from '../shared/logLine';
import { LinkedText } from './LinkedText';
import { MessageAttachments } from './MessageAttachments';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';

interface MessageListProps {
  buffer: Buffer;
  onOpenReactionPicker: (msg: BufferMessage) => void;
}

const NOISE_TYPES = new Set(['join', 'part', 'quit', 'nick', 'mode', 'chghost']);
const JUMP_SCROLL_RETRY_FRAMES = 60;
const JUMP_SCROLL_HOLD_MS = 1200;
const JUMP_SCROLL_DRIFT_PX = 8;
const JUMP_GLOW_DURATION_MS = 3200;

export const MessageList: React.FC<MessageListProps> = ({ buffer, onOpenReactionPicker }) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);
  const holdCancelRef = useRef<(() => void) | null>(null);
  const glowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handledJumpNonceRef = useRef<number>(0);
  const unreadDividerRef = useRef<HTMLDivElement | null>(null);
  const unreadSeenRef = useRef(false);
  const unreadDismissedRef = useRef(false);
  const unreadLoadUnsubRef = useRef<(() => void) | null>(null);
  const anchorSnapRef = useRef<{
    key: string;
    firstId: number | null;
    lastId: number | null;
    len: number;
    scrollHeight: number;
    scrollTop: number;
    wasAtBottom: boolean;
    anchorId: number | null;
    anchorTop: number;
  } | null>(null);
  const [showJumpBottom, setShowJumpBottom] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [glowTarget, setGlowTarget] = useState<{ messageId: number; nonce: number } | null>(null);

  const pendingJump = useDesktopUiStore((s) => s.pendingMessageJump);
  const unreadAnchor = useScrollStateStore((s) => s.unreadAnchor);
  const scrollToUnreadNonce = useScrollStateStore((s) => s.scrollToUnreadNonce);
  const handledUnreadNonceRef = useRef<number>(scrollToUnreadNonce);

  const settingsValues = useSettingsStore((s) => s.values);
  const reactionsByMsg = useReactionsStore((s) => s.byMessage);
  const redactionsByMsg = useRedactionsStore((s) => s.byMessage);
  const revealedByMsg = useRedactionsStore((s) => s.revealed);
  const expandedRuns = useExpandedRunsStore((s) => s.runs);
  const bookmarkedIds = useBookmarksStore((s) => s.bookmarkedIds);
  const relayBotsByKey = useRelayBotsStore((s) => s.byKey);
  const nickMetaByKey = useNickMetadataStore((s) => s.byKey);
  const globalIgnores = useIgnoresStore((s) => s.global);
  const byNetworkIgnores = useIgnoresStore((s) => s.byNetwork);
  const localFishEntries = useLocalFishKeysStore((s) => s.entries);
  const fishTargetsByNet = useFishTargetsStore((s) => s.byNetwork);
  void localFishEntries;
  void fishTargetsByNet;
  const netState = useNetworksStore((s) =>
    buffer.networkId != null ? s.states[buffer.networkId] : null,
  );
  const canUpload = useAuthStore((s) => s.canUpload());
  const [nickCtx, setNickCtx] = useState<{
    open: boolean;
    x: number;
    y: number;
    nick: string;
    relayBot?: string;
    isNamedRelay?: boolean;
    isSelf: boolean;
  }>({ open: false, x: 0, y: 0, nick: '', isSelf: false });
  const [msgCtx, setMsgCtx] = useState<{
    open: boolean;
    x: number;
    y: number;
    selectedText: string;
    linkUrl: string | null;
    channelTarget: string | null;
    msg?: BufferMessage;
    effectiveType?: string;
    text?: string;
    displayNick?: string;
    displaySelf?: boolean;
    relayBot?: string;
    relaySource?: string | null;
    isNamedRelay?: boolean;
    isSystemEvent?: boolean;
    isRedacted?: boolean;
    isBookmarked?: boolean;
    canReplyRow?: boolean;
    canReactRow?: boolean;
    canDeleteRow?: boolean;
  }>({ open: false, x: 0, y: 0, selectedText: '', linkUrl: null, channelTarget: null });

  const openChannelMenu = (
    e: React.MouseEvent,
    row?: Omit<typeof msgCtx, 'open' | 'x' | 'y' | 'selectedText' | 'linkUrl' | 'channelTarget'>,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setNickCtx((c) => (c.open ? { ...c, open: false } : c));
    const selectedText =
      (typeof window !== 'undefined' ? window.getSelection?.()?.toString() : '') || '';
    const el = e.target as HTMLElement | null;
    const linkEl = el?.closest('a[href]') as HTMLAnchorElement | null;
    const rawHref = linkEl?.getAttribute('href') || '';
    const linkUrl = /^https?:\/\//i.test(rawHref) ? rawHref : null;
    const chanEl = el?.closest('[data-channel]') as HTMLElement | null;
    const channelTarget = chanEl?.getAttribute('data-channel') || null;
    setMsgCtx({
      open: true,
      x: e.clientX,
      y: e.clientY,
      selectedText,
      linkUrl,
      channelTarget,
      ...row,
    });
  };

  const settings = useSettingsStore.getState();
  const settingsLoaded = useSettingsStore((s) => s.loaded);
  const rawLayout = String(settings.effective('look.message.layout') || 'compact');
  const isCompactLayout =
    (currentLayoutValue(rawLayout) ?? (rawLayout === 'standard' ? 'traditional' : 'modern')) ===
    'modern';
  const showTimestamps = settings.effective('look.message.timestamps') !== false;
  const use24h = settings.effective('look.message.timestamp_24h') !== false;
  const showSeconds = settings.effective('look.message.timestamp_seconds') === true;
  const rawTimeFmt = settings.effective(
    isCompactLayout ? 'look.buffer.time_format_modern' : 'look.buffer.time_format',
  );
  const timeFmt =
    typeof rawTimeFmt === 'string'
      ? rawTimeFmt
      : use24h
        ? showSeconds
          ? 'HH:mm:ss'
          : 'HH:mm'
        : showSeconds
          ? 'h:mm:ss a'
          : 'h:mm a';
  const hour12 = userHour12() ?? !use24h;
  const eventMode = String(settings.effective('chat.events.mode') || 'all');
  const actionItalic = settings.effective('look.action.italic') !== false;
  const modeWords = settings.effective('chat.mode_words') !== false;
  const consolidateEnabled =
    eventMode !== 'none' && settings.effective('chat.consolidate_joins') !== false;
  const consolidateMaxNames = Number(settings.effective('chat.consolidate_max_names') || 5);
  void settingsValues;

  const sup = tagSupport(netState);

  const { visibleMessages, nohilightIds } = useMemo(() => {
    void globalIgnores;
    void byNetworkIgnores;
    const ignores = useIgnoresStore.getState();
    const list: BufferMessage[] = [];
    const nohi = new Set<BufferMessage>();
    for (const m of buffer.messages) {
      if (!buffer.detached && buffer.clearedBeforeId > 0 && m.id != null && m.id <= buffer.clearedBeforeId) {
        continue;
      }
      if (eventMode === 'none' && NOISE_TYPES.has(m.type)) continue;
      if (buffer.networkId != null) {
        const verdict = ignores.evaluate(buffer.networkId, {
          nick: m.nick || '',
          userhost: (m as any).userhost || null,
          target: buffer.target,
          text: String((m as any).text || m.body || ''),
          type: m.type,
          isDm: !isChannelTarget(buffer.target),
        });
        if (verdict.hide) continue;
        if (verdict.nohilight) nohi.add(m);
      }
      list.push(m);
    }
    return { visibleMessages: list, nohilightIds: nohi };
  }, [
    buffer.messages,
    buffer.detached,
    buffer.clearedBeforeId,
    buffer.networkId,
    buffer.target,
    eventMode,
    globalIgnores,
    byNetworkIgnores,
  ]);

  // Key on the newest visible row, not the row count: once a buffer is full
  // (MAX_PER_BUFFER) every live line appends one and trims one in the same
  // update, so the length never changes and the view would stop following.
  const newestVisible = visibleMessages[visibleMessages.length - 1];
  const newestVisibleKey = newestVisible?.id ?? newestVisible;

  const hasPendingJumpForBuffer =
    !!pendingJump &&
    pendingJump.networkId === buffer.networkId &&
    pendingJump.target.toLowerCase() === buffer.target.toLowerCase();

  useEffect(() => {
    return () => {
      holdCancelRef.current?.();
      holdCancelRef.current = null;
      if (glowTimerRef.current) {
        clearTimeout(glowTimerRef.current);
        glowTimerRef.current = null;
      }
    };
  }, [buffer.networkId, buffer.target]);

  useEffect(() => {
    setGlowTarget(null);
  }, [buffer.networkId, buffer.target]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (hasPendingJumpForBuffer) {
      atBottomRef.current = false;
      return;
    }
    if (atBottomRef.current && !buffer.detached) {
      el.scrollTop = el.scrollHeight;
    }
  }, [
    visibleMessages.length,
    newestVisibleKey,
    buffer.networkId,
    buffer.target,
    buffer.detached,
    hasPendingJumpForBuffer,
  ]);

  useEffect(() => {
    if (!hasPendingJumpForBuffer || !pendingJump) return;
    if (handledJumpNonceRef.current === pendingJump.nonce) return;

    const targetId = pendingJump.messageId;
    const jumpNonce = pendingJump.nonce;

    holdCancelRef.current?.();
    holdCancelRef.current = null;
    if (glowTimerRef.current) {
      clearTimeout(glowTimerRef.current);
      glowTimerRef.current = null;
    }
    setGlowTarget(null);
    atBottomRef.current = false;

    let cancelled = false;
    let attempts = 0;
    let rafId = 0;

    const centerElement = (scroller: HTMLElement, row: HTMLElement) => {
      if (typeof row.scrollIntoView === 'function') {
        row.scrollIntoView({ block: 'center', behavior: 'auto' });
      }
      const box = scroller.getBoundingClientRect();
      const rect = row.getBoundingClientRect();
      if (box.height > 0 && rect.height > 0) {
        const drift = rect.top + rect.height / 2 - (box.top + box.height / 2);
        if (Math.abs(drift) > JUMP_SCROLL_DRIFT_PX) {
          scroller.scrollTop += drift;
        }
      }
    };

    const startHoldCentred = (scroller: HTMLElement, initialRow: HTMLElement): (() => void) => {
      const until = performance.now() + JUMP_SCROLL_HOLD_MS;
      let released = false;
      let node: HTMLElement | null = initialRow;
      let holdRaf = 0;
      const release = () => {
        released = true;
      };
      const RELEASE_ON = ['touchstart', 'wheel', 'pointerdown', 'keydown'] as const;
      for (const evt of RELEASE_ON) {
        (evt === 'keydown' ? window : scroller).addEventListener(evt, release, {
          passive: true,
          once: true,
        });
      }
      const finish = () => {
        if (holdRaf) cancelAnimationFrame(holdRaf);
        holdRaf = 0;
        for (const evt of RELEASE_ON) {
          (evt === 'keydown' ? window : scroller).removeEventListener(evt, release);
        }
      };
      const tick = () => {
        if (released || !scroller.isConnected) return finish();
        if (!node || !node.isConnected) {
          node = scroller.querySelector(`[data-msg-id="${targetId}"]`) as HTMLElement | null;
        }
        if (node) {
          const rect = node.getBoundingClientRect();
          const box = scroller.getBoundingClientRect();
          const drift = rect.top + rect.height / 2 - (box.top + box.height / 2);
          if (box.height > 0 && Math.abs(drift) > JUMP_SCROLL_DRIFT_PX) {
            const before = scroller.scrollTop;
            centerElement(scroller, node);
            if (scroller.scrollTop === before) return finish();
          }
        }
        if (performance.now() < until) {
          holdRaf = requestAnimationFrame(tick);
        } else {
          finish();
        }
      };
      holdRaf = requestAnimationFrame(tick);
      return finish;
    };

    const tryFindAndScroll = () => {
      if (cancelled) return;
      const scroller = scrollRef.current;
      if (!scroller) return;
      const row = scroller.querySelector(`[data-msg-id="${targetId}"]`) as HTMLElement | null;
      if (row) {
        handledJumpNonceRef.current = jumpNonce;
        atBottomRef.current = false;
        centerElement(scroller, row);
        const distFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
        setShowJumpBottom(distFromBottom > 160 || buffer.detached);
        setGlowTarget({ messageId: targetId, nonce: jumpNonce });
        glowTimerRef.current = setTimeout(() => {
          glowTimerRef.current = null;
          setGlowTarget((cur) => (cur?.nonce === jumpNonce ? null : cur));
        }, JUMP_GLOW_DURATION_MS);
        holdCancelRef.current = startHoldCentred(scroller, row);
        useDesktopUiStore.getState().consumeMessageJump(jumpNonce);
        return;
      }

      if (attempts++ < JUMP_SCROLL_RETRY_FRAMES) {
        rafId = requestAnimationFrame(tryFindAndScroll);
      } else {
        handledJumpNonceRef.current = jumpNonce;
        useDesktopUiStore.getState().consumeMessageJump(jumpNonce);
      }
    };

    tryFindAndScroll();

    return () => {
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [
    hasPendingJumpForBuffer,
    pendingJump,
    buffer.id,
    buffer.target,
    buffer.networkId,
    buffer.messages,
    buffer.detached,
  ]);

  const dividerAfterId = buffer.dividerAfterId ?? 0;
  const unreadDividerBeforeIdx = useMemo(() => {
    if (dividerAfterId <= 0) return -1;
    return visibleMessages.findIndex((m) => m.id != null && Number(m.id) > dividerAfterId);
  }, [visibleMessages, dividerAfterId]);
  const hasUnreadDivider = unreadDividerBeforeIdx !== -1;

  const bufKeyStr =
    buffer.networkId == null ? buffer.target : `${buffer.networkId}::${buffer.target}`;

  const evaluateUnreadVisibility = () => {
    const setAnchor = useScrollStateStore.getState().setUnreadAnchor;
    const divider = unreadDividerRef.current;
    const scroller = scrollRef.current;
    if (!hasUnreadDivider || !divider || !scroller || unreadSeenRef.current || unreadDismissedRef.current) {
      setAnchor(null);
      return;
    }
    const dividerPinnedToTop =
      dividerAfterId > 0 &&
      buffer.oldestId != null &&
      buffer.oldestId > dividerAfterId &&
      buffer.hasMoreOlder;
    if (dividerPinnedToTop) {
      setAnchor('up');
      return;
    }
    const er = scroller.getBoundingClientRect();
    const dr = divider.getBoundingClientRect();
    if (er.height > 0 && dr.height > 0) {
      if (dr.bottom > er.top && dr.top < er.bottom) {
        unreadSeenRef.current = true;
        setAnchor(null);
        return;
      }
      setAnchor(dr.top < er.top ? 'up' : 'down');
      return;
    }
    if (scroller.clientHeight > 0 && scroller.scrollHeight > scroller.clientHeight) {
      const top = divider.offsetTop;
      const bottom = top + (divider.offsetHeight || 1);
      const viewTop = scroller.scrollTop;
      const viewBottom = viewTop + scroller.clientHeight;
      if (bottom > viewTop && top < viewBottom) {
        unreadSeenRef.current = true;
        setAnchor(null);
        return;
      }
      setAnchor(top < viewTop ? 'up' : 'down');
    }
  };

  useEffect(() => {
    setUnreadDividerShown(bufKeyStr, hasUnreadDivider);
    return () => {
      setUnreadDividerShown(bufKeyStr, null);
    };
  }, [bufKeyStr, hasUnreadDivider]);

  useEffect(() => {
    unreadSeenRef.current = false;
    unreadDismissedRef.current = false;
    unreadLoadUnsubRef.current?.();
    unreadLoadUnsubRef.current = null;
    useScrollStateStore.getState().setUnreadAnchor(null);
  }, [buffer.networkId, buffer.target, dividerAfterId]);

  const captureScrollAnchor = () => {
    const el = scrollRef.current;
    if (!el) return;
    let anchorId: number | null = null;
    let anchorTop = 0;
    const rows = el.querySelectorAll('[data-msg-id]');
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i] as HTMLElement;
      if (row.offsetTop + row.offsetHeight > el.scrollTop) {
        const id = Number(row.getAttribute('data-msg-id'));
        if (Number.isFinite(id) && id > 0) {
          anchorId = id;
          anchorTop = row.offsetTop;
          break;
        }
      }
    }
    const firstId = typeof visibleMessages[0]?.id === 'number' ? Number(visibleMessages[0].id) : null;
    const lastId = typeof newestVisible?.id === 'number' ? Number(newestVisible.id) : null;
    anchorSnapRef.current = {
      key: bufKeyStr,
      firstId,
      lastId,
      len: visibleMessages.length,
      scrollHeight: el.scrollHeight,
      scrollTop: el.scrollTop,
      wasAtBottom: atBottomRef.current,
      anchorId,
      anchorTop,
    };
  };

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const prev = anchorSnapRef.current;
    const firstId = typeof visibleMessages[0]?.id === 'number' ? Number(visibleMessages[0].id) : null;
    const lastId = typeof newestVisible?.id === 'number' ? Number(newestVisible.id) : null;
    if (
      prev &&
      prev.key === bufKeyStr &&
      !atBottomRef.current &&
      !prev.wasAtBottom &&
      !hasPendingJumpForBuffer
    ) {
      if (prev.anchorId != null && prev.anchorTop > 0) {
        const anchorRow = el.querySelector(
          `[data-msg-id="${prev.anchorId}"]`,
        ) as HTMLElement | null;
        if (anchorRow && anchorRow.offsetTop > 0) {
          const delta = anchorRow.offsetTop - prev.anchorTop;
          if (delta !== 0) el.scrollTop += delta;
        }
      } else if (
        prev.firstId != null &&
        firstId !== prev.firstId &&
        visibleMessages.length > prev.len &&
        lastId === prev.lastId
      ) {
        const grown = el.scrollHeight - prev.scrollHeight;
        if (grown > 0) el.scrollTop = prev.scrollTop + grown;
      }
    }
    captureScrollAnchor();
  }, [
    bufKeyStr,
    visibleMessages.length,
    visibleMessages[0]?.id,
    newestVisibleKey,
    expandedRuns,
    hasPendingJumpForBuffer,
  ]);

  useEffect(() => {
    return setReaderPlace((key, _evicting) => {
      const el = scrollRef.current;
      if (!el || key.toLowerCase() !== bufKeyStr.toLowerCase() || !el.clientHeight) return 'fine';
      if (atBottomRef.current && !buffer.detached) return 'fine';
      const cutTop = el.scrollTop - el.clientHeight;
      const rows = el.querySelectorAll('[data-msg-id]');
      let keepId: number | null = null;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i] as HTMLElement;
        if (row.offsetTop + row.offsetHeight >= cutTop) {
          const id = Number(row.getAttribute('data-msg-id'));
          if (Number.isFinite(id) && id > 0) {
            keepId = id;
            break;
          }
        }
      }
      const firstId = buffer.messages.find((m) => typeof m.id === 'number')?.id ?? 0;
      if (keepId != null && keepId > firstId) return keepId;
      const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      return distFromBottom > el.clientHeight * 2 ? 'away' : 'hold';
    });
  }, [bufKeyStr, buffer.detached, buffer.messages]);

  useEffect(() => {
    if (buffer.openedAtUnread || !settingsLoaded || !buffer.messages.length) return;
    const standIn =
      dividerAfterId > 0 &&
      buffer.oldestId != null &&
      buffer.oldestId > dividerAfterId &&
      buffer.hasMoreOlder;
    if (standIn && buffer.loadingHistory) return;
    useBuffersStore.getState().markOpenedAtUnread(buffer.networkId, buffer.target, true);
    if (hasPendingJumpForBuffer || buffer.detached || unreadSeenRef.current) return;
    if (useSettingsStore.getState().effective('chat.open_at_unread') !== true) return;
    if (!hasUnreadDivider) return;
    if (standIn && (buffer.clearedBeforeId || 0) >= dividerAfterId) return;
    useScrollStateStore.getState().requestScrollToUnread();
  }, [
    buffer.networkId,
    buffer.target,
    buffer.openedAtUnread,
    buffer.messages.length,
    buffer.oldestId,
    buffer.hasMoreOlder,
    buffer.loadingHistory,
    buffer.detached,
    buffer.clearedBeforeId,
    settingsLoaded,
    hasUnreadDivider,
    dividerAfterId,
    hasPendingJumpForBuffer,
  ]);

  useEffect(() => {
    return () => {
      unreadLoadUnsubRef.current?.();
      unreadLoadUnsubRef.current = null;
      useScrollStateStore.getState().setUnreadAnchor(null);
    };
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    const divider = unreadDividerRef.current;
    evaluateUnreadVisibility();
    if (!el || !divider || !hasUnreadDivider || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const dividerPinnedToTop =
      dividerAfterId > 0 &&
      buffer.oldestId != null &&
      buffer.oldestId > dividerAfterId &&
      buffer.hasMoreOlder;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries.find((e) => e.isIntersecting) ?? entries[entries.length - 1];
        if (!entry) return;
        if (entry.isIntersecting && !dividerPinnedToTop) {
          unreadSeenRef.current = true;
          useScrollStateStore.getState().setUnreadAnchor(null);
          return;
        }
        if (unreadSeenRef.current || unreadDismissedRef.current) {
          useScrollStateStore.getState().setUnreadAnchor(null);
          return;
        }
        if (dividerPinnedToTop) {
          useScrollStateStore.getState().setUnreadAnchor('up');
          return;
        }
        const top = entry.boundingClientRect.top;
        const rootTop = entry.rootBounds?.top ?? el.getBoundingClientRect().top ?? 0;
        useScrollStateStore.getState().setUnreadAnchor(top < rootTop ? 'up' : 'down');
      },
      { root: el, threshold: 0 },
    );
    observer.observe(divider);
    return () => observer.disconnect();
  }, [
    hasUnreadDivider,
    unreadDividerBeforeIdx,
    visibleMessages.length,
    buffer.networkId,
    buffer.target,
    dividerAfterId,
    buffer.oldestId,
    buffer.hasMoreOlder,
  ]);

  useEffect(() => {
    if (scrollToUnreadNonce === 0 || handledUnreadNonceRef.current === scrollToUnreadNonce) return;
    handledUnreadNonceRef.current = scrollToUnreadNonce;
    const scroller = scrollRef.current;
    if (!scroller) return;

    const scrollDividerIntoView = () => {
      const divider = unreadDividerRef.current;
      if (!divider) return;
      atBottomRef.current = false;
      if (typeof divider.scrollIntoView === 'function') {
        divider.scrollIntoView({ block: 'center', behavior: 'smooth' });
      } else {
        scroller.scrollTop = Math.max(
          0,
          divider.offsetTop - Math.floor(scroller.clientHeight / 2),
        );
      }
      const distFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      setShowJumpBottom(distFromBottom > 160 || buffer.detached);
      unreadSeenRef.current = true;
      useScrollStateStore.getState().setUnreadAnchor(null);
    };

    const dividerPinnedToTop =
      dividerAfterId > 0 &&
      buffer.networkId != null &&
      buffer.oldestId != null &&
      buffer.oldestId > dividerAfterId &&
      buffer.hasMoreOlder &&
      !buffer.loadingHistory;

    if (dividerPinnedToTop) {
      atBottomRef.current = false;
      unreadLoadUnsubRef.current?.();
      const targetNetId = buffer.networkId;
      const targetName = buffer.target;
      const token = useBuffersStore
        .getState()
        .loadAround(targetNetId, targetName, dividerAfterId, { nearest: true });
      if (token == null) {
        scrollDividerIntoView();
        return;
      }
      const wantKey = targetNetId == null ? targetName : `${targetNetId}::${targetName}`;
      const onSettled = (): boolean => {
        const curBuf = useBuffersStore.getState().findByTarget(targetNetId, targetName);
        if (curBuf?.pendingHistoryToken === token) return false;
        unreadLoadUnsubRef.current?.();
        unreadLoadUnsubRef.current = null;
        if (!curBuf || curBuf.pendingHistoryToken != null) return true;
        const activeNow = useNetworksStore.getState().activeKey;
        if (activeNow && activeNow.toLowerCase() !== wantKey.toLowerCase()) return true;
        requestAnimationFrame(() => scrollDividerIntoView());
        return true;
      };
      if (!onSettled()) {
        unreadLoadUnsubRef.current = useBuffersStore.subscribe(() => {
          onSettled();
        });
      }
      return;
    }

    scrollDividerIntoView();
  }, [
    scrollToUnreadNonce,
    dividerAfterId,
    buffer.networkId,
    buffer.target,
    buffer.oldestId,
    buffer.hasMoreOlder,
    buffer.loadingHistory,
    buffer.detached,
  ]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    atBottomRef.current = distFromBottom < 48;
    setShowJumpBottom(distFromBottom > 160 || buffer.detached);
    evaluateUnreadVisibility();
    captureScrollAnchor();
    if (atBottomRef.current && !buffer.detached) {
      useBuffersStore.getState().pruneToLiveCap(buffer.networkId, buffer.target);
    }

    if (el.scrollTop < 120 && buffer.hasMoreOlder && !buffer.loadingHistory && buffer.oldestId != null) {
      useBuffersStore.getState().setLoadingHistory(buffer.networkId, buffer.target, true);
      socketSend({
        type: 'history',
        mode: 'before',
        bufferId: buffer.id,
        networkId: buffer.networkId,
        target: buffer.target,
        before: buffer.oldestId,
        limit: 100,
        countBy: historyCountBy(),
      });
    }

    if (
      distFromBottom < 120 &&
      buffer.detached &&
      buffer.hasMoreNewer &&
      !buffer.loadingHistory &&
      buffer.newestId != null
    ) {
      useBuffersStore.getState().setLoadingHistory(buffer.networkId, buffer.target, true);
      socketSend({
        type: 'history',
        mode: 'after',
        bufferId: buffer.id,
        networkId: buffer.networkId,
        target: buffer.target,
        afterId: buffer.newestId,
        limit: 100,
        countBy: historyCountBy(),
      });
    }
  };

  // Stay pinned when the list's own viewport changes size. The composer below
  // grows for the typing indicator, the reply banner or a wrapped draft; that
  // shrinks this list from the bottom without moving scrollTop or firing a
  // scroll event, so the newest lines slid under the composer instead of being
  // pushed up above it.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (atBottomRef.current && !buffer.detached) {
        el.scrollTop = el.scrollHeight;
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [buffer.detached]);

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (!canUpload) return;
    const files = e.dataTransfer?.files;
    if (!files || !files.length) return;
    try {
      await useUploadsStore.getState().upload(files[0], files[0].name, { insert: true });
    } catch {
      /* status bar shows error */
    }
  };

  const renderMessageText = (m: BufferMessage) => {
    const text = String((m as any).text ?? m.body ?? '');
    if (m.type === 'join') return `${m.nick} joined ${buffer.target}`;
    if (m.type === 'part') return `${m.nick} left${text ? ` (${text})` : ''}`;
    if (m.type === 'quit') return `${m.nick} quit${text ? ` (${text})` : ''}`;
    if (m.type === 'kick') return `${(m as any).kicked || ''} was kicked by ${m.nick}${text ? ` (${text})` : ''}`;
    if (m.type === 'nick') {
      const oldNick = (m as any).oldNick || m.nick || '';
      const newNick = (m as any).newNick || '';
      return `${oldNick} is now known as ${newNick}`;
    }
    if (m.type === 'topic') return `${m.nick} changed the topic to: ${(m as any).topic ?? text}`;
    if (m.type === 'mode') return `${m.nick} set mode ${text}`;
    if (m.type === 'invite') return `${m.nick} invited ${(m as any).invited || ''}`;
    if (m.type === 'chghost') return `${m.nick} changed host${text ? ` to ${text}` : ''}`;
    return text;
  };

  const eventColorFor = (type: string) => {
    switch (type) {
      case 'join':
        return 'var(--event-join, var(--fg-muted))';
      case 'part':
      case 'quit':
        return 'var(--event-part, var(--fg-muted))';
      case 'kick':
        return 'var(--event-kick, var(--fg-muted))';
      case 'nick':
        return 'var(--event-nick, var(--fg-muted))';
      case 'mode':
        return 'var(--event-mode, var(--fg-muted))';
      case 'topic':
        return 'var(--event-topic, var(--fg-muted))';
      case 'action':
        return 'var(--event-action, var(--fg))';
      case 'notice':
        return 'var(--event-notice, var(--fg-muted))';
      case 'error':
        return 'var(--event-error, var(--bad))';
      case 'system':
      case 'motd':
      case 'e2e':
      case 'ctcp':
      case 'dcc':
        return 'var(--event-system, var(--fg-muted))';
      default:
        return 'var(--event-other, var(--fg-muted))';
    }
  };

  const openNickMenuAt = (
    e: React.MouseEvent,
    nick: string,
    options?: { isSelf?: boolean; relayBot?: string; isNamedRelay?: boolean },
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setMsgCtx((c) => (c.open ? { ...c, open: false } : c));
    const isSelf =
      options?.isSelf ??
      (buffer.networkId != null ? useNetworksStore.getState().isOwnNick(buffer.networkId, nick) : false);
    setNickCtx({
      open: true,
      x: e.clientX,
      y: e.clientY,
      nick,
      relayBot: options?.relayBot,
      isNamedRelay: options?.isNamedRelay,
      isSelf,
    });
  };

  const renderInteractiveNick = (
    nick: string,
    opts?: { plain?: boolean; isSelf?: boolean; relayBot?: string; isNamedRelay?: boolean },
  ) => {
    if (!nick) return null;
    const isSelf =
      opts?.isSelf ??
      (buffer.networkId != null ? useNetworksStore.getState().isOwnNick(buffer.networkId, nick) : false);
    const color = opts?.plain
      ? undefined
      : resolveThemedNickColor(nick, isSelf, {
          networkId: buffer.networkId,
          relayed: Boolean(opts?.relayBot),
        }) || undefined;
    return (
      <span
        role="button"
        tabIndex={0}
        onClick={(e) =>
          openNickMenuAt(e, nick, {
            isSelf,
            relayBot: opts?.relayBot,
            isNamedRelay: opts?.isNamedRelay,
          })
        }
        onContextMenu={(e) =>
          openNickMenuAt(e, nick, {
            isSelf,
            relayBot: opts?.relayBot,
            isNamedRelay: opts?.isNamedRelay,
          })
        }
        style={{
          color,
          fontWeight: 600,
          cursor: 'pointer',
        }}
      >
        {nick}
      </span>
    );
  };

  type StreamMsgRow = {
    kind: 'msg';
    key: string | number;
    m: {
      id?: number | string | null;
      type: string;
      nick?: string;
      newNick?: string;
      time: string;
      to?: string;
      modes?: any;
    };
    raw: BufferMessage;
    idx: number;
  };
  type StreamDividerRow =
    | { kind: 'unread'; divider: 'unread'; key: string }
    | { kind: 'date'; divider: 'date'; key: string; dateStr: string };
  type StreamRow = StreamMsgRow | StreamDividerRow;

  const streamRows: StreamRow[] = [];
  let lastDay = '';
  for (let idx = 0; idx < visibleMessages.length; idx++) {
    const m = visibleMessages[idx];
    const timeStr = String((m as any).time || m.createdAt || '');
    const day = timeStr ? formatDate(timeStr) : '';
    if (day && day !== lastDay) {
      lastDay = day;
      streamRows.push({
        kind: 'date',
        divider: 'date',
        key: `date:${day}:${idx}`,
        dateStr: userDate(timeStr),
      });
    }
    if (idx === unreadDividerBeforeIdx) {
      streamRows.push({ kind: 'unread', divider: 'unread', key: 'unread-divider' });
    }
    streamRows.push({
      kind: 'msg',
      key: m.id ?? `local-${idx}`,
      m: {
        id: m.id,
        type: m.type,
        nick: m.nick,
        newNick: (m as any).newNick,
        time: timeStr,
        to: (m as any).to,
        modes: (m as any).modes,
      },
      raw: m,
      idx,
    });
  }

  const speakers = (buffer as any).speakers ? Object.keys((buffer as any).speakers) : [];
  const finalRows: Array<StreamRow | ConsolidationRow> = consolidateEnabled
    ? consolidateRows(streamRows, {
        enabled: true,
        maxNames: consolidateMaxNames,
        recentSpeakers: speakers,
        isExpanded: (rows) => {
          const keys = runKeys(rows);
          return expandedRuns.some((set) => keys.some((k) => set.has(k)));
        },
      })
    : streamRows;

  return (
    <div
      style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
      onDragOver={(e) => {
        if (canUpload && e.dataTransfer?.types?.includes('Files')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => void handleDrop(e)}
    >
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        onContextMenu={(e) => openChannelMenu(e)}
        className="message-list"
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '10px 14px',
          display: 'flex',
          flexDirection: 'column',
          gap: isCompactLayout ? 'var(--compact-group-gap, 2px)' : '8px',
        }}
      >
        {buffer.loadingHistory && (
          <div style={{ textAlign: 'center', color: 'var(--fg-muted)', fontSize: '0.82em', padding: '6px' }}>
            Loading history…
          </div>
        )}

        {visibleMessages.length === 0 && !buffer.loadingHistory && (
          <div style={{ margin: 'auto', color: 'var(--fg-muted)', fontSize: '0.9em' }}>
            No messages yet.
          </div>
        )}

        {finalRows.map((entry) => {
          if ('divider' in entry && entry.divider === 'unread') {
            return (
              <div
                key={entry.key}
                ref={unreadDividerRef}
                className="unread-divider"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  margin: '6px 0',
                  color: 'var(--unread-marker)',
                  fontSize: '0.75em',
                  fontWeight: 600,
                }}
              >
                <div style={{ flex: 1, height: '1px', background: 'var(--unread-marker)' }} />
                <span>New messages</span>
                <div style={{ flex: 1, height: '1px', background: 'var(--unread-marker)' }} />
              </div>
            );
          }

          if ('divider' in entry && entry.divider === 'date') {
            return (
              <div
                key={entry.key}
                className="date-divider"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  margin: '10px 0',
                  color: 'var(--date-marker)',
                  fontSize: '0.78em',
                }}
              >
                <div style={{ flex: 1, height: '1px', background: 'var(--date-marker)' }} />
                <span>{entry.dateStr}</span>
                <div style={{ flex: 1, height: '1px', background: 'var(--date-marker)' }} />
              </div>
            );
          }

          if ('consolidation' in entry && entry.consolidation) {
            return (
              <div
                key={entry.key}
                className="msg-row line type-cons"
                data-cons-first-id={entry.firstId ?? undefined}
                data-cons-last-id={entry.lastId ?? undefined}
                style={{
                  padding: isCompactLayout ? '2px 6px' : '4px 8px',
                  borderRadius: '4px',
                  display: 'flex',
                  alignItems: 'baseline',
                  gap: '8px',
                  color: 'var(--event-other, var(--fg-muted))',
                  fontSize: '0.9em',
                  lineHeight: isCompactLayout ? 'var(--compact-line-height, 1.4)' : '1.45',
                }}
              >
                {showTimestamps && entry.time && timeFmt && (
                  <span
                    style={{
                      color: 'var(--time-fg)',
                      fontSize: '0.78em',
                      flexShrink: 0,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {formatTimestamp(entry.time, timeFmt)}
                  </span>
                )}
                <span style={{ color: 'var(--fg-muted)', flexShrink: 0 }}>--</span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  {entry.groups.map((g: ConsolidationGroup, gi: number) => (
                    <React.Fragment key={gi}>
                      {gi > 0 && '; '}
                      {g.visible.map((item: any, ii: number) => (
                        <React.Fragment key={ii}>
                          {ii > 0 && (ii === g.visible.length - 1 && g.hidden === 0 ? ' and ' : ', ')}
                          {g.kind === 'renamed' ? (
                            <>
                              {renderInteractiveNick(item.from)} {'→'} {renderInteractiveNick(item.to)}
                            </>
                          ) : (
                            renderInteractiveNick(item.nick)
                          )}
                        </React.Fragment>
                      ))}
                      {g.hidden > 0 && `, and ${g.hidden} ${g.hidden === 1 ? 'other' : 'others'}`}
                      {g.kind === 'joined' && ' joined'}
                      {g.kind === 'left' && ' left'}
                      {g.kind === 'reconnected' && ' reconnected'}
                      {g.kind === 'joinedAndLeft' && ' joined briefly'}
                      {g.kind === 'rehosted' && ' changed host'}
                      {(g.kind === 'limitSet' || g.kind === 'limitRemoved') && limitPhrase(g, modeWords)}
                      {g.letter && modePhrase(g, modeWords)}
                    </React.Fragment>
                  ))}
                  <button
                    type="button"
                    className="cons-toggle"
                    aria-expanded={!!entry.expanded}
                    aria-label="Each event"
                    title={entry.expanded ? 'Hide each event' : 'Show each event'}
                    onClick={(e) => {
                      e.stopPropagation();
                      const keys = runKeys(entry.rows as { key: string | number }[]);
                      useExpandedRunsStore.getState().setRuns((prev) =>
                        entry.expanded
                          ? prev.filter((set) => !keys.some((k) => set.has(k)))
                          : [...prev, new Set(keys)],
                      );
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      verticalAlign: 'middle',
                      marginLeft: '4px',
                      padding: '1px 3px',
                      borderRadius: '4px',
                      border: '1px solid transparent',
                      background: 'transparent',
                      color: 'var(--fg-muted)',
                      cursor: 'pointer',
                    }}
                  >
                    {entry.expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  </button>
                </span>
              </div>
            );
          }

          const { raw: m, idx } = entry as StreamMsgRow;
          const timeStr = String((m as any).time || m.createdAt || '');

          const redaction = useRedactionsStore.getState().get(m as any);
          void redactionsByMsg;
          void revealedByMsg;
          void relayBotsByKey;
          void nickMetaByKey;
          void localFishEntries;
          void fishTargetsByNet;
          void netState?.userMetadata;
          const reactionGroups = m.id != null ? useReactionsStore.getState().groupsFor(m.id) : [];
          void reactionsByMsg;
          const isBookmarked = m.id != null && !!bookmarkedIds[Number(m.id)];
          const isSystemEvent =
            NOISE_TYPES.has(m.type) ||
            m.type === 'topic' ||
            m.type === 'motd' ||
            m.type === 'system' ||
            m.type === 'e2e' ||
            m.type === 'ctcp' ||
            m.type === 'dcc' ||
            m.type === 'invite' ||
            m.type === 'error';

          const isNamedRelay = Boolean((m as any).relay);
          const relayed =
            buffer.networkId != null
              ? useRelayBotsStore.getState().unwrap(buffer.networkId, {
                  type: m.type,
                  nick: m.nick,
                  self: !!(m as any).self,
                  text: String((m as any).text ?? m.body ?? ''),
                  relay: (m as any).relay,
                  redaction: redaction ?? null,
                })
              : null;
          const effectiveType = relayed?.action ? 'action' : m.type;
          const displayNick = relayed ? relayed.nick : m.nick || '';
          const displaySelf = isNamedRelay
            ? false
            : relayed
              ? useNetworksStore.getState().isOwnNick(buffer.networkId, relayed.nick)
              : !!(m as any).self;
          const relayBot = relayed ? (relayed.bot ?? m.nick) : undefined;
          const relaySource = relayed ? relayed.source : null;
          const authorMeta =
            buffer.networkId != null && displayNick && !relayed
              ? useNetworksStore.getState().metadataFor(buffer.networkId, displayNick)
              : null;
          const showDisplayNames =
            useSettingsStore.getState().effective('look.nick.display_names') !== false;
          const shownNickLabel =
            showDisplayNames && authorMeta?.displayName ? authorMeta.displayName : displayNick;
          const authorTimeTooltip =
            authorMeta?.tz && !isSystemEvent && timeStr && !relayBot
              ? theirTimeTitle(shownNickLabel || displayNick, timeStr, authorMeta.tz, hour12)
              : undefined;

          const replyTo = (m as any).replyTo;
          const parentRelayed =
            replyTo?.parent && buffer.networkId != null
              ? useRelayBotsStore.getState().unwrap(buffer.networkId, replyTo.parent)
              : null;
          const parentNick = parentRelayed ? parentRelayed.nick : replyTo?.parent?.nick;
          const parentText = parentRelayed ? parentRelayed.text : replyTo?.parent?.text;

          let deletedWords = redaction?.text;
          if (relayed && deletedWords != null) deletedWords = relayed.text;
          const revealedText =
            redaction && deletedWords != null && m.id != null && !!revealedByMsg[Number(m.id)]
              ? deletedWords
              : undefined;

          let text = relayed ? relayed.text : renderMessageText(m);
          let localFishDecrypted = false;
          let localFishPlain = false;
          if (
            !redaction &&
            !(m as any).fish &&
            !(m as any).fishPlain &&
            !(m as any).fishFailed &&
            buffer.networkId != null
          ) {
            const rawMsgBody = relayed ? relayed.text : String((m as any).text ?? m.body ?? '');
            const rawFish = rawMsgBody ? fishBody(rawMsgBody) : null;
            if (rawFish) {
              const localDec = useLocalFishKeysStore
                .getState()
                .decryptText(buffer.networkId, buffer.target, rawMsgBody);
              if (localDec) {
                localFishDecrypted = true;
                text =
                  m.type === 'topic'
                    ? `${m.nick} changed the topic to: ${localDec.text}`
                    : localDec.text;
              }
            } else if (
              !isSystemEvent &&
              (m.type === 'message' || m.type === 'action' || m.type === 'notice') &&
              useLocalFishKeysStore.getState().hasKey(buffer.networkId, buffer.target) &&
              !useFishTargetsStore.getState().hasKey(buffer.networkId, buffer.target)
            ) {
              localFishPlain = true;
            }
          }
          if (replyTo?.parent && effectiveType === 'message' && parentNick) {
            const stripped = stripReplyAddress(text, parentNick);
            text =
              stripped === text && parentRelayed && replyTo.parent.nick
                ? stripReplyAddress(text, replyTo.parent.nick)
                : stripped;
          }

          const isHighlight = !!(m as any).matched && !nohilightIds.has(m);
          const isAlt = idx % 2 === 1;
          const isJumpGlow = glowTarget != null && m.id != null && Number(m.id) === glowTarget.messageId;
          const isVirtualTarget = buffer.target.startsWith(':');
          const keptNotice = Boolean((m as any).sentTo && (m as any).self && m.type === 'notice');
          const isPrivate = Boolean((m as any).private);
          const canReplyRow =
            !isSystemEvent &&
            !redaction &&
            !isPrivate &&
            m.id != null &&
            sup.reply &&
            buffer.networkId != null &&
            !isVirtualTarget;
          const canReactRow =
            !isSystemEvent &&
            !redaction &&
            !isPrivate &&
            m.id != null &&
            sup.react &&
            !isVirtualTarget;
          const canDeleteRow =
            !isSystemEvent &&
            !redaction &&
            m.id != null &&
            sup.redact &&
            (m as any).self &&
            buffer.networkId != null &&
            (m.type === 'message' || m.type === 'action' || m.type === 'notice') &&
            (!isVirtualTarget || keptNotice);

          const bodyColor =
            m.type === 'e2e' && (m as any).level === 'warn'
              ? 'var(--warn)'
              : isSystemEvent
                ? eventColorFor(effectiveType)
                : isHighlight
                  ? 'var(--highlight-fg, var(--fg))'
                  : displaySelf
                    ? 'var(--self-fg, var(--fg))'
                    : effectiveType === 'action' || effectiveType === 'notice'
                      ? eventColorFor(effectiveType)
                      : isAlt
                        ? 'var(--alt-fg)'
                        : 'var(--fg)';

          return (
            <div
              key={entry.key}
              data-msg-id={m.id != null ? String(m.id) : undefined}
              className={`msg-row ${isAlt ? 'msg-alt' : ''} ${isHighlight ? 'msg-highlight' : ''} ${isJumpGlow ? 'msg-jump-glow' : ''}`}
              onContextMenu={(e) =>
                openChannelMenu(e, {
                  msg: m,
                  effectiveType,
                  text,
                  displayNick,
                  displaySelf,
                  relayBot,
                  relaySource,
                  isNamedRelay,
                  isSystemEvent,
                  isRedacted: Boolean(redaction),
                  isBookmarked,
                  canReplyRow,
                  canReactRow,
                  canDeleteRow,
                })
              }
              style={{
                position: 'relative',
                padding: isCompactLayout ? '2px 6px' : '6px 8px',
                borderRadius: '4px',
                ...(isJumpGlow
                  ? {}
                  : {
                      background: isHighlight
                        ? 'var(--highlight-bg, color-mix(in srgb, var(--buffer-highlight) 12%, transparent))'
                        : isAlt
                          ? 'var(--alt-bg)'
                          : 'transparent',
                      borderLeft: isHighlight ? '3px solid var(--buffer-highlight)' : '3px solid transparent',
                    }),
                lineHeight: isCompactLayout ? 'var(--compact-line-height, 1.4)' : '1.45',
              }}
              onMouseEnter={(e) => {
                const actions = e.currentTarget.querySelector('.msg-hover-actions') as HTMLElement | null;
                if (actions) actions.style.opacity = '1';
              }}
              onMouseLeave={(e) => {
                const actions = e.currentTarget.querySelector('.msg-hover-actions') as HTMLElement | null;
                if (actions) actions.style.opacity = '0';
              }}
            >
              {replyTo?.parent && (
                <div
                  role={replyTo.parent.id != null ? 'button' : undefined}
                  tabIndex={replyTo.parent.id != null ? 0 : undefined}
                  title={replyTo.parent.id != null ? 'Jump to replied message' : undefined}
                  onClick={
                    replyTo.parent.id != null
                      ? () =>
                          jumpToMessage({
                            networkId: buffer.networkId,
                            target: buffer.target,
                            messageId: Number(replyTo.parent.id),
                          })
                      : undefined
                  }
                  onKeyDown={
                    replyTo.parent.id != null
                      ? (e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            jumpToMessage({
                              networkId: buffer.networkId,
                              target: buffer.target,
                              messageId: Number(replyTo.parent.id),
                            });
                          }
                        }
                      : undefined
                  }
                  style={{
                    fontSize: '0.8em',
                    color: 'var(--fg-muted)',
                    paddingLeft: '8px',
                    borderLeft: '2px solid var(--border)',
                    marginBottom: '2px',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    cursor: replyTo.parent.id != null ? 'pointer' : 'default',
                  }}
                >
                  ↩ <strong>{parentNick}</strong>: {parentText}
                </div>
              )}

              <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px' }}>
                {showTimestamps && timeStr && timeFmt && (
                  <span
                    title={authorTimeTooltip}
                    style={{
                      color: 'var(--time-fg)',
                      fontSize: '0.78em',
                      flexShrink: 0,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {formatTimestamp(timeStr, timeFmt)}
                  </span>
                )}

                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
                    {!isSystemEvent && displayNick && (
                      <span
                        role="button"
                        tabIndex={0}
                        title={relayBot ? `Relayed via ${relayBot}` : displayNick}
                        onClick={(e) =>
                          openNickMenuAt(e, displayNick, {
                            isSelf: displaySelf,
                            relayBot,
                            isNamedRelay,
                          })
                        }
                        onContextMenu={(e) =>
                          openNickMenuAt(e, displayNick, {
                            isSelf: displaySelf,
                            relayBot,
                            isNamedRelay,
                          })
                        }
                        style={{
                          color: isNamedRelay
                            ? undefined
                            : resolveThemedNickColor(displayNick, displaySelf, {
                                networkId: buffer.networkId,
                                relayed: Boolean(relayed),
                              }) || undefined,
                          fontWeight: 600,
                          fontStyle: effectiveType === 'action' && actionItalic ? 'italic' : 'normal',
                          flexShrink: 0,
                          cursor: 'pointer',
                        }}
                      >
                        {effectiveType === 'action' ? `* ${shownNickLabel}` : `<${shownNickLabel}>`}
                      </span>
                    )}

                    <span
                      style={{
                        color: bodyColor,
                        fontStyle:
                          effectiveType === 'action'
                            ? actionItalic
                              ? 'italic'
                              : 'normal'
                            : redaction
                              ? 'italic'
                              : 'normal',
                        opacity: redaction ? 0.65 : 1,
                        wordBreak: 'break-word',
                        flex: 1,
                        minWidth: 0,
                      }}
                    >
                      {!redaction && ((m as any).fish || localFishDecrypted) && (
                        <span
                          title={
                            (m as any).fish
                              ? 'Encrypted with FiSH'
                              : 'Decrypted locally with Blowfish key'
                          }
                          style={{ color: 'var(--ok)', marginRight: '5px' }}
                        >
                          <Lock
                            className="w-3 h-3 inline align-[-1px]"
                            aria-label="Encrypted with FiSH"
                          />
                        </span>
                      )}
                      {!redaction && ((m as any).fishPlain || localFishPlain) && (
                        <span
                          className="status-to"
                          title="This buffer has a FiSH key, and this line was not encrypted."
                          style={{
                            color: 'var(--warn)',
                            fontSize: '0.82em',
                            marginRight: '5px',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '3px',
                          }}
                        >
                          <Unlock size={11} aria-hidden="true" />
                          (not encrypted)
                        </span>
                      )}
                      {!redaction && (m as any).fishFailed && (
                        <span
                          className="status-to"
                          title="Encrypted with FiSH, and cut short on the way. It can't be read."
                          style={{
                            color: 'var(--bad)',
                            fontSize: '0.82em',
                            marginRight: '5px',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '3px',
                          }}
                        >
                          <AlertTriangle size={11} aria-hidden="true" />
                          (could not decrypt)
                        </span>
                      )}
                      {!redaction && isPrivate && (
                        <span
                          className="status-to"
                          title="Sent to you privately. Nobody else in the channel saw it."
                          style={{ color: 'var(--fg-muted)', fontSize: '0.82em', marginRight: '5px' }}
                        >
                          (only visible to you)
                        </span>
                      )}
                      {relaySource && !redaction && (
                        <span
                          className="relay-via"
                          title={relayBot ? `Relayed via ${relayBot}` : undefined}
                          style={{ color: 'var(--fg-muted)', marginRight: '5px', fontSize: '0.88em' }}
                        >
                          [{relaySource}]
                        </span>
                      )}
                      {redaction ? (
                        <>
                          <span>{redactionLabel(redaction, relayBot ?? m.nick)}</span>
                          {deletedWords != null && m.id != null && (
                            <button
                              type="button"
                              className="cons-toggle"
                              aria-expanded={revealedText != null}
                              aria-label="What it said"
                              title={revealedText != null ? 'Hide what it said' : 'Show what it said'}
                              onClick={(e) => {
                                e.stopPropagation();
                                useRedactionsStore.getState().toggleRevealed(Number(m.id!));
                              }}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                verticalAlign: 'middle',
                                marginLeft: '4px',
                                padding: '1px 3px',
                                borderRadius: '4px',
                                border: '1px solid transparent',
                                background: 'transparent',
                                color: 'var(--fg-muted)',
                                cursor: 'pointer',
                              }}
                            >
                              {revealedText != null ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                            </button>
                          )}
                          {revealedText != null && (
                            <div
                              className="deleted-words"
                              style={{
                                marginTop: '3px',
                                paddingLeft: '8px',
                                borderLeft: '2px solid var(--border)',
                                color: 'var(--fg-muted)',
                                fontStyle: effectiveType === 'action' && actionItalic ? 'italic' : 'normal',
                                opacity: 0.9,
                              }}
                            >
                              {effectiveType === 'action' && relayed ? `${displayNick} ` : ''}
                              <LinkedText text={revealedText} networkId={buffer.networkId} />
                            </div>
                          )}
                        </>
                      ) : m.type === 'mode' ? (
                        <>
                          {renderInteractiveNick(m.nick || '')}
                          {describeMode((m as any).modes, String((m as any).text ?? ''), modeWords).map(
                            (seg, si) =>
                              seg.t === 'nick' ? (
                                <React.Fragment key={si}>{renderInteractiveNick(seg.nick)}</React.Fragment>
                              ) : (
                                <React.Fragment key={si}>{seg.text}</React.Fragment>
                              ),
                          )}
                        </>
                      ) : (
                        <LinkedText text={text} networkId={buffer.networkId} />
                      )}
                    </span>
                  </div>

                  {!redaction && (effectiveType === 'message' || effectiveType === 'action') && (
                    <MessageAttachments text={text} />
                  )}

                  {reactionGroups.length > 0 && !redaction && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginTop: '4px' }}>
                      {reactionGroups.map((g) => (
                        <button
                          key={g.value}
                          type="button"
                          title={g.nicks.join(', ')}
                          onClick={() => {
                            if (buffer.networkId != null && m.id != null) {
                              useReactionsStore
                                .getState()
                                .toggle(buffer.networkId, buffer.target, Number(m.id), g.value);
                            }
                          }}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            padding: '1px 6px',
                            borderRadius: '10px',
                            border: `1px solid ${g.mine ? 'var(--accent)' : 'var(--border)'}`,
                            background: g.mine ? 'rgba(100,150,255,0.12)' : 'var(--bg-soft)',
                            color: 'var(--fg)',
                            fontSize: '0.78em',
                            cursor: 'pointer',
                          }}
                        >
                          <span>{g.value}</span>
                          <span>{g.nicks.length}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {!isSystemEvent && !redaction && m.id != null && (
                <div
                  className="msg-hover-actions"
                  style={{
                    position: 'absolute',
                    top: '-10px',
                    right: '8px',
                    opacity: 0,
                    transition: 'opacity 0.12s',
                    display: 'flex',
                    gap: '2px',
                    background: 'var(--bg-soft)',
                    border: '1px solid var(--border)',
                    borderRadius: '5px',
                    padding: '2px',
                  }}
                >
                  {canReplyRow && (
                    <button
                      type="button"
                      title="Reply"
                      className="icon-btn"
                      onClick={() =>
                        useRepliesStore.getState().start(bufKeyStr, {
                          messageId: Number(m.id),
                          nick: displayNick,
                          type: effectiveType,
                          text: replyExcerpt(text),
                          self: displaySelf,
                        })
                      }
                    >
                      <Reply size={13} />
                    </button>
                  )}
                  {canReactRow && (
                    <button
                      type="button"
                      title="Add reaction"
                      className="icon-btn"
                      onClick={() => onOpenReactionPicker(m)}
                    >
                      <SmilePlus size={13} />
                    </button>
                  )}
                  <button
                    type="button"
                    title={isBookmarked ? 'Remove bookmark' : 'Bookmark'}
                    className="icon-btn"
                    style={{ color: isBookmarked ? 'var(--accent)' : undefined }}
                    onClick={() => void useBookmarksStore.getState().toggle(Number(m.id))}
                  >
                    <Bookmark size={13} fill={isBookmarked ? 'currentColor' : 'none'} />
                  </button>
                  <button
                    type="button"
                    title="Copy text"
                    className="icon-btn"
                    onClick={() => void copyTextToClipboard(text)}
                  >
                    <Copy size={13} />
                  </button>
                  {canDeleteRow && (
                    <button
                      type="button"
                      title="Delete message"
                      className="icon-btn"
                      style={{ color: 'var(--bad)' }}
                      onClick={() =>
                        useRedactionsStore.getState().openPrompt({
                          id: Number(m.id),
                          networkId: buffer.networkId,
                          target: (m as any).sentTo?.target || buffer.target,
                          nick: displayNick || m.nick || '',
                          text: String((m as any).text ?? m.body ?? ''),
                        })
                      }
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {!buffer.detached &&
          (netState?.sendPending ?? [])
            .filter((p) => p.target.toLowerCase() === buffer.target.toLowerCase())
            .map((p) => (
              <div
                key={`pending-${p.id}`}
                style={{
                  padding: isCompactLayout ? '2px 6px' : '6px 8px',
                  opacity: 0.55,
                  display: 'flex',
                  alignItems: 'baseline',
                  gap: '8px',
                  fontStyle: p.kind === 'action' && actionItalic ? 'italic' : 'normal',
                }}
              >
                {showTimestamps && p.at && timeFmt && (
                  <span style={{ color: 'var(--time-fg)', fontSize: '0.78em', flexShrink: 0 }}>
                    {formatTimestamp(p.at, timeFmt)}
                  </span>
                )}
                <span
                  style={{
                    color:
                      resolveThemedNickColor(netState?.nick || '', true, {
                        networkId: buffer.networkId,
                      }) || undefined,
                    fontWeight: 600,
                  }}
                >
                  {p.kind === 'action' ? `* ${netState?.nick || 'you'}` : `<${netState?.nick || 'you'}>`}
                </span>
                <span
                  style={{
                    color: 'var(--self-fg, var(--fg))',
                    wordBreak: 'break-word',
                    flex: 1,
                    minWidth: 0,
                  }}
                >
                  {p.text}
                </span>
                <span style={{ fontSize: '0.75em', color: 'var(--fg-muted)', flexShrink: 0 }}>
                  sending…
                </span>
              </div>
            ))}
      </div>

      <ContextMenu
        open={nickCtx.open}
        x={nickCtx.x}
        y={nickCtx.y}
        onClose={() => setNickCtx((c) => ({ ...c, open: false }))}
        items={(() => {
          if (!nickCtx.open || !nickCtx.nick) return [];
          const nid = buffer.networkId;
          const items: ContextMenuItem[] = [
            {
              label: `Reply / Address ${nickCtx.nick}`,
              onClick: () =>
                useDesktopUiStore.getState().insertIntoComposer(`${nickCtx.nick}: `),
            },
            {
              label: 'Copy Nickname',
              onClick: () => {
                void navigator.clipboard?.writeText(nickCtx.nick).catch(() => {});
              },
            },
          ];

          if (nickCtx.relayBot && nid != null) {
            const innerMarked = useRelayBotsStore.getState().isRelay(nid, nickCtx.nick);
            const outerMarked = useRelayBotsStore.getState().isRelay(nid, nickCtx.relayBot);
            items.push({ divider: true });
            if (!nickCtx.isNamedRelay) {
              items.push(
                {
                  label: innerMarked ? `Unmark relay bot (${nickCtx.nick})` : 'Mark relay bot',
                  onClick: () =>
                    useRelayBotsStore.getState().setRelay(nid, nickCtx.nick, !innerMarked),
                },
                {
                  label: outerMarked
                    ? `Unmark ${nickCtx.relayBot} as relay bot`
                    : `Mark ${nickCtx.relayBot} as relay bot`,
                  onClick: () =>
                    useRelayBotsStore.getState().setRelay(nid, nickCtx.relayBot!, !outerMarked),
                },
              );
            }
            items.push({
              label: `View Bot Profile (${nickCtx.relayBot})…`,
              onClick: () => useWhoisStore.getState().request(nid, nickCtx.relayBot!),
            });
          } else if (nid != null) {
            if (!nickCtx.isSelf) {
              items.push({
                label: 'Open DM',
                onClick: () => useBuffersStore.getState().openDm(nid, nickCtx.nick),
              });
            }
            items.push({
              label: 'Whois…',
              onClick: () => useWhoisStore.getState().request(nid, nickCtx.nick),
            });
            if (!nickCtx.isSelf) {
              const marked = useRelayBotsStore.getState().isRelay(nid, nickCtx.nick);
              items.push(
                { divider: true },
                {
                  label: marked ? 'Unmark relay bot' : 'Mark as relay bot',
                  onClick: () =>
                    useRelayBotsStore.getState().setRelay(nid, nickCtx.nick, !marked),
                },
                buildIgnoreSubmenuItem(nid, nickCtx.nick),
              );
            }
          }
          return items;
        })()}
      />

      <ContextMenu
        open={msgCtx.open}
        x={msgCtx.x}
        y={msgCtx.y}
        onClose={() => setMsgCtx((c) => ({ ...c, open: false }))}
        items={(() => {
          if (!msgCtx.open) return [];
          const items: ContextMenuItem[] = [];
          const nid = buffer.networkId;

          if (msgCtx.selectedText.trim()) {
            items.push({
              label: 'Copy Selected Text',
              onClick: () => void copyTextToClipboard(msgCtx.selectedText),
            });
          }

          if (msgCtx.linkUrl) {
            items.push(
              {
                label: 'Open Link',
                onClick: () => openExternalUrl(msgCtx.linkUrl!),
              },
              {
                label: 'Copy Link',
                onClick: () => void copyTextToClipboard(msgCtx.linkUrl!),
              },
            );
          }

          if (msgCtx.channelTarget && nid != null) {
            const chan = msgCtx.channelTarget;
            const existingBuf = useBuffersStore.getState().findByTarget(nid, chan);
            items.push(
              {
                label: existingBuf?.joined ? `Open ${chan}` : `Join ${chan}`,
                onClick: () => useBuffersStore.getState().joinOrToast(nid, chan),
              },
              {
                label: `Copy ${chan}`,
                onClick: () => void copyTextToClipboard(chan),
              },
            );
          }

          if (msgCtx.text) {
            if (items.length > 0) items.push({ divider: true });
            items.push({
              label: 'Copy Message',
              onClick: () => void copyTextToClipboard(msgCtx.text!),
            });
            if (msgCtx.msg) {
              const rawMsg = msgCtx.msg;
              const formatted = messageLogLine(
                {
                  type: msgCtx.effectiveType || rawMsg.type,
                  nick: msgCtx.displayNick ?? rawMsg.nick,
                  text: msgCtx.text ?? String((rawMsg as any).text ?? rawMsg.body ?? ''),
                  time: String((rawMsg as any).time || rawMsg.createdAt || ''),
                  newNick: (rawMsg as any).newNick,
                  kicked: (rawMsg as any).kicked,
                  invited: (rawMsg as any).invited,
                  modes: (rawMsg as any).modes,
                  redaction: useRedactionsStore.getState().get(rawMsg as any),
                  relaySource: msgCtx.relaySource ?? null,
                  relayBot: msgCtx.relayBot,
                  statusmsg: (rawMsg as any).statusmsg,
                  private: Boolean((rawMsg as any).private),
                  target: buffer.target,
                  addressedText: (rawMsg as any).addressedText,
                },
                {
                  time: (iso) => (iso ? formatTimestamp(iso, timeFmt || 'HH:mm:ss') : ''),
                  prefix: (lm) => eventMark(lm.type),
                  nickPrefix: () => '',
                  hostSuffix: () => '',
                  accountSuffix: () => '',
                  newMask: () => '',
                  modeWords,
                },
              );
              items.push({
                label: 'Copy Line',
                onClick: () => void copyTextToClipboard(formatted),
              });
            }
          }

          if (!msgCtx.isSystemEvent && !msgCtx.isRedacted && msgCtx.msg) {
            items.push({ divider: true });
            if (msgCtx.canReplyRow && msgCtx.msg.id != null) {
              items.push({
                label: 'Reply',
                onClick: () =>
                  useRepliesStore.getState().start(bufKeyStr, {
                    messageId: Number(msgCtx.msg!.id),
                    nick: msgCtx.displayNick || '',
                    type: msgCtx.effectiveType || msgCtx.msg!.type,
                    text: replyExcerpt(msgCtx.text || ''),
                    self: Boolean(msgCtx.displaySelf),
                  }),
              });
            }
            if (msgCtx.text) {
              items.push({
                label: 'Quote in Composer',
                onClick: () =>
                  useDesktopUiStore
                    .getState()
                    .insertIntoComposer(
                      `> ${msgCtx.displayNick ? `<${msgCtx.displayNick}> ` : ''}${msgCtx.text}\n`,
                    ),
              });
            }
            if (msgCtx.canReactRow) {
              items.push({
                label: 'Add Reaction…',
                onClick: () => onOpenReactionPicker(msgCtx.msg!),
              });
            }
            if (msgCtx.msg.id != null) {
              items.push({
                label: msgCtx.isBookmarked ? 'Remove Bookmark' : 'Bookmark Message',
                onClick: () => void useBookmarksStore.getState().toggle(Number(msgCtx.msg!.id)),
              });
            }
            if (msgCtx.canDeleteRow && msgCtx.msg.id != null && nid != null) {
              items.push({
                label: 'Delete Message',
                danger: true,
                onClick: () =>
                  useRedactionsStore.getState().openPrompt({
                    id: Number(msgCtx.msg!.id),
                    networkId: nid,
                    target: (msgCtx.msg as any).sentTo?.target || buffer.target,
                    nick: msgCtx.displayNick || msgCtx.msg!.nick || '',
                    text: String((msgCtx.msg as any).text ?? msgCtx.msg!.body ?? ''),
                  }),
              });
            }
          }

          if (msgCtx.displayNick && nid != null && !msgCtx.isSystemEvent && !msgCtx.relayBot) {
            items.push({ divider: true });
            if (!msgCtx.displaySelf) {
              items.push({
                label: `Open DM with ${msgCtx.displayNick}`,
                onClick: () => useBuffersStore.getState().openDm(nid, msgCtx.displayNick!),
              });
            }
            items.push({
              label: `Whois ${msgCtx.displayNick}…`,
              onClick: () => useWhoisStore.getState().request(nid, msgCtx.displayNick!),
            });
            if (!msgCtx.displaySelf) {
              items.push(buildIgnoreSubmenuItem(nid, msgCtx.displayNick));
            }
          }

          if (items.length > 0) items.push({ divider: true });
          items.push({
            label: 'Select All',
            onClick: () => {
              if (!scrollRef.current || typeof window === 'undefined') return;
              const range = document.createRange();
              range.selectNodeContents(scrollRef.current);
              const sel = window.getSelection();
              sel?.removeAllRanges();
              sel?.addRange(range);
            },
          });

          return items;
        })()}
      />

      {unreadAnchor && (
        <div
          data-testid="jump-unread-pill"
          style={{
            position: 'absolute',
            top: '12px',
            right: '18px',
            zIndex: 10,
            display: 'inline-flex',
            alignItems: 'center',
            borderRadius: '16px',
            border: '1px solid var(--warn)',
            background: 'var(--bg-soft)',
            color: 'var(--warn)',
            boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
            overflow: 'hidden',
          }}
        >
          <button
            type="button"
            onClick={() => useScrollStateStore.getState().requestScrollToUnread()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '6px 10px 6px 12px',
              border: 'none',
              background: 'transparent',
              color: 'var(--warn)',
              fontWeight: 600,
              fontSize: '0.82em',
              cursor: 'pointer',
            }}
          >
            {unreadAnchor === 'down' ? <ArrowDown size={14} /> : <ArrowUp size={14} />}
            <span>Jump to unread</span>
          </button>
          <button
            type="button"
            title="Dismiss"
            aria-label="Dismiss jump to unread"
            onClick={() => {
              unreadDismissedRef.current = true;
              useScrollStateStore.getState().setUnreadAnchor(null);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              padding: '6px 10px 6px 4px',
              border: 'none',
              borderLeft: '1px solid color-mix(in srgb, var(--warn) 30%, transparent)',
              background: 'transparent',
              color: 'var(--fg-muted)',
              cursor: 'pointer',
            }}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {showJumpBottom && (
        <button
          type="button"
          onClick={() => {
            if (buffer.detached) {
              useBuffersStore.getState().reattachToLive(buffer.networkId, buffer.target);
            } else if (scrollRef.current) {
              scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
              useBuffersStore.getState().pruneToLiveCap(buffer.networkId, buffer.target);
            }
          }}
          style={{
            position: 'absolute',
            bottom: '14px',
            right: '18px',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            padding: '6px 12px',
            borderRadius: '16px',
            border: '1px solid var(--border)',
            background: 'var(--bg-soft)',
            color: 'var(--accent)',
            fontWeight: 600,
            fontSize: '0.82em',
            cursor: 'pointer',
            boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
          }}
        >
          <ArrowDown size={14} />
          {buffer.detached
            ? `Return to present${buffer.liveDuringDetach > 0 ? ` (${buffer.liveDuringDetach})` : ''}`
            : 'Jump to bottom'}
        </button>
      )}

      {dragOver && (
        <div
          style={{
            position: 'absolute',
            inset: '8px',
            background: 'rgba(0,0,0,0.7)',
            border: '2px dashed var(--accent)',
            borderRadius: '8px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '8px',
            color: 'var(--accent)',
            pointerEvents: 'none',
            zIndex: 20,
          }}
        >
          <Upload size={32} />
          <strong>Drop file to upload &amp; insert link</strong>
        </div>
      )}
    </div>
  );
};
