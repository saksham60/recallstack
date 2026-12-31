"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Bell,
  Bookmark,
  BriefcaseBusiness,
  LayoutGrid,
  PanelsTopLeft,
  Search,
  X,
  ArrowUpRight,
} from "lucide-react";
import { useProfile } from "@/features/profile/use-profile";
import { useAuth } from "@/features/auth";
import { useSearch } from "@/features/search";
import {
  paths,
  useAccount,
  useLocal,
  useWorkspace,
} from "@/features/experience/client";
import type { Brief } from "@/features/experience/sources";

function fuzzy(text: string, q: string) {
  let i = 0;
  for (const c of text.toLowerCase()) if (c === q[i]) i++;
  return i === q.length;
}
type Results = {
  lessons: { slug: string; title: string }[];
  articles: { slug: string; title: string }[];
  jobs: { id: string; title: string }[];
};
function Palette({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null),
    input = useRef<HTMLInputElement>(null);
  const { design, platform } = useWorkspace(),
    { user } = useAuth(),
    router = useRouter();
  const [saved] = useLocal<Brief[]>("saved", []);
  const [q, change] = useState(""),
    [filter, setFilter] = useState(""),
    [focus, setFocus] = useState(0);
  const text = q.trim().toLowerCase();
  useEffect(() => {
    dialog.current?.showModal();
    input.current?.focus();
  }, []);
  useEffect(() => {
    const t = setTimeout(() => setFilter(text), 260);
    return () => clearTimeout(t);
  }, [text]);
  const remote = useAccount<Results>(
    "/discover?q=" + encodeURIComponent(filter),
    filter.length > 1,
  );
  const legacy = useSearch(user && !platform ? filter : "");
  const options = [
    ...paths.filter((p) => design || p.url !== "/system-design"),
    ...saved.map((b) => ({
      name: b.title,
      url: "/feed?tab=saved#" + b.id,
      keywords: "saved",
    })),
  ].filter((p) => fuzzy(p.name + " " + p.keywords, text));
  if (filter === text && text) {
    for (const item of remote.data?.lessons ?? legacy.data?.items ?? [])
      options.push({
        name: item.title,
        url: "/content/" + encodeURIComponent(item.slug),
        keywords: "Learn",
      });
    for (const item of remote.data?.articles ?? [])
      options.push({
        name: item.title,
        url: "/blog/" + item.slug,
        keywords: "Blog",
      });
    for (const item of remote.data?.jobs ?? [])
      options.push({
        name: item.title,
        url: "/jobs?id=" + item.id,
        keywords: "Job",
      });
    options.push({
      name: "Search jobs for “" + text + "”",
      url: "/jobs?q=" + encodeURIComponent(text),
      keywords: "Jobs",
    });
  }
  const rows = options.slice(0, 14);
  return (
    <dialog
      aria-label="Search ReasonAI"
      className="rs-palette"
      ref={dialog}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === input.current && rows[focus]) {
          e.preventDefault();
          router.push(rows[focus].url);
          close();
        }
        if (["ArrowDown", "ArrowUp"].includes(e.key) && rows.length) {
          e.preventDefault();
          const n =
            (focus + (e.key === "ArrowDown" ? 1 : -1) + rows.length) %
            rows.length;
          setFocus(n);
          dialog.current
            ?.querySelectorAll("a")
            [n]?.scrollIntoView({ block: "nearest" });
        }
      }}
    >
      <div>
        <div className="rs-row">
          <Search size={19} />
          <input
            ref={input}
            maxLength={120}
            value={q}
            onChange={(e) => {
              change(e.target.value);
              setFocus(0);
            }}
            aria-label="Search"
            placeholder="Search lessons, jobs, saved stories…"
          />
          <button className="rs-icon" onClick={close} aria-label="Close search">
            <X size={18} />
          </button>
        </div>
        <div>
          {rows.map((v, i) => (
            <Link
              key={v.url}
              href={v.url}
              data-current={i === focus}
              onClick={close}
              onMouseMove={() => setFocus(i)}
            >
              {v.name}
              <ArrowUpRight size={15} />
            </Link>
          ))}
          {!rows.length && (
            <p>
              {remote.isFetching || legacy.isFetching
                ? "Searching…"
                : "No matches yet"}
            </p>
          )}
        </div>
      </div>
    </dialog>
  );
}

