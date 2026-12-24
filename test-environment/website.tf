# The test website asks for this name and password before it shows anything.
resource "random_password" "website" {
  length  = 24
  special = false
}

resource "aws_acm_certificate" "website" {
  provider          = aws.us-east-1
  domain_name       = "test.studup.net"
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "website_certificate" {
  zone_id = data.aws_route53_zone.studup.zone_id
  name    = tolist(aws_acm_certificate.website.domain_validation_options)[0].resource_record_name
  type    = tolist(aws_acm_certificate.website.domain_validation_options)[0].resource_record_type
  records = [tolist(aws_acm_certificate.website.domain_validation_options)[0].resource_record_value]
  ttl     = 300
}

resource "aws_acm_certificate_validation" "website" {
  provider                = aws.us-east-1
  certificate_arn         = aws_acm_certificate.website.arn
  validation_record_fqdns = [aws_route53_record.website_certificate.fqdn]
}

resource "aws_cloudfront_function" "website" {
  provider = aws.us-east-1
  name     = "studup-test-website"
  runtime  = "cloudfront-js-2.0"
  comment  = "Password for the test website, then the production page routing"
  publish  = true
  code = templatefile("${path.module}/website-access.js.tftpl", {
    credential_hash = sha256("Basic ${base64encode("studup:${random_password.website.result}")}")
    spa_routing     = replace(file("${path.module}/../cloudfront-functions/spa-routing.js"), "function handler(event)", "function routePage(event)")
  })
}

resource "aws_cloudfront_origin_access_control" "test" {
  name                              = "studup-test"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_response_headers_policy" "test" {
  name    = "studup-test"
  comment = "Keeps the test website out of search engines"

  custom_headers_config {
    items {
      header   = "X-Robots-Tag"
      value    = "noindex, nofollow"
      override = true
    }
  }

  security_headers_config {
    content_security_policy {
      content_security_policy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self' https://test-openapi.studup.net https://test-userapi.studup.net; frame-src 'none'; object-src 'none'"
      override                = true
    }
    strict_transport_security {
      access_control_max_age_sec = 31536000
      override                   = true
    }
    content_type_options {
      override = true
    }
    frame_options {
      frame_option = "DENY"
      override     = true
    }
    referrer_policy {
      referrer_policy = "strict-origin-when-cross-origin"
      override        = true
    }
  }
}

resource "aws_cloudfront_distribution" "test" {
  enabled             = true
  comment             = "StudUp test website"
  price_class         = "PriceClass_100"
  http_version        = "http2"
  is_ipv6_enabled     = true
  aliases             = ["test.studup.net"]
  default_root_object = "index.html"

  dynamic "origin" {
    for_each = toset(["website", "profile-images"])
    content {
      domain_name              = aws_s3_bucket.test[origin.key].bucket_regional_domain_name
      origin_id                = origin.key
      origin_access_control_id = aws_cloudfront_origin_access_control.test.id
    }
  }

  # Fake profile photos stay readable by link so the test phone app can show them.
  ordered_cache_behavior {
    path_pattern               = "images/*"
    target_origin_id           = "profile-images"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
    response_headers_policy_id = aws_cloudfront_response_headers_policy.test.id
  }

  # Caching is off, so a new test release shows at once.
  default_cache_behavior {
    target_origin_id           = "website"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
    response_headers_policy_id = aws_cloudfront_response_headers_policy.test.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.website.arn
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.website.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }
}

resource "aws_route53_record" "website" {
  zone_id = data.aws_route53_zone.studup.zone_id
  name    = "test.studup.net"
  type    = "A"

  alias {
    name                   = aws_cloudfront_distribution.test.domain_name
    zone_id                = aws_cloudfront_distribution.test.hosted_zone_id
    evaluate_target_health = false
  }
}

output "website_password" {
  description = "Password for the user studup on https://test.studup.net"
  value       = random_password.website.result
  sensitive   = true
}
