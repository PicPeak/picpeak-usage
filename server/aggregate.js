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

module.exports = { usedComparable, emptyFeatureTotals, addFeatures };
