resource "aws_cloudfront_function" "spa_routing" {
  provider = aws.us-east-1
  name     = "studup-spa-routing"
  runtime  = "cloudfront-js-2.0"
  comment  = "Serve index.html for known SPA routes without hiding 404s for unknown URLs"
  publish  = true
  code     = file("${path.module}/cloudfront-functions/spa-routing.js")
}

resource "aws_cloudfront_origin_access_control" "website" {
  name                              = "studup-website"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_function" "root_redirect" {
  provider = aws.us-east-1
  name     = "studup-root-redirect"
  runtime  = "cloudfront-js-2.0"
  comment  = "Redirect every apex request to the canonical HTTPS www host"
  publish  = true
  code     = file("${path.module}/cloudfront-functions/root-redirect.js")
}

# Dormant source proposal. Enabling this requires a separately reviewed artifact,
# cache/routing plan and rollout; the default creates no function or behaviors.
resource "aws_cloudfront_function" "public_homepage" {
  count    = var.public_homepage_html_mode == "disabled" ? 0 : 1
  provider = aws.us-east-1
  name     = "studup-public-homepage"
  runtime  = "cloudfront-js-2.0"
  comment  = "Map only the public root; reject direct reserved document requests"
  publish  = true
  code = templatefile("${path.module}/cloudfront-functions/public-homepage.js.tftpl", {
    public_homepage_document = var.public_homepage_html_document
  })

  lifecycle {
    precondition {
      condition     = var.public_homepage_html_document == "public-homepage-current.html" || can(regex("^public-homepage-[a-f0-9]{64}\\.html$", var.public_homepage_html_document))
      error_message = "An approved immutable public homepage document or exact current alias is required before preparing or enabling this proposal."
    }
  }
}

