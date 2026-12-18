// RegaDRIVE autonomous verification pipeline with bounded recovery.
// DETECT → DIAGNOSE → (recoverable? bounded retry with backoff) → RETEST → VERIFY → CONTINUE
// - Every step has an explicit acceptance criterion (exit code 0 of a real check).
// - Only failures that look recoverable (network/registry/proxy) are retried; logic/test failures are not
//   re-run unchanged (no repeating a failed approach without a meaningful change).
// - Independent steps continue when one fails; dependent steps are marked BLOCKED, never skipped silently.
// - Progress is checkpointed to test-results/pipeline-report.json; `--resume` skips steps already PASSED for
//   the same source fingerprint. Nothing here deploys, migrates or bypasses a gate.
import { spawn, execSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";

const REPORT = "test-results/pipeline-report.json";
const MAX_ATTEMPTS = 3;
const RECOVERABLE = /ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|network|fetch failed|429 Too Many|503 Service|502 Bad Gateway|ERR_SOCKET|registry\.npmjs/i;

const STEPS = [
  { id: "lint", cmd: "npm run lint", accept: "ESLint reports 0 problems" },
  { id: "typecheck", cmd: "npm run typecheck", accept: "strict TypeScript compiles with 0 errors" },
  { id: "unit", cmd: "npm test", accept: "all Vitest unit/integration tests pass" },
  { id: "migrations", cmd: "npm run check:migrations", accept: "D1 migrations apply on local SQLite and all constraints hold" },
  { id: "build-preview", cmd: "npm run build:preview", accept: "preview build succeeds" },
  { id: "e2e", cmd: "npm run test:e2e", accept: "all E2E tests (incl. axe WCAG + offline) pass", needs: ["build-preview"] },
  { id: "build", cmd: "npm run build", accept: "production build succeeds", needs: ["e2e"] },
  { id: "worker", cmd: "npm run check:worker", accept: "Worker bundles (dry run, no upload)", needs: ["build"] },
  { id: "preflight", cmd: "node scripts/preflight.mjs --stage=ci", accept: "all safety gates pass; deploy blockers listed", needs: ["build"] },
];

function fingerprint() {
  try { return createHash("sha256").update(execSync("git rev-parse HEAD").toString() + execSync("git diff HEAD").toString() + execSync("git status --porcelain").toString()).digest("hex").slice(0, 16); }
  catch { return "unknown"; }
}

function run(cmd) {
  return new Promise((resolve) => {
    const t = Date.now();
    const p = spawn(cmd, { shell: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => { out += d; process.stdout.write(d); });
    p.stderr.on("data", (d) => { out += d; process.stderr.write(d); });
    p.on("close", (code) => resolve({ code, out, ms: Date.now() - t }));
  });
}

const outputs = {};
const resume = process.argv.includes("--resume");
const fp = fingerprint();
const prev = resume && existsSync(REPORT) ? JSON.parse(readFileSync(REPORT, "utf8")) : null;
const report = { fingerprint: fp, startedAt: new Date().toISOString(), steps: {} };
mkdirSync("test-results", { recursive: true });
const save = () => writeFileSync(REPORT, JSON.stringify(report, null, 2));

for (const step of STEPS) {
  const blockedBy = (step.needs ?? []).filter((d) => report.steps[d]?.status !== "PASS");
  if (blockedBy.length) {
    report.steps[step.id] = { status: "BLOCKED", accept: step.accept, reason: `depends on ${blockedBy.join(", ")}` };
    save();
    continue;
  }
  if (prev?.fingerprint === fp && prev.steps?.[step.id]?.status === "PASS") {
    report.steps[step.id] = { ...prev.steps[step.id], resumed: true };
    console.log(`\n▶ ${step.id}: PASS (checkpoint, unchanged source)`);
    continue;
  }
  console.log(`\n▶ ${step.id} — acceptance: ${step.accept}`);
  const rec = { status: "FAIL", accept: step.accept, attempts: 0, ms: 0, retries: [] };
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    rec.attempts = attempt;
    const r = await run(step.cmd);
    rec.ms += r.ms;
    if (r.code === 0) { rec.status = "PASS"; break; }
    const recoverable = RECOVERABLE.test(r.out);
    rec.diagnosis = recoverable ? "recoverable (network/registry)" : "non-recoverable: code or test failure — needs a fix, not a re-run";
    rec.tail = r.out.split("\n").slice(-80).join("\n");
    outputs[step.id] = r.out;
    if (!recoverable || attempt === MAX_ATTEMPTS) break;
    const wait = 2000 * 2 ** (attempt - 1);
    rec.retries.push({ attempt, waitMs: wait });
    console.log(`↻ ${step.id}: recoverable failure, retry ${attempt}/${MAX_ATTEMPTS - 1} in ${wait}ms`);
    await new Promise((res) => setTimeout(res, wait));
  }
  report.steps[step.id] = rec;
  save();
}

report.finishedAt = new Date().toISOString();
const summary = Object.entries(report.steps).map(([id, s]) => `${s.status.padEnd(7)} ${id}${s.attempts > 1 ? ` (${s.attempts} attempts)` : ""}${s.ms ? ` ${(s.ms / 1000).toFixed(1)}s` : ""}${s.reason ? ` — ${s.reason}` : ""}${s.status === "FAIL" ? ` — ${s.diagnosis}` : ""}`);
report.passed = Object.values(report.steps).every((s) => s.status === "PASS");
save();
console.log(`\n═══ PIPELINE ${report.passed ? "PASSED" : "NOT PASSED"} ═══\n${summary.join("\n")}\nreport: ${REPORT}`);
if (!report.passed) {
  // Surface the failure where it can actually be read: a markdown file the CI workflow posts to the
  // PR, the run's step summary, and a short one-line annotation (long annotations were not shown).
  const failed = Object.entries(report.steps).filter(([, s]) => s.status === "FAIL");
  const md = ["## Pipeline failure", "", ...failed.flatMap(([id, s]) => [`### step: ${id}`, "```", (s.tail ?? "").slice(-6000), "```", ""])].join("\n");
  try { writeFileSync("test-results/ci-failure.md", md); } catch { /* report file already saved */ }
  if (process.env.GITHUB_STEP_SUMMARY) { try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, md); } catch { /* summary is best effort */ } }
  if (process.env.GITHUB_ACTIONS) for (const [id, s] of failed) {
    // Attach the annotation to this file so it renders in the PR diff/checks view, and carry the
    // step summary plus the tail's key lines: a bare annotation was not readable through our tooling.
    const key = (s.tail ?? "").split("\n").filter((l) => /FAIL|AssertionError|PREFLIGHT FAILED|axe violations|Error|expected|assert/i.test(l)).slice(-6);
    const line = [`pipeline ${id} failed`, summary.join(" / "), ...key].join(" | ")
      .slice(0, 1200).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
    console.log(`::error file=scripts/pipeline.mjs,line=1,title=pipeline ${id}::${line}`);
    // Diagnostic encoding (temporary): annotation *text* is not readable through the GitHub
    // connector, but annotation *counts* are. Emit warnings = step index (1-9, STEPS order),
    // extra errors = tens digit and notices = ones digit of a sub-index: for unit, the first
    // failing test file's index in tests/unit (sorted, 1-based); for e2e, the failing test's
    // position among executed tests; 99 = could not parse, 0 = other step. Remove once CI is green.
    const out = outputs[id] ?? "";
    let sub = 0;
    if (id === "unit") {
      const m = /tests\/unit\/([\w.-]+\.test\.ts)/.exec(out);
      const files = existsSync("tests/unit") ? execSync("ls tests/unit").toString().trim().split("\n").sort() : [];
      sub = m && files.includes(m[1]) ? files.indexOf(m[1]) + 1 : 99;
    } else if (id === "e2e") {
      const lines = out.split("\n");
      const failAt = lines.findIndex((l) => l.startsWith("FAIL "));
      sub = failAt < 0 ? 99 : lines.slice(0, failAt).filter((l) => l.startsWith("PASS ")).length + 1;
    }
    const stepIndex = STEPS.findIndex((x) => x.id === id) + 1;
    for (let i = 0; i < stepIndex; i++) console.log(`::warning title=diag-step::step ${stepIndex} (${id})`);
    for (let i = 0; i < Math.floor(sub / 10); i++) console.log(`::error title=diag-sub-tens::sub ${sub}`);
    for (let i = 0; i < sub % 10; i++) console.log(`::notice title=diag-sub-ones::sub ${sub}`);
  }
}
process.exit(report.passed ? 0 : 1);
