// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { useSyncExternalStore } from 'react';
import { resolveWsBaseUrl } from '../api';
import { registerSocketSenders, type AckResult, type SendWithAckOpts } from './socketBus';
import { WS_CLOSE_SESSION_REVOKED } from '../shared/wsCloseCodes';
import { isChannelTarget } from '../shared/channels';
import { seenEventCursor, setSeenEventCursor } from '../lib/seenEventCursor';
import { bufferClosed, applyBufferRenamed } from '../lib/bufferLifecycle';
import { flushMarkRead, resetMarkRead } from '../lib/markReadQueue';
import { parseDh1080 } from '../lib/fish/dh1080';
import { sameName } from '../utils/foldName';
import { previewableEventTexts } from '../utils/previewEvents';
import { makeClientId } from '../utils/clientId';
import { primePreviews } from '../hooks/useLinkPreview';
import { notifyForEvent, playSound } from './notifier';
import { useAuthStore } from '../stores/auth';
import { useAvatarSetsStore } from '../stores/avatarSets';
import { useBookmarksStore } from '../stores/bookmarks';
import { useBufferNumbersStore } from '../stores/bufferNumbers';
import {
  useBuffersStore,
  resetNamesAsked,
  clearNamesAskedForChannel,
  clearNamesAskedForNetwork,
} from '../stores/buffers';
import { useCategoriesStore, type Category, type SectionFolds } from '../stores/categories';
import { useChanlistStore } from '../stores/chanlist';
import { useChannelNotifyStore } from '../stores/channelNotify';
import { useConfigStore } from '../stores/config';
import { useDataExportStore } from '../stores/dataExport';
import { useDccStore } from '../stores/dcc';
import { useDraftStore, pendingReplyFrom } from '../stores/drafts';
import { useFavoritesStore } from '../stores/favorites';
import { useFishTargetsStore } from '../stores/fishTargets';
import { useLocalFishKeysStore } from '../stores/localFishKeys';
import { useHighlightRulesStore } from '../stores/highlightRules';
import { useHighlightsStore } from '../stores/highlights';
import { useIgnoresStore } from '../stores/ignores';
import { useInputHistoryStore } from '../stores/inputHistory';
import { useNetworksStore } from '../stores/networks';
import { useNickMetadataStore } from '../stores/nickMetadata';
import { useNickNotesStore } from '../stores/nickNotes';
import { useNicklistCollapseStore } from '../stores/nicklistCollapse';
import { usePinsStore } from '../stores/pins';
import { useReactionsStore } from '../stores/reactions';
import { useRedactionsStore } from '../stores/redactions';
import { useRelayBotsStore } from '../stores/relayBots';
import { useSettingsStore } from '../stores/settings';
import { useThemesStore } from '../stores/themes';
import { useToastsStore } from '../stores/toasts';
import { useUploadsStore } from '../stores/uploads';
import { useWhoisStore } from '../stores/whois';
import { useAliasesStore } from '../stores/aliases';

type AckResolver = (result: AckResult) => void;

export interface SocketConnectionState {
  connected: boolean;
  everConnected: boolean;
  openFailures: number;
}

const PROTOCOL_VERSION = 2;
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 30_000;
const RECONNECT_STABLE_MS = 60_000;
const ACK_TIMEOUT_MS = 8000;
const HIDDEN_RESNAPSHOT_MS = 30_000;
const LIVENESS_PROBE_TIMEOUT_MS = 10_000;
const CONNECT_TIMEOUT_MS = 10_000;
const BACKGROUND_LOSS_GRACE_MS = 15_000;

let socket: WebSocket | null = null;
let socketListeners: AbortController | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempts = 0;
let socketOpenedAt: number | null = null;
let hiddenSince: number | null = null;
let visibilityWired = false;
let connectTimer: ReturnType<typeof setTimeout> | null = null;
let socketStartedHidden = false;
let socketOpenedVisible = false;
let socketReturnedAt: number | null = null;
let lastLossInBackground = false;
let livenessProbeTimer: ReturnType<typeof setTimeout> | null = null;
let pendingProbe: { socket: WebSocket; answered: boolean } | null = null;
let isConnected = false;
let hasEverConnected = false;
let consecutiveOpenFailures = 0;
let connectionSnapshot: SocketConnectionState = {
  connected: false,
  everConnected: false,
  openFailures: 0,
};
const SERVER_SNAPSHOT: SocketConnectionState = {
  connected: false,
  everConnected: false,
  openFailures: 0,
};

const connectedListeners = new Set<() => void>();
const openHandlers = new Set<() => void>();
const ircEventListeners = new Set<(event: any) => void>();
const pendingAcks = new Map<string, AckResolver>();
const dccOfferToasts = new Map<string, number>();
const serverHistoryDepth = new Map<number, number>();
const serverVersionProbeSent = new Set<number>();

function notifyConnectionListeners(): void {
  connectionSnapshot = {
    connected: isConnected,
    everConnected: hasEverConnected,
    openFailures: consecutiveOpenFailures,
  };
  for (const l of connectedListeners) l();
}

function setConnected(val: boolean): void {
  if (isConnected === val) return;
  isConnected = val;
  notifyConnectionListeners();
}

function setEverConnected(val: boolean): void {
  if (hasEverConnected === val) return;
  hasEverConnected = val;
  notifyConnectionListeners();
}

function setOpenFailures(val: number): void {
  if (consecutiveOpenFailures === val) return;
  consecutiveOpenFailures = val;
  notifyConnectionListeners();
}

export function getSocketConnected(): boolean {
  return isConnected;
}

export function getConnectionState(): SocketConnectionState {
  return connectionSnapshot;
}

export function useSocketConnected(): boolean {
  return useSyncExternalStore(
    (cb) => {
      connectedListeners.add(cb);
      return () => connectedListeners.delete(cb);
    },
    getSocketConnected,
    () => false,
  );
}

export function useConnectionState(): SocketConnectionState {
  return useSyncExternalStore(
    (cb) => {
      connectedListeners.add(cb);
      return () => connectedListeners.delete(cb);
    },
    getConnectionState,
    () => SERVER_SNAPSHOT,
  );
}

export function onIrcEvent(listener: (event: any) => void): () => void {
  ircEventListeners.add(listener);
  return () => ircEventListeners.delete(listener);
}

export function onSocketOpen(handler: () => void): () => void {
  openHandlers.add(handler);
  return () => openHandlers.delete(handler);
}

function nextReconnectDelay(): number {
  const capped = Math.min(RECONNECT_BASE_MS * 2 ** reconnectAttempts, RECONNECT_MAX_MS);
  return Math.round(capped * (0.75 + Math.random() * 0.5));
}

function wsUrl(): string {
  const base = resolveWsBaseUrl();
  const params = new URLSearchParams({ v: String(PROTOCOL_VERSION) });
  const since = seenEventCursor();
  if (since > 0) params.set('since', String(since));
  return `${base}?${params}`;
}

