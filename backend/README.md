# CLIFT Backend

Express and Mongoose API for the separate React frontend.

## Local setup

1. Copy `.env.example` to `.env` and set the backend environment variables.
   Required settings are `MONGODB_URI`, `MONGODB_DB_NAME`, `JWT_SECRET`, and
   SMTP values for registration, recovery, and sign-in verification email
   delivery. `MFA_ENCRYPTION_KEY` is retained for legacy authenticator
   enrollment records and is not required for email-code sign-in.
   Set `CLIENT_URL` to exact comma-separated frontend origin(s) in production.
   Development also allows `http://localhost:5173` and
   `http://172.27.128.1:5173`. `PORT` and
   `MONGODB_DNS_SERVERS` are optional. Configure `SEED_ADMIN_EMAIL` and
   `SEED_ADMIN_PASSWORD` only if intentionally provisioning an administrator.
   Never commit `.env`.
   Use an active MongoDB Atlas database user (not your Atlas website login).
   If its password contains URI-reserved characters such as `@`, `:`, `/`, `?`,
   `#`, or `%`, percent-encode those characters in `MONGODB_URI`.
2. Set `MONGODB_DB_NAME` to the intended application database. The current
   local configuration uses `Clift`; use a separate database and credentials
   for tests and non-production environments. The backend waits for its
   database connection before it starts listening.
3. From `backend/`, run `npm install` and `npm run dev`.
4. From `frontend/`, copy `.env.example` to `.env.local`, then run
   `npm install` and `npm run dev`.

The frontend sends API requests to `VITE_API_BASE_URL` when configured. During
local Vite development, same-origin `/api` requests are proxied to the backend
on port `5000`; this avoids browser cross-origin restrictions. Outside Vite
development, browser requests without an override use the current page hostname
on port `5000`. Non-browser execution falls back to
`http://localhost:5000/api`. Production must set `CLIENT_URL` to exact trusted
frontend origin(s), separated by commas.
Credentialed requests are limited to the required API methods and headers.
For GitHub Pages deployments, define the repository variable
`VITE_API_BASE_URL` as the publicly reachable backend URL ending in `/api`.
The deploy workflow fails instead of publishing a frontend configured to call
`localhost` when that variable is missing.

`MONGODB_DNS_SERVERS` is an optional comma-separated DNS resolver override for
environments whose Node DNS resolver cannot resolve Atlas SRV records. Leave it
empty when the system resolver works.

The temporary in-memory MongoDB fallback is disabled unless
`MONGODB_MEMORY_FALLBACK=true` is explicitly set, the environment is not
production, and no Atlas URI is configured. It is for disposable local testing
only; its data is lost at process exit and must not be used as Atlas validation
or production persistence. A failed Atlas connection never falls back to an
in-memory database.

Set environment variables independently in each deployment environment. Do
not point tests or staging at the production database; the backend does not
automatically choose a database based on `NODE_ENV`.

Mongoose automatic index creation is disabled in every environment. Index
definitions in the schemas do not change Atlas by themselves; apply and verify
them explicitly against a dedicated test database before planning a production
index change. Mongoose's default connection pool and reconnection behavior are
used; no additional connection pool is created.

### Tournament event index migration

The event-scoped registration indexes let the same team or player enter separate
events in one tournament. Before a production migration, take a verified
database backup and inspect the target database and its indexes with the
deployment owner. Run the migration against an isolated test database first:

```powershell
$env:MONGODB_URI = "<isolated-test-database-uri>"
$env:MONGODB_DB_NAME = "CliftIndexMigrationTest"
npm run migrate:registration-event-indexes -- --confirm
```

The migration backfills missing, null, or blank event keys to `default`, checks
active registrations for event-scoped duplicate team, player, or slot keys, and
stops with the conflicting identifiers instead of deleting records. It creates
the replacement indexes before dropping only the three known legacy unique
indexes. Unrelated or unexpectedly defined indexes are left untouched and
cause an explicit error if their names collide with migration indexes. If an
attempt stops after creating some replacement indexes, resolve the reported
data/index issue and safely rerun the command; the operation is idempotent.
There is no automatic rollback that removes event data. Recovery is to restore
the verified backup or correct the identified records under an approved
operator plan. Production runs additionally require
`MONGODB_MIGRATION_APPROVED=true` and
`MONGODB_MIGRATION_BACKUP_CONFIRMED=true`; this project phase does not execute
the production migration.

### Shooting configuration migration

