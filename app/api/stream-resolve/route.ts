import { NextRequest, NextResponse } from "next/server";

export const maxDuration = 30;

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

/** Referer by host: give each upstream family the referer it expects. */
function refererFor(url: string): string {
  try {
    const host = new URL(url).hostname;
    if (host.includes("onestream")) return "https://dubmv.xyz/";
    if (host.includes("dubshare")) return "https://isaidubmovies.com/";
    if (host.includes("isaidub")) return "https://isaidubmovies.com/";
    if (host.includes("moviespage") || host.includes("downloadpage") || host.includes("fastbytes"))
      return "https://moviesda38.com/";
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function looksLikeVideo(contentType: string, finalUrl: string): boolean {
  return (
    contentType.includes("video/") ||
    contentType.includes("octet-stream") ||
    /\.mp4|\.m3u8|\.webm|\.mkv(\?|$)/i.test(finalUrl)
  );
}

/**
 * Follow a stream page URL to an actual video URL.
 * 1) HEAD with redirects followed.
 * 2) If that does not reveal a video, retry with a 2-byte ranged GET.
 */
async function followToVideo(url: string): Promise<string | null> {
  const headers = {
    "User-Agent": UA,
    "Referer": refererFor(url),
    "Accept": "*/*",
  };

  // Attempt 1: HEAD
  try {
    const head = await fetch(url, {
      method: "HEAD",
      headers,
      redirect: "follow",
    });
    const contentType = head.headers.get("content-type") || "";
    const finalUrl = head.url || url;
    console.log("HEAD", head.status, contentType, finalUrl);
    if (head.ok && looksLikeVideo(contentType, finalUrl)) return finalUrl;
  } catch (err) {
    console.log("HEAD failed:", err);
  }

  // Attempt 2: 2-byte ranged GET (some servers reject HEAD)
  try {
    const ranged = await fetch(url, {
      method: "GET",
      headers: { ...headers, Range: "bytes=0-1" },
      redirect: "follow",
    });
    const contentType = ranged.headers.get("content-type") || "";
    const finalUrl = ranged.url || url;
    // Drain the tiny body so the socket can be reused/closed
    await ranged.arrayBuffer().catch(() => undefined);
    console.log("RANGED GET", ranged.status, contentType, finalUrl);
    if (
      (ranged.ok || ranged.status === 206) &&
      looksLikeVideo(contentType, finalUrl)
    ) {
      return finalUrl;
    }
    // Not a video — if we landed on an HTML page, keep the final URL for parsing
    if (contentType.includes("text/html")) return null;
    return null;
  } catch (err) {
    console.log("Ranged GET failed:", err);
    return null;
  }
}

/** Extract a video URL from an HTML stream page. */
function parseVideoFromHtml(html: string): string | null {
  // Player <source>/<video> tags first: the delivery endpoint (e.g. fastbytes/
  // isaidub download.php?…&stream=1) often redirects to the real CDN file and
  // has no .mp4 extension itself, so accept any http(s) src here.
  const tagPatterns = [
    /<source[^>]+src=["']([^"']+)["']/gi,
    /<video[^>]+src=["']([^"']+)["']/gi,
  ];
  for (const pattern of tagPatterns) {
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(html)) !== null) {
      const u = m[1];
      if (!/^https?:\/\//i.test(u)) continue;
      if (/\.(css|js|png|jpe?g|gif|svg|webp|woff2?|ttf)(\?|$)/i.test(u)) continue;
      if (/google|gstatic|font|acscdn|cloudflareinsights|googletagmanager/i.test(u)) continue;
      return u;
    }
  }

  // Stream delivery endpoints (…?…&stream=1)
  const streamParamRe = /["'](https?:\/\/[^"']*[?&]stream=1[^"']*)["']/gi;
  let sm: RegExpExecArray | null;
  while ((sm = streamParamRe.exec(html)) !== null) {
    if (sm[1]) return sm[1];
  }

  const videoPatterns = [
    /source\s+src=["']([^"']+)["']/gi,
    /video[^>]+src=["']([^"']+)["']/gi,
    /["']([^"']*\.(?:mp4|m3u8|webm|mkv|avi|mov)[^"']*)["']/gi,
    /file:\s*["']([^"']+)["']/gi,
    /url:\s*["']([^"']+)["']/gi,
    /src:\s*["']([^"']+)["']/gi,
    /data-src=["']([^"']+)["']/gi,
    /data-url=["']([^"']+)["']/gi,
    /atob\(["']([^"']+)["']\)/gi,
  ];

  for (const pattern of videoPatterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(html)) !== null) {
      const url = match[1];
      if (
        url &&
        (url.includes(".mp4") ||
          url.includes(".m3u8") ||
          url.includes(".webm") ||
          url.includes(".mkv") ||
          url.includes(".avi") ||
          url.includes(".mov") ||
          /download\.php/i.test(url))
      ) {
        return url;
      }
    }
  }

  // iframe / embed sources
  const iframePatterns = [
    /iframe[^>]+src="([^"]+)"/gi,
    /embed[^>]+src="([^"]+)"/gi,
  ];
  for (const pattern of iframePatterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(html)) !== null) {
      const url = match[1];
      if (url && !url.includes("ads") && !url.includes("popup")) return url;
    }
  }

  // JS variable assignments
  const jsPatterns = [
    /var\s+(videoUrl|video_src|source|src|url)\s*=\s*["']([^"']+)["']/gi,
    /const\s+(videoUrl|video_src|source|src|url)\s*=\s*["']([^"']+)["']/gi,
    /let\s+(videoUrl|video_src|source|src|url)\s*=\s*["']([^"']+)["']/gi,
    /videoUrl\s*:\s*["']([^"']+)["']/gi,
    /video_src\s*:\s*["']([^"']+)["']/gi,
    /source\s*:\s*["']([^"']+)["']/gi,
    /src\s*:\s*["']([^"']+)["']/gi,
    /url\s*:\s*["']([^"']+)["']/gi,
    /playVideo\(["']([^"']+)["']\)/gi,
    /loadVideo\(["']([^"']+)["']\)/gi,
    /setSrc\(["']([^"']+)["']\)/gi,
    /["'](src|source|url|file)["']\s*:\s*["']([^"']+)["']/gi,
  ];
  for (const pattern of jsPatterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(html)) !== null) {
      const url = match[2] || match[1];
      if (
        url &&
        (url.includes(".mp4") ||
          url.includes(".m3u8") ||
          url.includes(".webm") ||
          url.includes(".mkv") ||
          url.includes(".avi") ||
          url.includes(".mov"))
      ) {
        return url;
      }
    }
  }

  // Scripts that inline a video URL
  const scriptPatterns = [
    /<script[^>]*src=["']([^"']+)["'][^>]*>/gi,
    /<script[^>]*>([^<]+)<\/script>/gi,
  ];
  for (const pattern of scriptPatterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(html)) !== null) {
      const scriptContent = match[1] || match[2];
      if (scriptContent && scriptContent.includes("http")) {
        const inner = /["'](https?:\/\/[^"']*\.(?:mp4|m3u8|webm|mkv|avi|mov)[^"']*)["']/gi;
        let im: RegExpExecArray | null;
        while ((im = inner.exec(scriptContent)) !== null) {
          if (im[1]) return im[1];
        }
      }
    }
  }

  // Meta refresh
  const metaRefresh = html.match(
    /<meta[^>]*http-equiv=["']refresh["'][^>]*content=["'][^;]*;url=([^"']+)["']/i
  );
  if (metaRefresh && metaRefresh[1]) return metaRefresh[1];

  return null;
}

/** Decide what to return once we have followed/parsed as far as we can. */
function finalizeUrl(candidate: string, originalUrl: string): string {
  // A direct video URL → use as-is
  if (/\.(mp4|m3u8|webm|mkv)(\?|$)/i.test(candidate)) return candidate;
  // An HTML page we could not crack → return the original page URL as fallback
  // (the player/proxy may still handle it)
  if (candidate === originalUrl) return originalUrl;
  return candidate;
}

async function resolveVideoUrl(streamPageUrl: string): Promise<string | null> {
  try {
    console.log("Resolving stream page:", streamPageUrl);

    // Step 1: follow redirects to a direct video URL (HEAD, then ranged GET)
    const followed = await followToVideo(streamPageUrl);
    if (followed) {
      console.log("Resolved via followToVideo:", followed);
      return finalizeUrl(followed, streamPageUrl);
    }

    // Step 2: fetch the HTML stream page and parse it
    const response = await fetch(streamPageUrl, {
      headers: {
        "User-Agent": UA,
        "Referer": refererFor(streamPageUrl),
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.5",
        "Accept-Encoding": "gzip, deflate, br",
        "Connection": "keep-alive",
        "Upgrade-Insecure-Requests": "1",
      },
      redirect: "follow",
    });

    if (!response.ok) {
      throw new Error(`Failed to fetch stream page: ${response.status}`);
    }

    const html = await response.text();
    console.log("Stream page HTML length:", html.length);

    const parsed = parseVideoFromHtml(html);
    if (parsed) {
      console.log("Parsed video URL:", parsed);
      if (/\.(mp4|m3u8|webm|mkv)(\?|$)/i.test(parsed)) {
        return finalizeUrl(parsed, streamPageUrl);
      }
      // Delivery endpoint (e.g. download.php?…&stream=1) → follow to the
      // actual CDN media file when possible
      const followedDirect = await followToVideo(parsed);
      if (followedDirect) {
        console.log("Parsed candidate followed to:", followedDirect);
        return finalizeUrl(followedDirect, streamPageUrl);
      }
      return finalizeUrl(parsed, streamPageUrl);
    }

    // Nothing found — hand back the original URL as a last resort
    console.log("No video URL found, returning original URL");
    return streamPageUrl;
  } catch (error) {
    console.error("Error resolving video URL:", error);
    return null;
  }
}

export async function GET(req: NextRequest) {
  const streamUrl = req.nextUrl.searchParams.get("url");

  if (!streamUrl) {
    return NextResponse.json({ error: "Stream URL parameter is required" }, { status: 400 });
  }

  try {
    const videoUrl = await resolveVideoUrl(streamUrl);

    if (!videoUrl) {
      return NextResponse.json({ error: "Could not resolve video URL" }, { status: 404 });
    }

    return NextResponse.json({ videoUrl });
  } catch (error) {
    console.error("Stream resolve error:", error);
    return NextResponse.json({ error: "Failed to resolve stream" }, { status: 500 });
  }
}
