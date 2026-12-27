import { NextRequest, NextResponse } from "next/server";

export const maxDuration = 60;

const SITES: Record<string, string> = {
  moviesda: "https://moviesda38.com",
  isaidub: "https://isaidubmovies.com",
  animesalt: "https://animesalt.cx",
};

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml",
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Fetch HTML with up to 3 attempts.
 * Attempt 0: Next data cache (revalidate 600). Attempts 1-2: no-store.
 * Rejects non-2xx responses and bodies shorter than 200 chars.
 * Backoff between attempts: 350 * (attempt + 1) ms.
 */
async function fetchHtml(url: string, referer?: string): Promise<string> {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { ...HEADERS, ...(referer ? { Referer: referer } : {}) },
        ...(attempt > 0
          ? { cache: "no-store" as const }
          : { next: { revalidate: 600 } }),
        redirect: "follow",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const html = await res.text();
      if (!html || html.length < 200) throw new Error(`short body (${html.length})`);
      return html;
    } catch (err) {
      lastErr = err;
      if (attempt < 2) await sleep(350 * (attempt + 1));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

function extractHrefLinks(
  html: string,
  pattern: RegExp
): { name: string; url: string }[] {
  const links: { name: string; url: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(html)) !== null) {
    const url = m[1];
    const name = (m[2] || "").replace(/<[^>]+>/g, "").trim();
    if (url && name && !links.find((l) => l.url === url)) {
      links.push({ name, url });
    }
  }
  return links;
}

function dedupe(links: { name: string; url: string }[]): { name: string; url: string }[] {
  return links.filter((l, i, self) => i === self.findIndex((x) => x.url === l.url));
}

/** Wrap onestream-style page URLs in the stream-resolve API. */
function wrapWatchLinks(links: { name: string; url: string }[]): { name: string; url: string }[] {
  return links.map((l) =>
    /onestream\./i.test(l.url)
      ? { name: l.name, url: `/api/stream-resolve?url=${encodeURIComponent(l.url)}` }
      : l
  );
}

/** Markup that only exists on the FINAL chain page (real download/watch targets). */
const FINAL_HREF_RE =
  /href="(?:https?:\/\/)?(?:download\.fastbytes\.xyz\/download\.php|download\.isaidub\.dad\/download\.php|play\.onestream\.today|dub\.onestream\.today|(?:cdn|s\d+)\.[^"]*\.(?:mp4|mkv|m3u8))[^"]*"/i;

/** Find the next intermediate "Download Server" hop on a chain page. */
function findDownloadHop(html: string): string | null {
  const re = /<a[^>]+href="(https?:\/\/[^"#]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const url = m[1].trim();
    const text = m[2].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    if (/\.(?:jpe?g|png|gif|webp|css|js|ico|svg)(?:\?|$)/i.test(url)) continue;
    if (/telegram|facebook|twitter|whatsapp|instagram|youtube|google|cloudflare/i.test(url)) continue;
    if (!/^download/i.test(text)) continue;
    if (FINAL_HREF_RE.test(`href="${url}"`)) continue;
    return url;
  }
  return null;
}

/**
 * Follow a download chain through intermediate "Download Server" hops until
 * the page exposes the final links. Handles both legacy hops
 * (download.moviespage.xyz, dubpage.xyz, dubmv.xyz) and newer ones
 * (view.kollyview.xyz/open/file/…), max 5 hops.
 */
async function followChain(startFullUrl: string, siteBase: string): Promise<string> {
  let url = startFullUrl;
  let referer = siteBase;
  let html = await fetchHtml(url, referer);
  const seen = new Set<string>([url]);

  for (let hop = 0; hop < 5; hop++) {
    if (FINAL_HREF_RE.test(html)) break;
    const next = findDownloadHop(html);
    if (!next || seen.has(next)) break;
    console.log(`chain hop ${hop + 1}: ${next}`);
    seen.add(next);
    referer = url;
    url = next;
    html = await fetchHtml(url, referer);
  }

  return html;
}

