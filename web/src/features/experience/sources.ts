import { z } from "zod";
import { safeExternalUrl } from "@/lib/http/safe-external-url";

export type Brief = {
  id: string;
  kind: "story" | "article" | "public";
  title: string;
  summary: string;
  whyItMatters?: string;
  source: string;
  url: string;
  publishedAt: string;
  tags: string[];
  saved?: boolean;
};
export type Role = {
  id: string;
  title: string;
  employer: string;
  locationText: string;
  workMode?: string;
  seniority?: string;
  sourcePublishedAt?: string;
  // The list includes availability. A successful account detail response only
  // contains open roles and reports application eligibility via canApply.
  available?: boolean;
  saved?: boolean;
  eligibleCountries?: string[];
  sourceUrl?: string;
  expiry?: number;
  description?: string;
  canApply?: boolean;
  skills?: { name: string; requirement: string }[];
};

export const channels = [
  {
    id: "ai",
    title: "AI & ML",
    pattern:
      /\b(ai|ml|llms?|gpt|neural nets?|machine learning|inference|claude|transformers?|openai|models?|rag|deep learning)\b/i,
  },
  {
    id: "agents",
    title: "Agents",
    pattern: /\b(agent\w*|mcp|copilot|codex)\b/i,
  },
  {
    id: "architecture",
    title: "Systems",
    pattern:
      /\b(distributed|cach\w+|scale|design|architecture|redis|latency|backend|network\w*)\b/i,
  },
  {
    id: "cloud",
    title: "Cloud",
    pattern:
      /\b(aws|cloud\w*|k8s|kubernetes|azure|devops|serverless|docker)\b/i,
  },
  {
    id: "research",
    title: "Research",
    pattern:
      /\b(research|science|paper|benchmark\w*|mathematics|algorithm\w*)\b/i,
  },
  {
    id: "security",
    title: "Security",
    pattern: /\b(security|vulnerab\w*|cyber\w*|auth\w*|privacy|cve)\b/i,
  },
  {
    id: "data",
    title: "Data",
    pattern: /\b(data\w*|sql|postgres\w*|storage|mongo\w*|etl)\b/i,
  },
  {
    id: "developer-tools",
    title: "Dev tools",
    pattern:
      /\b(code|github|webdev|development|devtools|testing|typescript|rust|react|python|programming|software|linux|javascript|api|developer\w*)\b/i,
  },
];
export function topics(text: string) {
  return channels.filter((c) => c.pattern.test(text)).map((c) => c.id);
}

