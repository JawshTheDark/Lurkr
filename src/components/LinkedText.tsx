// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import React, { useState } from 'react';
import { URL_PATTERN_SOURCE } from '../shared/urlPattern';
import { useBuffersStore } from '../stores/buffers';
import { useSettingsStore } from '../stores/settings';
import { useThemesStore } from '../stores/themes';
import { getMircPalette } from '../lib/nickTheme';
import { openExternalUrl } from '../lib/externalUrl';
import { hidesText, ircColor, MONOSPACE_RUN_FONT, parseIrcFormatting } from '../utils/nickColor';

interface Segment {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  reverse?: boolean;
  mono?: boolean;
  fg?: string;
  bg?: string;
  spoiler?: boolean;
}

/**
 * Convert IRC formatting runs (mIRC 0–98 palette, 99 reset, hex truecolour \x04,
 * and toggle codes) into renderable styled segments using the active theme palette.
 */
function parseIrcSegments(input: string, mircPalette: readonly string[]): Segment[] {
  const runs = parseIrcFormatting(input);
  const out: Segment[] = [];
  for (const run of runs) {
    if (!run.text) continue;
    const fg = run.fg != null ? (ircColor(run.fg, mircPalette) ?? undefined) : undefined;
    const bg = run.bg != null ? (ircColor(run.bg, mircPalette) ?? undefined) : undefined;
    out.push({
      text: run.text,
      bold: run.bold || undefined,
      italic: run.italic || undefined,
      underline: run.underline || undefined,
      strike: run.strike || undefined,
      reverse: run.reverse || undefined,
      mono: run.monospace || undefined,
      fg,
      bg,
      spoiler: hidesText(run.fg, run.bg) || undefined,
    });
  }
  return out;
}

const SpoilerSpan: React.FC<{ children: React.ReactNode; spoilerColor?: string }> = ({
  children,
  spoilerColor,
}) => {
  const [revealed, setRevealed] = useState(false);
  return (
    <span
      onClick={(e) => {
        e.stopPropagation();
        setRevealed((r) => !r);
      }}
      title={revealed ? undefined : 'Click to reveal spoiler'}
      style={{
        background: revealed ? 'var(--alt-bg)' : spoilerColor || 'var(--fg)',
        color: revealed ? 'inherit' : 'transparent',
        borderRadius: '3px',
        padding: '0 3px',
        cursor: 'pointer',
        userSelect: revealed ? 'text' : 'none',
      }}
    >
      {children}
    </span>
  );
};

interface LinkedTextProps {
  text: string;
  networkId?: number | null;
  /** Render IRC formatting without nested clickable links/buttons (safe inside buttons). */
  disableLinks?: boolean;
}

const CHANNEL_MENTION_RE = /#+[A-Za-z0-9_\-.+#/]*[A-Za-z0-9_\-+#/]/g;

function pushPlainWithChannels(
  slice: string,
  keyPrefix: string,
  networkId: number | null | undefined,
  parts: React.ReactNode[],
): void {
  if (!slice) return;
  if (networkId == null) {
    parts.push(slice);
    return;
  }

  let chLast = 0;
  let cm: RegExpExecArray | null;
  CHANNEL_MENTION_RE.lastIndex = 0;
  while ((cm = CHANNEL_MENTION_RE.exec(slice)) !== null) {
    const prevCh = cm.index > 0 ? slice[cm.index - 1] : '';
    if (prevCh && /[A-Za-z0-9_&#]/.test(prevCh)) continue;

    if (cm.index > chLast) {
      parts.push(slice.slice(chLast, cm.index));
    }
    const ch = cm[0];
    parts.push(
      <a
        key={`${keyPrefix}-ch-${cm.index}`}
        role="link"
        tabIndex={0}
        data-channel={ch}
        className="channel-mention-link"
        title={`Join or switch to ${ch}`}
        onClick={(e) => {
          const sel = typeof window !== 'undefined' ? window.getSelection?.() : null;
          if (sel && !sel.isCollapsed && sel.toString().length > 0) return;
          e.preventDefault();
          e.stopPropagation();
          useBuffersStore.getState().joinOrToast(networkId, ch);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            useBuffersStore.getState().joinOrToast(networkId, ch);
          }
        }}
      >
        {ch}
      </a>,
    );
    chLast = cm.index + ch.length;
  }

  if (chLast < slice.length) {
    parts.push(slice.slice(chLast));
  }
}

export const LinkedText: React.FC<LinkedTextProps> = ({
  text,
  networkId,
  disableLinks = false,
}) => {
  const _settingVals = useSettingsStore((s) => s.values);
  const _savedThemes = useThemesStore((s) => s.saved);
  void _settingVals;
  void _savedThemes;
  if (!text) return null;
  const segments = parseIrcSegments(text, getMircPalette());

  const renderRichText = (str: string, keyPrefix: string) => {
    if (disableLinks) return str;
    const parts: React.ReactNode[] = [];
    const tokenRe = new RegExp(`(${URL_PATTERN_SOURCE}|\\|\\|[^|]+\\|\\|)`, 'gi');
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(str)) !== null) {
      if (m.index > last) {
        pushPlainWithChannels(str.slice(last, m.index), `${keyPrefix}-${last}`, networkId, parts);
      }
      const tok = m[0];
      if (tok.startsWith('||') && tok.endsWith('||') && tok.length > 4) {
        parts.push(
          <SpoilerSpan key={`${keyPrefix}-sp-${m.index}`}>{tok.slice(2, -2)}</SpoilerSpan>,
        );
      } else if (/^(?:https?:\/\/|www\.)/i.test(tok)) {
        const href = /^www\./i.test(tok) ? `https://${tok}` : tok;
        parts.push(
          <a
            key={`${keyPrefix}-url-${m.index}`}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
              e.preventDefault();
              openExternalUrl(href);
            }}
            style={{ color: 'var(--link)', textDecoration: 'underline', wordBreak: 'break-all' }}
          >
            {tok}
          </a>,
        );
      } else {
        parts.push(tok);
      }
      last = m.index + tok.length;
    }
    if (last < str.length) {
      pushPlainWithChannels(str.slice(last), `${keyPrefix}-${last}`, networkId, parts);
    }
    return parts;
  };

  return (
    <>
      {segments.map((seg, idx) => {
        const style: React.CSSProperties = {
          fontWeight: seg.bold ? 700 : undefined,
          fontStyle: seg.italic ? 'italic' : undefined,
          textDecoration:
            [seg.underline ? 'underline' : '', seg.strike ? 'line-through' : '']
              .filter(Boolean)
              .join(' ') || undefined,
          fontFamily: seg.mono ? MONOSPACE_RUN_FONT : undefined,
        };
        if (seg.spoiler && !disableLinks) {
          return (
            <span key={idx} style={style}>
              <SpoilerSpan spoilerColor={seg.fg}>{seg.text}</SpoilerSpan>
            </span>
          );
        }
        const fg = seg.reverse ? seg.bg ?? 'var(--bg)' : seg.fg;
        const bg = seg.reverse ? seg.fg ?? 'var(--fg)' : seg.bg;
        if (fg) style.color = fg;
        if (bg) style.backgroundColor = bg;
        return (
          <span key={idx} style={style}>
            {renderRichText(seg.text, `s${idx}`)}
          </span>
        );
      })}
    </>
  );
};
