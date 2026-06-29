const BASE_URL = "https://opensea.io";
const DROPS_URL = `${BASE_URL}/drops/upcoming`;

export async function fetchDrops({ pages = 1, includeAll = false, resolveUnknownNetworks = true } = {}) {
  const allDrops = [];

  for (let page = 1; page <= pages; page += 1) {
    const url = page === 1 ? DROPS_URL : `${DROPS_URL}?page=${page}`;
    const html = await fetchHtml(url);
    allDrops.push(...parseDrops(html, { includeAll, sourceUrl: url }));
  }

  const drops = dedupeDrops(allDrops);
  if (resolveUnknownNetworks) await resolveNetworks(drops);
  return drops;
}

async function fetchHtml(url) {
  const response = await fetch(url, {
    headers: {
      "accept": "text/html,application/xhtml+xml",
      "accept-language": "en-US,en;q=0.9",
      "user-agent": "Mozilla/5.0 mint-tracker/0.1 (+https://opensea.io/drops/upcoming)"
    }
  });

  if (!response.ok) {
    throw new Error(`OpenSea returned HTTP ${response.status} for ${url}`);
  }

  return response.text();
}

export function parseDrops(html, { includeAll = false, sourceUrl = DROPS_URL } = {}) {
  const drops = [];
  const metadataBySlug = extractDropMetadata(html);
  const cardPattern = /<a\b[^>]*href="(\/collection\/[^"]+?\/overview)"[^>]*>([\s\S]*?)(?=<\/a>)/g;
  let match;

  while ((match = cardPattern.exec(html)) !== null) {
    const [, collectionPath, cardHtml] = match;
    const name = extractTitle(cardHtml);
    if (!name) continue;

    const status = extractStatus(cardHtml);
    if (!includeAll && status === "listed") continue;

    const link = `${BASE_URL}${decodeEntities(collectionPath)}`;
    const slug = collectionPath.split("/")[2];
    const metadata = metadataBySlug.get(slug) ?? {};
    const network = extractNetwork(cardHtml);
    const price = extractStat(cardHtml, "Mint price");
    const totalItems = extractStat(cardHtml, "Total items");
    const minted = extractMinted(cardHtml);
    const startTime = metadata.startTime ?? null;
    const startTimes = metadata.startTimes ?? [];

    drops.push({
      id: `${collectionPath}:${status}:${startTime ?? "unknown"}`,
      name,
      network: metadata.network ?? network,
      status,
      price: metadata.price ?? price,
      totalItems: metadata.totalItems ?? totalItems,
      minted,
      startTime,
      startTimes,
      link,
      sourceUrl,
      discoveredAt: new Date().toISOString()
    });
  }

  return dedupeDrops(drops);
}

function extractDropMetadata(html) {
  const metadataBySlug = new Map();
  const transportPattern = /\(window\[Symbol\.for\("urql_transport"\)\] \?\?= \[\]\)\.push\((\{[\s\S]*?\})\)<\/script>/g;
  let match;

  while ((match = transportPattern.exec(html)) !== null) {
    let payload;
    try {
      payload = JSON.parse(match[1]);
    } catch {
      continue;
    }

    for (const entry of Object.values(payload.rehydrate ?? {})) {
      const items = entry?.data?.dropCalendar?.items ?? entry?.data?.dropCalendarConnection?.items ?? [];
      for (const item of items) {
        const collection = item?.collection;
        if (!collection?.slug) continue;

        const startTimes = extractStartTimes(item);
        const activeStartTime = item?.activeDropStage?.startTime ?? null;
        const startTime = activeStartTime ?? findNextStartTime(startTimes) ?? startTimes.at(-1) ?? null;
        const price = extractPrice(item);

        const existing = metadataBySlug.get(collection.slug) ?? {};
        const mergedStartTimes = [...new Set([...(existing.startTimes ?? []), ...startTimes])].sort();

        metadataBySlug.set(collection.slug, {
          network: existing.network ?? collection.chain?.name ?? normalizeNetwork(collection.chain?.identifier ?? item.identifier?.chain?.identifier),
          price: existing.price ?? price,
          totalItems: existing.totalItems ?? formatSupply(collection.drop?.maxSupply ?? item.drop?.maxSupply),
          startTime: existing.startTime ?? startTime,
          startTimes: mergedStartTimes
        });
      }
    }
  }

  return metadataBySlug;
}

function extractStartTimes(item) {
  const values = [
    ...(item.stages ?? []).map((stage) => stage?.startTime),
    ...(item.drop?.stages ?? []).map((stage) => stage?.startTime),
    ...(item.collection?.drop?.stages ?? []).map((stage) => stage?.startTime)
  ];

  return [...new Set(values.filter(Boolean))].sort();
}