Existing Rifle / Pistol Shooting configurations may predate the separate weapon
category and discipline fields. The migration maps only legacy specialization
strings that exactly match a canonical discipline name in `sportsCatalog.js`
(case-insensitive, with surrounding whitespace ignored). It records unknown,
malformed, category-only (for example `Rifle`), and conflicting values for
manual review, and preserves their source values. The catalog currently defines
the only safe exact mappings:

| Legacy specialization | Weapon category | Discipline key |
| --- | --- | --- |
| 10m Air Rifle | Rifle | `10m-air-rifle` |
| 50m Rifle 3 Positions | Rifle | `50m-rifle-3-positions` |
| 10m Air Pistol | Pistol | `10m-air-pistol` |
| 25m Pistol | Pistol | `25m-pistol` |
| 25m Rapid Fire Pistol | Pistol | `25m-rapid-fire-pistol` |

No concrete legacy shooting specialization strings are currently defined in the
catalog or data schemas; the schemas store these values as free-form strings.
The actual target database must therefore be inventoried read-only by the
operator before approving any deployment. Do not run the migration as an
inventory operation. Connect with a database account limited to read access,
then run this query-only procedure in `mongosh` against the explicitly selected
database:

```javascript
const sportKey = 'rifle-pistol-shooting';
const sportName = 'Rifle / Pistol Shooting';
const configurations = db.sportconfigurations.find(
  { key: sportKey },
  { _id: 1, formats: 1 }
).toArray();
const tournaments = db.tournaments.find(
  { $or: [{ sportConfigKey: sportKey }, { sport: sportName }] },
  { _id: 1 }
).toArray();
const registrations = db.registrations.find(
  { tournament: { $in: tournaments.map(({ _id }) => _id) } },
  { _id: 1, tournament: 1, specialization: 1, weaponCategory: 1, disciplineKey: 1 }
).toArray();
printjson({ configurations, tournaments, registrations });
```

Review the returned specializations against the exact mappings below and record
unknown, malformed, missing, null, and conflicting values separately. Keep the
inventory report for approval; the migration's manual-review report is
additional post-run evidence, not a read-only inventory substitute. The
migration does not modify team/member specialization fields or historical
tournament event snapshots.

Before any migration, take a verified full-database backup or point-in-time
snapshot and verify that it can be restored to a separate database. A restore
must not use `--drop` against a live database. For rollback after new writes
have occurred, restore only the affected `sportconfigurations` and
`registrations` documents from the backup under an approved operator plan, so
unrelated writes are not overwritten. Test the backup and restore procedure on
an isolated database first. On an isolated database, verify the migration:

```powershell
$env:MONGODB_URI = "<isolated-test-database-uri>"
$env:MONGODB_DB_NAME = "ShootingConfigurationMigrationTest"
npm run migrate:shooting-configurations
npm run migrate:shooting-configurations -- --dry-run
```

Running with no mode or with `--dry-run` performs zero database writes and
prints a preview report. The CLI `--confirm` mode is disabled and cannot
connect to or write to a database. The CLI rejects unknown, duplicate,
contradictory, and execution flags before connection. It never creates indexes
during preview and does not trigger the separate registration-event index
migration.

Confirmed migration testing is limited to direct programmatic invocation
against an explicitly created MongoMemoryServer instance in isolated tests.
The CLI provides no production migration bypass.

For recognized shooting format keys, the migration adds missing default weapon
categories and keyed disciplines, maps exact canonical legacy specialization
values to both registration fields without deleting the old `specialization`
value, and retains custom existing configuration values. Unsupported or
malformed format keys are preserved and reported for manual review; they do not
receive another format's defaults. It never replaces populated registration
fields, changes teams, or updates historical tournament snapshots. Unknown or
conflicting values are included in the command's manual-review report.
Blank or whitespace-only `sportConfigKey` values are malformed and are never
used as a missing key. Only absent or null keys may use exact canonical legacy
name fallback, and fallback is eligible only when exactly one stored sport
configuration has the canonical shooting name and canonical key; zero or
ambiguous matches are reported without mutation. A canonical shooting key paired
with a conflicting stored sport name is also preserved and reported.
Registration updates include the original tournament reference in their
compare-and-set condition, so a reassigned registration is skipped.
Configuration updates use the existing `configVersion` as a compare-and-set
guard and increment it only when configuration fields change. Re-running is
idempotent. Production runs require explicit deployment approval and a
confirmed database backup using the same two migration environment flags
documented above; this project phase does not execute the production migration.
The shooting runner uses a migration-specific database bootstrap that does not
implicitly execute the separate registration-event-index migration, even if
`MONGODB_EVENT_INDEX_MIGRATION=apply` is present.

