resource "aws_security_group" "lambda_rds" {
  name        = "lambda-rds-sg"
  description = "Security group for Lambda to access RDS"
  vpc_id      = data.aws_vpc.default.id
}

resource "aws_vpc_security_group_ingress_rule" "lambda_rds_443" {
  security_group_id            = aws_security_group.lambda_rds.id
  referenced_security_group_id = aws_security_group.lambda_rds.id
  from_port                    = 443
  to_port                      = 443
  ip_protocol                  = "tcp"
}

resource "aws_vpc_security_group_egress_rule" "lambda_rds_dns" {
  security_group_id = aws_security_group.lambda_rds.id
  cidr_ipv4         = "0.0.0.0/0"
  from_port         = 53
  to_port           = 53
  ip_protocol       = "udp"
}

resource "aws_vpc_security_group_egress_rule" "lambda_rds_all" {
  security_group_id = aws_security_group.lambda_rds.id
  cidr_ipv4         = "0.0.0.0/0"
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
}

resource "aws_vpc_security_group_egress_rule" "lambda_rds_db" {
  security_group_id = aws_security_group.lambda_rds.id
  cidr_ipv4         = "0.0.0.0/0"
  from_port         = 5432
  to_port           = 5432
  ip_protocol       = "tcp"
}

resource "aws_iam_role" "lambda" {
  name = "DataHandler-role-mptpq4o3"
  path = "/service-role/"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Action = "sts:AssumeRole"
        Effect = "Allow"
        Principal = {
          Service = "lambda.amazonaws.com"
        }
      }
    ]
  })

  # The live role has AWS managed policies (VPC access/logs) attached outside
  # Terraform because only the custom attachments are modelled here. Ignoring
  # the computed set avoids detaching them; importing them is a separate,
  # owner-reviewed change. Owner: platform owner / security owner.
  lifecycle {
    ignore_changes = [managed_policy_arns]
  }
}

resource "aws_iam_policy" "s3_profile_images" {
  name        = "studup-s3-profile-images"
  description = "Allow DataHandler Lambda to upload to profile images bucket"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "s3:PutObject",
          "s3:PutObjectAcl",
          "s3:GetObject",
          "s3:DeleteObject",
        ]
        Resource = "${aws_s3_bucket.profile_images.arn}/*"
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "s3_profile_images" {
  role       = aws_iam_role.lambda.name
  policy_arn = aws_iam_policy.s3_profile_images.arn
}

resource "aws_iam_policy" "s3_cv_files" {
  name        = "studup-s3-cv-files"
  description = "Allow DataHandler Lambda to upload to CV files bucket"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "s3:PutObject",
          "s3:PutObjectAcl",
          "s3:GetObject",
          "s3:DeleteObject",
        ]
        Resource = "${aws_s3_bucket.cv_files.arn}/*"
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "s3_cv_files" {
  role       = aws_iam_role.lambda.name
  policy_arn = aws_iam_policy.s3_cv_files.arn
}

# Lambda created this group itself, so it had no retention period.
import {
  to = aws_cloudwatch_log_group.data_handler
  id = "/aws/lambda/DataHandler"
}

resource "aws_cloudwatch_log_group" "data_handler" {
  name              = "/aws/lambda/DataHandler"
  retention_in_days = 30
}

