# Quality gates

Use Node 26 and npm 11. Install from the committed lockfile, then run `npm run check` from this repository root. The command runs typecheck, read-only formatting, lint, build and tests in order; any failure stops the chain and returns a nonzero exit code. Format/lint checks never rewrite source. Run an explicit formatting command separately when fixing a failure.

CI calls the same command. The pre-push hook runs it for code updates, including main; deletion-only updates contain no code to validate. Install dependencies to install the hook (Husky in app repositories; `prepare` in shared/infrastructure). Do not bypass hooks or treat a local pass as evidence that remote CI/deployment succeeded.

Full CI validation runs on pull requests and manual dispatches. Main revisions are checked every two hours at minute 27 UTC. Scheduled runs reuse a previous successful validation only for the exact revision and a completed successful `validate` job. A skipped job cannot satisfy this check. Actions API failures fail the scheduling gate. Manual dispatch always runs the full checks for the selected revision. Secret scanning and workflow lint continue on every push.

`test:gates` injects real failing child processes at each of the typecheck/lint/build/test positions, verifies later commands stop, rejects missing configuration/executables, and exercises the actual hook with a failing package manager and deletion-only input. These tests verify failure propagation; they supplement each tool's normal checks.

Before marking a task done, attach its commands, outcomes, test counts, relevant platform/environment, and any inapplicable checks with reasons. Record implementation, local validation, push, CI, deployment and live verification separately. Review the diff and scan staged changes for secrets before push. UI, database, infrastructure and native changes also require the applicable checks below.

Run `npm run secret:scan` locally to check tracked files in the working tree. The **Scan tracked files for credentials** CI job runs the same scanner on pushes and pull requests. It reports the path, line and rule with a masked value. Review Terraform variables and credential assignments explicitly because pattern matching covers known token formats and private key headers. Git history needs a separate scan.

## Infrastructure and Lambda packages

Install Node dependencies using `npm ci` and `npm --prefix authorizer ci`. Use Python 3.12: `python3 -m venv .venv-quality` then `.venv-quality/bin/pip install -r requirements-quality.txt`. Initialize Terraform schemas using `terraform init -backend=false -lockfile=readonly` in a clean validation checkout, then run `npm run check`. Do not reconfigure an active production backend merely to validate.

Typecheck runs the authorizer's strict checkJs TypeScript configuration and mypy on rotation/packaging Python with untyped function bodies checked. Third-party SDK stubs are not required; this is gradual Python checking, not strict end-to-end SDK typing. Formatting checks Terraform, JS/JSON and Python; lint includes Biome and Ruff.

Build creates fresh Lambda ZIPs from hash-locked Python 3.12 runtime wheels (including transitives) and the npm runtime lockfile in temporary staging folders; installers must fail the build, stale ZIP entries are removed, and development TypeScript is excluded from the authorizer archive. Tests cover token policy, rotation guards/passwords, packaging and gate failure propagation without live AWS calls. Keep AWS credentials out of validation CI.

Terraform resource/provider changes additionally need a reviewed plan against the intended environment before apply. Tooling-only changes need validation and package tests; production plan/apply is inapplicable if no resource configuration changed. Native/mobile checks are inapplicable here. No quality command deploys resources. Package/runtime behavior changes need relevant compatibility and deployment verification separately.

CI also runs a pinned Trivy configuration scan (`aquasecurity/trivy-action`, `config` mode, HIGH/CRITICAL, exit 1) after `npm run check`, which itself runs after `terraform init -backend=false`. It needs no AWS credentials. Reviewed, time-boxed exceptions are recorded in `.trivyignore.yaml` with a reason, owning role and expiry; they are not blanket file skips and are re-checked when they expire. The scan is intentionally CI-only: Trivy is not a local dependency, so `npm run check` is unchanged. The scan does not delete a cache directory or cause project files to be excluded from the gates; keep the gate-before-scan ordering. Run it manually with `trivy config --severity HIGH,CRITICAL --exit-code 1 --ignorefile .trivyignore.yaml .` when the binary is installed. A reviewed plan still needs AWS credentials and remains an owner-only step; CI does not pretend to run one.

Terraform semantic validation runs after package build because resource source hashes read the generated ZIP files. A clean checkout must rebuild the authorizer and rotation runtime archives before validating. The migration runner has a deliberately non-executable bootstrap handler: its ZIP is rebuilt from tracked `migration-runner/` source and must be replaced by the backend migration build before an actual migration invocation. It is not a substitute for either runtime archive.

## S-110 — Linux provider lock verification (29 October 2026)

The first remote quality workflow failed Terraform validation because the Linux AWS provider package lacked a matching h1 checksum in the committed lockfile. `terraform providers lock -platform=linux_amd64 -platform=darwin_arm64` obtained signed provider checksums without changing provider versions or infrastructure resources. The additional Linux checksum is committed; validation uses a fresh Linux Terraform data directory with `init -backend=false -lockfile=readonly`. No plan/apply or production deployment is part of this correction.

## Generated ZIP policy

All ZIPs are ignored rather than committed. `npm run build` creates `authorizer.zip`, `rotation-function.zip`, and `migration-runner-placeholder.zip` from tracked source and lockfiles; successful validation CI publishes them as the `lambda-packages` artifact. The Python packager writes to a temporary file and replaces the destination only after success. It rejects missing/empty sources and symlinks, normalizes timestamps and file modes, and never reuses stale entries. Tests use disposable files rather than live AWS.

The migration bootstrap handler throws `not packaged`; it cannot execute migrations. Its source and CA bundle already existed under `migration-runner/`. No Terraform resource, access policy, deployment or production state changes are included in this generated-artifact cleanup. Local archives were backed up before index-only removal. Review and rebuild packages as part of any separately authorized release.

## Dependency license metadata

`licenses:check` runs in the mandatory chain before build. See [DEPENDENCY_LICENSES.md](DEPENDENCY_LICENSES.md) for scope, drift failures and explicitly unresolved findings. Passing metadata checks does not settle legal or distribution obligations.

## Tracked-file secret scan

The infrastructure check chain requires `secret:scan` before its other gates, including every code push. Missing the script or removing it from the chain fails closed. Synthetic credential/header test values must be assembled at runtime so the source scan remains enabled for tests; never add ignore rules to hide a genuine value.
