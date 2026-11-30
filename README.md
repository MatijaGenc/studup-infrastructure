# StudUp infrastructure

Terraform-managed AWS resources for StudUp: CloudFront/S3, API Gateway/Lambda, PostgreSQL/RDS, DNS/TLS, WAF, secrets and monitoring. Tracked Terraform is intended configuration; a README or local validation does not establish what is deployed.

## Requirements and setup

Use Node.js 26 / npm 11, Python 3.12 and the Terraform version allowed by `providers.tf` and the committed provider lockfile. AWS CLI/profile access is needed for authorized remote plan/apply work, not ordinary validation.

```sh
npm ci
npm --prefix authorizer ci
python3.12 -m venv .venv-quality
.venv-quality/bin/pip install -r requirements-quality.txt
npm run prepare
terraform init -backend=false -lockfile=readonly
npm run check
```

The virtual environment is local; do not commit it. `npm run check` first scans all tracked files for credentials, then runs types, formatting, lint, license inventory, actual package builds, packaged-runtime smoke, documentation checks, Terraform validation and tests. It does not run `terraform apply`. Follow [quality gates](QUALITY_GATES.md) when changing resources, providers or Lambda packages.

## Project and operations guides

- [Project map](docs/PROJECT.md): repository contracts, setup, isolated tests, ownership and release boundaries.
- [Status/evidence guide](docs/STATUS_GUIDE.md): implemented, validated, merged, deployed and live-verified are separate states.
- [Incident recovery](docs/INCIDENT_RECOVERY_RUNBOOK.md): deploy rollback, migrations/PITR, secrets and object recovery.
- [Ownership matrix](docs/OWNERSHIP_MATRIX.md): resource/deploy owners and unresolved operational decisions.
- [SLO and alerting design](docs/SLO_AND_ALERTING.md): draft objectives and routing, not proof of live ratification.
- [Admin security rollout](docs/admin-security-rollout.md): compatible release order, strict flags and rollback.
- [Private CV storage](docs/gateway-and-storage.md): authorized private document boundaries.

## Layout

Terraform roots describe network/database/API/storage/monitoring resources. `authorizer/` contains the JWT authorizer; `rotation-function/` contains database credential rotation. `cloudfront-functions/` owns exact SPA route handling. `scripts/` contains package, quality, documentation and secret checks. Workflows and local hooks are in `.github/workflows/` and `.githooks/`.

CloudFront should serve known SPA routes while preserving missing asset and unknown-route behavior. Validate direct entry and refresh against the deployed function before publishing a frontend that introduces routes; local source tests alone do not prove CDN rollout.

## Remote changes and deployment

Use the configured remote state and an explicitly authenticated AWS profile for a reviewed plan. Never copy credentials or state contents into documentation, logs or task lists. Review drift, replacements/destruction, packaging, target ownership and rollback before an authorized apply. Do not apply merely to prove a check passed.

GitHub deployment roles use OIDC and branch-scoped trust. Backend/frontend artifact deployment has separate responsibilities from Terraform resource ownership; see the project/ownership guides. Preserve two-hour application batching. Record the exact source, plan/artifact and successful target smoke before claiming deployment.

## Documentation policy

Git contains maintained setup, architecture, contracts, runbooks and automated tests. Active tasks and handoffs are kept only in the development workspace's `local-development-tasks.md`, outside every repository. Task publication has been removed; do not regenerate or commit a snapshot. [Documentation checks](scripts/check-project-docs.cjs) still validate local links/anchors and reject credential-like content without reading private planning files.

Individual completed-task reports and dated verification summaries are private workspace history, not maintained repository documentation.
