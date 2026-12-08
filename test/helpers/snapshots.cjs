"use strict";
// Latest stored projection per installation, as the maintainer export carries
// it. Participants no longer receive per-installation records.
async function latestProjections(db) {
  const rows = await db("snapshots").select("projection").orderBy("installation_id");
  return { records: rows.map((r) => ({ schema_version: "usage.v1", ...JSON.parse(r.projection) })) };
}
module.exports = { latestProjections };
