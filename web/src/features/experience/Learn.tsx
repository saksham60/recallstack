"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  RotateCcw,
  Search,
  Sparkles,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/features/auth";
import { api, message, useAccount, useLocal, useWorkspace } from "./client";
import { grid, initial, labs, lessons, replay, type Simulation } from "./labs";
import "./modules.css";

type LabRecord = { version: number; state: Simulation };
const back = (
  <Link className="rs-back" href="/learn">
    <ArrowLeft size={15} /> All learning
  </Link>
);
function Lab({ index }: { index: number }) {
  const lab = labs[index],
    { platform } = useWorkspace(),
    { user } = useAuth();
  const remote = useAccount<LabRecord>("/learn/labs/" + lab.id);
  const [stored, save] = useLocal<Simulation>("lab:" + lab.id, initial);
  if (remote.isLoading) return <p>Loading your last save…</p>;
  if (remote.isError)
    return (
      <div>
        {back}
        <p>Couldn’t load your saved lab.</p>
        <button className="rs-button" onClick={() => void remote.refetch()}>
          Retry
        </button>
      </div>
    );
  return (
    <Practice
      key={lab.id}
      lab={lab}
      remote={!!user && platform}
      record={remote.data ?? { version: 0, state: stored }}
      save={save}
    />
  );
}

