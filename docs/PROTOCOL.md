# Versioned usage protocol (usage.v1 / usage.v2 / usage.v3 / usage.v4 / usage.v5 / usage.v6 / usage.v7)

Implements the backend-signs/backend-sends decision in
[#1110's transport follow-up](https://github.com/PicPeak/picpeak/issues/1110#issuecomment-5367220785).
Browser transport is not implemented. CORS is not authentication.

## Exact envelope

`POST /api/envelopes` accepts at most 16 KiB of uncompressed JSON. The complete
closed sender JSON Schemas are at `/schema/usage.v1.json`, `/schema/usage.v2.json`, `/schema/usage.v3.json`, `/schema/usage.v4.json`, `/schema/usage.v5.json`, `/schema/usage.v6.json`, and `/schema/usage.v7.json`.
The current field catalog is at `/schema/features.v7.json`; the v2/v3 catalogs retain their original definitions. Unknown fields are rejected at
every level. No arbitrary attributes or free-form telemetry are supported.

| Field                    | Meaning                                                       |
| ------------------------ | ------------------------------------------------------------- |
| `packet.schema_version`  | Literal `usage.v1` … `usage.v7`; never inferred from payload |
| `packet.installation_id` | SHA-256 of Ed25519 SPKI public-key DER, lowercase hex         |
| `packet.packet_id`       | UUIDv4 identifying an immutable operation                     |
| `packet.action`          | `register`, `report`, `delete`, `feedback`, `vote`, `session`; v2–v7 also `consent` |
| `packet.sequence`        | 0 at registration; increments per accepted operation          |
| `packet.payload`         | Action-specific closed schema, below                          |
| `public_key`             | Ed25519 SPKI DER, unpadded base64url                          |
| `issued_at`              | UTC ISO-8601 with milliseconds, within 5 minutes              |
| `nonce`                  | UUIDv4; reused nonces rejected                                |
| `signature`              | Ed25519 signature, unpadded base64url                         |

Sign the UTF-8 canonical JSON of the envelope without `signature`. Recursively
sort object keys lexicographically, preserve array order, and use JSON
string/primitive serialization. The schema excludes non-finite numbers,
undefined values, unsafe integers, and arbitrary numeric fields. Use the
included protocol implementation and conformance fixtures.

Identity is self-certifying: registration proves possession of the private key.
The key never enters browser storage. HTTPS authenticates the collector.
PicPeak validates receipt operation ID, identity, action, sequence, packet
digest, and status before acknowledging delivery.

Retries reuse the immutable packet with a fresh issue time, nonce, and signature.
An accepted packet with matching digest receives its original non-secret receipt, without
another data point. Conflicting packet IDs or sequences are rejected. A full
clone of the same private key is cryptographically indistinguishable; local
storage binding and diverging sequence detection provide additional safeguards.

## Backward-compatible report reception

All published report versions remain supported when the collector or PicPeak
changes. The receiver selects the declared `packet.schema_version`, never the
installed PicPeak version or the newest schema. A v4-consented installation may
still deliver v1/v2/v3 packets after an upgrade or restore. No current-release
minimum is imposed on `picpeak_version`.

The separate, closed reception schemas are published at
`/schema/ingress/usage.v1.json`, `/schema/ingress/usage.v2.json` and
`/schema/ingress/usage.v3.json` and `/schema/ingress/usage.v4.json`. For `report` only, they accept omitted or `null`
measurements: `picpeak_version`, `features`, individual capabilities and their
known `configured`/`used` members, `gallery_layouts`, and v3/v4/v5/v6 `inventory` with
either or both totals. Other supplied values retain their original types,
bounds and per-version allowlists. A missing value is unknown, never false or
zero; an explicit empty layout list is known and means no layouts were reported.

The envelope, identity, signature, action, sequence, `report_date` and
`generated_at` remain mandatory. Registration, consent, feedback and other
actions retain their exact schemas. Unknown schema versions, extra fields,
wrong types and fields outside the declared consent scope are not accepted.
This prevents compatibility handling from admitting arbitrary sensitive data.

`verifyReceivedEnvelope` validates partial reports and verifies the signature
over the exact original object. Nothing is stripped, renamed, coerced or filled
before signature verification or storage. Original envelopes, receipt digests
and exports remain unchanged. `signPacket` and `verifyEnvelope` still enforce
the immutable complete sender schemas, including all original v1/v2/v3 fields and the separate v4 fields.

Delayed reports retain their original logical day in history and cannot replace
a newer snapshot. There is no maximum report age; the signed transport envelope
must still be fresh. Resending an old packet with a new issue time, nonce and
signature is supported without changing its ID or payload. Existing sequence,
idempotency, daily report limits, consent checks and deletion rules still apply.

Aggregates and histories count known values independently for every field.
`versions_reported` and `layouts_reported` provide the denominators for those
distributions. Each period uses the reporter's latest complete or partial
snapshot as a whole: missing fields are never carried forward from an earlier
report. Opt-out removes partial contributions just like complete ones.

Future changes must preserve all existing sender and reception contracts, add
new measurements in a new consented schema, and pass the historical/partial
report regression matrix. Do not reuse old keys with different meanings.

## usage.v4 download configuration

v4 has 86 capabilities and the same two inventory totals as v3. Only
`gallery_downloads` is replaced with `gallery_downloads_restricted`, a
configuration-only boolean: at least one gallery explicitly disables downloads.
The v2/v3 allowed-downloads question stays accepted and independently visible in
history. Both may be true for mixed galleries; neither value can be derived from
the other. A report lacking either question is unknown for that question.

A signed `usage-consent.v4` upgrade is required for v1/v2/v3 installations. Local
collection changes only after its matching receipt. Pending reports are delivered
unchanged before the upgrade; keep the same packet ID, sequence, original date,
payload and digest. Retrying signs the same packet with fresh transport metadata.
Rebuilding a payload under an existing packet ID causes a conflict if the original
receipt was lost. No migration or rewriting of stored reports is required.

## Actions

- `register`: the matching `usage-consent.v1`, `usage-consent.v2`, `usage-consent.v3`, `usage-consent.v4`, `usage-consent.v5` or `usage-consent.v6`,
  with sequence zero. A second
  different registration for the same identity conflicts.
- `report`: `picpeak_version`, `report_date`, `generated_at`, `features`, and
  `gallery_layouts`. Dates are UTC. Version accepts release versions and
  numbered alpha/beta/rc prereleases, not arbitrary build labels. One accepted
  report per logical day; at most two per receipt day to allow a delayed report
  plus the current day. Failed delivery remains durable in PicPeak.
- `delete`: empty payload. Requires ownership proof, even for a stale sequence.
  Atomically deletes active records. Repeating deletion safely handles lost
  receipts. A one-way revocation digest blocks replayed old registrations.
- `feedback`: UUID `feedback_id`, kind (`feedback`, `feature_request`,
  `testimonial`), title (1–120 characters), body (1–4000), name (0–80),
  `allow_public`, `allow_marketing`. Deliberate submissions, separate from
  telemetry. Publication defaults off and requires permission plus review.
  Marketing permission is valid only for a public-authorized testimonial.
- `vote`: target feature-request UUID and `voted` boolean. Target must be
  published. At most one vote per installation/request.
- `session`: empty payload. Returns a pseudorandom, server-key-derived 15-minute participant token for
  portal voting. It cannot send reports, delete data, or moderate. Transfer via
  URL fragment; the UI removes it immediately and keeps it only in memory.
  The token is never stored in a receipt. Re-signing the same command can return
  the same token only while it remains valid. Expired/rotated/migrated sessions
  return the accepted receipt with `session_expired: true` and no token; request
  a new session with the next sequence, never reuse that expired command.

Daily per-installation limits: 10 feedback items, 50 sessions, 100 signed vote
changes, and 100 portal vote changes. Transport and global registration limits
provide additional abuse controls. Signatures prevent impersonating another
installation; they cannot attest that a self-hosted client runs unmodified code.

## v3 capabilities and inventory

`usage.v3` adds 13 capabilities to the 73 in v2: XMP exports, successful photo
replacement, photographer marks, gallery folders, PicTransfer upload links,
active workflow configuration, S3 auto-import configuration, invoice import,
combined billing, manual monthly billing, document conversion, capture-date
sorting and original download filenames. ML face recognition remains its
existing capability bit; no faces, embeddings or recognition results are sent.

v3 report payloads additionally require the closed object
`inventory: { galleries: integer, photos: integer }`. Both integers are in
0..1,000,000,000. Galleries count current event records, including drafts and
archives. Photos count current non-video photo records, including retained
archive and guest-upload records; thumbnails and deleted records are excluded.
They count database records, not unique files or completed uploads. There are
no entity IDs, names, per-gallery breakdowns or other inventory fields.

Explicit `usage.v3 / consent` with `{ "consent_version": "usage-consent.v3" }`
upgrades v1 or v2. A report cannot exceed the stored consent version; consent
cannot downgrade. v1/v2 schemas, catalogs and old signed envelopes remain
unchanged. The client stays on the old scope, without new markers or count
queries, until a matching upgrade receipt. Opt-out wins over late receipts.

Summary and history contain `inventory.galleries` and `inventory.photos`, each
with `{ total, reported }`. `reported` counts installations supplying that field.
An older schema contributes neither a zero nor a denominator. History uses only
the latest report per installation within each period; it does not accumulate
daily inventories or forward-fill missing periods. Totals can change when the
reporting population changes. Raw exports and maintainer access include
consented inventory totals under the existing access controls; participant
aggregates show a total only when at least five installations supplied it.
Opt-out removes these contributions from current and historical results.

## v2 compatibility and explicit consent upgrades

The [complete feature catalog and coverage matrix](FEATURE_COVERAGE.md) documents
every one of the 73 capabilities, its source, meaning and exclusions. v2 has
56 configured/used pairs plus 17 configuration-only booleans; those objects
forbid `used`. v1 remains unchanged with its 19 pairs. No new counters, free-form
values or visitor observations. Both applications ship identical catalogs.

The original v2 `consent` is a signed command with exactly
`{ "consent_version": "usage-consent.v2" }`. It upgrades an existing v1
installation, never another identity, and is limited to one accepted upgrade
(at most one per day). Same-packet retries return the original receipt; a second
distinct upgrade returns CONSENT_ALREADY_CURRENT. A v2 report without stored
v2 consent returns CONSENT_REQUIRED, without advancing sequence or storing data.
Old v1 envelopes remain accepted/exportable, including delayed v1 reports.

Client acknowledgement atomically starts the expanded observation period and
clears old local markers. Until confirmed, only v1 markers/fields are collected.
An upgrade does not bypass the one-report-per-UTC-day rule. Opt-out always wins,
including lost receipts and in-flight consent responses. Identity and accepted
raw history are unchanged by upgrading. See OPERATIONS.md for deployment order.

Aggregate records now explicitly include their originating `schema_version`;
legacy projections lacking it are returned as v1. Missing fields stay absent.
Summary entries have `configured`, `used`, `reported`, `used_reported` counts.
Divide configured by reported, used by used_reported; denominator zero means
not collected, not 0%. `schema_versions` counts the latest reports by schema.
This avoids interpreting non-consenting v1 installations as not using v2 features.

## Legacy v1 feature signals

All features have `configured` and `used` booleans. Used is monotonic since the
current participation began. Opt-out clears all local markers.

| Feature                                                                                    | Configured                                           | Used                                                                 |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------- | -------------------------------------------------------------------- |
| `crm`                                                                                      | Clients flag                                         | Successful admin customer/CRM operation                              |
| `crm_quotes`, `crm_invoices`, `crm_contracts`, `crm_projects`, `crm_calendar`, `crm_hours` | Corresponding capability flag                        | Successful admin capability API operation                            |
| `customer_portal`                                                                          | Portal flag                                          | Successful admin invitation/send-invitation                          |
| `accounting`, `workflows`, `newsletters`                                                   | Corresponding flag                                   | Successful admin capability API operation                            |
| `face_recognition`                                                                         | Faces flag                                           | Admin faces/people operation, never visitor search                   |
| `custom_css`                                                                               | Nonempty applied global or event CSS                 | Applied CSS observed after consent; no CSS text sent                 |
| `oauth`                                                                                    | Enabled OIDC with issuer/client ID                   | Successful admin SSO callback after consent                          |
| `smtp`                                                                                     | Global or mail-account SMTP host configured          | Successful admin email test/send request                             |
| `whatsapp`                                                                                 | Enabled flag and configured enabled sender           | Successful admin WhatsApp test/send request                          |
| `backup`                                                                                   | Backup schedule enabled                              | Successful admin backup/export initiation                            |
| `s3_storage`                                                                               | S3 photo storage or S3 backup destination configured | Admin S3 photo upload, S3 test upload, or backup initiation using S3 |
| `share_mounts`                                                                             | At least one event linked to an external-media path  | Successful admin external-media operation                            |

An admin operation means successful API invocation, not completion of a later
queued job. Failed/unauthorized calls set no marker. Markers contain only
capability names, never paths, user/event IDs, times, counts, or request values.

Gallery layouts are the set of controlled enums applied to events, inspected
only during admin-triggered reporting: grid, masonry, carousel, timeline,
mosaic, gallery-premium, gallery-story, other. Unknown values become other.
No event identifiers or per-layout counts are sent. v3 adds only the two separate installation inventory totals defined above. Public, gallery, visitor, and customer
portal requests never set markers or cause reports.

## Inspection, publication, and deletion

- Aggregate data is available to participants only, never anonymously. The
  reader credential is `Authorization: Bearer <lookup hash>` of a registered
  installation or a live voting session token.
- `/api/participant/summary`: latest adoption/version/layout distributions and
  daily history. Opt-out removes historical contributions too. The top-level
  aggregate covers every installation that ever reported; `active` repeats the
  same shape for installations whose latest report falls in the last
  `window_days` (30) UTC days, from `active.since` inclusive. The portal ranks
  adoption on `active` by default, so an installation that stopped reporting
  no longer holds a share up. Both are suppressed for participants.
- `POST /api/participant/history`: bearer-authenticated time series. Body:
  `from` (inclusive UTC date or `all`), `to` (inclusive UTC date), `interval`
  (`day`, `week`, `month`) and `scope` (`all`, `own`). Defaults: last 30 days,
  daily, all reporters. Own scope is derived from the credential; participant
  callers cannot supply another installation ID. Dates are validated and ranges
  are limited to 366 periods; choose weeks/months for longer histories.
  Responses include `revision`, `available` date bounds and `points` with period
  start, clipped `from`/`to`, total `reports`, unique `reporters`, feature numerators
  and reported denominators, gallery/photo inventory totals and denominators, and version/layout/schema counts. Weeks start Monday.
  One latest report **within each period** per reporter contributes to signals
  and distributions. Report count includes all reports in the period. Empty
  periods have zero reporters/reports and zero denominators (unknown percentages).
  No forward fill; no identity, signature or private feedback fields. Used means
  used since schema consent, not per-period activity. Read from one DB snapshot.
- Minimum group size for participants: summary and all-reporter history
  (`scope: "all"`) carry `min_group_size: 5`. A feature numerator
  (`configured`, `used`) is `null` when fewer than five installations answered
  that question (`reported` / `used_reported` < 5); an inventory `total` is
  `null` when fewer than five supplied it. Version, layout and schema-version
  values held by fewer than five installations are left out, and their count is
  summed in `suppressed.versions`, `suppressed.layouts` and
  `suppressed.schema_versions`. Denominators stay visible. Own history
  (`scope: "own"`) and the maintainer routes are not filtered.
- Per-installation records are maintainer-only. There is no participant
  dataset or full export: `/api/participant/dataset` and
  `/api/participant/export` were removed. The maintainer export
  (`POST /api/maintainer/export`) contains every retained contribution.
- Public without credentials: schema, source archive, published feature requests
  and testimonials, and the transparency documentation.
- `POST /api/participant/lookup` with `installation_id`: all accepted raw report
  envelopes, received time, and signature-verification status. Hash is a private
  read credential, never a URL parameter or a public dataset field.
  This compatibility endpoint streams a complete JSON object under a read
  snapshot; `GET /api/participant/raw-export` offers the same download with a
  bearer read credential. Both include a dated export receipt. Each logical
  usage report appears once, exactly as first received; transport retries are
  deduplicated and rejected attempts/other operation types are not usage reports.
  Each report retains the original signed `envelope`; `packet` is an alias of
  `envelope.packet` for clients inspecting action/type metadata directly.
- `POST /api/participant/packets`: bounded UI preview. Body `installation_id`,
  optionally `after` (last UTC report date) and `revision` from the previous page.
  Returns up to 200 packets, `next` and `revision`. On `DATASET_CHANGED`, restart.
- `GET /api/participant/session`: requires a live voting bearer token and returns
  `installation_id` (the read-only hash), the original UTC `expires_at`, published
  `requests` with the participant's votes, and `next`. Reading this endpoint
  never extends the session. On `#connect`, the portal removes the fragment and
  keeps both credentials only in page memory. Reads use the hash; expiry removes
  voting access without discarding that hash. Sign-out and reload clear both.
- Public requests/testimonials and the maintainer inbox return up to 200 items,
  ordered by immutable ID. Follow `X-Next-Cursor` with `?after=<id>`; refresh from
  the start to discover concurrent new publications. Voting-session responses
  expose the same cursor as `next`. There is no full-dataset truncation.
- Homepage consumers use `/api/public/marketing-testimonials`, which requires
  author publication AND marketing consent AND maintainer publication. The
  general `/api/public/testimonials` feed is portal-only and is NOT approval for
  homepage marketing. Neither feed exposes private consent flags or identities.
- Private feedback is maintainer-only. Publication requires submitter permission
  and review; homepage marketing requires additional permission. Opt-out deletes
  private/public feedback, requests, testimonials, votes, and all sessions.
- Maintainers use the separate configured `MAINTAINER_TOKEN` as a bearer token
  for all `/api/maintainer/*` routes. Participant hashes/sessions do not qualify.
  `GET /summary` returns the same usage summary without requiring participation.
  `POST /history` accepts the history filters above, with scope `all` only and an
  optional `installation_id` to inspect a reporter. `POST /reporters` returns
  registration metadata, report counts/date bounds and latest snapshots, with
  `after` (last reporter ID) and `revision` pagination in the JSON body, 200/page.
  `POST /packets` uses `installation_id`, `after` (report date), and `revision`,
  with the same raw page format as participant packets. IDs remain out of URLs.
  `POST /export` accepts `{}` for all reporters or `{installation_id}` for one;
  streams every retained contribution under a single DB snapshot as NDJSON.
  Records have `{type, data}`; types: `manifest`, `reporter`, `snapshot`, `report`,
  `feedback`, `vote`, `operation`, `export_receipt`. Reports contain original
  `envelope` objects; feedback includes private text, attribution, and consent.
  A filtered export includes votes cast by that reporter. The final receipt has
  per-type counts, timestamp and revision; no access/export log is persisted.
  Sessions, nonces, revocation digests, abuse counters, and deployment secrets
  are excluded. Maintainer reads never expand feedback publication permissions.
- Raw packets remain available for active participation. Opt-out removes them
  and their projections; only a one-way revocation digest remains linked to the
  former identity. Short-lived global abuse counters have no identity linkage.
  A deletion response also carries an identity-free confirmation for the user
  to retain. See OPERATIONS.md for the full retention inventory and upgrade rules.

## usage.v5 precise editing and template-mail evidence

v5 retains 80 v4 keys unchanged, replaces six broad admin-management questions
with distinct editing keys, and adds `email_template_delivery`: 87 active keys,
64 configured/used pairs and 23 configuration-only signals. All 94 historical
keys remain independently queryable. Replacement keys never inherit the old
answers, since those can include previews or unchanged saves. See
[the complete audit](FEATURE_COVERAGE.md) for every capability and definition.

`configured` continues to mean availability or technical configuration. The UI
shows built-in availability as a label rather than an adoption percentage;
flags and present settings can be defaults. New edit bits require a real local
admin change since confirmed v5 consent. They do not prove the current design,
current non-default settings or customization before consent.

The mail bit is independent of editing: a shipped template can be used without
being customized. Real template-mail transport acceptance, including background
sends, sets one bit; preview, test and template-free sends do not. No recipient,
content, template key, message ID, action time, frequency or extra count enters
the usage subsystem. Transport acceptance proves neither receipt nor reading.
There are no visitor/customer tracking hooks or retrospective content scans.

The v5 receiver schema is `/schema/ingress/usage.v5.json`. Missing fields remain
unknown; v1–v4 envelopes retain their exact allowlists and validation. Confirmed
`usage-consent.v5` is required before collecting new bits. Pending packets finish
unchanged, local markers reset only on the matching consent receipt, and late
responses cannot reverse opt-out. The existing two inventory totals and stable
pseudonymous installation identity remain unchanged. Deploy collector first.

## usage.v6 webhook delivery evidence

v6 keeps all 87 v5 keys, the 64 configured/used pairs, the 23 configuration-only
signals and both inventory totals unchanged. The single change is the definition
of `webhooks` use: any successful delivery (HTTP 2xx) of an outbound webhook,
automatic event-triggered or explicit admin test/replay, instead of only an
admin test/replay enqueue. The PicPeak client records the bit from its delivery
worker on a 2xx, and only under confirmed `usage-consent.v6`; earlier consents
keep the enqueue meaning, and route enqueue evidence stops being recorded at v6.
No destination, event type, payload, timestamp or count enters the usage
subsystem; it stays one installation-wide boolean.

Aggregates never add the two meanings together. A v1–v5 `webhooks.used` bit
answers the earlier question, so summary and history count `used` /
`used_reported` for `webhooks` from v6 reports only; older reports still count
towards `configured` / `reported`. The same rule applies to any key whose
`used` definition changes in a later catalog.

The v6 receiver schema is `/schema/ingress/usage.v6.json`. v1–v5 envelopes keep
their exact allowlists and validation. Confirmed `usage-consent.v6` is required
before a v6 report is accepted; pending packets finish unchanged and local
markers reset only on the matching consent receipt. Deploy collector first.

## usage.v7 adoption depth: 30-day use, totals and fixed lists

v7 keeps every one of the 87 v6 questions word for word, so earlier answers stay
comparable, and adds 32 keys (`since: "usage.v7"` in `/schema/features.v7.json`):
CRM parts, the website builder, analytics providers, gallery controls, sales,
admin passkeys and rsync backups.

New report members, each installation-wide and never broken down:

- `features.<key>.used_30d` for every key with a use signal: the use was last
  observed within the 30 days before the report. PicPeak keeps only the day of
  the last observation per key, locally.
- `inventory` (current totals): `galleries`, `photos`, plus `videos`,
  `customers` (active accounts), `projects`, `galleries_downloads_disabled`,
  `galleries_download_limit`, `website_pages`, `website_menu_items`.
- `activity` (totals over the 30 days before the report): `guest_downloads`
  (single files, guests and portal customers; admin previews and API downloads
  excluded), `guest_zip_downloads`, `portal_logins`, `portal_customers`
  (distinct accounts), `projects_created`.
- `website_blocks`: which block types from a fixed list are in the website
  builder draft. `project_parts`: which record kinds from a fixed list are
  linked to at least one project.
- `gallery_layouts` gains `gallery-folio` under v7 only.

Counts are exact integers in `0..1000000000`. No names, IDs, contents,
addresses, recipients or per-action times are sent.

Aggregation: inventory and activity totals are `{ total, reported, positive }`
(`positive`: installations above zero). Feature totals gain `used_30d` and
`recent_reported`; a v1–v6 report never answers the 30-day question, so it
stays unknown, not "no". `website_blocks` and `project_parts` are counted like
layouts with their own `*_reported`. Participant views apply the same k = 5
suppression: a total or `used_30d` from fewer than five installations is
`null`, and list values held by fewer than five installations are folded into
`suppressed.website_blocks` / `suppressed.project_parts`.

The v7 receiver schema is `/schema/ingress/usage.v7.json`. v1–v6 envelopes keep
their exact allowlists. Confirmed `usage-consent.v7` is required before a v7
report is accepted; earlier participants keep their scope until they consent.
Deploy collector first.
