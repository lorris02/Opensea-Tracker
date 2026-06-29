export async function notify(drop) {
  const jobs = [];

  if (process.env.DISCORD_WEBHOOK_URL) {
    jobs.push(sendDiscord(process.env.DISCORD_WEBHOOK_URL, drop));
  }

  if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID) {
    jobs.push(sendTelegram(process.env.TELEGRAM_BOT_TOKEN, process.env.TELEGRAM_CHAT_ID, drop));
  }

  if (process.env.WEBHOOK_URL) {
    jobs.push(sendJsonWebhook(process.env.WEBHOOK_URL, drop));
  }

  await Promise.all(jobs);
}

export function getAlertTargets() {
  const targets = [];

  if (process.env.DISCORD_WEBHOOK_URL) targets.push("Discord");
  if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID) targets.push("Telegram");
  if (process.env.WEBHOOK_URL) targets.push("JSON webhook");

  return targets;
}

async function sendDiscord(url, drop) {
  await postJson(url, {
    content: formatMessage(drop)
  });
}

async function sendTelegram(token, chatId, drop) {
  await sendTelegramMessage(chatId, formatMessage(drop));
}

export async function sendTelegramMessage(chatId, text) {
  if (!process.env.TELEGRAM_BOT_TOKEN) {
    throw new Error("TELEGRAM_BOT_TOKEN is not configured");
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  await postJson(url, {
    chat_id: chatId,
    text,
    disable_web_page_preview: false
  });
}

async function sendJsonWebhook(url, drop) {
  await postJson(url, drop);
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": "mint-tracker/0.1"
    },
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    throw new Error(`Webhook returned HTTP ${response.status}`);
  }
}

function formatMessage(drop) {
  const parts = [
    `OpenSea mint: ${drop.name}`,
    `Network: ${drop.network}`,
    `Status: ${drop.status}`,
    drop.startTime ? `Starts: ${drop.startTime}` : null,
    drop.price ? `Price: ${drop.price}` : null,
    drop.totalItems ? `Supply: ${drop.totalItems}` : null,
    drop.link
  ];

  return parts.filter(Boolean).join("\n");
}
