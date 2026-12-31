"use client";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  ArrowUpRight,
  Bookmark,
  Check,
  MapPin,
  Search,
  Sparkles,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/features/auth";
import { safeExternalUrl } from "@/lib/http/safe-external-url";
import {
  api,
  ago,
  message,
  useAccount,
  useLocal,
  usePublic,
  useWorkspace,
} from "./client";
import type { Role } from "./sources";
import "./modules.css";

const steps = [
  ["opened_employer_site", "Opened"],
  ["applied_self_reported", "Applied"],
  ["interview", "Interview"],
  ["offer", "Offer"],
  ["declined", "Declined"],
  ["withdrawn", "Withdrawn"],
];
export type Application = {
  id: string;
  jobId: string;
  title: string;
  employer: string;
  status: string;
  occurredAt: string;
};
type SearchEntry = {
  id: string;
  name: string;
  filters: { q: string; location: string };
  alertsEnabled: boolean;
};
const external = (r: Role) =>
  r.id.startsWith("remotive-") || r.id.startsWith("himalayas-");
const label = (key: string) =>
  steps.find((s) => s[0] === key)?.[1] ?? key.replaceAll("_", " ");
const provider = (r: Role) =>
  r.id.startsWith("himalayas-") ? "Himalayas" : "Remotive";
const official = (id: string) => /^[0-9a-f-]{36}$/i.test(id);
const openLink = (r: Role) => {
  const url = safeExternalUrl(r.sourceUrl);
  if (!url?.startsWith("https://")) return;
  if (!external(r)) return url;
  const domain = new URL(url).hostname.replace(/^www\./, "");
  if (
    domain ===
    (r.id.startsWith("himalayas-") ? "himalayas.app" : "remotive.com")
  )
    return r.sourceUrl;
};

