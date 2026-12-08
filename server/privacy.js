"use strict";

// Participants are other PicPeak operators, not the maintainer. Any number
// they see must come from at least this many installations, so a rare beta
// build, a lone early adopter or one installation's inventory cannot be
// singled out. The maintainer area is not filtered.
const MIN_GROUP_SIZE = 5;

const { DISTRIBUTIONS } = require("./aggregate");

function suppressAggregate(aggregate, k = MIN_GROUP_SIZE) {
  const features = Object.fromEntries(
    Object.entries(aggregate.features).map(([key, value]) => [
      key,
      {
        ...value,
        configured: value.reported >= k ? value.configured : null,
        used: value.used_reported >= k ? value.used : null,
        used_30d: value.recent_reported >= k ? value.used_30d : null,
      },
    ]),
  );
  const totals = (block) => Object.fromEntries(
    Object.entries(block || {}).map(([key, value]) => [
      key,
      value.reported >= k ? value : { ...value, total: null, positive: null },
    ]),
  );
  const inventory = totals(aggregate.inventory);
  const activity = totals(aggregate.activity);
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
  const result = { ...aggregate, features, inventory, activity, ...distributions, suppressed, min_group_size: k };
  if (aggregate.active) result.active = suppressAggregate(aggregate.active, k);
  return result;
}

const suppressHistory = (result, k = MIN_GROUP_SIZE) =>
  result.scope === "own"
    ? result
    : { ...result, min_group_size: k, points: result.points.map((point) => suppressAggregate(point, k)) };

module.exports = { MIN_GROUP_SIZE, suppressAggregate, suppressHistory };
