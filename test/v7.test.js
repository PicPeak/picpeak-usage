const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const request = require('supertest');
const p = require('../protocol/protocol.cjs');
const { createDatabase, migrate } = require('../server/database');
const { createApp } = require('../server/app');
const signedEnvelope = require('./helpers/signedEnvelope.cjs');
const currentTotals = require('./helpers/currentReport.cjs');

const SECRET = 'v7-tests-only-maintainer-token-1234567890';

test('v7 is closed, size-bounded and leaves v1–v6 validation byte-for-byte immutable', () => {
  // Pinned before v7: no earlier wire version may move.
  for (const [version, hash] of Object.entries({
    'usage.v5': '373ebe919a536e31529ba80e3a8709d801c3a9b6888d77bce1f1d516d2322587',
  })) assert.equal(crypto.createHash('sha256').update(JSON.stringify(p.ingressEnvelopeSchemas[version])).digest('hex'), hash);
  assert.equal(crypto.createHash('sha256').update(JSON.stringify(p.ingressEnvelopeSchemas['usage.v6'])).digest('hex').slice(0, 16), '77117ae600d41ab4');
  assert.equal(p.CURRENT_SCHEMA_VERSION, 'usage.v7');
  assert.equal(p.CONSENT_VERSIONS['usage.v7'], 'usage-consent.v7');
  // Every v6 question keeps its exact wording, so earlier answers stay comparable.
  for (const [key, definition] of Object.entries(p.CATALOGS['usage.v6'].features))
    assert.deepEqual(p.CATALOGS['usage.v7'].features[key], definition, key);
  assert.equal(p.featureKeysFor('usage.v7').length, 119);
  assert.equal(p.ALL_FEATURE_KEYS.length, 126);
  assert.deepEqual(p.inventoryKeysFor('usage.v6'), ['galleries', 'photos']);
  assert.equal(p.inventoryKeysFor('usage.v7').length, 9);
  assert.deepEqual(p.layoutsFor('usage.v6'), p.LAYOUTS);
  assert.ok(!p.LAYOUTS.includes('gallery-folio') && p.layoutsFor('usage.v7').includes('gallery-folio'));

  const id = p.generateIdentity(), now = new Date('2026-12-08T12:00:00.000Z');
  const features = p.emptyFeatures();
  assert.deepEqual(features.crm, { configured: false, used: false, used_30d: false });
  assert.deepEqual(features.gallery_download_limit, { configured: false });
  const max = Object.fromEntries;
  const payload = {
    picpeak_version: '3.299.99-beta.99', report_date: '2026-12-08', generated_at: now.toISOString(),
    features, gallery_layouts: p.layoutsFor('usage.v7'),
    inventory: max(p.inventoryKeysFor('usage.v7').map(key => [key, p.MAX_INVENTORY_COUNT])),
    activity: max(p.activityKeysFor('usage.v7').map(key => [key, p.MAX_INVENTORY_COUNT])),
    website_blocks: p.WEBSITE_BLOCKS, project_parts: p.PROJECT_PARTS,
  };
  const signed = changes => p.signPacket(p.makePacket(id, 'report', 1, { ...payload, ...changes }), id, now);
  const e = signed({});
  assert.ok(Buffer.byteLength(JSON.stringify(e)) < p.MAX_BYTES);
  assert.deepEqual(p.verifyEnvelope(e, now.getTime()).payload, payload);
  for (const change of [
    { activity: { ...payload.activity, per_gallery: 3 } },
    { activity: { ...payload.activity, guest_downloads: -1 } },
    { activity: { ...payload.activity, guest_downloads: 1.5 } },
    { inventory: { ...payload.inventory, customer_names: 1 } },
    { website_blocks: ['hero', 'my-secret-block'] },
    { website_blocks: ['hero', 'hero'] },
    { project_parts: ['brief', 'notes'] },
    { features: { ...features, crm: { configured: true, used: true, used_30d: 3 } } },
    { features: { ...features, crm: { configured: true, used: true, used_30d: true, last_used: '2026-12-01' } } },
    { features: { ...features, gallery_download_limit: { configured: true, used_30d: true } } },
    { gallery_layouts: ['gallery-folio', 'folio-secret'] },
  ]) assert.throws(() => p.verifyEnvelope(signed(change), now.getTime()), JSON.stringify(change).slice(0, 80));
});

async function setup(t) {
  const db = createDatabase({ DATABASE_PATH: ':memory:' });
  t.after(() => db.destroy());
  await migrate(db);
  let now = Date.parse('2026-12-08T12:00:00.000Z');
  const app = createApp({ db, now: () => now, maintainerToken: SECRET, disableRateLimit: true });
  const c = app.locals.collector;
  const send = async (id, action, payload, version = p.CURRENT_SCHEMA_VERSION) => {
    const receipt = await c.receive(signedEnvelope(p.makePacket(id, action, id.sequence + 1, payload, version), id, now));
    id.sequence++;
    return receipt;
  };
  const report = (extra = {}) => ({
    report_date: new Date(now).toISOString().slice(0, 10), generated_at: new Date(now).toISOString(),
    features: p.emptyFeatures(), gallery_layouts: ['grid'], ...currentTotals(), ...extra,
  });
  const maintainer = async () => (await request(app).get('/api/maintainer/summary').set('Authorization', `Bearer ${SECRET}`).expect(200)).body;
  return { app, c, send, report, maintainer, tick: days => { now += days * 86400000; } };
}