const publicArticle = z.object({
  id: z.number(),
  title: z.string().trim().min(5).max(240),
  published_at: z.string(),
  url: z.string(),
  description: z.string().nullish(),
  tag_list: z.array(z.string()).default([]),
  user: z.object({ name: z.string() }),
});
const headline = z.object({
  objectID: z.string(),
  title: z.string().trim().min(5).max(240),
  created_at: z.string(),
  url: z.string(),
});
const remoteRole = z.object({
  id: z.number(),
  title: z.string(),
  company_name: z.string(),
  candidate_required_location: z.string(),
  publication_date: z.string(),
  url: z.string(),
  tags: z.array(z.string()).optional(),
});
function validUrl(raw: string, domain?: string) {
  const link = safeExternalUrl(raw);
  if (!link?.startsWith("https://")) return;
  const host = new URL(link).hostname;
  if (domain && host !== domain && host !== "www." + domain) return;
  return link;
}
function fresh(s: string, now: number, days = 14) {
  const age = now - Date.parse(s);
  return age >= 0 && age < days * 86400000;
}
export function briefs(dev: unknown, news: unknown, now: number): Brief[] {
  const seen = new Set<string>(),
    titles = new Set<string>();
  const output: Brief[] = [];
  function accept(b: Brief) {
    const key = b.title.toLowerCase().replace(/\s+/g, " ").trim();
    if (
      !fresh(b.publishedAt, now) ||
      seen.has(b.url) ||
      titles.has(key) ||
      !b.tags.length
    )
      return;
    seen.add(b.url);
    titles.add(key);
    output.push(b);
  }
  for (const raw of Array.isArray(dev) ? dev : []) {
    const d = publicArticle.safeParse(raw).data;
    if (
      !d ||
      (!topics(d.title).length &&
        topics(d.tag_list.join(" ")).every((t) => t === "developer-tools"))
    )
      continue;
    const url = validUrl(d.url, "dev.to");
    if (!url) continue;
    accept({
      id: "dev-" + d.id,
      kind: "public",
      title: d.title,
      source: "DEV · " + d.user.name,
      url,
      summary: (d.description ?? "").trim().slice(0, 230),
      publishedAt: d.published_at,
      tags: topics([d.title, ...d.tag_list].join(" ")),
    });
  }
  const hn = z.object({ hits: z.array(z.unknown()) }).safeParse(news).data;
  for (const raw of hn?.hits ?? []) {
    const d = headline.safeParse(raw).data;
    if (!d || /\((?:19|20)\d\d\)\s*$/.test(d.title)) continue;
    const url = validUrl(d.url);
    if (!url) continue;
    accept({
      id: "hn-" + d.objectID,
      kind: "public",
      title: d.title,
      source: new URL(url).hostname.replace(/^www\./, "") + " · on Hacker News",
      url,
      summary: "",
      publishedAt: d.created_at,
      tags: topics(d.title),
    });
  }
  return output
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
    .slice(0, 60);
}
export function jobs(payload: unknown, now: number): Role[] {
  return (
    z.object({ jobs: z.array(z.unknown()) }).safeParse(payload).data?.jobs ?? []
  ).flatMap((raw) => {
    const d = remoteRole.safeParse(raw).data;
    if (!d) return [];
    const sourceUrl = validUrl(d.url, "remotive.com");
    const time = d.publication_date.replace(/(T\d\d:\d\d:\d\d)$/, "$1Z");
    if (
      !sourceUrl ||
      !fresh(time, now, 60) ||
      !/engineer|developer|software|data|security|devops|architect/i.test(
        d.title,
      )
    )
      return [];
    return [
      {
        id: "remotive-" + d.id,
        title: d.title,
        employer: d.company_name,
        sourcePublishedAt: time,
        locationText:
          d.candidate_required_location || "Check listing for eligibility",
        workMode: "remote",
        sourceUrl,
        available: true,
        skills: d.tags
          ?.slice(0, 10)
          .map((name) => ({ name, requirement: "tag" })),
      },
    ];
  });
}

const listing = z.object({
  title: z.string(),
  companyName: z.string(),
  pubDate: z.number(),
  expiryDate: z.number(),
  applicationLink: z.string(),
  guid: z.string(),
  seniority: z.array(z.string()).nullish(),
  locationRestrictions: z.array(z.string()).nullish(),
  categories: z.array(z.string()).nullish(),
  excerpt: z.string().nullish(),
});
export function engineering(payload: unknown, now: number): Role[] {
  const data = z.object({ jobs: z.array(z.unknown()) }).safeParse(payload).data;
  return (data?.jobs ?? []).flatMap((row) => {
    const d = listing.safeParse(row).data;
    if (
      !d ||
      !validUrl(d.applicationLink, "himalayas.app") ||
      d.expiryDate * 1000 <= now ||
      !Number.isFinite(new Date(d.pubDate * 1000).valueOf())
    )
      return [];
    return [
      {
        id: "himalayas-" + d.guid,
        employer: d.companyName,
        title: d.title,
        workMode: "remote",
        seniority: d.seniority?.join(", "),
        sourcePublishedAt: new Date(d.pubDate * 1000).toISOString(),
        expiry: d.expiryDate * 1000,
        available: true,
        sourceUrl: d.applicationLink,
        locationText:
          d.locationRestrictions?.join(", ") || "Worldwide · verify time zones",
        description: d.excerpt?.replace(/<[^>]*>/g, " ").slice(0, 480),
        skills: d.categories
          ?.slice(0, 6)
          .map((name) => ({ name, requirement: "tag" })),
      },
    ];
  });
}