Authentication uses opaque, server-stored sessions in an HttpOnly cookie.
The production frontend and backend must both use HTTPS; cross-site deployments
must set `COOKIE_SAME_SITE=none`, which also requires Secure cookies. Local
development defaults to `lax`. The API uses exact-origin credentialed CORS,
CSRF tokens for authenticated writes, Helmet headers, 5 MB JSON requests,
and rate limits on public auth endpoints. Session duration is 12 hours;
logging out revokes the server-side session.
`JWT_SECRET` is retained as the keyed one-time-code hash pepper; the backend
no longer issues or accepts bearer JWTs. Existing browser bearer tokens are
cleared and users must sign in again.

The backend validates required email settings before it starts listening.
Missing or invalid email configuration prevents startup with a message naming
the required setting(s), without printing secret values. SMTP connection,
greeting, and idle-socket timeouts and the Resend API request timeout are
bounded so email-provider failures return before the frontend request deadline.
Authentication registration, verification, and resend requests include an
`X-Request-ID` in their response headers and emit stage/elapsed-time logs keyed
by that ID. Logs contain no request body, recipient address, password, or
one-time code; include the request ID when reporting a failed registration.

Email configuration uses `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`,
`SMTP_PASSWORD`, `SMTP_FROM`, and the optional `EMAIL_TRANSPORT`. When the host
is `smtp.resend.com` and `EMAIL_TRANSPORT` is unset, delivery uses the Resend
HTTPS Email API on port 443; the Resend API key remains in `SMTP_PASSWORD`, and
`SMTP_FROM` must use a domain verified with Resend. Set
`EMAIL_TRANSPORT=smtp` to explicitly use Nodemailer instead. Other SMTP hosts
continue to use SMTP by default. SMTP port 465 uses implicit TLS;
port 587 requires STARTTLS. The backend does not fall back between
transports after a delivery error, avoiding duplicate messages when provider
acceptance is ambiguous. Set these values in the private `backend/.env`;
`.env.example` contains placeholders only. The API key and MFA encryption key
must remain only in the backend environment and must never be exposed to Vite
or committed. Mobile numbers are collected but are not verified: an SMS
provider has not been configured.

Registration requires a working configured email transport and only reports
success after the email provider accepts the verification message. If delivery
fails after an unverified account has been created, retrying registration for
that same address can send a new verification code without creating a
duplicate account; the resend-verification endpoint is also available.
An SMTP delivery failure leaves a previously sent verification code usable;
only a successfully accepted replacement invalidates earlier codes. Per-account
cooldown reservations prevent concurrent resend requests from sending multiple
codes.

## Data model

The existing `users`, `turves`, `tournaments`, `registrations`, and `bookings`
collections remain the core records. User roles and role-specific profile
details stay on `User`; the backend does not create separate account
collections for players, turf owners, coaches, scorers, or admins. New schemas
model persistent teams and memberships, player-to-turf requests, tournament
interests, staff applications, payments and payment events, notifications,
audit logs, and matches. These schemas use ObjectId references and declare
query/uniqueness indexes, but their indexes are not created automatically at
startup.

Registration writes now require a persisted Team/captain membership for team
entry or the authenticated User for individual entry. Interest writes use a
separate idempotent user/tournament relationship. Historical profile interest
IDs are still included in the response for compatibility. API workflows expose
teams, player-to-turf requests, staff applications,
payments, notifications, audit logs, and matches. Role-specific profile fields
are persisted on the authenticated User record; player-to-turf relationships
are stored separately in `TurfPlayerRequest`.

Tournament team lineups are validated against the event's saved format,
including configured squad, starter, and substitute limits. Football's default
event requires eleven starters and allows up to five substitutes; an
event-specific `maximumPlayers` or `squadSize` also caps that tournament
registration. This does not impose a new total-player limit on reusable
Football teams. Registration writes re-check the linked sport's active status;
historical tournament and registration reads remain available after
deactivation.

The Atlas database was inspected read-only during schema work. Its live index
metadata must be rechecked immediately before any approved index deployment.
No migration or index deployment is run by this project phase.

### Read-only active-captain index verification

`TeamMembership` declares a unique partial index named `team_1`, with key
`{ team: 1 }` and partial filter `{ role: 'captain', status: 'active' }`.
Production connections disable automatic index creation, and this project has
no deployment migration for this index. Before relying on the database
constraint, an authorized operator can select the intended database using a
read-only account and run this query-only `mongosh` procedure:

