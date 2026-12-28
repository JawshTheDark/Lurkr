// Copyright (c) 2026 Brad Root
// SPDX-License-Identifier: MPL-2.0

import { socketSend, socketSendWithAck } from '../../services/socketBus';
import { useBuffersStore, idFor } from '../../stores/buffers';
import { useNetworksStore } from '../../stores/networks';
import { useSettingsStore } from '../../stores/settings';
import { useThemesStore } from '../../stores/themes';
import { useWhoisStore } from '../../stores/whois';
import { useChanlistStore } from '../../stores/chanlist';
import { useDccStore } from '../../stores/dcc';
import { useIgnoresStore } from '../../stores/ignores';
import { useRelayBotsStore } from '../../stores/relayBots';
import { useAliasesStore } from '../../stores/aliases';
import { useConfigStore } from '../../stores/config';
import { useDesktopUiStore } from '../../stores/desktopUi';
import { useNickMetadataStore } from '../../stores/nickMetadata';
import { useCategoriesStore, CATEGORY_NAME_MAX } from '../../stores/categories';
import { useMergeBuffersStore } from '../../stores/mergeBuffers';
import { useBufferNumbersStore, type BufferNumberAnswer } from '../../stores/bufferNumbers';
import { useFishTargetsStore } from '../../stores/fishTargets';
import { useLocalFishKeysStore } from '../../stores/localFishKeys';
import { isChannelTarget } from '../../shared/channels';
import { resolveAliases } from '../../shared/aliases';
import {
  autoMarkupLevel,
  markupLiterals,
  outgoingMarkup,
  type MarkupLevel,
} from '../../shared/formatMarkup';
import { jitsiRoomUrl } from '../../shared/jitsi';
import { virtualConfig } from '../virtualBuffers';
import { METADATA_COLOR_KEY, normalizeMetadataColor } from '../../shared/metadataKeys';
import { parseIgnoreArgs } from '../../shared/parseIgnore';
import { foldThemeName, THEME_NAME_MAX, themeNameError } from '../../shared/themePresets';
import { resolveNickPalette, snapNickColorToPalette } from '../nickTheme';
import { isMergeable } from '../mergeBuffers';
import {
  downloadExport,
  logExportSettled,
  startLogExport,
  type LogExportRequest,
} from '../logExport';
import { formatBytes } from '../../utils/formatBytes';
import {
  ownMetadataRefusal,
  parseAvatarCommand,
  parseColorCommand,
  parseDisplayNameCommand,
  parseMetadataCommand,
  parseTzCommand,
} from './metadata';
import { parseNickMetaCommand } from './nickMetadata';
import { parseCategoryCommand, splitMoveArgs } from './category';
import { parseExportScope, type ExportScope } from './export';
import { parseBlowfishCommand, parseFishCommand } from './fish';
import { GO_USAGE, parseGoCommand, parseNumberCommand } from './number';
import {
  prepareTopicForLocalFish,
  sendLocalDhKeyx,
  sendWithLocalFishFallback,
} from '../fish/outgoing';
import { parseDccCommand } from './dcc';
import { parseXdccCommand } from './xdcc';
import { parseRelayCommand } from './relay';
import { parseThemeCommand } from './theme';
import { parseAliasArgs, aliasListLines } from './alias';
import { parseRename } from './rename';
import {
  OPER_SLASH_COMMANDS,
  dispatchOperCommand,
  getCapabilityContextFor,
  getOwnNick,
  type SlashCommandCategory,
  type SlashCommandDef,
} from './oper';
import {
  evaluateCommand,
  formatServerSummary,
  getAvailableSlashCommands,
} from '../networkCapabilities';

export type { SlashCommandCategory, SlashCommandDef };

const CORE_SLASH_COMMANDS: SlashCommandDef[] = [
  { name: 'join', args: '<#channel> [key]', description: 'Join a channel', category: 'channel' },
  { name: 'part', args: '[#channel] [reason]', description: 'Leave a channel', category: 'channel' },
  { name: 'cycle', args: '[#channel]', description: 'Part and rejoin a channel', category: 'channel' },
  { name: 'msg', args: '<nick> <message>', description: 'Send a private message', category: 'general' },
  { name: 'query', args: '<nick> [message]', description: 'Open a DM buffer', category: 'general' },
  { name: 'me', args: '<action>', description: 'Send an action (/me)', category: 'general' },
  { name: 'notice', args: '<target> <message>', description: 'Send a NOTICE', category: 'general' },
  { name: 'nick', args: '<newnick>', description: 'Change your nickname', category: 'general' },
  { name: 'topic', args: '[new topic]', description: 'View or set channel topic', category: 'channel' },
  { name: 'kick', args: '<nick> [reason]', description: 'Kick a user from the channel', category: 'channel' },
  { name: 'mode', args: '[target] <modes> [args]', description: 'Set or query modes', category: 'channel' },
  { name: 'op', args: '<nick...>', description: 'Give operator (+o)', category: 'channel' },
  { name: 'deop', args: '<nick...>', description: 'Remove operator (-o)', category: 'channel' },
  { name: 'halfop', args: '<nick...>', description: 'Give half-operator (+h)', category: 'channel' },
  { name: 'dehalfop', args: '<nick...>', description: 'Remove half-operator (-h)', category: 'channel' },
  { name: 'voice', args: '<nick...>', description: 'Give voice (+v)', category: 'channel' },
  { name: 'devoice', args: '<nick...>', description: 'Remove voice (-v)', category: 'channel' },
  { name: 'whois', args: '[nick]', description: 'Query user information', category: 'general' },
  { name: 'invite', args: '<nick> [#channel]', description: 'Invite a user to a channel', category: 'channel' },
  { name: 'list', args: '', description: 'List channels on the network', category: 'network' },
  { name: 'away', args: '[message]', description: 'Set away status', category: 'general' },
  { name: 'back', args: '', description: 'Clear away status', category: 'general' },
  { name: 'clear', args: '', description: 'Clear current buffer scrollback', category: 'general' },
  { name: 'unclear', args: '', description: 'Restore cleared scrollback', category: 'general' },
  { name: 'close', args: '', description: 'Close current buffer', category: 'general' },
  { name: 'raw', args: '<command>', description: 'Send raw IRC line', category: 'general' },
  { name: 'quote', args: '<command>', description: 'Alias for /raw (send raw IRC line)', category: 'general' },
  { name: 'set', args: '<key> <value>', description: 'Change a setting', category: 'general' },
  { name: 'theme', args: '[list|apply <name>|save <name>|delete <name>|mode [single|system]|use <light|dark> <name>|export [name]|import]', description: 'Manage or switch active theme', category: 'general' },
  { name: 'dcc', args: '<chat|send|close> ...', description: 'DCC chat or file transfer', category: 'general' },
  { name: 'xdcc', args: '<bot> <packs>', description: 'Queue XDCC pack request', category: 'general' },
  {
    name: 'ignore',
    args: '[-regexp|-full] [-except] [-network] [-time <dur>] <mask|#chan> [LEVELS...]',
    description: 'List or add ignore rules (supports ALL, PUBLIC, MSGS, NOHIGHLIGHT, NOUNREAD, NONOTIFY)',
    category: 'general',
  },
  { name: 'unignore', args: '<id>', description: 'Remove an ignore rule', category: 'general' },
  { name: 'relay', args: '[list|add [-source <label>] <nick> [pattern]|remove <nick>]', description: 'Manage relay/Janus bridge bots on this network', category: 'network' },
  { name: 'category', args: '[list|add <name>|rename <name> <new name>|remove <name>|order <name> <pos>|move [buffer] <name>|unmove [buffer]]', description: 'Manage custom sidebar categories', category: 'general' },
  { name: 'cat', args: '[list|add <name>|rename <name> <new name>|remove <name>|order <name> <pos>|move [buffer] <name>|unmove [buffer]]', description: 'Alias for /category', category: 'general' },
  { name: 'alias', args: '[name [commands...]|-name]', description: 'List, define, or remove command aliases', category: 'general' },
  { name: 'unalias', args: '<name>', description: 'Remove a command alias', category: 'general' },
  { name: 'metadata', args: '<set|del|list|clear> ...', description: 'View or set IRCv3 metadata on your nick or target', category: 'general' },
  { name: 'displayname', args: '<name|off>', description: 'Set or clear your IRCv3 display name', category: 'general' },
  { name: 'avatar', args: '<url|off>', description: 'Set or clear your IRCv3 avatar URL', category: 'general' },
  { name: 'color', args: '<#rrggbb|off>', description: 'Set or clear your IRCv3 nick color preference', category: 'general' },
  { name: 'tz', args: '<iana-zone|off>', description: 'Set or clear your IRCv3 time zone (e.g. Europe/Berlin)', category: 'general' },
  { name: 'nickmeta', args: '<nick> [name|avatar|color|tz|-field] [value]', description: 'Set or clear private local metadata overrides on a nick', category: 'general' },
  { name: 'blowfish', args: '[ui|status|set <key>|local <key>|del|show|keyx [nick]]', description: 'Configure FiSH Blowfish encryption (UI, server key, local key, or DH1080)', category: 'general' },
  { name: 'fish', args: '[ui|status|set <key>|local <key>|del|show|keyx [nick]]', description: 'Alias for /blowfish (FiSH Blowfish encryption)', category: 'general' },
  { name: 'setkey', args: '[#chan|nick] <key>', description: 'Set a FiSH Blowfish encryption key for this channel or peer', category: 'general' },
  { name: 'delkey', args: '[#chan|nick]', description: 'Remove a FiSH Blowfish key', category: 'general' },
  { name: 'showkey', args: '[#chan|nick]', description: 'Show a FiSH Blowfish key locally', category: 'general' },
  { name: 'keyx', args: '[nick]', description: 'Exchange a FiSH Blowfish DH1080 key with a peer', category: 'general' },
  { name: 'number', args: '[n|list]', description: 'Assign or list permanent buffer numbers (#1734)', category: 'general' },
  { name: 'go', args: '<n>', description: 'Jump to a numbered buffer', category: 'general' },
  { name: 'format', args: '<text>', description: 'Say your text with *markdown* and $b tokens formatted', category: 'general' },
  { name: 'f', args: '<text>', description: 'Alias for /format', category: 'general' },
  { name: 'plain', args: '<text>', description: 'Say your text as typed without auto-formatting', category: 'general' },
  { name: 'shrug', args: '[text]', description: 'Send text followed by ¯\\_(ツ)_/¯', category: 'general' },
  { name: 'say', args: '<text>', description: 'Send a plain chat message (useful in aliases)', category: 'general' },
  { name: 'export', args: '[network|all]', description: 'Download chat logs as text', category: 'general' },
  { name: 'merge', args: '[nick|#chan]', description: "Merge another buffer's history into this one", category: 'channel' },
  { name: 'jitsi', args: '[room]', description: 'Start a Jitsi Meet video call and post the link', category: 'general' },
  { name: 'rename', args: '[#chan] <#newname> [reason]', description: 'Rename an IRC channel (draft/channel-rename)', category: 'channel' },
  { name: 'connect', args: '[server [port] [remote]]', description: 'Connect current network or link IRC server (CONNECT)', category: 'network' },
  { name: 'disconnect', args: '[reason]', description: 'Disconnect current network', category: 'network' },
  { name: 'reconnect', args: '', description: 'Reconnect current network', category: 'network' },
  { name: 'commands', args: '[filter]', description: 'Show available IRC & client commands', category: 'general' },
  { name: 'help', args: '[oper|unreal|anope|ergo|services|command]', description: 'Show available commands or category help', category: 'general' },
];

