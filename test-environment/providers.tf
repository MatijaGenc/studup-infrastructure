# Separate test environment with fake accounts. It has its own state file, so a
# plan or apply here can never change a production resource.
terraform {
  required_version = ">= 1.6"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.0, < 7.0"
    }
    random = {
      source  = "hashicorp/random"
      version = ">= 3.6, < 4.0"
    }
  }

  backend "s3" {
    bucket         = "studup-terraform-state"
    key            = "test-environment/terraform.tfstate"
    region         = "eu-south-1"
    encrypt        = true
    dynamodb_table = "studup-terraform-state-lock"
  }
}

provider "aws" {
  region              = "eu-south-1"
  allowed_account_ids = ["672791741750"]

  default_tags {
    tags = {
      Project     = "studup"
      Environment = "test"
    }
  }
}

provider "aws" {
  alias               = "us-east-1"
  region              = "us-east-1"
  allowed_account_ids = ["672791741750"]

  default_tags {
    tags = {
      Project     = "studup"
      Environment = "test"
    }
  }
}
