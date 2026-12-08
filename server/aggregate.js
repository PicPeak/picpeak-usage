"use strict";
const {
  ALL_FEATURES, ALL_FEATURE_KEYS, CATALOGS, ALL_INVENTORY_KEYS, ALL_ACTIVITY_KEYS,
} = require("../protocol/schema.cjs");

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
    ALL_FEATURE_KEYS.map((key) => [key, { configured: 0, used: 0, reported: 0, used_reported: 0, used_30d: 0, recent_reported: 0 }]),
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
    // usage.v7+: use within the 30 days before the report.
    if (typeof signal?.used_30d === "boolean" && usedComparable(key, schemaVersion)) {
      totals[key].used_30d += Number(signal.used_30d);
      totals[key].recent_reported++;
    }
  }
}

// Installation totals (inventory, 30-day activity): the sum, how many
// installations supplied the value, and how many reported more than zero.
// Unknown is distinct from zero. Individual values never leave here.
const emptyTotals = (keys) => Object.fromEntries(keys.map((key) => [key, { total: 0, reported: 0, positive: 0 }]));
function addTotals(totals, values) {
  for (const key of Object.keys(totals)) {
    const value = values?.[key];
    if (!Number.isSafeInteger(value) || value < 0) continue;
    const total = totals[key].total + value;
    if (!Number.isSafeInteger(total)) throw new Error("Total exceeds safe integer range");
    totals[key].total = total;
    totals[key].reported++;
    if (value > 0) totals[key].positive++;
  }
}

const DISTRIBUTIONS = ["versions", "layouts", "schema_versions", "website_blocks", "project_parts"];

// One population's latest-report aggregate: what summary returns for all
// reporters and again for the active window, and what each history point is.
const emptyAggregate = () => ({
  installations: 0,
  inventory: emptyTotals(ALL_INVENTORY_KEYS),
  activity: emptyTotals(ALL_ACTIVITY_KEYS),
  features: emptyFeatureTotals(),
  ...Object.fromEntries(DISTRIBUTIONS.map((name) => [name, {}])),
  versions_reported: 0,
  layouts_reported: 0,
  website_blocks_reported: 0,
  project_parts_reported: 0,
});

function addReport(aggregate, report) {
  const schemaVersion = report.schema_version || "usage.v1";
  const count = (map, value) => { map[value] = (map[value] || 0) + 1; };
  aggregate.installations++;
  addTotals(aggregate.inventory, report.inventory);
  addTotals(aggregate.activity, report.activity);
  count(aggregate.schema_versions, schemaVersion);
  if (typeof report.picpeak_version === "string") {
    count(aggregate.versions, report.picpeak_version);
    aggregate.versions_reported++;
  }
  addFeatures(aggregate.features, report, schemaVersion);
  for (const [name, reported] of [["layouts", "layouts_reported"], ["website_blocks", "website_blocks_reported"], ["project_parts", "project_parts_reported"]]) {
    const field = name === "layouts" ? "gallery_layouts" : name;
    if (!Array.isArray(report[field])) continue;
    aggregate[reported]++;
    for (const value of report[field]) count(aggregate[name], value);
  }
}

module.exports = {
  usedComparable, emptyFeatureTotals, addFeatures, emptyAggregate, addReport, DISTRIBUTIONS,
};
