import { describe, expect, it } from "vitest";
import { IT_QUESTIONS } from "../../src/content/italy/questions";
import { IT_SIGNS } from "../../src/content/italy/signs";
import { IT_VOCABULARY } from "../../src/content/italy/vocabulary";
import { validateItContent, validateItQuestions } from "../../src/content/italy/validate";

describe("Italian content machine validation (never a human approval)", () => {
  it("bundled questions, signs and vocabulary are machine-clean", () => {
    expect(validateItContent()).toEqual([]);
  });
  it("counts are the honest bundled counts", () => {
    expect(IT_QUESTIONS.length).toBe(12);
    expect(IT_SIGNS.length).toBe(31);
    expect(IT_VOCABULARY.length).toBe(36);
  });
  it("rejects duplicates, a wrong VERO/FALSO key, a bad chapter, a missing sign and a missing translation", () => {
    const q = IT_QUESTIONS[0]!;
    const bad = [
      q,
      { ...q, prompt: { ...q.prompt, de: "" } },
      { ...q, id: "it-b-901", chapter: 99, signId: "it-nope", explanation: { ...q.explanation, it: "FALSO: x" } },
    ];
    const codes = validateItQuestions(bad, IT_SIGNS).map((i) => i.code);
    expect(codes).toContain("duplicate-id");
    expect(codes).toContain("duplicate-prompt");
    expect(codes).toContain("prompt:missing:de");
    expect(codes).toContain("chapter-out-of-range");
    expect(codes).toContain("sign-ref-missing");
    expect(codes).toContain("explanation-answer-mismatch");
  });
});
