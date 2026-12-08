const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const p = require('../protocol/protocol.cjs');
const { createDatabase, migrate } = require('../server/database');
const { createApp } = require('../server/app');
const signedEnvelope = require('./helpers/signedEnvelope.cjs');

const SECRET = 'active-window-tests-only-token-1234567890';
const DAY = 86400000;

test('the active window counts only installations whose latest report is from the last 30 UTC days', async t => {
  const db = createDatabase({ DATABASE_PATH: ':memory:' });
  t.after(() => db.destroy());
  await migrate(db);
  let now = Date.parse('2026-10-01T12:00:00.000Z');
  const app = createApp({ db, now: () => now, maintainerToken: SECRET, disableRateLimit: true });
  const c = app.locals.collector;
  async function install(crmUsed) {
    const id = { ...p.generateIdentity(), sequence: -1 };
    const date = new Date(now).toISOString().slice(0, 10);
    for (const [action, payload] of [
      ['register', { consent_version: p.CURRENT_CONSENT_VERSION }],
      ['report', { features: { ...p.emptyFeatures(), crm: { configured: true, used: crmUsed } },
        report_date: date, generated_at: new Date(now).toISOString() }],
    ]) {
      await c.receive(signedEnvelope(p.makePacket(id, action, id.sequence + 1, payload), id, now));
      id.sequence++;
    }
  }
  // One early adopter that went quiet, then two current installations.
  await install(true);
  now += 40 * DAY;
  await install(false);
  await install(false);
  const summary = (await request(app).get('/api/maintainer/summary').set('Authorization', `Bearer ${SECRET}`).expect(200)).body;
  assert.equal(summary.installations, 3);
  assert.deepEqual(summary.features.crm, { configured: 3, used: 1, reported: 3, used_reported: 3, used_30d: 0, recent_reported: 0 });
  assert.equal(summary.active.since, '2026-10-12');
  assert.equal(summary.active.window_days, 30);
  assert.equal(summary.active.installations, 2);
  assert.deepEqual(summary.active.features.crm, { configured: 2, used: 0, reported: 2, used_reported: 2, used_30d: 0, recent_reported: 0 });

  // The window moves at UTC midnight without any new report: the cached
  // summary must not keep yesterday's population.
  now += 30 * DAY;
  const later = (await request(app).get('/api/maintainer/summary').set('Authorization', `Bearer ${SECRET}`).expect(200)).body;
  assert.equal(later.active.installations, 0);
  assert.equal(later.installations, 3);
});

test('participants get the active population suppressed like the all-time one', async t => {
  const db = createDatabase({ DATABASE_PATH: ':memory:' });
  t.after(() => db.destroy());
  await migrate(db);
  const now = Date.parse('2026-10-01T12:00:00.000Z');
  const app = createApp({ db, now: () => now, disableRateLimit: true });
  const id = { ...p.generateIdentity(), sequence: -1 };
  for (const [action, payload] of [
    ['register', { consent_version: p.CURRENT_CONSENT_VERSION }],
    ['report', { features: { ...p.emptyFeatures(), crm: { configured: true, used: true } }, picpeak_version: '3.200.0',
      report_date: '2026-10-01', generated_at: new Date(now).toISOString() }],
  ]) {
    await app.locals.collector.receive(signedEnvelope(p.makePacket(id, action, id.sequence + 1, payload), id, now));
    id.sequence++;
  }
  const summary = (await request(app).get('/api/participant/summary').set('Authorization', `Bearer ${id.installation_id}`).expect(200)).body;
  assert.equal(summary.active.installations, 1);
  assert.equal(summary.active.min_group_size, 5);
  assert.deepEqual(summary.active.features.crm, { configured: null, used: null, reported: 1, used_reported: 1, used_30d: null, recent_reported: 0 });
  assert.deepEqual(summary.active.versions, {});
  assert.equal(summary.active.suppressed.versions, 1);
});