resource "aws_lambda_function" "data_handler" {
  function_name = "DataHandler"
  role          = aws_iam_role.lambda.arn
  handler       = "index.handler"
  runtime       = "nodejs26.x"
  memory_size   = var.data_handler_memory_size
  timeout       = var.lambda_timeout
  s3_bucket     = "studup-terraform-state"
  s3_key        = var.lambda_s3_key

  vpc_config {
    subnet_ids         = local.application_subnet_ids
    security_group_ids = [aws_security_group.lambda_rds.id]
  }

  environment {
    variables = {
      APP_EMAIL_FROM_ADDRESS             = var.email_from_address
      APP_SUPPORT_EMAIL                  = var.support_email
      APP_LOG_LEVEL                      = var.lambda_log_level
      CLOUDFRONT_DOMAIN                  = aws_cloudfront_distribution.studup.domain_name
      PROFILE_IMAGES_BUCKET              = aws_s3_bucket.profile_images.id
      CV_FILES_BUCKET                    = aws_s3_bucket.cv_files.id
      APP_DATABASE_USER                  = "studup_app"
      APP_DATABASE_HOST                  = "dev.cwkb6xgemtnz.eu-south-1.rds.amazonaws.com"
      APP_DATABASE_NAME                  = "postgres"
      APP_DATABASE_PORT                  = "5432"
      APP_DATABASE_SECRET_ID             = aws_secretsmanager_secret.app_database_password.name
      NODE_EXTRA_CA_CERTS                = "/var/task/global-bundle.pem"
      JOB_INDEFINITE_WRITES_ENABLED      = tostring(var.job_indefinite_writes_enabled)
      APP_ADMIN_REASON_ENFORCEMENT       = var.admin_reason_enforcement
      APP_ADMIN_CONFIRMATION_ENFORCEMENT = var.admin_confirmation_enforcement
    }
  }

  depends_on = [aws_route.lambda_internet, aws_route_table_association.lambda_private, aws_vpc_endpoint.s3]

  # The backend release workflow deploys handler code with
  # `aws lambda update-function-code`; the Lambda API does not return
  # Terraform's S3 source location, so reasserting these fields would plan a
  # stale-artifact republish. Owner: backend release workflow.
  lifecycle {
    ignore_changes = [
      s3_key,
      s3_bucket,
    ]
  }
}

resource "aws_cloudwatch_log_group" "outbox_worker" {
  name              = "/aws/lambda/studup-outbox-worker"
  retention_in_days = 30
}

resource "aws_iam_policy" "outbox_worker_logs" {
  name        = "studup-outbox-worker-logs"
  description = "Allow the outbox worker Lambda to write to its CloudWatch log group"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "logs:CreateLogStream",
          "logs:PutLogEvents",
        ]
        Resource = "${aws_cloudwatch_log_group.outbox_worker.arn}:*"
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "outbox_worker_logs" {
  role       = aws_iam_role.lambda.name
  policy_arn = aws_iam_policy.outbox_worker_logs.arn
}

resource "aws_lambda_function" "outbox_worker" {
  function_name = "studup-outbox-worker"
  role          = aws_iam_role.lambda.arn
  handler       = "outboxWorker.handler"
  runtime       = "nodejs26.x"
  memory_size   = var.lambda_memory_size
  timeout       = 60
  s3_bucket     = "studup-terraform-state"
  s3_key        = var.outbox_worker_s3_key

  vpc_config {
    subnet_ids         = local.application_subnet_ids
    security_group_ids = [aws_security_group.lambda_rds.id]
  }

  environment {
    variables = {
      APP_EMAIL_FROM_ADDRESS    = var.email_from_address
      APP_SUPPORT_EMAIL         = var.support_email
      APP_LOG_LEVEL             = var.lambda_log_level
      CLOUDFRONT_DOMAIN         = aws_cloudfront_distribution.studup.domain_name
      PROFILE_IMAGES_BUCKET     = aws_s3_bucket.profile_images.id
      CV_FILES_BUCKET           = aws_s3_bucket.cv_files.id
      APP_DATABASE_USER         = "studup_app"
      APP_DATABASE_HOST         = "dev.cwkb6xgemtnz.eu-south-1.rds.amazonaws.com"
      APP_DATABASE_NAME         = "postgres"
      APP_DATABASE_PORT         = "5432"
      APP_DATABASE_SECRET_ID    = aws_secretsmanager_secret.app_database_password.name
      NODE_EXTRA_CA_CERTS       = "/var/task/global-bundle.pem"
      OUTBOX_WORKER_LOG_VERSION = "1"
    }
  }

  depends_on = [aws_cloudwatch_log_group.outbox_worker, aws_route.lambda_internet, aws_route_table_association.lambda_private, aws_vpc_endpoint.s3]

  # The backend release workflow deploys handler code with
  # `aws lambda update-function-code`; the Lambda API does not return
  # Terraform's S3 source location, so reasserting these fields would plan a
  # stale-artifact republish. Owner: backend release workflow.
  lifecycle {
    ignore_changes = [
      s3_key,
      s3_bucket,
    ]
  }
}

