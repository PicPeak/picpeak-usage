"use strict";

// Participants are other PicPeak operators, not the maintainer. Any number
// they see must come from at least this many installations, so a rare beta
// build, a lone early adopter or one installation's inventory cannot be
// singled out. The maintainer area is not filtered.
const MIN_GROUP_SIZE = 5;

const DISTRIBUTIONS = ["versions", "layouts", "schema_versions"];

function suppressAggregate(aggregate, k = MIN_GROUP_SIZE) {
  const features = Object.fromEntries(
    Object.entries(aggregate.features).map(([key, value]) => [
      key,
      {
        ...value,
        configured: value.reported >= k ? value.configured : null,
        used: value.used_reported >= k ? value.used : null,
      },
    ]),
  );
  const inventory = Object.fromEntries(
    Object.entries(aggregate.inventory).map(([key, value]) => [
      key,
      { ...value, total: value.reported >= k ? value.total : null },
    ]),
  );
  const suppressed = {};
  const distributions = {};
  for (const name of DISTRIBUTIONS) {
    distributions[name] = {};
    suppressed[name] = 0;
    for (const [value, count] of Object.entries(aggregate[name] || {})) {
      if (count >= k) distributions[name][value] = count;
      else suppressed[name] += count;
    }
  }
  const result = { ...aggregate, features, inventory, ...distributions, suppressed, min_group_size: k };
  if (aggregate.active) result.active = suppressAggregate(aggregate.active, k);
  return result;
}

const suppressHistory = (result, k = MIN_GROUP_SIZE) =>
  result.scope === "own"
    ? result
    : { ...result, min_group_size: k, points: result.points.map((point) => suppressAggregate(point, k)) };

module.exports = { MIN_GROUP_SIZE, suppressAggregate, suppressHistory };
