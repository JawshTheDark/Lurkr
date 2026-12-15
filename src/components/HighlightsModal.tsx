// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import React, { useEffect, useMemo } from 'react';
import { Bell, Loader2 } from 'lucide-react';
import { AppModal } from './AppModal';
import { useHighlightsStore } from '../stores/highlights';
import { useBuffersStore, type Buffer } from '../stores/buffers';
import { useRelayBotsStore } from '../stores/relayBots';
import { jumpToMessage } from '../lib/jumpToMessage';
import { formatTime } from '../utils/timestamp';

interface HighlightsModalProps {
  open: boolean;
  onClose: () => void;
}

export const HighlightsModal: React.FC<HighlightsModalProps> = ({ open, onClose }) => {
  const items = useHighlightsStore((s) => s.items);
  const loading = useHighlightsStore((s) => s.loading);
  const hasMore = useHighlightsStore((s) => s.hasMore);
  const loaded = useHighlightsStore((s) => s.loaded);
  const buffersMap = useBuffersStore((s) => s.buffers);
  const relayBotsByKey = useRelayBotsStore((s) => s.byKey);
  void relayBotsByKey;

  const buffersById = useMemo(() => {
    const map = new Map<number, Buffer>();
    for (const b of Object.values(buffersMap)) {
      if (b.id != null) map.set(b.id, b);
    }
    return map;
  }, [buffersMap]);

  const isUnread = (item: (typeof items)[number]) => {
    if ((item.kind && item.kind !== 'highlight') || item.target.startsWith(':server:')) return false;
    const buf =
      item.bufferId != null
        ? buffersById.get(item.bufferId)
        : useBuffersStore.getState().findByTarget(item.networkId, item.target);
    return Boolean(buf && item.id > (buf.lastReadId ?? 0));
  };

  useEffect(() => {
    if (open) {
      useHighlightsStore.getState().markSeen();
      if (!loaded) {
        useHighlightsStore.getState().fetchInitial();
      }
    }
  }, [open, loaded]);

  return (
    <AppModal open={open} onClose={onClose} title="Highlights & Mentions" maxWidth="max-w-xl">
      <div className="max-h-96 overflow-y-auto space-y-2">
        {loading && items.length === 0 && (
          <div className="flex items-center justify-center py-10 text-xs text-[var(--text-muted)] gap-2">
            <Loader2 className="w-4 h-4 animate-spin" /> Loading highlights...
          </div>
        )}
        {!loading && items.length === 0 && (
          <div className="py-10 text-center text-xs text-[var(--text-muted)] flex flex-col items-center gap-2">
            <Bell className="w-6 h-6 opacity-40" />
            <span>No highlights yet.</span>
          </div>
        )}
        {items.map((item) => {
          const relayed = useRelayBotsStore.getState().unwrap(item.networkId, {
            type: item.type || 'message',
            nick: item.nick,
            text: item.text,
            relay: (item as any).relay,
          });
          const displayNick = relayed ? relayed.nick : item.nick;
          const displayText = relayed ? relayed.text : item.text;
          const unread = isUnread(item);
          return (
            <button
              key={`${item.kind || 'h'}-${item.id}`}
              type="button"
              onClick={() =>
                jumpToMessage({
                  networkId: item.networkId,
                  target: item.target,
                  messageId: Number((item as any).messageId ?? item.id),
                  onAfterActivate: onClose,
                })
              }
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-2 text-left hover:border-[var(--accent)] cursor-pointer transition-colors"
            >
              <div className="flex items-center justify-between gap-2 text-xs mb-0.5">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)] min-w-0">
                  {unread && (
                    <span
                      className="inline-block w-2 h-2 rounded-full bg-[var(--accent)] shrink-0"
                      title="Unread highlight"
                      aria-label="Unread highlight"
                    />
                  )}
                  <span className="truncate">
                    {displayNick}{' '}
                    <span className="font-normal text-[var(--text-muted)]">in {item.target}</span>
                  </span>
                </span>
                <span className="text-[11px] text-[var(--text-muted)] shrink-0">
                  {formatTime(item.createdAt || item.time || '')}
                </span>
              </div>
              <div className="text-xs text-[var(--text-secondary)] break-words">
                {relayed?.source && (
                  <span className="text-[var(--text-muted)] mr-1" title={`Relayed via ${item.nick}`}>
                    [{relayed.source}]
                  </span>
                )}
                {relayed?.action ? `* ${displayNick} ${displayText}` : displayText}
              </div>
            </button>
          );
        })}
        {hasMore && items.length > 0 && (
          <button
            type="button"
            disabled={loading}
            onClick={() => useHighlightsStore.getState().fetchMore()}
            className="w-full rounded-lg border border-[var(--border)] py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          >
            {loading ? 'Loading...' : 'Load more'}
          </button>
        )}
      </div>
    </AppModal>
  );
};
