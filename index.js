const {
  mkdirSync,
  removeSync,
  readDirSync,
  readTextFileSync,
  writeTextFileSync,
} = Deno;
const settings = JSON.parse(readTextFileSync("settings.json"));
const RELAY_SETTINGS = {
  "!!": { continuos: false, folder: "bot relay", type: "bot" },
  "!relay": {
    continuos: true,
    folder: "bot relay",
    type: "bot",
    ids: new Set(),
  },
  "!!!": { continuos: false, folder: "webhook relay", type: "webhook" },
  "!relay-": {
    continuos: true,
    folder: "webhook relay",
    type: "webhook",
    ids: new Set(),
  },
  "!ignore": {
    continuos: true,
    folder: "ignore relay",
    type: "ignore",
    ids: new Set(),
  },
};
const maxCacheSize = 200; // Never store more than 200 messages in memory
const messageCache = new Map();

const addToCache = (messageId, authorId) => {
  const ONE_MINUTE_MS = 60 * 1000;

  if (messageCache.size >= maxCacheSize) {
    const oldestKey = messageCache.keys().next().value;
    messageCache.delete(oldestKey);
  }
  messageCache.set(messageId, authorId);
};

const WEBHOOK_SETTINGS = {};
const TOKEN = settings["token"];

// GUILDS (1<<0) + GUILD_MESSAGES (1<<9) + MESSAGE_CONTENT (1<<15)
const INTENTS = (1 << 0) | (1 << 9) | (1 << 10) | (1 << 15);
const THREADS_CHANNELS = {};
const getChannelIdFromThread = async ({ threadId }) => {
  if (THREADS_CHANNELS[threadId]) return THREADS_CHANNELS[threadId];

  try {
    const res = await fetch(
      `https://discord.com/api/v10/channels/${threadId}`,
      {
        headers: { Authorization: `Bot ${TOKEN}` },
      },
    );
    console.log(res);
    if (!res.ok) return false;
    const channel = await res.json();
    console.log(channel);
    THREADS_CHANNELS[threadId] = channel["parent_id"];
    return channel["parent_id"];
  } catch (error) {
    console.log(error);
    return;
  }
};

const isThread = ({ messageType }) =>
  messageType === 11 || messageType === 12 || messageType === 10;
const uploadImages = async (url) => {
  try {
    const imgRes = await fetch(url);
    if (!imgRes.ok) {
      console.log(`Failed to fetch CDN image: HTTP ${imgRes.status}`);
      return { bytes: null, contentType: null };
    }

    const contentType = imgRes.headers.get("content-type") || "image/png";
    const bytes = await imgRes.arrayBuffer();

    return { bytes, contentType };
  } catch (error) {
    console.log(error);
    return { bytes: null, contentType: null };
  }
};

const manageAttachments = (attachments = []) => {
  return attachments.length > 0
    ? attachments.reduce((a, { url, content_type, proxy_url, filename }) => {
      if (a["firstUrlImage"]) return a;
      if (!content_type || !content_type.startsWith("image/")) return a;
      return { firstUrlImage: url, filename };
    }, { firstUrlImage: null })
    : { firstUrlImage: null };
};

