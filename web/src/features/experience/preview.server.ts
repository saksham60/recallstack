import "server-only";
import { lookup } from "node:dns/promises";
import { get } from "node:https";
import { BlockList, isIPv4 } from "node:net";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import sharp from "sharp";
import { articleImage, type Brief } from "./sources";

// Only fetch public IPv4 destinations. Connect to the checked address directly
// and preserve the hostname for TLS verification. Recheck every redirect.
const special = new BlockList();
for (const block of [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8",
  "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24",
  "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24",
  "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4",
]) {
  const [address, width] = block.split("/");
  special.addSubnet(address, Number(width), "ipv4");
}
export function publicAddress(address: string) {
  return isIPv4(address) && !special.check(address, "ipv4");
}

type Resource = { bytes: Buffer; href: string; type: string };
async function readPublic(
  raw: string, kind: "page" | "image", signal: AbortSignal, redirects = 2,
): Promise<Resource | undefined> {
  const clean = articleImage(raw);
  if (!clean || signal.aborted) return;
  const url = new URL(clean);
  const { address } = await lookup(url.hostname, { family: 4 });
  if (!publicAddress(address) || signal.aborted) return;
  const cap = kind === "page" ? 196608 : 4 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const req = get({
      protocol: "https:",
      hostname: address,
      servername: url.hostname,
      port: 443,
      path: url.pathname + url.search,
      agent: false,
      signal,
      headers: {
        Host: url.hostname,
        Accept: kind === "page" ? "text/html" : "image/avif,image/webp,image/png,image/jpeg,image/gif",
        "Accept-Encoding": "identity",
        "User-Agent": "ReasonAI-Preview/1.0 (+https://www.reasonai.tech)",
      },
    }, (res) => {
      const code = res.statusCode ?? 0;
      const location = res.headers.location;
      if ([301, 302, 303, 307, 308].includes(code) && location && redirects > 0) {
        res.destroy();
        const next = URL.canParse(location, url) ? new URL(location, url) : null;
        resolve(next ? readPublic(next.href, kind, signal, redirects - 1) : undefined);
        return;
      }
      const type = (res.headers["content-type"] || "").split(";")[0].toLowerCase().trim();
      const html = type === "text/html" || type === "application/xhtml+xml";
      const raster = /^image\/(jpeg|png|webp|avif|gif)$/.test(type);
      if (code !== 200 || (kind === "page" ? !html : !raster) ||
          (res.headers["content-encoding"] && res.headers["content-encoding"] !== "identity") ||
          (kind === "image" && Number(res.headers["content-length"]) > cap)) {
        res.destroy();
        resolve(undefined);
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      const result = () => ({ href: clean, bytes: Buffer.concat(chunks), type });
      res.on("data", (chunk: Buffer) => {
        if (size + chunk.length > cap) {
          if (kind === "page") chunks.push(chunk.subarray(0, cap - size));
          resolve(kind === "page" ? result() : undefined);
          res.destroy();
          return;
        }
        size += chunk.length;
        chunks.push(chunk);
      });
      res.on("end", () => resolve(result()));
      res.on("error", reject);
      res.on("close", () => { if (!res.complete) resolve(undefined); });
    });
    req.on("error", reject);
  });
}

// Read only metadata and editorial image fields. No scripts, embedded frames,
// styles, or third-party screenshot services are involved.
export function publisherImages(html: string, page: string): string[] {
  const doc = parse(html);
  const queue: { node: DefaultTreeAdapterMap["node"]; editorial: boolean }[] = [
    { node: doc, editorial: false },
  ];
  const groups: string[][] = [[], [], [], []];
  while (queue.length) {
    const { node, editorial } = queue.pop()!;
    let inside = editorial;
    if ("tagName" in node) {
      const tag = node.tagName;
      if (["nav", "footer", "aside", "script", "template", "noscript", "style"].includes(tag)) continue;
      inside ||= tag === "article" || tag === "figure" || tag === "main";
      const attr = (name: string) => node.attrs.find((a) => a.name === name)?.value.trim() ?? "";
      const key = (attr("property") || attr("name") || attr("itemprop")).toLowerCase();
      if (tag === "meta") {
        if (/^(robots|googlebot)$/.test(key) && /noimageindex|max-image-preview:none/i.test(attr("content"))) return [];
        if (/^og:image(?::(?:secure_url|url))?$/.test(key)) groups[0].push(attr("content"));
        else if (/^twitter:image(?::src)?$/.test(key)) groups[1].push(attr("content"));
        else if (key === "image") groups[2].push(attr("content"));
      }
      if (tag === "link" && attr("rel").toLowerCase() === "image_src") groups[2].push(attr("href"));
      if (tag === "img" && inside) {
        const src = attr("data-src") || attr("src");
        if (!/avatar|logo|pixel|badge|favicon|tracking|\.svg\b/i.test(src) &&
            !(Number(attr("width")) > 0 && Number(attr("width")) < 240)) groups[3].push(src);
      }
    }
    if ("childNodes" in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--)
        queue.push({ node: node.childNodes[i], editorial: inside });
    }
  }
  const links = new Set<string>();
  for (const value of groups.flat()) {
    if (!value || !URL.canParse(value, page)) continue;
    const href = articleImage(new URL(value, page).href);
    if (href && href !== page) links.add(href);
    if (links.size === 3) break;
  }
  return Array.from(links);
}

export async function makeCover(buffer: Buffer) {
  // Reject markup even when a remote site labels it as a raster image.
  const magic = buffer.subarray(0, 12).toString("hex");
  if (!/^(ffd8ff|89504e470d0a1a0a|47494638|52494646.{8}57454250|.{8}66747970(?:61766966|61766973))/.test(magic)) return;
  const image = sharp(buffer, { limitInputPixels: 16_777_216, pages: 1 });
  const meta = await image.metadata();
  if (!meta.width || !meta.height || meta.width < 260 || meta.height < 130 ||
      meta.width / meta.height > 4 || meta.height / meta.width > 2) return;
  return image.rotate().resize({
    fit: "inside", width: 1200, height: 900, withoutEnlargement: true,
  }).webp({ quality: 83 }).timeout({ seconds: 3 }).toBuffer();
}

export async function previewFor(story: Brief, signal: AbortSignal) {
  const candidates = new Set([story.imageUrl, story.socialImageUrl].filter((s): s is string => !!s));
  async function attempt(link: string) {
    const file = await readPublic(link, "image", signal);
    if (file) return makeCover(file.bytes);
  }
  for (const link of candidates) {
    const cover = await attempt(link).catch(() => undefined);
    if (cover) return cover;
  }
  const page = await readPublic(story.url, "page", signal);
  if (!page) return;
  for (const link of publisherImages(page.bytes.toString("utf8"), page.href)) {
    if (signal.aborted || candidates.size >= 4) break;
    if (candidates.has(link)) continue;
    candidates.add(link);
    const cover = await attempt(link).catch(() => undefined);
    if (cover) return cover;
  }
}
