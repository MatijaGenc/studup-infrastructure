#!/usr/bin/env bash
# Switches the separate test environment on or off with Terraform.
# Terraform shows the changes and asks before it makes them. "on" and "off" touch
# only the switch, so an old local build can never replace the test functions.
set -euo pipefail
cd "$(dirname "$0")/../test-environment"
export AWS_PAGER="" AWS_PROFILE="${AWS_PROFILE:-studup-admin}"

case "${1:-}" in
on) running=true ;;
off | plan) running=false ;;
status)
    exec aws rds describe-db-instances --region eu-south-1 --db-instance-identifier studup-test \
        --query 'DBInstances[0].DBInstanceStatus' --output text
    ;;
*)
    echo "Usage: $0 on|off|plan|status" >&2
    exit 2
    ;;
esac

terraform init -input=false >/dev/null
if [ "$1" = plan ]; then
    exec terraform plan -input=false -var "running=$running"
fi
# -replace: the nightly stop does not tell Terraform, so always check the database.
terraform apply -var "running=$running" -replace terraform_data.power \
    -target terraform_data.power \
    -target aws_cloudwatch_event_rule.worker \
    -target aws_scheduler_schedule.automatic_stop
