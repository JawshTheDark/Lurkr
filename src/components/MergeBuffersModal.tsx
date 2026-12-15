// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import React, { useEffect, useMemo, useState } from 'react';
import { AppModal } from './AppModal';
import { api, type ApiError } from '../api';
import { useBuffersStore } from '../stores/buffers';
import { useNetworksStore } from '../stores/networks';
import { useMergeBuffersStore } from '../stores/mergeBuffers';
import { sameName } from '../utils/foldName';
import { isMergeable, mergeRefusal, mergeSources } from '../lib/mergeBuffers';

const TYPED = 'typed';

export const MergeBuffersModal: React.FC = () => {
  const prompt = useMergeBuffersStore((s) => s.prompt);
  const closePrompt = useMergeBuffersStore((s) => s.closePrompt);
  const buffersMap = useBuffersStore((s) => s.buffers);
  const networks = useNetworksStore((s) => s.networks);

  const mergeable = useMemo(
    () =>
      Object.values(buffersMap)
        .filter(isMergeable)
        .sort((a, b) => a.target.localeCompare(b.target)),
    [buffersMap],
  );

  const networkChoices = useMemo(
    () => networks.filter((n) => mergeable.some((b) => b.networkId === n.id)),
    [networks, mergeable],
  );

  const [networkId, setNetworkId] = useState<number | null>(null);
  const [intoId, setIntoId] = useState<number | null>(null);
  const [fromChoice, setFromChoice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!prompt.open) return;
    const initialNet = prompt.networkId ?? networkChoices[0]?.id ?? null;
    setNetworkId(initialNet);
    setIntoId(prompt.intoId ?? null);
    setFromChoice(prompt.fromName ? TYPED : '');
    setBusy(false);
    setError('');
  }, [prompt.open, prompt.networkId, prompt.intoId, prompt.fromName]);

  useEffect(() => {
    return () => {
      useMergeBuffersStore.getState().closePrompt();
    };
  }, []);

  const intoChoices = useMemo(
    () => mergeable.filter((b) => b.networkId === networkId),
    [mergeable, networkId],
  );
  const into = useMemo(
    () => intoChoices.find((b) => b.id === intoId) ?? null,
    [intoChoices, intoId],
  );
  const fromChoices = useMemo(
    () => (into ? mergeSources(into, mergeable) : []),
    [into, mergeable],
  );

  const typedMatch = useMemo(() => {
    const name = prompt.fromName;
    if (!name) return null;
    return fromChoices.find((b) => sameName(b.networkId, b.target, name)) ?? null;
  }, [prompt.fromName, fromChoices]);

  const typedOnly = useMemo(() => {
    const name = prompt.fromName;
    if (!name || !into) return false;
    return !Object.values(buffersMap).some(
      (b) => b.networkId === into.networkId && sameName(b.networkId, b.target, name),
    );
  }, [prompt.fromName, into, buffersMap]);

  useEffect(() => {
    if (!prompt.open) return;
    if (typedMatch && (fromChoice === TYPED || fromChoice === '')) {
      setFromChoice(String(typedMatch.id));
      return;
    }
    if (fromChoice === TYPED && typedOnly) return;
    if (fromChoice && !fromChoices.some((b) => String(b.id) === fromChoice)) {
      setFromChoice('');
    }
  }, [prompt.open, intoId, typedMatch, typedOnly, fromChoices, fromChoice]);

  if (!prompt.open) return null;

  const showNetwork = prompt.networkId == null && networkChoices.length > 1;
  const fromName =
    fromChoice === TYPED
      ? prompt.fromName
      : fromChoices.find((b) => String(b.id) === fromChoice)?.target ?? '';
  const canSubmit = Boolean(into && fromName);
  const summary = canSubmit
    ? `Everything in ${fromName} moves into ${into!.target}, and ${fromName} goes away. This can't be undone.`
    : '';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || busy || intoId == null) return;
    setBusy(true);
    setError('');
    try {
      await api('/api/buffers/merge', {
        method: 'POST',
        body:
          fromChoice === TYPED
            ? { intoBufferId: intoId, from: prompt.fromName }
            : { intoBufferId: intoId, fromBufferId: Number(fromChoice) },
      });
      closePrompt();
    } catch (e2) {
      const err = e2 as ApiError;
      const code = (err?.data as { code?: string } | null)?.code;
      setError(mergeRefusal(code, err?.message || 'The merge failed.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppModal open={prompt.open} onClose={closePrompt} title="Merge buffers" width="460px">
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {showNetwork && (
          <label className="block space-y-1">
            <span className="block text-[11px] uppercase tracking-wider text-[var(--fg-muted)]">
              Network
            </span>
            <select
              value={networkId ?? ''}
              onChange={(e) => {
                setNetworkId(Number(e.target.value));
                setIntoId(null);
                setFromChoice(prompt.fromName ? TYPED : '');
              }}
              className="w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm text-[var(--fg)]"
            >
              {networkChoices.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.name}
                </option>
              ))}
            </select>
          </label>
        )}

        <label className="block space-y-1">
          <span className="block text-[11px] uppercase tracking-wider text-[var(--fg-muted)]">
            Keep
          </span>
          <select
            value={intoId ?? ''}
            onChange={(e) => setIntoId(e.target.value ? Number(e.target.value) : null)}
            className="w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm text-[var(--fg)]"
          >
            <option value="" disabled>
              choose a buffer
            </option>
            {intoChoices.map((b) => (
              <option key={b.id} value={b.id}>
                {b.target}
              </option>
            ))}
          </select>
        </label>

        <label className="block space-y-1">
          <span className="block text-[11px] uppercase tracking-wider text-[var(--fg-muted)]">
            Merge into it
          </span>
          <select
            value={fromChoice}
            disabled={intoId == null}
            onChange={(e) => setFromChoice(e.target.value)}
            className="w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm text-[var(--fg)] disabled:opacity-50"
          >
            <option value="" disabled>
              choose a buffer
            </option>
            {typedOnly && (
              <option value={TYPED}>{prompt.fromName} (closed)</option>
            )}
            {fromChoices.map((b) => (
              <option key={b.id} value={String(b.id)}>
                {b.target}
              </option>
            ))}
          </select>
        </label>

        {summary && <p className="m-0 text-xs text-[var(--fg-muted)]">{summary}</p>}
        <p className="m-0 text-xs text-[var(--fg-muted)]">
          A channel you are in can&apos;t be merged away. Part it first.
        </p>
        {error && (
          <p role="alert" className="m-0 text-xs text-[var(--bad)]">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={closePrompt}
            className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs font-medium text-[var(--fg)] hover:bg-[var(--bg-hover)]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!canSubmit || busy}
            className="rounded-md border border-[var(--accent)] bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-black hover:opacity-90 disabled:opacity-50"
          >
            {busy ? 'Merging…' : 'Merge'}
          </button>
        </div>
      </form>
    </AppModal>
  );
};