export const SLASH_COMMANDS: SlashCommandDef[] = [
  ...CORE_SLASH_COMMANDS,
  ...OPER_SLASH_COMMANDS,
];

export function pushLocalInfo(
  networkId: number | null,
  target: string,
  text: string,
): void {
  useBuffersStore.getState().pushLive({
    networkId,
    target,
    type: 'motd',
    text,
    time: new Date().toISOString(),
  });
}

export function askedChatPayload(
  networkId: number | null,
  target: string,
  text: string,
  forcedLevel?: MarkupLevel,
): { text: string; markup?: MarkupLevel } {
  const level =
    forcedLevel ??
    autoMarkupLevel(useSettingsStore.getState().effective('input.auto_format'));
  if (useConfigStore.getState().features.markup) {
    return { text, markup: level };
  }
  const buf =
    networkId != null ? useBuffersStore.getState().findByTarget(networkId, target) : undefined;
  const literals =
    level === 'spoiler' ? [] : markupLiterals((buf?.members ?? []).map((m) => m.nick));
  return { text: outgoingMarkup(text, level, literals) };
}

async function runExportCommand(
  scope: ExportScope,
  networkId: number | null,
  target: string,
): Promise<void> {
  const say = (line: string) => pushLocalInfo(networkId, target, line);
  const buffers = useBuffersStore.getState();
  let request: LogExportRequest;
  if (scope === 'all') {
    request = { scope };
  } else if (networkId == null) {
    say('export: nothing to export here. /export all takes every network.');
    return;
  } else if (scope === 'network') {
    request = { scope, networkId };
  } else {
    const buf = buffers.findByTarget(networkId, target);
    if (buf?.id == null) {
      say('export: nothing to export in this buffer');
      return;
    }
    request = { scope, bufferId: buf.id };
  }
  try {
    const started = await startLogExport(request);
    if ('empty' in started) {
      say('export: nothing to export');
      return;
    }
    if ('busy' in started) {
      say(`export: still preparing ${started.busy.scopeLabel ?? 'another export'}`);
      return;
    }
    const label = started.job.scopeLabel ?? 'logs';
    say(`export: preparing ${label}…`);
    const ended = await logExportSettled(started.job.id);
    if (ended.id !== started.job.id) return;
    if (ended.status === 'error' || ended.status === 'failed') {
      say(`export: failed: ${ended.error || 'unknown error'}`);
      return;
    }
    say(
      `export: ${label} ready (${formatBytes(ended.byteSize || 0)}), kept 7 days in Settings › Data`,
    );
    downloadExport(ended.id);
  } catch (err: any) {
    say(`export: ${err?.message || 'could not start'}`);
  }
}

