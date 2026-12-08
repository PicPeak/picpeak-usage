import { useLocale } from "./Locale";
import { linkedFeature } from "./maintainerLinks";
import { useEffect, useState } from "react";
import { api, type Summary, type Aggregate } from "./api";
import { catalog, featureText, configurationKind, featureCategory } from "./catalog";
import { messages, type Language } from "./historyLocale";
import { useRequestScope } from "./useRequestScope";

export type FeatureSelection = { feature: string };
type View = "all" | "majority" | "dormant" | "configured_unused" | "never" | "configuration" | "historical";
type Population = "active" | "all";
type Layout = "ranked" | "areas";
export type Status = "in_use" | "dormant" | "configured_unused" | "never" | "configured_only" | "not_measurable" | "suppressed" | "unanswered";
type Signal = Aggregate["features"][string];
const PREVIEW_SIZE = 8;
const TREND_WEEKS = 12;
const AREAS = ["gallery", "gallery_configuration", "crm", "accounting", "communication", "automation", "integration", "appearance", "operations"];

// One honest state per feature, derived from booleans only. "Never" means no
// installation answered yes, not that the capability is broken; "unanswered"
// means no installation in the population runs a schema that asks it.
export function featureStatus(signal: Signal, observesUse: boolean, kind: string): Status {
  if (observesUse) {
    if (!signal.used_reported && !signal.reported) return "unanswered";
    if (signal.used === null) return "suppressed";
    // usage.v7+ answers "used in the last 30 days" too; prefer it, so a
    // feature tried once and abandoned is no longer reported as in use.
    if (signal.recent_reported) {
      if (signal.used_30d === null) return "suppressed";
      if (signal.used_30d > 0) return "in_use";
      // "Dormant" only when every installation that answered "used" could
      // also answer the 30-day question; older schemas cannot say "not lately".
      if (signal.used > 0 && signal.recent_reported >= signal.used_reported) return "dormant";
    }
    if (signal.used > 0) return "in_use";
    if (kind !== "builtin" && signal.configured === null) return "suppressed";
    if (kind !== "builtin" && (signal.configured ?? 0) > 0) return "configured_unused";
    return "never";
  }
  if (kind === "builtin") return "not_measurable";
  if (!signal.reported) return "unanswered";
  if (signal.configured === null) return "suppressed";
  return signal.configured > 0 ? "configured_only" : "never";
}

type TrendPoint = { reporters: number; features: Record<string, Signal> };
function useWeeklyTrend(token: string, maintainer: boolean) {
  const signal = useRequestScope();
  const [points, setPoints] = useState<TrendPoint[] | null>(null);
  useEffect(() => {
    const request = new AbortController();
    const cancel = () => request.abort();
    signal.addEventListener("abort", cancel, { once: true });
    // Exactly TREND_WEEKS Monday-based weeks, the current one included.
    const today = new Date();
    const to = today.toISOString().slice(0, 10);
    const monday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) - ((today.getUTCDay() + 6) % 7) * 86400000;
    const from = new Date(monday - (TREND_WEEKS - 1) * 7 * 86400000).toISOString().slice(0, 10);
    api<{ points: TrendPoint[] }>(`/api/${maintainer ? "maintainer" : "participant"}/history`, {
      token, method: "POST", signal: request.signal,
      body: { from, to, interval: "week", ...(maintainer ? {} : { scope: "all" }) },
    }).then(value => setPoints(value.points)).catch(() => { if (!request.signal.aborted) setPoints([]); });
    return () => { request.abort(); signal.removeEventListener("abort", cancel); };
  }, [token, maintainer, signal]);
  return points;
}

