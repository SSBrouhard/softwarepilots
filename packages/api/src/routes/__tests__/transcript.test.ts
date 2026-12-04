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

test("weekly check is learner-bound, scored once, and exports the version pinned at issuance", async () => {
  const db = new Database(":memory:");
  try {
    const dir = join(import.meta.dir, "../../db/migrations");
    for (const file of readdirSync(dir).sort()) db.exec(readFileSync(join(dir,file),"utf8"));
    db.exec(`INSERT INTO learners(id,email,auth_provider,auth_subject) VALUES ('a','a','test','a'),('b','b','test','b');
      INSERT INTO curriculum_versions(profile,version,content_json,content_hash) VALUES ('level-0',1,'{}','hash-one'),('level-0',2,'{}','hash-two');
      INSERT INTO enrollments(learner_id,profile,curriculum_version) VALUES ('a','level-0',1)`);
    const env = { JWT_SECRET: "test-only-transcript-session-secret", SOURCE_COMMIT: "a".repeat(40),
      DB: {prepare:(sql:string)=>({bind:(...params:(string|number)[])=>({
        first:()=>db.query(sql).get(...params), all:()=>({results:db.query(sql).all(...params)}),
        run:()=>db.query(sql).run(...params),
      })})} };
    async function request(path:string, user="a", body?:string) {
      const token = await sign({sub:user,exp:Math.floor(Date.now()/1000)+60},env.JWT_SECRET);
      return app.request(path,{method:body===undefined?"GET":"POST",headers:{Cookie:"sp_session="+token},body},env);
    }
    const route="/api/independent-check";
    expect((await request(route+"/start","a","")).status).toBe(303);
    await request(route+"/start","a","");
    const challenge = db.query("SELECT token,exercise,challenge_json FROM independent_checks").get() as {token:string;exercise:string;challenge_json:string};
    const {exercises}=await import("../independent-check");
    const [answer0,answer1,answer2]=exercises[challenge.exercise as keyof typeof exercises].grade(challenge.challenge_json);
    const form = new URLSearchParams({token:challenge.token,answer0,answer1,answer2});
    expect((await request(route+"/submit","a",form.toString())).status).toBe(400);
    form.set("unaided","yes");
    expect((await request(route+"/submit","b",form.toString())).status).toBe(409);
    db.exec("UPDATE enrollments SET curriculum_version=2");
    db.exec("UPDATE curriculum_origin SET upstream_commit='"+ "b".repeat(40) +"'");
    expect((await request(route+"/submit","a",form.toString())).status).toBe(303);
    form.set("answer0","wrong");
    await request(route+"/submit","a",form.toString());
    expect(db.query("SELECT points FROM independent_checks").get()).toEqual({points:3});
    expect(db.query("SELECT curriculum_version, content_hash, upstream_commit FROM assessment_evidence WHERE kind='Independent exercise scored'").all())
      .toEqual([{curriculum_version:1,content_hash:"hash-one",upstream_commit:"cda56ee781408db2f2beadd2e499c0be6a1369e5"}]);
    const res = await request("/api/transcript?export=html");
    expect(res.headers.get("Content-Disposition")).toContain("attachment");
    const page=await res.text();
    expect(page).toContain("3/3");
    const field=/<code id="transcript-sha256">([0-9a-f]{64})<\/code>/;
    const checksum=page.match(field)![1];
    const {createHash}=await import("node:crypto");
    const normalized=page.replace(checksum,"0".repeat(64));
    expect(createHash("sha256").update(normalized).digest("hex")).toBe(checksum);
    expect(createHash("sha256").update(normalized.replace("3/3","2/3")).digest("hex")).not.toBe(checksum);
  } finally {db.close();}
});

test("practical check rubrics grade a fixed example and reset on Monday UTC", async () => {
  const {exercises, weekOf}=await import("../independent-check");
  expect(exercises["Inventory reconciliation v1"].grade('[{"change":4},{"change":-10},{"change":2},{"change":5}]')).toEqual(["14","2","21"]);
  expect(exercises["Request log analysis v1"].grade('[{"request":"R-1","status":503,"elapsed":900},{"request":"R-2","status":200,"elapsed":150}]')).toEqual(["R-1","R-2","150"]);
  expect(weekOf(new Date("2026-12-06T23:59:59Z"))).toBe("2026-11-30");
  expect(weekOf(new Date("2026-12-07T00:00:00Z"))).toBe("2026-12-07");
});
