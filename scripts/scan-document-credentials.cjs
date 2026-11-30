// Return category names only; never echo matched credential values.
const CREDENTIAL_PATTERNS = [
    { name: 'AWS access key id', pattern: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|ASCA)[A-Z0-9]{16}\b/ },
    { name: 'GitHub token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{40,})\b/ },
    { name: 'Slack token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
    { name: 'private key block', pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
    { name: 'Google API key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
    { name: 'Stripe secret key', pattern: /\bsk_(?:live|test)_[0-9A-Za-z]{16,}\b/ },
    { name: 'JSON Web Token', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/ },
    {
        name: 'assigned secret value',
        pattern: /(?:^|[^A-Za-z0-9])(?:password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*['"]?[A-Za-z0-9+/_=-]{16,}/i,
    },
    {
        name: 'credential-bearing connection URL',
        pattern:
            /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|https?|ftp|sftp|ssh|mssql|oracle|ldap|ldaps):\/\/[^\s/@:]+:[^\s/@]+@[^\s/]+/i,
    },
]

function scanForCredentials(text) {
    return CREDENTIAL_PATTERNS.filter(({ pattern }) => pattern.test(text)).map(({ name }) => name)
}

module.exports = { scanForCredentials }