function runCategoryCommand(
  argLine: string,
  networkId: number | null,
  target: string,
): boolean {
  const categories = useCategoriesStore.getState();
  const buffers = useBuffersStore.getState();
  const cmd = parseCategoryCommand(argLine);
  const reply = (msg: string) => pushLocalInfo(networkId, target, msg);
  const fail = (msg: string) => {
    reply(`/category: ${msg}`);
    return true;
  };
  const sent = (ok: boolean, msg: string) => {
    reply(ok ? msg : '/category: not connected to the server, nothing changed.');
    return ok;
  };
  const named = (name: string) => categories.byName(name);
  const missing = (name: string) => fail(`no category named "${name}". /category list`);
  const bufferFor = (name: string | null): { networkId: number; target: string } | string => {
    if (networkId == null) return 'run this from a buffer on the network, not here.';
    if (name == null) {
      return target.startsWith(':')
        ? 'a server buffer stays with its network. Name a channel or a DM.'
        : { networkId, target };
    }
    const buf = buffers.findByTarget(networkId, name);
    if (!buf || buf.target.startsWith(':')) return `no open buffer named ${name} on this network.`;
    return { networkId, target: buf.target };
  };

  if (cmd.kind === 'error') return fail(cmd.message);

  if (cmd.kind === 'list') {
    if (!categories.categories.length) {
      reply('no categories yet. /category add <name>');
      return true;
    }
    reply(`categories (${categories.categories.length}):`);
    for (const c of categories.categories) {
      const rows = c.buffers.map((b) => b.target).join(', ');
      reply(`  ${c.name}${c.collapsed ? ' (folded)' : ''}${rows ? `  — ${rows}` : ''}`);
    }
    return true;
  }

  if (cmd.kind === 'add' || cmd.kind === 'rename') {
    const name = cmd.kind === 'add' ? cmd.name : cmd.to;
    if (name.length > CATEGORY_NAME_MAX) {
      return fail(`a name is ${CATEGORY_NAME_MAX} characters at most.`);
    }
    const taken = named(name);
    if (cmd.kind === 'add') {
      if (taken) return fail(`there is already a category named "${taken.name}".`);
      return sent(categories.create(name), `added category ${name}.`);
    }
    const from = named(cmd.name);
    if (!from) return missing(cmd.name);
    if (taken && taken.id !== from.id) {
      return fail(`there is already a category named "${taken.name}".`);
    }
    return sent(categories.rename(from.id, name), `renamed ${from.name} to ${name}.`);
  }

  if (cmd.kind === 'remove') {
    const category = named(cmd.name);
    if (!category) return missing(cmd.name);
    const n = category.buffers.length;
    const back = n
      ? ` Its ${n === 1 ? 'buffer is' : `${n} buffers are`} back under ${n === 1 ? 'its network' : 'their networks'}.`
      : '';
    return sent(categories.remove(category.id), `removed category ${category.name}.${back}`);
  }

  if (cmd.kind === 'order') {
    const category = named(cmd.name);
    if (!category) return missing(cmd.name);
    const ids = categories.categories.map((c) => c.id).filter((id) => id !== category.id);
    const at = Math.min(cmd.position, ids.length + 1);
    ids.splice(at - 1, 0, category.id);
    return sent(categories.reorder(ids), `moved ${category.name} to position ${at}.`);
  }

  if (cmd.kind === 'move') {
    const { buffer, category: name } = splitMoveArgs(cmd.words, (n) => !!named(n));
    const category = named(name);
    if (!category) return fail(`no category named "${name}". /category add ${name}`);
    const buf = bufferFor(buffer);
    if (typeof buf === 'string') return fail(buf);
    if (categories.categoryOf(buf.networkId, buf.target)?.id === category.id) {
      return fail(`${buf.target} is already in ${category.name}.`);
    }
    return sent(
      categories.place(buf.networkId, buf.target, category.id),
      `moved ${buf.target} to ${category.name}.`,
    );
  }

  const buf = bufferFor(cmd.buffer);
  if (typeof buf === 'string') return fail(buf);
  const from = categories.categoryOf(buf.networkId, buf.target);
  if (!from) return fail(`${buf.target} is not in a category.`);
  return sent(
    categories.place(buf.networkId, buf.target, null),
    `took ${buf.target} out of ${from.name}.`,
  );
}

function switcherLabelForBuffer(buf: { networkId: number | null; target: string }): string {
  const virtual = buf.networkId == null ? virtualConfig(buf.target) : null;
  if (virtual) return virtual.label;
  const net = useNetworksStore
    .getState()
    .networks.find((n) => n.id === buf.networkId);
  const netLabel = net?.name || `net:${buf.networkId}`;
  return `${netLabel}/${buf.target.startsWith(':server:') ? '[server]' : buf.target}`;
}

function runNumber(argLine: string, networkId: number | null, target: string): boolean {
  const buffers = useBuffersStore.getState();
  const bufferNumbers = useBufferNumbersStore.getState();
  const cmd = parseNumberCommand(argLine);
  const reply = (msg: string) => pushLocalInfo(networkId, target, msg);
  if (cmd.kind === 'error') {
    reply(cmd.message);
    return true;
  }
  if (cmd.kind === 'list') {
    const rows = bufferNumbers.entries.flatMap((e) => {
      const buf = buffers.byId(e.bufferId);
      return buf ? [`  ${e.number}  ${switcherLabelForBuffer(buf)}`] : [];
    });
    if (!rows.length) reply('no numbered buffers yet. /number <n> numbers this one.');
    else for (const row of [`numbered buffers (${rows.length}):`, ...rows]) reply(row);
    return true;
  }
  const here = buffers.findByTarget(networkId, target);
  if (here?.id == null) {
    reply('/number: this buffer cannot be numbered yet.');
    return true;
  }
  const asked = bufferNumbers.set(here.id, cmd.kind === 'set' ? cmd.number : null);
  if (!asked) {
    reply('/number: not connected to the server, nothing changed.');
    return false;
  }
  void asked.then((result) => {
    if (!result.ok) {
      reply(
        result.error === 'buffer-closed'
          ? '/number: this buffer is closed, so it takes no number.'
          : result.error === 'timeout' || result.error === 'disconnected'
            ? '/number: no answer from the server. /number list shows what it kept.'
            : `/number: the server refused (${result.error ?? 'unknown'}).`,
      );
      return;
    }
    const { number, had, takenFrom } = result.data as BufferNumberAnswer;
    if (number === null) {
      reply(
        had === null
          ? 'this buffer has no number. /number <n> gives it one, /go <n> jumps to it.'
          : `this buffer is no longer number ${had}.`,
      );
      return;
    }
    if (had === number) {
      reply(`this buffer is already number ${number}.`);
      return;
    }
    const holder = takenFrom == null ? null : buffers.byId(takenFrom);
    reply(
      `this buffer is now number ${number}` +
        (holder ? `, taken from ${switcherLabelForBuffer(holder)}.` : '.'),
    );
  });
  return true;
}

function runGo(argLine: string, networkId: number | null, target: string): boolean {
  const buffers = useBuffersStore.getState();
  const bufferNumbers = useBufferNumbersStore.getState();
  const number = parseGoCommand(argLine);
  if (number === null) {
    pushLocalInfo(networkId, target, GO_USAGE);
    return true;
  }
  const id = bufferNumbers.bufferIdFor(number);
  const buf = id === null ? null : buffers.byId(id);
  if (!buf) {
    pushLocalInfo(networkId, target, `/go: no buffer is number ${number}. /number list`);
    return true;
  }
  buffers.activate(buf.networkId, buf.target);
  return true;
}

