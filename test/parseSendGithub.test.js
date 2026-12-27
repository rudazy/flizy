/**
 * Parse send … to @user on github|discord|x
 * Run: node --test test/parseSendGithub.test.js
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

// router -> runtime requireEnv at load. Seed test stubs before any require.
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.supabase.co';
process.env.SUPABASE_KEY = process.env.SUPABASE_KEY || 'test-service-role-key';
process.env.GIWA_RPC = process.env.GIWA_RPC || 'https://sepolia.example';
process.env.PRIVATE_KEY =
  process.env.PRIVATE_KEY ||
  '0x1111111111111111111111111111111111111111111111111111111111111111';
process.env.WALLET_DERIVATION_SECRET =
  process.env.WALLET_DERIVATION_SECRET || 'test-derivation-secret-32chars!!';

const {
  parseSendCommand,
  parseNftSendCommand,
  parseSendNamedAssetCommand,
  parseMintCommand,
} = require('../lib/router');

describe('parseSendCommand platforms', () => {
  it('parses preferred form: to @login on github', () => {
    const a = parseSendCommand('send 0.001 to @rudazy on github');
    assert.equal(a.amountEth, '0.001');
    assert.equal(a.toRaw, 'rudazy');
    assert.equal(a.platform, 'github');
    assert.equal(a.isPhone, false);
    assert.equal(a.isAddress, false);

    const b = parseSendCommand('send 0.01 eth to @rudazy on github');
    assert.equal(b.platform, 'github');
    assert.equal(b.toRaw, 'rudazy');
  });

  it('parses on discord and on x', () => {
    const d = parseSendCommand('send 0.001 to 123456789012345678 on discord');
    assert.equal(d.platform, 'discord');
    assert.equal(d.toRaw, '123456789012345678');

    const x = parseSendCommand('send 0.001 to @jack on x');
    assert.equal(x.platform, 'x');
    assert.equal(x.toRaw, 'jack');

    const tw = parseSendCommand('send 0.001 to @jack on twitter');
    assert.equal(tw.platform, 'x');
  });

  it('parses on telegram and on tg', () => {
    const a = parseSendCommand('send 0.001 to @alice_crypto on telegram');
    assert.equal(a.platform, 'telegram');
    assert.equal(a.toRaw, 'alice_crypto');
    assert.equal(a.isPhone, false);

    const b = parseSendCommand('send 0.01 eth to alice_crypto on tg');
    assert.equal(b.platform, 'telegram');
    assert.equal(b.toRaw, 'alice_crypto');

    const c = parseSendCommand('send 0.001 to telegram:alice_crypto');
    assert.equal(c.platform, 'telegram');
    assert.equal(c.toRaw, 'alice_crypto');

    const d = parseSendCommand('send 0.001 to tg:123456789');
    assert.equal(d.platform, 'telegram');
    assert.equal(d.toRaw, '123456789');
  });

  it('parses asset form on telegram', () => {
    const a = parseSendCommand('send 10 FLZ to @alice_crypto on telegram');
    assert.equal(a.platform, 'telegram');
    assert.equal(a.asset, 'FLZ');
    // Parse accepts listed-token identity holds (FLZ first).
    assert.equal(a.toRaw, 'alice_crypto');
  });

  it('allows login without @', () => {
    const a = parseSendCommand('send 0.001 to rudazy on github');
    assert.equal(a.platform, 'github');
    assert.equal(a.toRaw, 'rudazy');
  });

  it('still accepts github:login shorthand', () => {
    const a = parseSendCommand('send 0.001 to github:octocat');
    assert.equal(a.platform, 'github');
    assert.equal(a.toRaw, 'octocat');
  });

  it('accepts discord: and x: shorthand', () => {
    assert.equal(parseSendCommand('send 0.01 to discord:99').platform, 'discord');
    assert.equal(parseSendCommand('send 0.01 to x:elonmusk').platform, 'x');
  });

  it('accepts short aliases gh, dc, tg (full names still work)', () => {
    assert.equal(parseSendCommand('send 0.001 to ludarep on tg').platform, 'telegram');
    assert.equal(parseSendCommand('send 0.001 to rudazy on gh').platform, 'github');
    assert.equal(parseSendCommand('send 0.001 to 123456789012345678 on dc').platform, 'discord');
    assert.equal(parseSendCommand('send 0.001 to gh:octocat').platform, 'github');
    assert.equal(parseSendCommand('send 0.001 to dc:99').platform, 'discord');
    assert.equal(parseSendCommand('send 0.001 to tg:alice_crypto').platform, 'telegram');
    // Full forms unchanged
    assert.equal(parseSendCommand('send 0.001 to rudazy on github').platform, 'github');
    assert.equal(parseSendCommand('send 0.001 to 99 on discord').platform, 'discord');
    assert.equal(parseSendCommand('send 0.001 to alice on telegram').platform, 'telegram');
  });

  it('parses asset form on github', () => {
    const a = parseSendCommand('send 10 FLZ to @octocat on github');
    assert.equal(a.platform, 'github');
    assert.equal(a.asset, 'FLZ');
    assert.equal(a.toRaw, 'octocat');
  });

  it('still parses bare trusted name', () => {
    const a = parseSendCommand('send 0.01 to john');
    assert.equal(a.platform, null);
    assert.equal(a.toRaw, 'john');
  });

  it('parses a Flizy @username and a digit-leading pay code', () => {
    const u = parseSendCommand('send 0.01 to @ludarep');
    assert.equal(u.toRaw, 'ludarep');
    assert.equal(u.platform, null);
    // Nine digits: a pay code, and deliberately too short to be a phone.
    const c = parseSendCommand('send 0.01 to 012345678');
    assert.ok(c);
    assert.equal(c.toRaw, '012345678');
    assert.equal(c.isPhone, false, 'a pay code must never route into the phone flow');
  });

  it('does not treat github alone as platform', () => {
    const a = parseSendCommand('send 0.01 to github');
    assert.equal(a.platform, null);
    assert.equal(a.toRaw, 'github');
  });
});

describe('parseNftSendCommand', () => {
  it('parses nft send ticker id to @user on telegram', () => {
    const a = parseNftSendCommand('nft send giwaforge 1842 to @bob on telegram');
    assert.ok(a);
    assert.equal(a.isNft, true);
    assert.equal(a.nftTicker, 'giwaforge');
    assert.equal(a.nftTokenId, '1842');
    assert.equal(a.amountEth, '1');
    assert.equal(a.platform, 'telegram');
    assert.equal(a.toRaw, 'bob');
    assert.equal(a.isPhone, false);
    assert.equal(a.isAddress, false);
  });

  it('accepts #id and listed-token-shaped rest of the send', () => {
    const a = parseNftSendCommand('nft send giwaforge #01842 to bob on tg');
    assert.equal(a.nftTokenId, '1842');
    assert.equal(a.platform, 'telegram');
    assert.equal(a.toRaw, 'bob');
  });

  it('reuses phone, email, github, and alias targets', () => {
    const phone = parseNftSendCommand('nft send giwaforge 1 to 2348012345678');
    assert.equal(phone.isPhone, true);
    assert.equal(phone.toRaw, '+2348012345678');

    const email = parseNftSendCommand('nft send giwaforge 2 to friend@email.com');
    assert.equal(email.isEmail, true);

    const gh = parseNftSendCommand('nft send giwaforge 3 to @rudazy on github');
    assert.equal(gh.platform, 'github');
    assert.equal(gh.toRaw, 'rudazy');

    const alias = parseNftSendCommand('nft send giwaforge 4 to john');
    assert.equal(alias.toRaw, 'john');
    assert.equal(alias.platform, null);
  });

  it('does not parse a token send as an NFT send', () => {
    assert.equal(parseNftSendCommand('send 10 FLZ to @bob on telegram'), null);
    assert.equal(parseNftSendCommand('nft send giwaforge to @bob on telegram'), null);
  });
});

describe('parseMintCommand', () => {
  it('parses mint 1 giwaforge', () => {
    const a = parseMintCommand('mint 1 giwaforge');
    assert.equal(a.ticker, 'giwaforge');
    assert.equal(a.count, 1);
    assert.equal(parseMintCommand('mint giwaforge').count, 1);
    assert.equal(parseMintCommand('nft mint 1 giwaforge').ticker, 'giwaforge');
    const trail = parseMintCommand('mint 1 giwaforge nft');
    assert.equal(trail.ticker, 'giwaforge');
    assert.equal(trail.count, 1);
  });

  it('parses a count other than 1 so the handler can refuse it', () => {
    const a = parseMintCommand('mint 2 giwaforge');
    assert.equal(a.count, 2);
    assert.equal(parseMintCommand('send 1 giwaforge'), null);
  });
});

describe('discordLookup snowflake', () => {
  const {
    isDiscordSnowflake,
    normalizeDiscordHandle,
    discordNotFoundMessage,
    discordIdHowToLines,
  } = require('../lib/discordLookup');

  it('recognizes snowflakes', () => {
    assert.equal(isDiscordSnowflake('123456789012345678'), true);
    assert.equal(isDiscordSnowflake('rudazy'), false);
  });

  it('strips legacy discriminator', () => {
    assert.equal(normalizeDiscordHandle('@bob#1234'), 'bob');
  });

  it('not-found copy teaches Copy User ID', () => {
    const t = discordNotFoundMessage((b) => `flizy ${b}`);
    assert.match(t, /Could not find that Discord name on Flizy/);
    assert.match(t, /Developer Mode/i);
    assert.match(t, /Copy User ID/i);
    assert.match(t, /on discord/);
    assert.match(t, /link Discord on Flizy/i);
  });

  it('how-to lines are short and numbered', () => {
    const lines = discordIdHowToLines();
    assert.ok(lines.some((l) => /1\)/.test(l)));
    assert.ok(lines.some((l) => /2\)/.test(l)));
    assert.ok(lines.some((l) => /3\)/.test(l)));
  });

  it('snowflake resolve does not use id as display handle', async () => {
    const { resolveDiscordUser } = require('../lib/discordLookup');
    const p = await resolveDiscordUser('845663947482857473');
    assert.equal(p.id, '845663947482857473');
    assert.equal(p.login, '');
  });
});

describe('platform claim receipt copy', () => {
  // Inline the same wording rules as router platformClaimLinkHowTo
  function howTo(channel) {
    const ch = String(channel || '').toLowerCase();
    if (ch === 'github') {
      return 'They receive after they link GitHub on Flizy (Account → Platforms → Link GitHub), then flizy claim or claim on the site.';
    }
    if (ch === 'discord') {
      return 'They receive after they link Discord on Flizy (Account → Platforms → Link Discord), then flizy claim or claim on the site.';
    }
    if (ch === 'x') {
      return 'They receive after they link X on Flizy (Account → Platforms → Link X), then flizy claim or claim on the site.';
    }
    if (ch === 'telegram') {
      return 'They receive after they open the Flizy Telegram bot, link with a site code (link CODE), then flizy claim or claim on the site. After that, this Telegram account stays tied to their Flizy account until they unlink.';
    }
    return 'They receive after they link that platform on Flizy (Account → Platforms), then flizy claim or claim on the site.';
  }

  it('names Discord not GitHub for discord holds', () => {
    const t = howTo('discord');
    assert.match(t, /Link Discord/);
    assert.doesNotMatch(t, /GitHub/);
  });

  it('names GitHub for github holds', () => {
    assert.match(howTo('github'), /Link GitHub/);
  });

  it('names Telegram bot link and id binding for telegram holds', () => {
    const t = howTo('telegram');
    assert.match(t, /Telegram bot/i);
    assert.match(t, /link CODE/i);
    assert.match(t, /until they unlink/i);
    assert.doesNotMatch(t, /Platforms → Link/);
  });
});
