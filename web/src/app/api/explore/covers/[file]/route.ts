import { getNews } from "@/features/experience/news.server";
import { previewFor } from "@/features/experience/preview.server";

export const runtime = "nodejs";

// Public feed IDs are the only inputs. Never accept a URL, headers or credentials
// from a reader. An unavailable cover is cached briefly to avoid repeat lookups.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ file: string }> },
) {
  const { file } = await params;
  if (!/^(?:dev|hn)-\d{1,18}\.webp$/.test(file) || new URL(request.url).search)
    return new Response(null, { status: 404 });
  try {
    const story = (await getNews()).find((s) => s.id === file.slice(0, -5));
    if (!story) return new Response(null, { status: 404 });
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(7800)]);
    const image = await previewFor(story, signal);
    if (image)
      return new Response(new Uint8Array(image), {
        headers: {
          "Content-Type": "image/webp",
          "Cache-Control": "public, max-age=21600, s-maxage=86400, stale-while-revalidate=86400",
          "X-Content-Type-Options": "nosniff",
          "Cross-Origin-Resource-Policy": "same-origin",
        },
      });
  } catch {
    // The article and its reading actions remain available without media.
  }
  return new Response(null, {
    status: 204,
    headers: { "Cache-Control": "public, max-age=300, s-maxage=900" },
  });
}
