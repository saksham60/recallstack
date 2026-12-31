"use client";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowUpRight, PenLine } from "lucide-react";
import { api, message, split, useAccount, useWorkspace } from "./client";
import "./modules.css";

type Post = {
  id: string;
  slug: string;
  title: string;
  publishedAt?: string;
  excerpt: string;
  tags: string[];
  bodyMarkdown: string;
};
type Draft = Post & {
  versionNumber: number;
  publishedRevisionId: string | null;
  archivedAt?: string;
};
const render = (body: string) => (
  <div className="rs-prose">
    <Markdown skipHtml remarkPlugins={[remarkGfm]} disallowedElements={["img"]}>
      {body}
    </Markdown>
  </div>
);
export function Article({ slug }: { slug: string }) {
  const { attach, ask, notify } = useWorkspace(),
    { data, isLoading } = useAccount<Post>(
      "/blog/" + encodeURIComponent(slug),
      /^[a-z0-9-]+$/.test(slug),
    ),
    client = useQueryClient();
  useEffect(() => {
    if (data)
      attach({
        surface: "article",
        resourceId: data.id,
        label: data.title + " · " + data.excerpt,
      });
    return () => attach(null);
  }, [data, attach]);
  const [saved, set] = useState(false);
  async function save() {
    if (!data) return;
    try {
      await api("/me/blog/" + data.id, "PUT", { saved: !saved });
      set(!saved);
      notify(saved ? "Bookmark removed" : "Article saved");
      await client.invalidateQueries({ queryKey: ["reading"] });
    } catch (e) {
      notify(message(e));
    }
  }
  return (
    <article className="rs-module rs-narrow">
      <Link href="/blog" className="rs-back">
        <ArrowLeft size={16} /> Blog
      </Link>
      {isLoading ? (
        <p>Opening article…</p>
      ) : !data ? (
        <h1>Article unavailable</h1>
      ) : (
        <>
          <div className="rs-kicker">
            ReasonAI · {new Date(data.publishedAt!).toLocaleDateString()}
          </div>
          <h1>{data.title}</h1>
          {render(data.bodyMarkdown)}
          <div className="rs-row">
            <button
              className="rs-primary"
              onClick={() =>
                ask("Help me apply this article to a practical example.")
              }
            >
              Ask ReasonAI
            </button>
            <button className="rs-button" onClick={save}>
              {saved ? "Remove bookmark" : "Save article"}
            </button>
          </div>
        </>
      )}
    </article>
  );
}
function Editor({ entry, close }: { entry?: Draft; close: () => void }) {
  const client = useQueryClient(),
    { notify } = useWorkspace();
  const [text, set] = useState({
    title: entry?.title ?? "",
    slug: entry?.slug ?? "",
    excerpt: entry?.excerpt ?? "",
    bodyMarkdown: entry?.bodyMarkdown ?? "",
    tags: entry?.tags?.join(", ") ?? "",
  });
  const [busy, wait] = useState(false),
    [preview, toggle] = useState(false),
    [error, report] = useState("");
  const [post, save] = useState({
    id: entry?.id ?? "",
    rev: entry?.versionNumber ?? 0,
    live: !!entry?.publishedRevisionId,
  });
  const [dirty, change] = useState(!entry);
  function update(key: string, v: string) {
    change(true);
    set({ ...text, [key]: v });
  }
  async function commit(action: string) {
    wait(true);
    report("");
    try {
      const { slug, tags, ...draft } = text;
      if (action === "save") {
        const result = await api<{ postId: string; versionNumber: number }>(
          post.id ? "/admin/blog/" + post.id + "/revisions" : "/admin/blog",
          "POST",
          {
            ...draft,
            ...(!post.id ? { slug } : {}),
            tags: split(tags),
            expectedRevision: post.rev,
          },
        );
        save({ ...post, id: result.postId, rev: result.versionNumber });
        change(false);
        notify("Draft saved");
      } else {
        await api("/admin/blog/" + post.id + "/publication", "POST", {
          action,
          expectedRevision: post.rev,
        });
        save({ ...post, live: action === "publish" });
        notify(
          action === "publish"
            ? "Article published"
            : action === "archive"
              ? "Archived"
              : "Article unpublished",
        );
        if (action === "archive") close();
      }
      await Promise.all(
        ["experience", "reading"].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      );
    } catch (e) {
      report(message(e));
    } finally {
      wait(false);
    }
  }
  return (
    <div className="rs-box">
      <div className="rs-row rs-wrap">
        <h2 className="rs-grow">
          {post.rev ? "Revision " + post.rev : "New draft"}
        </h2>
        <button className="rs-button" onClick={() => toggle(!preview)}>
          {preview ? "Edit" : "Preview"}
        </button>
        <button
          className="rs-subtle"
          onClick={() => {
            if (!dirty || window.confirm("Discard unsaved edits?")) close();
          }}
        >
          Close
        </button>
      </div>
      {preview ? (
        <>
          <h1>{text.title}</h1>
          {render(text.bodyMarkdown)}
        </>
      ) : (
        <fieldset disabled={busy}>
          {(["title", "slug", "excerpt", "tags"] as const).map((k) => (
            <label key={k}>
              {k === "tags"
                ? "Tags, separated by commas"
                : k === "slug"
                  ? "URL slug"
                  : k}
              <input
                value={text[k]}
                disabled={k === "slug" && !!post.id}
                onChange={(e) => update(k, e.target.value)}
              />
            </label>
          ))}
          <label>
            Article in Markdown
            <textarea
              rows={13}
              value={text.bodyMarkdown}
              maxLength={150000}
              onChange={(e) => update("bodyMarkdown", e.target.value)}
            />
          </label>
        </fieldset>
      )}
      <div className="rs-row rs-wrap">
        <button
          className="rs-button"
          disabled={
            busy ||
            !dirty ||
            !text.bodyMarkdown.trim() ||
            !text.title.trim() ||
            !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(text.slug)
          }
          onClick={() => void commit("save")}
        >
          Save draft
        </button>
        <button
          className="rs-primary"
          disabled={busy || dirty || !post.id}
          onClick={() => void commit("publish")}
        >
          Publish revision
        </button>
        {post.live && (
          <button
            className="rs-button"
            disabled={busy || dirty}
            onClick={() => void commit("unpublish")}
          >
            Unpublish
          </button>
        )}
        {post.id && (
          <button
            className="rs-subtle"
            disabled={busy || dirty}
            onClick={() => {
              if (
                window.confirm(
                  "Archive this article and remove it from public view?",
                )
              )
                void commit("archive");
            }}
          >
            Archive
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
export function Blog() {
  const [page, move] = useState(0),
    [edit, open] = useState<Draft | "new" | null>(null),
    { notify } = useWorkspace();
  const posts = useAccount<Post[]>("/blog?offset=" + page),
    owner = useAccount<Draft[]>("/admin/blog");
  const router = useRouter(),
    target = useSearchParams().get("post");
  useEffect(() => {
    const item = posts.data?.find((p) => p.id === target);
    if (item) router.replace("/blog/" + item.slug);
  }, [target, posts.data, router]);
  async function load(id: string) {
    try {
      open(await api<Draft>("/admin/blog/" + id));
    } catch (e) {
      notify(message(e));
    }
  }
  return (
    <section className="rs-module rs-narrow">
      <div className="rs-kicker">Original writing</div>
      <h1>ReasonAI Blog</h1>
      {target && posts.data && !posts.data.find((p) => p.id === target) && (
        <p>This article is unavailable in this part of the archive.</p>
      )}
      {owner.data && (
        <div className="rs-stack">
          {edit ? (
            <Editor
              key={edit === "new" ? "new" : edit.id}
              entry={edit === "new" ? undefined : edit}
              close={() => open(null)}
            />
          ) : (
            <>
              <div>
                <button className="rs-primary" onClick={() => open("new")}>
                  <PenLine size={15} /> Write an article
                </button>
              </div>
              <details className="rs-box">
                <summary>Manage writing</summary>
                {owner.data
                  .filter((e) => !e.archivedAt)
                  .map((e) => (
                    <button
                      className="rs-choice"
                      key={e.id}
                      onClick={() => void load(e.id)}
                    >
                      {e.title} · v{e.versionNumber}
                    </button>
                  ))}
              </details>
            </>
          )}
        </div>
      )}
      {posts.isLoading ? (
        <p>Loading writing…</p>
      ) : posts.isError ? (
        <button className="rs-button" onClick={() => void posts.refetch()}>
          Retry articles
        </button>
      ) : !posts.data?.length ? (
        <div className="rs-empty">
          <h2>{page ? "End of the archive" : "No published articles yet"}</h2>
          <p>Explore current engineering stories in the Feed.</p>
          <Link className="rs-primary" href="/feed?tab=latest">
            Latest stories <ArrowUpRight size={15} />
          </Link>
        </div>
      ) : (
        posts.data.map((post) => (
          <Link
            href={"/blog/" + post.slug}
            className="rs-box rs-article"
            key={post.id}
          >
            <small>
              {new Date(post.publishedAt!).toLocaleDateString()} ·{" "}
              {post.tags.join(" / ")}
            </small>
            <h2>{post.title}</h2>
            <p>{post.excerpt}</p>
          </Link>
        ))
      )}
      {page > 0 && (
        <button className="rs-button" onClick={() => move(page - 20)}>
          Newer
        </button>
      )}
      {posts.data?.length === 20 && (
        <button className="rs-button" onClick={() => move(page + 20)}>
          Older
        </button>
      )}
    </section>
  );
}
