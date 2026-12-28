// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  RefreshCw,
  Shield,
  Trash2,
} from 'lucide-react';
import { AppModal } from './AppModal';
import { socketSend } from '../services/socketBus';
import { useDesktopUiStore } from '../stores/desktopUi';
import { useFishTargetsStore } from '../stores/fishTargets';
import { useLocalFishKeysStore } from '../stores/localFishKeys';
import { useNetworksStore } from '../stores/networks';
import { parseFishKey, type FishMode } from '../lib/fish/codec';
import { pushFishInfo, sendLocalDhKeyx } from '../lib/fish/outgoing';
import { isChannelTarget } from '../shared/channels';

interface FishEncryptionSectionProps {
  networkId: number | null;
  target: string;
  issuingTarget?: string;
  inline?: boolean;
  onActionDone?: () => void;
}

export const FishEncryptionSection: React.FC<FishEncryptionSectionProps> = ({
  networkId,
  target,
  issuingTarget,
  inline = false,
  onActionDone,
}) => {
  const serverKeyed = useFishTargetsStore((s) => s.hasKey(networkId, target));
  const localEntry = useLocalFishKeysStore((s) => s.getKey(networkId, target));
  const autoAnswerDh1080 = useLocalFishKeysStore((s) => s.autoAnswerDh1080);

  const [storageMode, setStorageMode] = useState<'server' | 'local'>(() =>
    !serverKeyed && localEntry ? 'local' : 'server',
  );
  const [cipherMode, setCipherMode] = useState<FishMode>(() => localEntry?.mode ?? 'cbc');
  const [keyInput, setKeyInput] = useState('');
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [revealLocal, setRevealLocal] = useState(false);
  const [copiedLocal, setCopiedLocal] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    setStorageMode(!serverKeyed && localEntry ? 'local' : 'server');
    if (localEntry) setCipherMode(localEntry.mode);
    setKeyInput('');
    setRevealLocal(false);
    setFeedback(null);
  }, [networkId, target, serverKeyed, Boolean(localEntry)]);

  const isDm = !!target && !isChannelTarget(target);
  const reportTarget = issuingTarget || target;
  const anyEncrypted = serverKeyed || !!localEntry;

  const normalizeKeyWithMode = (raw: string): string => {
    const trimmed = raw.trim();
    if (/^(cbc|ecb):/i.test(trimmed)) return trimmed;
    return `${cipherMode}:${trimmed}`;
  };

  const handleSetKey = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (networkId == null || !target) return;
    const raw = keyInput.trim();
    if (!raw) {
      setFeedback({ kind: 'err', text: 'Enter a Blowfish key or passphrase.' });
      return;
    }
    const normalized = normalizeKeyWithMode(raw);
    const parsed = parseFishKey(normalized);
    if (!parsed.ok) {
      setFeedback({ kind: 'err', text: `Invalid key: ${parsed.reason}.` });
      return;
    }

    if (storageMode === 'server') {
      const sent = socketSend({
        type: 'fish',
        action: 'setkey',
        networkId,
        target,
        issuingTarget: reportTarget,
        key: normalized,
      });
      if (!sent) {
        setFeedback({ kind: 'err', text: 'Not connected to the Lurker server.' });
        return;
      }
      setKeyInput('');
      setFeedback({
        kind: 'ok',
        text: `Sent Server FiSH key (${parsed.mode.toUpperCase()}) for ${target}.`,
      });
      onActionDone?.();
      return;
    }

    const res = useLocalFishKeysStore.getState().setKey(networkId, target, normalized);
    if (!res.ok) {
      setFeedback({ kind: 'err', text: `Invalid key: ${res.reason}.` });
      return;
    }
    setKeyInput('');
    setRevealLocal(false);
    pushFishInfo(
      networkId,
      reportTarget,
      `Set local Blowfish (${res.mode.toUpperCase()}) key for ${target}.`,
    );
    setFeedback({
      kind: 'ok',
      text: `Saved local Blowfish (${res.mode.toUpperCase()}) key for ${target}.`,
    });
    onActionDone?.();
  };

  const handleShowServerKey = () => {
    if (networkId == null || !target) return;
    const sent = socketSend({
      type: 'fish',
      action: 'showkey',
      networkId,
      target,
      issuingTarget: reportTarget,
    });
    if (!sent) {
      setFeedback({ kind: 'err', text: 'Not connected to the Lurker server.' });
      return;
    }
    setFeedback({
      kind: 'ok',
      text: `Requested Server FiSH key for ${target}; check ${reportTarget} for output.`,
    });
  };

  const handleRemoveServerKey = () => {
    if (networkId == null || !target) return;
    const sent = socketSend({
      type: 'fish',
      action: 'delkey',
      networkId,
      target,
      issuingTarget: reportTarget,
    });
    if (!sent) {
      setFeedback({ kind: 'err', text: 'Not connected to the Lurker server.' });
      return;
    }
    setFeedback({ kind: 'ok', text: `Removed Server FiSH key for ${target}.` });
  };

  const handleRemoveLocalKey = () => {
    if (networkId == null || !target) return;
    const deleted = useLocalFishKeysStore.getState().deleteKey(networkId, target);
    if (deleted) {
      pushFishInfo(networkId, reportTarget, `Removed local Blowfish key for ${target}.`);
      setFeedback({ kind: 'ok', text: `Removed local Blowfish key for ${target}.` });
      setRevealLocal(false);
    }
  };

  const handleDh1080 = () => {
    if (networkId == null || !isDm) return;
    if (storageMode === 'server') {
      const sent = socketSend({
        type: 'fish',
        action: 'keyx',
        networkId,
        target,
        issuingTarget: reportTarget,
      });
      if (!sent) {
        setFeedback({ kind: 'err', text: 'Not connected to the Lurker server.' });
        return;
      }
      setFeedback({
        kind: 'ok',
        text: `Initiated Server DH1080 key exchange with ${target}.`,
      });
      return;
    }
    if (sendLocalDhKeyx(networkId, target, reportTarget)) {
      setFeedback({
        kind: 'ok',
        text: `Sent local DH1080_INIT notice to ${target}.`,
      });
    } else {
      setFeedback({ kind: 'err', text: 'Not connected to the Lurker server.' });
    }
  };

  const copyLocalKey = async () => {
    if (!localEntry) return;
    try {
      await navigator.clipboard.writeText(`${localEntry.mode}:${localEntry.key}`);
      setCopiedLocal(true);
      setTimeout(() => setCopiedLocal(false), 1800);
    } catch {
      /* clipboard may be blocked in restricted contexts */
    }
  };

  return (
    <div className={inline ? 'space-y-3' : 'space-y-4'}>
      {/* Status Header */}
      <div className="channel-section-header">
        <span className="channel-section-label flex items-center gap-1.5">
          <Lock className="w-3.5 h-3.5" />
          <span>FiSH Blowfish Encryption</span>
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {serverKeyed && (
            <span className="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
              Server Key set
            </span>
          )}
          {localEntry && (
            <span className="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide bg-sky-500/15 text-sky-400 border border-sky-500/30">
              Local {localEntry.mode.toUpperCase()}
            </span>
          )}
          {!anyEncrypted && (
            <span className="text-[11px] font-medium text-[var(--fg-muted)]">No key set</span>
          )}
        </div>
      </div>

      {serverKeyed && localEntry && (
        <p className="m-0 rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-300">
          Both Server FiSH and Local Blowfish keys exist for {target}. Outgoing encryption is handled by the server so messages are never double-encrypted.
        </p>
      )}

      {/* Storage Mode & Cipher Mode */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="btn-bar" role="group" aria-label="Blowfish key storage">
          <button
            type="button"
            aria-pressed={storageMode === 'server'}
            onClick={() => setStorageMode('server')}
            title="Store key on your Lurker server (synced across devices)"
          >
            Server Key
          </button>
          <button
            type="button"
            aria-pressed={storageMode === 'local'}
            onClick={() => setStorageMode('local')}
            title="Store key locally on this device (works on any IRC network/server)"
          >
            Local Key
          </button>
        </div>

        <div className="btn-bar" role="group" aria-label="Blowfish cipher mode">
          <button
            type="button"
            aria-pressed={cipherMode === 'cbc'}
            onClick={() => setCipherMode('cbc')}
            title="FiSH-CBC (+OK *...) — recommended"
          >
            CBC
          </button>
          <button
            type="button"
            aria-pressed={cipherMode === 'ecb'}
            onClick={() => setCipherMode('ecb')}
            title="Legacy FiSH-ECB (+OK ...)"
          >
            ECB
          </button>
        </div>
      </div>

      {/* Key Input Form */}
      <div className="flex items-center gap-1.5">
        <div className="relative flex-1 min-w-0">
          <input
            type={showPassphrase ? 'text' : 'password'}
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleSetKey();
              }
            }}
            placeholder={
              storageMode === 'server'
                ? 'Passphrase (up to 56 bytes, no spaces)'
                : 'Local passphrase (stored on this device)'
            }
            aria-label="Blowfish key"
            autoComplete="off"
            spellCheck={false}
            className="w-full rounded border border-[var(--border)] bg-[var(--bg)] pl-2.5 pr-8 py-1.5 text-xs text-[var(--fg)] focus:border-[var(--accent)] focus:outline-none font-mono"
          />
          <button
            type="button"
            onClick={() => setShowPassphrase((v) => !v)}
            aria-label={showPassphrase ? 'Hide passphrase' : 'Show passphrase'}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 text-[var(--fg-muted)] hover:text-[var(--fg)]"
          >
            {showPassphrase ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
          </button>
        </div>
        <button
          type="button"
          onClick={() => handleSetKey()}
          className="inline-flex items-center gap-1.5 rounded border border-[var(--accent)]/60 bg-[var(--accent)]/15 px-3 py-1.5 text-xs font-medium text-[var(--fg)] hover:bg-[var(--accent)]/25 whitespace-nowrap"
        >
          <KeyRound className="w-3.5 h-3.5" />
          <span>Set Key</span>
        </button>
      </div>

      {/* Existing Key Actions */}
      <div className="flex flex-wrap items-center gap-1.5">
        {serverKeyed && (
          <>
            <button
              type="button"
              onClick={handleShowServerKey}
              className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-xs text-[var(--fg)] hover:bg-[var(--bg-soft)]"
            >
              <Eye className="w-3 h-3" />
              <span>Show Server Key</span>
            </button>
            <button
              type="button"
              onClick={handleRemoveServerKey}
              className="inline-flex items-center gap-1 rounded border border-red-500/40 bg-red-500/10 px-2.5 py-1 text-xs text-red-400 hover:bg-red-500/20"
            >
              <Trash2 className="w-3 h-3" />
              <span>Remove Server Key</span>
            </button>
          </>
        )}

        {localEntry && (
          <>
            <button
              type="button"
              onClick={() => setRevealLocal((v) => !v)}
              className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-xs text-[var(--fg)] hover:bg-[var(--bg-soft)]"
            >
              {revealLocal ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
              <span>{revealLocal ? 'Hide Local Key' : 'Show Local Key'}</span>
            </button>
            <button
              type="button"
              onClick={handleRemoveLocalKey}
              className="inline-flex items-center gap-1 rounded border border-red-500/40 bg-red-500/10 px-2.5 py-1 text-xs text-red-400 hover:bg-red-500/20"
            >
              <Trash2 className="w-3 h-3" />
              <span>Remove Local Key</span>
            </button>
          </>
        )}

        {isDm && (
          <button
            type="button"
            onClick={handleDh1080}
            className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-xs text-[var(--fg)] hover:bg-[var(--bg-soft)]"
            title={
              storageMode === 'server'
                ? 'Initiate DH1080 key exchange via Lurker server (/keyx)'
                : 'Initiate local DH1080 key exchange via IRC NOTICE'
            }
          >
            <RefreshCw className="w-3 h-3" />
            <span>DH1080 Key Exchange</span>
          </button>
        )}
      </div>

      {/* Inline Local Key Reveal */}
      {localEntry && revealLocal && (
        <div className="flex items-center justify-between gap-2 rounded border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-xs">
          <code className="font-mono text-[11px] break-all text-[var(--fg)]">
            {localEntry.mode}:{localEntry.key}
          </code>
          <button
            type="button"
            onClick={copyLocalKey}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg)] shrink-0"
            title="Copy mode:key"
          >
            {copiedLocal ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copiedLocal ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      )}

      {storageMode === 'local' && (
        <label className="flex items-center gap-2 text-[11px] text-[var(--fg-muted)] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={autoAnswerDh1080}
            onChange={(e) => useLocalFishKeysStore.getState().setAutoAnswerDh1080(e.target.checked)}
          />
          <span>Auto-respond to incoming local DH1080 key exchanges when no server key is set</span>
        </label>
      )}

      {feedback && (
        <p
          role={feedback.kind === 'err' ? 'alert' : 'status'}
          className={`m-0 text-xs ${
            feedback.kind === 'err' ? 'text-[var(--bad)]' : 'text-emerald-400'
          }`}
        >
          {feedback.text}
        </p>
      )}

      <p className="m-0 text-[11px] text-[var(--fg-muted)]">
        Commands: <code>/blowfish</code>, <code>/setkey</code>, <code>/delkey</code>,{' '}
        <code>/showkey</code>
        {isDm ? (
          <>
            , <code>/keyx</code>
          </>
        ) : null}
        . Prefix a line with <code>+p </code> to send one message in plaintext.
      </p>
    </div>
  );
};

export const FishKeyModal: React.FC = () => {
  const modalTarget = useDesktopUiStore((s) => s.fishModalTarget);
  const closeFishModal = useDesktopUiStore((s) => s.closeFishModal);
  const networks = useNetworksStore((s) => s.networks);

  const networkName = modalTarget
    ? networks.find((n) => n.id === modalTarget.networkId)?.name ||
      `Network ${modalTarget.networkId}`
    : '';

  return (
    <AppModal
      open={!!modalTarget}
      onClose={closeFishModal}
      width="500px"
      title={
        <span className="flex items-center gap-2">
          <Shield className="w-4 h-4 text-[var(--accent)]" />
          <span>Blowfish Encryption</span>
        </span>
      }
      subtitle={modalTarget ? `${modalTarget.target} · ${networkName}` : undefined}
      footer={
        <div className="flex justify-end">
          <button
            type="button"
            onClick={closeFishModal}
            className="rounded border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs text-[var(--fg)] hover:bg-[var(--bg-soft)]"
          >
            Close
          </button>
        </div>
      }
    >
      {modalTarget && (
        <FishEncryptionSection
          networkId={modalTarget.networkId}
          target={modalTarget.target}
        />
      )}
    </AppModal>
  );
};
