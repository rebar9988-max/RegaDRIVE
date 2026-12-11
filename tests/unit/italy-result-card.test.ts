import { describe, expect, it } from "vitest";
import { itResultText, type ItResultSummary } from "../../src/components/ItResultShare";
import { ITU } from "../../src/content/italy/ui";
import { PATENTE_B_RULES_IT } from "../../src/lib/shared/examIt";

/** The three languages Italy offers, as the card renders them. */
const langs = ["it", "ckb", "kmrArab"] as const;

const summary = (over: Partial<ItResultSummary> = {}): ItResultSummary => ({
  correct: 28, total: 30, errors: 2, maxErrors: PATENTE_B_RULES_IT.maxErrors,
  time: "14:20", passed: true, rulesVersion: PATENTE_B_RULES_IT.version, ...over,
});

describe("Italian result card", () => {
  for (const lang of langs) {
    const label = (t: { it: string; ckb: string; kmrArab?: string }) =>
      (lang === "it" ? t.it : lang === "ckb" ? t.ckb : t.kmrArab ?? t.ckb);

    it(`states the score, the error budget and the time in ${lang}`, () => {
      const text = itResultText(summary(), label);
      expect(text).toContain("28/30");
      expect(text).toContain(`2/${PATENTE_B_RULES_IT.maxErrors}`);
      expect(text).toContain("14:20");
      expect(text.startsWith("RegaDRIVE · Patente B")).toBe(true);
    });

    it(`says in ${lang} that it is practice, never an official result`, () => {
      const text = itResultText(summary(), label);
      expect(text).toContain(label(ITU.result.simulation));
      expect(text).not.toMatch(/ufficiale[^,.]*$/);
      // Nothing that could read as a ministerial certificate.
      expect(text.toLowerCase()).not.toContain("certificat");
      expect(text.toLowerCase()).not.toContain("ministero");
    });

    it(`gives the honest verdict in ${lang}`, () => {
      const lines = (s: ItResultSummary) => itResultText(s, label).split("\n");
      expect(lines(summary({ passed: true }))).toContain(label(ITU.result.passed));
      // Compared line by line: in Sorani "not passed" contains the word for "passed".
      const failed = lines(summary({ passed: false, errors: 5, correct: 25 }));
      expect(failed).toContain(label(ITU.result.notPassed));
      expect(failed).not.toContain(label(ITU.result.passed));
    });
  }

  it("keeps ASCII digits, so no language shows a different number", () => {
    const text = itResultText(summary(), (t) => t.ckb);
    expect(text).toMatch(/28\/30/);
    expect(text).not.toMatch(/[٠-٩۰-۹]/);
  });
});