function Practice({
  lab,
  remote,
  record,
  save,
}: {
  lab: (typeof labs)[number];
  remote: boolean;
  record: LabRecord;
  save: (s: Simulation) => void;
}) {
  const [s, set] = useState(record.state),
    [version, setVersion] = useState(record.version);
  const [busy, setBusy] = useState(false),
    [feedback, tell] = useState(""),
    [answer, predict] = useState(""),
    [trace, show] = useState(0);
  const [sequence, type] = useState(s.accesses.join(" "));
  const { attach, ask, notify } = useWorkspace(),
    client = useQueryClient();
  const update = (v: Partial<Simulation>) => {
    tell("");
    set({ ...s, ...v });
  };
  const reads = Math.round(s.rps * (1 - s.hitRate)),
    world = grid(s);
  const metric =
    lab.id === "short-links"
      ? s.rps +
        " RPS · " +
        Math.round(s.hitRate * 100) +
        "% hit rate · " +
        reads +
        " DB reads/s"
      : lab.id === "gridworld"
        ? "γ " + s.gamma + " · " + s.steps + " updates"
        : lab.id === "eviction-strategy"
          ? "capacity " + s.capacity + " · " + s.accesses.join(" ")
          : "invalidate(key) then write(key, value) · step " + trace;
  useEffect(() => {
    attach({
      surface: "lab",
      exercise: lab.id,
      label: lab.name + " · " + metric,
    });
    return () => attach(null);
  }, [attach, lab, metric]);
  async function store() {
    setBusy(true);
    tell("");
    try {
      if (remote) {
        const row = await api<LabRecord>("/learn/labs/" + lab.id, "PUT", {
          state: s,
          expectedVersion: version,
        });
        setVersion(row.version);
        await client.invalidateQueries({
          queryKey: ["experience"],
          refetchType: "none",
        });
      } else save(s);
      notify(remote ? "Saved to your account" : "Saved on this device");
    } catch (e) {
      tell(message(e));
    } finally {
      setBusy(false);
    }
  }
  const race = [
    "The cache contains A. The database also contains A.",
    "Writer evicts A before committing B.",
    "Reader misses the cache and reads A from the database.",
    "Writer commits B. The delayed reader puts A back in the cache.",
  ];
  const valid =
    s.accesses.length > 0 &&
    s.accesses.length <= 100 &&
    s.accesses.every((k) => k.length <= 32);
  return (
    <section className="rs-module rs-narrow">
      {back}
      <div className="rs-kicker">{lab.area}</div>
      <h1>{lab.name}</h1>
      <p>{lab.question}</p>
      <div className="rs-box rs-lab">
        {lab.id === "short-links" && (
          <>
            <div className="rs-diagram">
              {[
                "Client",
                "API Gateway",
                "Redirect API",
                ...(s.hitRate ? ["Redis"] : []),
                "PostgreSQL",
              ].map((n) => (
                <button
                  key={n}
                  onClick={() =>
                    ask("What can fail at " + n + " under this load?")
                  }
                >
                  {n}
                </button>
              ))}
            </div>
            <div className="rs-stat">
              <strong>{reads.toLocaleString("en-US")}</strong> database reads /
              second
            </div>
            <label>
              Traffic <b>{s.rps.toLocaleString("en-US")} req/s</b>
              <input
                type="range"
                min="1000"
                max="50000"
                step="1000"
                value={s.rps}
                onChange={(e) => update({ rps: +e.target.value })}
              />
            </label>
            <label>
              Cache hits <b>{Math.round(s.hitRate * 100)}%</b>
              <input
                type="range"
                min="0"
                max="100"
                value={Math.round(s.hitRate * 100)}
                onChange={(e) => update({ hitRate: +e.target.value / 100 })}
              />
            </label>
            <button
              className="rs-button"
              onClick={() => update({ hitRate: s.hitRate ? 0 : 0.9 })}
            >
              {s.hitRate ? "Remove cache" : "Try Redis at 90% hits"}
            </button>
            <p>
              Assume one database read per miss. A five-minute TTL caps the
              usual lifetime of stale entries. What if a delayed read refills
              the cache after invalidation?
            </p>
            <Link href="/learn?lab=review-a-change">Reproduce the race ↗</Link>
          </>
        )}
        {lab.id === "gridworld" && (
          <>
            <div className="rs-gridworld">
              {world.values.map((v, i) => (
                <div
                  key={i}
                  style={{
                    background: "rgba(167,139,250," + (0.07 + v * 0.4) + ")",
                  }}
                >
                  {i === 15 ? (
                    <b>Goal +1</b>
                  ) : (
                    <>
                      <b>{world.arrows[i] || "·"}</b>
                      {v.toFixed(2)}
                    </>
                  )}
                </div>
              ))}
            </div>
            <label>
              Discount γ <b>{s.gamma.toFixed(2)}</b>
              <input
                type="range"
                min="0"
                max="1"
                step=".05"
                value={s.gamma}
                onChange={(e) => update({ gamma: +e.target.value })}
              />
            </label>
            <div className="rs-row rs-wrap">
              <button
                className="rs-primary"
                disabled={s.steps >= 40}
                onClick={() => update({ steps: s.steps + 1 })}
              >
                Step Bellman update
              </button>
              <button
                className="rs-button"
                onClick={() => update({ steps: 0 })}
              >
                <RotateCcw size={15} /> Reset
              </button>
              <span>Step {s.steps}</span>
            </div>
            <p>
              Entering the goal earns 1. Every other move earns 0. Each update
              picks the largest immediate reward plus γ times the previous value
              of the next square. Tied arrows are equally good.
            </p>
          </>
        )}
        {lab.id === "eviction-strategy" && (
          <>
            <div className="rs-diagram">
              {[
                "RedirectService",
                "LinkCache",
                "EvictionPolicy",
                "LRU / FIFO",
              ].map((n) => (
                <button
                  key={n}
                  onClick={() =>
                    ask(
                      "Explain the responsibility of " +
                        n +
                        " and show the interface.",
                    )
                  }
                >
                  {n}
                </button>
              ))}
            </div>
            <label>
              Requests in order
              <input
                maxLength={350}
                value={sequence}
                onChange={(e) => {
                  type(e.target.value);
                  update({
                    accesses: e.target.value
                      .trim()
                      .split(/[\s,]+/)
                      .filter(Boolean),
                  });
                }}
              />
            </label>
            <label>
              Capacity <b>{s.capacity}</b>
              <input
                type="range"
                min={1}
                max={8}
                value={s.capacity}
                onChange={(e) => update({ capacity: +e.target.value })}
              />
            </label>
            {valid ? (
              <div className="rs-traces">
                {[true, false].map((lru) => (
                  <div key={String(lru)}>
                    <h3>{lru ? "LRU" : "FIFO"}</h3>
                    {replay(s, lru).map((row, i) => (
                      <div key={i}>
                        <b>
                          {row.key} · {row.hit ? "hit" : "miss"}
                        </b>
                        <code>{row.keys.join("  ")}</code>
                        <small>
                          {row.evicted ? "Out · " + row.evicted : "—"}
                        </small>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            ) : (
              <p role="alert">Enter 1–100 keys, each at most 32 characters.</p>
            )}
            <p>
              LRU moves each hit to the back. FIFO only changes order on
              insertion. Which policy rewards repeated access?
            </p>
          </>
        )}
        {lab.id === "review-a-change" && (
          <>
            <pre>
              {
                "async function update(key, value) {\n  await cache.delete(key)\n  await database.write(key, value)\n}"
              }
            </pre>
            <h3>What could go wrong?</h3>
            {[
              "A reader could put the old value back",
              "The two awaits prevent a race",
              "The cache can never refill",
            ].map((a) => (
              <button
                className="rs-choice"
                key={a}
                aria-pressed={a === answer}
                onClick={() => predict(a)}
              >
                {a}
              </button>
            ))}
            {answer && (
              <p>
                {answer.startsWith("A reader")
                  ? "Correct. Trace the delayed read below."
                  : "These awaits order only the writer. A reader can still run between them."}
              </p>
            )}
            <div className="rs-scenario">
              <b>{trace + 1} / 4</b>
              <p>{race[trace]}</p>
              <button
                className="rs-button"
                onClick={() => show((trace + 1) % 4)}
              >
                {trace === 3 ? "Replay" : "Next event"}
              </button>
            </div>
            {trace === 3 && (
              <p>
                Commit first, then invalidate. To block an older in-flight read
                from repopulating the key, guard cache fills with a version
                check. Test both event orders.
              </p>
            )}
          </>
        )}
      </div>
      <label>
        Your explanation
        <textarea
          rows={3}
          maxLength={12000}
          value={s.notes}
          placeholder="What changed your prediction?"
          onChange={(e) => update({ notes: e.target.value })}
        />
      </label>
      <div className="rs-row rs-wrap">
        <button
          disabled={busy || !valid}
          className="rs-primary"
          onClick={store}
        >
          {remote ? "Save practice" : "Save on device"}
        </button>
        <button
          className="rs-button"
          onClick={() => ask("Give me one hint about this exercise.")}
        >
          <Sparkles size={16} /> Ask for a hint
        </button>
      </div>
      {feedback && <p role="alert">{feedback}</p>}
    </section>
  );
}
function Lesson({ index }: { index: number }) {
  const lesson = lessons[index],
    { attach, ask } = useWorkspace(),
    [answer, pick] = useState(-1);
  useEffect(() => {
    attach({ surface: "learn", label: lesson.name + " · " + lesson.body });
    return () => attach(null);
  }, [lesson, attach]);
  return (
    <section className="rs-module rs-narrow">
      {back}
      <div className="rs-kicker">{lesson.area}</div>
      <h1>{lesson.name}</h1>
      <p>{lesson.body}</p>
      <div className="rs-box">
        <h2>{lesson.problem}</h2>
        {lesson.choices.map((c, i) => (
          <button
            key={c}
            className="rs-choice"
            aria-pressed={answer === i}
            onClick={() => pick(i)}
          >
            {c}
            {answer === i && i === lesson.answer && <Check size={17} />}
          </button>
        ))}
        {answer >= 0 && (
          <p role="status">
            {answer === lesson.answer
              ? lesson.why
              : "Try again. Work through the example one step at a time."}
          </p>
        )}
      </div>
      <div className="rs-row rs-wrap">
        <Link className="rs-primary" href={"/learn?lab=" + lesson.next}>
          Try a related lab
        </Link>
        <button className="rs-button" onClick={() => ask(lesson.problem)}>
          Ask ReasonAI
        </button>
      </div>
    </section>
  );
}
export function Learn() {
  const params = useSearchParams(),
    { design } = useWorkspace(),
    [search, set] = useState("");
  const index = labs.findIndex((l) => l.id === params.get("lab")),
    lesson = lessons.findIndex((l) => l.id === params.get("lesson"));
  if (index >= 0) return <Lab key={index} index={index} />;
  if (lesson >= 0) return <Lesson key={lesson} index={lesson} />;
  const items = [
    ...labs.map((l) => ({ ...l, link: "/learn?lab=" + l.id })),
    ...lessons.map((l) => ({ ...l, link: "/learn?lesson=" + l.id })),
  ].filter((l) =>
    [l.name, l.question, l.terms, l.area]
      .join(" ")
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  return (
    <section className="rs-module">
      <div className="rs-kicker">Free library</div>
      <h1>Learn by doing</h1>
      <div className="rs-row rs-wrap rs-quick">
        <Link href="/dsa" className="rs-button">
          DSA practice <ArrowUpRight size={16} />
        </Link>
        {design && (
          <Link href="/system-design" className="rs-button">
            System Design <ArrowUpRight size={16} />
          </Link>
        )}
        <Link className="rs-button" href="/learn?lab=eviction-strategy">
          LLD <ArrowUpRight size={16} />
        </Link>
        <label className="rs-search">
          <Search size={16} />
          <input
            placeholder="Find a topic or lab"
            aria-label="Find a topic or lab"
            value={search}
            onChange={(e) => set(e.target.value)}
          />
        </label>
      </div>
      <div className="rs-library">
        {items.map((l) => (
          <Link key={l.id} className="rs-tile" href={l.link}>
            <div
              style={{ backgroundImage: "url(/briefs/" + l.tag + ".webp)" }}
            />
            <section>
              <small>
                {l.area} · {l.link.includes("lab=") ? "Lab" : "Lesson"}
              </small>
              <h2>{l.name}</h2>
              <p>{l.question}</p>
            </section>
          </Link>
        ))}
      </div>
      {!items.length && (
        <div className="rs-empty">
          <p>No matching lessons. Try a broader topic.</p>
          <button className="rs-button" onClick={() => set("")}>
            Clear search
          </button>
        </div>
      )}
    </section>
  );
}