export function FeatureAdoption({
  data, onExplore, token, maintainer = false,
}: {
  data: Summary;
  onExplore: (selection: FeatureSelection) => void;
  token: string;
  maintainer?: boolean;
}) {
  const { language, t } = useLocale();
  const [search, setSearch] = useState(linkedFeature);
  const [view, setView] = useState<View>("all");
  const [population, setPopulation] = useState<Population>("active");
  const [layout, setLayout] = useState<Layout>("ranked");
  const [showAll, setShowAll] = useState(false);
  const trend = useWeeklyTrend(token, maintainer);
  // Per-feature lines only once at least two weeks carry reports at all.
  const trendReady = !!trend && trend.filter(point => point.reporters > 0).length >= 2;
  const scope: Aggregate = population === "active" && data.active ? data.active : data;
  const allEntries = Object.entries(scope.features).map(([key, value]) => {
    const text = featureText(key, language);
    return { key, ...value, text, status: featureStatus(value, !!text.used, configurationKind(key)) };
  });
  const entries = allEntries.filter(entry => Object.hasOwn(catalog.features, entry.key));
  type Entry = typeof allEntries[number];
  const matches = (entry: Entry, filter: View) => {
    if (filter === "historical") return !Object.hasOwn(catalog.features, entry.key);
    if (filter === "majority") return !!entry.text.used && entry.used !== null && entry.used_reported > 0 && entry.used / entry.used_reported > 0.5;
    if (filter === "configured_unused") return entry.status === "configured_unused";
    if (filter === "dormant") return entry.status === "dormant";
    if (filter === "never") return entry.status === "never";
    if (filter === "configuration") return !entry.text.used;
    return true;
  };
  const share = (entry: Entry) => {
    const count = view === "configuration" ? entry.configured : entry.used;
    const reported = view === "configuration" ? entry.reported : entry.used_reported;
    return reported && count !== null ? count / reported : -1;
  };
  const filtered = (view === "historical" || (view === "all" && search.trim()) ? allEntries : entries).filter(entry => matches(entry, view))
    .filter(entry => `${entry.key} ${entry.text.name}`.toLocaleLowerCase(language).includes(search.trim().toLocaleLowerCase(language)))
    .sort((a, b) => share(b) - share(a)
      || (view === "configuration" ? b.reported - a.reported : b.used_reported - a.used_reported)
      || a.text.name.localeCompare(b.text.name, language));
  // Searching, quick views and the area layout never conceal matching
  // features behind the compact default preview.
  const visible = showAll || search.trim() || view !== "all" || layout === "areas" ? filtered : filtered.slice(0, PREVIEW_SIZE);
  const count = (status: Status) => entries.filter(entry => entry.status === status).length;
  const viewLabels = { all: t.adoptionAll, majority: t.adoptionMajority, dormant: t.statusDormant, configured_unused: t.statusConfiguredUnused, never: t.statusNever, configuration: t.adoptionConfiguration, historical: t.adoptionHistorical };
  const format = (value: number) => value.toLocaleString(language);
  const schemaMix = Object.entries(scope.schema_versions).sort(([a], [b]) => b.localeCompare(a));
  const card = (entry: Entry) => <FeatureCard key={entry.key} entry={entry} total={scope.installations} language={language}
    trend={trendReady ? trendSeries(trend!, entry.key, !!entry.text.used) : null} onExplore={onExplore} />;
  return <section className="panel section adoption-overview" id="adoption" aria-label={t.adoptionTitle}>
    <div className="section-heading">
      <div>
        <p className="eyebrow">{t.adoptionEyebrow}</p>
        <h2>{t.adoptionTitle}</h2>
      </div>
      {data.active && <div className="segmented" role="group" aria-label={t.populationLabel}>
        {(["active", "all"] as const).map(value => <button key={value} className="btn" aria-pressed={population === value}
          onClick={() => setPopulation(value)}>{value === "active" ? t.populationActive.replace("{days}", String(data.active!.window_days)) : t.populationAll}</button>)}
      </div>}
    </div>
    <p className="small muted section">{population === "active" && data.active
      ? t.adoptionIntroActive.replace("{days}", String(data.active.window_days))
      : t.adoptionIntro}</p>
    <dl className="adoption-stats">
      <div><dt>{population === "active" && data.active ? t.activeInstallations : t.reporters}</dt>
        <dd>{format(scope.installations)}</dd></div>
      <div><dt>{t.statusInUse}</dt><dd>{format(count("in_use"))}</dd></div>
      <div><dt>{t.statusConfiguredUnused}</dt><dd>{format(count("configured_unused"))}</dd></div>
      <div><dt>{t.statusNever}</dt><dd>{format(count("never"))}</dd></div>
    </dl>
    <p className="caption">
      {population === "active" && data.active && t.activeOfAll.replace("{active}", format(data.active.installations)).replace("{all}", format(data.installations))}
      {!!schemaMix.length && <>{population === "active" && data.active ? " · " : ""}{t.schemaMix}: {schemaMix.map(([version, n]) => `${version.replace("usage.", "")} ${format(n)}`).join(", ")}</>}
      {!!count("suppressed") && <> · {t.statusSuppressedCount.replace("{count}", String(count("suppressed")))}</>}
    </p>
    <p className="caption">{t.adoptionSemantics}</p>
    {data.min_group_size && <p className="caption">{t.minGroupNotice.replace("{k}", String(data.min_group_size))}</p>}
    {!scope.installations ? <p className="notice">{data.installations ? t.adoptionNoActive : t.adoptionEmpty}</p> : <>
      <div className="adoption-toolbar">
        <div className="adoption-views" role="group" aria-label={t.adoptionViews}>
          {(["all", "majority", ...(count("dormant") || view === "dormant" ? ["dormant"] as const : []), "configured_unused", "never", "configuration", "historical"] as const).map(filter => <button
            key={filter} className="btn" aria-pressed={view === filter}
            onClick={() => { setView(filter); setShowAll(false); }}
          >{viewLabels[filter]} <span>{(filter === "historical" ? allEntries : entries).filter(entry => matches(entry, filter)).length.toLocaleString(language)}</span></button>)}
        </div>
        <div className="adoption-toolbar-row">
          <label>{t.adoptionSearch}<input type="search" placeholder={t.adoptionSearchPlaceholder}
            value={search} onChange={e => setSearch(e.target.value)} /></label>
          <div className="segmented" role="group" aria-label={t.layoutLabel}>
            {(["ranked", "areas"] as const).map(value => <button key={value} className="btn" aria-pressed={layout === value}
              onClick={() => setLayout(value)}>{value === "ranked" ? t.layoutRanked : t.layoutAreas}</button>)}
          </div>
        </div>
      </div>
      <div className="adoption-result-summary caption" role="status">
        {t.adoptionShowing.replace("{shown}", String(visible.length)).replace("{total}", String(filtered.length))}
        {" · "}{view === "configuration" ? t.adoptionSortConfigured : t.adoptionSortUsed}
        {trend && !trendReady && <>{" · "}{t.trendTooShort}</>}
      </div>
      {layout === "ranked"
        ? <div className="adoption-features">{visible.map(card)}</div>
        : AREAS.map(area => {
          const members = visible.filter(entry => featureCategory(entry.key) === area);
          if (!members.length) return null;
          const inUse = members.filter(entry => entry.status === "in_use" || entry.status === "configured_only").length;
          return <section className="adoption-area" key={area} aria-label={t.areas[area as keyof typeof t.areas]}>
            <h3>{t.areas[area as keyof typeof t.areas]} <small>{t.areaSummary.replace("{used}", format(inUse)).replace("{total}", format(members.length))}</small></h3>
            <div className="adoption-features">{members.map(card)}</div>
          </section>;
        })}
      {!filtered.length && <p className="notice">{t.adoptionNoMatches}</p>}
      {layout === "ranked" && view === "all" && !search.trim() && filtered.length > PREVIEW_SIZE && <button className="btn section"
        onClick={() => setShowAll(value => !value)}>{showAll ? t.adoptionShowLess : t.adoptionShowAll.replace("{count}", String(filtered.length))}</button>}
    </>}
  </section>;
}