/**
 * Moviesda download chain (verified live on moviesda38.com):
 * /download/slug/ → download.moviespage.xyz/download/file/ID
 *   → movies.downloadpage.xyz/download/page/ID
 *   → download.fastbytes.xyz/download.php (Download) + play.onestream.today/stream/page/ID (Watch)
 */
async function resolveMoviesdaChain(
  pageUrl: string,
  siteBase: string
): Promise<{
  serverLinks: { name: string; url: string }[];
  watchLinks: { name: string; url: string }[];
}> {
  const fullUrl = pageUrl.startsWith("http") ? pageUrl : `${siteBase}${pageUrl}`;

  // Follow intermediate hops (download.moviespage.xyz, view.kollyview.xyz, …)
  // until the final page with fastbytes + onestream links is reached.
  const html3 = await followChain(fullUrl, siteBase);

  // Download links: fastbytes download.php, CDN hosts, direct video files
  const dlLinks = dedupe([
    ...extractHrefLinks(
      html3,
      /href="(https?:\/\/(?:download\.fastbytes\.xyz\/[^"]+|cdn\.[^"]+|s\d+\.[^"]+\.(?:mp4|mkv)[^"]*))"[^>]*>([^<]+)/gi
    ),
    ...extractHrefLinks(
      html3,
      /href="(https?:\/\/[^"#]+)"[^>]*>\s*(Download[^<]+)/gi
    ),
  ]);

  // Watch links: onestream play pages and other stream/watch/play hosts
  let watchLinks = dedupe([
    ...extractHrefLinks(
      html3,
      /href="(https?:\/\/(?:play|stream|watch|online|video|dub)\.[^"]*onestream[^"]+|https?:\/\/[^"]*(?:stream|watch|play|online|video)[^"]+)"[^>]*>([^<]*(?:Watch|Stream|Play|Online|Video|Now)[^<]*)/gi
    ),
    ...extractHrefLinks(
      html3,
      /href="(https?:\/\/[^"]*\.(?:mp4|m3u8|webm|mkv)[^"]*)"[^>]*>([^<]*)/gi
    ),
  ]).filter((l) => !l.url.includes("fastbytes"));

  watchLinks = wrapWatchLinks(watchLinks);

  console.log(
    `Moviesda chain: ${dlLinks.length} download, ${watchLinks.length} watch (${pageUrl})`
  );

  if (dlLinks.length === 0 && watchLinks.length === 0) {
    // Fallback: classify every link on the final page
    const allLinks = extractHrefLinks(
      html3,
      /href="(https?:\/\/[^"#]+)"[^>]*>\s*([^<]+)/gi
    );
    const dl = allLinks.filter(
      (l) =>
        /download\.php|fastbytes|cdn\.|dubshare|\.mp4|\.mkv/i.test(l.url) ||
        /^download/i.test(l.name)
    );
    const wl = wrapWatchLinks(
      allLinks.filter(
        (l) =>
          /onestream|stream|watch|play|online/i.test(l.url) ||
          /watch|stream|play|online/i.test(l.name)
      )
    );
    return { serverLinks: dl, watchLinks: wl };
  }

  return { serverLinks: dlLinks, watchLinks };
}

/**
 * Isaidub download chain (verified live on isaidubmovies.com):
 * /download/page/ID/ → dubpage.xyz/download/view/ID
 *   → dubmv.xyz/download/file/ID
 *   → download.isaidub.dad/download.php?url=…dubshare… (Download) + dub.onestream.today/stream/video/ID (Watch)
 */
