-- RegaDRIVE student mock-exam results — additive, applied ONLY to the separate student D1
-- `regadrive-students` (binding STUDENT_DB), by the owner. Forward-only; auth tables untouched.
-- Until applied, /api/me/exam-results answers 503 and results stay on the learner's device.
CREATE TABLE IF NOT EXISTS student_exam_results (
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL CHECK (length(attempt_id) BETWEEN 3 AND 64),
  country TEXT NOT NULL CHECK (country IN ('IT','DE')),
  at INTEGER NOT NULL CHECK (at > 0),
  passed INTEGER NOT NULL CHECK (passed IN (0,1)),
  errors INTEGER NOT NULL CHECK (errors >= 0),
  total INTEGER NOT NULL CHECK (total BETWEEN 1 AND 100),
  rules_version TEXT NOT NULL CHECK (length(rules_version) BETWEEN 1 AND 64),
  created_at INTEGER NOT NULL,
  CHECK (errors <= total),
  PRIMARY KEY (student_id, attempt_id)
);
CREATE INDEX IF NOT EXISTS idx_student_exam_results_student ON student_exam_results(student_id, at);
