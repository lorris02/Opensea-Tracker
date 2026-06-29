#!/usr/bin/env node

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fetchDrops } from "./opensea.js";
import { getAlertTargets, notify } from "./notifiers.js";
import { runTelegramBot } from "./telegramBot.js";

const DEFAULT_STATE_FILE = "data/seen.json";
const DEFAULT_DAILY_STATE_FILE = "data/daily-seen.json";

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

async function main() {
  await loadEnvFile(resolve(process.cwd(), ".env"));

  const options = parseArgs(process.argv.slice(2));

  if (options.help) {
    printHelp();
    return;
  }

  if (options.telegramBot) {
    await runTelegramBot({ pages: options.pages });
    return;
  }

  if (options.daily) {
    await dailyWatch(options);
    return;
  }

  if (options.once) {
    const drops = await fetchDrops({ pages: options.pages, includeAll: options.all });
    outputDrops(drops, options);
    if (options.notify) await notifyDrops(drops);
    return;
  }

  await watch(options);
}

async function loadEnvFile(path) {
  let raw;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const separator = trimmed.indexOf("=");
    if (separator === -1) continue;

    const key = trimmed.slice(0, separator).trim();
    const value = stripEnvQuotes(trimmed.slice(separator + 1).trim());
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}

function stripEnvQuotes(value) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }

  return value;
}

async function watch(options) {
  const stateFile = resolve(process.cwd(), options.stateFile);
  const seen = await readSeen(stateFile);

  console.log(`Watching OpenSea drops every ${options.interval}s. State: ${stateFile}`);
  console.log(`Alert targets: ${getAlertTargets().join(", ") || "stdout only"}`);

  while (true) {
    try {
      const drops = await fetchDrops({ pages: options.pages, includeAll: options.all });
      const fresh = drops.filter((drop) => !seen.has(drop.id));

      for (const drop of fresh) {
        seen.add(drop.id);
        printDrop(drop);
        await notify(drop);
      }

      if (fresh.length > 0) {
        await writeSeen(stateFile, seen);
      }
    } catch (error) {
      console.error(`[${new Date().toISOString()}] ${error.message}`);
    }

    await sleep(options.interval * 1000);
  }
}

function outputDrops(drops, options) {
  if (options.json) {
    console.log(JSON.stringify(drops, null, 2));
    return;
  }

  if (drops.length === 0) {
    console.log("No matching OpenSea drops found.");
    return;
  }

  for (const drop of drops) {
    printDrop(drop);
  }
}

async function notifyDrops(drops) {
  const targets = getAlertTargets();
  if (targets.length === 0) {
    throw new Error("No alert targets configured. Add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID to .env.");
  }

  for (const drop of drops) {
    await notify(drop);
  }

  console.log(`Sent ${drops.length} alert(s) to ${targets.join(", ")}.`);
}

async function dailyWatch(options) {
  const stateFile = resolve(process.cwd(), options.dailyStateFile);
  const seen = await readSeen(stateFile);
  let lastDigestDate = null;

  console.log(`Daily OpenSea mint tracker every ${options.interval}s. State: ${stateFile}`);
  console.log(`Daily digest hour: ${options.digestHour}:00 ${options.timeZone}`);
  console.log(`Alert targets: ${getAlertTargets().join(", ") || "stdout only"}`);

  while (true) {
    try {
      const now = new Date();
      const todayKey = getDateKey(now, options.timeZone);
      const hour = getHour(now, options.timeZone);
      const drops = await fetchDrops({ pages: options.pages, includeAll: true });
      const todaysDrops = drops.filter((drop) => startsOnDate(drop, todayKey, options.timeZone));

      if (hour >= options.digestHour && lastDigestDate !== todayKey) {
        await sendDailyDigest(todaysDrops, todayKey, options.timeZone);
        for (const drop of todaysDrops) {
          seen.add(todayDropKey(drop, todayKey));
        }
        if (todaysDrops.length > 0) await writeSeen(stateFile, seen);
        lastDigestDate = todayKey;
      }

      const fresh = todaysDrops.filter((drop) => !seen.has(todayDropKey(drop, todayKey)));
      for (const drop of fresh) {
        seen.add(todayDropKey(drop, todayKey));
        printDrop(drop);
        await notify(drop);
      }

      if (fresh.length > 0) await writeSeen(stateFile, seen);
    } catch (error) {
      console.error(`[${new Date().toISOString()}] ${error.message}`);
    }

    await sleep(options.interval * 1000);
  }
}

async function sendDailyDigest(drops, todayKey, timeZone) {
  if (getAlertTargets().length === 0) {
    console.log(`No Telegram target configured for ${todayKey} digest.`);
    return;
  }

  if (drops.length === 0) {
    console.log(`No mints starting on ${todayKey} (${timeZone}).`);
    return;
  }

  console.log(`Sending ${drops.length} mint(s) starting on ${todayKey} (${timeZone}).`);
  for (const drop of drops) {
    await notify(drop);
  }
}

