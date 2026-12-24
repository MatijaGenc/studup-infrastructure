resource "aws_sns_topic" "alarms" {
  name = "studup-alarms"
}

resource "aws_sns_topic_subscription" "alarms_email" {
  topic_arn = aws_sns_topic.alarms.arn
  protocol  = "email"
  endpoint  = "tosic.danieldt@gmail.com"
}

resource "aws_cloudwatch_metric_alarm" "api_gateway_5xx" {
  alarm_name          = "studup-api-gateway-5xx-data-api"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = "2"
  metric_name         = "5XXError"
  namespace           = "AWS/ApiGateway"
  period              = "300"
  statistic           = "Sum"
  threshold           = "5"
  alarm_description   = "data-api 5XX errors exceeded threshold"
  alarm_actions       = [aws_sns_topic.alarms.arn]

  dimensions = {
    ApiName = aws_api_gateway_rest_api.data_api.name
    Stage   = aws_api_gateway_stage.data_api.stage_name
  }
}

resource "aws_cloudwatch_metric_alarm" "api_gateway_5xx_dta" {
  alarm_name          = "studup-api-gateway-5xx-dta-api"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = "2"
  metric_name         = "5XXError"
  namespace           = "AWS/ApiGateway"
  period              = "300"
  statistic           = "Sum"
  threshold           = "5"
  alarm_description   = "dta-api 5XX errors exceeded threshold"
  alarm_actions       = [aws_sns_topic.alarms.arn]

  dimensions = {
    ApiName = aws_api_gateway_rest_api.dta_api.name
    Stage   = aws_api_gateway_stage.dta_api.stage_name
  }
}

resource "aws_cloudwatch_metric_alarm" "api_gateway_5xx_open" {
  alarm_name          = "studup-api-gateway-5xx-open-api"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = "2"
  metric_name         = "5XXError"
  namespace           = "AWS/ApiGateway"
  period              = "300"
  statistic           = "Sum"
  threshold           = "5"
  alarm_description   = "open-api 5XX errors exceeded threshold"
  alarm_actions       = [aws_sns_topic.alarms.arn]

  dimensions = {
    ApiName = aws_api_gateway_rest_api.open_api.name
    Stage   = aws_api_gateway_stage.open_api.stage_name
  }
}

resource "aws_cloudwatch_metric_alarm" "lambda_errors" {
  alarm_name          = "studup-lambda-errors"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = "2"
  metric_name         = "Errors"
  namespace           = "AWS/Lambda"
  period              = "300"
  statistic           = "Sum"
  threshold           = "3"
  alarm_description   = "Lambda function errors exceeded threshold"
  alarm_actions       = [aws_sns_topic.alarms.arn]

  dimensions = {
    FunctionName = aws_lambda_function.data_handler.function_name
  }
}

resource "aws_cloudwatch_metric_alarm" "rotation_lambda_errors" {
  alarm_name          = "studup-rotation-lambda-errors"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = "1"
  metric_name         = "Errors"
  namespace           = "AWS/Lambda"
  period              = "300"
  statistic           = "Sum"
  threshold           = "1"
  alarm_description   = "DB password rotation Lambda errors"
  alarm_actions       = [aws_sns_topic.alarms.arn]

  dimensions = {
    FunctionName = aws_lambda_function.db_password_rotation.function_name
  }
}

# Counts successful checks instead of failures, so a checker that stops running
# also raises the alarm.
resource "aws_cloudwatch_log_metric_filter" "availability" {
  name           = "studup-availability-healthy"
  pattern        = "{ $.msg = \"Availability check completed\" && $.healthy IS TRUE }"
  log_group_name = aws_cloudwatch_log_group.outbox_worker.name

  metric_transformation {
    name      = "AvailabilityHealthy"
    namespace = "StudUp"
    value     = "1"
  }
}

resource "aws_cloudwatch_metric_alarm" "availability" {
  alarm_name          = "studup-availability"
  comparison_operator = "LessThanThreshold"
  evaluation_periods  = "2"
  metric_name         = "AvailabilityHealthy"
  namespace           = "StudUp"
  period              = "600"
  statistic           = "Sum"
  threshold           = "1"
  alarm_description   = "The public API, its database or the website has not passed a check for 20 minutes"
  alarm_actions       = [aws_sns_topic.alarms.arn]
  ok_actions          = [aws_sns_topic.alarms.arn]
  treat_missing_data  = "breaching"
}

resource "aws_cloudwatch_log_metric_filter" "account_deletion_failures" {
  name           = "studup-account-deletion-failures"
  pattern        = "{ $.msg = \"Account deletion run completed\" && ($.failed > 0 || $.storageFailed > 0) }"
  log_group_name = aws_cloudwatch_log_group.outbox_worker.name

  metric_transformation {
    name      = "AccountDeletionFailures"
    namespace = "StudUp"
    value     = "1"
  }
}

