/**
 * Free Games Discord Bot
 * --------------------------------------------
 * Posts free game giveaways from Steam, Epic Games Store, and GOG
 * once per day at 08:00 China Standard Time (Asia/Shanghai),
 * using the GamerPower API: https://www.gamerpower.com/api-read
 *
 * Setup:
 *   1. npm install
 *   2. Copy .env.example to .env and fill in DISCORD_TOKEN + CHANNEL_ID
 *   3. npm start
 *
 * Manual command in any channel the bot can read:
 *   !freegames check   -> fetch and post any new giveaways now
 *   !freegames help    -> show usage
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const cron = require('node-cron');
const {
  Client,
  GatewayIntentBits,
  EmbedBuilder,
  Partials,
} = require('discord.js');

// ---------- Config ----------
const DISCORD_TOKEN = process.env.DISCORD_TOKEN;
const CHANNEL_IDS = (process.env.CHANNEL_ID || '').split(',').filter(id => id.trim());
const COMMAND_PREFIX = '!freegames';

// GamerPower: filter to Steam, Epic, and GOG, game-type giveaways only.
const GAMERPOWER_URL =
  'https://gamerpower.com/api/filter?platform=steam.epic-games-store.gog&type=game';

// File used to remember which giveaway IDs we've already posted.
const SEEN_FILE = path.join(__dirname, 'seen.json');

// On first run (no seen.json yet), post current active giveaways immediately
// instead of silently recording them. Set to false to stay silent until 8am CST.
const POST_ON_FIRST_RUN = true;

// ---------- Sanity check ----------
if (!DISCORD_TOKEN || CHANNEL_IDS.length === 0) {
  console.error(
    '[fatal] DISCORD_TOKEN and CHANNEL_ID must be set in .env (see .env.example).'
  );
  process.exit(1);
}

// ---------- Persistence ----------
function loadSeen() {
  try {
    if (!fs.existsSync(SEEN_FILE)) return { ids: new Set(), firstRun: true };
    const raw = fs.readFileSync(SEEN_FILE, 'utf8');
    const arr = JSON.parse(raw);
    return { ids: new Set(Array.isArray(arr) ? arr : []), firstRun: false };
  } catch (err) {
    console.warn('[seen] Failed to read seen.json, starting fresh:', err.message);
    return { ids: new Set(), firstRun: true };
  }
}

function saveSeen(ids) {
  try {
    fs.writeFileSync(SEEN_FILE, JSON.stringify([...ids], null, 2), 'utf8');
  } catch (err) {
    console.error('[seen] Failed to write seen.json:', err.message);
  }
}

let seen = loadSeen();

// ---------- GamerPower fetch ----------
async function fetchGiveaways() {
  const res = await fetch(GAMERPOWER_URL, {
    headers: { 'User-Agent': 'freegames-discord-bot' },
  });
  if (!res.ok) throw new Error(`GamerPower HTTP ${res.status}`);
  // GamerPower returns { status: 0 } as a JSON object when nothing is live.
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  return data;
}

// ---------- Embed builder ----------
function platformColor(platforms) {
  const p = (platforms || '').toLowerCase();
  if (p.includes('steam')) return 0x1b2838;
  if (p.includes('epic')) return 0x2a2a2a;
  if (p.includes('gog')) return 0x86328a;
  return 0x5865f2;
}

function parseEndTimestamp(endDate) {
  if (!endDate || endDate === 'N/A') return null;
  // GamerPower format: "2025-01-31 23:59:00" (UTC)
  const iso = endDate.replace(' ', 'T') + 'Z';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  return Math.floor(ms / 1000);
}

function buildEmbed(g) {
  const embed = new EmbedBuilder()
    .setTitle(g.title || 'Free Game')
    .setURL(g.open_giveaway_url || g.gamerpower_url || null)
    .setColor(platformColor(g.platforms))
    .setDescription(
      (g.description || '').slice(0, 350) +
        ((g.description || '').length > 350 ? '…' : '')
    );

  if (g.image) embed.setImage(g.image);
  if (g.thumbnail) embed.setThumbnail(g.thumbnail);

  const fields = [];
  if (g.platforms) fields.push({ name: 'Platform', value: g.platforms, inline: true });
  if (g.worth && g.worth !== 'N/A')
    fields.push({ name: 'Worth', value: g.worth, inline: true });
  if (g.type) fields.push({ name: 'Type', value: g.type, inline: true });

  const endTs = parseEndTimestamp(g.end_date);
  if (endTs) {
    fields.push({
      name: 'Ends',
      value: `<t:${endTs}:F> (<t:${endTs}:R>)`,
      inline: false,
    });
  } else if (g.end_date && g.end_date !== 'N/A') {
    fields.push({ name: 'Ends', value: g.end_date, inline: false });
  }

  if (g.open_giveaway_url)
    fields.push({
      name: 'Claim',
      value: `[Open giveaway](${g.open_giveaway_url})`,
      inline: false,
    });

  if (fields.length) embed.addFields(fields);

  embed.setFooter({ text: 'Source: GamerPower' });
  if (g.published_date && g.published_date !== 'N/A') {
    const pubMs = Date.parse(g.published_date.replace(' ', 'T') + 'Z');
    if (!Number.isNaN(pubMs)) embed.setTimestamp(new Date(pubMs));
  }

  return embed;
}

// ---------- Core check / post ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Fetch giveaways and post anything new to the given channel.
 * Returns { posted, total, newCount }.
 */
