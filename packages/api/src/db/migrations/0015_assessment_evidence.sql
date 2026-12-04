-- The upstream base is advanced by a new migration when upstream curriculum is imported.
CREATE TABLE curriculum_origin (
  singleton INTEGER PRIMARY KEY CHECK (singleton=1),
  upstream_commit TEXT NOT NULL CHECK (length(upstream_commit)=40)
);
INSERT INTO curriculum_origin VALUES (1,'cda56ee781408db2f2beadd2e499c0be6a1369e5');

-- Preserve the base of each published curriculum, including older enrollments.
ALTER TABLE curriculum_versions ADD COLUMN upstream_commit TEXT;
UPDATE curriculum_versions SET upstream_commit=(SELECT upstream_commit FROM curriculum_origin)
WHERE version=1 AND (profile,content_hash) IN (
  ('level-0','f26eb186520c09656af2b4ca9831e4e436d35f2c13069b102ff59e8ddb8362c9'),
  ('level-1','fc916e944db1bb7d9dd7ed47539dafb37c85fb09c2a40b820298c20aeb1e1494'),
  ('level-10','5d1b2b26121aa3ec9bc54115680527998a042a0c42ce547d9c83d50fb8b4ff86'),
  ('level-20','6eeff9597cd913eb00025fed4877fd54e5f5982d1cefd412229ee94e1192d2db')
);
CREATE TRIGGER stamp_curriculum_origin AFTER INSERT ON curriculum_versions
WHEN NEW.upstream_commit IS NULL
BEGIN
  UPDATE curriculum_versions SET upstream_commit=(SELECT upstream_commit FROM curriculum_origin)
  WHERE id=NEW.id;
END;

CREATE TABLE independent_checks (
  learner_id TEXT NOT NULL REFERENCES learners(id),
  week TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  profile TEXT NOT NULL,
  exercise TEXT NOT NULL,
  challenge_json TEXT NOT NULL,
  opened_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TEXT,
  answers_json TEXT,
  points INTEGER,
  attested INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (learner_id,week)
);

-- One immutable-in-normal-use snapshot per assessed event. No retrospective
-- backfill: a current enrollment cannot establish a past assessment version.
CREATE TABLE assessment_evidence (
  id INTEGER PRIMARY KEY,
  learner_id TEXT NOT NULL REFERENCES learners(id),
  kind TEXT NOT NULL,
  reference TEXT NOT NULL,
  recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  profile TEXT NOT NULL,
  curriculum_version INTEGER,
  content_hash TEXT,
  upstream_commit TEXT,
  assessment_json TEXT NOT NULL
);
CREATE INDEX evidence_by_learner ON assessment_evidence(learner_id,id);

CREATE TRIGGER tutor_first_evidence AFTER INSERT ON curriculum_progress
BEGIN
  INSERT INTO assessment_evidence(learner_id,kind,reference,profile,curriculum_version,content_hash,upstream_commit,assessment_json)
  SELECT NEW.learner_id,'Tutor',NEW.section_id,NEW.profile,v.version,v.content_hash,v.upstream_commit,json_object('status',NEW.status,'claim_levels',NEW.claims_json,'understanding',NEW.understanding_json)
  FROM curriculum_origin o
  LEFT JOIN enrollments e ON e.learner_id=NEW.learner_id AND e.profile=NEW.profile
  LEFT JOIN curriculum_versions v ON v.profile=NEW.profile AND v.version=COALESCE(e.curriculum_version,1);
END;

CREATE TRIGGER tutor_update_evidence AFTER UPDATE OF claims_json,concepts_json,understanding_json,status ON curriculum_progress
WHEN OLD.claims_json IS NOT NEW.claims_json OR OLD.concepts_json IS NOT NEW.concepts_json OR OLD.understanding_json IS NOT NEW.understanding_json OR OLD.status IS NOT NEW.status
BEGIN
  INSERT INTO assessment_evidence(learner_id,kind,reference,profile,curriculum_version,content_hash,upstream_commit,assessment_json)
  SELECT NEW.learner_id,'Tutor',NEW.section_id,NEW.profile,v.version,v.content_hash,v.upstream_commit,json_object('status',NEW.status,'claim_levels',NEW.claims_json,'understanding',NEW.understanding_json)
  FROM curriculum_origin o
  LEFT JOIN enrollments e ON e.learner_id=NEW.learner_id AND e.profile=NEW.profile
  LEFT JOIN curriculum_versions v ON v.profile=NEW.profile AND v.version=COALESCE(e.curriculum_version,1);