```javascript
const indexes = db.teammemberships.getIndexes();
const expectedCaptainIndex = indexes.filter((index) => {
  const key = index.key || {};
  const filter = index.partialFilterExpression || {};
  return index.name === 'team_1'
    && index.unique === true
    && Object.keys(key).length === 1
    && key.team === 1
    && Object.keys(filter).length === 2
    && filter.role === 'captain'
    && filter.status === 'active';
});
printjson({
  verified: expectedCaptainIndex.length === 1,
  expectedCaptainIndex,
  teamIndexes: indexes.filter((index) => index.key && index.key.team === 1),
});
```

This procedure only reads index metadata; it does not create, drop, or modify
indexes. A `verified: false` result requires investigation and a separately
approved deployment plan. Do not infer production index presence from the
schema declaration or in-memory tests.

Run this exact read-only duplicate-data aggregation separately before creating
or approving the index:

```javascript
db.teammemberships.aggregate([
  { $match: { role: 'captain', status: 'active' } },
  {
    $group: {
      _id: '$team',
      count: { $sum: 1 },
      membershipIds: { $push: '$_id' }
    }
  },
  { $match: { count: { $gt: 1 } } },
  { $sort: { _id: 1 } }
]);
```

Compare the `getIndexes()` output with all three required properties: exact
generated name `team_1`, key `{ team: 1 }`, `unique: true`, and partial filter
`{ role: 'captain', status: 'active' }`. An extra or differently named index
with the same key is not sufficient evidence for the expected definition.
Investigate duplicate aggregation output under the deployment owner's review,
but do not automatically demote or delete duplicate memberships. Index creation
must be a separate approved operation after duplicate-data investigation.
Production verification is pending: no production MongoDB connection or read
output is claimed here.

## Administrator provisioning

Public registration cannot create administrator accounts. Configure
`SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` (at least 12 characters) in the
backend environment, then run `npm run seed`. The script does not reset existing
records and creates only the administrator account; turfs and tournaments must
be registered through the application. Sample records created by older seed
versions are not removed automatically.

## Connected authentication workflows

| Method | Endpoint | Purpose | Access |
| --- | --- | --- | --- |
| POST | `/api/auth/register` | Player, coach, or scorer account registration | Public |
| POST | `/api/auth/register/turf-owner` | Create a turf-owner account and its first turf | Public |
| POST | `/api/auth/login` | Validate email and password and issue a session for a verified account | Public |
| POST | `/api/auth/verify-email` | Verify an emailed one-time code | Public |
| POST | `/api/auth/resend-verification` | Resend the verification code | Public |
| POST | `/api/auth/mfa/verify` | Legacy endpoint to complete a previously-issued sign-in challenge | Public |
| POST | `/api/auth/mfa/resend` | Legacy endpoint to resend a previously-issued sign-in challenge | Public |
| POST | `/api/auth/password/forgot` | Request a password-reset code | Public |
| POST | `/api/auth/password/reset` | Reset a password using a one-time code | Public |
| GET | `/api/auth/me` | Read the verified current account and CSRF token | Session |
| POST | `/api/auth/logout` | Revoke the current session | Session + CSRF |
| POST | `/api/auth/mfa/enrollment/setup` | Legacy authenticator enrollment endpoint; not part of the current login flow | Enrollment cookie + CSRF |
| POST | `/api/auth/mfa/enrollment/complete` | Legacy authenticator enrollment endpoint; not part of the current login flow | Enrollment cookie + CSRF |
| GET | `/api/health` | Application and MongoDB connectivity (`503` unless connected) | Public |

Registration requires a 12–128 character password and email verification.
Passwords are bcrypt-hashed. Public registration cannot create admins;
administrator provisioning remains an explicit seed operation. All supported
accounts must verify their email once during registration. Later logins for
every role, including administrators, require only the registered email and
password. The legacy sign-in challenge endpoints and authenticator enrollment
routes remain for compatibility; the current login flow does not use them.

The health response reports `application: "running"` independently from the
database state. `ok` is true and the HTTP status is `200` only when MongoDB is
connected; otherwise the endpoint returns `503` with a database state such as
`disconnected` or `connecting`.

Run the backend's non-destructive health endpoint tests with `npm test`.

## Connected public and player workflows

