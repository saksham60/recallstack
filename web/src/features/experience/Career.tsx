"use client";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FileText, Upload } from "lucide-react";
import {
  api,
  message,
  split,
  useAccount,
  useLocal,
  useWorkspace,
} from "./client";
import "./modules.css";

type Details = {
  name?: string;
  email?: string;
  phone?: string;
  headline?: string;
  skills?: string[];
};
type Career = {
  targetRoles: string[];
  preferredLocations: string[];
  workModes: string[];
  personalizationEnabled: boolean;
  details: Details;
  updatedAt?: string;
};
type Resume = {
  id: string;
  versionNumber: number;
  active?: boolean;
  suggestedFields: Details;
  confirmedFields?: Details;
  extractionStatus: string;
};
const initial = {
  targetRoles: [],
  preferredLocations: [],
  workModes: [],
  personalizationEnabled: false,
  details: {},
};
function fields(d: Details) {
  return {
    name: d.name ?? "",
    phone: d.phone ?? "",
    email: d.email ?? "",
    headline: d.headline ?? "",
    skills: d.skills?.join(", ") ?? "",
  };
}
function CareerForm({
  current,
  device,
}: {
  current: Career;
  device: (x: Career) => boolean;
}) {
  const { notify, platform, ask } = useWorkspace(),
    client = useQueryClient(),
    versions = useAccount<Resume[]>("/me/resumes");
  const [target, role] = useState(current.targetRoles.join(", ")),
    [areas, place] = useState(current.preferredLocations.join(", ")),
    [modes, choose] = useState(current.workModes);
  const [on, toggle] = useState(current.personalizationEnabled),
    [draft, edit] = useState(fields(current.details));
  const [review, pick] = useState<Resume | null>(null),
    [error, report] = useState(""),
    [busy, lock] = useState(false);
  async function run(action: () => Promise<void>) {
    lock(true);
    report("");
    try {
      await action();
    } catch (e) {
      report(message(e));
    } finally {
      lock(false);
    }
  }
  function start(r: Resume | null) {
    pick(r);
    edit(
      fields(
        r ? (r.confirmedFields ?? r.suggestedFields ?? {}) : current.details,
      ),
    );
  }
  async function upload(file: File) {
    if (file.size > 1048576 || !file.size) {
      report("Choose a nonempty PDF, DOCX or text file up to 1 MiB.");
      return;
    }
    const res = await api<Resume>("/me/resumes", "POST", file);
    start(res);
    await versions.refetch();
  }
  async function save() {
    const { skills, ...raw } = draft;
    const details = {
      ...Object.fromEntries(
        Object.entries(raw)
          .filter(([, s]) => s.trim())
          .map(([k, s]) => [k, s.trim()]),
      ),
      skills: split(skills),
    };
    const next = {
      targetRoles: split(target),
      preferredLocations: split(areas),
      workModes: modes,
      personalizationEnabled: on,
      details: platform ? details : {},
    };
    if (!platform) {
      if (!device(next)) return;
      notify("Goals saved on this device");
      return;
    }
    if (review) {
      await api(
        "/me/resumes/" + review.id + "/confirmation",
        "PUT",
        Object.fromEntries(
          Object.entries(details).filter(
            ([, v]) => !Array.isArray(v) || v.length,
          ),
        ),
      );
      pick(null);
      notify("Résumé details confirmed");
    } else {
      await api("/me/career", "PUT", next);
      notify("Career profile saved");
    }
    await client.invalidateQueries({ queryKey: ["experience"] });
  }
  async function download(id: string) {
    const blob = await api<Blob>("/me/resumes/" + id + "/file");
    const href = URL.createObjectURL(blob),
      link = document.createElement("a");
    link.href = href;
    link.download =
      "resume." +
      (blob.type === "application/pdf"
        ? "pdf"
        : blob.type === "text/plain"
          ? "txt"
          : "docx");
    link.click();
    setTimeout(() => URL.revokeObjectURL(href), 5000);
  }
  return (
    <section className="rs-module rs-box">
      <h2>Career goals</h2>
      <fieldset disabled={busy}>
        {platform && (
          <>
            <p>
              Upload a résumé, then review the details before adding them to
              your profile. Files stay private.
            </p>
            <label className="rs-upload">
              <Upload size={17} /> Add résumé · PDF, DOCX or TXT up to 1 MiB
              <input
                type="file"
                accept=".pdf,.docx,.txt"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void run(() => upload(file));
                  e.target.value = "";
                }}
              />
            </label>
            {versions.data?.map((r) => (
              <div className="rs-row rs-wrap rs-file" key={r.id}>
                <FileText size={16} /> v{r.versionNumber}{" "}
                {r.active ? "· Active" : ""}
                <button className="rs-subtle" onClick={() => start(r)}>
                  Review
                </button>
                <button
                  className="rs-subtle"
                  onClick={() => void run(() => download(r.id))}
                >
                  Download
                </button>
                <button
                  className="rs-subtle"
                  onClick={() => {
                    if (
                      window.confirm(
                        "Delete this résumé file? Confirmed profile fields will stay.",
                      )
                    )
                      void run(async () => {
                        await api("/me/resumes/" + r.id, "DELETE");
                        if (review?.id === r.id) start(null);
                        await versions.refetch();
                      });
                  }}
                >
                  Delete
                </button>
              </div>
            ))}
            {review && (
              <p role="status">
                {review.extractionStatus === "failed"
                  ? "No fields could be extracted. Enter the details you want to keep."
                  : "Review each suggestion. Clear anything you don’t want to add."}
              </p>
            )}
            <details open={!!review || undefined}>
              <summary>
                {review ? "Review résumé" : "Contact and skills"}
              </summary>
              {(["name", "phone", "email", "headline", "skills"] as const).map(
                (k) => (
                  <label key={k}>
                    {k === "skills" ? "Skills, separated by commas" : k}
                    <input
                      type={k === "email" ? "email" : "text"}
                      value={draft[k]}
                      onChange={(e) => edit({ ...draft, [k]: e.target.value })}
                    />
                  </label>
                ),
              )}
            </details>
          </>
        )}
        {!review && (
          <>
            {!platform && (
              <p>
                Save your goals on this device. Private résumé uploads require
                account sync.
              </p>
            )}
            <label>
              Target roles
              <input
                value={target}
                onChange={(e) => role(e.target.value)}
                placeholder="Backend engineer, ML engineer"
              />
            </label>
            <label>
              Preferred locations
              <input
                value={areas}
                onChange={(e) => place(e.target.value)}
                placeholder="Lucknow, Noida"
              />
            </label>
            <div className="rs-row rs-wrap">
              {["remote", "hybrid", "onsite"].map((v) => (
                <button
                  key={v}
                  className="rs-chip"
                  aria-pressed={modes.includes(v)}
                  onClick={() =>
                    choose(
                      modes.includes(v)
                        ? modes.filter((i) => i !== v)
                        : [...modes, v],
                    )
                  }
                >
                  {v}
                </button>
              ))}
            </div>
            <label className="rs-check">
              <input
                type="checkbox"
                checked={on}
                onChange={() => toggle(!on)}
              />{" "}
              {platform
                ? "Personalize coaching with my goals and practice"
                : "Include target roles when I ask ReasonAI a question"}
            </label>
          </>
        )}
        <div className="rs-row rs-wrap">
          <button className="rs-primary" onClick={() => void run(save)}>
            {busy
              ? "Working…"
              : review
                ? "Confirm selected details"
                : platform
                  ? "Save goals"
                  : "Save on device"}
          </button>
          {review ? (
            <button className="rs-button" onClick={() => start(null)}>
              Cancel review
            </button>
          ) : (
            <button
              className="rs-button"
              onClick={() =>
                ask(
                  "Help me choose a target role. Ask about my interests first.",
                )
              }
            >
              Help me choose
            </button>
          )}
          {!review && (
            <button
              className="rs-subtle"
              onClick={() => {
                if (
                  window.confirm(
                    platform
                      ? "Forget practice evidence and pause personalization? Saved work will stay."
                      : "Clear goals on this device?",
                  )
                )
                  void run(async () => {
                    if (platform) {
                      await api("/me/career/evidence", "DELETE");
                      toggle(false);
                      await client.invalidateQueries({
                        queryKey: ["experience"],
                      });
                    } else {
                      if (!device(initial)) return;
                      role("");
                      place("");
                      choose([]);
                      toggle(false);
                    }
                    notify("Personalization paused");
                  });
              }}
            >
              {platform ? "Forget practice history" : "Clear goals"}
            </button>
          )}
        </div>
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
export function CareerPanel() {
  const { platform } = useWorkspace(),
    career = useAccount<Career>("/me/career"),
    [local, set, ready] = useLocal<Career>("goals", initial);
  if (!ready || career.isLoading) return <p>Loading goals…</p>;
  if (career.isError)
    return (
      <button className="rs-button" onClick={() => void career.refetch()}>
        Retry career profile
      </button>
    );
  return (
    <CareerForm
      key={career.data?.updatedAt ?? "goals"}
      current={platform ? (career.data ?? initial) : local}
      device={set}
    />
  );
}
