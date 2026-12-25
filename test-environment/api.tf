data "aws_route53_zone" "studup" {
  name = "studup.net."
}

data "aws_acm_certificate" "wildcard" {
  domain      = "*.studup.net"
  statuses    = ["ISSUED"]
  most_recent = true
}

locals {
  # Same two entry points as production: sign-in without a token, data with one.
  apis = {
    auth = { domain = "test-openapi.studup.net", path = "/open-api", token = false }
    data = { domain = "test-userapi.studup.net", path = "/data-api", token = true }
  }

  cors_headers = {
    "Access-Control-Allow-Origin"      = "'${local.web_origin}'"
    "Access-Control-Allow-Credentials" = "'true'"
    "Access-Control-Allow-Methods"     = "'GET,POST,PUT,PATCH,DELETE,OPTIONS'"
    "Access-Control-Allow-Headers"     = "'Content-Type,Authorization,X-Access-Token,X-Client-Type,Idempotency-Key'"
  }

  gateway_error = {
    responseTemplates  = { "application/json" = "{\"message\":$context.error.messageString}" }
    responseParameters = { for name, value in local.cors_headers : "gatewayresponse.header.${name}" => value }
  }

  preflight = {
    security = []
    responses = {
      "200" = {
        description = "Browser permission check"
        headers     = { for name in keys(local.cors_headers) : name => { schema = { type = "string" } } }
      }
    }
    "x-amazon-apigateway-integration" = {
      type             = "mock"
      requestTemplates = { "application/json" = "{\"statusCode\":200}" }
      responses = {
        default = {
          statusCode         = "200"
          responseParameters = { for name, value in local.cors_headers : "method.response.header.${name}" => value }
        }
      }
    }
  }

  api_bodies = {
    for key, api in local.apis : key => jsonencode({
      openapi = "3.0.1"
      info    = { title = "studup-test-${key}", version = "1.0" }
      paths = {
        for path in ["/", api.path, "/{proxy+}"] : path => {
          options = local.preflight
          "x-amazon-apigateway-any-method" = {
            security  = [for name in(api.token ? ["token"] : []) : { (name) = [] }]
            responses = {}
            parameters = [
              for name in(path == "/{proxy+}" ? ["proxy"] : []) :
              { name = name, in = "path", required = true, schema = { type = "string" } }
            ]
            "x-amazon-apigateway-integration" = {
              type       = "aws_proxy"
              httpMethod = "POST"
              uri        = aws_lambda_function.backend["api"].invoke_arn
            }
          }
        }
      }
      components = {
        securitySchemes = {
          for name in(api.token ? ["token"] : []) : name => {
            type                           = "apiKey"
            name                           = "Authorization"
            in                             = "header"
            "x-amazon-apigateway-authtype" = "custom"
            "x-amazon-apigateway-authorizer" = {
              type                         = "token"
              authorizerUri                = aws_lambda_function.authorizer.invoke_arn
              authorizerResultTtlInSeconds = 300
            }
          }
        }
      }
      "x-amazon-apigateway-gateway-responses" = {
        DEFAULT_4XX = local.gateway_error
        DEFAULT_5XX = local.gateway_error
      }
    })
  }
}

resource "aws_api_gateway_rest_api" "test" {
  for_each                     = local.apis
  name                         = "studup-test-${each.key}"
  body                         = local.api_bodies[each.key]
  disable_execute_api_endpoint = true

  endpoint_configuration {
    types = ["REGIONAL"]
  }
}

resource "aws_api_gateway_deployment" "test" {
  for_each    = local.apis
  rest_api_id = aws_api_gateway_rest_api.test[each.key].id
  triggers    = { redeployment = sha1(local.api_bodies[each.key]) }

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_cloudwatch_log_group" "api" {
  for_each          = local.apis
  name              = "/studup-test/api/${each.key}"
  retention_in_days = 14
}

resource "aws_api_gateway_stage" "test" {
  for_each             = local.apis
  rest_api_id          = aws_api_gateway_rest_api.test[each.key].id
  deployment_id        = aws_api_gateway_deployment.test[each.key].id
  stage_name           = "default"
  xray_tracing_enabled = true

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.api[each.key].arn
    format = jsonencode({
      requestId = "$context.requestId"
      method    = "$context.httpMethod"
      path      = "$context.resourcePath"
      status    = "$context.status"
    })
  }
}

# A low ceiling keeps a mistake or a stranger from running up the bill.
resource "aws_api_gateway_method_settings" "test" {
  for_each    = local.apis
  rest_api_id = aws_api_gateway_rest_api.test[each.key].id
  stage_name  = aws_api_gateway_stage.test[each.key].stage_name
  method_path = "*/*"

  settings {
    throttling_rate_limit  = 20
    throttling_burst_limit = 40
  }
}

resource "aws_lambda_permission" "api" {
  for_each      = local.apis
  statement_id  = "AllowTestApi-${each.key}"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.backend["api"].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_api_gateway_rest_api.test[each.key].execution_arn}/*/*"
}

resource "aws_lambda_permission" "authorizer" {
  statement_id  = "AllowTestApiTokenCheck"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.authorizer.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_api_gateway_rest_api.test["data"].execution_arn}/authorizers/*"
}

resource "aws_api_gateway_domain_name" "test" {
  for_each                 = local.apis
  domain_name              = each.value.domain
  regional_certificate_arn = data.aws_acm_certificate.wildcard.arn
  security_policy          = "TLS_1_2"

  endpoint_configuration {
    types = ["REGIONAL"]
  }
}

resource "aws_api_gateway_base_path_mapping" "test" {
  for_each    = local.apis
  api_id      = aws_api_gateway_rest_api.test[each.key].id
  stage_name  = aws_api_gateway_stage.test[each.key].stage_name
  domain_name = aws_api_gateway_domain_name.test[each.key].domain_name
}

resource "aws_route53_record" "api" {
  for_each = local.apis
  zone_id  = data.aws_route53_zone.studup.zone_id
  name     = each.value.domain
  type     = "A"

  alias {
    name                   = aws_api_gateway_domain_name.test[each.key].regional_domain_name
    zone_id                = aws_api_gateway_domain_name.test[each.key].regional_zone_id
    evaluate_target_health = false
  }
}