END;

CREATE TRIGGER exercise_open_evidence AFTER INSERT ON submissions

BEGIN
  INSERT INTO assessment_evidence(learner_id,kind,reference,profile,curriculum_version,content_hash,upstream_commit,assessment_json)
  SELECT NEW.learner_id,'Exercise submission',NEW.id,'level-0',v.version,v.content_hash,v.upstream_commit,json_object('exercise',NEW.exercise_id,'rubric',NEW.rubric_version)
  FROM curriculum_origin o
  LEFT JOIN enrollments e ON e.learner_id=NEW.learner_id AND e.profile='level-0'
  LEFT JOIN curriculum_versions v ON v.profile='level-0' AND v.version=COALESCE(e.curriculum_version,1);
END;

CREATE TRIGGER simulation_open_evidence AFTER INSERT ON simulation_sessions

BEGIN
  INSERT INTO assessment_evidence(learner_id,kind,reference,profile,curriculum_version,content_hash,upstream_commit,assessment_json)
  SELECT NEW.learner_id,'Simulation started',NEW.id,NEW.profile,v.version,v.content_hash,v.upstream_commit,json_object('scenario',NEW.scenario_id,'status',NEW.status)
  FROM curriculum_origin o
  LEFT JOIN enrollments e ON e.learner_id=NEW.learner_id AND e.profile=NEW.profile
  LEFT JOIN curriculum_versions v ON v.profile=NEW.profile AND v.version=COALESCE(e.curriculum_version,1);
END;


CREATE TRIGGER simulation_complete_evidence AFTER UPDATE OF debrief_json ON simulation_sessions
WHEN NEW.debrief_json IS NOT NULL AND OLD.debrief_json IS NOT NEW.debrief_json
BEGIN
  INSERT INTO assessment_evidence(learner_id,kind,reference,profile,curriculum_version,content_hash,upstream_commit,assessment_json)
  SELECT learner_id,'Simulation debrief',reference,profile,curriculum_version,content_hash,upstream_commit,NEW.debrief_json
  FROM assessment_evidence WHERE learner_id=NEW.learner_id AND kind='Simulation started' AND reference=NEW.id;
END;

CREATE TRIGGER check_open_evidence AFTER INSERT ON independent_checks

BEGIN
  INSERT INTO assessment_evidence(learner_id,kind,reference,profile,curriculum_version,content_hash,upstream_commit,assessment_json)
  SELECT NEW.learner_id,'Independent exercise issued',NEW.week,NEW.profile,v.version,v.content_hash,v.upstream_commit,json_object('exercise',NEW.exercise)
  FROM curriculum_origin o
  LEFT JOIN enrollments e ON e.learner_id=NEW.learner_id AND e.profile=NEW.profile
  LEFT JOIN curriculum_versions v ON v.profile=NEW.profile AND v.version=COALESCE(e.curriculum_version,1);
END;

CREATE TRIGGER exercise_score_evidence AFTER UPDATE OF score_json ON submissions
WHEN NEW.score_json IS NOT NULL AND OLD.score_json IS NOT NEW.score_json
BEGIN
  INSERT INTO assessment_evidence(learner_id,kind,reference,profile,curriculum_version,content_hash,upstream_commit,assessment_json)
  SELECT learner_id,'Exercise scored',reference,profile,curriculum_version,content_hash,upstream_commit,NEW.score_json
  FROM assessment_evidence WHERE learner_id=NEW.learner_id AND kind='Exercise submission' AND reference=NEW.id;
END;

CREATE TRIGGER check_score_evidence AFTER UPDATE OF completed_at ON independent_checks
WHEN OLD.completed_at IS NULL AND NEW.completed_at IS NOT NULL
BEGIN
  INSERT INTO assessment_evidence(learner_id,kind,reference,profile,curriculum_version,content_hash,upstream_commit,assessment_json)
  SELECT learner_id,'Independent exercise scored',reference,profile,curriculum_version,content_hash,upstream_commit,json_object('points',NEW.points,'out_of',3)
  FROM assessment_evidence WHERE learner_id=NEW.learner_id AND kind='Independent exercise issued' AND reference=NEW.week;
END;
