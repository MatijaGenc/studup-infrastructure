# The whole test copy is described here, and "running" is its only switch:
#   scripts/test-environment.sh on    someone wants to test
#   scripts/test-environment.sh off   the normal state
# A stopped database costs only its disk.
variable "running" {
  description = "true while someone tests. The default keeps the database stopped and the background work off."
  type        = bool
  default     = false
}

# The provider's own aws_rds_instance_state can stop a database but cannot start a
# stopped one: it first waits until the database is available.
resource "terraform_data" "power" {
  triggers_replace = var.running

  provisioner "local-exec" {
    command = "${path.module}/power.sh ${var.running ? "available" : "stopped"}"
  }

  # Move the automatic stop first, so it cannot stop a copy that is just starting.
  depends_on = [aws_db_instance.test, aws_scheduler_schedule.automatic_stop]
}

# AWS starts a stopped database again after seven days. While the copy is off, an
# hourly stop puts it back; while it is on, it is switched off at 02:00, so a
# forgotten test costs hours, not a month.
locals {
  stop_schedule = var.running ? "cron(0 2 * * ? *)" : "cron(30 * * * ? *)"

  automatic_stop = merge(
    {
      database = {
        arn   = "arn:aws:scheduler:::aws-sdk:rds:stopDBInstance"
        input = jsonencode({ DbInstanceIdentifier = aws_db_instance.test.identifier })
      }
    },
    {
      for key, rule in aws_cloudwatch_event_rule.worker : key => {
        arn   = "arn:aws:scheduler:::aws-sdk:eventbridge:disableRule"
        input = jsonencode({ Name = rule.name })
      }
    },
  )
}

data "aws_iam_policy_document" "assume_scheduler" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = ["672791741750"]
    }
  }
}

resource "aws_iam_role" "automatic_stop" {
  name               = "studup-test-automatic-stop"
  assume_role_policy = data.aws_iam_policy_document.assume_scheduler.json
}

data "aws_iam_policy_document" "automatic_stop" {
  statement {
    actions   = ["rds:StopDBInstance"]
    resources = [aws_db_instance.test.arn]
  }
  statement {
    actions   = ["events:DisableRule"]
    resources = [for rule in aws_cloudwatch_event_rule.worker : rule.arn]
  }
}

resource "aws_iam_role_policy" "automatic_stop" {
  name   = "studup-test-automatic-stop"
  role   = aws_iam_role.automatic_stop.id
  policy = data.aws_iam_policy_document.automatic_stop.json
}

resource "aws_scheduler_schedule" "automatic_stop" {
  for_each                     = local.automatic_stop
  name                         = "studup-test-stop-${each.key}"
  description                  = "Keep the test environment off when nobody tests"
  schedule_expression          = local.stop_schedule
  schedule_expression_timezone = "Europe/Zagreb"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = each.value.arn
    role_arn = aws_iam_role.automatic_stop.arn
    input    = each.value.input

    # Stopping an already stopped database is refused; one try is enough.
    retry_policy {
      maximum_retry_attempts = 0
    }
  }
}
