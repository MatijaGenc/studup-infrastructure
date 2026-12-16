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

Do not run `scripts/load-secrets.sh`, `terraform plan`, `terraform apply`, or
`test:live-cors` as part of local validation. The first reads AWS Secrets
Manager; plan and apply require live AWS access; the CORS smoke targets
production endpoints.

## Configuration

Terraform variables are defined in the root configuration and are not supplied
by a tracked `*.tfvars` file. Keep environment-specific values untracked and out
of commits. The S3 backend configuration is in `providers.tf`; use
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