resource "aws_cloudwatch_event_rule" "outbox_schedule" {
  name                = "studup-outbox-worker-schedule"
  description         = "Runs the notification outbox worker every minute"
  schedule_expression = "rate(1 minute)"
}

resource "aws_cloudwatch_event_target" "outbox_worker" {
  rule      = aws_cloudwatch_event_rule.outbox_schedule.name
  target_id = "studup-outbox-worker"
  arn       = aws_lambda_function.outbox_worker.arn
}

resource "aws_lambda_permission" "outbox_events" {
  statement_id  = "AllowExecutionFromEventBridge"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.outbox_worker.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.outbox_schedule.arn
}

# These tasks reuse the outbox worker, so its deployment, rollback, permissions
# and secrets apply unchanged. The worker must support them before this is applied.
resource "aws_cloudwatch_event_rule" "account_deletions" {
  name                = "studup-account-deletions-schedule"
  description         = "Processes account deletion requests whose waiting period has ended"
  schedule_expression = "rate(1 hour)"
}

resource "aws_cloudwatch_event_target" "account_deletions" {
  rule      = aws_cloudwatch_event_rule.account_deletions.name
  target_id = "studup-account-deletions"
  arn       = aws_lambda_function.outbox_worker.arn
  input     = jsonencode({ task = "account-deletions" })
}

resource "aws_lambda_permission" "account_deletions_events" {
  statement_id  = "AllowAccountDeletionsFromEventBridge"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.outbox_worker.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.account_deletions.arn
}

# Once a day in the morning (11:00 in Croatia, 12:00 in summer), because it sends notifications to people.
resource "aws_cloudwatch_event_rule" "work_reminders" {
  name                = "studup-work-reminders-schedule"
  description         = "Reminds students and employers to confirm finished work"
  schedule_expression = "cron(0 10 * * ? *)"
}

resource "aws_cloudwatch_event_target" "work_reminders" {
  rule      = aws_cloudwatch_event_rule.work_reminders.name
  target_id = "studup-work-reminders"
  arn       = aws_lambda_function.outbox_worker.arn
  input     = jsonencode({ task = "work-reminders" })
}

resource "aws_lambda_permission" "work_reminders_events" {
  statement_id  = "AllowWorkRemindersFromEventBridge"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.outbox_worker.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.work_reminders.arn
}

# Once a day at night. The privacy policy promises this 12-month limit.
resource "aws_cloudwatch_event_rule" "log_retention" {
  name                = "studup-log-retention-schedule"
  description         = "Deletes action log entries older than 12 months"
  schedule_expression = "cron(30 2 * * ? *)"
}

resource "aws_cloudwatch_event_target" "log_retention" {
  rule      = aws_cloudwatch_event_rule.log_retention.name
  target_id = "studup-log-retention"
  arn       = aws_lambda_function.outbox_worker.arn
  input     = jsonencode({ task = "log-retention" })
}

resource "aws_lambda_permission" "log_retention_events" {
  statement_id  = "AllowLogRetentionFromEventBridge"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.outbox_worker.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.log_retention.arn
}

resource "aws_cloudwatch_event_rule" "availability_check" {
  name                = "studup-availability-check-schedule"
  description         = "Checks that the public API, its database and the website respond"
  schedule_expression = "rate(5 minutes)"
}

resource "aws_cloudwatch_event_target" "availability_check" {
  rule      = aws_cloudwatch_event_rule.availability_check.name
  target_id = "studup-availability-check"
  arn       = aws_lambda_function.outbox_worker.arn
  input = jsonencode({
    task = "availability-check"
    targets = [
      "https://openapi.studup.net/health",
      "https://www.studup.net/",
    ]
  })
}

resource "aws_lambda_permission" "availability_check_events" {
  statement_id  = "AllowAvailabilityCheckFromEventBridge"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.outbox_worker.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.availability_check.arn
}