test('v7 requires its own consent; a v6 participant keeps its scope until it upgrades', async t => {
  const { c, send, report, maintainer, tick } = await setup(t);
  const a = { ...p.generateIdentity(), sequence: -1 };
  await send(a, 'register', { consent_version: 'usage-consent.v6' }, 'usage.v6');
  await send(a, 'report', { report_date: '2026-12-08', generated_at: '2026-12-08T12:00:00.000Z',
    features: { crm: { configured: true, used: true } } }, 'usage.v6');
  await assert.rejects(c.receive(signedEnvelope(p.makePacket(a, 'report', a.sequence + 1, report(), 'usage.v7'), a, Date.parse('2026-12-08T12:00:00.000Z'))),
    { code: 'CONSENT_REQUIRED' });
  let summary = await maintainer();
  // A v6 report cannot answer the 30-day question: unknown, not "no".
  assert.equal(summary.features.crm.recent_reported, 0);
  assert.equal(summary.activity.guest_downloads.reported, 0);
  await send(a, 'consent', { consent_version: 'usage-consent.v7' });
  tick(1);
  await send(a, 'report', report({ activity: { ...currentTotals().activity, guest_downloads: 12 } }));
  summary = await maintainer();
  assert.deepEqual(summary.activity.guest_downloads, { total: 12, reported: 1, positive: 1 });
  assert.equal(summary.features.crm.recent_reported, 1);
});

test('v7 totals, 30-day use and fixed lists aggregate per installation and are suppressed below five', async t => {
  const { app, send, report, maintainer } = await setup(t);
  const ids = [];
  const zip = [0, 3, 0, 40, 7];
  for (let n = 0; n < 5; n++) {
    const id = { ...p.generateIdentity(), sequence: -1 };
    ids.push(id);
    await send(id, 'register', { consent_version: p.CURRENT_CONSENT_VERSION });
    const totals = currentTotals({ videos: n, website_pages: n === 4 ? 6 : 0 }, { guest_zip_downloads: zip[n] });
    await send(id, 'report', report({
      ...totals,
      features: { ...p.emptyFeatures(), website_builder: { configured: true, used: n > 1, used_30d: n > 3 } },
      website_blocks: n < 4 ? ['hero'] : ['hero', 'gallery', 'customHtml'],
      project_parts: n === 0 ? ['brief'] : [],
      gallery_layouts: n === 0 ? ['gallery-folio'] : ['grid'],
    }));
    if (n === 3) {
      // Four installations: participants see who answered, never what.
      const partial = (await request(app).get('/api/participant/summary').set('Authorization', `Bearer ${id.installation_id}`).expect(200)).body;
      assert.deepEqual(partial.activity.guest_zip_downloads, { total: null, reported: 4, positive: null });
      assert.deepEqual(partial.features.website_builder, { configured: null, used: null, reported: 4, used_reported: 4, used_30d: null, recent_reported: 4 });
      assert.deepEqual(partial.website_blocks, {});
    }
  }
  const summary = await maintainer();
  assert.deepEqual(summary.activity.guest_zip_downloads, { total: 50, reported: 5, positive: 3 });
  assert.deepEqual(summary.inventory.videos, { total: 10, reported: 5, positive: 4 });
  assert.deepEqual(summary.features.website_builder, { configured: 5, used: 3, reported: 5, used_reported: 5, used_30d: 1, recent_reported: 5 });
  assert.deepEqual(summary.website_blocks, { hero: 5, gallery: 1, customHtml: 1 });
  assert.equal(summary.website_blocks_reported, 5);
  assert.deepEqual(summary.project_parts, { brief: 1 });
  assert.equal(summary.layouts['gallery-folio'], 1);

  const participant = (await request(app).get('/api/participant/summary').set('Authorization', `Bearer ${ids[0].installation_id}`).expect(200)).body;
  assert.deepEqual(participant.activity.guest_zip_downloads, { total: 50, reported: 5, positive: 3 });
  assert.deepEqual(participant.inventory.website_pages, { total: 6, reported: 5, positive: 1 });
  // Lists are folded below five like layouts: one installation's custom HTML
  // block or project brief is not singled out.
  assert.deepEqual(participant.website_blocks, { hero: 5 });
  assert.deepEqual(participant.project_parts, {});
  assert.equal(participant.suppressed.website_blocks, 2);
  assert.equal(participant.suppressed.project_parts, 1);
  assert.equal(participant.active.activity.guest_zip_downloads.total, 50);

  const history = (await request(app).post('/api/maintainer/history').set('Authorization', `Bearer ${SECRET}`)
    .send({ from: '2026-12-08', to: '2026-12-08' }).expect(200)).body;
  assert.deepEqual(history.points[0].activity.guest_zip_downloads, summary.activity.guest_zip_downloads);
  assert.equal(history.points[0].reporters, 5);
  assert.equal(history.points[0].installations, undefined);
});