function trackSeenId(eventId: unknown): void {
  if (typeof eventId === 'number' && eventId > seenEventCursor()) {
    setSeenEventCursor(eventId);
  }
}

function dccOfferKey(networkId: number, from: string): string {
  return `${networkId}::${from.toLowerCase()}`;
}

function dismissDccOfferToast(key: string): void {
  const id = dccOfferToasts.get(key);
  if (id === undefined) return;
  dccOfferToasts.delete(key);
  useToastsStore.getState().dismiss(id);
}

function retireStaleDccOfferToasts(snapshot: any[]): void {
  const pending = new Set<string>();
  for (const net of snapshot || []) {
    for (const nick of net?.dccChatOffers ?? []) pending.add(dccOfferKey(net.networkId, nick));
  }
  for (const key of dccOfferToasts.keys()) {
    if (!pending.has(key)) dismissDccOfferToast(key);
  }
}

function pageHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden;
}

function socketLostInBackground(): boolean {
  if (socketOpenedAt === null || !socketOpenedVisible) return false;
  if (pageHidden()) return true;
  return socketReturnedAt !== null && Date.now() - socketReturnedAt <= BACKGROUND_LOSS_GRACE_MS;
}

function clearConnectTimer(): void {
  if (connectTimer) {
    clearTimeout(connectTimer);
    connectTimer = null;
  }
}

function armLivenessProbe(fresh = false): void {
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  if (!fresh && livenessProbeTimer && pendingProbe?.socket === socket && !pendingProbe.answered) {
    return;
  }
  const probe = { socket, answered: false };
  pendingProbe = probe;
  if (livenessProbeTimer) clearTimeout(livenessProbeTimer);
  livenessProbeTimer = setTimeout(() => {
    livenessProbeTimer = null;
    if (pendingProbe === probe) pendingProbe = null;
    if (pageHidden()) return;
    if (socket === probe.socket && socket.readyState === WebSocket.OPEN && !probe.answered) {
      abandonDeadSocket();
    }
  }, LIVENESS_PROBE_TIMEOUT_MS);
}

type SocketLoss = { lostInBackground: boolean; livedMs: number };

function countLoss({ lostInBackground, livedMs }: SocketLoss): void {
  reconnectAttempts =
    livedMs >= RECONNECT_STABLE_MS || lostInBackground ? 0 : reconnectAttempts + 1;
}

function retireSocket(closeSocket = true): SocketLoss {
  const lostInBackground = socketLostInBackground();
  const livedMs = socketOpenedAt === null ? 0 : Date.now() - socketOpenedAt;
  const online = typeof navigator === 'undefined' || navigator.onLine !== false;
  if (
    socket &&
    socketOpenedAt === null &&
    !hasEverConnected &&
    !socketStartedHidden &&
    !pageHidden() &&
    online
  ) {
    setOpenFailures(consecutiveOpenFailures + 1);
  }
  if (socketOpenedAt !== null) lastLossInBackground = lostInBackground;
  else if (!pageHidden()) lastLossInBackground = false;
  socketOpenedAt = null;
  socketListeners?.abort();
  socketListeners = null;
  if (closeSocket && socket) {
    try {
      socket.close();
    } catch {
      /* ignore */
    }
  }
  socket = null;
  setConnected(false);
  clearConnectTimer();
  if (livenessProbeTimer) {
    clearTimeout(livenessProbeTimer);
    livenessProbeTimer = null;
  }
  pendingProbe = null;
  failAllPendingAcks('connection closed');
  try {
    useBuffersStore.getState().failInFlightHistory();
  } catch {
    /* ignore */
  }
  return { lostInBackground, livedMs };
}

function scheduleReconnect(loss: SocketLoss): void {
  countLoss(loss);
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(
    () => {
      reconnectTimer = null;
      connectSocket();
    },
    loss.lostInBackground && !pageHidden() ? 0 : nextReconnectDelay(),
  );
}

function abandonDeadSocket(): void {
  const loss = retireSocket();
  if (useAuthStore.getState().user) scheduleReconnect(loss);
}

function primeEventPreviews(
  events: unknown,
  fallbackNetworkId?: number | string | null,
  fallbackTarget?: string | null,
): void {
  if (!Array.isArray(events) || events.length === 0) return;
  const config = useConfigStore.getState();
  if (!config.features.linkPreviews) return;
  const settings = useSettingsStore.getState();
  const toggles = {
    inlineMedia: settings.effective('chat.inline_media.enabled') === true,
    linkPreviews: settings.effective('chat.link_previews.enabled') === true,
  };
  if (!toggles.inlineMedia && !toggles.linkPreviews) return;
  primePreviews(previewableEventTexts(events, fallbackNetworkId, fallbackTarget), toggles);
}

function applySnapshot(snapshot: any[], globalIgnores: any[] = []): void {
  const networks = useNetworksStore.getState();
  const buffers = useBuffersStore.getState();
  networks.applySnapshot(snapshot);
  for (const n of networks.networks) {
    if (typeof n.server_buffer_id === 'number') {
      buffers.ensure(n.id, `:server:${n.id}`, n.server_buffer_id);
    }
  }
  for (const net of snapshot || []) {
    if (typeof net?.serverBufferId === 'number') {
      buffers.ensure(net.networkId, `:server:${net.networkId}`, net.serverBufferId);
    }
    for (const ch of net.channels || []) {
      buffers.ensure(net.networkId, ch.name, ch.bufferId);
    }
  }
  usePinsStore.getState().applySnapshot(snapshot);
  useNicklistCollapseStore.getState().applySnapshot(snapshot);
  useChannelNotifyStore.getState().applySnapshot(snapshot);
  useFishTargetsStore.getState().applySnapshot(snapshot);
  useIgnoresStore.getState().applySnapshot(snapshot, globalIgnores);
  useNickMetadataStore.getState().applySnapshot(snapshot);
  useNickNotesStore.getState().applySnapshot(snapshot);
  useRelayBotsStore.getState().applySnapshot(snapshot);
  retireStaleDccOfferToasts(snapshot);

  useHighlightRulesStore.getState().fetchAll().catch(() => {});
  useAliasesStore.getState().load();
  useThemesStore.getState().fetchAll().catch(() => {});
  useAvatarSetsStore.getState().fetchAll().catch(() => {});

  for (const net of snapshot || []) {
    for (const ch of net.channels || []) {
      buffers.ensure(net.networkId, ch.name, ch.bufferId);
      const normalized = (ch.members || []).map((m: any) =>
        typeof m === 'string'
          ? { nick: m, modes: [], away: false }
          : { nick: m.nick, modes: m.modes || [], away: !!m.away, user: m.user, host: m.host, account: m.account },
      );
      buffers.setJoined(net.networkId, ch.name, ch.joined !== false);
      buffers.setMembers(net.networkId, ch.name, normalized, {
        provisional: !!ch.membersPending,
      });
      if (ch.topic !== undefined) {
        buffers.setTopic(net.networkId, ch.name, ch.topic, {
          setBy: ch.topicSetBy ?? null,
          setAt: ch.topicSetAt ?? null,
        });
      }
      if (ch.modes !== undefined) {
        buffers.setChannelModes(net.networkId, ch.name, ch.modes, ch.modeParams, ch.createdAt);
      }
      if (ch.metadata !== undefined) {
        buffers.setChannelMetadata(net.networkId, ch.name, ch.metadata);
      }
    }
  }
}

