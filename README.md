# Discord Relay Bot (Deno)

A lightweight Discord relay bot built with Deno that listens to `MESSAGE_CREATE`
events over the Discord Gateway WebSocket and relays messages through either a
**bot account** or **webhooks**, with support for threads, message references,
image re-uploads, and persistent user relay states.

---

## Setup

### 1. Configure `settings.json`

If it doesn't exist create a `settings.json` file in the project root with the
following structure:

```json
{
  "application_id": "",
  "token": "",
  "allowedServers": []
}
```

- **`application_id`**: Your Discord application ID (used to identify and reuse
  webhooks created by the bot).
- **`token`**: Your Discord bot token.
- **`allowedServers`**: Array of guild (server) IDs (as strings) where the bot
  should prepare webhooks and listen for relay triggers.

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

---

## How It Works

### Startup & Webhook Preparation

- **State Recovery**: `setupFromFileSystem()` reads persisted user IDs from the
  `bot relay/` and `webhook relay/` directories (creating them automatically if
  they do not exist).
- **Blacklist Loading**: `loadBlacklist("blacklist.csv")` reads the CSV into a
  lowercased `Set` at startup for fast `O(1)` token lookups across all letter
  casings (including `ALL CAPS`).
- **Webhook Setup**: For each guild in `allowedServers`, `channelPrep()` fetches
  existing guild webhooks, caches URLs owned by `application_id`, and creates
  `"Rothbard Relay"` webhooks for text (`0`), announcement (`5`), and forum
  (`15`) channels that do not already have one.

### Relay Commands, Blacklist & Continuous Modes

- **`!! <message>`**: One-shot relay posted as the bot.
- **`!!! <message>`**: One-shot relay posted via webhook.
- **`!relay`**: Toggles continuous bot relay for the message author and removes
  `!relay-` if active.
- **`!relay-`**: Toggles continuous webhook relay for the message author and
  removes `!relay` if active.
- **Blacklist Trigger**: If a message is not already matched by a command or
  active continuous relay user, `hasBlacklistedWord()` tokenizes the lowercased
  text using `/[\p{L}\p{N}_]+/gu` and checks each token against `BLACKLIST`. Any
  match automatically routes the message through the webhook relay
  (`"!relay-"`).

Continuous relay user IDs are saved as files inside `bot relay/` or
`webhook relay/` so active relays survive restarts.

### Message Relaying, Threads & Attachments

- **Bot vs. Webhook Posts**: `relayMessage()` routes messages to
  `createMessage()` (bot) or `webhookPost()` (webhook) and deletes the original
  message once posting succeeds.
- **Replies**: Bot posts use `message_reference` (`fail_if_not_exists: false`),
  while webhook posts include a link to the referenced message and a mention
  with `allowed_mentions` restricted so pings do not fire unintentionally.
- **Threads**: Thread channel types (`10`, `11`, `12`) resolve their parent
  channel ID (cached in `THREADS_CHANNELS`) and append `?thread_id=<id>` when
  posting via webhook.
- **Images**: The first `image/*` attachment is downloaded via `uploadImages()`,
  re-uploaded as `multipart/form-data`, and embedded via
  `attachment://<filename>`.

### Gateway Lifecycle & Reconnection

- Connects to Discord Gateway v10 with `GUILDS`, `GUILD_MESSAGES`, and
  `MESSAGE_CONTENT` intents, maintaining heartbeats with the latest sequence
  number (`lastSeq`).
- Tracks `sessionId` and `resumeGatewayUrl` on `READY` to send Resume (`op: 6`)
  payloads when possible, falling back to Identify (`op: 2`) when required.
- Handles server reconnects (`op: 7`), invalid sessions (`op: 9`), and eligible
  close codes using exponential backoff with jitter.
