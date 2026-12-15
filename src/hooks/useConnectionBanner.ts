// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { useEffect, useRef, useState } from 'react';
import { useAuthStore } from '../stores/auth';
import { useConnectionState } from '../services/socket';

export type ConnectionTrouble = 'offline' | 'connecting' | 'reconnecting' | 'blocked';

export const CONNECTION_GRACE_MS = 600;
export const BLOCKED_AFTER_FAILURES = 3;

function computeTrouble(
  connected: boolean,
  hasUser: boolean,
  visible: boolean,
  online: boolean,
  everConnected: boolean,
  openFailures: number,
): ConnectionTrouble | null {
  if (connected || !hasUser || !visible) return null;
  if (!online) return 'offline';
  if (everConnected) return 'reconnecting';
  return openFailures >= BLOCKED_AFTER_FAILURES ? 'blocked' : 'connecting';
}

export function useConnectionBanner(): {
  shown: boolean;
  trouble: ConnectionTrouble;
} {
  const { connected, everConnected, openFailures } = useConnectionState();
  const hasUser = useAuthStore((s) => !!s.user);
  const [online, setOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  );
  const [visible, setVisible] = useState(() =>
    typeof document !== 'undefined' ? !document.hidden : true,
  );
  const [shown, setShown] = useState(false);
  const [lastTrouble, setLastTrouble] = useState<ConnectionTrouble>('connecting');
  const graceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const sync = () => {
      setOnline(navigator.onLine !== false);
      setVisible(!document.hidden);
    };
    sync();
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);

  const trouble = computeTrouble(
    connected,
    hasUser,
    visible,
    online,
    everConnected,
    openFailures,
  );

  useEffect(() => {
    if (trouble === null) {
      if (graceRef.current) {
        clearTimeout(graceRef.current);
        graceRef.current = null;
      }
      setShown(false);
      return;
    }
    setLastTrouble(trouble);
    if (shown || graceRef.current) return;
    graceRef.current = setTimeout(() => {
      graceRef.current = null;
      setShown(true);
    }, CONNECTION_GRACE_MS);
  }, [trouble, shown]);

  useEffect(() => {
    return () => {
      if (graceRef.current) {
        clearTimeout(graceRef.current);
        graceRef.current = null;
      }
    };
  }, []);

  return { shown, trouble: lastTrouble };
}