function decorateLocalFishEvent(event: any): any {
  if (!event || event.networkId == null || !event.target) return event;
  const localFish = useLocalFishKeysStore.getState();
  if (!localFish.hasKey(event.networkId, event.target)) return event;
  if (typeof event.text === 'string' && !event.fish) {
    const decoded = localFish.decryptText(event.networkId, event.target, event.text, {
      fromPeer: !event.self,
    });
    if (decoded) {
      return {
        ...event,
        text: decoded.text,
        fish: true,
        fishFailed: false,
        fishPlain: false,
        fishLocal: true,
      };
    }
    if (!event.fishFailed && event.type === 'message' && !event.fishPlain) {
      return { ...event, fishPlain: true };
    }
  }
  if (typeof event.topic === 'string' && (event.type === 'topic' || event.type === 'channel-topic')) {
    const decodedTopic = localFish.decryptText(event.networkId, event.target, event.topic);
    if (decodedTopic) {
      return { ...event, topic: decodedTopic.text, fish: true };
    }
  }
  return event;
}

function takeLive(event: any): { news: boolean; shown: boolean; event: any } {
  const decorated = decorateLocalFishEvent(event);
  const outcome = useBuffersStore.getState().pushLive(decorated);
  if (
    outcome !== 'none' &&
    decorated.networkId != null &&
    decorated.target &&
    useBuffersStore.getState().claimPendingOpen(decorated.networkId, decorated.target)
  ) {
    useBuffersStore.getState().activate(decorated.networkId, decorated.target);
  }
  return { news: outcome === 'shown' || outcome === 'detached', shown: outcome === 'shown', event: decorated };
}

function maybeInspectServerBuffer(
  nid: number | null,
  target: string,
  events: any[],
  payload: any,
): void {
  if (nid == null) return;
  const networks = useNetworksStore.getState();
  if (!isChannelTarget(target) && !target.startsWith(':')) {
    networks.noteServiceTargets(nid, [target]);
  }
  if (target !== `:server:${nid}`) return;

  if (events.length > 0) {
    networks.ingestServerEvents(nid, events);
  }

  const netState = useNetworksStore.getState().states[nid];
  if (netState?.state !== 'connected') return;

  const profile = useNetworksStore.getState().profiles[nid];
  if (profile?.ircd !== 'unknown' && profile?.capsKnown) return;

  const depth = serverHistoryDepth.get(nid);
  if (payload.kind === 'backlog' && events.length === 0 && depth === undefined) {
    serverHistoryDepth.set(nid, 0);
    send({ type: 'history', networkId: nid, target, mode: 'latest', limit: 200 });
    return;
  }

  const curDepth = depth ?? 0;
  if (
    payload.hasMoreOlder &&
    events.length > 0 &&
    typeof events[0]?.id === 'number' &&
    curDepth < 3
  ) {
    serverHistoryDepth.set(nid, curDepth + 1);
    send({
      type: 'history',
      networkId: nid,
      target,
      mode: 'before',
      beforeId: events[0].id,
      limit: 200,
    });
    return;
  }

  if (profile?.ircd === 'unknown' && !serverVersionProbeSent.has(nid)) {
    serverVersionProbeSent.add(nid);
    send({ type: 'raw', networkId: nid, line: 'VERSION' });
  }
}

