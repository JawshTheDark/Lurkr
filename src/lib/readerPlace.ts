// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

// Where the reader is in the mounted message list (#1711), so the buffers ring
// avoids dropping rows near or above a scrolled-back reader.

export type ReaderPlace = (key: string, evicting: number) => 'fine' | 'away' | 'hold' | number;

let place: ReaderPlace | null = null;

export function setReaderPlace(fn: ReaderPlace): () => void {
  place = fn;
  return () => {
    if (place === fn) place = null;
  };
}

export function readerPlace(key: string, evicting: number): ReturnType<ReaderPlace> {
  return place?.(key, evicting) ?? 'fine';
}
