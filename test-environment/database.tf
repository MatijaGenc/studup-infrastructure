resource "random_password" "generated" {
  for_each         = toset(["database-password", "app-database-password", "jwt-secret"])
  length           = 40
  special          = true
  override_special = "-_.~"
}

# Email and push keys start as a placeholder, so the test copy can send nothing
# until a separate test key is stored. Never copy a production key here.
resource "aws_secretsmanager_secret" "test" {
  for_each = toset([
    "database-password",
    "app-database-password",
    "jwt-secret",
    "email-api-key",
    "vapid-public-key",
    "vapid-private-key",
  ])
  name                    = "studup-test-${each.key}"
  description             = "StudUp test environment only"
  recovery_window_in_days = 7
}

resource "aws_secretsmanager_secret_version" "test" {
  for_each      = aws_secretsmanager_secret.test
  secret_id     = each.value.id
  secret_string = contains(keys(random_password.generated), each.key) ? random_password.generated[each.key].result : "not-configured"

  lifecycle {
    ignore_changes = [secret_string]
  }
}

resource "aws_db_instance" "test" {
  identifier     = "studup-test"
  engine         = "postgres"
  engine_version = "16"
  instance_class = "db.t4g.micro"

  # Fixed size: growth cannot raise the bill.
  allocated_storage = 20
  storage_type      = "gp3"
  storage_encrypted = true

  username = "postgres"
  password = random_password.generated["database-password"].result

  db_subnet_group_name   = "default-vpc-07269dbd3168692b5"
  vpc_security_group_ids = [aws_security_group.database.id]
  publicly_accessible    = false
  multi_az               = false
  ca_cert_identifier     = "rds-ca-rsa2048-g1"

  # Fake data only, so one day of backups is enough and removal is simple.
  backup_retention_period    = 1
  deletion_protection        = false
  skip_final_snapshot        = true
  auto_minor_version_upgrade = true
}