function handleIrcEvent(event: any): void {
  const networks = useNetworksStore.getState();
  const buffers = useBuffersStore.getState();
  const toasts = useToastsStore.getState();

  trackSeenId(event.id);
  if (typeof event.networkId === 'number') {
    useReactionsStore.getState().noteFromEvents([event], event.networkId);
    useRedactionsStore.getState().noteFromEvents([event], event.networkId);
    useBookmarksStore.getState().noteFromEvents([event], event.networkId);
    if (event.nick) {
      networks.noteServiceTargets(event.networkId, [event.nick]);
    }
    if (
      event.target === `:server:${event.networkId}` &&
      (event.type === 'motd' ||
        event.type === 'notice' ||
        event.type === 'error' ||
        event.type === 'system')
    ) {
      networks.ingestServerEvents(event.networkId, [event]);
    }
  }

  if (event.target && typeof event.bufferId === 'number' && !['typing', 'channel-parted', 'join-error'].includes(event.type)) {
    buffers.ensure(event.networkId ?? null, event.target, event.bufferId);
  }
  let isNews = false;
  switch (event.type) {
    case 'state':
      networks.applyState(event);
      if (typeof event.networkId === 'number') {
        if (event.state === 'connected') {
          clearNamesAskedForNetwork(event.networkId);
        }
        if (event.state === 'connecting' || event.state === 'disconnected') {
          serverHistoryDepth.delete(event.networkId);
          serverVersionProbeSent.delete(event.networkId);
        }
      }
      break;
    case 'message':
    case 'action': {
      const res = takeLive(event);
      const liveEv = res.event;
      isNews = res.news;
      if (res.news) {
        if (liveEv.target && liveEv.nick && liveEv.networkId != null) {
          buffers.recordSpeaker(liveEv.networkId, liveEv.target, liveEv.nick, Date.now());
        }
        const isDmMsg = !isChannelTarget(liveEv.target);
        const ignoreVerdict =
          liveEv.networkId != null
            ? useIgnoresStore.getState().evaluate(Number(liveEv.networkId), {
                nick: liveEv.nick || '',
                userhost: liveEv.userhost || null,
                target: liveEv.target || '',
                text: liveEv.text || '',
                type: liveEv.type || 'message',
                isDm: isDmMsg,
              })
            : { hide: false, nohilight: false, nonotify: false };
        const effectiveMatch = !!liveEv.matched && !ignoreVerdict.nohilight;
        if (!ignoreVerdict.hide && (effectiveMatch || (isDmMsg && !liveEv.self))) {
          useHighlightsStore.getState().prepend({
            id: liveEv.id,
            kind: effectiveMatch ? 'highlight' : 'dm',
            networkId: liveEv.networkId,
            target: liveEv.target,
            ...(liveEv.bufferId != null ? { bufferId: liveEv.bufferId } : {}),
            nick: liveEv.nick,
            type: liveEv.type,
            text: liveEv.text,
            createdAt: liveEv.time || new Date().toISOString(),
          });
        }
        if (!liveEv.replay) notifyForEvent(liveEv);
      }
      if (res.shown) primeEventPreviews([liveEv]);
      break;
    }
    case 'notice': {
      const res = takeLive(event);
      isNews = res.news;
      if (
        res.news &&
        !event.replay &&
        !event.self &&
        event.networkId != null &&
        event.nick &&
        typeof event.text === 'string' &&
        !useFishTargetsStore.getState().hasKey(event.networkId, event.nick)
      ) {
        const dh = parseDh1080(event.text);
        if (dh) {
          const localFish = useLocalFishKeysStore.getState();
          const shouldHandle =
            dh.kind === 'finish' ||
            localFish.autoAnswerDh1080 ||
            localFish.hasKey(event.networkId, event.nick);
          if (shouldHandle) {
            const outcome = localFish.handleLocalKeyx(event.networkId, event.nick, event.text);
            if (outcome.kind === 'keyed') {
              if (outcome.reply) {
                send({ type: 'raw', networkId: event.networkId, line: `NOTICE ${event.nick} :${outcome.reply}` });
              }
              buffers.pushMessage({
                networkId: event.networkId,
                target: event.target || event.nick,
                type: 'e2e',
                level: 'info',
                text: outcome.replaced
                  ? `${event.nick} exchanged a new local Blowfish key (${outcome.mode.toUpperCase()}).`
                  : `Local Blowfish key exchanged with ${event.nick} (${outcome.mode.toUpperCase()}).`,
                time: new Date().toISOString(),
              });
            } else if (outcome.kind === 'error' && dh.kind === 'finish') {
              buffers.pushMessage({
                networkId: event.networkId,
                target: event.target || event.nick,
                type: 'e2e',
                level: 'warn',
                text: `Local Blowfish key exchange with ${event.nick} failed: ${outcome.reason}.`,
                time: new Date().toISOString(),
              });
            }
          }
        }
      }
      if (res.news && !event.replay && event.matched) notifyForEvent(event);
      if (res.shown) primeEventPreviews([event]);
      break;
    }
    case 'join': {
      const res = takeLive(event);
      isNews = res.news;
      if (res.news && event.nick && event.target) {
        buffers.addMember(event.networkId, event.target, event.nick, {
          user: event.user,
          host: event.host,
          account: event.account,
        });
      }
      break;
    }
    case 'part':
    case 'quit': {
      const res = takeLive(event);
      isNews = res.news;
      if (res.news && event.nick && event.target) {
        buffers.removeMember(event.networkId, event.target, event.nick);
      }
      break;
    }
    case 'kick': {
      const res = takeLive(event);
      isNews = res.news;
      if (res.news && event.kicked && event.target) {
        buffers.removeMember(event.networkId, event.target, event.kicked);
        if (networks.isOwnNick(event.networkId, event.kicked)) {
          buffers.setJoined(event.networkId, event.target, false);
        }
      }
      if (res.news && !event.replay && event.notify) {
        notifyForEvent(event);
      }
      break;
    }
    case 'nick': {
      const res = takeLive(event);
      isNews = res.news;
      const oldNick = event.oldNick || event.nick;
      if (res.news && oldNick && event.newNick && event.target) {
        buffers.renameMember(event.networkId, event.target, oldNick, event.newNick);
      }
      break;
    }
    case 'own-nick':
      networks.applyOwnNick(event);
      break;
    case 'topic': {
      const res = takeLive(event);
      isNews = res.news;
      if (res.news && event.target) {
        buffers.setTopic(event.networkId, event.target, event.topic ?? null, {
          setBy: event.nick ?? null,
          setAt: event.time ?? null,
        });
      }
      break;
    }
    case 'channel-topic':
      if (event.target) {
        buffers.setTopic(event.networkId, event.target, event.topic ?? null, {
          setBy: event.setBy ?? null,
          setAt: event.setAt ?? null,
        });
      }
      break;
    case 'mode': {
      const res = takeLive(event);
      isNews = res.news;
      break;
    }
    case 'channel-modes':
      if (event.target) {
        buffers.setChannelModes(
          event.networkId,
          event.target,
          event.modes || '',
          event.modeParams,
          event.createdAt,
        );
      }
      break;
    case 'mode-spec':
      networks.applyModeSpec(event);
      break;
    case 'casemapping':
      networks.applyCasemapping(event.networkId, event.casemapping ?? null);
      break;
    case 'react-support':
      networks.applyReactSupport(event);
      break;
    case 'line-budget':
      networks.applyLineBudget(event);
      break;
    case 'lag':
      networks.applyLag(event);
      break;
    case 'send-queue':
      networks.applySendQueue(event);
      break;
    case 'send-pending':
      networks.applySendPending(event);
      break;
    case 'send-pending-done':
      networks.applySendPendingDone(event);
      break;
    case 'usermode':
      networks.applyUserMode(event);
      if (
        typeof event.networkId === 'number' &&
        /[oO]/.test(String(event.modes || '')) &&
        networks.states[event.networkId]?.state === 'connected' &&
        networks.profiles[event.networkId]?.ircd === 'unknown' &&
        !serverVersionProbeSent.has(event.networkId)
      ) {
        serverVersionProbeSent.add(event.networkId);
        send({ type: 'raw', networkId: event.networkId, line: 'VERSION' });
      }
      break;
    case 'away-state':
      networks.applyAwayState(event);
      break;
    case 'chghost':
      if (event.nick && event.target) {
        buffers.updateMember(event.networkId, event.target, event.nick, {
          user: event.user,
          host: event.host,
        });
      }
      break;
    case 'names':
      if (event.target && Array.isArray(event.members)) {
        buffers.setMembers(event.networkId, event.target, event.members, {
          provisional: !!(event.membersPending || event.partial),
        });
      }
      break;
    case 'member-update': {
      const patch = event.member || event.patch || event;
      const nick = event.member?.nick || event.nick;
      if (event.target && nick) {
        buffers.updateMember(event.networkId, event.target, nick, patch);
      }
      break;
    }
    case 'user-metadata':
      networks.applyUserMetadata(event.networkId, event.nick, event.values ?? null);
      break;
    case 'channel-metadata':
      buffers.setChannelMetadata(event.networkId, event.target, event.values ?? undefined);
      break;
    case 'peer-account':
      networks.applyPeerAccount(
        event.networkId,
        event.nick,
        typeof event.account === 'string' ? event.account : null,
      );
      break;
    case 'channel-joined': {
      const channel = event.channel || event.target;
      if (channel) {
        clearNamesAskedForChannel(event.networkId, channel);
        const joinedBuf = buffers.ensure(event.networkId, channel, event.bufferId);
        buffers.setJoined(event.networkId, joinedBuf.target, true);
        if (
          buffers.confirmPendingJoin(event.networkId, joinedBuf.target) ||
          buffers.claimPendingOpen(event.networkId, joinedBuf.target)
        ) {
          buffers.activate(event.networkId, joinedBuf.target);
        }
      }
      break;
    }
    case 'join-error': {
      const channel = event.channel || event.target;
      if (channel) buffers.cancelPendingJoin(event.networkId, channel);
      toasts.push({
        title: `Could not join ${channel || 'channel'}`,
        body: event.reason || event.text || 'Join failed',
        kind: 'error',
      });
      break;
    }
    case 'invite':
      takeLive(event);
      if (event.channel && event.nick) {
        toasts.push({
          title: `Invite to ${event.channel}`,
          body: `${event.nick} invited you to ${event.channel}`,
          kind: 'notify',
          ttlMs: 12000,
          action: {
            label: 'Join',
            tone: 'good',
            onClick: () => buffers.joinOrActivate(event.networkId, event.channel),
          },
        });
      }
      break;
    case 'callerid-blocked':
      takeLive(event);
      break;
    case 'dcc-chat-offer': {
      const key = dccOfferKey(event.networkId, event.from);
      dismissDccOfferToast(key);
      const id = toasts.push({
        title: 'DCC Chat Offer',
        body: `${event.from} wants to start a ${event.secure ? 'secure ' : ''}DCC chat`,
        kind: 'notify',
        ttlMs: 0,
        dismissible: false,
        actions: [
          {
            label: 'Accept',
            tone: 'good',
            onClick: () => {
              dccOfferToasts.delete(key);
              void useDccStore.getState().openChat({
                networkId: event.networkId,
                nick: event.from,
                passive: !!event.passive,
                secure: !!event.secure,
              }).then(() => {
                buffers.activateWhenHere(event.networkId, `=${event.from}`);
              }).catch(() => {});
            },
          },
          {
            label: 'Decline',
            tone: 'bad',
            onClick: () => {
              dccOfferToasts.delete(key);
            },
          },
          {
            label: 'Later',
            tone: 'muted',
            onClick: () => {
              dccOfferToasts.delete(key);
            },
          },
        ],
      });
      dccOfferToasts.set(key, id);
      break;
    }
    case 'dcc-chat-state':
      networks.applyDccChatState(event.networkId, event.nick, !!event.live, !!event.secure);
      break;
    case 'dcc-chat-offer-closed':
      dismissDccOfferToast(dccOfferKey(event.networkId, event.from));
      break;
    case 'channel-parted': {
      const partTarget = event.channel || event.target;
      if (partTarget && event.networkId != null) {
        const lower = String(partTarget).toLowerCase();
        const existing = buffers
          .forNetwork(event.networkId)
          .find((b) => b.target.toLowerCase() === lower);
        if (existing) {
          buffers.setJoined(event.networkId, existing.target, false);
        }
      }
      break;
    }
    case 'typing':
      if (event.target && event.nick) {
        buffers.setTyping(
          event.networkId,
          event.target,
          event.nick,
          event.state || 'active',
          event.userhost ?? null,
        );
      }
      break;
    case 'peer-presence': {
      const prevPeerState =
        networks.states[event.networkId]?.peerPresence?.[String(event.nick || '').toLowerCase()]
          ?.state ?? null;
      networks.applyPeerPresence(event.networkId, event.nick, event);
      if (
        event.state === 'online' &&
        prevPeerState === 'offline' &&
        typeof document !== 'undefined' &&
        event.nick
      ) {
        const nick = String(event.nick);
        const settings = useSettingsStore.getState();
        if (
          useFavoritesStore.getState().isFavorite(event.networkId, nick) &&
          settings.effective('notifications.friend_online.enabled') !== false
        ) {
          const hidden = document.visibilityState === 'hidden';
          if (!hidden) {
            toasts.push({
              kind: 'notify',
              title: `${nick} came online`,
              body: '',
              networkId: event.networkId,
              target: nick,
            });
          }
          const legacySoundOff = settings.effective('notifications.sound.enabled') === false;
          const soundOn =
            !legacySoundOff &&
            settings.effective('notifications.friend_online.sound.enabled') !== false;
          const bgAllowed = !hidden || settings.effective('notifications.background_tab.sound') === true;
          if (soundOn && bgAllowed) {
            playSound(settings.effective('notifications.friend_online.sound.volume'));
          }
        }
      }
      break;
    }
    case 'system':
    case 'dcc':
      takeLive(event);
      break;
    case 'e2e':
    case 'ctcp':
    case 'motd': {
      const targetFallback =
        event.target || (event.networkId != null ? `:server:${event.networkId}` : ':system:');
      takeLive(targetFallback === event.target ? event : { ...event, target: targetFallback });
      break;
    }
    case 'error':
      if (event.target) {
        const res = takeLive(event);
        isNews = res.news;
      } else {
        toasts.push({
          title: 'Error',
          body: event.text || event.message || 'Server error',
          kind: 'error',
        });
      }
      break;
    case 'whois_result': {
      const payload =
        event.whois && typeof event.whois === 'object'
          ? { ...(event.whois as Record<string, unknown>), networkId: event.networkId }
          : event;
      useWhoisStore.getState().applyResult(payload);
      break;
    }
    case 'chanlist-start':
      useChanlistStore.getState().onStart(event.networkId);
      break;
    case 'chanlist-progress':
      useChanlistStore.getState().onProgress(event.networkId, event.channels || []);
      break;
    case 'chanlist-end':
      useChanlistStore.getState().onEnd(event.networkId, event.total);
      break;
    default:
      break;
  }

  if (isNews || event.type === 'channel-topic' || event.type === 'channel-modes') {
    for (const l of ircEventListeners) {
      try {
        l(event);
      } catch {
        /* ignore */
      }
    }
  }
}

