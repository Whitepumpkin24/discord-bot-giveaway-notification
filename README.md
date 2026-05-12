# Free Games Discord Bot

Posts free game giveaways from **Steam**, **Epic Games Store**, and **GOG** to a
Discord channel once per day at **08:00 China Standard Time**, using the
[GamerPower API](https://www.gamerpower.com/api-read).

## Features

- Daily automatic check at 08:00 Asia/Shanghai
- De-duplication: each giveaway is posted only once (persisted in `seen.json`)
- Rich embeds with image, platform, original worth, and a Discord countdown timestamp
- Manual command: `!freegames check`
- Persistent across restarts

## Setup

1. Requires Node.js **18+**.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Copy `.env.example` to `.env` and fill in:
   - `DISCORD_TOKEN` — bot token from https://discord.com/developers/applications
   - `CHANNEL_ID` — the channel where daily posts go (Discord → Developer Mode → right-click channel → Copy Channel ID)
4. Invite the bot to your server with the **Send Messages**, **Embed Links**, and **Read Message History** permissions, plus the **Message Content Intent** enabled in the Developer Portal (so `!freegames` commands work).
5. Start the bot:
   ```bash
   npm start
   ```

## Commands

| Command            | What it does                              |
| ------------------ | ----------------------------------------- |
| `!freegames check` | Fetch and post any new giveaways now      |
| `!freegames help`  | Show usage                                |

## Files

- `bot.js` — the bot
- `seen.json` — auto-created list of giveaway IDs already posted (don't delete unless you want to repost everything)
- `.env` — your token + channel ID (never commit this)

## Notes

- On first run with no `seen.json`, the bot posts all currently active giveaways once, then only new ones thereafter. Set `POST_ON_FIRST_RUN = false` near the top of `bot.js` to skip that initial dump.
- To change the schedule, edit the cron expression in `bot.js` (`'0 0 8 * * *'`) and/or the `timezone` option.