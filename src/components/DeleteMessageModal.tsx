// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import React, { useEffect, useRef, useState } from 'react';
import { AppModal } from './AppModal';
import { useRedactionsStore } from '../stores/redactions';
import { socketSend } from '../services/socketBus';
import { stripFormatting } from '../shared/textMatch';

export const DeleteMessageModal: React.FC = () => {
  const prompt = useRedactionsStore((s) => s.prompt);
  const closePrompt = useRedactionsStore((s) => s.closePrompt);

  const [reason, setReason] = useState('');
  const [notSent, setNotSent] = useState(false);
  const inputEl = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!prompt.open) return;
    setReason('');
    setNotSent(false);
    const id = setTimeout(() => inputEl.current?.focus(), 0);
    return () => clearTimeout(id);
  }, [prompt.open, prompt.messageId]);

  useEffect(() => {
    return () => {
      useRedactionsStore.getState().closePrompt();
    };
  }, []);

  if (!prompt.open || prompt.messageId == null) return null;

  const plainText = stripFormatting(prompt.text);
  const quote = plainText
    ? prompt.nick
      ? `<${prompt.nick}> ${plainText}`
      : plainText
    : '';

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (prompt.messageId == null) return;
    const given = reason.trim();
    const ok = socketSend({
      type: 'redact',
      ...(prompt.networkId != null ? { networkId: prompt.networkId } : {}),
      ...(prompt.target ? { target: prompt.target } : {}),
      messageId: prompt.messageId,
      ...(given ? { reason: given } : {}),
    });
    if (!ok) {
      setNotSent(true);
      return;
    }
    closePrompt();
  };

  return (
    <AppModal open={prompt.open} onClose={closePrompt} title="Delete message" width="440px">
      <form onSubmit={handleSubmit} className="space-y-4">
        {quote && (
          <p className="m-0 rounded border-l-2 border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--fg-muted)] max-h-28 overflow-y-auto break-words whitespace-pre-wrap">
            {quote}
          </p>
        )}
        <label className="block space-y-1.5">
          <span className="block text-[11px] uppercase tracking-wider text-[var(--fg-muted)]">
            Reason
          </span>
          <input
            ref={inputEl}
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="optional"
            autoComplete="off"
            className="w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm text-[var(--fg)] focus:border-[var(--accent)] focus:outline-none"
          />
        </label>
        {notSent ? (
          <p role="alert" className="m-0 text-xs text-[var(--bad)]">
            Not connected. Nothing was sent.
          </p>
        ) : (
          <p className="m-0 text-xs text-[var(--fg-muted)]">This can&apos;t be undone.</p>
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
            className="rounded-md border border-[var(--bad)] bg-[var(--bad)] px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90"
          >
            Delete
          </button>
        </div>
      </form>
    </AppModal>
  );
};
