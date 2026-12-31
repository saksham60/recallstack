"use client";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import {
  ArrowUpRight,
  Bookmark,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  EyeOff,
  Heart,
  MessageCircle,
  RefreshCw,
  Send,
  Sparkles,
} from "lucide-react";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useAuth } from "@/features/auth";
import {
  feedCategories,
  storyLink,
  type FeedStory,
} from "@/features/feed/model";
import { feedApi } from "@/features/feed/api";
import { useSavedStories, type FeedActions } from "@/features/feed/use-feed";
import { FeedPreferences } from "@/features/feed/FeedPreferences";
import { FeedSkeleton } from "@/features/feed/StoryCard";
import { safeExternalUrl } from "@/lib/http/safe-external-url";
import {
  api,
  picture,
  message,
  useLocal,
  usePublic,
  useWorkspace,
  type Screen,
} from "./client";
import { articleImage, publicPreviewPath, channels, type Brief } from "./sources";
import "./stream.css";

const checks: Record<string, string> = {
  ai: "What would you measure on a held-out dataset before adopting this approach?",
  agents:
    "Which action needs a human to approve it? What happens if the agent retries?",
  architecture: "Where would requests queue up if traffic jumped tenfold?",
  cloud: "Which part of the bill would grow fastest with traffic?",
  security:
    "What trust boundary matters here? Which check belongs on the server?",
  data: "Can a reader see stale data after a write? How would you test it?",
  research: "What baseline would make the result meaningful?",
  "developer-tools":
    "What small test would convince you to use this in a real project?",
};
const related: Record<string, string> = {
  ai: "lesson=attention",
  agents: "lesson=agent-retries",
  security: "lesson=permissions",
  research: "lesson=leakage",
  architecture: "lab=short-links",
  cloud: "lesson=latency",
  data: "lab=eviction-strategy",
};
const hrefFor = (tag: string) =>
  "/learn?" + (related[tag] ?? "lab=review-a-change");
