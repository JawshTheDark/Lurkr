// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import React, { useEffect, useRef, useState } from 'react';
import { AppModal } from './AppModal';
import { CATEGORY_NAME_MAX, useCategoriesStore } from '../stores/categories';

export const CategoryNameModal: React.FC = () => {
  const editor = useCategoriesStore((s) => s.editor);
  const categories = useCategoriesStore((s) => s.categories);
  const byId = useCategoriesStore((s) => s.byId);
  const byName = useCategoriesStore((s) => s.byName);
  const create = useCategoriesStore((s) => s.create);
  const rename = useCategoriesStore((s) => s.rename);
  const closeEditor = useCategoriesStore((s) => s.closeEditor);
  void categories;

  const renaming = editor.renameId != null ? byId(editor.renameId) : undefined;
  const [draft, setDraft] = useState('');
  const [failed, setFailed] = useState(false);
  const inputEl = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!editor.open) return;
    setDraft(renaming?.name ?? '');
    setFailed(false);
    const id = setTimeout(() => {
      inputEl.current?.focus();
      inputEl.current?.select();
    }, 0);
    return () => clearTimeout(id);
  }, [editor.open, editor.renameId, renaming?.name]);

  if (!editor.open) return null;

  const trimmed = draft.replace(/\s+/g, ' ').trim();
  const other = trimmed ? byName(trimmed) : undefined;
  const taken = other && other.id !== renaming?.id ? other : null;
  const canSave = Boolean(trimmed && !taken && trimmed !== renaming?.name);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSave) return;
    const ok = renaming
      ? rename(renaming.id, trimmed)
      : create(trimmed, editor.place ?? null);
    if (!ok) {
      setFailed(true);
      return;
    }
    closeEditor();
  };

  return (
    <AppModal
      open={editor.open}
      onClose={closeEditor}
      title={renaming ? 'Rename category' : 'New category'}
      width="400px"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-2">
          <input
            ref={inputEl}
            type="text"
            value={draft}
            maxLength={CATEGORY_NAME_MAX}
            onChange={(e) => {
              setDraft(e.target.value);
              setFailed(false);
            }}
            autoComplete="off"
            spellCheck={false}
            aria-label="Category name"
            placeholder="e.g. Work"
            className="w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm text-[var(--fg)] focus:border-[var(--accent)] focus:outline-none"
          />
          {failed ? (
            <p className="m-0 text-xs text-[var(--bad)]">
              Not connected to the server. Try again in a moment.
            </p>
          ) : taken ? (
            <p className="m-0 text-xs text-[var(--warn)]">
              There is already a category named {taken.name}.
            </p>
          ) : editor.place ? (
            <p className="m-0 text-xs text-[var(--fg-muted)]">
              {editor.place.target} will be moved into it.
            </p>
          ) : null}
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={closeEditor}
            className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs font-medium text-[var(--fg)] hover:bg-[var(--bg-hover)]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!canSave}
            className="rounded-md border border-[var(--accent)] bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-black hover:opacity-90 disabled:opacity-50"
          >
            {renaming ? 'Rename' : 'Create'}
          </button>
        </div>
      </form>
    </AppModal>
  );
};