function runBlowfishCommand(
  argLine: string,
  nid: number,
  issuingTarget: string,
): boolean {
  const buffers = useBuffersStore.getState();
  const hereBuf = buffers.findByTarget(nid, issuingTarget);
  const defaultTarget =
    hereBuf && (hereBuf.kind === 'channel' || hereBuf.kind === 'dm') ? issuingTarget : null;
  const parsed = parseBlowfishCommand(argLine, defaultTarget);
  const reply = (msg: string) => pushLocalInfo(nid, issuingTarget, msg);

  if (!parsed.ok) {
    reply(parsed.usage);
    return true;
  }

  const fishTargets = useFishTargetsStore.getState();
  const localKeys = useLocalFishKeysStore.getState();

  if (parsed.action === 'ui') {
    if (!defaultTarget) {
      reply('/blowfish: switch to a channel or DM, or run /blowfish status|set|local|del|show|keyx <target>.');
      return true;
    }
    useDesktopUiStore.getState().openFishModal(nid, defaultTarget);
    return true;
  }

  if (parsed.action === 'status') {
    const hasServer = fishTargets.hasKey(nid, parsed.target);
    const local = localKeys.getKey(nid, parsed.target);
    const parts: string[] = [];
    if (hasServer) parts.push('Server FiSH key active');
    if (local) parts.push(`Local Blowfish (${local.mode.toUpperCase()}) key active`);
    reply(
      parts.length
        ? `${parsed.target}: ${parts.join(' · ')}. Prefix a message with "+p " to send in plaintext.`
        : `${parsed.target}: no Blowfish key set.`,
    );
    return true;
  }

  if (parsed.action === 'setkey') {
    if (parsed.scope === 'local') {
      const res = localKeys.setKey(nid, parsed.target, parsed.key);
      if (!res.ok) {
        reply(`/blowfish local: ${res.reason}.`);
        return true;
      }
      reply(
        `Set local Blowfish (${res.mode.toUpperCase()}) key for ${parsed.target}.` +
          (fishTargets.hasKey(nid, parsed.target)
            ? ' Note: a Server FiSH key also exists and handles outgoing encryption.'
            : ''),
      );
      return true;
    }
    const sent = socketSend({
      type: 'fish',
      action: 'setkey',
      networkId: nid,
      target: parsed.target,
      issuingTarget,
      key: parsed.key,
    });
    if (!sent) reply('/blowfish: not connected to the Lurker server.');
    return true;
  }

  if (parsed.action === 'delkey') {
    const hasServer = fishTargets.hasKey(nid, parsed.target);
    const removedLocal = localKeys.deleteKey(nid, parsed.target);
    if (removedLocal) {
      reply(`Removed local Blowfish key for ${parsed.target}.`);
    }
    if (hasServer || !removedLocal) {
      const sent = socketSend({
        type: 'fish',
        action: 'delkey',
        networkId: nid,
        target: parsed.target,
        issuingTarget,
      });
      if (!sent && !removedLocal) reply('/blowfish: not connected to the Lurker server.');
    }
    return true;
  }

  if (parsed.action === 'showkey') {
    const hasServer = fishTargets.hasKey(nid, parsed.target);
    const local = localKeys.getKey(nid, parsed.target);
    if (local) {
      reply(`Local Blowfish key for ${parsed.target}: ${local.mode}:${local.key}`);
    }
    if (hasServer || !local) {
      const sent = socketSend({
        type: 'fish',
        action: 'showkey',
        networkId: nid,
        target: parsed.target,
        issuingTarget,
      });
      if (!sent && !local) reply('/blowfish: not connected to the Lurker server.');
    }
    return true;
  }

  if (parsed.scope === 'local') {
    sendLocalDhKeyx(nid, parsed.target, issuingTarget);
    return true;
  }
  const sent = socketSend({
    type: 'fish',
    action: 'keyx',
    networkId: nid,
    target: parsed.target,
    issuingTarget,
  });
  if (!sent) reply('/blowfish: not connected to the Lurker server.');
  return true;
}