const visual = (tag: string) => {
  const image = picture(tag);
  return {
    "--art": image.backgroundImage,
    "--cell": image.backgroundPosition,
    "--scale": image.backgroundSize,
  } as CSSProperties;
};
export function stripStory(s: FeedStory): Brief {
  return {
    kind: "story",
    id: s.id,
    title: s.title,
    summary: s.summary,
    whyItMatters: s.whyItMatters,
    imageUrl: articleImage(s.imageUrl),
    url: s.sourceUrl,
    source: s.source.name,
    publishedAt: s.publishedAt,
    tags: s.topics,
    saved: s.viewerState.saved,
  };
}
export function TopicStrip({
  topic,
  select,
  refresh,
  busy,
}: {
  topic: string;
  select: (v: string) => void;
  refresh: () => void;
  busy: boolean;
}) {
  const { user } = useAuth(),
    params = useSearchParams(),
    tab = params.get("tab") ?? "for-you";
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        !(e.target instanceof Element) ||
        e.target.closest(
          "input,textarea,[contenteditable],select,dialog,.rs-dock",
        ) ||
        document.querySelector("dialog[open]") ||
        !["ArrowDown", "ArrowUp"].includes(e.key)
      )
        return;
      const list = Array.from(
        document.querySelectorAll<HTMLElement>(".rs-post"),
      );
      const target =
        e.key === "ArrowDown"
          ? list.find((el) => el.getBoundingClientRect().top > 185)
          : list.reverse().find((el) => el.getBoundingClientRect().top < 52);
      if (target) {
        e.preventDefault();
        target.scrollIntoView({ block: "start" });
      } else if (e.key === "ArrowUp") window.scrollTo(0, 0);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  return (
    <div className="rs-strip">
      <div className="rs-row rs-tabs">
        <h1 className="sr-only">Knowledge Feed</h1>
        <Link
          href="/feed"
          aria-current={tab === "for-you" ? "page" : undefined}
        >
          For you
        </Link>
        <Link
          href="/feed?tab=latest"
          aria-current={tab === "latest" ? "page" : undefined}
        >
          Latest
        </Link>
        <Link
          href="/feed?tab=saved"
          aria-current={tab === "saved" ? "page" : undefined}
        >
          Saved
        </Link>
        <Link href="/blog">Blog</Link>
        <button
          className="rs-icon"
          aria-label="Refresh feed"
          disabled={busy}
          onClick={refresh}
        >
          <RefreshCw size={15} />
        </button>
      </div>
      <div className="rs-topics" role="group" aria-label="Filter by category">
        {feedCategories.map(({ value, label }, i) => (
          <button
            style={visual(value)}
            key={label}
            aria-label={label}
            aria-pressed={topic === value}
            onClick={() => select(value)}
          >
            <span>{i === 0 && <Sparkles size={23} fill="currentColor" />}</span>
            {i === 0 ? "All" : (channels[i - 1]?.title ?? label)}
          </button>
        ))}
      </div>
      {user && (
        <FeedPreferences
          userId={user.id}
          onSaved={async () => {
            select("");
            refresh();
          }}
        />
      )}
    </div>
  );
}
type Legacy = {
  story: FeedStory;
  actions: FeedActions;
  onOpen: () => void;
  onAsk: () => void;
  onHide: () => void;
};
function ArticleCover({ src }: { src: string }) {
  const [state, show] = useState<"pending" | "ready" | "absent">("pending");
  if (state === "absent") return null;
  return (
    <div className="rs-article-image" data-state={state} aria-hidden="true">
      <Image
        src={src}
        alt=""
        fill
        unoptimized
        loading="lazy"
        referrerPolicy="no-referrer"
        onLoad={({ currentTarget: image }) =>
          show(image.naturalWidth >= 200 && image.naturalHeight >= 100 ? "ready" : "absent")
        }
        onError={() => show("absent")}
      />
    </div>
  );
}

