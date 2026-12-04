import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sign } from "hono/jwt";
import { getCurriculumSections } from "@softwarepilots/shared";
import app from "../../index";

test("transcript combines the signed-in learner's dated evidence and escapes submitted work", async () => {
  const db = new Database(":memory:");
  try {
    const dir = join(import.meta.dir, "../../db/migrations");
    for (const file of readdirSync(dir).sort()) db.exec(readFileSync(join(dir, file), "utf8"));
    db.exec(`INSERT INTO learners(id,email,display_name,auth_provider,auth_subject)
      VALUES ('one','one@example.test','Learner One','test','one'),('two','two@example.test','Learner Two','test','two')`);
    const sections = getCurriculumSections("level-0");
    for (const s of sections.filter(s => s.module_id === sections[0].module_id)) {
      db.query("INSERT INTO curriculum_progress(learner_id,profile,section_id,status,completed_at,claims_json) VALUES ('one','level-0',?,'completed','2026-11-30',?)")
        .run(s.id, JSON.stringify({ skill: { level: "solid", timestamp: "2026-11-29" } }));
    }
    db.exec(`INSERT INTO submissions(learner_id,module_id,exercise_id,content_json,score_json,rubric_version)
      VALUES ('one','m1','exercise-one','{"code":"<script>example</script>"}','[{"score":8}]','v1'),
      ('two','m1','private-exercise','{}',NULL,'v1');
      INSERT INTO simulation_sessions(id,learner_id,scenario_id,profile,status,current_phase,completed_at,debrief_json)
      VALUES ('sim','one','scenario','level-0','completed','done','2026-12-01','{"overall":"Verified diagnosis"}');
      INSERT INTO simulation_events(session_id,event_type,event_data) VALUES ('sim','action','{"action":"Checked logs"}')`);
    const env = {
      JWT_SECRET: "test-only-transcript-session-secret",
      DB: { prepare: (sql: string) => ({ bind: (...params: string[]) => ({
        first: () => db.query(sql).get(...params), all: () => ({ results: db.query(sql).all(...params) }),
      }) }) },
    };
    expect((await app.request("/api/transcript", {}, env)).status).toBe(401);
    const token = await sign({ sub: "one", exp: Math.floor(Date.now()/1000)+60 }, env.JWT_SECRET);
    const res = await app.request("/api/transcript?learnerId=two", { headers: { Cookie: "sp_session="+token } }, env);
    expect(res.status).toBe(200);
    const page = await res.text();
    for (const text of [sections[0].module_title,"2026-11-30","solid","exercise-one","Verified diagnosis","Checked logs","&lt;script&gt;"]) expect(page).toContain(text);
    expect(page).not.toContain("private-exercise");
    expect(page).not.toContain("<script>example");
  } finally { db.close(); }
});
