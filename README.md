# StudUp Infrastructure

Terraform and packaging repository for the StudUp AWS stack. It defines S3
website, profile, CV, and redirect buckets; CloudFront; API Gateway custom
domains; the DataHandler, outbox worker, and database migrator Lambdas; RDS
PostgreSQL; Secrets Manager; WAF; Route 53; ACM; monitoring; budget; GitHub OIDC
deploy roles; API authorizer packaging; and a database-credential rotation
function.

## Related repositories

- [Frontend](https://github.com/MatijaGenc/student-employer-frontend) — browser SPA/PWA
- [Backend](https://github.com/MatijaGenc/student-employer-backend) — REST API and Lambda source
- [Mobile](https://github.com/MatijaGenc/student-employer-mobile) — Expo/React Native client
- [Shared](https://github.com/MatijaGenc/studup-shared) — contracts, schemas, enums, and helpers

## Architecture

Terraform configuration lives at the repository root. The `authorizer/`
directory contains the API authorizer package. The `rotation-function/`
directory contains the Python 3.12 rotation handler; `migration-runner/`
contains the Node.js 26 migration placeholder. Shared scripts handle quality
gates, secret scanning, dependency-license checks, and artifact packaging.

State is configured for an S3 backend in `providers.tf`. A normal remote-state
initialization requires AWS access. Validation-only work uses a local
initialization without the backend, so no AWS credentials are needed.

## Prerequisites

- Terraform 1.6 or newer; CI pins 1.15.8
- Node.js 26 and npm
- Python 3.12
- Go 1.25.x only if you run actionlint locally
- AWS credentials only for live Terraform operations, which are outside the
  local validation workflow

## Validation-only quickstart

Install JavaScript dependencies without lifecycle scripts:

```bash
npm ci --ignore-scripts
npm --prefix authorizer ci
npm run prepare            # Install this repository’s reviewed Git hooks
```

Create the Python quality environment expected by the scripts:

```bash
python3.12 -m venv .venv-quality
.venv-quality/bin/pip install -r requirements-quality.txt
```

The local scripts invoke `.venv-quality/bin/mypy`, `.venv-quality/bin/ruff`,
and `.venv-quality/bin/python3` directly. If the environment already exists,
install the requirements into it rather than deleting or replacing it blindly.

Initialize Terraform without the S3 backend and validate:

```bash
terraform init -backend=false -lockfile=readonly
terraform validate
terraform fmt -check -recursive
```

Then run the local quality checks:

```bash
npm run typecheck
npm test
npm run test:gates
npm run check
```

`npm run check` runs the repository's full gate sequence and requires the
quality environment and available toolchains. Validation is the intended local
use of this repository.

The mandatory offline `check:monitoring` gate protects the existing outbox
delivery failure log-filter, metric, alarm and notification-topic connections.
It reads local source only and leaves alarm thresholds and timing choices editable.
The checker supports the reviewed literal shapes in `monitoring.tf`; changes
to protected expressions or resource structure require a matching guard review.
This source check does not prove deployment, emitted events, subscription
confirmation or notification delivery; those require separate operational checks.

Do not run `scripts/load-secrets.sh`, `terraform plan`, `terraform apply`, or
`test:live-cors` as part of local validation. The first reads AWS Secrets
Manager; plan and apply require live AWS access; the CORS smoke targets
production endpoints.

## Configuration

Terraform variables are defined in the root configuration and are not supplied
by a tracked `*.tfvars` file. Keep environment-specific values untracked and out
of commits. Four rollout switches have no default, so a plan cannot silently roll
production back: `admin_reason_enforcement`, `admin_confirmation_enforcement`,
`job_indefinite_writes_enabled` and `lambda_internet_egress_enabled`. The two
`vapid_*_key` values are also required, because an empty value would erase the
stored push notification keys. Read the switches'
current values from the live functions and network before planning. Also check
`public_homepage_html_mode` and `email_from_address`, which still have defaults
and may be overridden by an old local file. The database, NAT gateway and its
address use `prevent_destroy`; removing one needs a reviewed code change first.
The S3 backend configuration is in `providers.tf`; use
`-backend=false` only for validation, not for remote state operations.

The authorizer has its own `package-lock.json` and is installed separately with
`npm --prefix authorizer ci`. Python quality dependencies are pinned in
`requirements-quality.txt`, including mypy and ruff.

## Development and build

```bash
npm run build              # Authorizer, rotation function, and placeholder package
npm run build:placeholder  # Package the migration-runner placeholder only
npm run test:runtime       # Execute both built Lambda packages with isolated stubs
npm run licenses:check
npm run licenses:python:check
```

`npm run build` packages Lambda artifacts and configures the quality virtual
environment on PATH for its Python packaging step. Generated archives are build outputs; review packaging scripts before changing artifact names or contents.

Rotation packaging opts into normalization of the installed jmespath `bin/jp.py`
Python shebang to `#!/usr/bin/env python3`. It verifies the original script's
RECORD hash and size, preserves its body, and updates only that row in the
archived RECORD. The inherited pip `../../bin/jp.py` key is an opaque mapping
to the package's `bin/jp.py`, never a filesystem traversal. Input files and all
other member bytes remain unchanged; unsupported launchers or ambiguous owners
fail the build. Generic packaging, including the migration placeholder, does
not opt into this normalization. This changes future build bytes, not a
deployed rotation function.

## Tests and full checks

```bash
npm test                     # Authorizer tests and Python rotation tests
npm run test:gates           # Node gate tests
npm run typecheck            # Authorizer types plus Python mypy
npm run lint                 # Biome plus ruff
npm run format:check         # terraform fmt, Biome, ruff format
npm run validate:terraform   # terraform validate in an initialized directory
npm run test:quality         # npm test plus test:gates
npm run check                # Full quality gate sequence
```

For validation without AWS credentials, initialize the directory with
`-backend=false`. Do not use the production CORS smoke as a
local test.

The rotation package check requires a Python 3.12 interpreter on PATH, or an
explicit `ROTATION_RUNTIME_PYTHON` path to Python 3.12. Other versions are
rejected. It extracts the built ZIP into temporary staging and imports its
bundled dependencies and service models without host site-packages. Synthetic
SDK responses and a database connection stub exercise the packaged handler and
its real CA-backed TLS context; outbound socket connections are blocked. This
does not perform a live rotation or certify production recovery. Rebuild the
ZIP when a bundled dependency is missing; installing it globally cannot repair
the isolated package check.

## Deployment boundary

`validate.yml` performs validation, security scanning, and artifact packaging.
It never runs `terraform apply`. Frontend and backend repositories deploy
separately through GitHub OIDC to AWS; this repository supplies the roles,
infrastructure, and packaged Lambda artifacts.

Terraform apply remains a manual, owner-controlled boundary. Do not apply,
import, destroy, or reset production infrastructure from a local validation
session. Production domains and managed resources include the website, API
hosts, RDS, S3, CloudFront, WAF, and Secrets Manager.

## Scheduled worker tasks

EventBridge starts the outbox worker with a fixed `{ "task": … }` input. Without a
task it sends waiting notifications.

| Task                 | When                   |
| -------------------- | ---------------------- |
| none (outbox)        | Every minute           |
| `account-deletions`  | Every hour             |
| `availability-check` | Every 5 minutes        |
| `work-reminders`     | Every day at 10:00 UTC |
| `log-retention`      | Every day at 02:30 UTC |

`log-retention` permanently deletes action log entries older than 12 months, as the
privacy policy promises. Accounts under a legal hold are skipped.

## Dormant public homepage HTML proposal

`public_homepage_html_mode` defaults to `disabled`. Its new function has count
zero and both optional behaviors expand to an empty list; the existing
CloudFront configuration, SPA function and apex redirect remain unchanged.
`public_homepage_html_document` is empty by default. Enabling requires an
approved `public-homepage-<64 lowercase hex characters>.html` artifact or the exact
`public-homepage-current.html` release alias. The immutable option remains supported.
The mode has four reviewed states: `disabled` creates nothing; `prepare` creates
only the unassociated function; `guarded` also attaches the reserved-path guard
while root stays neutral; and `enabled` also attaches the root behavior. Every
non-disabled mode requires the validated artifact name. Function-only preparation
permits native synthetic checks before a separate guarded association plan,
without a targeted apply. Function tests cannot prove native behavior selection,
caches or response delivery; those require post-association verification. No
mode transition is authorized by this source proposal.

The proposed enabled configuration adds two behaviors using the existing www
origin, response headers, HTTPS redirect and GET/HEAD contract, with the managed
CachingDisabled policy: literal `/` rewrites to the selected document or alias, while
direct `/public-homepage-*` requests return a no-store 404. A URI rewrite does
not reselect the cache behavior; the internal root fetch retains its original
root behavior. All other paths retain their existing handlers and origins.
Enabled mode also clears the default root object. CloudFront replaces `/` with
that object before it selects a behavior, so with `index.html` set the `/`
behavior was never used (seen live on 27 December 2026 and returned to `guarded`).
Every other mode keeps `index.html`.

This is source preparation only. The local tests prove a token-identical
default-off desired-configuration projection and literal-path function behavior,
not an AWS plan or native CloudFront path-normalization/cache result. Before any
activation, separately review the actual frontend artifact, session/no-flash,
theme/CSP/fonts, service-worker upgrade/offline behavior, reserved direct-path
encoding variants, native function tests, response caches, deployment ordering,
cost and phased rollback. Do not enable from this proposal or remove retained
artifacts, imported policies, public grants or OAC configuration.

A future rollout must follow these separate review gates:

1. Verify the approved frontend manifest and exact content-hashed document,
   retained assets, raw/public metadata and real session/theme/no-flash/CSP/font
   and service-worker tests offline. Do not publish the reserved document yet.
2. Review a fresh complete `prepare` plan. Its proposed write scope must be only
   the unassociated function; unrelated drift or distribution writes stop the
   stage. After its separately approved apply, verify the exact published LIVE
   function bytes and fresh ETag. Use CloudFront TestFunction with that ETag and
   synthetic GET/HEAD root events, encoded/repeated/empty queries, direct reserved
   paths and malformed/non-root inputs. Stop on any code/runtime/output mismatch.
3. Review a separate fresh `guarded` plan. Only the reserved-prefix behavior is
   added to www; root and all legacy/private behavior stay neutral. After approved
   association, wait for Deployed and verify real root bytes still equal the
   neutral index and reserved GET/HEAD paths return no-store 404. Include raw,
   encoded and normalized path variants; local literal-path tests do not establish
   CloudFront behavior selection. Stop before publishing if any guard check fails.
4. After the normal frontend publication review, publish compatible dependency
   assets before the versioned document, with the guard already active. Verify
   exact object and dependency hashes/metadata against the approved manifest.
   Keep root neutral until this succeeds. Publishing before the guard could expose
   a reserved HTML URL through the existing SPA pass-through; enabling root before
   the document exists could make root unavailable.
5. Review a fresh `enabled` plan after publication verification. Only the intended
   root behavior is added relative to `guarded`, using the same pinned function
   and artifact. Wait for Deployed after approved association. Test actual root,
   query, private/auth/legacy, unknown, HEAD, reserved and encoded/normalized paths,
   plus existing assets/images/CV. Verify origin/CSP/protocol, response hashes and
   headers, CachingDisabled behavior, repeated requests and real browser/worker
   compatibility. Native function preflight alone does not establish delivery.
6. If rollback is needed, first review `enabled` to `guarded`: detach root while
   retaining the reserved guard, document and referenced assets. Wait for Deployed
   and verify neutral root/private/unknown delivery. Keep the guard attached while
   any reserved document is retained. Only after separately approved removal of
   owned documents and verified absence may `guarded` to `prepare` detach the
   guard; a later `prepare` to `disabled` plan may remove the unassociated function.
   Do not wholesale-revert imported policy/OAC/public settings or remove assets
   still referenced by an edge version, browser or service worker.

The reserved-path 404 applies at the www CDN only. Direct S3 access is closed
separately, see "Private website storage". This proposal alone is neither an
access-control boundary nor proof that the document has only one accessible URL.

## Contributing

Keep changes focused, add tests for changed behavior, and update this README when
setup or commands change. Run the full repository checks above and require green
CI before merging a pull request. Keep credentials, local task lists and handoff
notes out of commits.

## Troubleshooting

- **`terraform init` tries to reach S3**: use
  `terraform init -backend=false -lockfile=readonly` for validation only.
- **Typecheck cannot find mypy or ruff**: create `.venv-quality` and install
  `requirements-quality.txt`.
- **Authorizer checks fail**: install authorizer dependencies with
  `npm --prefix authorizer ci` and run its tests separately.
- **Formatting fails**: run `terraform fmt -recursive` and the Biome/ruff
  formatters, then recheck.
- **Documentation check fails**: keep the root README accurate and its links
  valid. Task and handoff Markdown belongs only in local development storage.

### Application internet egress

`lambda_internet_egress_enabled` has no default. Production sets it to `true` through
its local, untracked plan variables only, preserving the existing strict admin
settings and indefinite-job setting. The enabled configuration creates three
private application subnets and one public managed NAT gateway in eu-south-1a.
DataHandler, the outbox worker, password rotation and the migration function use
them; RDS, existing subnet selection and database access remain intact. Secrets
Manager is reached through the NAT gateway; the former interface endpoint was
removed after a rotation and a migration succeeded without it. The S3 gateway
endpoint also covers the new route tables.

### Separate test environment

`test-environment/` describes an isolated copy of StudUp for fake accounts: its own
database, secrets, storage, functions, API addresses and password-protected website
(`test.studup.net`). It has its own state file, so running Terraform there cannot
change production. It shares only the network, the NAT gateway, the DNS zone and the
API certificate, which it looks up without managing.

It sends no email until approved inboxes are listed in `email_allowlist` and a
separate test key is stored. Creating it costs money and needs the owner's approval.
Terraform describes all of it, and it is off by default. `scripts/test-environment.sh on`
switches it on until 02:00 Croatian time, `off` switches it off and `status` shows the
database state. `scripts/test-environment.sh plan` changes nothing. For any other change
to the test environment, run `npm run build` first and then `terraform apply` in that folder. While it is off, an
hourly schedule also stops the database that AWS restarts after seven days.

### Database availability and account activity

RDS runs in one zone to save cost while traffic is low. A zone failure means
downtime until it is restored from the 30-day backups. Set `multi_az = true` in
`rds.tf` to bring back the standby; RDS applies it in the maintenance window.

`cloudtrail.tf` records management events in every region for one year in a private
bucket, encrypted with its own KMS key. Never delete that key while records are
needed. A second trail or data events would be billed per event.

Budget for the regional NAT hourly charge, data processing, public IPv4 hourly
charge, internet transfer and possible cross-AZ transfer. A single NAT bounds
fixed cost but makes public outbound traffic from all three application AZs
dependent on eu-south-1a. Brevo, Expo/web push and external job import need this
outbound HTTPS path. No new inbound internet path is created.

Before applying, save the production plan and review its JSON with
`node scripts/check-email-egress-plan.cjs <plan.json>`. This guard expects a fresh
enabled rollout (all dedicated resources created, both application updates and
the S3 expansion), rejects unrelated changes and
must supplement human review of endpoint routing and NAT references. If unrelated
existing drift prevents a bounded full plan, an explicitly targeted networking
preparation plan can be checked with the additional `--network-stage` argument.
That mode requires all dedicated networking and S3 expansion, and forbids any
Lambda or other unrelated changes. It does not complete the function cutover;
review and preserve each live function revision, code and environment separately
when moving only its VPC subnet IDs after networking is ready. Never publish
plan files: they may contain sensitive values. Confirm the plan has no database,
IAM, code, environment or maintenance-function changes. Verify database health,
a controlled verification email and worker behavior after rollout.

For rollback, first restore only the two application functions to their original
subnet IDs and verify their updates and database health. Keep the NAT resources
until dependent Lambda ENIs have released. Then remove the dedicated routes,
associations, NAT, EIP and subnets (the NAT and EIP need their `prevent_destroy`
removed in a reviewed change), restoring the S3 route-table list last as
appropriate. Do not blindly apply the disabled configuration as an emergency
rollback: resource destruction must follow the function transition and ENI checks.
The original subnet configuration restores the prior public-email outage.

### Website HTTPS origin migration (prepared source only)

Stage 1 moves both CloudFront origins to regional S3 REST endpoints using OAC
with `always` SigV4 signing (HTTPS to S3). The www distribution serves `/` through
`index.html` and retains the explicit SPA route allowlist and separate image/CV
behaviors. Unknown GET/HEAD browser navigations requesting HTML receive a bounded
edge-generated 404. Missing assets and requests without HTML acceptance retain
REST errors (typically 403 without ListBucket); no global 403/404 fallback or
ListBucket grant is added.
The apex viewer-request function redirects to HTTPS www, preserving path and query.
It handles every apex request, so no apex CloudFront read grant is added.

The existing `studup-website` policy is adopted with a declarative import, then
updated to add only CloudFront GetObject access scoped to the exact www
distribution ARN. Stage 1 kept its `Statement1` public GetObject grant; stage 2
removes it, see "Private website storage". Both S3 website configurations and the
apex public policy remain. No website transport deny is
introduced. Image OAI access and private CV access remain unchanged.

Before any apply, review a saved deployment plan: expect one policy import/update,
one OAC and one published apex function creation, an existing SPA function
update, and the two distribution updates. Confirm provider support and absence of unrelated drift, replacements or
bucket changes. Terraform supports declarative imports in the pinned 1.15.8.
The policy references the existing www distribution ARN; distributions deliberately
do not depend on the policy, avoiding a dependency cycle. The retained public grant
allows the distribution transition while the scoped grant is installed.

After an approved deployment, verify `/`, known SPA routes, genuine missing paths,
assets, image query versions, unsigned CV denial, and apex paths/repeated queries.
Wait for both distributions to finish deploying.

#### Private website storage (stage 2)

The website bucket allows reads only from the www CloudFront distribution, and all
four public-access blocks are on. Direct S3 addresses stop working for everyone
except AWS users of this account. The website deploy role keeps its own access.

Expect exactly two in-place updates in the plan: the website bucket policy and its
public access block. After the approved apply, check within a minute:

- `https://www.studup.net/`, `/auth` and one `/assets/` file return 200. Use a new
  query string on the asset, or invalidate the cache, so the reply comes from S3.
- `https://studup-website.s3.eu-south-1.amazonaws.com/index.html` returns 403.

Rollback order matters, because S3 refuses a public policy while the block is on:
first set the four public-access blocks to `false`, then restore the `Statement1`
grant. Reverting this change in one apply would try the two steps in the wrong order.

Rollback requires separately reviewed phases, including an explicit update and
review of the compatibility guard for R1:

1. R1: first undo stage 2 in the order above, because the previous origins need the
   public grant. Then retain the managed website policy/import, public grants, public-access
   settings, both website configurations, apex function association and OAC.
   Restore both distributions to their previous website origins and targets.
   Wait until **both** distributions are `Deployed` and verify serving.
2. R2: remove only the apex function association, then wait for the apex
   distribution to become `Deployed` and verify the baseline website redirect.
3. R3: optionally clean up unused function/OAC resources in a separately reviewed
   plan after the preceding checks.

Do not roll back by reverting the entire migration: that could delete the adopted
bucket policy. Retain its Terraform resource/import even when restoring only the
original public grant. Previously cached permanent redirects cannot be recalled;
clients may retain the migration's query handling until their cached 301 expires.

The mandatory compatibility gate checks the reviewed literal REST/OAC, import,
policy, routing and rollback source shapes. It rejects unfamiliar protected shapes;
it is neither a general Terraform parser nor evidence of live configuration.

### Stable alias release contract (source only)

The exact `public-homepage-current.html` option avoids a Terraform/function update
for every frontend release. Its bytes must equal an approved immutable versioned
document, with the SHA256 binding recorded in the reviewed release manifest. A
future opt-in publisher must verify dependencies, neutral entrypoints and the
immutable document before replacing the alias with one final atomic object PUT.
Use revalidation/no-store metadata, keep root CachingDisabled and exclude both the
alias and immutable public documents from service-worker precaching. Direct alias
requests remain covered by the existing `/public-homepage-*` no-store 404 guard.

This contract does not implement a publisher or change the default frontend build,
workflow, IAM or any mode default. Before activation, the normal release workflow
must advance the alias on every opted-in release or fail closed; an initial rollout
alone does not finish that lifecycle. Preserve prior manifest/alias bytes and all
referenced assets for rollback. Replacing the alias is atomic only for that object;
restoring its prior bytes rolls back root selection, not the entire neutral index
or service-worker release. Full application rollback needs its own compatibility
and publication review. Existing phased preparation/guard/enable gates still apply.

### Publisher preflight read permissions

Only `guarded` and `enabled` modes add `cloudfront:GetDistribution` for
`arn:aws:cloudfront::672791741750:distribution/E3QIPLNGFSS6DH` and
`cloudfront:GetFunction` for
`arn:aws:cloudfront::672791741750:function/studup-public-homepage` to the existing
main-only frontend deployment role. `disabled` and `prepare` add neither statement.
These reads support a future publisher's exact deployed configuration and LIVE
function checks; they add no CloudFront mutation or publication capability.
This source change does not enable that publisher, apply IAM changes, or prove
that the guard is deployed. Those remain separately reviewed rollout steps.
