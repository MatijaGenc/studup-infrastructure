variable "db_password" {
  description = "RDS PostgreSQL password"
  type        = string
  sensitive   = true
}

variable "jwt_secret" {
  description = "JWT signing secret"
  type        = string
  sensitive   = true
}

variable "email_api_key" {
  description = "Brevo/Sendinblue email API key"
  type        = string
  sensitive   = true
}

variable "vapid_public_key" {
  description = "Web Push VAPID public key"
  type        = string
  sensitive   = true
  nullable    = false

  validation {
    condition     = length(var.vapid_public_key) > 0
    error_message = "vapid_public_key must not be empty; an empty value would erase the stored key."
  }
}

variable "vapid_private_key" {
  description = "Web Push VAPID private key"
  type        = string
  sensitive   = true
  nullable    = false

  validation {
    condition     = length(var.vapid_private_key) > 0
    error_message = "vapid_private_key must not be empty; an empty value would erase the stored key."
  }
}

variable "email_from_address" {
  description = "From email address"
  type        = string
  default     = "noreply@studup.net"
}

variable "support_email" {
  description = "Support email address"
  type        = string
  default     = "stud.up.podrska@gmail.com"
}

variable "db_instance_class" {
  description = "RDS instance class"
  type        = string
  default     = "db.t3.micro"
}

variable "db_allocated_storage" {
  description = "RDS allocated storage in GB"
  type        = number
  default     = 20
}

variable "data_handler_memory_size" {
  description = "DataHandler memory in MB. Lambda CPU scales with memory, which dominates the first request on a new instance."
  type        = number
  default     = 1024
}

variable "lambda_memory_size" {
  description = "Outbox worker memory size in MB. A normal run peaked at 243 MB, so 256 left no room."
  type        = number
  default     = 512
}

variable "lambda_timeout" {
  description = "Lambda timeout in seconds"
  type        = number
  default     = 30
}

variable "lambda_s3_key" {
  description = "S3 key for Lambda deployment zip"
  type        = string
  default     = "lambdas/DataHandler.zip"
}

variable "outbox_worker_s3_key" {
  description = "S3 key for the outbox worker Lambda deployment zip"
  type        = string
  default     = "lambdas/OutboxWorker.zip"
}

variable "lambda_log_level" {
  description = "Lambda log level (trace, debug, info, warn, error, fatal)"
  type        = string
  default     = "info"
}

variable "admin_reason_enforcement" {
  description = "DataHandler enforcement mode for admin action reasons (compatibility or strict)"
  type        = string
  nullable    = false

  validation {
    condition     = contains(["compatibility", "strict"], var.admin_reason_enforcement)
    error_message = "admin_reason_enforcement must be either \"compatibility\" or \"strict\"."
  }
}

variable "admin_confirmation_enforcement" {
  description = "DataHandler enforcement mode for admin confirmation proof (compatibility or strict)"
  type        = string
  nullable    = false

  validation {
    condition     = contains(["compatibility", "strict"], var.admin_confirmation_enforcement)
    error_message = "admin_confirmation_enforcement must be either \"compatibility\" or \"strict\"."
  }
}

variable "job_indefinite_writes_enabled" {
  description = "Enable indefinite daily job writes only after nullable-schema, deployed-reader and rollback compatibility checks. Keep false during migration and runtime rollout."
  type        = bool
  nullable    = false
}

variable "lambda_internet_egress_enabled" {
  description = "Opt in API and outbox worker to private subnets with one managed NAT gateway. Adds recurring NAT and public IPv4 costs."
  type        = bool
  nullable    = false
}