export async function dispatchSlashCommand(
  rawLine: string,
  networkId: number | null,
  target: string,
  replyTo?: number,
  expanded = false,
): Promise<boolean> {
  const trimmed = rawLine.trim();
  if (!trimmed.startsWith('/')) return false;

  const spaceIdx = trimmed.indexOf(' ');
  const cmd = (spaceIdx === -1 ? trimmed.slice(1) : trimmed.slice(1, spaceIdx)).toLowerCase();
  const rest = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx + 1).trim();
  const parts = rest ? rest.split(/\s+/) : [];

  const buffers = useBuffersStore.getState();
  const networks = useNetworksStore.getState();

  if (!expanded) {
    const aliasStore = useAliasesStore.getState();
    await aliasStore.settled();
    const matchedAlias = aliasStore.find(cmd);
    if (matchedAlias) {
      const resolved = resolveAliases(trimmed, aliasStore.aliases, {
        channel: target || '',
        nick: networkId != null ? getOwnNick(networkId) : '',
        network: networkId != null ? networks.networkById(networkId)?.name || '' : '',
      });
      if (resolved.tooMany) {
        pushLocalInfo(networkId, target, '/alias: too many commands expanded');
        return true;
      }
      if (resolved.stoppedAt) {
        pushLocalInfo(networkId, target, `/alias: alias loop or depth limit at /${resolved.stoppedAt}`);
        return true;
      }
      for (const line of resolved.lines) {
        await dispatchSlashCommand(line, networkId, target, replyTo, true);
      }
      return true;
    }
  }

  const requireNet = (): number | null => {
    if (networkId == null) {
      pushLocalInfo(networkId, target, `/${cmd}: no active network`);
      return null;
    }
    return networkId;
  };

  switch (cmd) {
    case 'j':
    case 'join': {
      const nid = requireNet();
      if (nid == null) return true;
      const ch = parts[0];
      if (!ch) {
        pushLocalInfo(nid, target, 'Usage: /join <#channel> [key]');
        return true;
      }
      buffers.joinOrActivate(nid, ch, parts[1]);
      return true;
    }
    case 'part':
    case 'leave': {
      const nid = requireNet();
      if (nid == null) return true;
      const ch = parts[0] && isChannelTarget(parts[0]) ? parts[0] : target;
      const reason =
        parts[0] && isChannelTarget(parts[0]) ? parts.slice(1).join(' ') : rest;
      if (!isChannelTarget(ch)) {
        pushLocalInfo(nid, target, 'Usage: /part [#channel] [reason]');
        return true;
      }
      socketSend({ type: 'part', networkId: nid, channel: ch, reason: reason || undefined });
      return true;
    }
    case 'cycle': {
      const nid = requireNet();
      if (nid == null) return true;
      const ch = parts[0] || target;
      if (!isChannelTarget(ch)) return true;
      socketSend({ type: 'part', networkId: nid, channel: ch });
      setTimeout(() => buffers.joinOrActivate(nid, ch), 350);
      return true;
    }
    case 'msg':
    case 'query': {
      const nid = requireNet();
      if (nid == null) return true;
      const nick = parts[0];
      const msg = spaceIdx === -1 ? '' : rest.slice(nick?.length ?? 0).trim();
      if (!nick) {
        pushLocalInfo(nid, target, `Usage: /${cmd} <nick> [message]`);
        return true;
      }
      buffers.openDm(nid, nick);
      if (msg) {
        const ack = await sendWithLocalFishFallback({
          type: 'send',
          networkId: nid,
          target: nick,
          text: msg,
          buildPlainPayload: (lineText) => askedChatPayload(nid, target, lineText),
        });
        if (!ack.ok && ack.error) pushLocalInfo(nid, target, ack.error);
      }
      return true;
    }
    case 'me':
    case 'action': {
      const nid = requireNet();
      if (nid == null) return true;
      if (!rest) return true;
      const ack = await sendWithLocalFishFallback({
        type: 'action',
        networkId: nid,
        target,
        text: rest,
        buildPlainPayload: (lineText) => askedChatPayload(nid, target, lineText),
        replyTo,
      });
      if (!ack.ok && ack.error) pushLocalInfo(nid, target, ack.error);
      return true;
    }
    case 'notice': {
      const nid = requireNet();
      if (nid == null) return true;
      const to = parts[0];
      const msg = rest.slice(to?.length ?? 0).trim();
      if (!to || !msg) {
        pushLocalInfo(nid, target, 'Usage: /notice <target> <message>');
        return true;
      }
      const ack = await sendWithLocalFishFallback({
        type: 'notice',
        networkId: nid,
        target: to,
        text: msg,
        buildPlainPayload: (lineText) => askedChatPayload(nid, target, lineText),
      });
      if (!ack.ok && ack.error) pushLocalInfo(nid, target, ack.error);
      return true;
    }
    case 'nick': {
      const nid = requireNet();
      if (nid == null) return true;
      if (!parts[0]) {
        pushLocalInfo(nid, target, 'Usage: /nick <newnick>');
        return true;
      }
      socketSend({ type: 'raw', networkId: nid, line: `NICK ${parts[0]}` });
      return true;
    }
    case 'topic': {
      const nid = requireNet();
      if (nid == null) return true;
      if (!isChannelTarget(target)) {
        pushLocalInfo(nid, target, '/topic only works in a channel');
        return true;
      }
      if (!rest) {
        const buf = buffers.byKey(`${nid}::${target}`);
        const rawTopic = buf?.topic || '';
        const shownTopic = rawTopic
          ? useLocalFishKeysStore.getState().decryptText(nid, target, rawTopic)?.text ?? rawTopic
          : '';
        pushLocalInfo(nid, target, shownTopic ? `Topic: ${shownTopic}` : 'No topic set');
      } else {
        const topicPayload = prepareTopicForLocalFish(nid, target, rest).topic;
        socketSend({ type: 'raw', networkId: nid, line: `TOPIC ${target} :${topicPayload}` });
      }
      return true;
    }
    case 'kick': {
      const nid = requireNet();
      if (nid == null) return true;
      const nick = parts[0];
      if (!isChannelTarget(target)) {
        pushLocalInfo(nid, target, '/kick only works in a channel');
        return true;
      }
      const capCtx = getCapabilityContextFor(nid, target);
      const evalRes = evaluateCommand(capCtx, 'kick');
      if (!evalRes.allowed) {
        pushLocalInfo(nid, target, evalRes.reason || '/kick is not permitted in this channel');
        return true;
      }
      if (!nick) {
        pushLocalInfo(nid, target, 'Usage: /kick <nick> [reason]');
        return true;
      }
      const reason = rest.slice(nick.length).trim();
      socketSend({
        type: 'raw',
        networkId: nid,
        line: reason ? `KICK ${target} ${nick} :${reason}` : `KICK ${target} ${nick}`,
      });
      return true;
    }
    case 'mode': {
      const nid = requireNet();
      if (nid == null) return true;
      const ownNick = getOwnNick(nid);
      if (!rest) {
        const modeTarget = isChannelTarget(target) ? target : ownNick || target;
        if (!modeTarget) {
          pushLocalInfo(nid, target, 'Usage: /mode [target] <modes> [args]');
          return true;
        }
        socketSend({ type: 'raw', networkId: nid, line: `MODE ${modeTarget}` });
        return true;
      }
      const first = parts[0] || '';
      if (first.startsWith('+') || first.startsWith('-')) {
        const modeTarget = isChannelTarget(target) ? target : ownNick || target;
        socketSend({ type: 'raw', networkId: nid, line: `MODE ${modeTarget} ${rest}` });
      } else {
        socketSend({ type: 'raw', networkId: nid, line: `MODE ${rest}` });
      }
      return true;
    }
    case 'op':
    case 'deop':
    case 'voice':
    case 'devoice':
    case 'halfop':
    case 'dehalfop': {
      const nid = requireNet();
      if (nid == null || !isChannelTarget(target) || parts.length === 0) return true;
      const capCtx = getCapabilityContextFor(nid, target);
      const evalRes = evaluateCommand(capCtx, cmd);
      if (!evalRes.allowed) {
        pushLocalInfo(nid, target, evalRes.reason || `/${cmd} is not permitted in this channel`);
        return true;
      }
      const sign = cmd.startsWith('de') ? '-' : '+';
      const flag = cmd.includes('op') ? (cmd.includes('half') ? 'h' : 'o') : 'v';
      socketSend({
        type: 'raw',
        networkId: nid,
        line: `MODE ${target} ${sign}${flag.repeat(parts.length)} ${parts.join(' ')}`,
      });
      return true;
    }
    case 'whois': {
      const nid = requireNet();
      if (nid == null) return true;
      const activeBuf = target ? buffers.byKey(`${nid}::${target}`) : undefined;
      const whoisTarget =
        parts[0] ||
        (activeBuf && (activeBuf.kind === 'dm' || activeBuf.kind === 'dcc') ? target : '');
      if (!whoisTarget) {
        pushLocalInfo(nid, target, 'Usage: /whois <nick>');
        return true;
      }
      useWhoisStore.getState().request(nid, whoisTarget);
      return true;
    }
    case 'invite': {
      const nid = requireNet();
      if (nid == null || !parts[0]) return true;
      const ch = parts[1] || target;
      socketSend({ type: 'raw', networkId: nid, line: `INVITE ${parts[0]} ${ch}` });
      return true;
    }
    case 'list': {
      const nid = requireNet();
      if (nid == null) return true;
      useChanlistStore.getState().request(nid, true);
      return true;
    }
    case 'away': {
      const nid = requireNet();
      if (nid == null) return true;
      socketSend({ type: 'away', networkId: nid, message: rest || 'Away' });
      return true;
    }
    case 'back': {
      const nid = requireNet();
      if (nid == null) return true;
      socketSend({ type: 'away', networkId: nid, message: '' });
      return true;
    }
    case 'clear':
      buffers.clearBuffer(networkId, target);
      return true;
    case 'unclear':
      buffers.unclearBuffer(networkId, target);
      return true;
    case 'close': {
      const nid = requireNet();
      if (nid == null) return true;
      socketSend({
        type: 'close-buffer',
        bufferId: idFor(nid, target),
        networkId: nid,
        target,
      });
      return true;
    }
    case 'raw':
    case 'quote': {
      const nid = requireNet();
      if (nid == null || !rest) return true;
      socketSend({ type: 'raw', networkId: nid, line: rest });
      return true;
    }
    case 'connect': {
      const nid = requireNet();
      if (nid == null) return true;
      if (rest) {
        const capCtx = getCapabilityContextFor(nid, target);
        const evalRes = evaluateCommand(capCtx, 'CONNECT');
        if (!evalRes.allowed) {
          pushLocalInfo(nid, target, evalRes.reason || 'Server CONNECT is not allowed.');
          return true;
        }
        const ack = await socketSendWithAck({ type: 'raw', networkId: nid, line: `CONNECT ${rest}` });
        if (!ack.ok && ack.error) pushLocalInfo(nid, target, ack.error);
      } else {
        void networks.connect(nid);
      }
      return true;
    }
    case 'disconnect': {
      const nid = requireNet();
      if (nid != null) void networks.disconnect(nid, rest || undefined);
      return true;
    }
    case 'reconnect': {
      const nid = requireNet();
      if (nid != null) void networks.reconnect(nid);
      return true;
    }
    case 'set': {
      if (parts.length < 2) {
        pushLocalInfo(networkId, target, 'Usage: /set <key> <value>');
        return true;
      }
      const key = parts[0];
      const rawVal = rest.slice(key.length).trim();
      let val: any = rawVal;
      if (rawVal === 'true') val = true;
      else if (rawVal === 'false') val = false;
      else if (/^-?\d+(\.\d+)?$/.test(rawVal)) val = Number(rawVal);
      await useSettingsStore.getState().setValue(key, val);
      pushLocalInfo(networkId, target, `Set ${key} = ${JSON.stringify(val)}`);
      return true;
    }
    case 'theme': {
      const themes = useThemesStore.getState();
      const settings = useSettingsStore.getState();
      const list = themes.all();
      const findTheme = (q: string) => {
        const folded = foldThemeName(q);
        return list.find(
          (t) =>
            String(t.id).toLowerCase() === q.toLowerCase() || foldThemeName(t.name) === folded,
        );
      };
      const firstWord = (parts[0] || '').toLowerCase();
      const KNOWN_VERBS = new Set([
        'list',
        'ls',
        'apply',
        'switch',
        'load',
        'save',
        'delete',
        'del',
        'remove',
        'rm',
        'mode',
        'use',
        'export',
        'import',
      ]);
      const parsed =
        rest && !KNOWN_VERBS.has(firstWord)
          ? ({ kind: 'apply', name: rest } as const)
          : parseThemeCommand(rest);
      const reply = (msg: string) => pushLocalInfo(networkId, target, msg);

      if (parsed.kind === 'error') {
        reply(parsed.message);
        return true;
      }
      if (parsed.kind === 'list') {
        const curId = themes.activeThemeId();
        reply(
          `Available themes: ${list.map((t) => `${t.id === curId ? `*${t.name}*` : t.name} (${t.id})`).join(', ')}`,
        );
        return true;
      }
      if (parsed.kind === 'apply') {
        const match = findTheme(parsed.name);
        if (!match) {
          reply(`Unknown theme: ${parsed.name}`);
          return true;
        }
        await themes.applyTheme(String(match.id));
        reply(`Applied theme: ${match.name}`);
        return true;
      }
      if (parsed.kind === 'save') {
        const nameErr = themeNameError(parsed.name);
        if (nameErr) {
          reply(`/theme save: ${nameErr}`);
          return true;
        }
        if (parsed.name.length > THEME_NAME_MAX) {
          reply(`/theme save: name is ${THEME_NAME_MAX} characters at most`);
          return true;
        }
        const existing = list.find((t) => !t.builtin && foldThemeName(t.name) === foldThemeName(parsed.name));
        if (existing) {
          await themes.update(Number(existing.id), { values: themes.snapshotCurrent() });
          reply(`Updated saved theme: ${existing.name}`);
          return true;
        }
        const created = await themes.create(parsed.name, themes.snapshotCurrent());
        reply(`Saved theme: ${created.name}`);
        return true;
      }
      if (parsed.kind === 'delete') {
        const match = findTheme(parsed.name);
        if (!match) {
          reply(`Unknown theme: ${parsed.name}`);
          return true;
        }
        if (match.builtin) {
          reply(`/theme delete: cannot delete built-in theme ${match.name}`);
          return true;
        }
        await themes.remove(Number(match.id));
        reply(`Deleted theme ${match.name}`);
        return true;
      }
      if (parsed.kind === 'export') {
        const match = parsed.name === null ? null : findTheme(parsed.name);
        if (parsed.name !== null && !match) {
          reply(`/theme: no theme named "${parsed.name}" — /theme lists them`);
          return true;
        }
        const { file, problem } = themes.exportTheme(match ?? null);
        reply(`Saved ${file}.${problem ? ` It will not import as it is: ${problem}` : ''}`);
        return true;
      }
      if (parsed.kind === 'import') {
        useDesktopUiStore.getState().requestThemeImport(networkId, target);
        return true;
      }
      if (parsed.kind === 'mode') {
        if (parsed.mode === null) {
          reply(`look.theme.mode = ${String(settings.effective('look.theme.mode') ?? 'single')}`);
          return true;
        }
        await settings.setValue('look.theme.mode', parsed.mode);
        reply(`Set look.theme.mode = ${parsed.mode}`);
        return true;
      }
      if (parsed.kind === 'use') {
        const match = findTheme(parsed.name);
        if (!match) {
          reply(`Unknown theme: ${parsed.name}`);
          return true;
        }
        const key = parsed.slot === 'light' ? 'look.theme.light' : 'look.theme.dark';
        await settings.setValue(key, String(match.id));
        reply(`Set ${key} = ${match.name}`);
        return true;
      }
      return true;
    }
    case 'ignore': {
      const store = useIgnoresStore.getState();
      if (!rest) {
        const list = store.all();
        if (list.length === 0) {
          pushLocalInfo(networkId, target, 'No ignore rules set.');
        } else {
          for (const r of list) {
            const scope = r.networkId == null ? 'global' : `net#${r.networkId}`;
            const subj = r.mask || (r.pattern ? `pattern "${r.pattern}"` : '*');
            const extra = [
              r.levels.join(','),
              r.channels?.length ? r.channels.join(',') : '',
              r.isExcept ? 'except' : '',
            ]
              .filter(Boolean)
              .join(' ');
            pushLocalInfo(networkId, target, `#${r.id} [${scope}] ${subj} (${extra})`);
          }
        }
        return true;
      }
      const parsed = parseIgnoreArgs(rest);
      if (parsed.error) {
        pushLocalInfo(networkId, target, `/ignore: ${parsed.error}`);
        return true;
      }
      if (parsed.scopeNetwork && networkId == null) {
        pushLocalInfo(networkId, target, '/ignore: -network requires an active network.');
        return true;
      }
      const scopeNetId = parsed.scopeNetwork ? networkId : null;
      store.add({
        networkId: scopeNetId,
        mask: parsed.mask,
        channels: parsed.channels,
        pattern: parsed.pattern,
        patternKind: parsed.patternKind,
        levels: parsed.levels,
        isExcept: parsed.isExcept,
        expiresAt: parsed.expiresAt,
      });
      const subj = parsed.mask || (parsed.pattern ? `"${parsed.pattern}"` : '*');
      const scopeLabel = scopeNetId == null ? 'global' : 'network';
      pushLocalInfo(
        networkId,
        target,
        `Added ${scopeLabel} ignore rule for ${subj} (${parsed.levels.join(', ')})`,
      );
      return true;
    }
    case 'unignore': {
      const arg = rest.trim();
      if (!arg) {
        pushLocalInfo(networkId, target, 'Usage: /unignore <id|mask>');
        return true;
      }
      const store = useIgnoresStore.getState();
      const id = Number(arg);
      if (Number.isFinite(id) && /^\d+$/.test(arg)) {
        const match = store.all().find((r) => r.id === id);
        store.remove(match ? match.networkId : networkId, id);
        pushLocalInfo(networkId, target, `Removed ignore rule #${id}`);
        return true;
      }
      store.removeMask(networkId, arg);
      pushLocalInfo(networkId, target, `Removed ignore rules matching ${arg}`);
      return true;
    }
    case 'dcc': {
      const nid = requireNet();
      if (nid == null) return true;
      const parsed = parseDccCommand(rest);
      if (parsed.kind === 'error') {
        pushLocalInfo(nid, target, parsed.message);
        return true;
      }
      if (parsed.kind === 'list' || parsed.kind === 'files') {
        useDccStore.getState().openModal(parsed.kind === 'files' ? 'files' : 'transfers');
      } else if (parsed.kind === 'chat') {
        await useDccStore.getState().openChat({
          networkId: nid,
          nick: parsed.nick,
          passive: parsed.passive,
          secure: parsed.secure,
        });
      } else if (parsed.kind === 'chatClose') {
        await useDccStore.getState().closeChat({ networkId: nid, nick: parsed.nick });
      } else if (parsed.kind === 'send') {
        useDccStore.getState().openModal('files', {
          networkId: nid,
          nick: parsed.nick,
          passive: parsed.passive,
          secure: parsed.secure,
        });
      }
      return true;
    }
    case 'xdcc': {
      const nid = requireNet();
      if (nid == null) return true;
      const parsed = parseXdccCommand(rest);
      if (parsed.kind === 'error') {
        pushLocalInfo(nid, target, parsed.message);
        return true;
      }
      if (parsed.kind === 'add') {
        await useDccStore.getState().enqueueXdcc({
          networkId: nid,
          bot: parsed.bot,
          packs: parsed.packs,
        });
        pushLocalInfo(nid, target, `Queued XDCC packs from ${parsed.bot}: ${parsed.packs.join(', ')}`);
      }
      return true;
    }
    case 'relay': {
      const nid = requireNet();
      if (nid == null) return true;
      const parsed = parseRelayCommand(rest);
      const relayStore = useRelayBotsStore.getState();
      if (parsed.kind === 'error') {
        pushLocalInfo(nid, target, `/relay: ${parsed.message}`);
        return true;
      }
      if (parsed.kind === 'list') {
        const list = relayStore.listForNetwork(nid);
        if (!list.length) {
          pushLocalInfo(
            nid,
            target,
            'No relay bots marked on this network. Use /relay add [-source <label>] <nick> [pattern] or right-click a bot nick.',
          );
          return true;
        }
        const lines = list.map((b) => {
          const detail = [b.source && `source: ${b.source}`, b.pattern].filter(Boolean).join(' · ');
          return `  ${b.nick}${detail ? ` — ${detail}` : ''}`;
        });
        pushLocalInfo(nid, target, `Relay bots (${list.length}):\n${lines.join('\n')}`);
        return true;
      }
      if (parsed.kind === 'add') {
        relayStore.setRelay(nid, parsed.nick, true, parsed.pattern, parsed.source);
        const detail = [
          parsed.source && `source: ${parsed.source}`,
          parsed.pattern && `pattern: ${parsed.pattern}`,
        ]
          .filter(Boolean)
          .join(', ');
        pushLocalInfo(
          nid,
          target,
          `Marked ${parsed.nick} as a relay bot${detail ? ` (${detail})` : ''}.`,
        );
        return true;
      }
      relayStore.setRelay(nid, parsed.nick, false);
      pushLocalInfo(nid, target, `Unmarked ${parsed.nick} as a relay bot.`);
      return true;
    }
    case 'alias':
    case 'unalias': {
      const argLine =
        cmd === 'unalias' ? (rest ? `-${rest.replace(/^-/, '')}` : '') : rest;
      const parsed = parseAliasArgs(argLine);
      const aliasStore = useAliasesStore.getState();
      if (parsed.kind === 'error') {
        pushLocalInfo(networkId, target, `/${cmd}: ${parsed.error}`);
        return true;
      }
      if (parsed.kind === 'list') {
        await aliasStore.settled();
        pushLocalInfo(networkId, target, aliasListLines(aliasStore.aliases, parsed.prefix).join('\n'));
        return true;
      }
      if (parsed.kind === 'remove') {
        try {
          await aliasStore.remove(parsed.name);
          pushLocalInfo(networkId, target, `Removed alias /${parsed.name}`);
        } catch (err: any) {
          pushLocalInfo(networkId, target, `/${cmd}: ${err?.message || 'failed to remove alias'}`);
        }
        return true;
      }
      try {
        const { alias, created } = await aliasStore.set(parsed.name, parsed.body);
        pushLocalInfo(
          networkId,
          target,
          `${created ? 'Added' : 'Updated'} alias /${alias.name} → ${alias.body}`,
        );
      } catch (err: any) {
        pushLocalInfo(networkId, target, `/alias: ${err?.message || 'failed to save alias'}`);
      }
      return true;
    }
    case 'say':
    case 'format':
    case 'f':
    case 'plain': {
      const nid = requireNet();
      if (nid == null) return true;
      const body = rest.trim();
      if (!body) {
        pushLocalInfo(nid, target, `Usage: /${cmd} <text>`);
        return true;
      }
      const forcedLevel: MarkupLevel | undefined =
        cmd === 'plain' ? 'spoiler' : cmd === 'format' || cmd === 'f' ? 'all' : undefined;
      const ack = await sendWithLocalFishFallback({
        type: 'send',
        networkId: nid,
        target,
        text: body,
        buildPlainPayload: (lineText) => askedChatPayload(nid, target, lineText, forcedLevel),
        replyTo,
      });
      if (!ack.ok && ack.error) pushLocalInfo(nid, target, ack.error);
      return true;
    }
    case 'shrug': {
      const nid = requireNet();
      if (nid == null) return true;
      const shrugText = rest.trim() ? `${rest.trim()} ¯\\_(ツ)_/¯` : '¯\\_(ツ)_/¯';
      const ack = await sendWithLocalFishFallback({
        type: 'send',
        networkId: nid,
        target,
        text: shrugText,
        buildPlainPayload: (lineText) => askedChatPayload(nid, target, lineText),
        replyTo,
      });
      if (!ack.ok && ack.error) pushLocalInfo(nid, target, ack.error);
      return true;
    }
    case 'jitsi': {
      const nid = requireNet();
      if (nid == null) return true;
      const slug = rest.replace(/[^a-zA-Z0-9_-]/g, '');
      const roomId = slug || Math.random().toString(36).slice(2, 10);
      const userBase = useSettingsStore.getState().effective('chat.jitsi_url');
      const instanceBase = useConfigStore.getState().jitsiUrl;
      const roomUrl = jitsiRoomUrl(roomId, userBase, instanceBase);
      if (!roomUrl) {
        pushLocalInfo(
          nid,
          target,
          '/jitsi: chat.jitsi_url is not a valid http(s) URL without query or fragment',
        );
        return true;
      }
      const ack = await socketSendWithAck({
        type: 'send',
        networkId: nid,
        target,
        text: roomUrl,
        ...(typeof replyTo === 'number' && Number.isInteger(replyTo) ? { replyTo } : {}),
      });
      if (!ack.ok && ack.error) pushLocalInfo(nid, target, ack.error);
      return true;
    }
    case 'rename': {
      const nid = requireNet();
      if (nid == null) return true;
      const capCtx = getCapabilityContextFor(nid, target);
      const evalRes = evaluateCommand(capCtx, 'rename');
      if (!evalRes.allowed) {
        pushLocalInfo(nid, target, evalRes.reason || '/rename is not supported on this network');
        return true;
      }
      const parsed = parseRename(parts, target, (name) =>
        Object.values(buffers.buffers).some(
          (b) => b.networkId === nid && b.target.toLowerCase() === name.toLowerCase(),
        ),
      );
      if ('error' in parsed) {
        pushLocalInfo(nid, target, parsed.error);
        return true;
      }
      const ack = await socketSendWithAck({ type: 'raw', networkId: nid, line: parsed.line });
      if (!ack.ok && ack.error) pushLocalInfo(nid, target, ack.error);
      return true;
    }
    case 'nickmeta': {
      const nid = requireNet();
      if (nid == null) return true;
      const palette = resolveNickPalette();
      const parsed = parseNickMetaCommand(rest, {
        paletteSize: palette.length,
        snap: (hex) => snapNickColorToPalette(normalizeMetadataColor(hex), palette),
        isSelf: (nick) => networks.isOwnNick(nid, nick),
      });
      if ('error' in parsed) {
        pushLocalInfo(nid, target, parsed.error);
        return true;
      }
      const nickMetaStore = useNickMetadataStore.getState();
      if (parsed.op === 'list') {
        const entries = Object.entries(nickMetaStore.valuesFor(nid, parsed.nick) ?? {});
        pushLocalInfo(
          nid,
          target,
          entries.length
            ? `${parsed.nick}: ${entries
                .map(([key, value]) =>
                  value === null
                    ? `${key} hidden`
                    : `${key} ${key === METADATA_COLOR_KEY ? Number(value) + 1 : value}`,
                )
                .join(', ')}`
            : `You have set nothing on ${parsed.nick}.`,
        );
        return true;
      }
      if (parsed.op === 'reset') nickMetaStore.reset(nid, parsed.nick, parsed.key);
      else nickMetaStore.set(nid, parsed.nick, parsed.key, parsed.value);
      return true;
    }
    case 'metadata':
    case 'avatar':
    case 'displayname':
    case 'color':
    case 'tz': {
      const nid = requireNet();
      if (nid == null) return true;
      const parsed =
        cmd === 'avatar'
          ? parseAvatarCommand(rest)
          : cmd === 'displayname'
            ? parseDisplayNameCommand(rest)
            : cmd === 'color'
              ? parseColorCommand(rest)
              : cmd === 'tz'
                ? parseTzCommand(rest)
                : parseMetadataCommand(rest);
      if ('error' in parsed) {
        pushLocalInfo(nid, target, parsed.error);
        return true;
      }
      const netState = networks.states[nid];
      const refusal = parsed.write ? ownMetadataRefusal(netState) : null;
      if (refusal) {
        pushLocalInfo(nid, target, `/${cmd}: ${refusal}.`);
        return true;
      }
      const ack = await socketSendWithAck({ type: 'raw', networkId: nid, line: parsed.line });
      if (!ack.ok && ack.error) pushLocalInfo(nid, target, ack.error);
      return true;
    }
    case 'category':
    case 'cat':
      runCategoryCommand(rest, networkId, target);
      return true;
    case 'export': {
      const scope = parseExportScope(rest);
      if (!scope) {
        pushLocalInfo(networkId, target, 'usage: /export [network|all]');
        return true;
      }
      void runExportCommand(scope, networkId, target);
      return true;
    }
    case 'merge': {
      const nid = networkId;
      const buf = nid != null ? buffers.findByTarget(nid, target) : null;
      useMergeBuffersStore.getState().openPrompt({
        networkId: nid,
        intoId: buf && isMergeable(buf) ? buf.id : null,
        fromName: rest.trim(),
      });
      return true;
    }
    case 'blowfish':
    case 'fish': {
      const nid = requireNet();
      if (nid == null) return true;
      return runBlowfishCommand(rest, nid, target);
    }
    case 'number':
      return runNumber(rest, networkId, target);
    case 'go':
      return runGo(rest, networkId, target);
    case 'setkey':
    case 'delkey':
    case 'showkey':
    case 'keyx': {
      const nid = requireNet();
      if (nid == null) return true;
      const here = buffers.findByTarget(nid, target);
      const parsed = parseFishCommand(
        cmd,
        rest,
        here && (here.kind === 'channel' || here.kind === 'dm') ? target : null,
      );
      if (!parsed.ok) {
        pushLocalInfo(nid, target, parsed.usage);
        return true;
      }
      if (parsed.action === 'delkey') {
        const hasServer = useFishTargetsStore.getState().hasKey(nid, parsed.target);
        const removedLocal = useLocalFishKeysStore.getState().deleteKey(nid, parsed.target);
        if (removedLocal) {
          pushLocalInfo(nid, target, `Removed local Blowfish key for ${parsed.target}.`);
        }
        if (!hasServer && removedLocal) return true;
      }
      if (parsed.action === 'showkey') {
        const hasServer = useFishTargetsStore.getState().hasKey(nid, parsed.target);
        const local = useLocalFishKeysStore.getState().getKey(nid, parsed.target);
        if (local) {
          pushLocalInfo(nid, target, `Local Blowfish key for ${parsed.target}: ${local.mode}:${local.key}`);
        }
        if (!hasServer && local) return true;
      }
      const sent = socketSend({
        type: 'fish',
        action: parsed.action,
        networkId: nid,
        target: parsed.target,
        issuingTarget: target,
        ...(parsed.key ? { key: parsed.key } : {}),
      });
      if (!sent) {
        pushLocalInfo(nid, target, `/${cmd}: not connected to the Lurker server.`);
      }
      return true;
    }
    case 'commands':
    case 'help': {
      const q = parts[0]?.toLowerCase().replace(/^\/+/, '') || '';
      const capCtx = getCapabilityContextFor(networkId, target);
      const summary = formatServerSummary(capCtx);
      const inChannel = isChannelTarget(target);
      const available = getAvailableSlashCommands(SLASH_COMMANDS, capCtx, { inChannel });

      if (!q) {
        const generalAvail = available
          .filter((c) => !['oper', 'unreal', 'anope', 'ergo', 'services'].includes(c.category || 'general'))
          .map((c) => `/${c.name}`);
        const operAvail = available
          .filter((c) => ['oper', 'unreal', 'anope', 'ergo', 'services'].includes(c.category || 'general'))
          .map((c) => `/${c.name}`);
        const lines = [
          `[${summary.softwareLabel} · ${summary.servicesLabel} · Modes ${summary.modesLabel} · CAPs ${summary.capsCount}]`,
          `Available commands (${generalAvail.length}): ${generalAvail.join(', ')}`,
        ];
        if (operAvail.length > 0) {
          lines.push(`Available oper/services (${operAvail.length}): ${operAvail.join(', ')}`);
        }
        lines.push(
          'Type /help <command> or /help <oper|unreal|anope|ergo|services|channel|network> for details.',
        );
        pushLocalInfo(networkId, target, lines.join('\n'));
        return true;
      }

      const categoryAliases: Record<string, SlashCommandCategory[]> = {
        general: ['general'],
        channel: ['channel'],
        network: ['network'],
        oper: ['oper'],
        unreal: ['unreal'],
        unrealircd: ['unreal'],
        anope: ['anope', 'services'],
        ergo: ['ergo', 'services'],
        services: ['services', 'anope'],
      };
      const matchedCats = categoryAliases[q];
      if (matchedCats) {
        const items = available.filter((c) => matchedCats.includes(c.category || 'general'));
        if (items.length === 0) {
          pushLocalInfo(
            networkId,
            target,
            `No ${q.toUpperCase()} commands are available on ${summary.softwareLabel} (${summary.servicesLabel}, modes ${summary.modesLabel}).`,
          );
          return true;
        }
        const lines = items.map(
          (c) => `/${c.name}${c.args ? ` ${c.args}` : ''} — ${c.description}`,
        );
        pushLocalInfo(
          networkId,
          target,
          `[${q.toUpperCase()} available commands (${items.length}) on ${summary.softwareLabel}]\n${lines.join('\n')}`,
        );
        return true;
      }

      const exact = SLASH_COMMANDS.find((c) => c.name.toLowerCase() === q);
      if (exact) {
        const evalRes = evaluateCommand(capCtx, exact.name);
        const statusLine = evalRes.allowed
          ? ''
          : `\n[Unavailable here: ${evalRes.reason || 'not supported for current capabilities/modes'}]`;
        pushLocalInfo(
          networkId,
          target,
          `/${exact.name}${exact.args ? ` ${exact.args}` : ''} — ${exact.description}${statusLine}`,
        );
        return true;
      }

      const partials = available.filter(
        (c) => c.name.includes(q) || c.description.toLowerCase().includes(q),
      );
      if (partials.length > 0) {
        pushLocalInfo(
          networkId,
          target,
          `Available matches for "${q}":\n${partials
            .slice(0, 20)
            .map((c) => `/${c.name}${c.args ? ` ${c.args}` : ''} — ${c.description}`)
            .join('\n')}`,
        );
      } else {
        const blockedMatches = SLASH_COMMANDS.filter(
          (c) => c.name.includes(q) || c.description.toLowerCase().includes(q),
        );
        if (blockedMatches.length > 0) {
          const sample = blockedMatches[0];
          const reason = evaluateCommand(capCtx, sample.name).reason;
          pushLocalInfo(
            networkId,
            target,
            `No available matches for "${q}" on ${summary.softwareLabel} (${blockedMatches.length} hidden; e.g. /${sample.name}: ${reason || 'unavailable'}).`,
          );
        } else {
          pushLocalInfo(
            networkId,
            target,
            `Unknown command or topic "${q}". Type /help or /help <oper|unreal|anope|ergo|services|channel>.`,
          );
        }
      }
      return true;
    }
    default: {
      if (await dispatchOperCommand(cmd, rest, parts, networkId, target, pushLocalInfo)) {
        return true;
      }
      const nid = requireNet();
      if (nid == null) return true;
      const capCtx = getCapabilityContextFor(nid, target);
      const evalRes = evaluateCommand(capCtx, cmd);
      if (!evalRes.allowed) {
        pushLocalInfo(nid, target, evalRes.reason || `/${cmd} is not available on this network.`);
        return true;
      }
      const ack = await socketSendWithAck({
        type: 'raw',
        networkId: nid,
        line: `${cmd.toUpperCase()}${rest ? ` ${rest}` : ''}`,
      });
      if (!ack.ok && ack.error) pushLocalInfo(nid, target, ack.error);
      return true;
    }
  }
}
