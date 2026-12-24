# Dedicated function networking: never reuse this local for RDS. The rotation and
# migration functions use it to reach Secrets Manager through the NAT gateway.
locals {
  lambda_private_networks = var.lambda_internet_egress_enabled ? {
    "eu-south-1a" = "172.31.128.0/24"
    "eu-south-1b" = "172.31.129.0/24"
    "eu-south-1c" = "172.31.130.0/24"
  } : {}
  application_subnet_ids = var.lambda_internet_egress_enabled ? [for subnet in aws_subnet.lambda_private : subnet.id] : local.subnet_ids
}

resource "aws_subnet" "lambda_private" {
  for_each                = local.lambda_private_networks
  vpc_id                  = data.aws_vpc.default.id
  availability_zone       = each.key
  cidr_block              = each.value
  map_public_ip_on_launch = false
  tags                    = { Name = "studup-lambda-private-${each.key}" }
}

resource "aws_eip" "lambda_nat" {
  count  = var.lambda_internet_egress_enabled ? 1 : 0
  domain = "vpc"
  tags   = { Name = "studup-lambda-egress" }

  # A plan with the wrong egress value must fail instead of removing the address.
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_nat_gateway" "lambda" {
  count             = var.lambda_internet_egress_enabled ? 1 : 0
  allocation_id     = aws_eip.lambda_nat[0].id
  subnet_id         = "subnet-092c16abf2550d361"
  connectivity_type = "public"
  tags              = { Name = "studup-lambda-egress" }

  # A plan with the wrong egress value must fail instead of removing the gateway.
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_route_table" "lambda_private" {
  for_each = local.lambda_private_networks
  vpc_id   = data.aws_vpc.default.id
  tags     = { Name = "studup-lambda-private-${each.key}" }
}

resource "aws_route" "lambda_internet" {
  for_each               = local.lambda_private_networks
  route_table_id         = aws_route_table.lambda_private[each.key].id
  destination_cidr_block = "0.0.0.0/0"
  nat_gateway_id         = aws_nat_gateway.lambda[0].id
}

resource "aws_route_table_association" "lambda_private" {
  for_each       = local.lambda_private_networks
  subnet_id      = aws_subnet.lambda_private[each.key].id
  route_table_id = aws_route_table.lambda_private[each.key].id
}