function maybeClearStaleNamesAsk(nid: number | string | null, target: string): void {
  if (nid == null || !isChannelTarget(target)) return;
  const numNid = Number(nid);
  if (!Number.isFinite(numNid)) return;
  const lower = target.toLowerCase();
  const buf = useBuffersStore
    .getState()
    .forNetwork(numNid)
    .find((b) => b.target.toLowerCase() === lower);
  if (buf && buf.joined && !buf.unseeded && buf.membersKnown !== 'full') {
    clearNamesAskedForChannel(numNid, buf.target);
  }
}

function handleMessage(raw: string): void {
  let payload: any;
  try {
    payload = JSON.parse(raw);
  } catch {
    return;
  }
  if (!payload || typeof payload !== 'object') return;
  if (payload.kind === 'pong') return;

  const buffers = useBuffersStore.getState();
  const networks = useNetworksStore.getState();

  if (payload.kind === 'snapshot') {
    applySnapshot(payload.networks || [], payload.globalIgnores || []);
    void useDataExportStore.getState().resync();
    if (typeof payload.cursor === 'number') {
      trackSeenId(payload.cursor);
    }
    if (Array.isArray(payload.favorites)) {
      useFavoritesStore.getState().apply(payload.favorites);
    }
    if (Array.isArray(payload.categories)) {
      useCategoriesStore
        .getState()
        .apply(
          payload.categories as Category[],
          payload.sections as SectionFolds | undefined,
        );
    }
    if (Array.isArray(payload.bufferNumbers)) {
      useBufferNumbersStore.getState().apply(payload.bufferNumbers);
    }
    if (Array.isArray(payload.drafts)) {
      useDraftStore.getState().seed(payload.drafts);
    }
    if (Array.isArray(payload.inputHistory)) {
      useInputHistoryStore.getState().seed(payload.inputHistory);
    }
    if (payload.uploadChunkBytes !== undefined || payload.uploadCeilingBytes !== undefined) {
      useUploadsStore.getState().setLimits({
        chunkBytes: payload.uploadChunkBytes ?? null,
        ceilingBytes: payload.uploadCeilingBytes ?? null,
      });
    }
    useConfigStore
      .getState()
      .setJitsiUrl(typeof payload.jitsiUrl === 'string' ? payload.jitsiUrl : null);
    if (useConfigStore.getState().features.dcc) {
      void useDccStore.getState().fetchAll();
    }
    useReactionsStore.getState().resync();
    return;
  }

  if (payload.kind === 'backlog') {
    const nid = payload.networkId ?? null;
    let target = payload.target;
    if (!target) return;
    if (typeof payload.bufferId === 'number' && nid != null) {
      const held = buffers.byId(payload.bufferId);
      if (held?.networkId != null && !sameName(held.networkId, held.target, target)) {
        applyBufferRenamed({
          networkId: held.networkId,
          from: held.target,
          to: target,
          bufferId: payload.bufferId,
        });
      }
      if (held?.target) target = held.target;
    }
    const events = payload.events || [];
    if (nid != null && Array.isArray(events)) {
      for (const e of events) trackSeenId(e?.id);
    }
    if (nid != null) {
      useReactionsStore.getState().noteFromEvents(events, nid);
      useRedactionsStore.getState().noteFromEvents(events, nid);
      useBookmarksStore.getState().noteFromEvents(events, nid);
    }
    const readState =
      payload.readState ||
      ('unread' in payload ||
      'lastReadId' in payload ||
      'highlights' in payload ||
      'highlighted' in payload
        ? {
            lastReadId: payload.lastReadId,
            unread: payload.unread,
            highlighted: payload.highlighted ?? payload.highlights,
            highlightsCapped: payload.highlightsCapped,
            bufferId: payload.bufferId,
          }
        : null);
    buffers.replaceBacklog(nid, target, events, payload.speakers, readState, payload.joined, {
      reset: !!payload.reset,
      hasMoreOlder: payload.hasMoreOlder,
      bufferId: payload.bufferId,
    });
    if (Array.isArray(payload.inputHistory)) {
      const replies = Array.isArray(payload.inputHistoryReplies)
        ? payload.inputHistoryReplies.map((r: any) => pendingReplyFrom(r))
        : undefined;
      useInputHistoryStore
        .getState()
        .seedBuffer(nid, target, payload.inputHistory, replies, payload.bufferId);
    }
    if ('clearedBeforeId' in payload || 'clearedAt' in payload) {
      buffers.applyClearedState(nid, target, {
        clearedBeforeId: payload.clearedBeforeId,
        clearedAt: payload.clearedAt,
      });
    }
    if (nid != null && buffers.claimPendingOpen(nid, target)) {
      buffers.activate(nid, target);
    }
    maybeClearStaleNamesAsk(nid, target);
    maybeInspectServerBuffer(nid, target, events, payload);
    primeEventPreviews(events, nid, target);
    return;
  }

  if (payload.kind === 'history') {
    const nid = payload.networkId ?? null;
    const target = payload.target;
    if (!target) return;
    const events = payload.events || [];
    for (const e of events) trackSeenId(e?.id);
    if (nid != null) {
      useReactionsStore.getState().noteFromEvents(events, nid);
      useRedactionsStore.getState().noteFromEvents(events, nid);
      useBookmarksStore.getState().noteFromEvents(events, nid);
    }
    if (payload.mode === 'around') {
      buffers.applyAroundSlice(nid, target, payload);
    } else if (payload.mode === 'latest') {
      buffers.applyLatestReplace(nid, target, payload);
      if (Array.isArray(payload.inputHistory)) {
        const replies = Array.isArray(payload.inputHistoryReplies)
          ? payload.inputHistoryReplies.map((r: any) => pendingReplyFrom(r))
          : undefined;
        useInputHistoryStore
          .getState()
          .seedBuffer(nid, target, payload.inputHistory, replies, payload.bufferId);
      }
      maybeClearStaleNamesAsk(nid, target);
    } else if (payload.direction === 'newer' || payload.mode === 'after') {
      buffers.appendHistory(nid, target, events, !!payload.hasMoreNewer);
    } else {
      buffers.prependHistory(nid, target, events, !!payload.hasMoreOlder);
    }
    maybeInspectServerBuffer(nid, target, events, payload);
    primeEventPreviews(events, nid, target);
    return;
  }

  if (payload.kind === 'irc') {
    handleIrcEvent(payload.event || payload);
    return;
  }

  if (payload.kind === 'account-state') {
    const auth = useAuthStore.getState();
    if (typeof payload.paused === 'boolean') auth.setPaused(payload.paused);
    if (payload.restrictions) auth.setRestrictions(payload.restrictions);
    return;
  }

  if (payload.kind === 'settings') {
    useSettingsStore.getState().applyRemote({ changes: payload.changes, resets: payload.resets });
    if (payload.uploadCeilingBytes !== undefined) {
      useUploadsStore.getState().setLimits({ ceilingBytes: payload.uploadCeilingBytes });
    }
    if ('jitsiUrl' in payload) {
      useConfigStore
        .getState()
        .setJitsiUrl(typeof payload.jitsiUrl === 'string' ? payload.jitsiUrl : null);
    }
    return;
  }

  if (payload.kind === 'aliases-changed') {
    useAliasesStore.getState().applyServerChanged();
    return;
  }

  if (payload.kind === 'fish-targets-changed') {
    useFishTargetsStore.getState().applyChange(payload.networkId, payload.targets);
    return;
  }

  if (payload.kind === 'categories-changed') {
    useCategoriesStore
      .getState()
      .apply(
        (payload.categories as Category[]) || [],
        payload.sections as SectionFolds | undefined,
      );
    return;
  }

  if (payload.kind === 'buffer-numbers-changed') {
    useBufferNumbersStore.getState().apply(payload.numbers);
    return;
  }

  if (payload.kind === 'network-collapsed-changed') {
    useNetworksStore.getState().applyCollapsed(Number(payload.networkId), !!payload.collapsed);
    return;
  }

  if (payload.kind === 'network-hide-muted-changed') {
    useNetworksStore.getState().applyHideMuted(Number(payload.networkId), !!payload.hideMuted);
    return;
  }

  if (payload.kind === 'avatar-sets-changed') {
    useAvatarSetsStore.getState().fetchAll().catch(() => {});
    return;
  }

  if (payload.kind === 'themes-changed') {
    useThemesStore.getState().fetchAll().catch(() => {});
    return;
  }

  if (payload.kind === 'highlight-rules-changed') {
    useHighlightRulesStore.getState().fetchAll().catch(() => {});
    return;
  }

  if (payload.kind === 'read-state') {
    buffers.applyReadState(payload.networkId ?? null, payload.target, payload);
    return;
  }

  if (payload.kind === 'buffer-cleared') {
    buffers.applyClearedState(payload.networkId ?? null, payload.target, payload);
    return;
  }

  if (payload.kind === 'buffer-renamed') {
    applyBufferRenamed(payload);
    return;
  }

  if (payload.kind === 'buffer-closed') {
    bufferClosed(payload.networkId ?? null, payload.target, payload.bufferId);
    return;
  }

  if (payload.kind === 'input-history-added') {
    const entry = payload.entry ?? {
      text: String(payload.text ?? ''),
      reply: pendingReplyFrom(payload.reply),
    };
    useInputHistoryStore
      .getState()
      .add(payload.networkId ?? null, payload.target ?? '', entry, payload.bufferId);
    return;
  }

  if (payload.kind === 'draft-snapshot') {
    useDraftStore.getState().seed(payload.drafts || []);
    return;
  }

  if (payload.kind === 'draft-updated') {
    useDraftStore.getState().applyRemote(payload);
    return;
  }

  if (payload.kind === 'chanlist-state') {
    useChanlistStore.getState().applyState(payload);
    return;
  }

  if (payload.kind === 'chanlist-result') {
    useChanlistStore.getState().applyResult(payload);
    return;
  }

  if (payload.kind === 'networks-changed') {
    void useNetworksStore.getState().fetchAll().catch(() => {});
    return;
  }

  if (payload.kind === 'pins-changed') {
    usePinsStore.getState().setNetwork(payload.networkId, payload.pinnedIds ?? payload.pinned ?? []);
    return;
  }

  if (payload.kind === 'favorites-changed') {
    const list = Array.isArray(payload.favorites)
      ? payload.favorites
      : Array.isArray(payload.entries)
        ? payload.entries
        : [];
    useFavoritesStore.getState().apply(list);
    return;
  }

  if (payload.kind === 'nicklist-collapsed-changed') {
    if (typeof payload.collapsed === 'boolean' && (payload.target || payload.bufferId != null)) {
      useNicklistCollapseStore.getState().applyChange({
        bufferId: payload.bufferId,
        networkId: payload.networkId,
        target: payload.target,
        collapsed: payload.collapsed,
      });
    } else if (Array.isArray(payload.collapsed)) {
      useNicklistCollapseStore.getState().setNetwork(payload.networkId, payload.collapsed);
    }
    return;
  }

  if (payload.kind === 'channel-notify-changed') {
    if ((payload.target || payload.bufferId != null) && typeof payload.notifyAlways === 'boolean') {
      useChannelNotifyStore.getState().applyChange({
        bufferId: payload.bufferId,
        networkId: payload.networkId,
        target: payload.target,
        notifyAlways: payload.notifyAlways,
      });
    } else if (payload.levels && typeof payload.levels === 'object') {
      useChannelNotifyStore.getState().setNetwork(payload.networkId, payload.levels);
    }
    return;
  }

  if (payload.kind === 'ignore-list-updated') {
    const list = Array.isArray(payload.masks)
      ? payload.masks
      : Array.isArray(payload.rules)
        ? payload.rules
        : [];
    useIgnoresStore.getState().applyUpdate(payload.networkId ?? null, list);
    return;
  }

  if (payload.kind === 'nick-note-updated') {
    useNickNotesStore.getState().applyUpdate(payload.networkId, payload.nick, payload.note ?? null);
    return;
  }

  if (payload.kind === 'nick-metadata-updated') {
    useNickMetadataStore
      .getState()
      .applyUpdate(payload.networkId, payload.nick, payload.values ?? null);
    return;
  }

  if (payload.kind === 'relay-bot-updated') {
    useRelayBotsStore
      .getState()
      .applyUpdate(
        payload.networkId,
        Array.isArray(payload.bots) ? payload.bots : payload.nick,
        !!payload.marked,
        payload.pattern || '',
        payload.source || '',
      );
    return;
  }

  if (payload.kind === 'dcc-transfer') {
    if (payload.transfer) useDccStore.getState().applyTransfer(payload.transfer);
    return;
  }

  if (payload.kind === 'dcc-file') {
    if (payload.file) useDccStore.getState().applyFile(payload.file);
    return;
  }

  if (payload.kind === 'dcc-file-deleted') {
    if (typeof payload.id === 'number') useDccStore.getState().applyFileDeleted(payload.id);
    return;
  }

  if (payload.kind === 'dcc-transfers-cleared') {
    useDccStore.getState().applyTransfersCleared();
    return;
  }

  if (payload.kind === 'reaction') {
    useReactionsStore.getState().applyFrame(payload);
    return;
  }

  if (payload.kind === 'message-redacted') {
    useRedactionsStore.getState().applyFrame(payload);
    return;
  }

  if (payload.kind === 'reactions-sync') {
    useReactionsStore.getState().applySync(payload);
    useRedactionsStore.getState().applySync(payload);
    return;
  }

  if (payload.kind === 'bookmark-updated') {
    useBookmarksStore.getState().applyRemote(payload);
    return;
  }

  if (payload.kind === 'buffer-opened') {
    const buf = buffers.ensure(payload.networkId, payload.target, payload.bufferId);
    if (buffers.claimPendingOpen(payload.networkId, payload.target)) {
      buffers.activate(payload.networkId, buf.target);
    }
    return;
  }

  if (payload.kind === 'buffer-reopened') {
    buffers.ensure(payload.networkId, payload.target, payload.bufferId);
    return;
  }

  if (payload.kind === 'send-result') {
    const resolver = pendingAcks.get(payload.clientId);
    if (resolver) {
      pendingAcks.delete(payload.clientId);
      resolver({ ok: !!payload.ok, error: payload.error, data: payload.data });
    }
    return;
  }

  if (payload.kind === 'export') {
    if (payload.job) useDataExportStore.getState().applyFrame(payload.job);
    return;
  }

  if (payload.kind === 'log-export') {
    if (payload.job) useDataExportStore.getState().applyLogs(payload.job);
    return;
  }

  if (payload.kind === 'error') {
    useToastsStore.getState().push({
      title: 'Error',
      body: payload.text || payload.message || 'Server error',
      kind: 'error',
    });
    return;
  }

  if (payload.kind === 'upload-progress') {
    useUploadsStore.getState().applyProgress(payload);
    return;
  }

  if (payload.kind === 'upload-thumbnail') {
    useUploadsStore.getState().applyThumbnail(payload);
    return;
  }

  // Fallback: check active buffer hydration
  void networks;
}