async function resolveIsaidubChain(
  pageUrl: string,
  siteBase: string
): Promise<{
  serverLinks: { name: string; url: string }[];
  watchLinks: { name: string; url: string }[];
}> {
  const fullUrl = pageUrl.startsWith("http") ? pageUrl : `${siteBase}${pageUrl}`;

  // Follow intermediate hops (dubpage.xyz, dubmv.xyz, …) until the final
  // page with isaidub.dad + dub.onestream links is reached.
  const html3 = await followChain(fullUrl, siteBase);

  // Download links: isaidub.dad download.php, dubshare CDN, direct video files
  const dlLinks = dedupe([
    ...extractHrefLinks(
      html3,
      /href="(https?:\/\/(?:download\.isaidub\.dad\/[^"]+|s\d+\.[^"]*dubshare[^"]*|cdn\.[^"]+|[^"]+\.(?:mp4|mkv)[^"]*))"[^>]*>([^<]+)/gi
    ),
    ...extractHrefLinks(
      html3,
      /href="(https?:\/\/[^"#]+)"[^>]*>\s*(Download[^<]+)/gi
    ),
  ]);

  // Watch links: dub.onestream.today and other stream/watch/play hosts
  let watchLinks = dedupe([
    ...extractHrefLinks(
      html3,
      /href="(https?:\/\/(?:dub|play|stream|watch|online|video)\.[^"]*onestream[^"]+|https?:\/\/[^"]*(?:stream|watch|play|online|video)[^"]+)"[^>]*>([^<]*(?:Watch|Stream|Play|Online|Video|Now)[^<]*)/gi
    ),
    ...extractHrefLinks(
      html3,
      /href="(https?:\/\/[^"]*\.(?:mp4|m3u8|webm|mkv)[^"]*)"[^>]*>([^<]*)/gi
    ),
  ]).filter((l) => !/download\.php|dubshare/i.test(l.url));

  watchLinks = wrapWatchLinks(watchLinks);

  console.log(
    `Isaidub chain: ${dlLinks.length} download, ${watchLinks.length} watch (${pageUrl})`
  );

  if (dlLinks.length === 0 && watchLinks.length === 0) {
    const allLinks = extractHrefLinks(
      html3,
      /href="(https?:\/\/[^"#]+)"[^>]*>\s*([^<]+)/gi
    );
    const dl = allLinks.filter(
      (l) =>
        /download\.php|isaidub\.dad|dubshare|cdn\.|\.mp4|\.mkv/i.test(l.url) ||
        /^download/i.test(l.name)
    );
    const wl = wrapWatchLinks(
      allLinks.filter(
        (l) =>
          /onestream|stream|watch|play|online/i.test(l.url) ||
          /watch|stream|play|online/i.test(l.name)
      )
    );
    return { serverLinks: dl, watchLinks: wl };
  }

  return { serverLinks: dlLinks, watchLinks };
}

type SubLink = { name: string; url: string };

function isDownloadUrl(url: string, site: string): boolean {
  if (site === "moviesda") return /^\/download\//.test(url) || /^https?:\/\/[^/]+\/download\//.test(url);
  if (site === "isaidub") return /^\/download\/page\//.test(url) || /^https?:\/\/[^/]+\/download\/page\//.test(url);
  return false;
}

/**
 * Walk a movie page tree to find download pages automatically.
 * MAX_TREE_DEPTH = 3, BRANCH = 4 children per node, FETCHES = 16 page fetches max.
 * Download pages are then resolved through the site's download chain.
 */