const getProperReplyTo = (referenced_message) => {
  if (!referenced_message) return;

  console.log(referenced_message);
  const replyToId = referenced_message?.author?.id;
  const application_id = referenced_message?.application_id;
  // content: "-# 233256224198492163",
  if (replyToId === settings["application_id"]) {
    return referenced_message["embeds"][0]["footer"]["text"];
  }

  if (application_id === settings["application_id"]) {
    const theContent = referenced_message["content"].split("\n-#");
    if (theContent.length === 0) return;
    if (theContent.length === 1) {
      return theContent[0].replace("-#", "").trim();
    }
    return theContent.at(-1).trim();
  }
};
const webhookPost = async ({
  author,
  content,
  channelId,
  message_reference = {},
  attachments = [],
  member,
  type,
  referenced_message = {},
}) => {
  const { message_id, guild_id, channel_id } = message_reference;

  const properReplyId = getProperReplyTo(referenced_message);

  const replyToUrl = message_id
    ? `https://discord.com/channels/${guild_id}/${channel_id}/${message_id}`
    : null;
  const { firstUrlImage = null, filename } = manageAttachments(attachments);
  const { username, id, avatar, global_name } = author;
  const { nick } = member;
  const payload = {
    username: `${username}${
      nick ? ` - ${nick}` : global_name ? ` - ${global_name}` : ""
    }`,
    avatar_url: avatar
      ? `https://cdn.discordapp.com/avatars/${id}/${avatar}.png`
      : undefined,

    content: properReplyId
      ? [
        `-# ${replyToUrl}\n-# In Response to: <@${properReplyId}>`,
        content,
        `-# ${id}`,
      ].join("\n")
      : [
        // `# In Response to: <@${properReplyId}>${replyToUrl}`,
        content,
        `-# ${id}`,
      ].join("\n"),
    allowed_mentions: {
      parse: [],
      users: properReplyId ? [properReplyId] : [],
    },
    flags: 4096,
  };

  let url;
  if (isThread({ messageType: type })) {
    const theChannel = await getChannelIdFromThread({ threadId: channelId });

    if (!theChannel) return;
    url = `${WEBHOOK_SETTINGS[theChannel]}?wait=true&thread_id=${channelId}`;
  } else {
    url = `${WEBHOOK_SETTINGS[channelId]}?wait=true`;
  }
  if (firstUrlImage) {
    const { bytes, contentType } = await uploadImages(firstUrlImage);
    if (bytes) {
      const formData = new FormData();
      formData.append("payload_json", JSON.stringify(payload));
      formData.append(
        "files[0]",
        new Blob([bytes], { type: contentType }),
        filename,
      );
      try {
        const r = await fetch(url, {
          method: "POST",
          body: formData,
        });

        const m = await r.json();

        addToCache(m["id"], id);

        return true;
      } catch (error) {
        console.log(error);
        return;
      }
    }
  }

  try {
    const r = await fetch(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    );

    const m = await r.json();

    addToCache(m["id"], id);

    return true;
  } catch (err) {
    console.log(err);
    return;
  }
};

const deleteMessage = async ({ channelId, messageId }) => {
  try {
    const r = await fetch(
      `https://discord.com/api/v10/channels/${channelId}/messages/${messageId}`,
      {
        method: "DELETE",
        headers: {
          Authorization: `Bot ${TOKEN}`,
        },
      },
    );
    return true;
  } catch (err) {
    console.log(err);
  }
};

const getGuildWebhooks = async (id) => {
  try {
    const res = await fetch(
      `https://discord.com/api/v10/guilds/${id}/webhooks`,
      {
        method: "GET",
        headers: {
          Authorization: `Bot ${TOKEN}`,
        },
      },
    );

    if (!res.ok) {
      console.log(res);
      return [];
    }

    const webhooks = await res.json();

    return webhooks;
  } catch (error) {
    console.log(error);
    return [];
  }
};

