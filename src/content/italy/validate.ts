import { IT_CHAPTERS } from "./chapters.ts";
import { IT_QUESTIONS } from "./questions.ts";
import { IT_SIGNS } from "./signs.ts";
import { IT_VOCABULARY } from "./vocabulary.ts";
import type { ItQuestion, ItSign, ItText } from "./types.ts";

/**
 * Programmatic validation of the bundled Italian content (machine checks only — never a human
 * review, never an approval). CI runs this through tests/unit/italy-validation.test.ts so a broken
 * item cannot merge: schema shape, duplicate ids/prompts, VERO/FALSO answer key against the
 * explanation, chapter (topic) range, sign references and translation completeness in every
 * language the section carries (ckb, it, kmrArab, kmr, de, ar, en where present on the item type).
 */
export interface ItValidationIssue { id: string; code: string }

const LANGS = ["ckb", "it", "kmrArab", "kmr", "de", "ar"] as const;
const ARABIC = /[؀-ۿ]/;
const LATIN = /[A-Za-zÀ-ÿ]/;

function checkText(id: string, where: string, t: ItText, issues: ItValidationIssue[]): void {
  for (const lang of LANGS) {
    const v = t[lang];
    if (!v || !v.trim()) issues.push({ id, code: `${where}:missing:${lang}` });
  }
  if (t.it && ARABIC.test(t.it)) issues.push({ id, code: `${where}:it-not-latin` });
  for (const lang of ["ckb", "kmrArab", "ar"] as const) {
    const v = t[lang];
    if (v && LATIN.test(v.replace(/RegaDRIVE|STOP|Patente B|\bB\b|km\/h/g, ""))) issues.push({ id, code: `${where}:${lang}-has-latin` });
  }
  if (t.kmrArab && /ڵ/.test(t.kmrArab)) issues.push({ id, code: `${where}:kmrArab-sorani-letter` });
}

export function validateItQuestions(questions: readonly ItQuestion[], signs: readonly ItSign[]): ItValidationIssue[] {
  const issues: ItValidationIssue[] = [];
  const signIds = new Set(signs.map((s) => s.id));
  const chapters = new Set(IT_CHAPTERS.map((c) => c.id));
  const seenId = new Set<string>(), seenPrompt = new Set<string>();
  for (const q of questions) {
    if (!/^it-[a-z0-9-]+$/.test(q.id)) issues.push({ id: q.id, code: "id-shape" });
    if (seenId.has(q.id)) issues.push({ id: q.id, code: "duplicate-id" });
    seenId.add(q.id);
    const promptKey = q.prompt.it.trim().toLocaleLowerCase();
    if (seenPrompt.has(promptKey)) issues.push({ id: q.id, code: "duplicate-prompt" });
    seenPrompt.add(promptKey);
    if (!chapters.has(q.chapter)) issues.push({ id: q.id, code: "chapter-out-of-range" });
    if (typeof q.answer !== "boolean") issues.push({ id: q.id, code: "answer-not-boolean" });
    const prefix = q.answer ? "VERO" : "FALSO";
    if (!q.explanation.it.trim().toUpperCase().startsWith(prefix)) issues.push({ id: q.id, code: "explanation-answer-mismatch" });
    if (q.questionCode !== null) issues.push({ id: q.id, code: "official-code-on-original" });
    if (q.reviewStatus === "approved") issues.push({ id: q.id, code: "pre-approved" });
    if (q.signId && !signIds.has(q.signId)) issues.push({ id: q.id, code: "sign-ref-missing" });
    checkText(q.id, "prompt", q.prompt, issues);
    checkText(q.id, "explanation", q.explanation, issues);
  }
  return issues;
}

export function validateItSigns(signs: readonly ItSign[]): ItValidationIssue[] {
  const issues: ItValidationIssue[] = [];
  const seenId = new Set<string>(), seenFile = new Set<string>();
  for (const s of signs) {
    if (seenId.has(s.id)) issues.push({ id: s.id, code: "duplicate-id" });
    seenId.add(s.id);
    if (seenFile.has(s.file)) issues.push({ id: s.id, code: "duplicate-file" });
    seenFile.add(s.file);
    if (!/^[a-z0-9-]+\.svg$/.test(s.file)) issues.push({ id: s.id, code: "file-shape" });
    checkText(s.id, "name", s.name, issues);
    if (!s.name.en?.trim()) issues.push({ id: s.id, code: "name:missing:en" });
  }
  return issues;
}

export function validateItVocabulary(): ItValidationIssue[] {
  const issues: ItValidationIssue[] = [];
  const seen = new Set<string>();
  for (const v of IT_VOCABULARY) {
    if (seen.has(v.id)) issues.push({ id: v.id, code: "duplicate-id" });
    seen.add(v.id);
    if (!IT_CHAPTERS.some((c) => c.id === v.chapter)) issues.push({ id: v.id, code: "chapter-out-of-range" });
    checkText(v.id, "term", v.term, issues);
    if (!v.term.en?.trim()) issues.push({ id: v.id, code: "term:missing:en" });
  }
  return issues;
}

/** The whole bundled Italian bank. Empty means machine-clean; it never means human-approved. */
export function validateItContent(): ItValidationIssue[] {
  return [...validateItQuestions(IT_QUESTIONS, IT_SIGNS), ...validateItSigns(IT_SIGNS), ...validateItVocabulary()];
}