resource "aws_cloudwatch_metric_alarm" "account_deletion_failures" {
  alarm_name          = "studup-account-deletion-failures"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = "1"
  metric_name         = "AccountDeletionFailures"
  namespace           = "StudUp"
  period              = "3600"
  statistic           = "Sum"
  threshold           = "0"
  alarm_description   = "A due account deletion failed or left stored files behind"
  alarm_actions       = [aws_sns_topic.alarms.arn]
  treat_missing_data  = "notBreaching"
}

# Without this, a deletion schedule that stops succeeding would go unnoticed.
resource "aws_cloudwatch_log_metric_filter" "account_deletion_runs" {
  name           = "studup-account-deletion-runs"
  pattern        = "{ $.msg = \"Account deletion run completed\" }"
  log_group_name = aws_cloudwatch_log_group.outbox_worker.name

  metric_transformation {
    name      = "AccountDeletionRuns"
    namespace = "StudUp"
    value     = "1"
  }
}

resource "aws_cloudwatch_metric_alarm" "account_deletion_runs" {
  alarm_name          = "studup-account-deletion-not-running"
  comparison_operator = "LessThanThreshold"
  evaluation_periods  = "1"
  metric_name         = "AccountDeletionRuns"
  namespace           = "StudUp"
  period              = "21600"
  statistic           = "Sum"
  threshold           = "1"
  alarm_description   = "Automatic account deletion has not completed a run for 6 hours"
  alarm_actions       = [aws_sns_topic.alarms.arn]
  treat_missing_data  = "breaching"
}

resource "aws_cloudwatch_metric_alarm" "rds_cpu" {
  alarm_name          = "studup-rds-cpu-utilization"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = "2"
  metric_name         = "CPUUtilization"
  namespace           = "AWS/RDS"
  period              = "300"
  statistic           = "Average"
  threshold           = "80"
  alarm_description   = "RDS CPU utilization exceeded 80% for 10 minutes"
  alarm_actions       = [aws_sns_topic.alarms.arn]

  dimensions = {
    DBInstanceIdentifier = aws_db_instance.dev.identifier
  }
}

resource "aws_cloudwatch_metric_alarm" "rds_connections" {
  alarm_name          = "studup-rds-database-connections"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = "2"
  metric_name         = "DatabaseConnections"
  namespace           = "AWS/RDS"
  period              = "300"
  statistic           = "Average"
  threshold           = "60"
  alarm_description   = "RDS database connections approach max_connections (t3.micro default 85)"
  alarm_actions       = [aws_sns_topic.alarms.arn]

  dimensions = {
    DBInstanceIdentifier = aws_db_instance.dev.identifier
  }
}

resource "aws_cloudwatch_metric_alarm" "rds_free_storage" {
  alarm_name          = "studup-rds-free-storage-space"
  comparison_operator = "LessThanThreshold"
  evaluation_periods  = "2"
  metric_name         = "FreeStorageSpace"
  namespace           = "AWS/RDS"
  period              = "300"
  statistic           = "Average"
  threshold           = "5368709120"
  unit                = "Bytes"
  alarm_description   = "RDS free storage space below 5GB"
  alarm_actions       = [aws_sns_topic.alarms.arn]

  dimensions = {
    DBInstanceIdentifier = aws_db_instance.dev.identifier
  }
}

resource "aws_cloudwatch_metric_alarm" "outbox_worker_errors" {
  alarm_name          = "studup-outbox-worker-errors"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = "1"
  metric_name         = "Errors"
  namespace           = "AWS/Lambda"
  period              = "300"
  statistic           = "Sum"
  threshold           = "1"
  alarm_description   = "Outbox worker Lambda errors"
  alarm_actions       = [aws_sns_topic.alarms.arn]

  dimensions = {
    FunctionName = aws_lambda_function.outbox_worker.function_name
  }
}

resource "aws_cloudwatch_log_metric_filter" "outbox_delivery_failures" {
  name           = "studup-outbox-delivery-failures"
  pattern        = "{ $.msg = \"Outbox worker completed\" && $.failed > 0 }"
  log_group_name = aws_cloudwatch_log_group.outbox_worker.name

  metric_transformation {
    name      = "OutboxDeliveryFailures"
    namespace = "StudUp"
    value     = "1"
  }
}

resource "aws_cloudwatch_metric_alarm" "outbox_delivery_failures" {
  alarm_name          = "studup-outbox-delivery-failures"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = "1"
  metric_name         = "OutboxDeliveryFailures"
  namespace           = "StudUp"
  period              = "300"
  statistic           = "Sum"
  threshold           = "0"
  alarm_description   = "Outbox worker reported failed notification deliveries"
  alarm_actions       = [aws_sns_topic.alarms.arn]
  treat_missing_data  = "notBreaching"
}
