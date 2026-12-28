# Shared with production, read only: the network and its internet exit.
data "aws_vpc" "default" {
  id = "vpc-07269dbd3168692b5"
}

data "aws_subnets" "functions" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.default.id]
  }
  filter {
    name   = "tag:Name"
    values = ["studup-lambda-private-*"]
  }
}

# Own security groups: production's database accepts only production's group,
# and this database accepts only the test functions.
resource "aws_security_group" "functions" {
  name        = "studup-test-functions"
  description = "Test environment functions"
  vpc_id      = data.aws_vpc.default.id
}

resource "aws_security_group" "database" {
  name        = "studup-test-database"
  description = "Test environment database"
  vpc_id      = data.aws_vpc.default.id
}

resource "aws_vpc_security_group_egress_rule" "functions_https" {
  security_group_id = aws_security_group.functions.id
  description       = "AWS services, email and push providers"
  cidr_ipv4         = "0.0.0.0/0"
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
}

resource "aws_vpc_security_group_egress_rule" "functions_database" {
  security_group_id            = aws_security_group.functions.id
  description                  = "Test database only"
  referenced_security_group_id = aws_security_group.database.id
  from_port                    = 5432
  to_port                      = 5432
  ip_protocol                  = "tcp"
}

resource "aws_vpc_security_group_ingress_rule" "database_functions" {
  security_group_id            = aws_security_group.database.id
  description                  = "Test functions only"
  referenced_security_group_id = aws_security_group.functions.id
  from_port                    = 5432
  to_port                      = 5432
  ip_protocol                  = "tcp"
}