function failAllPendingAcks(reason: string): void {
  for (const [id, resolve] of pendingAcks.entries()) {
    pendingAcks.delete(id);
    resolve({ ok: false, error: reason });
  }
}

export function send(payload: Record<string, unknown>): boolean {
  if (!socket || socket.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(payload));
  if (payload.type === 'history') armLivenessProbe();
  return true;
}

export function sendWithAck(
  payload: Record<string, unknown>,
  opts?: SendWithAckOpts,
): Promise<AckResult> {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    return Promise.resolve({ ok: false, error: 'not connected' });
  }
  const clientId = makeClientId();
  const timeoutMs = opts?.timeoutMs ?? ACK_TIMEOUT_MS;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (pendingAcks.delete(clientId)) {
        resolve({ ok: false, error: 'request timed out' });
      }
    }, timeoutMs);
    pendingAcks.set(clientId, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
    socket!.send(JSON.stringify({ ...payload, clientId }));
  });
}

registerSocketSenders(send, sendWithAck);

let previewToggleUnsub: (() => void) | null = null;

function currentPreviewToggles(): { inlineMedia: boolean; linkPreviews: boolean } {
  const featureOn = useConfigStore.getState().features.linkPreviews;
  const settings = useSettingsStore.getState();
  return {
    inlineMedia: featureOn && settings.effective('chat.inline_media.enabled') === true,
    linkPreviews: featureOn && settings.effective('chat.link_previews.enabled') === true,
  };
}

