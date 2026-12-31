"use client";
import { useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { Bell, CheckCheck } from "lucide-react";
import { api, message, useAccount, useLocal, useWorkspace } from "./client";
import type { Application } from "./Jobs";
import "./modules.css";

type Notice = {
  id: string;
  title: string;
  body: string;
  category: string;
  targetType: string;
  targetId: string;
  createdAt?: string;
  readAt?: string | null;
};
const base = "/me/notifications";
function href(n: Notice) {
  switch (n.targetType) {
    case "job":
      return "/jobs?id=" + encodeURIComponent(n.targetId);
    case "application":
      return "/jobs?tab=applications";
    case "blog":
      return "/blog?post=" + encodeURIComponent(n.targetId);
    case "learn":
      return "/learn";
    default:
      return "/profile";
  }
}
export function Notifications() {
  const client = useQueryClient(),
    { platform, notify } = useWorkspace(),
    [offset, move] = useState(0);
  const account = useAccount<{ items: Notice[]; unreadCount: number }>(
    base + (offset ? "?offset=" + offset : ""),
    true,
    60000,
  );
  const prefs = useAccount<{ category: string; enabled: boolean }[]>(
    base + "/preferences",
  );
  const [busy, set] = useState(false),
    [unread, toggle] = useState(false),
    [seen, mark] = useLocal<string[]>("seen", []);
  const [tracked] = useLocal<Application[]>("applications", []),
    [updates, enable] = useLocal<boolean>("updates", false);
  const local: Notice[] = [
    ...(updates
      ? tracked
          .filter((a) => a.status === "opened_employer_site")
          .map((a) => ({
            id: a.id,
            title: "Did you apply for " + a.title + "?",
            body: "Update the role in your application tracker.",
            category: "applications",
            targetType: "application",
            targetId: a.id,
            createdAt: a.occurredAt,
          }))
      : []),
    {
      id: "intro",
      title: "Try a five-minute lab",
      body: "Compare two cache policies or step through a Bellman update.",
      category: "learning",
      targetType: "learn",
      targetId: "",
    },
  ];
  const items = platform
    ? (account.data?.items ?? [])
    : local.map((i) => ({ ...i, readAt: seen.includes(i.id) ? "seen" : null }));
  async function change(task: () => Promise<void>) {
    set(true);
    try {
      await task();
      await client.invalidateQueries({ queryKey: ["experience"] });
    } catch (e) {
      notify(message(e));
    } finally {
      set(false);
    }
  }
  function read(n?: Notice) {
    if (!platform) {
      mark(
        Array.from(
          new Set([...seen, ...(n ? [n.id] : items.map((x) => x.id))]),
        ),
      );
      return;
    }
    void change(() =>
      api(
        n ? base + "/" + n.id + "/read" : base + "/read-all",
        n ? "PUT" : "POST",
      ),
    );
  }
  const visible = items.filter((n) => !unread || !n.readAt);
  return (
    <section className="rs-module rs-narrow">
      <div className="rs-kicker">Inbox</div>
      <h1>Notifications</h1>
      <div className="rs-row rs-quick rs-wrap">
        <button
          className="rs-chip"
          aria-pressed={!unread}
          onClick={() => toggle(false)}
        >
          All
        </button>
        <button
          className="rs-chip"
          aria-pressed={unread}
          onClick={() => toggle(true)}
        >
          Unread
        </button>
        <button
          className="rs-subtle"
          disabled={busy || !items.some((n) => !n.readAt)}
          onClick={() => read()}
        >
          <CheckCheck size={16} /> Mark all read
        </button>
      </div>
      {account.isLoading ? (
        <p>Checking for updates…</p>
      ) : account.isError ? (
        <button className="rs-button" onClick={() => void account.refetch()}>
          Retry inbox
        </button>
      ) : visible.length ? (
        visible.map((n) => (
          <div key={n.id} className="rs-row rs-inbox">
            <Bell size={17} color={n.readAt ? "#8f8f99" : "#b59afa"} />
            <Link
              href={href(n)}
              onClick={() => {
                if (!n.readAt) read(n);
              }}
              className="rs-grow"
            >
              <b>{n.title}</b>
              <p>{n.body}</p>
            </Link>
            {!n.readAt && (
              <button
                className="rs-subtle"
                disabled={busy}
                onClick={() => read(n)}
              >
                Mark read
              </button>
            )}
          </div>
        ))
      ) : (
        <div className="rs-empty">You’re all caught up.</div>
      )}
      {offset > 0 && (
        <button className="rs-button" onClick={() => move(offset - 50)}>
          Previous
        </button>
      )}
      {platform && items.length === 50 && (
        <button className="rs-button" onClick={() => move(offset + 50)}>
          Next
        </button>
      )}
      <details className="rs-box">
        <summary>{platform ? "In-app preferences" : "On this device"}</summary>
        {platform ? (
          ["jobs", "applications", "blog"].map((category) => {
            const value =
              prefs.data?.find((p) => p.category === category)?.enabled ??
              false;
            return (
              <label key={category} className="rs-check">
                <input
                  type="checkbox"
                  disabled={busy || !prefs.data}
                  checked={value}
                  onChange={() =>
                    void change(() =>
                      api(base + "/preferences/" + category, "PUT", {
                        enabled: !value,
                      }),
                    )
                  }
                />
                {category}
              </label>
            );
          })
        ) : (
          <label className="rs-check">
            <input
              type="checkbox"
              checked={updates}
              onChange={() => enable(!updates)}
            />
            Remind me to confirm opened applications here
          </label>
        )}
      </details>
    </section>
  );
}