export function TopNavigation({
  systemDesignEnabled,
}: {
  systemDesignEnabled: boolean;
}) {
  const path = usePathname(),
    { user, signOut, isLoading } = useAuth(),
    { notify, platform } = useWorkspace();
  const { data } = useProfile(),
    [search, showSearch] = useState(false),
    [menu, showMenu] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const inbox = useAccount<{ unreadCount: number }>(
    "/me/notifications",
    true,
    90000,
  );
  const [seen] = useLocal<string[]>("seen", []);
  const [saved] = useLocal<Brief[]>("saved", []);
  const [reminders] = useLocal<boolean>("updates", false),
    [opened] = useLocal<{ id: string; status: string }[]>("applications", []);
  const unread = platform
    ? inbox.data?.unreadCount
    : !seen.includes("intro") ||
      (reminders &&
        opened.some(
          (a) => a.status === "opened_employer_site" && !seen.includes(a.id),
        ));
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "k" &&
        !document.querySelector("dialog[open]")
      ) {
        e.preventDefault();
        showMenu(false);
        showSearch(true);
      }
      if (e.key === "Escape") showMenu(false);
    }
    function outside(e: PointerEvent) {
      if (!box.current?.contains(e.target as Node)) showMenu(false);
    }
    window.addEventListener("keydown", key);
    window.addEventListener("pointerdown", outside);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("pointerdown", outside);
    };
  }, []);
  const initial = (
    data?.display_name ||
    user?.user_metadata?.full_name ||
    user?.email ||
    "U"
  )
    .toString()
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((s: string) => s[0])
    .join("")
    .toUpperCase();
  return (
    <header className="rs-top">
      <div className="rs-nav">
        <Link className="rs-brand" aria-label="ReasonAI home" href="/">
          <i aria-hidden="true">
            <b />
            <b />
            <b />
            <b />
          </i>
          <strong>ReasonAI</strong>
        </Link>
        <nav aria-label="Main navigation">
          {[
            {
              href: "/feed",
              name: "Feed",
              Icon: PanelsTopLeft,
              current: path === "/feed" || path.startsWith("/blog"),
            },
            {
              href: "/learn",
              name: "Learn",
              Icon: LayoutGrid,
              current: /^\/(learn|dsa|system-design|content)(\/|$)/.test(path),
            },
            {
              href: "/jobs",
              name: "Jobs",
              Icon: BriefcaseBusiness,
              current: path === "/jobs",
            },
          ].map(({ href, name, Icon, current }) => (
            <Link
              key={href}
              href={href}
              aria-label={name}
              aria-current={current ? "page" : undefined}
            >
              <Icon size={17} />
              {name}
            </Link>
          ))}
        </nav>
        <div className="rs-utilities">
          <button
            className="rs-find"
            onClick={() => showSearch(true)}
            aria-label="Search ReasonAI"
          >
            <Search size={17} />
            <span>Search</span>
            <kbd>⌘ K</kbd>
          </button>
          <Link
            className="rs-icon rs-mark"
            href={!user || saved.length ? "/feed?tab=saved" : "/bookmarks"}
            aria-label="Bookmarks"
            title="Bookmarks"
          >
            <Bookmark size={18} />
          </Link>
          {user ? (
            <>
              <Link
                className="rs-icon rs-bell"
                aria-label={unread ? "Notifications, unread" : "Notifications"}
                title="Notifications"
                href="/notifications"
              >
                <Bell size={18} />
                {Boolean(unread) && <i />}
              </Link>
              <div ref={box} className="rs-user">
                <button
                  className="rs-initial"
                  aria-label="Profile menu"
                  aria-expanded={menu}
                  onClick={() => showMenu((v) => !v)}
                >
                  {initial}
                </button>
                {menu && (
                  <div
                    role="group"
                    aria-label="Account shortcuts"
                    className="rs-menu"
                    onClick={(e) => {
                      if ((e.target as Element).closest("a,button"))
                        showMenu(false);
                    }}
                  >
                    <Link href="/profile">Profile Settings</Link>
                    <Link href="/blog">Blog</Link>
                    <Link href="/dsa">DSA</Link>
                    {systemDesignEnabled && (
                      <Link href="/system-design">System Design</Link>
                    )}
                    {data?.roles.includes("admin") && (
                      <Link href="/admin">Admin</Link>
                    )}
                    <Link href="/revise">Revise</Link>
                    <Link href="/bookmarks">Bookmarks</Link>
                    <button
                      onClick={() =>
                        void signOut().catch(() =>
                          notify("Couldn’t sign out. Try again."),
                        )
                      }
                    >
                      Sign Out
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : (
            !isLoading && (
              <Link
                href={"/login?next=" + encodeURIComponent(path)}
                className="rs-login"
                aria-label="Log in to ReasonAI"
              >
                Sign in
              </Link>
            )
          )}
        </div>
      </div>
      {search && <Palette close={() => showSearch(false)} />}
    </header>
  );
}
