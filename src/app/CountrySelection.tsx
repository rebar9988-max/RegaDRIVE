import { useApp } from "./state";
import { langDir, pick } from "./i18n";
import { T } from "./strings";
import type { Bilingual } from "../content/types";

/**
 * First screen of a new visitor. It is drawn in the learner's interface language (Sorani on a first visit) and
 * choosing a country never changes that language. Kept free of the app shell, icons and content so that the
 * first paint needs as little code as possible.
 */
/** Flag as inline SVG (never emoji): Italy and Germany, drawn as plain stripes. */
export function FlagIcon({ country }: { country: "IT" | "DE" }) {
  const stripes = country === "IT" ? ["#009246", "#ffffff", "#ce2b37"] : ["#000000", "#dd0000", "#ffcc00"];
  return (
    <svg className="country-flag-svg" viewBox="0 0 60 40" aria-hidden="true" focusable="false">
      {stripes.map((fill, i) => country === "IT"
        ? <rect key={fill} x={i * 20} y="0" width="20" height="40" fill={fill} />
        : <rect key={fill} x="0" y={i * 13.34} width="60" height="13.34" fill={fill} />)}
      <rect x="0.5" y="0.5" width="59" height="39" fill="none" stroke="rgba(0,0,0,.18)" />
    </svg>
  );
}

function useText() {
  const { settings } = useApp();
  return (t: Bilingual) => { const p = pick(t, settings.lang); return <span lang={p.lang} dir={langDir(p.lang)}>{p.text}</span>; };
}

export function CountrySelection() {
  const { setSettings } = useApp();
  const tx = useText();
  return <main className="country-entry" id="main">
    <section className="country-panel" aria-labelledby="country-title">
      <img src="/brand/regadrive-logo.webp" width={252} height={84} alt="RegaDRIVE" fetchPriority="high" />
      <h1 id="country-title">{tx(T.chooseCountry)}</h1>
      <div className="country-options">
        <button type="button" className="country-card" onClick={() => setSettings({ country: "IT" })} data-testid="country-it">
          <span className="country-flag" aria-hidden="true"><FlagIcon country="IT" /></span><strong>{tx(T.italy)}</strong><span lang="it">Italia</span><span className="country-cta">{tx(T.choose)}</span>
        </button>
        <button type="button" className="country-card" onClick={() => setSettings({ country: "DE" })} data-testid="country-de">
          <span className="country-flag" aria-hidden="true"><FlagIcon country="DE" /></span><strong>{tx(T.germany)}</strong><span lang="de">Deutschland</span><span className="country-cta">{tx(T.choose)}</span>
        </button>
      </div>
      <p>{tx(T.countryLater)}</p>
    </section>
  </main>;
}

/** Shown inside the app shell for Italy until its content is reviewed. There is no country switch here: the only way back is the confirmed reset in Settings. */
export function ItalyPending() {
  const tx = useText();
  return <section className="card stack" data-testid="italy-pending">
    <span className="country-flag" aria-hidden="true"><FlagIcon country="IT" /></span>
    <h1>{tx(T.italy)} — <span lang="it">Patente B</span></h1>
    <p>{tx(T.italyPending)}</p>
  </section>;
}
