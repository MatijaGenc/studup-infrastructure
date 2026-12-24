locals {
  buckets = toset(["website", "profile-images", "cv-files"])
}

resource "aws_s3_bucket" "test" {
  for_each = local.buckets
  bucket   = "studup-test-${each.key}-672791741750"
}

resource "aws_s3_bucket_public_access_block" "test" {
  for_each                = aws_s3_bucket.test
  bucket                  = each.value.id
  block_public_acls       = true
  ignore_public_acls      = true
  block_public_policy     = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "test" {
  for_each = aws_s3_bucket.test
  bucket   = each.value.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_versioning" "test" {
  for_each = aws_s3_bucket.test
  bucket   = each.value.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "test" {
  for_each = aws_s3_bucket.test
  bucket   = each.value.id
  rule {
    id     = "expire-old-versions"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration {
      noncurrent_days = 7
    }
  }
}

# CVs are never served by the website; only the backend signs short links.
data "aws_iam_policy_document" "bucket" {
  for_each = aws_s3_bucket.test

  statement {
    sid     = "DenyInsecureTransport"
    effect  = "Deny"
    actions = ["s3:*"]
    resources = [
      each.value.arn,
      "${each.value.arn}/*",
    ]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }

  dynamic "statement" {
    for_each = each.key == "cv-files" ? [] : [1]
    content {
      sid       = "AllowTestWebsite"
      effect    = "Allow"
      actions   = ["s3:GetObject"]
      resources = ["${each.value.arn}/*"]
      principals {
        type        = "Service"
        identifiers = ["cloudfront.amazonaws.com"]
      }
      condition {
        test     = "StringEquals"
        variable = "AWS:SourceArn"
        values   = [aws_cloudfront_distribution.test.arn]
      }
    }
  }
}

resource "aws_s3_bucket_policy" "test" {
  for_each   = aws_s3_bucket.test
  bucket     = each.value.id
  policy     = data.aws_iam_policy_document.bucket[each.key].json
  depends_on = [aws_s3_bucket_public_access_block.test]
}
