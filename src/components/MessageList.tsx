// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  Copy,
  Lock,
  MessageSquare,
  Reply,
  SmilePlus,
  Trash2,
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
import { useThreadsStore } from '../stores/threads';
import { useUploadsStore } from '../stores/uploads';
import { useAuthStore } from '../stores/auth';
import { useRelayBotsStore } from '../stores/relayBots';
import { useWhoisStore } from '../stores/whois';
import { useDesktopUiStore } from '../stores/desktopUi';
import { useScrollStateStore } from '../stores/scrollState';
import { socketSend } from '../services/socketBus';
import { formatTimestamp, formatDate } from '../utils/timestamp';
import { copyTextToClipboard } from '../utils/clipboard';
import { openExternalUrl } from '../lib/externalUrl';
import { resolveThemedNickColor } from '../lib/nickTheme';
import { theirTimeTitle } from '../utils/timeZone';
import { buildIgnoreSubmenuItem } from '../lib/ignoreMenu';
import { jumpToMessage } from '../lib/jumpToMessage';
import { hiddenAsThreadReply } from '../lib/threadHide';
import { setUnreadDividerShown } from '../lib/unreadDivider';
import { replyExcerpt, stripReplyAddress } from '../utils/replyText';
import { isChannelTarget } from '../shared/channels';
import { currentLayoutValue } from '../shared/settingsRenames';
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
  const bookmarkedIds = useBookmarksStore((s) => s.bookmarkedIds);
  const relayBotsByKey = useRelayBotsStore((s) => s.byKey);
  const nickMetaByKey = useNickMetadataStore((s) => s.byKey);
  const globalIgnores = useIgnoresStore((s) => s.global);
  const byNetworkIgnores = useIgnoresStore((s) => s.byNetwork);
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
    text?: string;
    displayNick?: string;
    displaySelf?: boolean;
    relayBot?: string;
    isSystemEvent?: boolean;
    isRedacted?: boolean;
    isBookmarked?: boolean;
    canReplyRow?: boolean;
    canReactRow?: boolean;
    canDeleteRow?: boolean;
    hasThread?: boolean;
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
  const rawLayout = String(settings.effective('look.message.layout') || 'compact');
  const isCompactLayout =
    (currentLayoutValue(rawLayout) ?? (rawLayout === 'standard' ? 'traditional' : 'modern')) ===
    'modern';
  const showTimestamps = settings.effective('look.message.timestamps') !== false;
  const use24h = settings.effective('look.message.timestamp_24h') !== false;
  const showSeconds = settings.effective('look.message.timestamp_seconds') === true;
  const eventMode = String(settings.effective('chat.events.mode') || 'all');
  const threadsEnabled = settings.effective('chat.threads.enabled') === true;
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
      if (threadsEnabled && (m as any).replyTo?.root && !(m as any).thread) {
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
    threadsEnabled,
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

      const threadsHere = threadsEnabled && isChannelTarget(buffer.target);
      const hiddenMsg = buffer.messages.find((x) => Number(x.id) === targetId);
      if (hiddenMsg && hiddenAsThreadReply(hiddenMsg as any, threadsHere) && buffer.id != null) {
        handledJumpNonceRef.current = jumpNonce;
        useDesktopUiStore.getState().consumeMessageJump(jumpNonce);
        useThreadsStore
          .getState()
          .open(buffer.id, String((hiddenMsg as any).replyTo.root), targetId);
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
    threadsEnabled,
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
      const token = useBuffersStore.getState().loadAround(targetNetId, targetName, dividerAfterId);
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
    return text;
  };

  let lastDay = '';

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

        {visibleMessages.map((m, idx) => {
          const timeStr = String((m as any).time || m.createdAt || '');
          const day = timeStr ? formatDate(timeStr) : '';
          const showDay = day && day !== lastDay;
          if (day) lastDay = day;

          const isUnreadBoundary = idx === unreadDividerBeforeIdx;

          const redaction = useRedactionsStore.getState().get(m as any);
          void redactionsByMsg;
          void relayBotsByKey;
          void nickMetaByKey;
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
            m.type === 'ctcp';

          const relayed =
            buffer.networkId != null
              ? useRelayBotsStore.getState().unwrap(buffer.networkId, {
                  type: m.type,
                  nick: m.nick,
                  self: !!(m as any).self,
                  text: String((m as any).text ?? m.body ?? ''),
                })
              : null;
          const displayNick = relayed ? relayed.nick : m.nick || '';
          const displaySelf = relayed
            ? useNetworksStore.getState().isOwnNick(buffer.networkId, relayed.nick)
            : !!(m as any).self;
          const relayBot = relayed ? m.nick : undefined;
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
            authorMeta?.tz && !isSystemEvent && timeStr
              ? theirTimeTitle(shownNickLabel || displayNick, timeStr, authorMeta.tz, !use24h)
              : undefined;

          const replyTo = (m as any).replyTo;
          const parentRelayed =
            replyTo?.parent && buffer.networkId != null
              ? useRelayBotsStore.getState().unwrap(buffer.networkId, replyTo.parent)
              : null;
          const parentNick = parentRelayed ? parentRelayed.nick : replyTo?.parent?.nick;
          const parentText = parentRelayed ? parentRelayed.text : replyTo?.parent?.text;

          let text = relayed ? relayed.text : renderMessageText(m);
          if (replyTo?.parent && m.type === 'message' && parentNick) {
            const stripped = stripReplyAddress(text, parentNick);
            text =
              stripped === text && parentRelayed && replyTo.parent.nick
                ? stripReplyAddress(text, replyTo.parent.nick)
                : stripped;
          }

          const threadStats = (m as any).thread;
          const isHighlight = !!(m as any).matched && !nohilightIds.has(m);
          const isAlt = idx % 2 === 1;
          const isJumpGlow = glowTarget != null && m.id != null && Number(m.id) === glowTarget.messageId;
          const isVirtualTarget = buffer.target.startsWith(':');
          const keptNotice = Boolean((m as any).sentTo && (m as any).self && m.type === 'notice');
          const canReplyRow = !isSystemEvent && !redaction && m.id != null && sup.reply && buffer.networkId != null && !isVirtualTarget;
          const canReactRow = !isSystemEvent && !redaction && m.id != null && sup.react && !isVirtualTarget;
          const canDeleteRow =
            !isSystemEvent &&
            !redaction &&
            m.id != null &&
            sup.redact &&
            (m as any).self &&
            buffer.networkId != null &&
            (m.type === 'message' || m.type === 'action' || m.type === 'notice') &&
            (!isVirtualTarget || keptNotice);
          const hasThread =
            !isSystemEvent &&
            !redaction &&
            threadsEnabled &&
            !isVirtualTarget &&
            buffer.id != null &&
            Boolean((m as any).msgid);

          return (
            <React.Fragment key={m.id ?? `local-${idx}`}>
              {isUnreadBoundary && (
                <div
                  ref={unreadDividerRef}
                  className="unread-divider"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    margin: '6px 0',
                    color: 'var(--bad)',
                    fontSize: '0.75em',
                    fontWeight: 600,
                  }}
                >
                  <div style={{ flex: 1, height: '1px', background: 'var(--bad)' }} />
                  <span>New messages</span>
                  <div style={{ flex: 1, height: '1px', background: 'var(--bad)' }} />
                </div>
              )}

              {showDay && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                    margin: '10px 0',
                    color: 'var(--fg-muted)',
                    fontSize: '0.78em',
                  }}
                >
                  <div style={{ flex: 1, height: '1px', background: 'var(--border)' }} />
                  <span>{day}</span>
                  <div style={{ flex: 1, height: '1px', background: 'var(--border)' }} />
                </div>
              )}

              <div
                data-msg-id={m.id != null ? String(m.id) : undefined}
                className={`msg-row ${isAlt ? 'msg-alt' : ''} ${isHighlight ? 'msg-highlight' : ''} ${isJumpGlow ? 'msg-jump-glow' : ''}`}
                onContextMenu={(e) =>
                  openChannelMenu(e, {
                    msg: m,
                    text,
                    displayNick,
                    displaySelf,
                    relayBot,
                    isSystemEvent,
                    isRedacted: Boolean(redaction),
                    isBookmarked,
                    canReplyRow,
                    canReactRow,
                    canDeleteRow,
                    hasThread,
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
                          ? 'color-mix(in srgb, var(--buffer-highlight) 12%, transparent)'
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
                  {showTimestamps && timeStr && (
                    <span
                      title={authorTimeTooltip}
                      style={{
                        color: 'var(--fg-muted)',
                        fontSize: '0.78em',
                        flexShrink: 0,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {formatTimestamp(
                        timeStr,
                        use24h
                          ? showSeconds
                            ? 'HH:mm:ss'
                            : 'HH:mm'
                          : showSeconds
                            ? 'h:mm:ss a'
                            : 'h:mm a',
                      )}
                    </span>
                  )}

                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
                      {!isSystemEvent && displayNick && (
                        <span
                          role="button"
                          tabIndex={0}
                          title={relayBot ? `Relayed via ${relayBot}` : displayNick}
                          onClick={(e) => {
                            e.stopPropagation();
                            setMsgCtx((c) => (c.open ? { ...c, open: false } : c));
                            setNickCtx({
                              open: true,
                              x: e.clientX,
                              y: e.clientY,
                              nick: displayNick,
                              relayBot,
                              isSelf: displaySelf,
                            });
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setMsgCtx((c) => (c.open ? { ...c, open: false } : c));
                            setNickCtx({
                              open: true,
                              x: e.clientX,
                              y: e.clientY,
                              nick: displayNick,
                              relayBot,
                              isSelf: displaySelf,
                            });
                          }}
                          style={{
                            color:
                              resolveThemedNickColor(displayNick, displaySelf, {
                                networkId: buffer.networkId,
                                relayed: Boolean(relayed),
                              }) || undefined,
                            fontWeight: 600,
                            flexShrink: 0,
                            cursor: 'pointer',
                          }}
                        >
                          {m.type === 'action' ? `* ${shownNickLabel}` : `<${shownNickLabel}>`}
                        </span>
                      )}

                      <span
                        style={{
                          color:
                            m.type === 'e2e' && (m as any).level === 'warn'
                              ? 'var(--warn)'
                              : isSystemEvent
                                ? 'var(--fg-muted)'
                                : isAlt && !isHighlight
                                  ? 'var(--alt-fg)'
                                  : 'var(--fg)',
                          fontStyle: m.type === 'action' || redaction ? 'italic' : 'normal',
                          opacity: redaction ? 0.6 : 1,
                          wordBreak: 'break-word',
                          flex: 1,
                          minWidth: 0,
                        }}
                      >
                        {(m as any).e2e && !redaction && (
                          <span title="End-to-end encrypted (RPE2E)">
                            <Lock
                              className="w-3 h-3 inline mr-1 opacity-65 align-[-1px]"
                              aria-label="End-to-end encrypted"
                            />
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
                          `[message deleted by ${redaction.by}${redaction.reason ? `: ${redaction.reason}` : ''}]`
                        ) : (
                          <LinkedText text={text} networkId={buffer.networkId} />
                        )}
                      </span>
                    </div>

                    {!redaction && (m.type === 'message' || m.type === 'action') && (
                      <MessageAttachments text={text} />
                    )}

                    {(reactionGroups.length > 0 || (threadsEnabled && threadStats?.count > 0)) && (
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
                        {threadsEnabled && threadStats?.count > 0 && buffer.id != null && (m as any).msgid && (
                          <button
                            type="button"
                            onClick={() => useThreadsStore.getState().open(buffer.id!, (m as any).msgid)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              padding: '1px 8px',
                              borderRadius: '10px',
                              border: '1px solid var(--border)',
                              background: 'var(--bg-soft)',
                              color: 'var(--link)',
                              fontSize: '0.78em',
                              cursor: 'pointer',
                            }}
                          >
                            <MessageSquare size={11} />
                            {threadStats.count} {threadStats.count === 1 ? 'reply' : 'replies'}
                          </button>
                        )}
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
                            type: m.type,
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
                    {hasThread && (
                      <button
                        type="button"
                        title="Open thread"
                        className="icon-btn"
                        onClick={() => {
                          useThreadsStore.getState().setWantComposer(true);
                          useThreadsStore.getState().open(buffer.id!, (m as any).msgid);
                        }}
                      >
                        <MessageSquare size={13} />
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
                          socketSend({
                            type: 'redact',
                            networkId: buffer.networkId,
                            target: (m as any).sentTo?.target || buffer.target,
                            messageId: Number(m.id),
                          })
                        }
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                )}
              </div>
            </React.Fragment>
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
                  fontStyle: p.kind === 'action' ? 'italic' : 'normal',
                }}
              >
                {showTimestamps && p.at && (
                  <span style={{ color: 'var(--fg-muted)', fontSize: '0.78em', flexShrink: 0 }}>
                    {formatTimestamp(
                      p.at,
                      use24h ? (showSeconds ? 'HH:mm:ss' : 'HH:mm') : showSeconds ? 'h:mm:ss a' : 'h:mm a',
                    )}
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
                <span style={{ color: 'var(--fg)', wordBreak: 'break-word', flex: 1, minWidth: 0 }}>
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
            items.push(
              { divider: true },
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
              {
                label: `View Bot Profile (${nickCtx.relayBot})…`,
                onClick: () => useWhoisStore.getState().request(nid, nickCtx.relayBot!),
              },
            );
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
            if (msgCtx.displayNick) {
              const formatted =
                msgCtx.msg?.type === 'action'
                  ? `* ${msgCtx.displayNick} ${msgCtx.text}`
                  : `<${msgCtx.displayNick}> ${msgCtx.text}`;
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
                    type: msgCtx.msg!.type,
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
            if (msgCtx.hasThread && buffer.id != null && (msgCtx.msg as any).msgid) {
              items.push({
                label: 'Open Thread',
                onClick: () => {
                  useThreadsStore.getState().setWantComposer(true);
                  useThreadsStore.getState().open(buffer.id!, (msgCtx.msg as any).msgid);
                },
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
                  socketSend({
                    type: 'redact',
                    networkId: nid,
                    target: (msgCtx.msg as any).sentTo?.target || buffer.target,
                    messageId: Number(msgCtx.msg!.id),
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