resource "aws_cloudfront_distribution" "studup" {
  enabled         = true
  comment         = ""
  price_class     = "PriceClass_100"
  http_version    = "http2"
  is_ipv6_enabled = true
  web_acl_id      = aws_wafv2_web_acl.cloudfront.arn

  # CloudFront turns "/" into the default root object before it picks a behavior,
  # so the "/" behavior only works while no default root object is set.
  aliases             = ["www.studup.net"]
  default_root_object = var.public_homepage_html_mode == "enabled" ? "" : "index.html"

  origin {
    domain_name              = aws_s3_bucket.website.bucket_regional_domain_name
    origin_id                = aws_s3_bucket.website.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.website.id
  }

  origin {
    domain_name = aws_s3_bucket.profile_images.bucket_regional_domain_name
    origin_id   = "stud-up-profile-images"

    s3_origin_config {
      origin_access_identity = aws_cloudfront_origin_access_identity.profile_images.cloudfront_access_identity_path
    }
  }

  origin {
    domain_name = aws_s3_bucket.cv_files.bucket_regional_domain_name
    origin_id   = "stud-up-cv-files"

    s3_origin_config {
      origin_access_identity = aws_cloudfront_origin_access_identity.cv_files.cloudfront_access_identity_path
    }
  }

  dynamic "ordered_cache_behavior" {
    for_each = var.public_homepage_html_mode == "enabled" ? [1] : []
    content {
      path_pattern               = "/"
      target_origin_id           = aws_s3_bucket.website.bucket_regional_domain_name
      viewer_protocol_policy     = "redirect-to-https"
      allowed_methods            = ["GET", "HEAD"]
      cached_methods             = ["GET", "HEAD"]
      compress                   = true
      cache_policy_id            = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
      response_headers_policy_id = aws_cloudfront_response_headers_policy.csp.id
      function_association {
        event_type   = "viewer-request"
        function_arn = aws_cloudfront_function.public_homepage[0].arn
      }
    }
  }

  # A rewritten URI does not reselect behavior. Root's internal document fetch
  # retains the root behavior; direct reserved paths hit this separate guard.
  dynamic "ordered_cache_behavior" {
    for_each = contains(["guarded", "enabled"], var.public_homepage_html_mode) ? [1] : []
    content {
      path_pattern               = "/public-homepage-*"
      target_origin_id           = aws_s3_bucket.website.bucket_regional_domain_name
      viewer_protocol_policy     = "redirect-to-https"
      allowed_methods            = ["GET", "HEAD"]
      cached_methods             = ["GET", "HEAD"]
      compress                   = true
      cache_policy_id            = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
      response_headers_policy_id = aws_cloudfront_response_headers_policy.csp.id
      function_association {
        event_type   = "viewer-request"
        function_arn = aws_cloudfront_function.public_homepage[0].arn
      }
    }
  }

  ordered_cache_behavior {
    path_pattern               = "index.html"
    target_origin_id           = aws_s3_bucket.website.bucket_regional_domain_name
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
    response_headers_policy_id = aws_cloudfront_response_headers_policy.csp.id
  }

  ordered_cache_behavior {
    path_pattern           = "images/*"
    target_origin_id       = "stud-up-profile-images"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    compress               = true
    cache_policy_id        = aws_cloudfront_cache_policy.profile_images.id
  }

  ordered_cache_behavior {
    path_pattern           = "cv/*"
    target_origin_id       = "stud-up-cv-files"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    compress               = true
    cache_policy_id        = "658327ea-f89d-4fab-a63d-7e88639e58f6"
  }

  default_cache_behavior {
    target_origin_id           = aws_s3_bucket.website.bucket_regional_domain_name
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = "658327ea-f89d-4fab-a63d-7e88639e58f6"
    response_headers_policy_id = aws_cloudfront_response_headers_policy.csp.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.spa_routing.arn
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.www_studup.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  tags = {
    Name = "studup-website-cdn"
  }

  # TTLs are governed by the referenced managed cache policy; these legacy
  # inline fields are not managed in Terraform. This is a provider/cache-policy
  # default, not an out-of-band change. Owner: infrastructure Terraform.
  lifecycle {
    ignore_changes = [
      default_cache_behavior[0].default_ttl,
      default_cache_behavior[0].max_ttl,
      default_cache_behavior[0].min_ttl,
    ]
  }
}

resource "aws_cloudfront_origin_access_identity" "profile_images" {
  comment = "OAI for stud-up-profile-images bucket"
}

# Avatars use a versioned object key plus a `?v=<version>` query. Both parts are
# cache identities: the path changes on replacement, and forwarding `v` keeps
# legacy/stable-key URLs from sharing a cached object across versions.
resource "aws_cloudfront_cache_policy" "profile_images" {
  name        = "studup-profile-images-cache"
  comment     = "Cache avatars by path and the v= version query; forward v to S3"
  default_ttl = 86400
  max_ttl     = 31536000
  min_ttl     = 0

  parameters_in_cache_key_and_forwarded_to_origin {
    enable_accept_encoding_brotli = true
    enable_accept_encoding_gzip   = true

    cookies_config {
      cookie_behavior = "none"
    }

    headers_config {
      header_behavior = "none"
    }

    query_strings_config {
      query_string_behavior = "whitelist"
      query_strings {
        items = ["v"]
      }
    }
  }
}

resource "aws_cloudfront_origin_access_identity" "cv_files" {
  comment = "OAI for stud-up-cv-files bucket"
}

resource "aws_cloudfront_response_headers_policy" "csp" {
  name    = "studup-csp-policy"
  comment = "CSP security headers for StudUp"

  security_headers_config {
    content_security_policy {
      content_security_policy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self' https://*.studup.net https://studup.net; frame-src 'none'; object-src 'none'"
      override                = true
    }

    strict_transport_security {
      access_control_max_age_sec = 31536000
      include_subdomains         = true
      preload                    = true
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

    xss_protection {
      mode_block = true
      protection = true
      override   = true
    }
  }
}

resource "aws_cloudfront_distribution" "root_redirect" {
  enabled         = true
  comment         = "Redirect studup.net to www.studup.net"
  price_class     = "PriceClass_100"
  http_version    = "http2"
  is_ipv6_enabled = true
  web_acl_id      = aws_wafv2_web_acl.cloudfront.arn

  aliases = ["studup.net"]

  origin {
    domain_name              = aws_s3_bucket.root_redirect.bucket_regional_domain_name
    origin_id                = "studup-root-redirect"
    origin_access_control_id = aws_cloudfront_origin_access_control.website.id
  }

  default_cache_behavior {
    target_origin_id       = "studup-root-redirect"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    compress               = true
    cache_policy_id        = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.root_redirect.arn
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.studup_root_cloudfront.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  tags = {
    Name = "studup-root-redirect"
  }
}