// Weekly share among installations that answered in that week; null where no
// one answered or the participant view suppressed the group.
function trendSeries(points: TrendPoint[], key: string, observesUse: boolean): (number | null)[] {
  return points.map(point => {
    const signal = point.features[key];
    if (!signal) return null;
    const count = observesUse ? signal.used : signal.configured;
    const reported = observesUse ? signal.used_reported : signal.reported;
    return count === null || !reported ? null : count / reported * 100;
  });
}

function FeatureCard({ entry, total, language, trend, onExplore }: {
  entry: { key: string; text: { name: string; configured: string; used?: string }; status: Status } & Signal;
  total: number; language: Language; trend: (number | null)[] | null; onExplore: (selection: FeatureSelection) => void;
}) {
  const t = messages[language];
  const kind = configurationKind(entry.key);
  return <article className="adoption-feature" aria-label={entry.text.name}>
    <div className="adoption-feature-name">
      <h3>{entry.text.name}</h3>
      <span className={`status status-${entry.status}`}>{t.statusLabels[entry.status]}</span>
      {!Object.hasOwn(catalog.features, entry.key) && <span className="badge">{t.adoptionLegacy}</span>}
      <details>
        <summary>{t.adoptionDefinition}</summary>
        <p><strong>{t.adoptionConfigured}:</strong> {entry.text.configured}</p>
        <p><strong>{t.adoptionUsed}:</strong> {entry.text.used || t.adoptionUseNotCollected}</p>
      </details>
    </div>
    {kind === "builtin"
      ? <div className="adoption-signal"><strong>{t.adoptionBuiltin}</strong><p className="caption">{t.adoptionAvailabilityOnly}</p></div>
      : <AdoptionSignal label={["flag", "capability"].includes(kind) ? t.adoptionEnabled : t.adoptionConfigured} yes={entry.configured} reported={entry.reported} total={total} language={language} />}
    {entry.text.used
      ? <div>
        <AdoptionSignal label={t.adoptionUsed} yes={entry.used} reported={entry.used_reported} total={total} language={language} />
        {!!entry.recent_reported && <AdoptionSignal label={t.used30d} yes={entry.used_30d} reported={entry.recent_reported} total={total} language={language} />}
      </div>
      : <div className="adoption-signal"><span className="small">{t.adoptionUsed}</span><p className="caption">{t.adoptionUseNotCollected}</p></div>}
    <div className="adoption-side">
      <Sparkline values={trend} language={language} />
      <button className="btn adoption-trend" onClick={() => onExplore({ feature: entry.key })}
        aria-label={`${t.adoptionTrend}: ${entry.text.name}`}>{t.adoptionTrend} <span aria-hidden="true">↗</span></button>
    </div>
  </article>;
}