function reprimeAllLoadedBuffers(): void {
  const buffers = useBuffersStore.getState().buffers;
  for (const buf of Object.values(buffers)) {
    if (buf.messages.length > 0) {
      primeEventPreviews(buf.messages, buf.networkId, buf.target);
    }
  }
}

function probeSocket(): void {
  if (send({ type: 'ping' })) armLivenessProbe(true);
}

function refreshSnapshot(): void {
  if (socket && socket.readyState === WebSocket.OPEN) {
    send({ type: 'snapshot' });
    armLivenessProbe(true);
    return;
  }
  reconnectNow();
}

function reconnectNow(): void {
  if (socket) {
    if (socket.readyState === WebSocket.OPEN || socketOpenedAt !== null) return;
    if (!socketStartedHidden) return;
    socketListeners?.abort();
    socketListeners = null;
    try {
      socket.close();
    } catch {
      /* ignore */
    }
    socket = null;
    clearConnectTimer();
  } else if (!reconnectTimer) {
    return;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (lastLossInBackground) reconnectAttempts = 0;
  connectSocket();
}

function wirePreviewToggleReprime(): void {
  if (previewToggleUnsub) return;
  let prev = currentPreviewToggles();
  const check = () => {
    const next = currentPreviewToggles();
    const gained = (next.inlineMedia && !prev.inlineMedia) || (next.linkPreviews && !prev.linkPreviews);
    prev = next;
    if (gained) reprimeAllLoadedBuffers();
  };
  const unsubSettings = useSettingsStore.subscribe(check);
  const unsubConfig = useConfigStore.subscribe(check);
  previewToggleUnsub = () => {
    unsubSettings();
    unsubConfig();
  };
}

function wireVisibility(): void {
  if (visibilityWired) return;
  visibilityWired = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      hiddenSince = Date.now();
      return;
    }
    const elapsed = hiddenSince ? Date.now() - hiddenSince : 0;
    hiddenSince = null;
    if (socket) socketReturnedAt = Date.now();
    if (socket && socket.readyState === WebSocket.OPEN) {
      if (elapsed > HIDDEN_RESNAPSHOT_MS) refreshSnapshot();
      else probeSocket();
      return;
    }
    reconnectNow();
  });
  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => {
      if (!pageHidden()) reconnectNow();
    });
  }
}

