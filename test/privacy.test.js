const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const p = require('../protocol/protocol.cjs');
const { createDatabase, migrate } = require('../server/database');
const { createApp } = require('../server/app');
const { MIN_GROUP_SIZE, suppressAggregate } = require('../server/privacy');
const { usedComparable } = require('../server/aggregate');
const signedEnvelope = require('./helpers/signedEnvelope.cjs');

const SECRET = 'privacy-tests-only-maintainer-token-1234567890';

async function setup(t) {
  const db = createDatabase({ DATABASE_PATH: ':memory:' });
  t.after(() => db.destroy());
  await migrate(db);
  const now = Date.parse('2026-10-01T12:00:00.000Z');
  const app = createApp({ db, now: () => now, maintainerToken: SECRET, disableRateLimit: true });
  const c = app.locals.collector;
  const date = new Date(now).toISOString().slice(0, 10);
  async function install(version, features, inventory = { galleries: 3, photos: 40 }, layouts = ['grid']) {
    const id = { ...p.generateIdentity(), sequence: -1 };
    for (const [action, payload] of [
      ['register', { consent_version: p.CURRENT_CONSENT_VERSION }],
      ['report', { features: { ...p.emptyFeatures(), ...features }, inventory, picpeak_version: version,
        gallery_layouts: layouts, report_date: date, generated_at: new Date(now).toISOString() }],
    ]) {
      await c.receive(signedEnvelope(p.makePacket(id, action, id.sequence + 1, payload), id, now));
      id.sequence++;
    }
    return id;
  }
  const participant = (id, route, body) => (body
    ? request(app).post(route).send(body)
    : request(app).get(route)).set('Authorization', `Bearer ${id.installation_id}`).expect(200);
  return { app, install, participant, date };
}

test('participant aggregates show nothing from fewer than five installations; the maintainer sees all', async t => {
  const { app, install, participant, date } = await setup(t);
  const crm = { crm: { configured: true, used: true } };
  const ids = [];
  for (let n = 0; n < 4; n++) ids.push(await install('3.200.0', crm));
  let summary = (await participant(ids[0], '/api/participant/summary')).body;
  assert.equal(summary.min_group_size, MIN_GROUP_SIZE);
  assert.equal(summary.installations, 4);
  // How many installations answered stays visible; what they answered does not.
  assert.deepEqual(summary.features.crm, { configured: null, used: null, reported: 4, used_reported: 4, used_30d: null, recent_reported: 0 });
  assert.deepEqual(summary.inventory.photos, { total: null, reported: 4, positive: null });
  assert.deepEqual(summary.versions, {});
  assert.deepEqual(summary.suppressed, { versions: 4, layouts: 4, schema_versions: 4, website_blocks: 0, project_parts: 0 });

  // A fifth installation, on a rare beta build, completes the group.
  ids.push(await install('3.201.0-beta.0', crm, { galleries: 1, photos: 2 }, ['grid', 'masonry']));
  summary = (await participant(ids[0], '/api/participant/summary')).body;
  assert.deepEqual(summary.features.crm, { configured: 5, used: 5, reported: 5, used_reported: 5, used_30d: null, recent_reported: 0 });
  assert.deepEqual(summary.inventory.photos, { total: 162, reported: 5, positive: 5 });
  // Groups below the threshold inside a distribution are folded, not shown.
  assert.deepEqual(summary.versions, {});
  assert.deepEqual(summary.layouts, { grid: 5 });
  assert.deepEqual(summary.suppressed, { versions: 5, layouts: 1, schema_versions: 0, website_blocks: 0, project_parts: 0 });
  assert.ok(!JSON.stringify(summary).includes('3.201.0-beta.0'));

  const history = (await participant(ids[0], '/api/participant/history', { from: date, to: date })).body;
  assert.equal(history.min_group_size, MIN_GROUP_SIZE);
  assert.deepEqual(history.points[0].features.crm, summary.features.crm);
  assert.deepEqual(history.points[0].versions, {});
  // Own history is the participant's own data and is never filtered.
  const own = (await participant(ids[4], '/api/participant/history', { from: date, to: date, scope: 'own' })).body;
  assert.deepEqual(own.points[0].versions, { '3.201.0-beta.0': 1 });

  const maintainer = (await request(app).get('/api/maintainer/summary')
    .set('Authorization', `Bearer ${SECRET}`).expect(200)).body;
  assert.deepEqual(maintainer.versions, { '3.200.0': 4, '3.201.0-beta.0': 1 });
  assert.equal(maintainer.min_group_size, undefined);
});

test('suppression keeps the aggregate shape and never mutates the maintainer copy', () => {
  const aggregate = {
    installations: 6,
    features: { crm: { configured: 6, used: 2, reported: 6, used_reported: 3, used_30d: 0, recent_reported: 0 } },
    inventory: { galleries: { total: 9, reported: 4, positive: 3 } },
    versions: { a: 5, b: 1 }, layouts: {}, schema_versions: { 'usage.v6': 6 },
  };
  const copy = structuredClone(aggregate);
  const result = suppressAggregate(aggregate);
  assert.deepEqual(aggregate, copy);
  assert.deepEqual(result.features.crm, { configured: 6, used: null, reported: 6, used_reported: 3, used_30d: null, recent_reported: 0 });
  assert.deepEqual(result.inventory.galleries, { total: null, reported: 4, positive: null });
  assert.deepEqual(result.versions, { a: 5 });
  assert.deepEqual(result.suppressed, { versions: 1, layouts: 0, schema_versions: 0, website_blocks: 0, project_parts: 0 });
});

test('a reworded used question is never summed across catalog versions', () => {
  // usage.v6 redefined webhooks.used; every other key kept its question.
  assert.equal(usedComparable('webhooks', 'usage.v6'), true);
  assert.equal(usedComparable('webhooks', 'usage.v5'), false);
  assert.equal(usedComparable('webhooks', 'usage.v2'), false);
  assert.equal(usedComparable('crm', 'usage.v5'), true);
  // usage.v1 has no catalog; its legacy bits keep their original meaning.
  assert.equal(usedComparable('crm', 'usage.v1'), true);
  const changed = p.ALL_FEATURE_KEYS.filter(key =>
    Object.keys(p.CATALOGS).some(version => !usedComparable(key, version)));
  assert.deepEqual(changed, ['webhooks']);
});
