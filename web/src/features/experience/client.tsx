"use client";
import {
  createContext,
  useCallback,
  useContext,
  useSyncExternalStore,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/features/auth";
import { publicConfig } from "@/lib/config/public";
import { getBrowserClient } from "@/lib/supabase/client";

export type Screen = {
  surface: "feed" | "learn" | "lab" | "article" | "jobs" | "job" | "profile";
  label: string;
  resourceId?: string;
  exercise?: string;
};
export const Workspace = createContext<{
  platform: boolean;
  design: boolean;
  ask: (message?: string, screen?: Screen) => void;
  attach: (screen: Screen | null) => void;
  notify: (text: string) => void;
}>({
  platform: false,
  design: false,
  ask: () => {},
  attach: () => {},
  notify: () => {},
});
export const useWorkspace = () => useContext(Workspace);

export class RequestFailure extends Error {
  constructor(public status: number) {
    super(
      status === 409
        ? "This changed elsewhere. Reload to see the latest version."
        : status === 401
          ? "Please sign in again."
          : status === 403
            ? "Access denied."
            : status === 422
              ? "Check the details and try again."
              : status === 404
                ? "This item is unavailable."
                : "Couldn’t complete the request. Please retry.",
    );
  }
}
export async function api<T>(
  path: string,
  method = "GET",
  payload?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const file = payload instanceof File;
  const token = (await getBrowserClient().auth.getSession()).data.session
    ?.access_token;
  if (!token && !path.startsWith("/blog")) throw new RequestFailure(401);
  const res = await fetch(new URL("/api/v1" + path, publicConfig.apiBaseUrl), {
    method,
    cache: "no-store",
    redirect: "error",
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(payload === undefined
        ? {}
        : {
            "Content-Type": file
              ? payload.type || "application/octet-stream"
              : "application/json",
          }),
    },
    body: file ? payload : JSON.stringify(payload),
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(16000)])
      : AbortSignal.timeout(16000),
  });
  if (!res.ok) throw new RequestFailure(res.status);
  if (res.status === 204) return undefined as T;
  if (path.endsWith("/file")) return (await res.blob()) as T;
  return await res.json();
}
export function useAccount<T>(path: string, enabled = true, interval?: number) {
  const { user } = useAuth(),
    { platform } = useWorkspace();
  return useQuery({
    queryKey: ["experience", user?.id ?? "reader", path],
    queryFn: ({ signal }) => api<T>(path, "GET", undefined, signal),
    enabled: Boolean(
      platform && enabled && path && (user || path.startsWith("/blog")),
    ),
    retry: false,
    staleTime: 30000,
    refetchInterval: interval,
  });
}
export function usePublic<T>(section: "news" | "jobs", enabled = true) {
  return useQuery({
    queryKey: ["external", section],
    enabled,
    staleTime: 600000,
    retry: 1,
    queryFn: async ({ signal }) => {
      const res = await fetch("/api/explore/" + section, { signal });
      if (!res.ok) throw new RequestFailure(res.status);
      return (await res.json()).items as T[];
    },
  });
}
export function message(e: unknown) {
  return e instanceof RequestFailure
    ? e.message
    : "Couldn’t save this change. Please retry.";
}
function listen(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener("rai-local", notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener("rai-local", notify);
  };
}
// A null snapshot means the browser found no save. Keep it distinct from
// the server snapshot so draft forms initialize from the correct account.
const serverSnapshot = () => undefined;
// Only public bookmarks, explicit practice saves and settings go on device.
// Account responses, chat, personal details and résumé contents are never cached here.
export function useLocal<T>(name: string, fallback: T): [T, (v: T) => boolean, boolean] {
  const { user, isLoading } = useAuth(),
    { notify } = useWorkspace();
  const key = "reason:v2:" + (user?.id ?? "guest") + ":" + name;
  const raw = useSyncExternalStore<string | null | undefined>(
    listen,
    () => {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    serverSnapshot,
  );
  const write = useCallback(
    (v: T) => {
      try {
        localStorage.setItem(key, JSON.stringify(v));
        window.dispatchEvent(new Event("rai-local"));
        return true;
      } catch {
        notify("Device storage is unavailable. This change wasn’t saved.");
        return false;
      }
    },
    [key, notify],
  );
  let result = fallback;
  try {
    if (raw) result = JSON.parse(raw) as T;
  } catch {
    /* Ignore invalid old data. */
  }
  return [result, write, raw !== undefined && !isLoading];
}
export const split = (v: string) =>
  Array.from(
    new Set(
      v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );
export function ago(value?: string) {
  if (!value) return "";
  const minutes = Math.max(
    1,
    Math.round((Date.now() - Date.parse(value)) / 60000),
  );
  return minutes < 60
    ? minutes + "m"
    : minutes < 1440
      ? Math.floor(minutes / 60) + "h"
      : Math.floor(minutes / 1440) + "d";
}
// The approved art includes two four-panel sheets. Select one cell per subject.
const cells: Record<string, [string, string]> = {
  architecture: ["network", "0% 0%"],
  "developer-tools": ["network", "100% 0%"],
  research: ["network", "0% 100%"],
  agents: ["network", "100% 100%"],
  security: ["loop", "0% 0%"],
  data: ["loop", "100% 0%"],
  cloud: ["loop", "0% 100%"],
  lld: ["loop", "100% 100%"],
};
export function picture(tag: string) {
  const cell = cells[tag];
  return {
    backgroundImage: "url(/briefs/" + (cell?.[0] ?? "layers") + ".webp)",
    backgroundPosition: cell?.[1] ?? "center",
    backgroundSize: cell ? "201% 201%" : "cover",
  };
}
export const paths = [
  { name: "Knowledge Feed", url: "/feed", keywords: "latest news for you" },
  { name: "Learn", url: "/learn", keywords: "library topics labs" },
  {
    name: "DSA",
    url: "/dsa",
    keywords: "graphs coding algorithms data structures lru problems",
  },
  {
    name: "System Design",
    url: "/system-design",
    keywords: "architecture canvas",
  },
  {
    name: "Scale a URL shortener",
    url: "/learn?lab=short-links",
    keywords: "system design redis throughput",
  },
  {
    name: "Compare FIFO and LRU",
    url: "/learn?lab=eviction-strategy",
    keywords: "lld low level design policy eviction",
  },
  {
    name: "Bellman gridworld",
    url: "/learn?lab=gridworld",
    keywords: "AI ML RL reinforcement learning math",
  },
  {
    name: "Review a generated change",
    url: "/learn?lab=review-a-change",
    keywords: "AI assisted coding interview practice code review",
  },
  {
    name: "Jobs",
    url: "/jobs",
    keywords: "placements remote careers applications",
  },
  { name: "ReasonAI Blog", url: "/blog", keywords: "writing articles" },
  { name: "Saved stories", url: "/feed?tab=saved", keywords: "bookmarks" },
  { name: "Profile", url: "/profile", keywords: "resume account goals" },
  { name: "Notifications", url: "/notifications", keywords: "alerts settings" },
];