function Sparkline({ values, language }: { values: (number | null)[] | null; language: Language }) {
  const t = messages[language];
  const known = (values || []).map((value, i) => [i, value] as const).filter((pair): pair is readonly [number, number] => pair[1] !== null);
  if (!values) return null;
  if (known.length < 2) return <p className="caption sparkline-empty">{t.trendNoLine}</p>;
  const width = 96, height = 24, x = (i: number) => i / Math.max(1, values.length - 1) * width, y = (v: number) => height - v / 100 * height;
  const first = known[0][1], last = known.at(-1)![1];
  const percent = (v: number) => `${v.toLocaleString(language, { maximumFractionDigits: 0 })}%`;
  const label = t.trendLabel.replace("{weeks}", String(values.length)).replace("{from}", percent(first)).replace("{to}", percent(last));
  return <figure className="sparkline" aria-label={label} role="img">
    <svg viewBox={`-2 -2 ${width + 4} ${height + 4}`} width={width} height={height} aria-hidden="true">
      <line x1="0" x2={width} y1={height} y2={height} className="sparkline-base" />
      <polyline points={known.map(([i, v]) => `${x(i)},${y(v)}`).join(" ")} className="sparkline-line" />
    </svg>
    <figcaption className="caption">{percent(first)} → {percent(last)}</figcaption>
  </figure>;
}

function AdoptionSignal({ label, yes, reported, total, language }: {
  label: string; yes: number | null; reported: number; total: number; language: Language;
}) {
  const t = messages[language];
  if (yes === null) return <div className="adoption-signal" aria-label={label}>
    <div className="adoption-signal-heading"><span>{label}</span><strong>—</strong></div>
    <p className="caption">{t.belowMinGroup}</p>
  </div>;
  const percent = reported ? yes / reported * 100 : null;
  const format = (value: number) => value.toLocaleString(language);
  const counts = `${format(yes)} ${t.adoptionYes} · ${format(reported - yes)} ${t.adoptionNo} · ${format(total - reported)} ${t.adoptionUnknown}`;
  return <div className="adoption-signal" aria-label={label}>
    <div className="adoption-signal-heading"><span>{label}</span><strong>{percent === null ? "—" : `${percent.toLocaleString(language, { maximumFractionDigits: 1 })}%`}</strong></div>
    {percent !== null && <div className="bar" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={percent} aria-valuetext={counts}><span style={{ width: `${percent}%` }} /></div>}
    <p className="caption">{percent === null ? `${t.unknown} · ${counts}` : counts}</p>
  </div>;
}
