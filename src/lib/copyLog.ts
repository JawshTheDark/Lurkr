// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import type { ConsolidationGroup, NickEntry, RenameEntry } from '../shared/consolidate.js';
import {
  messageLogLine,
  stamped,
  type LogLineContext,
  type LogMessage,
} from '../shared/logLine.js';
import { limitPhrase } from '../utils/consolidate.js';

export type { LogMessage };

export interface LogRow<M extends LogMessage> {
  m?: M;
  divider?: string;
  dateStr?: string;
  consolidation?: boolean;
  groups?: ConsolidationGroup[];
  time?: string;
}

export interface LogContext<M extends LogMessage> extends LogLineContext<M> {
  modePhrase(g: ConsolidationGroup): string;
}

const GROUP_WORDS: Partial<Record<ConsolidationGroup['kind'], string>> = {
  joined: ' joined',
  left: ' left',
  reconnected: ' reconnected',
  joinedAndLeft: ' joined briefly',
  rehosted: ' changed host',
};

function consolidationBody<M extends LogMessage>(
  groups: ConsolidationGroup[],
  ctx: LogContext<M>,
): string {
  return groups
    .map((g) => {
      let out = '';
      g.visible.forEach((item, i) => {
        if (i > 0) out += i === g.visible.length - 1 && g.hidden === 0 ? ' and ' : ', ';
        out +=
          g.kind === 'renamed'
            ? `${(item as RenameEntry).from} → ${(item as RenameEntry).to}`
            : (item as NickEntry).nick;
      });
      if (g.hidden > 0) out += `, and ${g.hidden} ${g.hidden === 1 ? 'other' : 'others'}`;
      if (g.kind === 'limitSet' || g.kind === 'limitRemoved') {
        return limitPhrase(g, ctx.modeWords !== false);
      }
      return out + (GROUP_WORDS[g.kind] ?? (g.letter ? ctx.modePhrase(g) : ''));
    })
    .join('; ');
}

export function logLine<M extends LogMessage>(row: LogRow<M>, ctx: LogContext<M>): string | null {
  if (row.divider) return row.divider === 'date' && row.dateStr ? `--- ${row.dateStr} ---` : null;
  if (row.consolidation) {
    return stamped(ctx.time(row.time), `-- ${consolidationBody(row.groups ?? [], ctx)}`);
  }
  return row.m ? messageLogLine(row.m, ctx) : null;
}

const ROW_SELECTOR = '.line, .unread-divider, .presence-divider, .date-divider, .cleared-divider';
const CELL_SELECTOR =
  ':scope > .time, :scope > .prefix, :scope > .body, :scope > .head > .prefix, :scope > .head > .relay-source, :scope > .head > .time';

function unselectable(node: Node, within: Element): boolean {
  const view = within.ownerDocument.defaultView;
  for (let el = node.parentElement; el && view; el = el.parentElement) {
    const style = view.getComputedStyle(el);
    if (style.display === 'none' || style.userSelect === 'none') return true;
    if (el === within) break;
  }
  return false;
}

function touches(range: Range, el: Element): boolean {
  if (!range.intersectsNode(el)) return false;
  const doc = el.ownerDocument;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) continue;
    const part = doc.createRange();
    part.selectNodeContents(node);
    if (node === range.startContainer) part.setStart(node, range.startOffset);
    if (node === range.endContainer) part.setEnd(node, range.endOffset);
    if (part.toString().trim() !== '' && !unselectable(node, el)) return true;
  }
  return false;
}

export function trimBlankEdges(text: string): string {
  return text.replace(/^\s*\n\s*|\s*\n\s*$/g, '');
}

export interface RowSelection {
  total: number;
  indexes: number[];
  withinCell: boolean;
}

const BODY_EXTRAS = '.reply-quote, .attachments, .reaction-row, .time';

function wholeLine(range: Range, row: Element): boolean {
  const body = row.querySelector(':scope > .body');
  if (!body) return false;
  const doc = row.ownerDocument;
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  let first: Node | null = null;
  let last: Node | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim() || node.parentElement?.closest(BODY_EXTRAS)) continue;
    if (unselectable(node, body)) continue;
    first ??= node;
    last = node;
  }
  if (!first || !last) return false;
  const words = doc.createRange();
  words.setStart(first, 0);
  words.setEnd(last, last.textContent?.length ?? 0);
  return (
    range.compareBoundaryPoints(Range.START_TO_START, words) <= 0 &&
    range.compareBoundaryPoints(Range.END_TO_END, words) >= 0
  );
}

export function selectedRows(scroller: Element, sel: Selection | null): RowSelection {
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
    return { total: 0, indexes: [], withinCell: false };
  }
  const range = sel.getRangeAt(0);
  const els = Array.from(scroller.querySelectorAll(ROW_SELECTOR));
  let first = -1;
  let last = -1;
  for (let i = 0; i < els.length; i++) {
    if (touches(range, els[i])) {
      if (first === -1) first = i;
      last = i;
    }
  }
  if (first === -1) return { total: els.length, indexes: [], withinCell: false };
  let withinCell = false;
  if (first === last && !wholeLine(range, els[first])) {
    const startEl =
      range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
    const endEl =
      range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement;
    const startCell = startEl?.closest(CELL_SELECTOR) ?? null;
    const endCell = endEl?.closest(CELL_SELECTOR) ?? null;
    withinCell = !!startCell && startCell === endCell;
  }
  const indexes: number[] = [];
  for (let i = first; i <= last; i++) indexes.push(i);
  return { total: els.length, indexes, withinCell };
}