async function resolveTree(
  startUrl: string,
  site: string,
  siteBase: string
): Promise<{
  items: SubLink[];
  serverLinks: SubLink[];
  watchLinks: SubLink[];
}> {
  const MAX_TREE_DEPTH = 3;
  const BRANCH = 4;
  const FETCHES = 16;

  const items: SubLink[] = [];
  const seen = new Set<string>();
  const downloads = new Map<string, string>(); // download url -> context label
  const queue: { url: string; depth: number; context: string }[] = [
    { url: startUrl, depth: 0, context: "" },
  ];
  let fetches = 0;

  while (queue.length > 0 && fetches < FETCHES) {
    const { url, depth, context } = queue.shift()!;
    if (seen.has(url)) continue;
    seen.add(url);
    if (depth > MAX_TREE_DEPTH) continue;

    fetches++;
    const fullUrl = url.startsWith("http") ? url : `${siteBase}${url}`;
    let html: string;
    try {
      html = await fetchHtml(fullUrl, siteBase);
    } catch (err) {
      console.log(`tree fetch failed: ${url} (${err})`);
      continue;
    }

    const sub = extractSubItems(html, url, site);
    if (depth === 0) items.push(...sub);

    for (const it of sub.slice(0, BRANCH)) {
      if (isDownloadUrl(it.url, site)) {
        const label = context ? `${context} — ${it.name}` : it.name;
        if (!downloads.has(it.url)) downloads.set(it.url, label);
      } else if (depth + 1 <= MAX_TREE_DEPTH && !seen.has(it.url)) {
        queue.push({ url: it.url, depth: depth + 1, context: it.name });
      }
    }
  }

  console.log(
    `resolveTree(${startUrl}): ${fetches} fetches, ${downloads.size} download pages`
  );

  // Resolve every download page through the chain (bounded by what we found)
  const serverLinks: SubLink[] = [];
  const watchLinks: SubLink[] = [];
  const chainJobs = [...downloads.entries()].map(async ([dlUrl, label]) => {
    try {
      const resolved =
        site === "moviesda"
          ? await resolveMoviesdaChain(dlUrl, siteBase)
          : await resolveIsaidubChain(dlUrl, siteBase);
      for (const l of resolved.serverLinks) {
        serverLinks.push({ name: `${label} — ${l.name}`, url: l.url });
      }
      for (const l of resolved.watchLinks) {
        watchLinks.push({ name: `${label} — ${l.name}`, url: l.url });
      }
    } catch (e) {
      console.error("chain resolve error", dlUrl, e);
    }
  });
  await Promise.all(chainJobs);

  return {
    items,
    serverLinks: dedupe(serverLinks),
    watchLinks: dedupe(watchLinks),
  };
}

/**
 * Extract sub-navigation items from a movie/anime detail page.
 * Returns quality groups, quality options, or file list items.
 * Strictly filters out A-Z nav links and site navigation.
 */