export function connectSocket(): void {
  if (socket && (socket.readyState === WebSocket.CLOSING || socket.readyState === WebSocket.CLOSED)) {
    countLoss(retireSocket());
  }
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  wireVisibility();
  wirePreviewToggleReprime();
  resetNamesAsked();
  serverHistoryDepth.clear();
  serverVersionProbeSent.clear();

  const ac = new AbortController();
  socketListeners = ac;
  const ws = new WebSocket(wsUrl());
  socket = ws;
  const attempt = ws;
  socketStartedHidden = pageHidden();
  clearConnectTimer();
  connectTimer = setTimeout(() => {
    connectTimer = null;
    if (socket === attempt && attempt.readyState === WebSocket.CONNECTING) {
      try {
        attempt.close();
      } catch {
        /* ignore */
      }
    }
  }, CONNECT_TIMEOUT_MS);

  ws.addEventListener(
    'open',
    () => {
      socketOpenedAt = Date.now();
      setConnected(true);
      setEverConnected(true);
      setOpenFailures(0);
      clearConnectTimer();
      socketOpenedVisible = !pageHidden();
      socketReturnedAt = null;
      flushMarkRead();
      for (const h of openHandlers) {
        try {
          h();
        } catch {
          /* ignore */
        }
      }
      const active = useBuffersStore.getState().active();
      if (active && (active.unseeded || active.pendingRefetch)) {
        useBuffersStore.getState().reattachToLive(active.networkId, active.target);
      }
    },
    { signal: ac.signal },
  );

  ws.addEventListener(
    'message',
    (e) => {
      if (pendingProbe) pendingProbe.answered = true;
      if (typeof e.data === 'string') handleMessage(e.data);
    },
    { signal: ac.signal },
  );

  ws.addEventListener(
    'close',
    (e) => {
      const loss = retireSocket(false);

      if (e.code === WS_CLOSE_SESSION_REVOKED) {
        void useAuthStore.getState().logout();
        return;
      }

      if (useAuthStore.getState().user) {
        scheduleReconnect(loss);
      }
    },
    { signal: ac.signal },
  );
}

export function resetSocket(): void {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (livenessProbeTimer) {
    clearTimeout(livenessProbeTimer);
    livenessProbeTimer = null;
  }
  pendingProbe = null;
  clearConnectTimer();
  socketListeners?.abort();
  socketListeners = null;
  previewToggleUnsub?.();
  previewToggleUnsub = null;
  if (socket) {
    try {
      socket.close();
    } catch {
      /* ignore */
    }
    socket = null;
  }
  isConnected = false;
  hasEverConnected = false;
  consecutiveOpenFailures = 0;
  notifyConnectionListeners();
  reconnectAttempts = 0;
  socketOpenedAt = null;
  hiddenSince = null;
  socketStartedHidden = false;
  socketOpenedVisible = false;
  socketReturnedAt = null;
  lastLossInBackground = false;
  resetMarkRead();
  failAllPendingAcks('socket reset');
}

export function reconnectSocket(): void {
  resetSocket();
  connectSocket();
}