export function Post({
  item,
  legacy,
  toggle,
  hide,
}: {
  item: Brief;
  legacy?: Legacy;
  toggle?: () => Promise<void>;
  hide?: () => Promise<void>;
}) {
  const { ask, attach, notify } = useWorkspace(),
    ref = useRef<HTMLElement>(null);
  const [likes, setLikes] = useLocal<Record<string, string[]>>("likes", {});
  const [slide, setSlide] = useState(0),
    [pending, setPending] = useState(false);
  const [now] = useState(() => Date.now()),
    touch = useRef(0);
  const { title, id, url, source, summary, kind } = item,
    tag =
      item.tags.find((t) => channels.some((c) => c.id === t)) ??
      "developer-tools";
  const name = channels.find((c) => c.id === tag)?.title ?? "Engineering";
  const link =
    kind === "article" && /^\/blog\/[a-z0-9-]+$/.test(url)
      ? url
      : safeExternalUrl(url);
  const cover = kind === "public"
    ? publicPreviewPath(id)
    : articleImage(item.imageUrl);
  const screen: Screen = {
    surface: kind === "article" ? "article" : "feed",
    label: (title + " · " + summary).slice(0, 1500),
    ...(kind === "public" ? {} : { resourceId: id }),
  };
  const check = checks[tag] ?? checks.research;
  const slides = [
    title,
    ...(summary ? [summary] : []),
    item.whyItMatters || check,
  ];
  const final = slide === slides.length - 1;
  const track = legacy?.actions.track;
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    let timer: ReturnType<typeof setTimeout>;
    const observer = new IntersectionObserver(
      ([entry]) => {
        clearTimeout(timer);
        if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
          attach({
            surface: kind === "article" ? "article" : "feed",
            label: (title + " · " + summary).slice(0, 1500),
            ...(kind === "public" ? {} : { resourceId: id }),
          });
          if (track) timer = setTimeout(() => track(id, "VIEW"), 800);
        }
      },
      { threshold: 0.5, rootMargin: "-56px 0px -70px" },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [attach, id, kind, summary, title, track]);
  async function act(task?: () => Promise<void>) {
    if (pending || !task) return;
    setPending(true);
    try {
      await task();
    } catch (e) {
      notify(message(e));
    } finally {
      setPending(false);
    }
  }
  async function share() {
    if (legacy) return legacy.actions.share(id, title);
    if (!link) return;
    const shared = new URL(
      kind === "story" ? storyLink(id) : link,
      location.origin,
    ).href;
    try {
      if (navigator.share) await navigator.share({ title, url: shared });
      else {
        await navigator.clipboard.writeText(shared);
        notify("Link copied");
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError")
        notify("Open the source to copy its address.");
    }
  }
  const liked = Object.hasOwn(likes, id),
    notice = legacy?.actions.notice;
  const text = slides[slide];
  const move = (n: number) =>
    setSlide((v) => Math.min(slides.length - 1, Math.max(0, v + n)));
  const sourceLink = link && (
    <a
      href={link}
      target={kind === "article" ? undefined : "_blank"}
      rel="noopener noreferrer"
    >
      {source}
      <ArrowUpRight size={13} />
    </a>
  );
  return (
    <article
      id={id}
      className="rs-post"
      style={visual(tag)}
      ref={ref}
      aria-labelledby={"headline-" + id}
    >
      <div className="rs-row rs-byline">
        <i />
        <div>
          <div className="rs-row">
            <strong>{name}</strong>
            <time
              dateTime={item.publishedAt}
              title={new Date(item.publishedAt).toLocaleString()}
            >
              · {agoAt(item.publishedAt, now)}
            </time>
          </div>
          {sourceLink}
        </div>
        <button
          aria-label="Not interested"
          title="Hide story"
          disabled={pending}
          className="rs-icon"
          onClick={legacy ? legacy.onHide : () => void act(hide)}
        >
          <EyeOff size={16} />
        </button>
      </div>
      <div
        className={"rs-poster" + (slide ? " reading" : "")}
        onTouchStart={(e) => {
          touch.current = e.touches[0].clientX;
        }}
        onTouchEnd={(e) => {
          const dx = touch.current - e.changedTouches[0].clientX;
          if (Math.abs(dx) > 48) move(dx > 0 ? 1 : -1);
        }}
      >
        {cover && <ArticleCover key={cover} src={cover} />}
        <div className="rs-count">
          {slide + 1} / {slides.length}
        </div>
        <div className="rs-cover">
          <span className="rs-overline">
            {slide
              ? final
                ? item.whyItMatters
                  ? "Why it matters"
                  : "Think it through"
                : "The brief"
              : name +
                "   /   " +
                (kind === "article" ? "ReasonAI Blog" : "Engineering brief")}
          </span>
          <h2
            id={"headline-" + id}
            className={slide ? "sr-only" : title.length > 105 ? "compact" : ""}
          >
            {title}
          </h2>
          {slide > 0 && (
            <div tabIndex={0} className="rs-explanation">
              {text}
            </div>
          )}
          {final && (
            <button
              className="rs-chip"
              onClick={() =>
                ask("Help me reason through this. " + check, screen)
              }
            >
              Discuss with ReasonAI
            </button>
          )}
        </div>
        {slide > 0 && (
          <button
            className="rs-prev rs-icon"
            aria-label="Previous slide"
            onClick={() => move(-1)}
          >
            <ChevronLeft size={19} />
          </button>
        )}
        {!final && (
          <button
            className="rs-next rs-icon"
            aria-label="Next slide"
            onClick={() => move(1)}
          >
            <ChevronRight size={19} />
          </button>
        )}
        <div className="rs-pips">
          {slides.map((_, i) => (
            <button
              key={i}
              aria-label={"Slide " + (i + 1)}
              aria-pressed={i === slide}
              onClick={() => setSlide(i)}
            />
          ))}
        </div>
        {!legacy && link && !slide && (
          <a
            className="rs-open"
            href={link}
            aria-label={"Read " + title}
            target={kind === "article" ? undefined : "_blank"}
            rel="noopener noreferrer"
          />
        )}
        {legacy && !slide && (
          <button
            className="rs-open"
            onClick={legacy.onOpen}
            aria-label={"Read " + title}
          />
        )}
      </div>
      <div className="rs-row rs-actions">
        <button
          aria-label={liked ? "Unlike" : "Like"}
          aria-pressed={liked}
          className="rs-icon"
          onClick={() => {
            const next = { ...likes };
            if (liked) delete next[id];
            else next[id] = item.tags;
            setLikes(Object.fromEntries(Object.entries(next).slice(-200)));
          }}
        >
          <Heart
            size={22}
            color={liked ? "#fe7697" : "currentColor"}
            fill={liked ? "#fe7697" : "none"}
          />
        </button>
        <button
          className="rs-icon"
          title="Ask ReasonAI"
          aria-label="Ask ReasonAI"
          onClick={
            legacy
              ? legacy.onAsk
              : () =>
                  ask(
                    "Explain this in plain language and give me a concrete example.",
                    screen,
                  )
          }
        >
          <MessageCircle size={21} />
        </button>
        <button
          aria-label="Share"
          title="Share"
          className="rs-icon"
          onClick={() => void share()}
        >
          <Send size={20} />
        </button>
        <Link href={hrefFor(tag)} className="rs-practice">
          Try in Learn <ArrowUpRight size={14} />
        </Link>
        <button
          className="rs-icon"
          title={item.saved ? "Remove bookmark" : "Save"}
          aria-label={item.saved ? "Saved" : "Save"}
          aria-pressed={!!item.saved}
          disabled={pending || legacy?.actions.pending}
          onClick={() =>
            void act(
              legacy ? () => legacy.actions.toggleSave(legacy.story) : toggle,
            )
          }
        >
          <Bookmark size={21} fill={item.saved ? "currentColor" : "none"} />
        </button>
      </div>
      <div className="rs-caption">
        <b>
          <Sparkles size={14} />
          {item.whyItMatters ? "Why it matters" : "Take a moment"}
        </b>{" "}
        {item.whyItMatters || check}
      </div>
      {kind !== "story" && link && (
        <a
          className="rs-source"
          href={link}
          target={kind === "article" ? undefined : "_blank"}
          rel="noopener noreferrer"
        >
          Read {kind === "article" ? "article" : "original"}{" "}
          <ArrowUpRight size={14} />
        </a>
      )}
      {notice?.storyId === id && (
        <div className="rs-feedback" role="status">
          {notice.text}
        </div>
      )}
      <button
        className="rs-skip rs-icon"
        aria-label="Next story"
        onClick={() => {
          const list = Array.from(document.querySelectorAll(".rs-post"));
          const i = list.indexOf(ref.current!);
          list[i + 1]?.scrollIntoView({ block: "start" });
        }}
      >
        <ChevronDown size={20} />
      </button>
    </article>
  );
}
function agoAt(value: string, now: number) {
  const d = Math.max(0, now - Date.parse(value));
  return d < 60000
    ? "now"
    : d < 36e5
      ? Math.floor(d / 60000) + "m"
      : d < 864e5
        ? Math.floor(d / 36e5) + "h"
        : Math.floor(d / 864e5) + "d";
}
type Page = { items: Brief[]; nextCursor: string | null };
export function PublicStream({
  initial = "for-you",
  topicOverride,
}: {
  initial?: string;
  topicOverride?: string;
}) {
  const { user } = useAuth(),
    { platform, attach, notify } = useWorkspace(),
    client = useQueryClient();
  const [filter, choose] = useState(""),
    topic = topicOverride ?? filter;
  const [saved, save] = useLocal<Brief[]>("saved", []),
    [likes] = useLocal<Record<string, string[]>>("likes", {});
  const [hidden, block] = useLocal<string[]>("hidden", []),
    [undo, setUndo] = useState("");
  const [interests, setInterests] = useLocal<string[]>("topics", []);
  const [tune, setTune] = useState(false);
  const savedOnly = initial === "saved",
    personal = initial === "for-you",
    enabled = platform && !!user;
  const news = usePublic<Brief>("news", !savedOnly);
  const prefs = useQuery({
    queryKey: ["feed-preferences", user?.id],
    queryFn: ({ signal }) => feedApi.preferences(signal),
    enabled: !!user,
    staleTime: 60000,
    retry: false,
  });
  const account = useInfiniteQuery({
    queryKey: ["reading", user?.id, initial, topic],
    enabled,
    initialPageParam: null as string | null,
    retry: false,
    queryFn: ({ pageParam, signal }) =>
      api<Page>(
        "/feed?" +
          new URLSearchParams({
            mode: initial,
            topic,
            ...(pageParam ? { cursor: pageParam } : {}),
          }),
        "GET",
        undefined,
        signal,
      ),
    getNextPageParam: (page, _pages, _last, cursors) =>
      page.nextCursor && !cursors.includes(page.nextCursor)
        ? page.nextCursor
        : undefined,
  });
  const bookmarks = useSavedStories(
    savedOnly && !platform ? (user?.id ?? "") : "",
  );
  useEffect(() => () => attach(null), [attach]);
  const server =
    account.data?.pages.flatMap((p) => p.items) ??
    bookmarks.data?.pages.flatMap((p) => p.items.map(stripStory)) ??
    [];
  const weight = new Map(
    prefs.data?.topics.map((t) => [
      t.topic,
      t.blocked ? -100 : Number(t.weight ?? 1),
    ]) ?? [],
  );
  const [openingLikes] = useState(likes);
  const favorites = Object.values(openingLikes).flat();
  const score = (b: Brief) =>
    Date.parse(b.publishedAt) / 36e5 +
    (personal
      ? b.tags.reduce(
          (n, t) =>
            n +
            (interests.includes(t) ? 16 : 0) +
            (weight.get(t) ?? 0) * 8 +
            Math.min(10, favorites.filter((f) => f === t).length * 2),
          0,
        )
      : 0);
  const list = (savedOnly ? saved : (news.data ?? []))
    .filter(
      (b) =>
        (!topic || b.tags.includes(topic)) &&
        !hidden.includes(b.id) &&
        !b.tags.some((t) => weight.get(t) === -100),
    )
    .map((b) => ({ ...b, saved: saved.some((s) => s.id === b.id) }))
    .sort((a, b) => score(b) - score(a));
  const cards = Array.from(
    new Map(
      [
        ...server.filter((b) => !topic || b.tags.includes(topic)),
        ...list.filter((b) => !server.some((s) => s.url === b.url)),
      ].map((b) => [b.id, b]),
    ).values(),
  );
  if (initial === "latest")
    cards.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  function reload() {
    if (!savedOnly) void news.refetch();
    if (enabled) void account.refetch();
    if (bookmarks.isEnabled) void bookmarks.refetch();
    window.scrollTo(0, 0);
  }
  async function mark(b: Brief, hide = false) {
    if (b.kind === "public") {
      if (hide) {
        block([...hidden, b.id].slice(-300));
        setUndo(b.id);
      } else {
        save(
          b.saved
            ? saved.filter((s) => s.id !== b.id)
            : [b, ...saved].slice(0, 150),
        );
        notify(b.saved ? "Removed from saved" : "Saved on this device");
      }
      return;
    }
    if (b.kind === "article")
      await api("/me/blog/" + b.id, "PUT", {
        saved: hide ? !!b.saved : !b.saved,
        hidden: hide,
      });
    else
      await feedApi.events([
        {
          storyId: b.id,
          eventId: crypto.randomUUID(),
          type: hide ? "HIDE" : b.saved ? "UNSAVE" : "SAVE",
          occurredAt: new Date().toISOString(),
        },
      ]);
    await Promise.all(
      ["reading", "saved-stories", "feed"].map((k) =>
        client.invalidateQueries({ queryKey: [k, user?.id] }),
      ),
    );
    notify(
      hide
        ? "Story hidden"
        : b.saved
          ? "Removed from saved"
          : "Saved to your account",
    );
  }
  const [shown, extend] = useState(10);
  const end = useRef<HTMLButtonElement>(null);
  const visible = savedOnly ? cards.length : shown;
  useEffect(() => {
    const target = end.current;
    if (!target) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) extend((v) => v + 10);
      },
      { rootMargin: "800px" },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [visible, cards.length]);
  const pending = news.isLoading || account.isLoading || bookmarks.isLoading;
  return (
    <div className="rs-stream">
      {topicOverride === undefined && (
        <TopicStrip
          topic={topic}
          select={choose}
          refresh={reload}
          busy={pending}
        />
      )}
      {personal && (!user || prefs.isError) && (
        <div className="rs-tune">
          <button className="rs-subtle" onClick={() => setTune(!tune)}>
            {tune ? "Done" : "Choose interests"}
          </button>
          {tune && (
            <div className="rs-row rs-wrap">
              {channels.map((c) => (
                <button
                  key={c.id}
                  className="rs-chip"
                  aria-pressed={interests.includes(c.id)}
                  onClick={() =>
                    setInterests(
                      interests.includes(c.id)
                        ? interests.filter((i) => i !== c.id)
                        : [...interests, c.id],
                    )
                  }
                >
                  {c.title}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {undo && (
        <div className="rs-feedback">
          Story hidden{" "}
          <button
            onClick={() => {
              block(hidden.filter((v) => v !== undo));
              setUndo("");
            }}
          >
            Undo
          </button>
        </div>
      )}
      {savedOnly && (
        <div className="rs-row rs-mini">
          <span>Public stories are saved on this device.</span>
          {user && <Link href="/bookmarks">All bookmarks ↗</Link>}
        </div>
      )}
      {cards.slice(0, visible).map((b) => (
        <Post
          item={b}
          key={b.id}
          toggle={() => mark(b)}
          hide={() => mark(b, true)}
        />
      ))}
      {visible < cards.length && (
        <button
          ref={end}
          className="rs-button"
          onClick={() => extend((v) => v + 10)}
        >
          Show more stories
        </button>
      )}
      {!cards.length &&
        (pending ? (
          <FeedSkeleton count={1} />
        ) : (
          <div className="rs-empty">
            <h2>
              {savedOnly
                ? "No saved stories here"
                : news.isError
                  ? "News couldn’t load"
                  : "You’re all caught up"}
            </h2>
            <p>
              {savedOnly
                ? "Tap a bookmark to keep a story for later."
                : "Try another topic or check for new stories."}
            </p>
            {savedOnly ? (
              <Link className="rs-button" href="/feed">
                Explore stories
              </Link>
            ) : (
              <button className="rs-button" onClick={reload}>
                Refresh stories
              </button>
            )}
          </div>
        ))}
      {account.isError || bookmarks.isError ? (
        <button className="rs-button" onClick={reload}>
          Retry account stories
        </button>
      ) : null}
      {account.hasNextPage && (
        <button
          className="rs-button"
          disabled={account.isFetching}
          onClick={() => void account.fetchNextPage()}
        >
          More stories
        </button>
      )}
      {bookmarks.hasNextPage && (
        <button
          className="rs-button"
          disabled={bookmarks.isFetching}
          onClick={() => void bookmarks.fetchNextPage()}
        >
          More bookmarks
        </button>
      )}
    </div>
  );
}
