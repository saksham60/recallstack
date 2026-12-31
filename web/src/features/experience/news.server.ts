import "server-only";
import { readBoundedJSON } from "@/lib/http/read-bounded-json";
import { unstable_cache } from "next/cache";
import { briefs } from "./sources";

// Only fixed public endpoints are fetched. Never forward the learner's cookies,
// location, preferences or query string. Cache the small normalized result.
export async function readSource(url: string) {
  const result = await fetch(url, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(6500),
    headers: {
      Accept: "application/json",
      "User-Agent": "ReasonAI/1.0 (+https://www.reasonai.tech)",
    },
  });
  if (!result.ok) throw new Error("Publisher unavailable");
  return readBoundedJSON(result, 5 * 1024 * 1024);
}
export const getNews = unstable_cache(
  async () => {
    const [dev, hn] = await Promise.all([
      readSource("https://dev.to/api/articles?top=3&per_page=50").catch(() => null),
      readSource(
        "https://hn.algolia.com/api/v1/search_by_date?tags=story&numericFilters=points%3E25&hitsPerPage=90",
      ).catch(() => null),
    ]);
    const items = briefs(dev, hn, Date.now());
    if (!items.length) throw new Error("No recent stories");
    return items;
  },
  ["public-engineering-v2"],
  { revalidate: 900 },
);
