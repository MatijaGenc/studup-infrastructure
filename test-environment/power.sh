#!/usr/bin/env bash
# Called by Terraform (pause.tf): brings the test database to one state and waits for it.
# The name is fixed here, so this script cannot switch any other database.
set -euo pipefail
id=studup-test
wanted="$1"
export AWS_REGION=eu-south-1 AWS_PAGER=""

for _ in $(seq 1 120); do
    status=$(aws rds describe-db-instances --db-instance-identifier "$id" --query 'DBInstances[0].DBInstanceStatus' --output text)
    echo "$id is $status"
    [ "$status" = "$wanted" ] && exit 0
    case "$status:$wanted" in
    stopped:available) aws rds start-db-instance --db-instance-identifier "$id" >/dev/null ;;
    available:stopped) aws rds stop-db-instance --db-instance-identifier "$id" >/dev/null ;;
    esac
    sleep "${POLL_SECONDS:-15}"
done
echo "$id did not become $wanted within 30 minutes" >&2
exit 1
