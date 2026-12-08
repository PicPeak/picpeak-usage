import { useLocale } from "./Locale";
import { type Aggregate, type Summary, type Totals } from "./api";
import { catalog, inventoryText, activityText } from "./catalog";

export function InventorySummary({ inventory }: Pick<Summary, "inventory">) {
  const { language, t } = useLocale();
  return <section className="panel section" aria-label={t.inventoryTitle}>
    <div className="section-heading">
      <h2>{t.inventoryTitle}</h2>
    </div>
    <p className="caption">{t.inventorySummary}</p>
    <ul className="stats">
      {(["galleries", "photos"] as const).map(key => <li key={key}>
        <span className="label">{t[key]}</span>
        <strong>{!inventory?.[key]?.reported ? t.unknown
          : inventory[key].total === null ? "—" : inventory[key].total.toLocaleString(language)}</strong>
        <small>{t.inventoryReported}: {(inventory?.[key]?.reported || 0).toLocaleString(language)}
          {inventory?.[key]?.reported && inventory[key].total === null ? ` · ${t.belowMinGroup}` : ""}</small>
      </li>)}
    </ul>
  </section>;
}

// usage.v7 volumes: how widely each total is non-zero, and how large it is.
// The share of installations above zero answers "is this used at all"; the
// average per reporting installation answers "how much".
export function VolumeSummary({ data }: { data: Aggregate & { window_days?: number } }) {
  const { language, t } = useLocale();
  const rows = [
    ...Object.keys(catalog.inventory).filter(key => key !== "galleries" && key !== "photos")
      .map(key => ({ key, block: "inventory" as const, text: inventoryText(key, language), value: data.inventory?.[key] })),
    ...Object.keys(catalog.activity)
      .map(key => ({ key, block: "activity" as const, text: activityText(key, language), value: data.activity?.[key] })),
  ];
  const format = (value: number) => value.toLocaleString(language, { maximumFractionDigits: 1 });
  const anyReported = rows.some(row => row.value?.reported);
  return <section className="panel section volumes" aria-label={t.volumesTitle}>
    <div className="section-heading">
      <div>
        <p className="eyebrow">{t.volumesEyebrow}</p>
        <h2>{t.volumesTitle}</h2>
      </div>
    </div>
    <p className="caption">{t.volumesIntro}</p>
    {!anyReported ? <p className="notice">{t.volumesEmpty}</p> : <div className="table-scroll" tabIndex={0}>
      <table>
        <thead><tr>
          <th>{t.volumesMeasure}</th>
          <th>{t.volumesInUse}</th>
          <th>{t.volumesAverage}</th>
          <th>{t.volumesTotal}</th>
        </tr></thead>
        <tbody>{rows.map(({ key, block, text, value }) => <tr key={`${block}.${key}`}>
          <th scope="row"><span>{text.name}</span><details><summary>{t.adoptionDefinition}</summary><p className="caption">{text.description}</p></details></th>
          <VolumeCells value={value} format={format} />
        </tr>)}</tbody>
      </table>
    </div>}
  </section>;
}

function VolumeCells({ value, format }: { value?: Totals; format: (value: number) => string }) {
  const { t } = useLocale();
  if (!value?.reported) return <><td colSpan={3} className="muted">{t.volumesNotReported}</td></>;
  if (value.total === null || value.positive === null)
    return <><td colSpan={3} className="muted">{t.belowMinGroup} ({value.reported})</td></>;
  const share = value.positive / value.reported * 100;
  return <>
    <td>
      <strong>{format(share)}%</strong>
      <div className="bar" role="meter" aria-label={t.volumesInUse} aria-valuemin={0} aria-valuemax={100} aria-valuenow={share}
        aria-valuetext={`${value.positive} / ${value.reported}`}><span style={{ width: `${share}%` }} /></div>
      <span className="caption">{value.positive} / {value.reported}</span>
    </td>
    <td>{format(value.total / value.reported)}</td>
    <td>{format(value.total)}</td>
  </>;
}
