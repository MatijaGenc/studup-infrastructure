const { test } = require('node:test')
const assert = require('node:assert/strict')
const { scanForCredentials } = require('./scan-document-credentials.cjs')

test('ordinary setup prose and placeholders are not credentials', () => {
    assert.deepEqual(scanForCredentials('Set APP_JWT_SECRET using your secret manager; <password> is a placeholder.'), [])
})

test('credential matches return categories without revealing matched values', () => {
    const examples = [
        [`ghp_${'a'.repeat(36)}`, 'GitHub token'],
        [`AKIA${'A'.repeat(16)}`, 'AWS access key id'],
        [['-----BEGIN', 'PRIVATE KEY-----'].join(' '), 'private key block'],
        ['postgresql://person:short@localhost/example', 'credential-bearing connection URL'],
        [`token=${'a'.repeat(24)}`, 'assigned secret value'],
    ]
    for (const [value, expected] of examples) {
        const findings = scanForCredentials(value)
        assert.ok(findings.includes(expected))
        assert.ok(!JSON.stringify(findings).includes(value))
    }
})