function extractSubItems(
  html: string,
  pageUrl: string,
  site: string
): { name: string; url: string }[] {
  const items: { name: string; url: string }[] = [];

  // For animesalt, extract anime episode/detail links
  if (site === "animesalt") {
    const cleanHtml = html
      .replace(/<header[\s\S]*?<\/header>/gi, "")
      .replace(/<footer[\s\S]*?<\/footer>/gi, "")
      .replace(/<nav[\s\S]*?<\/nav>/gi, "");

    const episodeRe =
      /<a[^>]+href="([^"]*(?:episode|ep|watch|anime)[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m: RegExpExecArray | null;
    while ((m = episodeRe.exec(cleanHtml)) !== null) {
      const href = m[1];
      const text = m[2].replace(/<[^>]*>/g, "").trim();

      if (!text || text.length < 2) continue;
      if (text.match(/^(home|login|register|search|menu)/i)) continue;
      if (href.includes(".jpg") || href.includes(".png")) continue;

      if (!items.find((i) => i.url === href)) {
        items.push({ name: text, url: href });
      }
    }

    if (items.length === 0) {
      const allLinkRe = /<a[^>]+href="(\/[^"?#]+)"[^>]*>([^<]+)<\/a>/gi;
      while ((m = allLinkRe.exec(cleanHtml)) !== null) {
        const href = m[1];
        const text = m[2].trim();

        if (!text || text.length < 2) continue;
        if (href.match(/(anime|episode|watch)/i)) {
          if (!items.find((i) => i.url === href)) {
            items.push({ name: text, url: href });
          }
        }
      }
    }

    return items;
  }

  // Remove noisy blocks (moviesda/isaidub)
  const cleanHtml = html
    .replace(/<div[^>]*class="[^"]*alpha-list[^"]*"[^>]*>[\s\S]*?<\/div>/gi, "")
    .replace(/<header[\s\S]*?<\/header>/gi, "")
    .replace(/<footer[\s\S]*?<\/footer>/gi, "")
    .replace(/<div[^>]*class="[^"]*Tag[^"]*"[^>]*>[\s\S]*?<\/div>/gi, "");

  // Method 1: .coral class links (file/download item links on moviesda/isaidub)
  const coralRe =
    /<a[^>]+href="(\/[^"?#]+)"[^>]*class="coral"[^>]*>\s*(?:<strong>)?([^<]+)(?:<\/strong>)?\s*<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = coralRe.exec(cleanHtml)) !== null) {
    const href = m[1];
    const text = m[2].trim();
    if (!text || text.length < 2) continue;
    if (!items.find((i) => i.url === href)) items.push({ name: text, url: href });
  }

  if (items.length > 0) return items;

  // Method 2: internal sub-page links
  // Current page: /kumbaari-2024-tamil-movie/
  // Sub-pages: /kumbaari-original-movie/, /kumbaari-720p-hd-movie/, /download/xxx/
  const allLinkRe = /<a[^>]+href="(\/[^"?#]+)"[^>]*>([^<]+)<\/a>/gi;

  const skipTexts = new Set([
    "Home", "Contact Us", "DMCA", "Download Now", "Go to Home",
    "SMS", "Facebook", "Twitter", "Whatsapp", "Telegram Channel",
    "Facebook Fan Page", "Telegram Update Page", "Privacy Policy",
    "Terms of Service", "isaiDub Home", "Moviesda Home",
    "A","B","C","D","E","F","G","H","I","J","K","L","M",
    "N","O","P","Q","R","S","T","U","V","W","X","Y","Z",
  ]);

  // Skip category / collection / letter-index URLs
  const skipUrlRe =
    /^\/(?:tamil-[\w-]+|movie\/tamil-[\w-]+|moviesda-tamil[\w-]*|tamilrockers[\w-]*|latest-updates|home\.php|page\/)[\/?]/;

  while ((m = allLinkRe.exec(cleanHtml)) !== null) {
    const href = m[1];
    const text = m[2].trim();

    if (!text || text.length < 2) continue;
    if (skipTexts.has(text)) continue;
    if (/^\d+$/.test(text) || /^[»«]+$/.test(text)) continue;
    if (skipUrlRe.test(href)) continue;
    if (href === pageUrl || href === "/") continue;
    // Letter-index links like /tamil-movies/a/ or /tamil-atoz-dubbed-movies/a
    if (/^\/[^/]+\/[a-z]\/?$/i.test(href) && !href.startsWith("/movie/")) continue;

    if (!items.find((i) => i.url === href)) {
      items.push({ name: text, url: href });
    }
  }

  return items;
}

export async function GET(req: NextRequest) {
  const urlParam = req.nextUrl.searchParams.get("url") || "";
  const site = req.nextUrl.searchParams.get("site") || "moviesda";
  const siteBase = SITES[site] || SITES.moviesda;

  if (!urlParam)
    return NextResponse.json({ items: [], serverLinks: [], watchLinks: [] });

  try {
    // Direct download trigger pages → resolve chain immediately
    const isMoviesdaDownload =
      site === "moviesda" && /^\/download\//.test(urlParam);
    const isIsaidubDownload =
      site === "isaidub" && /^\/download\/page\//.test(urlParam);

    if (isMoviesdaDownload) {
      const result = await resolveMoviesdaChain(urlParam, siteBase);
      return NextResponse.json({ items: [], ...result });
    }

    if (isIsaidubDownload) {
      const result = await resolveIsaidubChain(urlParam, siteBase);
      return NextResponse.json({ items: [], ...result });
    }

    // Walk the page tree (depth ≤ 3, branch ≤ 4, fetches ≤ 16) and
    // auto-resolve every download page found for watch + download links.
    const fullUrl = urlParam.startsWith("http") ? urlParam : `${siteBase}${urlParam}`;
    const tree = await resolveTree(fullUrl, site, siteBase);

    return NextResponse.json({
      items: tree.items,
      serverLinks: tree.serverLinks,
      watchLinks: tree.watchLinks,
    });
  } catch (err) {
    console.error("Details error:", err);
    return NextResponse.json({ items: [], serverLinks: [], watchLinks: [] });
  }
}