function findNextStartTime(startTimes) {
  const now = Date.now();
  return startTimes.find((startTime) => Date.parse(startTime) >= now) ?? null;
}

function extractPrice(item) {
  const price =
    item.activeDropStage?.price?.token ??
    item.stages?.find((stage) => stage?.price?.token)?.price?.token ??
    item.drop?.stages?.find((stage) => stage?.price?.token)?.price?.token ??
    item.collection?.drop?.stages?.find((stage) => stage?.price?.token)?.price?.token;
  if (!price) return null;

  const unit = Number(price.unit ?? 0);
  const symbol = price.symbol ?? "";
  if (unit === 0) return symbol ? `free ${symbol}` : "free";
  return `${price.unit} ${symbol}`.trim();
}

function formatSupply(value) {
  if (value === null || value === undefined) return null;
  if (Number(value) >= 100000000) return "Open edition";
  return Intl.NumberFormat("en-US").format(Number(value));
}

function extractTitle(cardHtml) {
  const itemTitle = /data-id="ItemTitle"[^>]*>([\s\S]*?)<\/span>/.exec(cardHtml);
  if (itemTitle) return cleanText(itemTitle[1]);

  const ariaLabel = /aria-label="([^"]+)"/.exec(cardHtml);
  return ariaLabel ? cleanText(ariaLabel[1]) : null;
}

function extractStatus(cardHtml) {
  if (/Minting now/i.test(cardHtml) || /Items minted/i.test(cardHtml)) return "minting";
  if (/Mint starts in/i.test(cardHtml)) return "upcoming";
  return "listed";
}

function extractNetwork(cardHtml) {
  const itemNetwork = /href="\/item\/([^/"?#]+)/.exec(cardHtml);
  if (itemNetwork) return normalizeNetwork(itemNetwork[1]);

  const imageNetwork = /seadn\.io\/([^/"?#]+)\/0x[a-fA-F0-9]{40}/.exec(cardHtml);
  if (imageNetwork) return normalizeNetwork(imageNetwork[1]);

  const chainObject = /chain":\{"identifier":"([^"]+)"/.exec(cardHtml);
  if (chainObject) return normalizeNetwork(chainObject[1]);

  const chainIdentifier = /chainIdentifier":"([^"]+)"/.exec(cardHtml);
  if (chainIdentifier) return normalizeNetwork(chainIdentifier[1]);

  return "unknown";
}

async function resolveNetworks(drops) {
  const unknownDrops = drops.filter((drop) => drop.network === "unknown");
  const lookups = unknownDrops.map(async (drop) => {
    try {
      const html = await fetchHtml(drop.link);
      drop.network = extractNetwork(html);
    } catch (error) {
      drop.networkError = error.message;
    }
  });

  await Promise.all(lookups);
}

function normalizeNetwork(value) {
  const known = {
    arbitrum: "Arbitrum",
    avalanche: "Avalanche",
    base: "Base",
    blast: "Blast",
    bsc: "BNB Chain",
    ethereum: "Ethereum",
    klaytn: "Klaytn",
    matic: "Polygon",
    optimism: "Optimism",
    polygon: "Polygon",
    solana: "Solana",
    zora: "Zora"
  };

  const key = String(value).toLowerCase();
  return known[key] ?? key.replace(/(^|-)([a-z])/g, (_, dash, char) => `${dash ? " " : ""}${char.toUpperCase()}`);
}

function extractStat(cardHtml, label) {
  const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const statPattern = new RegExp(`${escapedLabel}[\\s\\S]{0,900}?<span[^>]*class="[^"]*font-mono[^"]*"[^>]*>([\\s\\S]*?)<\\/span>`, "i");
  const match = statPattern.exec(cardHtml);
  return match ? cleanText(match[1]) : null;
}

function extractMinted(cardHtml) {
  const match = /Items minted[\s\S]{0,1200}?<\/number-flow-react><\/span>\s*([^<]+)<\/span>/.exec(cardHtml);
  if (!match) return null;
  return cleanText(match[1]).replace(/^\//, "").trim() || null;
}

function dedupeDrops(drops) {
  const seen = new Set();
  const unique = [];

  for (const drop of drops) {
    if (seen.has(drop.id)) continue;
    seen.add(drop.id);
    unique.push(drop);
  }

  return unique;
}

function cleanText(value) {
  return decodeEntities(stripTags(value))
    .replace(/\s+/g, " ")
    .trim();
}

function stripTags(value) {
  return String(value).replace(/<[^>]+>/g, "");
}

function decodeEntities(value) {
  return String(value)
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\u00a0/g, " ");
}
