import { fetchDrops } from "./opensea.js";
import { sendTelegramMessage } from "./notifiers.js";

const TELEGRAM_API_TIMEOUT_SECONDS = 30;

export async function runTelegramBot({ pages = 1 } = {}) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const allowedChatId = process.env.TELEGRAM_CHAT_ID;

  if (!token || !allowedChatId) {
    throw new Error("Add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID to .env before starting Telegram commands.");
  }

  let offset = Number(process.env.TELEGRAM_UPDATE_OFFSET ?? 0);
  console.log(`Telegram command bot listening for chat ${allowedChatId}.`);
  console.log("Commands: /today, /current, /upcoming, /all, /status, /help");

  while (true) {
    try {
      const updates = await getUpdates(token, offset);
      for (const update of updates) {
        offset = Math.max(offset, update.update_id + 1);
        await handleUpdate(update, { allowedChatId, pages });
      }
    } catch (error) {
      console.error(`[${new Date().toISOString()}] Telegram bot error: ${error.message}`);
      await sleep(5000);
    }
  }
}

async function handleUpdate(update, { allowedChatId, pages }) {
  const message = update.message;
  if (!message?.chat?.id || !message.text) return;

  const chatId = String(message.chat.id);
  if (chatId !== String(allowedChatId)) {
    await sendTelegramMessage(chatId, "This bot is locked to its configured chat.");
    return;
  }

  const command = message.text.trim().split(/\s+/)[0].split("@")[0].toLowerCase();

  if (command === "/start" || command === "/help") {
    await sendTelegramMessage(chatId, helpText());
    return;
  }

  if (command === "/status") {
    await sendTelegramMessage(chatId, `Sea tracker is running.\nOpenSea pages: ${pages}\nCommands: /today /current /upcoming /all`);
    return;
  }

  if (command === "/today") {
    const timeZone = process.env.TIME_ZONE ?? "UTC";
    const todayKey = getDateKey(new Date(), timeZone);
    const drops = await fetchDrops({ pages, includeAll: true });
    await sendDropList(
      chatId,
      drops.filter((drop) => startsOnDate(drop, todayKey, timeZone)),
      `Mints starting today (${todayKey}, ${timeZone})`
    );
    return;
  }

  if (command === "/current") {
    const drops = await fetchDrops({ pages, includeAll: false });
    await sendDropList(chatId, drops.filter((drop) => drop.status === "minting"), "Current OpenSea mints");
    return;
  }

  if (command === "/upcoming") {
    const drops = await fetchDrops({ pages, includeAll: false });
    await sendDropList(chatId, drops.filter((drop) => drop.status === "upcoming"), "Upcoming OpenSea mints");
    return;
  }

  if (command === "/all") {
    const drops = await fetchDrops({ pages, includeAll: true });
    await sendDropList(chatId, drops, "All OpenSea drops found");
    return;
  }

  await sendTelegramMessage(chatId, `Unknown command: ${command}\n\n${helpText()}`);
}

async function sendDropList(chatId, drops, title) {
  if (drops.length === 0) {
    await sendTelegramMessage(chatId, `${title}\nNo matching drops found.`);
    return;
  }

  const messages = splitTelegramMessage(`${title}\n\n${drops.map(formatDrop).join("\n\n")}`);
  for (const message of messages) {
    await sendTelegramMessage(chatId, message);
  }
}

function formatDrop(drop) {
  const parts = [
    `${statusLabel(drop.status)} ${drop.name}`,
    `Network: ${drop.network}`,
    drop.price ? `Price: ${drop.price}` : null,
    drop.totalItems ? `Supply: ${drop.totalItems}` : null,
    drop.startTime ? `Starts: ${drop.startTime}` : null,
    drop.link
  ];

  return parts.filter(Boolean).join("\n");
}

function statusLabel(status) {
  if (status === "minting") return "[minting]";
  if (status === "upcoming") return "[upcoming]";
  return "[listed]";
}

function helpText() {
  return [
    "Sea tracker commands:",
    "/today - mints launching today",
    "/current - minting now",
    "/upcoming - upcoming mints",
    "/all - every OpenSea drop card found",
    "/status - bot status",
    "/help - command list"
  ].join("\n");
}

function startsOnDate(drop, dateKey, timeZone) {
  return (drop.startTimes?.length ? drop.startTimes : [drop.startTime])
    .filter(Boolean)
    .some((startTime) => getDateKey(new Date(startTime), timeZone) === dateKey);
}

function getDateKey(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone,
    year: "numeric"
  }).formatToParts(date);

  return `${part(parts, "year")}-${part(parts, "month")}-${part(parts, "day")}`;
}

function part(parts, type) {
  return parts.find((item) => item.type === type)?.value;
}

async function getUpdates(token, offset) {
  const url = new URL(`https://api.telegram.org/bot${token}/getUpdates`);
  url.searchParams.set("timeout", String(TELEGRAM_API_TIMEOUT_SECONDS));
  if (offset > 0) url.searchParams.set("offset", String(offset));

  const response = await fetch(url);
  if (!response.ok) throw new Error(`Telegram getUpdates returned HTTP ${response.status}`);

  const body = await response.json();
  if (!body.ok) throw new Error(body.description ?? "Telegram getUpdates failed");
  return body.result ?? [];
}

function splitTelegramMessage(text) {
  const limit = 3900;
  const chunks = [];
  let current = "";

  for (const block of text.split("\n\n")) {
    if (`${current}\n\n${block}`.length > limit) {
      if (current) chunks.push(current);
      current = block;
    } else {
      current = current ? `${current}\n\n${block}` : block;
    }
  }

  if (current) chunks.push(current);
  return chunks;
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}
