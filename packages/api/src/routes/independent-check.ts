import { Hono } from "hono";
import { html } from "hono/html";
import type { Env } from "../env";

interface LogRow { request: string; status: number; elapsed: number }
interface Attempt {
  week: string; exercise: string; token: string; profile: string; challenge_json: string; answers_json: string | null;
  points: number | null; completed_at: string | null;
}

export function weekOf(now: Date): string {
  const monday = new Date(now);
  monday.setUTCDate(now.getUTCDate() - (now.getUTCDay() + 6) % 7);
  return monday.toISOString().slice(0,10);
}

function createLog(): LogRow[] {
  const entropy = crypto.getRandomValues(new Uint32Array(16));
  const offset = entropy[0] % 700;
  const log = Array.from({length: 5}, (_, i) => ({
    request: `R-${offset + i + 100}`,
    status: 200, elapsed: 35 + entropy[i+1] % 180,
  }));
  const failed = entropy[6] % log.length;
  log[failed].status = 503;
  log[(failed + 1 + entropy[7] % 4) % log.length].elapsed = 400 + entropy[8] % 800;
  return log;
}

export function expectedAnswers(log: LogRow[]) {
  const successful = log.filter(row => row.status < 400);
  const slowest = successful.reduce((a,b) => a.elapsed > b.elapsed ? a : b);
  return [log.find(row => row.status === 503)!.request, slowest.request, String(slowest.elapsed)];
}

const logPrompts = ["Which request failed with a service error?", "Which successful request took longest?", "How many milliseconds did that successful request take?"];
interface BalanceRow { step: number; change: number }
export const exercises = {
  "Request log analysis v1": {
    description: "Read a request log and diagnose a failure and a slowdown.",
    headers: ["Request","HTTP status","Elapsed (ms)"],
    prompts: logPrompts,
    create: createLog,
    grade: (raw:string) => expectedAnswers(JSON.parse(raw)),
  },
  "Inventory reconciliation v1": {
    description: "Start with 20 units. Apply each signed inventory change in order and reconcile the ledger.",
    headers: ["Step","Change in units"],
    prompts: ["How many units remain after step 2?","At which step is inventory lowest?","How many units remain at the end?"],
    create: () => {
      const n = crypto.getRandomValues(new Uint8Array(5));
      const changes = [2+n[0]%5,2+n[2]%3,5+n[3]%5];
      changes.splice(n[4]%4,0,-(9+n[1]%4));
      return changes.map((change,i)=>({step:i+1,change}));
    },
    grade: (raw:string) => {
      let balance = 20;
      const totals = (JSON.parse(raw) as BalanceRow[]).map(row => balance += row.change);
      return [totals[1],totals.indexOf(Math.min(...totals))+1,totals[totals.length-1]].map(String);
    },
  },
};
type ExerciseName = keyof typeof exercises;
function scheduledExercise(week:string): ExerciseName {
  return Math.floor(Date.parse(week)/604800000)%2 === 0 ? "Request log analysis v1" : "Inventory reconciliation v1";
}
export const independentCheck = new Hono<{ Bindings: Env }>();
independentCheck.use("*", async (c,next) => { c.header("Cache-Control","private, no-store"); await next(); });

independentCheck.get("/", async c => {
  const learner = c.get("learnerId" as never) as string;
  const week = weekOf(new Date());
  const attempt = await c.env.DB.prepare("SELECT * FROM independent_checks WHERE learner_id=? AND week=?").bind(learner, week).first<Attempt>();
  const name = attempt?.exercise as ExerciseName || scheduledExercise(week);
  const task = exercises[name];
  const log: (LogRow|BalanceRow)[] = attempt ? JSON.parse(attempt.challenge_json) : [];
  const submitted: string[] = attempt?.answers_json ? JSON.parse(attempt.answers_json) : [];
  return c.html(html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Weekly independent check</title><style>body{max-width:42rem;margin:auto;padding:1.2rem;font:1rem/1.55 system-ui;color:#172943}td,th{padding:.4rem;text-align:left}label{display:block;margin:1rem 0}input:not([type=checkbox]){display:block;font:inherit;max-width:100%}button{font:inherit;padding:.5rem}a{color:#194b8d}</style></head>
    <body><a href="/dashboard">Dashboard</a><h1>Weekly independent check</h1>
    <p>Week of ${week} (UTC). ${task.description} You have one scored submission per week.</p>
    ${!attempt ? html`<p>Complete the exercise yourself without the tutor or other AI tools.</p><form method="post" action="/api/independent-check/start"><button>Start this week’s check</button></form>`
    : html`<h2>${name}</h2><table><thead><tr>${task.headers.map(label=>html`<th>${label}</th>`)}</tr></thead><tbody>
    ${log.map(row=>html`<tr>${Object.values(row).map(value=>html`<td>${value}</td>`)}</tr>`)}</tbody></table>
    ${attempt.completed_at ? html`<h2>Result · ${attempt.points}/3</h2><ol>${task.prompts.map((prompt,i)=>html`<li>${prompt}<br>Your answer: ${submitted[i]} · Expected: ${task.grade(attempt.challenge_json)[i]}</li>`)}</ol><a href="/api/transcript">View learning transcript</a>`
    : html`<form method="post" action="/api/independent-check/submit"><input type="hidden" name="token" value="${attempt.token}">
    ${task.prompts.map((prompt,i)=>html`<label>${prompt}<input required maxlength="32" name="answer${i}" autocomplete="off"></label>`)}
    <label><input type="checkbox" required name="unaided" value="yes"> I completed this exercise without AI assistance.</label><button>Submit for scoring</button></form>`}`}</body></html>`);
});

independentCheck.post("/start", async c => {
  const learner = c.get("learnerId" as never) as string;
  const week = weekOf(new Date());
  const name = scheduledExercise(week);
  await c.env.DB.prepare(`INSERT INTO independent_checks(learner_id,week,token,profile,exercise,challenge_json)
    SELECT id,?,?,COALESCE(selected_profile,'level-0'),?,? FROM learners WHERE id=?
    ON CONFLICT(learner_id,week) DO NOTHING`).bind(week,crypto.randomUUID(),name,JSON.stringify(exercises[name].create()),learner).run();
  return c.redirect("/api/independent-check",303);
});

independentCheck.post("/submit", async c => {
  const form = new URLSearchParams(await c.req.text());
  const learner = c.get("learnerId" as never) as string;
  const week = weekOf(new Date());
  const token = form.get("token") || "";
  const attempt = await c.env.DB.prepare("SELECT * FROM independent_checks WHERE learner_id=? AND week=? AND token=?")
    .bind(learner,week,token).first<Attempt>();
  if (!attempt) return c.text("This check is no longer available. Open this week’s check.",409);
  if (attempt.completed_at) return c.redirect("/api/independent-check",303);
  const task = exercises[attempt.exercise as ExerciseName];
  const answers = task.prompts.map((_,i)=>(form.get("answer"+i) || "").trim());
  if (form.get("unaided") !== "yes" || answers.some(answer=>!answer || answer.length>32)) return c.text("Complete all answers and confirm unaided work.",400);
  const expected = task.grade(attempt.challenge_json);
  const score = answers.filter((answer,i)=>answer.toUpperCase()===expected[i]).length;
  await c.env.DB.prepare(`UPDATE independent_checks SET answers_json=?,points=?,attested=1,completed_at=CURRENT_TIMESTAMP
    WHERE learner_id=? AND week=? AND token=? AND completed_at IS NULL`).bind(JSON.stringify(answers),score,learner,week,token).run();
  return c.redirect("/api/independent-check",303);
});