async function checkAndPost(channel, { silentIfEmpty = true } = {}) {
  let giveaways;
  try {
    giveaways = await fetchGiveaways();
  } catch (err) {
    console.error('[fetch] Failed:', err.message);
    if (!silentIfEmpty) {
      await channel.send('Could not reach GamerPower right now. Try again later.');
    }
    return { posted: 0, total: 0, newCount: 0 };
  }

  // Filter out anything we've posted before.
  const fresh = giveaways.filter((g) => !seen.ids.has(String(g.id)));

  // First run with no history: optionally post everything currently active.
  if (seen.firstRun && !POST_ON_FIRST_RUN) {
    for (const g of giveaways) seen.ids.add(String(g.id));
    seen.firstRun = false;
    saveSeen(seen.ids);
    console.log(
      `[first-run] Recorded ${giveaways.length} existing giveaways without posting.`
    );
    if (!silentIfEmpty) {
      await channel.send(
        `Initialized. Tracking ${giveaways.length} active giveaways. New ones will be posted from now on.`
      );
    }
    return { posted: 0, total: giveaways.length, newCount: 0 };
  }

  if (fresh.length === 0) {
    if (!silentIfEmpty) await channel.send('No new free games right now. 🎮');
    return { posted: 0, total: giveaways.length, newCount: 0 };
  }

  let posted = 0;
  for (const g of fresh) {
    try {
      await channel.send({ embeds: [buildEmbed(g)] });
      seen.ids.add(String(g.id));
      posted++;
      // Save after each post so a crash doesn't lose progress / cause dupes.
      saveSeen(seen.ids);
      await sleep(800); // gentle on Discord rate limits
    } catch (err) {
      console.error(`[post] Failed for "${g.title}":`, err.message);
    }
  }
  seen.firstRun = false;
  return { posted, total: giveaways.length, newCount: fresh.length };
}

// ---------- Discord client ----------
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
  partials: [Partials.Channel],
});

