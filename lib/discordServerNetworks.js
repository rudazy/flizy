/**
 * Which networks Flizy money commands may use in one Discord server.
 *
 * A server admin (Discord's Manage Server permission) picks one or more
 * networks with /networks (lib/discord/bot.js); the choice is stored in
 * discord_server_networks. No row means every network Flizy supports. The
 * choice applies to every interaction carrying that server's id, a personal
 * install used inside the server included; DMs and other servers are not
 * affected.
 *
 * The router (lib/router.js) refuses anything but the commands in
 * NETWORK_FREE_VERBS when the network this process runs on is not allowed.
 * A stored network that is no longer in lib/chains.js is ignored; if that
 * leaves nothing, every money command is refused rather than every network
 * allowed.
 */

const { getSupabase } = require('./supabase');
const { listChains } = require('./chains');

const TABLE = 'discord_server_networks';
/** How long a server's setting is read from memory before the database is asked again. */
const CACHE_MS = 60 * 1000;
const SNOWFLAKE = /^\d{17,20}$/;

/** Commands that move no money: they work in a server whatever its networks. */
const NETWORK_FREE_VERBS = Object.freeze(new Set(['help', 'start', 'link', 'unlink', 'lock', 'unlock', 'me']));

const cache = new Map();

/** The registry's chains, by id. */
function registry() {
  return new Map(listChains().map((c) => [c.id, c]));
}

/**
 * A server's allowed networks as stored, filtered to the registry: null when
 * the server set nothing (every network), otherwise chain ids (possibly empty).
 * @param {string[]|null|undefined} stored
 * @returns {string[]|null}
 */
function effectiveChains(stored) {
  if (!Array.isArray(stored) || stored.length === 0) return null;
  const known = registry();
  return [...new Set(stored.map((id) => String(id)))].filter((id) => known.has(id));
}

/**
 * The networks a server allows, or null for all. Throws when the database
 * cannot be read: the caller must not guess.
 * @param {string} guildId
 * @param {{ client?: object, now?: () => number }} [opts]
 * @returns {Promise<string[]|null>}
 */
async function allowedChainsFor(guildId, opts = {}) {
  const id = String(guildId || '');
  if (!SNOWFLAKE.test(id)) return null;
  const now = (opts.now || Date.now)();
  const hit = cache.get(id);
  if (hit && now - hit.at < CACHE_MS) return effectiveChains(hit.chains);
  const supabase = opts.client || getSupabase();
  const { data, error } = await supabase.from(TABLE).select('chains').eq('guild_id', id).maybeSingle();
  if (error) throw new Error(error.message);
  const chains = data && Array.isArray(data.chains) ? data.chains : null;
  cache.set(id, { at: now, chains });
  return effectiveChains(chains);
}

/**
 * Set a server's networks. null (or an empty list) clears the setting: every
 * network. Chain ids must be in the registry.
 * @param {string} guildId
 * @param {string[]|null} chains
 * @param {string} setBy Discord user id of the admin
 * @param {{ client?: object, now?: () => number }} [opts]
 */
async function setAllowedChains(guildId, chains, setBy, opts = {}) {
  const id = String(guildId || '');
  if (!SNOWFLAKE.test(id)) throw new Error('not a Discord server id');
  const supabase = opts.client || getSupabase();
  const list = Array.isArray(chains) ? [...new Set(chains.map(String))] : [];
  const known = registry();
  for (const c of list) {
    if (!known.has(c)) throw new Error(`unknown network: ${c}`);
  }
  if (list.length === 0) {
    const { error } = await supabase.from(TABLE).delete().eq('guild_id', id);
    if (error) throw new Error(error.message);
  } else {
    const { error } = await supabase
      .from(TABLE)
      .upsert({ guild_id: id, chains: list, set_by: String(setBy || ''), updated_at: new Date((opts.now || Date.now)()).toISOString() }, { onConflict: 'guild_id' });
    if (error) throw new Error(error.message);
  }
  cache.delete(id);
}

/**
 * Networks from what an admin typed: chain ids, chain ids by number or names,
 * separated by commas or spaces, or "all". Returns null for "all", a list of
 * chain ids, or { unknown } naming what did not match.
 * @param {string} text
 * @returns {null | string[] | { unknown: string[] }}
 */
function parseNetworks(text) {
  const raw = String(text || '').trim().toLowerCase();
  if (raw === 'all') return null;
  const chains = listChains();
  const out = [];
  const unknown = [];
  // A name with a space ("GIWA Sepolia") is matched whole before splitting.
  let rest = raw;
  for (const c of chains) {
    const name = c.name.toLowerCase();
    if (rest.includes(name)) {
      out.push(c.id);
      rest = rest.split(name).join(' ');
    }
  }
  for (const token of rest.split(/[\s,]+/).filter(Boolean)) {
    const hit = chains.find((c) => c.id === token || String(c.chainId) === token);
    if (hit) out.push(hit.id);
    else unknown.push(token);
  }
  if (unknown.length) return { unknown };
  return [...new Set(out)];
}

/** "GIWA Sepolia, Base" from chain ids. */
function networkNames(ids) {
  const known = registry();
  return ids.map((id) => (known.has(id) ? known.get(id).name : id)).join(', ');
}

/**
 * The refusal for a command the server's networks do not allow.
 * @param {string[]} allowed
 * @param {{ id: string, name: string }} active the network this process runs on
 */
function refusalText(allowed, active) {
  if (!allowed.length) {
    return [
      "This server's Flizy networks are no longer supported, so money commands are off here.",
      'A server admin can choose again with /networks. Flizy still works in a DM with the bot.',
    ].join('\n');
  }
  return [
    `This server allows Flizy only on ${networkNames(allowed)}, not ${active.name}, so money commands are off here.`,
    'A server admin can change that with /networks. Flizy still works in a DM with the bot.',
  ].join('\n');
}

function clearCache() {
  cache.clear();
}

module.exports = {
  NETWORK_FREE_VERBS,
  CACHE_MS,
  effectiveChains,
  allowedChainsFor,
  setAllowedChains,
  parseNetworks,
  networkNames,
  refusalText,
  clearCache,
};