function Tracker({
  items,
  store,
}: {
  items: Application[];
  store: (v: Application[]) => void;
}) {
  const { notify } = useWorkspace(),
    client = useQueryClient();
  const [waiting, set] = useState(""),
    event = useRef<{ key: string; id: string } | null>(null);
  async function change(a: Application, status: string) {
    set(a.id);
    try {
      if (!official(a.jobId))
        store(
          items
            .filter((i) => !official(i.jobId))
            .map((i) =>
              i.id === a.id
                ? { ...a, status, occurredAt: new Date().toISOString() }
                : i,
            ),
        );
      else {
        const key = a.id + status;
        if (event.current?.key !== key)
          event.current = { key, id: crypto.randomUUID() };
        await api("/me/applications/" + a.id + "/events", "POST", {
          eventType: status,
          eventKey: event.current.id,
        });
        event.current = null;
        await client.invalidateQueries({ queryKey: ["experience"] });
      }
      notify("Recorded as " + label(status));
    } catch (e) {
      notify(message(e));
    } finally {
      set("");
    }
  }
  return (
    <div className="rs-stack">
      <p>
        Open a listing to start tracking it. Mark it applied only after you
        submit the application on the hiring site.
      </p>
      {!items.length && (
        <div className="rs-empty">No applications tracked yet.</div>
      )}
      {items.map((a) => (
        <section key={a.id} className="rs-box">
          <div className="rs-row rs-wrap">
            <div className="rs-grow">
              <small>
                {a.employer} ·{" "}
                {official(a.jobId) ? "Account" : "On this device"}
              </small>
              <h2>{a.title}</h2>
            </div>
            <span className="rs-chip">{label(a.status)}</span>
          </div>
          <div className="rs-row rs-wrap">
            {steps
              .slice(1)
              .filter(([s]) =>
                a.status === "opened_employer_site"
                  ? s === "applied_self_reported"
                  : s !== a.status,
              )
              .map(([s, v]) => (
                <button
                  className="rs-button"
                  disabled={!!waiting}
                  key={s}
                  onClick={() => void change(a, s)}
                >
                  {s === "applied_self_reported"
                    ? "I submitted my application"
                    : v}
                </button>
              ))}
            {!official(a.jobId) && (
              <button
                className="rs-subtle"
                onClick={() =>
                  store(
                    items.filter((i) => !official(i.jobId) && i.id !== a.id),
                  )
                }
              >
                Remove
              </button>
            )}
          </div>
        </section>
      ))}
    </div>
  );
}
function JobPanel({
  role,
  saved,
  save,
  track,
  tracked,
  view,
}: {
  role: Role;
  saved: boolean;
  save: () => Promise<void>;
  track: () => void;
  tracked: boolean;
  view: () => void;
}) {
  const details = useAccount<Role>("/jobs/" + role.id, !external(role)),
    { ask, attach, notify } = useWorkspace(),
    client = useQueryClient();
  const [busy, set] = useState(false),
    [opened, setOpened] = useState("");
  const [key] = useState(() => crypto.randomUUID());
  const r = details.data ? { ...role, ...details.data } : role,
    url = openLink(r),
    isPublic = external(r);
  const context =
    r.title +
    " at " +
    r.employer +
    " · " +
    r.locationText +
    " · " +
    (r.description ?? "").slice(0, 800);
  useEffect(() => {
    attach(
      isPublic
        ? { surface: "jobs", label: context }
        : { surface: "job", resourceId: r.id, label: context },
    );
    return () => attach(null);
  }, [context, isPublic, attach, r.id]);
  async function start() {
    set(true);
    try {
      const data = await api<{ url: string }>(
        "/jobs/" + role.id + "/open",
        "POST",
        { eventKey: key },
      );
      const next = safeExternalUrl(data.url);
      if (!next?.startsWith("https://")) throw Error();
      setOpened(next);
      await client.invalidateQueries({ queryKey: ["experience"] });
    } catch (e) {
      notify(message(e));
    } finally {
      set(false);
    }
  }
  return (
    <section className="rs-box rs-role-info">
      <div className="rs-row">
        <i className="rs-monogram">{r.employer.slice(0, 1)}</i>
        <b className="rs-grow">{r.employer}</b>
        <button
          className="rs-icon"
          onClick={() => void save()}
          aria-label={saved ? "Unsave job" : "Save job"}
          aria-pressed={saved}
        >
          <Bookmark size={20} fill={saved ? "currentColor" : "none"} />
        </button>
      </div>
      <h2>{r.title}</h2>
      <p>
        {r.locationText || "Check location on the listing"} ·{" "}
        {r.workMode || "Work mode unspecified"}
        {r.seniority && " · " + r.seniority}
      </p>
      {r.description && <p>{r.description}</p>}
      {!!r.skills?.length && (
        <div className="rs-row rs-wrap">
          {r.skills.map((s, i) => (
            <span className="rs-chip" key={i}>
              {s.name}
            </span>
          ))}
        </div>
      )}
      {r.eligibleCountries?.length ? (
        <p>Listed countries · {r.eligibleCountries.join(", ")}</p>
      ) : null}
      <div className="rs-row rs-wrap">
        {details.isLoading ? (
          <p>Checking the listing…</p>
        ) : details.isError ? (
          <button className="rs-button" onClick={() => void details.refetch()}>
            Retry job details
          </button>
        ) : r.available === false ||
          (isPublic ? !url || !r.available : !r.canApply) ? (
          <p>This listing is unavailable.</p>
        ) : isPublic || opened ? (
          <a
            className="rs-primary"
            target="_blank"
            rel="noopener noreferrer"
            onClick={isPublic ? track : undefined}
            href={opened || url}
          >
            View &amp; apply <ArrowUpRight size={17} />
          </a>
        ) : (
          <button className="rs-primary" disabled={busy} onClick={start}>
            Get application link
          </button>
        )}
        <button
          className="rs-button"
          onClick={() =>
            ask(
              "Help me prepare for this role. Ask about my skills before suggesting a study plan.",
            )
          }
        >
          <Sparkles size={15} /> Prepare
        </button>
        {tracked && (
          <button className="rs-button" onClick={view}>
            Update status
          </button>
        )}
      </div>
      <small>
        Applications are completed externally. Check eligibility on the listing.
        ReasonAI sends no résumé or contact details.
      </small>
      {url && (
        <p className="rs-credit">
          Source ·{" "}
          <a href={url} rel="noopener noreferrer" target="_blank">
            {isPublic ? provider(r) : r.employer} ↗
          </a>
          {r.id.startsWith("remotive-") && " · Listings delayed 24 hours"}
        </p>
      )}
    </section>
  );
}
export function Jobs() {
  const params = useSearchParams();
  return (
    <Board
      key={params.toString()}
      q={params.get("q") ?? ""}
      id={params.get("id") ?? ""}
      initial={
        params.get("tab") === "applications" ? "Applications" : "Explore"
      }
    />
  );
}
function Board({ q, id, initial }: { q: string; id: string; initial: string }) {
  const { user } = useAuth(),
    { platform, notify } = useWorkspace(),
    client = useQueryClient();
  const [tab, switchTab] = useState(initial),
    [query, type] = useState(q),
    [region, locate] = useState(""),
    [selected, select] = useState(id);
  const [offset, page] = useState(0),
    [filter, filterBy] = useState(q),
    [location, setLocation] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const [saved, bookmark] = useLocal<string[]>("saved-jobs", []),
    [tracked, update] = useLocal<Application[]>("applications", []);
  const publicJobs = usePublic<Role>("jobs"),
    online = platform && !!user,
    savedTab = tab === "Saved";
  useEffect(() => {
    const timeout = setTimeout(() => {
      filterBy(query);
      setLocation(region);
      page(0);
    }, 300);
    return () => clearTimeout(timeout);
  }, [query, region]);
  const search = useAccount<{ items: Role[]; nextOffset: number | null }>(
    "/jobs?" +
      new URLSearchParams({
        q: filter,
        location,
        saved: String(savedTab),
        offset: String(offset),
      }),
  );
  const searches = useAccount<SearchEntry[]>("/me/saved-searches");
  const applications = useAccount<Application[]>("/me/applications");
  const fromLink = useAccount<Role>("/jobs/" + id, official(id));
  const [now] = useState(() => Date.now());
  const roles = [
    ...(search.data?.items ?? []),
    ...(publicJobs.data ?? []).filter(
      (r) =>
        (!savedTab || saved.includes(r.id)) &&
        (!r.expiry || r.expiry > now) &&
        (
          r.title +
          " " +
          r.employer +
          " " +
          (r.skills ?? []).map((s) => s.name).join(" ")
        )
          .toLowerCase()
          .includes(filter.toLowerCase().trim()) &&
        r.locationText.toLowerCase().includes(location.trim().toLowerCase()),
    ),
  ];
  const chosen =
    roles.find((r) => r.id === selected) ??
    (id === selected ? fromLink.data : undefined) ??
    roles[0];
  const items = [...(applications.data ?? []), ...tracked];
  const waiting = search.isLoading || publicJobs.isLoading;
  const marked = (r: Role) => !!r.saved || saved.includes(r.id);
  async function save(r: Role) {
    try {
      if (external(r))
        bookmark(
          marked(r) ? saved.filter((s) => s !== r.id) : [r.id, ...saved],
        );
      else {
        await api("/me/saved-jobs/" + r.id, r.saved ? "DELETE" : "PUT");
        await client.invalidateQueries({ queryKey: ["experience"] });
      }
      notify(
        marked(r)
          ? "Bookmark removed"
          : external(r)
            ? "Job saved on this device"
            : "Job saved",
      );
    } catch (e) {
      notify(message(e));
    }
  }
  function track() {
    if (tracked.some((a) => a.jobId === chosen.id)) return;
    update([
      {
        id: chosen.id,
        jobId: chosen.id,
        title: chosen.title,
        employer: chosen.employer,
        status: "opened_employer_site",
        occurredAt: new Date().toISOString(),
      },
      ...tracked,
    ]);
  }
  async function alertSearch(entry?: SearchEntry) {
    try {
      const name = [query, region].filter(Boolean).join(" · ").slice(0, 150);
      const path = "/me/saved-searches/" + (entry?.id ?? crypto.randomUUID());
      await api(
        path,
        entry ? "DELETE" : "PUT",
        entry
          ? undefined
          : {
              name,
              filters: { q: query, location: region },
              alertsEnabled: true,
            },
      );
      await searches.refetch();
      notify(
        entry
          ? "Search removed"
          : "Search saved. Enable job notifications for alerts.",
      );
    } catch (e) {
      notify(message(e));
    }
  }
  return (
    <section className="rs-module">
      <div className="rs-kicker">Opportunities</div>
      <h1>Find your next role</h1>
      <div className="rs-row rs-wrap rs-quick">
        {["Explore", "Saved", "Applications"].map((t) => (
          <button
            className="rs-chip"
            key={t}
            aria-pressed={t === tab}
            onClick={() => {
              switchTab(t);
              page(0);
              select("");
            }}
          >
            {t}
          </button>
        ))}
        {user && (
          <Link className="rs-subtle" href="/profile">
            My profile ↗
          </Link>
        )}
      </div>
      {tab === "Applications" ? (
        <Tracker items={items} store={update} />
      ) : (
        <>
          <div className="rs-row rs-filters">
            <label className="rs-search">
              <Search size={17} />
              <input
                aria-label="Job search"
                maxLength={120}
                placeholder="Title, skill or company"
                value={query}
                onChange={(e) => type(e.target.value)}
              />
            </label>
            <label className="rs-search">
              <MapPin size={17} />
              <input
                aria-label="Location"
                placeholder="Location"
                value={region}
                maxLength={120}
                onChange={(e) => locate(e.target.value)}
              />
            </label>
            {online && (query.trim() || region.trim()) && (
              <button className="rs-button" onClick={() => void alertSearch()}>
                Save search
              </button>
            )}
          </div>
          {searches.data?.map((e) => (
            <div className="rs-row" key={e.id}>
              <button
                className="rs-subtle"
                onClick={() => {
                  type(e.filters.q);
                  locate(e.filters.location);
                }}
              >
                {e.name}
              </button>
              <button className="rs-subtle" onClick={() => void alertSearch(e)}>
                Remove
              </button>
            </div>
          ))}
          {fromLink.isError && (
            <p role="alert">This job link is no longer available.</p>
          )}
          {search.isError || publicJobs.isError ? (
            <button
              className="rs-button"
              onClick={() => {
                void publicJobs.refetch();
                if (online) void search.refetch();
              }}
            >
              Retry missing listings
            </button>
          ) : null}
          {waiting && !roles.length ? (
            <p role="status">Checking open roles…</p>
          ) : !chosen ? (
            <div className="rs-empty">
              <h2>
                {savedTab ? "No matching saved roles" : "No matching roles"}
              </h2>
              <p>
                Only currently listed roles appear here. Check location
                restrictions before applying.
              </p>
              <button
                className="rs-button"
                onClick={() => {
                  switchTab("Explore");
                  type("");
                  locate("");
                  void publicJobs.refetch();
                }}
              >
                Explore open roles
              </button>
            </div>
          ) : (
            <div className="rs-jobs">
              <div className="rs-results">
                {roles.map((r) => (
                  <button
                    aria-pressed={chosen.id === r.id}
                    className="rs-job"
                    key={r.id}
                    onClick={() => {
                      select(r.id);
                      if (window.innerWidth < 800)
                        panel.current?.scrollIntoView({ block: "start" });
                    }}
                  >
                    <i className="rs-monogram">{r.employer[0]}</i>
                    <span>
                      <strong>{r.title}</strong>
                      <small>
                        {r.employer} · {ago(r.sourcePublishedAt)}
                      </small>
                      <small>{r.locationText || r.workMode}</small>
                    </span>
                    {marked(r) && <Check size={15} />}
                  </button>
                ))}
                {offset > 0 && (
                  <button className="rs-button" onClick={() => page(0)}>
                    First page
                  </button>
                )}
                {search.data?.nextOffset != null && (
                  <button
                    className="rs-button"
                    onClick={() => page(search.data!.nextOffset!)}
                  >
                    Next page
                  </button>
                )}
              </div>
              <div ref={panel}>
                <JobPanel
                  key={chosen.id}
                  role={chosen}
                  saved={marked(chosen)}
                  save={() => save(chosen)}
                  track={track}
                  tracked={items.some((a) => a.jobId === chosen.id)}
                  view={() => switchTab("Applications")}
                />
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
