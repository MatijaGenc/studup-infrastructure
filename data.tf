data "aws_caller_identity" "current" {}

data "aws_region" "current" {}

data "aws_vpc" "default" {
  id = "vpc-07269dbd3168692b5"
}

# Keep the console-created public subnet set stable as private subnets are added.
# These IDs were verified in the production networking preflight.
data "aws_subnets" "default" {
  filter {
    name = "subnet-id"
    values = [
      "subnet-092c16abf2550d361",
      "subnet-09e7e4c4603b7eae6",
      "subnet-0e43bc3adc6c9b7f4",
    ]
  }
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.default.id]
  }
}

data "aws_subnet" "default" {
  for_each = toset(data.aws_subnets.default.ids)
  id       = each.value
}

locals {
  subnet_ids = [for s in data.aws_subnet.default : s.id]
}

data "aws_route_table" "default" {
  vpc_id = data.aws_vpc.default.id
  filter {
    name   = "association.main"
    values = ["true"]
  }
}

resource "aws_vpc_endpoint" "s3" {
  vpc_id          = data.aws_vpc.default.id
  service_name    = "com.amazonaws.${data.aws_region.current.region}.s3"
  route_table_ids = concat([data.aws_route_table.default.id], [for table in aws_route_table.lambda_private : table.id])
}