const createMessage = async (
  {
    channelId,
    content,
    author,
    message_reference = {},
    attachments = [],
    member,
    referenced_message,
  },
) => {
  try {
    const { firstUrlImage = null, filename } = manageAttachments(attachments);
    const { username, id, avatar, global_name } = author;
    const { message_id, guild_id, channel_id } = message_reference;
    const { nick } = member;

    const properReplyId = getProperReplyTo(referenced_message);

    const payload = {
      content: properReplyId
        ? `-# In Response to: <@${properReplyId}>`
        : undefined,
      allowed_mentions: {
        parse: [],
        users: properReplyId ? [properReplyId] : [],
      },
      message_reference: message_id
        ? {
          message_id: message_id,
          fail_if_not_exists: false,
        }
        : undefined,
      embeds: firstUrlImage
        ? [
          {
            author: {
              name: `${username}${
                nick ? ` - ${nick}` : global_name ? ` - ${global_name}` : ""
              }`,
              icon_url: avatar
                ? `https://cdn.discordapp.com/avatars/${id}/${avatar}.png`
                : undefined,
            },
            description: content,
            color: 0x5865f2,
            footer: {
              text: id,
            },
            image: {
              url: `attachment://${filename}`,
            },
          },
        ]
        : [{
          author: {
            name: `${username}${
              nick ? ` - ${nick}` : global_name ? ` - ${global_name}` : ""
            }`,
            icon_url: avatar
              ? `https://cdn.discordapp.com/avatars/${id}/${avatar}.png`
              : undefined,
          },
          description: content,
          color: 0x5865f2,
          footer: {
            text: id,
          },
        }],
    };

    if (firstUrlImage) {
      const { bytes, contentType } = await uploadImages(firstUrlImage);
      if (bytes) {
        const formData = new FormData();
        formData.append("payload_json", JSON.stringify(payload));
        formData.append(
          "files[0]",
          new Blob([bytes], { type: contentType }),
          filename,
        );
        try {
          const r = await fetch(
            `https://discord.com/api/v10/channels/${channelId}/messages`,
            {
              method: "POST",
              headers: {
                Authorization: `Bot ${TOKEN}`,
              },

              body: formData,
            },
          );
          const m = await r.json();

          addToCache(m["id"], id);

          return true;
        } catch (error) {
          console.log(error);
          return;
        }
      }
    }
    try {
      const r = await fetch(
        `https://discord.com/api/v10/channels/${channelId}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bot ${TOKEN}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        },
      );
      const m = await r.json();

      addToCache(m["id"], id);
      return true;
    } catch (error) {
      console.log(error);
      return;
    }
  } catch (err) {
    console.log(err);
  }
};

const relayMessage = async (
  {
    channel_id,
    id,
    message_reference,
    content,
    author,
    member,
    attachments,
    type,
    referenced_message,
    postType,
  },
) => {
  const wasCreated = postType === "bot"
    ? await createMessage({
      channelId: channel_id,
      id,
      message_reference,
      content,
      author,
      member,
      attachments,
      type,
      referenced_message,
    })
    : await webhookPost({
      channelId: channel_id,
      id,
      message_reference,
      content,
      author,
      member,
      attachments,
      type,
      referenced_message,
    });

  if (!wasCreated) return;
  const wasDeleted = await deleteMessage({
    channelId: channel_id,
    messageId: id,
  });
};

const handleFolderSet = (folderName) => {
  try {
    const set = new Set();
    const items = readDirSync(folderName);
    for (const item of items) {
      if (!item["isFile"]) continue;

      set.add(item["name"]);
    }
    return set;
  } catch (err) {
    console.log(err);
    mkdirSync(folderName);

    return new Set();
  }
};

const setupFromFileSystem = () => {
  const webhook = handleFolderSet("webhook relay");
  const bot = handleFolderSet("bot relay");
  const ignore = handleFolderSet("ignore relay");
  RELAY_SETTINGS["!ignore"]["ids"] = ignore;
  RELAY_SETTINGS["!relay"]["ids"] = bot;
  RELAY_SETTINGS["!relay-"]["ids"] = webhook;
};

const addContinuosRelay = ({ command, id }) => {
  const { folder } = RELAY_SETTINGS[command];
  RELAY_SETTINGS[command]["ids"].add(id);
  try {
    writeTextFileSync(`${folder}/${id}`, (new Date()).toISOString());
  } catch {
  }
};
const removeContinuosRelay = ({ command, id }) => {
  const { folder } = RELAY_SETTINGS[command];
  RELAY_SETTINGS[command]["ids"].delete(id);

  try {
    removeSync(`${folder}/${id}`);
  } catch {
  }
};
const createWebhook = async (channelId, name) => {
  try {
    const payload = { name };

    const res = await fetch(
      `https://discord.com/api/v10/channels/${channelId}/webhooks`,
      {
        method: "POST",
        headers: {
          Authorization: `Bot ${TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      },
    );

    if (!res.ok) {
      console.log(`HTTP ${res.status}: ${await res.text()}`);

      return;
    }

    const webhook = await res.json();

    return webhook;
  } catch (err) {
    console.log(err);
  }
};

const listGuildChannels = async (id) => {
  try {
    const res = await fetch(
      `https://discord.com/api/v10/guilds/${id}/channels`,
      {
        method: "GET",
        headers: {
          Authorization: `Bot ${TOKEN}`,
        },
      },
    );

    if (!res.ok) {
      console.log(`HTTP ${res.status}: ${await res.text()}`);
      return [];
    }

    return await res.json();
  } catch (err) {
    console.log(err);
    return [];
  }
};

const setWebhooks = async (guildId, exclusions) => {
  const channels = await listGuildChannels(guildId);

  for (const { type, id } of channels) {
    if (!(type === 0 || type === 5 || type === 15)) continue;
    if (exclusions.has(id)) continue;
    const wh = await createWebhook(id, "Rothbard Relay");
    if (!wh) continue;
    const { url } = wh;
    WEBHOOK_SETTINGS[id] = url;
  }
};
const channelPrep = async (id) => {
  const wh = await getGuildWebhooks(id);
  const toIgnore = new Set();
  for (const { application_id, channel_id, url } of wh) {
    if (application_id === settings["application_id"]) {
      toIgnore.add(channel_id);
      WEBHOOK_SETTINGS[channel_id] = url;
    }
  }
  await setWebhooks(id, toIgnore);
};

const loadBlacklist = (csvPath) => {
  try {
    const raw = readTextFileSync(csvPath);
    const set = new Set();

    for (const token of raw.split(/[\r\n,]+/)) {
      const word = token.trim().toLowerCase();
      if (word) set.add(word);
    }

    return set;
  } catch {
    return new Set();
  }
};
const BLACKLIST = loadBlacklist("blacklist.csv");

const hasBlacklistedWord = (text) => {
  if (!text || BLACKLIST.size === 0) return false;

  const matches = text.toLowerCase().match(/[\p{L}\p{N}_]+/gu);
  if (!matches) return false;

  for (const token of matches) {
    if (BLACKLIST.has(token)) return true;
  }

  return false;
};
const resolveRelayAction = (rawContent, authorId) => {
  const [code, ...rest] = rawContent.split(" ");
  if (code === "!!" || code === "!!!") {
    return {
      postType: RELAY_SETTINGS[code].type,
      relayedContent: rest.join(" "),
    };
  }
  if (RELAY_SETTINGS["!ignore"].ids.has(authorId)) {
    return null;
  }

  if (RELAY_SETTINGS["!relay"].ids.has(authorId)) {
    return {
      postType: RELAY_SETTINGS["!relay"].type,
      relayedContent: rawContent,
    };
  }
  if (RELAY_SETTINGS["!relay-"].ids.has(authorId)) {
    return {
      postType: RELAY_SETTINGS["!relay-"].type,
      relayedContent: rawContent,
    };
  }

  if (hasBlacklistedWord(rawContent)) {
    return {
      postType: RELAY_SETTINGS["!relay-"].type,
      relayedContent: rawContent,
    };
  }

  return null;
};

let reconnectAttempts = 0;
let sessionId = null;
let resumeGatewayUrl = null;
let lastSeq = null;
let reconnectTimer = null;

function getBackoffMs(attempt) {
  const base = Math.min(30_000, 1_000 * 2 ** attempt);
  const jitter = Math.floor(Math.random() * 500);
  return base + jitter;
}

function scheduleReconnect(delayMs, allowResume = true) {
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
  }
  if (!allowResume) {
    sessionId = null;
    resumeGatewayUrl = null;
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    main().catch((err) => {
      console.error("Reconnect error:", err);
      reconnectAttempts += 1;
      scheduleReconnect(getBackoffMs(reconnectAttempts), allowResume);
    });
  }, delayMs);
}

async function main() {
  if (!TOKEN) {
    throw new Error("Set tokken on settings.json");
  }
  setupFromFileSystem();

  for (const guildIds of settings["allowedServers"]) {
    await channelPrep(guildIds);
  }

  let gatewayUrl = resumeGatewayUrl;
  if (!gatewayUrl) {
    const res = await fetch("https://discord.com/api/v10/gateway/bot", {
      headers: { Authorization: `Bot ${TOKEN}` },
    });
    if (!res.ok) {
      throw new Error(
        `Gateway lookup failed (${res.status}): ${await res.text()}`,
      );
    }
    const data = await res.json();
    gatewayUrl = data.url;
  }

  const ws = new WebSocket(`${gatewayUrl}?v=10&encoding=json`);
  let heartbeatTimer;
  let lastSeq;
  let intentionalClose = false;

  const cleanupSocket = () => {
    if (heartbeatTimer !== undefined) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = undefined;
    }
  };
  ws.addEventListener("message", async (event) => {
    const payload = JSON.parse(String(event.data));
    console.log(payload);
    if (payload.s !== null) {
      lastSeq = payload.s;
    }
    if (payload.op === 10 && payload.d) {
      const interval = Number(payload.d.heartbeat_interval);
      cleanupSocket();
      heartbeatTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ op: 1, d: lastSeq }));
        }
      }, interval);

      if (sessionId && lastSeq !== null) {
        ws.send(
          JSON.stringify({
            op: 6,
            d: {
              token: TOKEN,
              session_id: sessionId,
              seq: lastSeq,
            },
          }),
        );
      } else {
        ws.send(
          JSON.stringify({
            op: 2,
            d: {
              token: TOKEN,
              intents: INTENTS,
              properties: { os: "linux", browser: "deno", device: "deno" },
            },
          }),
        );
      }
      return;
    }

    // Gateway OP 7: Reconnect requested by server
    if (payload.op === 7) {
      console.log("Gateway OP 7 (Reconnect) received; reconnecting...");
      intentionalClose = true;
      cleanupSocket();
      if (
        ws.readyState === WebSocket.OPEN ||
        ws.readyState === WebSocket.CONNECTING
      ) {
        ws.close(4000, "Reconnecting on OP 7");
      }
      scheduleReconnect(1000, true);
      return;
    }

    // Gateway OP 9: Invalid Session
    if (payload.op === 9) {
      const canResume = Boolean(payload.d);
      console.log(`Gateway OP 9 (Invalid Session, resumable: ${canResume})`);
      if (!canResume) {
        sessionId = null;
        resumeGatewayUrl = null;
      }
      const delayMs = canResume
        ? 1000
        : 1000 + Math.floor(Math.random() * 4000);
      intentionalClose = true;
      cleanupSocket();
      if (
        ws.readyState === WebSocket.OPEN ||
        ws.readyState === WebSocket.CONNECTING
      ) {
        ws.close(4000, "Invalid session on OP 9");
      }
      scheduleReconnect(delayMs, canResume);
      return;
    }
    const { t, d = null } = payload;
    if (t === "READY" && d) {
      reconnectAttempts = 0;
      sessionId = d.session_id ?? sessionId;
      resumeGatewayUrl = d.resume_gateway_url ?? resumeGatewayUrl;
      return;
    }

    if (t === "RESUMED") {
      reconnectAttempts = 0;
      console.log("Gateway session resumed.");
      return;
    }
    if (t === "MESSAGE_REACTION_ADD") {
      const {
        user_id,
        message_id,
        message_author_id,
        channel_id,
        guild_id,
        emoji = {},
      } = d;

      if (emoji["name"] !== "❌") return;
      const DISCORD_EPOCH = 1420070400000n;

      // Extract the timestamp from the snowflake ID
      const timestampMs = Number((BigInt(message_id) >> 22n) + DISCORD_EPOCH);
      const messageDate = new Date(timestampMs);

      // You can now check your 2-minute rule using this timestamp:
      const ageInMilliseconds = Date.now() - timestampMs;
      const treshold = 5 * 60 * 1000;

      console.log(messageDate);
      if (ageInMilliseconds > treshold) return;
      if (
        message_author_id === settings["application_id"] ||
        !message_author_id
      ) {
        const theRealAuthor = messageCache.get(message_id);
        if (theRealAuthor === user_id) {
          deleteMessage({
            channelId: channel_id,
            messageId: message_id,
          });
        }
      }
    }
    if (t !== "MESSAGE_CREATE") return;
    if (!d) return;
    const {
      channel_id,
      author,
      id,
      attachments,
      content: rawContent,
      message_reference,
      member = { nick: null },
      referenced_message,
      channel_type,
    } = d;

    if (author?.bot) return;

    const content = rawContent ?? "";
    const authorId = author["id"];
    const type = channel_type;

    // const getProperReplyTo = (referenced_message) => {
    if (content === "!delete") {
      const referenceId = getProperReplyTo(referenced_message);
      deleteMessage({
        channelId: channel_id,
        messageId: id,
      });
      if (referenceId === authorId) {
        deleteMessage({
          channelId: referenced_message["channel_id"],
          messageId: referenced_message["id"],
        });
      }

      return;
    }
    if (
      content === "!relay" || content === "!relay-" || content === "!ignore"
    ) {
      deleteMessage({
        channelId: channel_id,
        messageId: id,
      });
      const relayBotSettings = RELAY_SETTINGS["!relay"]["ids"];
      const relayWebhooSettings = RELAY_SETTINGS["!relay-"]["ids"];
      const relayIgnoreSettings = RELAY_SETTINGS["!ignore"]["ids"];
      if (content === "!relay") {
        if (relayBotSettings.has(authorId)) {
          removeContinuosRelay({ command: content, id: authorId });
        } else {
          addContinuosRelay({ command: content, id: authorId });
          removeContinuosRelay({ command: "!relay-", id: authorId });
          removeContinuosRelay({ command: "!ignore", id: authorId });
        }
        return;
      }
      if (content === "!relay-") {
        if (relayWebhooSettings.has(authorId)) {
          removeContinuosRelay({ command: content, id: authorId });
        } else {
          addContinuosRelay({ command: content, id: authorId });
          removeContinuosRelay({ command: "!relay", id: authorId });
          removeContinuosRelay({ command: "!ignore", id: authorId });
        }

        return;
      }
      if (content === "!ignore") {
        if (relayIgnoreSettings.has(authorId)) {
          removeContinuosRelay({ command: content, id: authorId });
        } else {
          addContinuosRelay({ command: content, id: authorId });
          removeContinuosRelay({ command: "!relay", id: authorId });
          removeContinuosRelay({ command: "!relay-", id: authorId });
        }

        return;
      }
    }
    const relayAction = resolveRelayAction(content, authorId);
    if (!relayAction) return;
    relayMessage({
      channel_id,
      id,
      message_reference,
      content: relayAction.relayedContent,
      author,
      attachments,
      member,
      postType: relayAction.postType,
      referenced_message,
      type: channel_type,
    });
  });

  ws.addEventListener("close", (ev) => {
    cleanupSocket();
    console.log(
      `Gateway closed (code: ${ev.code}, reason: ${ev.reason || "none"})`,
    );
    if (intentionalClose) return;

    const validCodes = [1000, 1001, 4000, 4007, 4009];
    if (!validCodes.includes(+ev["code"])) {
      return;
    }

    const canResume = +ev["code"] !== 4007;
    scheduleReconnect(getBackoffMs(reconnectAttempts), canResume);
  });
}

await main();
