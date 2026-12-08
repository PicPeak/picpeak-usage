"use strict";
const p = require("../../protocol/protocol.cjs");
// The blocks a complete current-schema report carries besides features and
// layouts: every inventory and activity total (zero unless given) and the
// usage.v7 enums. Older-schema fixtures must not use this.
module.exports = function currentTotals(inventory = {}, activity = {}) {
  const version = p.CURRENT_SCHEMA_VERSION;
  return {
    inventory: { ...Object.fromEntries(p.inventoryKeysFor(version).map((key) => [key, 0])), ...inventory },
    activity: { ...Object.fromEntries(p.activityKeysFor(version).map((key) => [key, 0])), ...activity },
    website_blocks: [],
    project_parts: [],
  };
};
