import { useLocale } from "./Locale";
import { useState } from "react";
import { catalog, featureText, inventoryText, activityText, blockText } from "./catalog";
import catalogDe from "./locales/catalog.de.json";

export function FeatureCatalog() {
  const { language: lang, t } = useLocale();
  const [search, setSearch] = useState("");
  const entries = Object.entries(catalog.features)
    .map(([key, value]) => ({ key, value, text: featureText(key, lang) }))
    .filter(({ key, text }) =>
      `${key} ${text.name}`.toLowerCase().includes(search.toLowerCase()));
  return <section className="panel section" id="feature-catalog" lang={lang}>
    <h2>{t.catalogTitle}</h2>
    <div className="controls">
      <label>{t.catalogSearch}
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
      </label>
    </div>
    <p>{t.catalogDisclosure}</p>
    <p>{t.catalogVersionDisclosure}</p>
    <p>{t.downloadSignals}</p>
    <p className="notice">{t.accessDisclosure}</p>
    <section className="section">
      <h3>{t.inventoryTitle}</h3>
      <p>{t.inventoryCatalog}</p>
      {Object.keys(catalog.inventory).map((key) => {
        const text = inventoryText(key, lang);
        return <p key={key}>
          <strong>{text.name}</strong> · <code>inventory.{key}</code>: {text.description}
        </p>;
      })}
    </section>
    <section className="section">
      <h3>{t.activityCatalogTitle}</h3>
      <p>{t.activityCatalogIntro}</p>
      {Object.keys(catalog.activity).map((key) => {
        const text = activityText(key, lang);
        return <p key={key}>
          <strong>{text.name}</strong> · <code>activity.{key}</code>: {text.description}
        </p>;
      })}
      {(["website_blocks", "project_parts"] as const).map((block) => {
        const text = blockText(block, lang);
        return <p key={block}>
          <strong>{text.name}</strong> · <code>{block}</code>: {text.description}{" "}
          <code>{catalog[block].values.join(", ")}</code>
        </p>;
      })}
      <p><strong>{t.used30d}</strong> · <code>used_30d</code>: {lang === "de" ? catalogDe.recent_use : catalog.recent_use.en}</p>
    </section>
    {entries.map(({ key, value, text }) => <details className="catalog-entry" key={key}>
      <summary>{text.name} <small><code>{key}</code> · {value.since}</small></summary>
      <p><strong>{t.catalogConfigured}:</strong> {text.configured}</p>
      <p>{text.used
        ? <><strong>{t.catalogUsed}:</strong> {text.used}</>
        : t.catalogConfigurationOnly}</p>
    </details>)}
    {!entries.length && <p>{t.catalogEmpty}</p>}
    <p><a className="textlink ink" href="/schema/features.v7.json">JSON: features.v7</a></p>
  </section>;
}
