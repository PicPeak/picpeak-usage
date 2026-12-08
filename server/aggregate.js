"use strict";
const { ALL_FEATURES, ALL_FEATURE_KEYS, CATALOGS } = require("../protocol/schema.cjs");

// A key whose `used` question was reworded in a later catalog measures a
// different thing under each wording (usage.v6 webhooks: admin test/replay
// became any successful delivery). Only reports asked the CURRENT question
// count towards its used share; the others stay unknown instead of being
// summed into the same number. Reports without a catalog (usage.v1) keep
// their original semantics.
const usedComparable = (key, schemaVersion) => {
  const asked = CATALOGS[schemaVersion]?.features?.[key]?.used;
  return !asked || JSON.stringify(asked) === JSON.stringify(ALL_FEATURES[key]?.used);
};

const emptyFeatureTotals = () =>
  Object.fromEntries(
    ALL_FEATURE_KEYS.map((key) => [key, { configured: 0, used: 0, reported: 0, used_reported: 0 }]),
  );

function addFeatures(totals, report, schemaVersion) {
  for (const key of ALL_FEATURE_KEYS) {
    const signal = report.features?.[key];
    // An older schema did not ask this question. Absence is NOT false.
    if (typeof signal?.configured === "boolean") {
      totals[key].configured += Number(signal.configured);
      totals[key].reported++;
    }
    if (typeof signal?.used === "boolean" && usedComparable(key, schemaVersion)) {
      totals[key].used += Number(signal.used);
      totals[key].used_reported++;
    }
  }
}

// One population's latest-report aggregate: what summary returns for all
// reporters and again for the active window.
const { emptyInventory, addInventory } = require("./inventory");
const emptyAggregate = () => ({
  installations: 0,
  inventory: emptyInventory(),
  features: emptyFeatureTotals(),
  versions: {},
  layouts: {},
  schema_versions: {},
  versions_reported: 0,
  layouts_reported: 0,
});

function addReport(aggregate, report) {
  const schemaVersion = report.schema_version || "usage.v1";
  aggregate.installations++;
  addInventory(aggregate.inventory, report);
  aggregate.schema_versions[schemaVersion] = (aggregate.schema_versions[schemaVersion] || 0) + 1;
  if (typeof report.picpeak_version === "string") {
    aggregate.versions[report.picpeak_version] = (aggregate.versions[report.picpeak_version] || 0) + 1;
    aggregate.versions_reported++;
  }
  addFeatures(aggregate.features, report, schemaVersion);
  if (Array.isArray(report.gallery_layouts)) aggregate.layouts_reported++;
  for (const layout of report.gallery_layouts || [])
    aggregate.layouts[layout] = (aggregate.layouts[layout] || 0) + 1;
}

module.exports = { usedComparable, emptyFeatureTotals, addFeatures, emptyAggregate, addReport };
