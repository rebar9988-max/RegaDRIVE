import { useState } from "react";
import { ITU } from "../content/italy/ui";
import type { ItText } from "../content/italy/types";
import { Bi, useBiText } from "./Bi";

export interface ItResultSummary {
  /** Correct answers out of the paper's length. */
  correct: number;
  total: number;
  errors: number;
  maxErrors: number;
  /** Time used, already formatted as mm:ss by the caller. */
  time: string;
  passed: boolean;
  /** The exam-rule release the paper was scored against. */
  rulesVersion: string;
}

/**
 * The text a learner shares. It is deliberately plain: one line per fact, ASCII digits, and the last
 * line says in the learner's own language that this is practice, never an official result — nothing
 * here may read as a ministerial certificate.
 */
export function itResultText(s: ItResultSummary, label: (t: ItText) => string): string {
  return [
    "RegaDRIVE · Patente B",
    `${label(ITU.result.score)}: ${s.correct}/${s.total}`,
    `${label(ITU.result.allowed)}: ${s.errors}/${s.maxErrors}`,
    `${label(ITU.result.timeUsed)}: ${s.time}`,
    label(s.passed ? ITU.result.passed : ITU.result.notPassed),
    label(ITU.result.simulation),
  ].join("\n");
}

/**
 * A result card the learner can keep or pass on: the score as it stands, then the same facts as text
 * for the phone's own share sheet, with a clipboard copy and a visible textarea as fallbacks, so the
 * feature works offline and without permissions too.
 */
export function ItResultShare({ summary }: { summary: ItResultSummary }) {
  const label = useBiText();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const text = itResultText(summary, label);

  const share = async () => {
    const nav: Navigator & { share?: (d: { text: string }) => Promise<void> } = navigator;
    try {
      if (typeof nav.share === "function") { await nav.share({ text }); return; }
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      // A cancelled share sheet, a denied clipboard or an insecure context all land here: show the
      // text so the learner can select it by hand.
      setState("failed");
    }
  };

  return (
    <section className="card it-result-card" aria-labelledby="it-result-card-title" data-testid="italy-result-card">
      <h2 id="it-result-card-title" className="small"><Bi t={ITU.result.cardTitle} inline /></h2>
      <div className={`it-result-face ${summary.passed ? "is-pass" : "is-fail"}`}>
        <span className="it-result-brand" lang="it" dir="ltr">RegaDRIVE · Patente B</span>
        <strong className="it-result-score num" dir="ltr">{summary.correct}/{summary.total}</strong>
        <span className="it-result-verdict"><Bi t={summary.passed ? ITU.result.passed : ITU.result.notPassed} inline /></span>
        <span className="it-result-meta num" dir="ltr">{summary.errors}/{summary.maxErrors} · {summary.time}</span>
      </div>
      <p className="muted small"><Bi t={ITU.result.simulation} inline /></p>
      <button type="button" className="btn" onClick={share} data-testid="italy-result-share">
        <Bi t={ITU.result.share} inline />
      </button>
      {state !== "idle" && (
        <p className="small" role="status" data-testid="italy-result-share-state">
          <Bi t={state === "copied" ? ITU.result.copied : ITU.result.copyFailed} inline />
        </p>
      )}
      {state === "failed" && (
        <textarea className="it-result-text" readOnly rows={6} value={text}
          aria-label={label(ITU.result.cardTitle)} data-testid="italy-result-text" />
      )}
    </section>
  );
}
