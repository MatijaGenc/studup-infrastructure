variable "public_homepage_html_mode" {
  description = "disabled preserves existing configuration; prepare creates only the function; guarded also associates only the reserved guard; enabled also associates the root. Each transition needs separate review."
  type        = string
  default     = "disabled"

  validation {
    condition     = contains(["disabled", "prepare", "guarded", "enabled"], var.public_homepage_html_mode)
    error_message = "public_homepage_html_mode must be disabled, prepare, guarded or enabled."
  }
}

variable "public_homepage_html_document" {
  description = "Approved immutable public-homepage-<full SHA256>.html or exact public-homepage-current.html release alias; empty while disabled."
  type        = string
  default     = ""

  validation {
    condition     = var.public_homepage_html_document == "" || var.public_homepage_html_document == "public-homepage-current.html" || can(regex("^public-homepage-[a-f0-9]{64}\\.html$", var.public_homepage_html_document))
    error_message = "Use an empty disabled value, exactly public-homepage-current.html, or public-homepage-<64 lowercase hex characters>.html."
  }
}
