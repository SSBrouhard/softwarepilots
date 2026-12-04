import { exercises } from "./independent-check";
import { Hono } from "hono";
import { html } from "hono/html";
import { getCurriculumSections, getScenarioFromRegistry } from "@softwarepilots/shared";
import type { Env } from "../env";
import { extractSections, loadCurriculumForEnrollment } from "../lib/curriculum-store";
import { parseConceptsJson } from "../lib/spaced-repetition";
import { resolveLearningMap } from "./curriculum-progress";
import type { ClaimsMap } from "./curriculum-progress";

type Fragment = ReturnType<typeof html>;
type Progress = { profile: string; section_id: string; status: string; completed_at: string | null;
  claims_json: string; concepts_json: string; understanding_json: string };
type Submission = { id: string; module_id: string; exercise_id: string; submitted_at: string;
  scored_at: string | null; content_json: string; score_json: string | null };
type Simulation = { id: string; profile: string; scenario_id: string; status: string;
  started_at: string; completed_at: string | null; debrief_json: string | null };

function parse(raw: string | null): unknown {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return raw; }
}

// Render saved evidence as escaped text, including learner-authored code and output.
function evidence(value: unknown): Fragment {
  if (Array.isArray(value)) return html`<ul>${value.map(item => html`<li>${evidence(item)}</li>`)}</ul>`;
  if (value && typeof value === "object") return html`<dl>${Object.entries(value).map(([key, entry]) =>
    html`<dt>${key.replaceAll("_", " ")}</dt><dd>${evidence(entry)}</dd>`)}</dl>`;
  return html`<span class="value">${value == null ? "Unrecorded" : String(value)}</span>`;
}

function section(title: string, items: Fragment[], empty: string) {
  return html`<section><h2>${title}</h2>${items.length ? items : html`<p>${empty}</p>`}</section>`;
}

function date(value: string | null) { return value?.slice(0, 10) || "Date unrecorded"; }

