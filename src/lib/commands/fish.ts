// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

export type FishAction = 'setkey' | 'delkey' | 'showkey' | 'keyx';

export type FishCommand =
  | { ok: true; action: FishAction; target: string; key?: string }
  | { ok: false; usage: string };

export type BlowfishSubcommand =
  | { ok: true; action: 'ui' }
  | { ok: true; action: 'status'; target: string }
  | { ok: true; action: 'setkey'; scope: 'server' | 'local'; target: string; key: string }
  | { ok: true; action: 'delkey'; target: string }
  | { ok: true; action: 'showkey'; target: string }
  | { ok: true; action: 'keyx'; scope: 'server' | 'local'; target: string }
  | { ok: false; usage: string };

const USAGE: Record<FishAction, string> = {
  setkey: 'usage: /setkey [#chan|nick] <key> (ecb:<key> for the older mode)',
  delkey: 'usage: /delkey [#chan|nick]',
  showkey: 'usage: /showkey [#chan|nick]',
  keyx: 'usage: /keyx [nick]',
};

export const BLOWFISH_USAGE =
  'usage: /blowfish [ui|status|set <key>|local <key>|del|show|keyx [nick]]';

export function parseFishCommand(
  action: FishAction,
  argLine: string,
  here: string | null,
): FishCommand {
  const words = argLine.trim().split(/\s+/).filter(Boolean);
  const usage = { ok: false as const, usage: USAGE[action] };
  if (action === 'setkey') {
    if (words.length === 1 && here) return { ok: true, action, target: here, key: words[0]! };
    if (words.length === 2) return { ok: true, action, target: words[0]!, key: words[1]! };
    return usage;
  }
  if (words.length > 1) return usage;
  const target = words[0] ?? here;
  return target ? { ok: true, action, target } : usage;
}

export function parseBlowfishCommand(argLine: string, here: string | null): BlowfishSubcommand {
  const words = argLine.trim().split(/\s+/).filter(Boolean);
  const usage = { ok: false as const, usage: BLOWFISH_USAGE };
  if (words.length === 0) return { ok: true, action: 'ui' };
  const sub = words[0]!.toLowerCase();
  const restWords = words.slice(1);
  if (sub === 'ui' || sub === 'manage' || sub === 'modal') {
    return restWords.length === 0 ? { ok: true, action: 'ui' } : usage;
  }
  if (sub === 'status') {
    if (restWords.length > 1) return usage;
    const target = restWords[0] ?? here;
    return target ? { ok: true, action: 'status', target } : usage;
  }
  if (sub === 'set' || sub === 'setkey' || sub === 'local') {
    const scope = sub === 'local' ? 'local' : 'server';
    if (restWords.length === 1 && here) {
      return { ok: true, action: 'setkey', scope, target: here, key: restWords[0]! };
    }
    if (restWords.length === 2) {
      return { ok: true, action: 'setkey', scope, target: restWords[0]!, key: restWords[1]! };
    }
    return usage;
  }
  if (sub === 'del' || sub === 'delkey' || sub === 'remove' || sub === 'off') {
    if (restWords.length > 1) return usage;
    const target = restWords[0] ?? here;
    return target ? { ok: true, action: 'delkey', target } : usage;
  }
  if (sub === 'show' || sub === 'showkey') {
    if (restWords.length > 1) return usage;
    const target = restWords[0] ?? here;
    return target ? { ok: true, action: 'showkey', target } : usage;
  }
  if (sub === 'keyx' || sub === 'exchange' || sub === 'local-keyx') {
    if (restWords.length > 1) return usage;
    const target = restWords[0] ?? here;
    const scope = sub === 'local-keyx' ? 'local' : 'server';
    return target ? { ok: true, action: 'keyx', scope, target } : usage;
  }
  return usage;
}

export function withoutFishKey(line: string): string {
  const m = /^(\/setkey)\s+(.*)$/is.exec(line);
  if (m) {
    const words = m[2]!.trim().split(/\s+/).filter(Boolean);
    return words.length === 2 ? `${m[1]} ${words[0]} ` : `${m[1]} `;
  }
  const bf = /^(\/(?:blowfish|fish)\s+(?:set|setkey|local))\s+(.*)$/is.exec(line);
  if (bf) {
    const words = bf[2]!.trim().split(/\s+/).filter(Boolean);
    return words.length === 2 ? `${bf[1]} ${words[0]} ` : `${bf[1]} `;
  }
  return line;
}
