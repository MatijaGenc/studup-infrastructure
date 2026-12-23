resource "aws_iam_role" "api_authorizer" {
  name = "studup-api-authorizer-role"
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
}

resource "aws_iam_policy" "api_authorizer_secrets" {
  name        = "studup-api-authorizer-secrets"
  description = "Allow API authorizer Lambda to read JWT secret from Secrets Manager"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "secretsmanager:GetSecretValue",
        ]
        Resource = [
          aws_secretsmanager_secret.jwt_secret.arn,
        ]
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "api_authorizer_secrets" {
  role       = aws_iam_role.api_authorizer.name
  policy_arn = aws_iam_policy.api_authorizer_secrets.arn
}

resource "aws_iam_role_policy" "api_authorizer_invoke" {
  name = "studup-api-authorizer-invoke"
  role = aws_iam_role.api_authorizer.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = "lambda:InvokeFunction"
        Resource = aws_lambda_function.api_authorizer.arn
      }
    ]
  })
}

resource "aws_cloudwatch_log_group" "api_authorizer" {
  name              = "/aws/lambda/studup-api-authorizer"
  retention_in_days = 30
}

resource "aws_iam_role_policy" "api_authorizer_logs" {
  name = "studup-api-authorizer-logs"
  role = aws_iam_role.api_authorizer.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "logs:CreateLogStream",
          "logs:PutLogEvents",
        ]
        Resource = "${aws_cloudwatch_log_group.api_authorizer.arn}:*"
      }
    ]
  })
}

resource "aws_lambda_function" "api_authorizer" {
  function_name    = "studup-api-authorizer"
  role             = aws_iam_role.api_authorizer.arn
  handler          = "index.handler"
  runtime          = "nodejs26.x"
  memory_size      = 128
  timeout          = 10
  filename         = "authorizer.zip"
  source_code_hash = filebase64sha256("authorizer.zip")

  logging_config {
    log_group  = aws_cloudwatch_log_group.api_authorizer.name
    log_format = "Text"
  }

  depends_on = [aws_cloudwatch_log_group.api_authorizer, aws_iam_role_policy.api_authorizer_logs]
}

resource "aws_lambda_permission" "api_authorizer_data_api" {
  statement_id  = "AllowAPIGatewayInvokeDataApi"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api_authorizer.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_api_gateway_rest_api.data_api.execution_arn}/authorizers/*"
}

resource "aws_lambda_permission" "api_authorizer_dta_api" {
  statement_id  = "AllowAPIGatewayInvokeDtaApi"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api_authorizer.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_api_gateway_rest_api.dta_api.execution_arn}/authorizers/*"
}