export const transcript = new Hono<{ Bindings: Env }>();
transcript.get("/", async c => {
  const learner = c.get("learnerId" as never) as string;
  const db = c.env.DB;
  const [person, progress, submissions, simulations, actions, provenance, independent] = await Promise.all([
    db.prepare("SELECT display_name FROM learners WHERE id=?").bind(learner).first<{display_name: string}>(),
    db.prepare("SELECT profile,section_id,status,completed_at,claims_json,concepts_json,understanding_json FROM curriculum_progress WHERE learner_id=? ORDER BY profile, section_id").bind(learner).all<Progress>(),
    db.prepare("SELECT id,module_id,exercise_id,submitted_at,scored_at,content_json,score_json FROM submissions WHERE learner_id=? ORDER BY submitted_at,id").bind(learner).all<Submission>(),
    db.prepare("SELECT id,profile,scenario_id,status,started_at,completed_at,debrief_json FROM simulation_sessions WHERE learner_id=? ORDER BY started_at,id").bind(learner).all<Simulation>(),
    db.prepare(`SELECT e.session_id,e.event_data,e.created_at FROM simulation_events e JOIN simulation_sessions s ON s.id=e.session_id
      WHERE s.learner_id=? AND e.event_type='action' ORDER BY e.created_at,e.rowid`).bind(learner).all<{session_id:string;event_data:string;created_at:string}>(),
    db.prepare("SELECT kind,reference,profile,curriculum_version,content_hash,upstream_commit,recorded_at,assessment_json FROM assessment_evidence WHERE learner_id=? ORDER BY id")
      .bind(learner).all<{kind:string;reference:string;profile:string;curriculum_version:number|null;content_hash:string|null;upstream_commit:string|null;recorded_at:string;assessment_json:string}>(),
    db.prepare("SELECT week,profile,exercise,challenge_json,answers_json,points,completed_at FROM independent_checks WHERE learner_id=? AND completed_at IS NOT NULL AND attested=1 ORDER BY week")
      .bind(learner).all<{week:string;profile:string;exercise:keyof typeof exercises;challenge_json:string;answers_json:string;points:number;completed_at:string}>(),
  ]);
  const modules: Fragment[] = [], competencies: Fragment[] = [], assessments: Fragment[] = [];
  const performance: Fragment[] = [], work: Fragment[] = [];
  for (const profile of new Set(progress.results.map(row => row.profile))) {
    const rows = progress.results.filter(row => row.profile === profile);
    const pinned = await loadCurriculumForEnrollment(db, learner, profile);
    const sections = pinned ? extractSections(pinned.content) : getCurriculumSections(profile);
    const byId = new Map(rows.map(row => [row.section_id, row]));
    for (const moduleId of new Set(sections.map(s => s.module_id))) {
      const required = sections.filter(s => s.module_id === moduleId);
      if (!required.every(s => byId.get(s.id)?.status === "completed")) continue;
      const dates = required.map(s => byId.get(s.id)?.completed_at || "").sort();
      modules.push(html`<article><h3>${required[0].module_title}</h3><p>${profile} · ${required.length} sections · ${dates[0] ? date(dates[dates.length-1]) : "Completion date unrecorded"}</p></article>`);
    }
    for (const row of rows) {
      const title = sections.find(s => s.id === row.section_id)?.title || row.section_id;
      const source = `${profile} · ${row.section_id} · ${title}`;
      const claims = parse(row.claims_json) as ClaimsMap | null;
      const entries = Object.entries(claims || {}).filter(([,v]) => ["developing","solid","strong"].includes(v?.level));
      const map = entries.length ? await resolveLearningMap(db, profile, row.section_id, learner) : null;
      for (const [id, entry] of entries) {
        const claim = map?.core_claims.find(item => item.id === id);
        competencies.push(html`<article><h3>${claim?.statement || id}</h3><p>${entry.level} · ${source} · ${date(entry.timestamp)}</p></article>`);
      }
      for (const [name, entry] of Object.entries(parseConceptsJson(row.concepts_json))) {
        if (!["developing","solid","strong"].includes(entry.level)) continue;
        competencies.push(html`<article><h3>${name}</h3><p>${entry.level} · ${source} · Reviewed ${date(entry.last_reviewed)}</p></article>`);
      }
      const checks = parse(row.understanding_json);
      if (row.status === "completed" || (Array.isArray(checks) && checks.length)) {
        assessments.push(html`<article><h3>${source}</h3>${row.status === "completed" ? html`<p>Completed · ${date(row.completed_at)}</p>` : ""}
          ${evidence(checks ?? [])}</article>`);
      }
    }
  }
  for (const [index, attempt] of submissions.results.entries()) {
    const title = `${attempt.module_id} / ${attempt.exercise_id} · Submission ${index+1}`;
    assessments.push(html`<article><h3>${title}</h3>${attempt.score_json ? html`<p>Scored · ${date(attempt.scored_at)}</p>${evidence(parse(attempt.score_json))}` : "Awaiting a recorded score."}
      <p><a href="#submission-${index}">View practical work</a></p></article>`);
    work.push(html`<article id="submission-${index}"><h3>${title}</h3><p>Submitted · ${date(attempt.submitted_at)}</p>${evidence(parse(attempt.content_json))}</article>`);
  }
  for (const sim of simulations.results) {
    const title = getScenarioFromRegistry(sim.scenario_id)?.title || sim.scenario_id;
    performance.push(html`<article><h3>${title}</h3><p>${sim.profile} · ${sim.status} · Started ${date(sim.started_at)}
      ${sim.completed_at ? html` · Completed ${date(sim.completed_at)}` : ""}</p>${sim.debrief_json ? evidence(parse(sim.debrief_json)) : "No debrief recorded."}</article>`);
    const events = actions.results.filter(event => event.session_id === sim.id);
    if (events.length) work.push(html`<article><h3>${title} · Actions taken</h3><ol>${events.map(event =>
      html`<li>${event.created_at} UTC ${evidence(parse(event.event_data))}</li>`)}</ol></article>`);
  }
  c.header("Cache-Control","private, no-store");
  const generated = new Date().toISOString();
  const source = c.env.SOURCE_COMMIT || "Unrecorded";
  const download = c.req.query("export") === "html";
  if (download && (!/^[0-9a-f]{40}$/.test(source) || c.env.SOURCE_DIRTY)) {
    return c.text("A clean, commit-stamped build is required to export a verified record.", 503);
  }
  const placeholder = '<code id="transcript-sha256">' + "0".repeat(64) + "</code>";
  const page = String(await html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Personal learning transcript | Software Pilots</title><style>
    *{box-sizing:border-box}body{max-width:50rem;margin:auto;padding:clamp(1rem,5vw,3rem);font:1rem/1.55 system-ui;color:#172943;overflow-wrap:anywhere}
    header,section{border-bottom:1px solid #ccd6de;padding:1rem 0}h1,h2,h3{line-height:1.25}h3{font-size:1.04rem}p,dd{margin:.35rem 0}dt{text-transform:capitalize;font-weight:600}
    dd{padding-left:1rem}.value{white-space:pre-wrap}article+article{margin-top:1.4rem}nav{display:flex;justify-content:space-between;align-items:center}a,button{color:#194b8d}button{padding:.6rem;background:white;border:1px solid;border-radius:.4rem;font:inherit}
    @media print{nav{display:none}body{max-width:none;padding:0}h2,h3,dt{break-after:avoid}}
    </style></head><body><nav><a href="/dashboard">Dashboard</a><a href="/api/transcript?export=html" download>Export verifiable HTML</a><button onclick="window.print()">Print or save PDF</button></nav>
    <header><h1>Personal learning transcript</h1><p>${person?.display_name || "Learner"} · Software Pilots · Generated ${generated}</p></header>
    ${section("Completed modules",modules,"Modules appear when every section is complete.")}
    ${section("Demonstrated competencies",competencies,"No qualifying competency assessments recorded yet.")}
    ${section("Assessment results",assessments,"No tutor or exercise assessments recorded yet.")}
    ${section("Simulation performance",performance,"No simulation attempts recorded yet.")}
    ${section("Supporting practical work",work,"No exercise submissions or simulation actions recorded yet.")}
    ${section("Independent competency checks", independent.results.map(row=>html`<article><h3>${row.exercise} · ${row.points}/3</h3>
      <p>${row.profile} · Week of ${row.week} · Completed ${row.completed_at} UTC · Unaided work confirmed by learner; automatically scored.</p>
      <h4>Assigned data</h4>${evidence(parse(row.challenge_json))}<h4>Submitted answers</h4>${evidence(Object.fromEntries(
        exercises[row.exercise].prompts.map((label,i)=>[label,(parse(row.answers_json) as string[])[i]])))}</article>`),
      "No completed independent checks yet.")}
    <section><h2>Assessment provenance</h2><p>Versions are captured when the activity is recorded. Older records without a snapshot have unknown provenance.</p>
    ${provenance.results.map(row=>html`<article><h3>${row.kind} · ${row.reference}</h3><p>${row.recorded_at} UTC · ${row.profile} · Curriculum version ${row.curriculum_version ?? "unrecorded"}</p>
    <p>Upstream base: <code>${row.upstream_commit || "unrecorded"}</code><br>Curriculum content SHA-256: <code>${row.content_hash || "unrecorded"}</code></p>
    <details><summary>Assessment record</summary>${evidence(parse(row.assessment_json))}</details></article>`)}</section>
    <footer><h2>Export integrity</h2><p>Generated ${generated}<br>Fork source commit: <code>${source}</code>${c.env.SOURCE_DIRTY ? " (local changes)" : ""}</p>
    <p>HTML SHA-256: <code id="transcript-sha256">${"0".repeat(64)}</code></p>
    <p>Verify the exported HTML with <code>node scripts/verify-transcript.mjs FILE.html</code> from the fork. Keep a separate copy of this digest for comparison. A printed PDF displays the source HTML digest.</p></footer>
    </body></html>`);
  const bytes = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(page));
  const digest = Array.from(new Uint8Array(bytes), byte=>byte.toString(16).padStart(2,"0")).join("");
  if (download) c.header("Content-Disposition", `attachment; filename="software-pilots-${generated.slice(0,10)}-${digest.slice(0,12)}.html"`);
  return c.html(page.replace(placeholder, '<code id="transcript-sha256">'+digest+"</code>"));
});
