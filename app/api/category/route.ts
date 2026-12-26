import { NextRequest, NextResponse } from "next/server";

export const maxDuration = 60;

const SITES: Record<string, string> = {
  moviesda: "https://moviesda38.com",
  isaidub: "https://isaidubmovies.com",
  animesalt: "https://animesalt.cx",
};

const SITE_HOSTS: Record<string, string> = {
  moviesda: "moviesda38.com",
  isaidub: "isaidubmovies.com",
  animesalt: "animesalt.cx",
};

const BASE_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,image/apng,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "DNT": "1",
};

function headersFor(site: string): Record<string, string> {
  const base = SITES[site] || SITES.moviesda;
  return {
    ...BASE_HEADERS,
    "Referer": base.endsWith("/") ? base : `${base}/`,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Fetch a page with up to 3 attempts.
 * Attempt 0: Next data cache (revalidate 1800). Attempts 1-2: no-store.
 * Rejects non-2xx responses and bodies shorter than 200 chars.
 * Backoff between attempts: 350 * (attempt + 1) ms.
 */
async function fetchPage(url: string, site: string, opts?: { fresh?: boolean }): Promise<string> {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: headersFor(site),
        ...(opts?.fresh || attempt > 0
          ? { cache: "no-store" as const }
          : { next: { revalidate: 1800 } }),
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

/** Always-fresh fetch (no-store on every attempt). */
function fetchPageFresh(url: string, site: string): Promise<string> {
  return fetchPage(url, site, { fresh: true });
}

/**
 * Fetch many pages with a concurrency window of 6.
 * Returns one entry per URL ("" on failure).
 */
async function fetchPages(urls: string[], site: string): Promise<string[]> {
  const results: string[] = new Array(urls.length).fill("");
  let next = 0;
  const worker = async () => {
    while (next < urls.length) {
      const i = next++;
      try {
        results[i] = await fetchPage(urls[i], site);
      } catch (err) {
        console.log(`fetchPages failed: ${urls[i]} (${err})`);
        results[i] = "";
      }
    }
  };
  const workers = Array.from({ length: Math.min(6, urls.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/** Extract letter links (A-Z) from an A-Z index page */
function extractLetterLinks(html: string): { title: string; url: string }[] {
  const letters: { title: string; url: string }[] = [];

  const re =
    /<a[^>]*href="([^"]*\/[a-z])(?:\/)?[^"]*"[^>]*>(?:<[^>]*>)*([A-Z])(?:<\/[^>]*>)*<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const url = m[1];
    const letter = m[2];
    if (/^[A-Z]$/.test(letter)) {
      const normalized = url.replace(/\/+$/, "");
      if (!letters.find((l) => l.url === normalized)) {
        letters.push({ title: letter, url: normalized });
      }
    }
  }

  if (letters.length === 0) {
    const simpleRe = /<a\s+href="([^"]*\/[a-z]\/?)"[^>]*>[\s\S]*?([A-Z])[\s\S]*?<\/a>/gi;
    let m2: RegExpExecArray | null;
    while ((m2 = simpleRe.exec(html)) !== null) {
      const url = m2[1].replace(/\/+$/, "");
      const letter = m2[2];
      if (/^[A-Z]$/.test(letter) && !letters.find((l) => l.url === url)) {
        letters.push({ title: letter, url });
      }
    }
  }

  console.log(`extractLetterLinks: Found ${letters.length} letters`);
  return letters;
}

const UTILITY_LINK_TEXTS = new Set([
  "next", "prev", "previous", "home", "contact", "contact us", "category",
  "read more", "more", "watch now", "download", "download now", "go to home",
  "dmca", "privacy policy", "terms of service", "telegram channel",
  "telegram update page", "facebook", "twitter", "whatsapp", "sms",
  "facebook fan page", "search", "request a movie", "login", "register",
  "isaidub home", "moviesda home", "a to z", "genres", "collections",
]);

function isUtilityText(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t || t.length < 3) return true;
  if (UTILITY_LINK_TEXTS.has(t)) return true;
  if (/^[a-z]$/i.test(t)) return true;
  if (/^\d+$/.test(t)) return true;
  if (/^[»«]+$/.test(t)) return true;
  return false;
}

/**
 * Does the page contain real movie/anime anchors (i.e. it is NOT a pure A-Z index)?
 * Count > 0 with a utility blocklist and an external-host check.
 */
function hasMovieAnchors(html: string, site: string): boolean {
  const anchorRe = /<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const siteHost = SITE_HOSTS[site] || SITE_HOSTS.moviesda;
  let m: RegExpExecArray | null;

  while ((m = anchorRe.exec(html)) !== null) {
    const href = m[1].trim();
    const text = m[2].replace(/<[^>]*>/g, "").trim();
    if (isUtilityText(text)) continue;
    if (/\.(jpg|jpeg|png|gif|webp|mp4|zip|rar|svg)(\?|$)/i.test(href)) continue;
    if (href.startsWith("http")) {
      try {
        const host = new URL(href).hostname;
        if (!host.endsWith(siteHost)) continue;
      } catch {
        continue;
      }
    } else if (!href.startsWith("/") && !href.startsWith("#")) {
      continue;
    }
    // Skip pure letter / pagination / atoz index links
    if (/atoz/i.test(href)) continue;
    if (/^\/[a-z]\/?(\?|#|$)/i.test(href)) continue;
    if (/[?&](page|get-page)=\d+/i.test(href)) continue;
    if (/\/[a-z]\/\d+\/?$/i.test(href)) continue;

    const looksLikeTitle =
      /\(\d{4}\)/.test(text) ||
      /-\w*(movie|series|collection)\w*(\/|$)/i.test(href) ||
      /\/movie\//i.test(href) ||
      /\/tamil-/i.test(href);
    if (looksLikeTitle) return true;
  }

  return false;
}

/** Pure A-Z index: letter links exist AND there are no movie anchors. */
function isAtoZIndexFor(html: string, site: string): boolean {
  const letters = extractLetterLinks(html);
  if (letters.length === 0) return false;
  return !hasMovieAnchors(html, site);
}

/** Detect total pages from HTML */
function getLastPage(html: string, site: string): number {
  let max = 1;

  if (site === "isaidub") {
    const re1 = /\?get-page=(\d+)/g;
    let m: RegExpExecArray | null;
    while ((m = re1.exec(html)) !== null) {
      const n = parseInt(m[1]);
      if (n > max) max = n;
    }

    const re2 = /(?:Page\s+\d+\s+of\s+|showing\s+\d+\s+of\s+)(\d+)/gi;
    let m2: RegExpExecArray | null;
    while ((m2 = re2.exec(html)) !== null) {
      const n = parseInt(m2[1]);
      if (n > max) max = n;
    }

    const re3 = /href="[^"]*\/([a-zA-Z])\/(\d+)(?:\/|")/gi;
    let m3: RegExpExecArray | null;
    while ((m3 = re3.exec(html)) !== null) {
      const n = parseInt(m3[2]);
      if (n > max) max = n;
    }

    return max;
  }

  const queryRe = /\?page=(\d+)/g;
  let m: RegExpExecArray | null;
  while ((m = queryRe.exec(html)) !== null) {
    const n = parseInt(m[1]);
    if (n > max) max = n;
  }

  const pathRe = /href="[^"]*\/page\/(\d+)(?:\/|")/gi;
  let m2: RegExpExecArray | null;
  while ((m2 = pathRe.exec(html)) !== null) {
    const n = parseInt(m2[1]);
    if (n > max) max = n;
  }

  const letterPathRe = /href="[^"]*\/[a-zA-Z]\/(\d+)(?:\/|")/gi;
  let m3: RegExpExecArray | null;
  while ((m3 = letterPathRe.exec(html)) !== null) {
    const n = parseInt(m3[2]);
    if (n > max) max = n;
  }

  return max;
}

function usesMoviesdaPathPagination(html: string): boolean {
  return (
    /href="[^"]*\/page\/(\d+)(?:\/|")/gi.test(html) ||
    /href="[^"]*\/[a-zA-Z]\/\d+(?:\/|")/gi.test(html)
  );
}

function isMoviesdaLetterPageUrl(url: string): boolean {
  const cleaned = url.split("?")[0].replace(/\/+$/, "");
  return /(?:atoz|tamil-movies)\/[a-zA-Z](?:\/page\/\d+)?$/.test(cleaned);
}

function isIsaidubLetterPageUrl(url: string): boolean {
  const cleaned = url.split("?")[0].replace(/\/+$/, "");
  return /atoz\/[a-zA-Z]$/.test(cleaned);
}

/** Moviesda home promo entry, e.g. "(Tamil 2025 Movies) (தமிழ் ...)" → /tamil-2025-movies-tamil-movie/ */
function isMoviesdaPromo(title: string, href: string): boolean {
  if (/^\/tamil-\d{4}-movies-tamil-movie\//.test(href)) return true;
  if (/\(தமிழ்/.test(title)) return true;
  if (/^\(Tamil \d{4} Movies\)/i.test(title.trim())) return true;
  return false;
}

function isDownloadLikeUrl(href: string): boolean {
  return /^\/download\//.test(href) || /\/download\/page\//.test(href);
}

/**
 * Extract movie/anime links from a page, filtering out nav/alphabet/pagination links.
 * Primary: <li class="movie-list-item"> blocks, then div.f / div.folder wrappers,
 * then a tightened generic fallback.
 */
function extractMoviesFromPage(
  html: string,
  baseUrl: string,
  site: string
): { title: string; url: string }[] {
  const movies: { title: string; url: string }[] = [];
  const push = (title: string, url: string) => {
    const t = title.trim();
    const u = url.trim();
    if (!t || t.length < 2 || !u) return;
    if (isMoviesdaPromo(t, u)) return;
    if (isDownloadLikeUrl(u)) return;
    if (!movies.find((m) => m.url === u)) movies.push({ title: t, url: u });
  };

  // For animesalt, scrape anime cards/links
  if (site === "animesalt") {
    const animeSelectors = [
      /<a[^>]+href="([^"]*(?:anime|watch|episode)[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi,
      /<a[^>]+href="([^"]*\/anime\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,
      /<a[^>]+href="([^"]*\/watch\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,
    ];

    for (const selector of animeSelectors) {
      let match: RegExpExecArray | null;
      while ((match = selector.exec(html)) !== null) {
        const href = match[1].trim();
        const text = match[2].replace(/<[^>]*>/g, "").trim();
        if (!text || text.length < 2) continue;
        if (href.includes(".jpg") || href.includes(".png") || href.includes(".gif")) continue;
        if (text.match(/^(home|login|register|search|menu|genre|type|season)/i)) continue;
        push(text, href);
      }
      if (movies.length > 0) break;
    }

    console.log(`animesalt extractMoviesFromPage: Found ${movies.length} anime`);
    return movies;
  }

  // Primary: <li class="movie-list-item"> blocks
  const liRe =
    /<li[^>]*class="[^"]*movie-list-item[^"]*"[\s\S]*?<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/li>/gi;
  let liMatch: RegExpExecArray | null;
  while ((liMatch = liRe.exec(html)) !== null) {
    push(liMatch[2].replace(/<[^>]*>/g, ""), liMatch[1]);
  }
  if (movies.length > 0) {
    console.log(`extractMoviesFromPage (movie-list-item): ${movies.length}`);
    return movies;
  }

  // Secondary: div.f (moviesda) and div.folder (isaidub) folder rows
  const folderRe =
    /<div[^>]*class=(?:"|')?[^"'>]*(?:\bf\b|folder)[^"'>]*(?:"|')?[^>]*>([\s\S]*?)<\/div>/gi;
  let match: RegExpExecArray | null;
  while ((match = folderRe.exec(html)) !== null) {
    const anchorMatch = /<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(match[1]);
    if (!anchorMatch) continue;
    const href = anchorMatch[1].trim();
    const text = anchorMatch[2].replace(/<[^>]*>/g, "").trim();
    if (site === "moviesda") {
      // Moviesda folder rows link to internal movie/series pages
      if (/^https?:\/\//.test(href) && !href.includes("moviesda38.com")) continue;
      push(text, href);
    } else {
      if (href.includes("/movie/") || href.startsWith("/")) push(text, href);
    }
  }
  if (movies.length > 0) {
    console.log(`extractMoviesFromPage (folder): ${movies.length}`);
    return movies;
  }

  // Fallback: generic anchor scan with a tightened filter
  const cleanHtml = html
    .replace(/<header[\s\S]*?<\/header>/gi, "")
    .replace(/<nav[\s\S]*?<\/nav>/gi, "")
    .replace(/<footer[\s\S]*?<\/footer>/gi, "");

  const linkRegex = /<a[^>]+href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m2: RegExpExecArray | null;
  while ((m2 = linkRegex.exec(cleanHtml)) !== null) {
    const href = m2[1].trim();
    const text = m2[2].replace(/<[^>]*>/g, "").trim();
    if (isUtilityText(text)) continue;
    if (!href || href === "/" || href === "#") continue;
    if (href.includes("?")) continue;
    if (/facebook\.com|twitter\.com|telegram|instagram\.com|youtube\.com/i.test(href)) continue;
    if (/\.(jpg|jpeg|png|gif|webp|mp4|zip|rar)(\?|$)/i.test(href)) continue;

    const hasYear = /\(\d{4}\)/.test(text);
    const urlLower = href.toLowerCase();
    const isMovieUrl =
      urlLower.includes("/movie/") ||
      /-\w*(movie|series)(?:\/|$)/.test(urlLower) ||
      /\/tamil-/.test(urlLower);

    const siteHost = SITE_HOSTS[site] || SITE_HOSTS.moviesda;
    let isInternal = href.startsWith("/");
    if (href.startsWith("http")) {
      try {
        isInternal = new URL(href).hostname.endsWith(siteHost);
      } catch {
        isInternal = false;
      }
    }

    if (!isInternal) continue;
    if (/\/[a-z]\/?(\?|#|$)/i.test(href)) continue;
    if (/atoz/i.test(href)) continue;
    // Skip category/collection index pages (plural "-movies/", collections, etc.)
    if (/[-]movies\/$/i.test(href)) continue;
    if (/(collection|collections|genres|yearly|request|updates)\/$/i.test(href)) continue;
    if (/^\/tamil-[^/]*\/$/i.test(href)) continue;

    if (site === "moviesda") {
      if (isMovieUrl || hasYear) push(text, href);
    } else if (site === "animesalt") {
      if (isMovieUrl || /anime|episode|watch/i.test(urlLower)) push(text, href);
    } else {
      if (isMovieUrl || hasYear) push(text, href);
    }
  }

  if (movies.length > 0) {
    console.log(`extractMoviesFromPage (fallback): ${movies.length}`);
  }
  return movies;
}

function buildPageUrl(
  p: number,
  fullUrl: string,
  site: string,
  pageMode: string,
  isMoviesdaLetterPage: boolean,
  isIsaidubLetterPage: boolean,
  isAnimesaltPage: boolean
): string {
  const basePageUrl = fullUrl.replace(/\/$/, "");
  if (isIsaidubLetterPage) return `${basePageUrl}/${p}`;
  if (isMoviesdaLetterPage || isAnimesaltPage) {
    const sep = fullUrl.includes("?") ? "&" : "?";
    return `${fullUrl}${sep}page=${p}`;
  }
  if (site === "moviesda" && pageMode === "path") return `${basePageUrl}/page/${p}/`;
  const sep = fullUrl.includes("?") ? "&" : "?";
  return `${fullUrl}${sep}${site === "isaidub" ? "get-page" : "page"}=${p}`;
}

export async function GET(req: NextRequest) {
  const url = req.nextUrl.searchParams.get("url") || "";
  const site = req.nextUrl.searchParams.get("site") || "moviesda";
  const siteBase = SITES[site] || SITES.moviesda;

  if (!url) return NextResponse.json([]);

  try {
    let fullUrl = url.startsWith("http") ? url : `${siteBase}${url}`;
    if (site === "isaidub" && isIsaidubLetterPageUrl(url)) {
      fullUrl = fullUrl.replace(/\/+$/, "");
    }

    // Fetch first page (3-attempt retry)
    const firstHtml = await fetchPage(fullUrl, site);

    // Pure A-Z index page → return letters
    if (isAtoZIndexFor(firstHtml, site)) {
      console.log("Detected A-Z index page");
      return NextResponse.json(extractLetterLinks(firstHtml));
    }

    // Extract movies from first page
    let allMovies = extractMoviesFromPage(firstHtml, fullUrl, site);
    console.log(`First page: ${allMovies.length} movies`);

    // Pagination info
    const lastPage = getLastPage(firstHtml, site);
    const isMoviesdaLetterPage = site === "moviesda" && isMoviesdaLetterPageUrl(url);
    const isAnimesaltPage = site === "animesalt";
    const pageMode =
      site === "moviesda" ? (usesMoviesdaPathPagination(firstHtml) ? "path" : "query") : "query";
    const maxPages =
      site === "isaidub"
        ? Math.min(lastPage, 50)
        : site === "animesalt"
          ? Math.min(lastPage, 20)
          : Math.min(lastPage, 30);
    console.log(`URL: ${fullUrl}`);
    console.log(`Last page detected: ${lastPage}, page mode: ${pageMode}`);

    if (maxPages > 1) {
      // Collect all page URLs up front
      const isIsaidubLetterPage = site === "isaidub" && isIsaidubLetterPageUrl(url);
      const pageUrls: { p: number; url: string }[] = [];
      for (let p = 2; p <= maxPages; p++) {
        pageUrls.push({
          p,
          url: buildPageUrl(p, fullUrl, site, pageMode, isMoviesdaLetterPage, isIsaidubLetterPage, isAnimesaltPage),
        });
      }
      console.log(`Fetching pages 2-${maxPages} (window 6)...`);

      const htmls = await fetchPages(pageUrls.map((x) => x.url), site);

      for (let i = 0; i < htmls.length; i++) {
        let html = htmls[i];
        let more = html ? extractMoviesFromPage(html, pageUrls[i].url, site) : [];

        // Zero-parse on a page we successfully fetched → retry fresh once
        if (html && more.length === 0) {
          console.log(`Page ${pageUrls[i].p}: 0 parsed, retrying fresh...`);
          try {
            html = await fetchPageFresh(pageUrls[i].url, site);
            more = extractMoviesFromPage(html, pageUrls[i].url, site);
          } catch {
            more = [];
          }
        }

        console.log(`Page ${pageUrls[i].p}: ${more.length} movies`);
        for (const mv of more) {
          if (!allMovies.find((m) => m.url === mv.url)) allMovies.push(mv);
        }
      }
    }

    // Post-filter promos (defensive; also applied inside push)
    allMovies = allMovies.filter((m) => !isMoviesdaPromo(m.title, m.url));

    console.log(`Final total: ${allMovies.length} movies`);
    return NextResponse.json(allMovies);
  } catch (err) {
    console.error("Category error:", err);
    return NextResponse.json([]);
  }
}
