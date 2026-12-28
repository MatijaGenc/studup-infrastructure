locals {
  web_origin = "https://test.studup.net"

  functions = {
    api = {
      handler = "index.handler"
      memory  = 512
      timeout = 30
    }
    outbox-worker = {
      handler = "outboxWorker.handler"
      memory  = 256
      timeout = 60
    }
    db-migrator = {
      handler = "run.handler"
      memory  = 512
      timeout = 900
    }
  }

  secret_arns = {
    for name, secret in aws_secretsmanager_secret.test : name => secret.arn
  }
  # Only the migrator may read the database owner's password.
  role_secrets = {
    api           = [for name, arn in local.secret_arns : arn if name != "database-password"]
    outbox-worker = [for name, arn in local.secret_arns : arn if name != "database-password"]
    db-migrator   = [local.secret_arns["database-password"], local.secret_arns["app-database-password"]]
    authorizer    = [local.secret_arns["jwt-secret"]]
  }

  backend_environment = {
    APP_ENVIRONMENT               = "test"
    APP_WEB_ORIGIN                = local.web_origin
    APP_EMAIL_ALLOWLIST           = join(",", var.email_allowlist)
    APP_EMAIL_FROM_ADDRESS        = "noreply@studup.net"
    APP_SUPPORT_EMAIL             = "noreply@studup.net"
    APP_LOG_LEVEL                 = "info"
    CLOUDFRONT_DOMAIN             = "test.studup.net"
    PROFILE_IMAGES_BUCKET         = aws_s3_bucket.test["profile-images"].id
    CV_FILES_BUCKET               = aws_s3_bucket.test["cv-files"].id
    APP_DATABASE_USER             = "studup_app"
    APP_DATABASE_HOST             = aws_db_instance.test.address
    APP_DATABASE_NAME             = "postgres"
    APP_DATABASE_PORT             = "5432"
    APP_DATABASE_SECRET_ID        = aws_secretsmanager_secret.test["app-database-password"].name
    NODE_EXTRA_CA_CERTS           = "/var/task/global-bundle.pem"
    JOB_INDEFINITE_WRITES_ENABLED = "true"
  }
  function_environment = {
    api = merge(local.backend_environment, {
      APP_ADMIN_REASON_ENFORCEMENT       = "strict"
      APP_ADMIN_CONFIRMATION_ENFORCEMENT = "strict"
    })
    outbox-worker = merge(local.backend_environment, { OUTBOX_WORKER_LOG_VERSION = "1" })
    db-migrator = {
      DB_HOST                    = aws_db_instance.test.address
      DB_PORT                    = "5432"
      DB_NAME                    = "postgres"
      DB_USER                    = aws_db_instance.test.username
      DB_PASSWORD_SECRET_ARN     = local.secret_arns["database-password"]
      APP_DB_USER                = "studup_app"
      APP_DB_PASSWORD_SECRET_ARN = local.secret_arns["app-database-password"]
      ALLOW_MIGRATION            = "true"
      DB_SSL_CA                  = "/var/task/global-bundle.pem"
    }
  }
}

variable "email_allowlist" {
  description = "Inboxes the test copy may email. Empty means it sends no email."
  type        = list(string)
  default     = []
}

data "aws_iam_policy_document" "assume_lambda" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "function" {
  for_each           = local.role_secrets
  name               = "studup-test-${each.key}"
  assume_role_policy = data.aws_iam_policy_document.assume_lambda.json
}

resource "aws_cloudwatch_log_group" "function" {
  for_each          = local.role_secrets
  name              = "/aws/lambda/studup-test-${each.key}"
  retention_in_days = 14
}

data "aws_iam_policy_document" "function" {
  for_each = local.role_secrets

  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.function[each.key].arn}:*"]
  }

  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = each.value
  }

  dynamic "statement" {
    for_each = contains(["api", "outbox-worker"], each.key) ? [1] : []
    content {
      actions = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
      resources = [
        "${aws_s3_bucket.test["profile-images"].arn}/*",
        "${aws_s3_bucket.test["cv-files"].arn}/*",
      ]
    }
  }
}

resource "aws_iam_role_policy" "function" {
  for_each = local.role_secrets
  name     = "studup-test-${each.key}"
  role     = aws_iam_role.function[each.key].id
  policy   = data.aws_iam_policy_document.function[each.key].json
}

resource "aws_iam_role_policy_attachment" "network" {
  for_each   = local.functions
  role       = aws_iam_role.function[each.key].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaVPCAccessExecutionRole"
}

resource "aws_lambda_function" "backend" {
  for_each      = local.functions
  function_name = "studup-test-${each.key}"
  role          = aws_iam_role.function[each.key].arn
  handler       = each.value.handler
  runtime       = "nodejs26.x"
  memory_size   = each.value.memory
  timeout       = each.value.timeout

  # Seed only. The backend's tested package replaces it after creation.
  filename         = "${path.module}/../migration-runner-placeholder.zip"
  source_code_hash = filebase64sha256("${path.module}/../migration-runner-placeholder.zip")

  vpc_config {
    subnet_ids         = data.aws_subnets.functions.ids
    security_group_ids = [aws_security_group.functions.id]
  }

  environment {
    variables = local.function_environment[each.key]
  }

  depends_on = [
    aws_iam_role_policy.function,
    aws_iam_role_policy_attachment.network,
  ]

  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }
}

resource "aws_lambda_function" "authorizer" {
  function_name    = "studup-test-authorizer"
  role             = aws_iam_role.function["authorizer"].arn
  handler          = "index.handler"
  runtime          = "nodejs26.x"
  memory_size      = 128
  timeout          = 10
  filename         = "${path.module}/../authorizer.zip"
  source_code_hash = filebase64sha256("${path.module}/../authorizer.zip")

  environment {
    variables = {
      JWT_SECRET_ID = aws_secretsmanager_secret.test["jwt-secret"].name
    }
  }

  depends_on = [aws_iam_role_policy.function]
}

# Same background work as production, without the availability checks.
locals {
  schedules = {
    outbox            = { every = "rate(1 minute)", input = null }
    account-deletions = { every = "rate(1 hour)", input = jsonencode({ task = "account-deletions" }) }
  }
}

resource "aws_cloudwatch_event_rule" "worker" {
  for_each            = local.schedules
  name                = "studup-test-${each.key}"
  description         = "Test environment background work"
  schedule_expression = each.value.every
  state               = var.running ? "ENABLED" : "DISABLED"
}

resource "aws_cloudwatch_event_target" "worker" {
  for_each  = local.schedules
  rule      = aws_cloudwatch_event_rule.worker[each.key].name
  target_id = "studup-test-${each.key}"
  arn       = aws_lambda_function.backend["outbox-worker"].arn
  input     = each.value.input
}

resource "aws_lambda_permission" "worker" {
  for_each      = local.schedules
  statement_id  = "AllowSchedule-${each.key}"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.backend["outbox-worker"].function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.worker[each.key].arn
}