function startsOnDate(drop, dateKey, timeZone) {
  return (drop.startTimes?.length ? drop.startTimes : [drop.startTime])
    .filter(Boolean)
    .some((startTime) => getDateKey(new Date(startTime), timeZone) === dateKey);
}

function todayDropKey(drop, dateKey) {
  return `${dateKey}:${drop.link}:${drop.startTime ?? drop.status}`;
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

function getHour(date, timeZone) {
  return Number(
    new Intl.DateTimeFormat("en-US", {
      hour: "2-digit",
      hour12: false,
      timeZone
    }).format(date)
  );
}

function part(parts, type) {
  return parts.find((item) => item.type === type)?.value;
}

function printDrop(drop) {
  const details = [
    drop.startTime ? `starts=${drop.startTime}` : null,
    drop.price ? `price=${drop.price}` : null,
    drop.totalItems ? `supply=${drop.totalItems}` : null,
    drop.minted ? `minted=${drop.minted}` : null
  ].filter(Boolean);

  const suffix = details.length > 0 ? ` (${details.join(", ")})` : "";
  console.log(`[${drop.status}] ${drop.name} | ${drop.network}${suffix}`);
  console.log(drop.link);
}

async function readSeen(stateFile) {
  try {
    const raw = await readFile(stateFile, "utf8");
    const data = JSON.parse(raw);
    return new Set(Array.isArray(data.seen) ? data.seen : []);
  } catch (error) {
    if (error.code === "ENOENT") return new Set();
    throw error;
  }
}

async function writeSeen(stateFile, seen) {
  await mkdir(dirname(stateFile), { recursive: true });
  await writeFile(
    stateFile,
    JSON.stringify({ updatedAt: new Date().toISOString(), seen: [...seen].sort() }, null, 2)
  );
}

function parseArgs(args) {
  const options = {
    all: false,
    daily: false,
    dailyStateFile: process.env.DAILY_STATE_FILE ?? DEFAULT_DAILY_STATE_FILE,
    digestHour: Number(process.env.DAILY_DIGEST_HOUR ?? 8),
    help: false,
    interval: Number(process.env.POLL_INTERVAL_SECONDS ?? 60),
    json: false,
    notify: false,
    once: false,
    pages: Number(process.env.OPENSEA_PAGES ?? 1),
    stateFile: process.env.STATE_FILE ?? DEFAULT_STATE_FILE,
    telegramBot: false,
    timeZone: process.env.TIME_ZONE ?? "UTC"
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    if (arg === "--all") options.all = true;
    else if (arg === "--daily") options.daily = true;
    else if (arg === "--daily-state-file") options.dailyStateFile = readValue(args, ++index, "--daily-state-file");
    else if (arg === "--digest-hour") options.digestHour = readNumber(args, ++index, "--digest-hour");
    else if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--notify") options.notify = true;
    else if (arg === "--once") options.once = true;
    else if (arg === "--telegram-bot") options.telegramBot = true;
    else if (arg === "--watch") options.once = false;
    else if (arg === "--interval") options.interval = readNumber(args, ++index, "--interval");
    else if (arg === "--pages") options.pages = readNumber(args, ++index, "--pages");
    else if (arg === "--state-file") options.stateFile = readValue(args, ++index, "--state-file");
    else if (arg === "--time-zone") options.timeZone = readValue(args, ++index, "--time-zone");
    else throw new Error(`Unknown argument: ${arg}`);
  }

  if (!Number.isInteger(options.interval) || options.interval < 5) {
    throw new Error("--interval must be an integer of at least 5 seconds");
  }

  if (!Number.isInteger(options.pages) || options.pages < 1 || options.pages > 10) {
    throw new Error("--pages must be an integer from 1 to 10");
  }

  if (!Number.isInteger(options.digestHour) || options.digestHour < 0 || options.digestHour > 23) {
    throw new Error("--digest-hour must be an integer from 0 to 23");
  }

  return options;
}

function readNumber(args, index, flag) {
  return Number(readValue(args, index, flag));
}

function readValue(args, index, flag) {
  const value = args[index];
  if (!value || value.startsWith("--")) throw new Error(`${flag} requires a value`);
  return value;
}

function printHelp() {
  console.log(`Usage: node src/tracker.js [options]

Options:
  --once              Fetch once and print matching drops
  --watch             Poll forever and alert only new drops (default)
  --daily             Send a daily digest and later alerts for mints starting today
  --interval seconds  Poll interval for watch mode, default 60
  --digest-hour hour  Daily digest hour from 0 to 23, default 8
  --pages n           Number of OpenSea pages to scan, default 1
  --time-zone zone    IANA time zone for "today", default UTC
  --all               Include listed/non-mint cards too
  --json              Print JSON in --once mode
  --notify            Send --once results to configured alert targets
  --telegram-bot      Listen for Telegram commands: /current, /upcoming, /all, /status
  --state-file path   Seen-state file, default data/seen.json
  --help              Show this help
`);
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}
