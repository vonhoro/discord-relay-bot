# Discord Relay Bot (Deno)

A lightweight Discord relay bot built with Deno that listens to `MESSAGE_CREATE`
and `MESSAGE_REACTION_ADD` events over the Discord Gateway WebSocket v10 and
relays messages through either a **bot account** or **webhooks**, with support
for threads, reply attribution, image re-uploads, keyword-triggered relays,
self-deletion, and persistent user relay states.

## Features

- **Dual relay modes**: One-shot (`!!` / `!!!`) and persistent (`!relay` /
  `!relay-`) relays as the bot or via webhook.

- **Opt-out mode (`!ignore`)**: Persists an ignore state that suppresses
  continuous relays and blacklist triggers for that user.

- **Self-service cleanup**: Delete relayed messages via `!delete` (replying to
  the message) or by reacting with `❌` within 5 minutes (backed by an in-memory
  cache of up to 2,000 relayed messages).

- **Blacklist routing**: Automatically relays unmatched messages containing
  blacklisted words via webhook (`!relay-`).

- **Context & media**: Preserves reply attribution (using embed footers or
  `-# <user_id>` markers), thread routing (`?thread_id=...`), and the first
  `image/*` attachment.

- **Crash-safe state**: Persists `!relay`, `!relay-`, and `!ignore` user IDs as
  files on disk across restarts.

- **Gateway resilience**: Handles heartbeats, `RESUME`, `IDENTIFY`, and
  exponential backoff reconnects.

## Setup

### 1. Configure `settings.json`

Create a `settings.json` file in the project root:

```json
{
  "application_id": "",
  "token": "",
  "allowedServers": []
}
```

- **`application_id`**: Your Discord application ID (used to identify/reuse
  bot-owned webhooks and resolve reply attribution).

- **`token`**: Your Discord bot token.

- **`allowedServers`**: Array of guild (server) IDs (as strings) where webhooks
  are prepared and relay triggers are active.

#### Example

```json
{
  "application_id": "123",
  "token": "123",
  "allowedServers": ["123", "123"]
}
```

### 2. Configure `blacklist.csv` (Optional)

Add a `blacklist.csv` file in the project root containing lowercase words
separated by commas or newlines (for example, `wordone,wordtwo` or one word per
line).

### 3. Run with Deno

```bash
deno run --allow-net --allow-read --allow-write index.js
```

or

```bash
deno -A index.js
```

## Commands, Triggers & Deletion

### Relay Commands & Modes

| Trigger         | Type                | Behavior                                                                        |
| :-------------- | :------------------ | :------------------------------------------------------------------------------ |
| `!! <message>`  | One-shot            | Relays the message as the bot and deletes the original.                         |
| `!!! <message>` | One-shot            | Relays the message via webhook and deletes the original.                        |
| `!relay`        | Toggle (persistent) | Toggles continuous bot relay for the author; clears `!relay-` and `!ignore`.    |
| `!relay-`       | Toggle (persistent) | Toggles continuous webhook relay for the author; clears `!relay` and `!ignore`. |
| `!ignore`       | Toggle (persistent) | Toggles relay opt-out for the author; clears `!relay` and `!relay-`.            |

- **Blacklist Trigger**: If a message is not already matched by a command or a
  persistent mode, `hasBlacklistedWord()` tokenizes the lowercased text with
  `/[\p{L}\p{N}_]+/gu` and checks `blacklist.csv`. Matches automatically route
  through webhook relay (`!relay-`).

- **Persistence**: Active user IDs are stored as files in `bot relay/`,
  `webhook relay/`, and `ignore relay/` (created automatically on startup).

### Deleting Relayed Messages

- **`!delete` (as a reply)**: Deletes the `!delete` message and, if
  `getProperReplyTo()` matches the caller's author ID, deletes the referenced
  relayed message.

- **`❌` reaction**: Reacting with `❌` on a cached relayed message within **5
  minutes** of its snowflake timestamp deletes it if the reactor ID matches the
  cached original author ID (`messageCache`, max 2,000 entries).

## How It Works

### Startup & Webhook Preparation

- **State Recovery**: `setupFromFileSystem()` reads persisted user IDs from
  `bot relay/`, `webhook relay/`, and `ignore relay/` (creating missing
  directories).

- **Blacklist Loading**: `loadBlacklist("blacklist.csv")` loads terms into a
  lowercased `Set` for `O(1)` token lookups across casings.

- **Webhook Setup**: For each guild in `allowedServers`, `channelPrep()` fetches
  existing webhooks, caches URLs owned by `application_id`, and creates
  `"Rothbard Relay"` webhooks for text (`0`), announcement (`5`), and forum
  (`15`) channels missing one.

### Message Relaying, Replies, Threads & Attachments

- **Bot vs. Webhook Posts**: `relayMessage()` posts via `createMessage()` (embed
  with author/nickname/avatar and user ID in footer) or `webhookPost()` (spoofed
  username/avatar, `flags: 4096`, and trailing `-# <user_id>`), checking
  `response.ok` and recording the resulting message ID in `messageCache` before
  deleting the original.

- **Replies**: `getProperReplyTo()` reads the original author ID from a
  referenced bot embed footer or webhook `-#` line, adding
  `-# In Response to: <@id>` (plus a jump link on webhook posts) with
  `allowed_mentions` restricted to that user.

- **Threads**: Thread channel types (`10`, `11`, `12`) resolve their parent
  channel ID (cached in `THREADS_CHANNELS`) and append `?thread_id=<id>` on
  webhook posts.

- **Images**: `manageAttachments()` picks the first `image/*` attachment,
  downloads it via `uploadImages()`, sends `multipart/form-data`, and embeds
  `attachment://<filename>`.

### Gateway Lifecycle & Reconnection

- Connects to Discord Gateway v10 with `GUILDS` (`1 << 0`), `GUILD_MESSAGES`
  (`1 << 9`), `GUILD_MESSAGE_REACTIONS` (`1 << 10`), and `MESSAGE_CONTENT`
  (`1 << 15`) intents.

- Tracks `sessionId` and `resumeGatewayUrl` on `READY` to attempt Resume
  (`op: 6`), falling back to Identify (`op: 2`) when needed.

- Handles `op: 7` (Reconnect), `op: 9` (Invalid Session), and eligible close
  codes (`1000`, `1001`, `4000`, `4007`, `4009`) with exponential backoff and
  jitter.