| Method | Endpoint | Purpose | Access |
| --- | --- | --- | --- |
| GET | `/api/turfs` | Turf directory and venue details | Public |
| GET | `/api/turfs/:turfId` | Active public turf detail | Public |
| GET | `/api/turfs/manage/:turfId` | Read an owned turf profile, including private management fields | Turf owner or admin |
| PATCH | `/api/turfs/:turfId` | Update allowed turf profile fields | Owning turf owner or admin |
| GET | `/api/tournaments` | Tournament discovery and detail data | Public |
| GET | `/api/tournaments/:tournamentId` | Tournament detail | Public |
| GET | `/api/players` | Verified, active, public player directory | Public |
| GET | `/api/players/:playerId` | Verified, active public player profile | Public |
| PATCH | `/api/auth/me` | Update the authenticated user's own supported profile fields | Session + CSRF |
| GET | `/api/auth/me/private-profile` | Read private coach/scorer profile details | Coach or scorer session |
| POST | `/api/tournaments/:id/interest` | Save an interested tournament to a player profile | Player |
| GET | `/api/registrations/tournament/:id/availability` | Read tournament capacity and available slots | Public |
| GET / POST | `/api/registrations` | Read a player's registrations or register for an open tournament | Player |
| GET / POST | `/api/bookings` | Read a player's bookings or create a turf booking request | Authenticated |

Turf directory and detail, homepage listings, tournament discovery/details,
the player directory and public player profiles, supported self-profile
updates, owner profile reads/updates, tournament interest, tournament
registration, and booking requests now use these APIs. Directory endpoints
accept bounded `page`, `limit`, `q`, `sortBy`, and `order` parameters plus
supported entity filters, and return `pagination` metadata. Public player and
turf responses omit private contact and account fields; the owner-only turf
management endpoint is scoped to the authenticated owner.
Cash bookings remain pending until the turf owner confirms them. Online turf
bookings are saved before showing the turf owner's uploaded payment QR; the
player then shares the booking reference and payment screenshot with the owner
on WhatsApp for direct confirmation. Each turf assigns an increasing booking
reference such as `TURF-2000-000001`. Paid tournament registrations remain
pending until payment is confirmed. Other player, owner, and administrator
dashboard workflows still contain demo-store data and have not all been
migrated.

## Cashfree payment API

The backend exposes Cashfree order creation, server-side verification, and a
signed webhook for payment workflows that use the provider. Turf booking online
payment follows the venue QR and WhatsApp confirmation flow described above.
Use only Cashfree sandbox credentials for payment-provider integration testing.

| Method | Endpoint | Purpose | Access |
| --- | --- | --- | --- |
| GET | `/api/payments/provider` | Read configured provider/environment status | Public |
| GET | `/api/payments/admin/all` | List/filter payments with safe payer details and pagination | Admin session |
| POST | `/api/payments/initiate` | Create/reuse an order using the stored booking or registration amount | Player, turf owner, or admin session + CSRF |
| GET | `/api/payments/:paymentId` | Read a payment without provider credentials | Payer or admin session |
| POST | `/api/payments/:paymentId/verify` | Verify status with Cashfree and apply verified state | Payer or admin session + CSRF |
| POST | `/api/payments/reconcile/pending` | Recheck up to 50 older pending orders | Admin session + CSRF |
| POST | `/api/payments/webhook/cashfree` | Verify the exact raw-body HMAC and process provider events | Public; Cashfree signature required |

Failed webhook processing is persisted and returns a retryable response. A
repeated failed event can be claimed for another attempt; concurrently
processing events are not applied twice. Payment confirmation still depends on
an authoritative server-to-server Cashfree status check.

Tournament order creation uses an atomic, 60-second claim on its Registration
document. The claim retains the intended Cashfree order ID. If the process
stops or the provider request times out, a later request waits for the lease to
expire, looks up that same order ID, and creates the order with the same ID only
if Cashfree reports it missing. The claim is cleared after the checkout session
and local Payment are persisted; it is not a permanent registration lock.
Existing pending/authorized attempts are reused, while verified failed,
cancelled, or expired attempts remain in Payment history and permit a new order.
The registration placeholder Payment is updated for the first attempt instead
of being duplicated. This strategy adds no active-payment unique index and
requires no data migration or reconciliation of historical Payment records.
Bookings keep their separate payment initiation and venue-QR workflows.

## Live dashboard updates

Authenticated clients can subscribe to `GET /api/events`. Successful API
mutations publish a minimal change event (resource, method, and timestamp);
the event intentionally excludes the changed record's contents. Clients should
reload the affected data from its protected API rather than treating the event
as a source of record data.

Administrators may permanently delete supported business records through
`DELETE /api/admin/records/:type/:id` (admin session and CSRF token required).
Deletion is model-specific and transactional. Related records are cascaded only
where defined; users, turfs, and teams that still have business references are
rejected with `409` and reference counts. Authentication sessions and challenge
documents are not exposed as administrator-editable records.