async function postFreshGiveawaysToChannels({ silentIfEmpty = true } = {}) {
  let giveaways;
  try {
    giveaways = await fetchGiveaways();
  } catch (err) {
    console.error('[fetch] Failed:', err.message);
    if (!silentIfEmpty) {
      for (const channelId of CHANNEL_IDS) {
        const channel = await client.channels.fetch(channelId.trim()).catch(() => null);
        if (channel && channel.isTextBased()) {
          await channel.send('Could not reach GamerPower right now. Try again later.');
        }
      }
    }
    return { posted: 0, total: 0, newCount: 0 };
  }

  const fresh = giveaways.filter((g) => !seen.ids.has(String(g.id)));

  if (seen.firstRun && !POST_ON_FIRST_RUN) {
    for (const g of giveaways) seen.ids.add(String(g.id));
    seen.firstRun = false;
    saveSeen(seen.ids);
    console.log(
      `[first-run] Recorded ${giveaways.length} existing giveaways without posting.`
    );
    if (!silentIfEmpty) {
      for (const channelId of CHANNEL_IDS) {
        const channel = await client.channels.fetch(channelId.trim()).catch(() => null);
        if (channel && channel.isTextBased()) {
          await channel.send(
            `Initialized. Tracking ${giveaways.length} active giveaways. New ones will be posted from now on.`
          );
        }
      }
    }
    return { posted: 0, total: giveaways.length, newCount: 0 };
  }

  if (fresh.length === 0) {
    if (!silentIfEmpty) {
      for (const channelId of CHANNEL_IDS) {
        const channel = await client.channels.fetch(channelId.trim()).catch(() => null);
        if (channel && channel.isTextBased()) {
          await channel.send('No new free games right now. 🎮');
        }
      }
    }
    return { posted: 0, total: giveaways.length, newCount: 0 };
  }

  const channels = [];
  for (const channelId of CHANNEL_IDS) {
    const channel = await client.channels.fetch(channelId.trim()).catch(() => null);
    if (!channel || !channel.isTextBased()) {
      console.error(`[cron] Channel ${channelId} is not a text channel.`);
      continue;
    }
    channels.push(channel);
  }

  let posted = 0;
  for (const channel of channels) {
    for (const g of fresh) {
      try {
        await channel.send({ embeds: [buildEmbed(g)] });
        posted++;
        await sleep(800);
      } catch (err) {
        console.error(`[post] Failed for "${g.title}" in channel ${channel.id}:`, err.message);
      }
    }
  }

  for (const g of fresh) seen.ids.add(String(g.id));
  saveSeen(seen.ids);
  seen.firstRun = false;
  return { posted, total: giveaways.length, newCount: fresh.length };
}

client.once('clientReady', async () => {
  console.log(`[ready] Logged in as ${client.user.tag}`);

  // Schedule daily run at 08:00 China Standard Time.
  cron.schedule(
    '0 0 8 * * *',
    async () => {
      console.log('[cron] Daily 08:00 CST check running…');
      try {
        const result = await postFreshGiveawaysToChannels({ silentIfEmpty: true });
        console.log(`[cron] Done. posted=${result.posted} new=${result.newCount} total=${result.total}`);
      } catch (err) {
        console.error('[cron] Error:', err.message);
      }
    },
    { timezone: 'Asia/Shanghai' }
  );
  console.log('[cron] Daily check scheduled for 08:00 Asia/Shanghai.');

  // Optional immediate first-run post.
  if (seen.firstRun && POST_ON_FIRST_RUN) {
    try {
      console.log('[first-run] Posting current active giveaways…');
      await postFreshGiveawaysToChannels({ silentIfEmpty: true });
    } catch (err) {
      console.error('[first-run] Error:', err.message);
    }
  }
});

client.on('messageCreate', async (msg) => {
  if (msg.author.bot) return;
  if (!msg.content.startsWith(COMMAND_PREFIX)) return;

  const args = msg.content.slice(COMMAND_PREFIX.length).trim().split(/\s+/);
  const sub = (args[0] || '').toLowerCase();

  if (sub === 'check') {
    await msg.channel.sendTyping().catch(() => {});
    const result = await checkAndPost(msg.channel, { silentIfEmpty: false });
    if (result.posted > 0) {
      await msg.reply(
        `Posted ${result.posted} new giveaway${result.posted === 1 ? '' : 's'} (of ${result.total} active).`
      );
    }
    return;
  }

  if (sub === '' || sub === 'help') {
    await msg.reply(
      [
        '**Free Games bot**',
        '`!freegames check` — fetch & post any new free games now',
        '`!freegames help`  — show this message',
        '',
        'Automatic daily check runs at **08:00 China Standard Time**.',
      ].join('\n')
    );
  }
});

client.on('error', (err) => console.error('[client error]', err));
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));

client.login(DISCORD_TOKEN);