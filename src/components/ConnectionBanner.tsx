// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import React from 'react';
import { useConnectionBanner, type ConnectionTrouble } from '../hooks/useConnectionBanner';

const WORDS: Record<ConnectionTrouble, string> = {
  offline: 'No internet connection',
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
  blocked:
    "The live connection won't open. Check that your reverse proxy forwards WebSockets and the Host header.",
};

const PROXY_GUIDE = 'https://docs.lurker.chat/SELF_HOSTING#alternative-any-reverse-proxy';

export interface ConnectionBannerProps {
  blockedOnly?: boolean;
}

export const ConnectionBanner: React.FC<ConnectionBannerProps> = ({ blockedOnly = false }) => {
  const { shown, trouble } = useConnectionBanner();
  const mine = shown && (trouble === 'blocked') === !!blockedOnly;

  return (
    <div
      className={blockedOnly ? 'connection-banner app' : 'connection-banner'}
      role="status"
    >
      {mine && (
        <div className={`connection-banner-box ${trouble}`}>
          <span className="connection-banner-dot" aria-hidden="true" />
          <span>
            {WORDS[trouble]}
            {trouble === 'blocked' && (
              <>
                {' '}
                <a href={PROXY_GUIDE} target="_blank" rel="noopener noreferrer">
                  Setup guide
                </a>
              </>
            )}
          </span>
        </div>
      )}
    </div>
  );
};
