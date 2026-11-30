# Gateway routing and private storage

## Browser API boundary

Private API preflight responses and gateway errors must expose the exact supported client headers and origin/credential policy without granting anonymous access to private operations. Keep HTTPS enforcement, JWT checks and backend ownership authorization intact. `npm run test:live-cors` is an opt-in read-only preflight/anonymous-denial probe; ordinary local checks do not change AWS.

Review targeted plans, preserve prior API deployment/stage pointers and verify both custom-domain and relevant execute-api behavior after an authorized gateway rollout. Do not apply unrelated drift to prove CORS behavior. Current Terraform and regression tests define the intended headers, routes and deployment dependencies.

## SPA and assets

CloudFront rewrites only supported SPA entrypoints. Preserve unknown-path and static-asset behavior, slash/query handling and legacy entrypoints. A new frontend route must work on direct entry and refresh in the deployed CDN before frontend publication; the web deployment guard checks this independently of source tests.

## Student documents and avatars

Managed CV objects remain private; ordinary CDN delivery must not grant bucket read access to them. Compatible clients request short-lived authorized download URLs through the private API. Already-issued URLs remain usable until expiry, and historical downloaded copies are not recalled by a new policy. Never use a real student CV to test a cutover.

Keep bucket policy/public-access settings, CloudFront behavior and backend permissions consistent. Review compatibility and retain prior policy/deployment material before an approved storage change. Roll back application compatibility and storage policy deliberately; do not reopen broad public CV access as a generic outage fix. Avatar versions/cache keys and managed-object cleanup follow the backend upload contract.

## Runtime and ownership

Read actual declared Lambda runtimes, artifact ownership and remote state before planning a change. Application release jobs and Terraform have separate resource/artifact responsibilities. Keep package/runtime probes, schema/security validation and reviewed plans; a local pass or README is not a production-state assertion. Use [ownership matrix](OWNERSHIP_MATRIX.md) and [incident recovery](INCIDENT_RECOVERY_RUNBOOK.md) for current operating responsibilities.
