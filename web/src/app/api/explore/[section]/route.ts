import { getNews, readSource as read } from "@/features/experience/news.server";
import { jobs, engineering } from "@/features/experience/sources";
import { unstable_cache } from "next/cache";

const getJobs = unstable_cache(
  async () =>
    jobs(
      await read(
        "https://remotive.com/api/remote-jobs?category=software-dev&limit=60",
      ),
      Date.now(),
    ),
  ["remotive-software-v1"],
  { revalidate: 28800 },
);
const getEngineering = unstable_cache(
  async () => {
    const pages = await Promise.all(
      [
        "q=software%20engineer",
        "q=machine%20learning&country=IN",
        "q=developer&country=IN",
      ].map((query) =>
        read(
          "https://himalayas.app/jobs/api/search?sort=recent&" + query,
        ).catch(() => null),
      ),
    );
    const roles = pages.flatMap((page) => engineering(page, Date.now()));
    if (!roles.length) throw new Error("No engineering listings");
    return Array.from(new Map(roles.map((role) => [role.id, role])).values());
  },
  ["engineering-jobs-v1"],
  { revalidate: 3600 },
);
async function roles() {
  const [primary, extra] = await Promise.all([
    getEngineering().catch(() => null),
    getJobs().catch(() => null),
  ]);
  if (!primary && !extra) throw new Error("No job sources");
  return [...(primary ?? []), ...(extra ?? [])]
    .filter((r) => !r.expiry || r.expiry > Date.now())
    .sort(
      (a, b) =>
        Date.parse(b.sourcePublishedAt!) - Date.parse(a.sourcePublishedAt!),
    );
}
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ section: string }> },
) {
  const { section } = await params;
  if (section !== "jobs" && section !== "news")
    return new Response(null, { status: 404 });
  try {
    const items = section === "jobs" ? await roles() : await getNews();
    return Response.json(
      { items },
      {
        headers: {
          "Cache-Control": "public, s-maxage=600, stale-while-revalidate=300",
        },
      },
    );
  } catch {
    return Response.json(
      { items: [] },
      { status: 503, headers: { "Cache-Control": "public, s-maxage=60" } },
    );
  }
}
