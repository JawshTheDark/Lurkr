// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { useToastsStore } from '../stores/toasts';
import { useSettingsStore } from '../stores/settings';
import { useChannelNotifyStore } from '../stores/channelNotify';
import { useNetworksStore } from '../stores/networks';
import { useIgnoresStore } from '../stores/ignores';
import { isChannelTarget } from '../shared/channels';
import {
  buildNotificationPath,
  executeNotificationJump,
  parseNotificationRoute,
} from '../lib/notificationRoute';

let audioCtx: AudioContext | null = null;

export function playSound(volume?: unknown): void {
  try {
    const Ctx = window.AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    const vol =
      typeof volume === 'number' && Number.isFinite(volume)
        ? Math.max(0, Math.min(1, volume / 100)) * 0.1
        : 0.06;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, audioCtx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, audioCtx.currentTime + 0.08);
    gain.gain.setValueAtTime(Math.max(0.002, vol), audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.16);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.17);
  } catch {
    /* ignore audio errors */
  }
}

export function sendDesktopNotification(
  title: string,
  body: string,
  bufferPath?: string,
  onClick?: () => void,
): void {
  if (window.lurkerDesktop) {
    void window.lurkerDesktop.notify({ title, body, bufferPath });
    return;
  }
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    const n = new Notification(title, { body });
    n.onclick = () => {
      window.focus();
      if (typeof n.close === 'function') n.close();
      if (onClick) {
        onClick();
      } else if (bufferPath) {
        const clean = bufferPath.replace(/^\/chat\//, '');
        const [pathPart, qs = ''] = clean.split('?');
        const [netSeg, targetSeg] = pathPart.split('/');
        const parsed = parseNotificationRoute(netSeg, targetSeg, qs);
        if (parsed) executeNotificationJump(parsed);
      }
    };
  }
}

export function notifyForEvent(event: any): void {
  if (!event || event.self) return;
  const settings = useSettingsStore.getState();
  const networkId = event.networkId;
  const target = event.target;
  if (networkId == null || !target) return;

  const isDm = !isChannelTarget(target);
  const ignoreVerdict = useIgnoresStore.getState().evaluate(Number(networkId), {
    nick: event.nick || '',
    userhost: event.userhost || null,
    target,
    text: event.text || '',
    type: event.type || 'message',
    isDm,
  });
  if (ignoreVerdict.nonotify || ignoreVerdict.hide) return;

  const isHighlight = !!event.matched && !ignoreVerdict.nohilight;
  const notifyLevel = useChannelNotifyStore.getState().levelFor(networkId, target);
  if (notifyLevel === 'mute') return;

  const isKicked = event.type === 'kick' && !!event.notify;
  const kindKey = isKicked
    ? 'kicked'
    : isHighlight
      ? 'highlight'
      : isDm
        ? 'dm'
        : notifyLevel === 'all'
          ? 'always_notify'
          : null;
  if (!kindKey) return;
  if (settings.effective(`notifications.${kindKey}.enabled`) === false) return;

  const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  const activeKey = useNetworksStore.getState().activeKey;
  const isViewingBuffer =
    !hidden &&
    document.hasFocus() &&
    document.visibilityState === 'visible' &&
    activeKey === `${networkId}::${target}`;

  const desktopEnabled = settings.effective('notifications.desktop.enabled') !== false;
  const viewedSound = settings.effective('notifications.viewed_buffer.sound') === true;
  const backgroundSound = settings.effective('notifications.background_tab.sound') === true;
  const legacySoundDisabled = settings.effective('notifications.sound.enabled') === false;
  const kindSoundEnabled =
    !legacySoundDisabled &&
    settings.effective(`notifications.${kindKey}.sound.enabled`) !== false;

  const allowSound =
    kindSoundEnabled &&
    (!isViewingBuffer || viewedSound) &&
    (!hidden || backgroundSound);

  if (allowSound) {
    playSound(settings.effective(`notifications.${kindKey}.sound.volume`));
  }

  if (isViewingBuffer) return;

  const title = isDm ? event.nick || target : `${event.nick || ''} in ${target}`;
  const body = event.text || '';
  const messageId =
    typeof event.id === 'number' && Number.isInteger(event.id) && event.id > 0
      ? event.id
      : null;

  if (!hidden) {
    useToastsStore.getState().push({
      title,
      body,
      networkId: Number(networkId),
      target,
      messageId: messageId ?? undefined,
      kind: isKicked ? 'always_notify' : isHighlight ? 'highlight' : isDm ? 'dm' : 'always_notify',
    });
  }

  if (desktopEnabled && (!document.hasFocus() || document.visibilityState !== 'visible')) {
    const bufferPath = buildNotificationPath(Number(networkId), target, messageId);
    sendDesktopNotification(title, body, bufferPath, () => {
      executeNotificationJump({
        networkId: Number(networkId),
        target,
        messageId,
      });
    });
  }
}
