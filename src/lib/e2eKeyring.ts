// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { socketSend } from '../services/socketBus';
import { useToastsStore } from '../stores/toasts';

export const MAX_E2E_KEYRING_BYTES = 4 * 1024 * 1024;

export function requestE2eKeyringExport(networkId: number): boolean {
  const sent = socketSend({ type: 'e2e-export', networkId });
  if (!sent) {
    useToastsStore.getState().push({
      kind: 'error',
      title: 'E2E export failed',
      body: 'Not connected to the Lurker server.',
    });
  }
  return sent;
}

export function importE2eKeyringFile(
  networkId: number,
  file: File,
  confirmFn: (msg: string) => boolean = (msg) => window.confirm(msg),
): Promise<boolean> {
  if (file.size > MAX_E2E_KEYRING_BYTES) {
    useToastsStore.getState().push({
      kind: 'error',
      title: 'E2E import failed',
      body: 'That file is too large to be a keyring export.',
    });
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const json = String(reader.result ?? '');
      const ok = confirmFn(
        'Import E2E keyring?\n\n' +
          'This REPLACES this network’s encryption keyring (peers, sessions, settings) ' +
          'and resets your account identity on ALL networks. It cannot be undone.',
      );
      if (!ok) {
        resolve(false);
        return;
      }
      const sent = socketSend({ type: 'e2e-import', networkId, json });
      if (!sent) {
        useToastsStore.getState().push({
          kind: 'error',
          title: 'E2E import failed',
          body: 'Not connected to the Lurker server.',
        });
      }
      resolve(sent);
    };
    reader.onerror = () => {
      useToastsStore.getState().push({
        kind: 'error',
        title: 'E2E import failed',
        body: 'Could not read the selected file.',
      });
      resolve(false);
    };
    reader.readAsText(file);
  });
}
