import { NextRequest, NextResponse } from "next/server";

export async function GET(req: NextRequest) {
  const videoUrl = req.nextUrl.searchParams.get("url");

  console.log("Proxy request for URL:", videoUrl);

  if (!videoUrl) {
    return NextResponse.json({ error: "URL parameter is required" }, { status: 400 });
  }

  try {
    // Referer by host: default to the video URL's own origin
    const referer = new URL(videoUrl).origin;
    const headers = new Headers({
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
      "Referer": referer,
      "Accept": "*/*",
      "Accept-Encoding": "gzip, deflate, br",
      "Connection": "keep-alive",
    });

    // onestream.today hosts expect a player-site referer
    if (/onestream\./i.test(videoUrl)) {
      headers.set("Referer", "https://dubmv.xyz/");
      headers.set(
        "Accept",
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8"
      );
      headers.set("Accept-Language", "en-US,en;q=0.5");
      headers.set("Upgrade-Insecure-Requests", "1");
    }

    // Forward the client's Range header so seeking works end-to-end
    const range = req.headers.get("range");
    if (range) {
      headers.set("Range", range);
    }

    const response = await fetch(videoUrl, {
      headers,
      redirect: "follow",
    });

    console.log("Response status:", response.status);

    if (!response.ok && response.status !== 206) {
      throw new Error(`Failed to fetch video: ${response.status}`);
    }

    const contentType = response.headers.get("content-type") || "video/mp4";
    const contentLength = response.headers.get("content-length");
    const upstreamContentRange = response.headers.get("content-range");
    const upstreamAcceptRanges = response.headers.get("accept-ranges");

    const responseHeaders = new Headers({
      "Content-Type": contentType,
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "Range",
      "Cache-Control": "public, max-age=3600",
    });

    if (contentLength) responseHeaders.set("Content-Length", contentLength);
    if (upstreamContentRange) responseHeaders.set("Content-Range", upstreamContentRange);
    if (upstreamAcceptRanges) responseHeaders.set("Accept-Ranges", upstreamAcceptRanges);

    // Accept 206 (partial) responses from upstream when we asked for a range
    const isPartial = response.status === 206;
    if (isPartial) responseHeaders.set("Accept-Ranges", "bytes");

    return new NextResponse(response.body, {
      status: isPartial ? 206 : 200,
      headers: responseHeaders,
    });
  } catch (error) {
    console.error("Proxy error:", error);
    return NextResponse.json(
      { error: "Failed to proxy video stream" },
      { status: 500 }
    );
  }
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 200,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "Range",
    },
  });
}
