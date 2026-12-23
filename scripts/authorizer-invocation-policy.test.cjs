const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const test = require('node:test')

const gateway = readFileSync(join(__dirname, '..', 'api-gateway.tf'), 'utf8')
const authorizer = readFileSync(join(__dirname, '..', 'authorizer.tf'), 'utf8')

for (const name of ['data_api', 'dta_api']) {
    test(`${name} invokes JWT authorizer through scoped Lambda permission`, () => {
        const block = gateway.match(new RegExp(`resource "aws_api_gateway_authorizer" "${name}" \\{[\\s\\S]*?\\n\\}`))?.[0]
        assert.ok(block, 'authorizer resource must exist')
        assert.doesNotMatch(block, /authorizer_credentials\s*=/, 'Lambda execution role cannot be assumed by API Gateway')
        assert.match(block, /type\s*=\s*"TOKEN"/)
        assert.match(block, /identity_source\s*=\s*"method.request.header.Authorization"/)
        assert.match(block, /authorizer_uri\s*=\s*aws_lambda_function\.api_authorizer\.invoke_arn/)
        const permission = authorizer.match(
            new RegExp(`resource "aws_lambda_permission" "api_authorizer_${name}" \\{[\\s\\S]*?\\n\\}`),
        )?.[0]
        assert.ok(permission, 'scoped invocation permission must exist')
        assert.match(permission, /principal\s*=\s*"apigateway.amazonaws.com"/)
        assert.ok(permission.includes(`aws_api_gateway_rest_api.${name}.execution_arn}/authorizers/*`))
    })
}

test('transactional sender default preserves authenticated production domain', () => {
    const variables = readFileSync(join(__dirname, '..', 'variables.tf'), 'utf8')
    assert.match(variables, /variable "email_from_address" \{[^}]*default\s*=\s*"noreply@studup\.net"/)
})

test('authorizer runtime probe rejects a different Node.js major before loading the package', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'authorizer-runtime-mismatch-'))
    try {
        mkdirSync(join(fixture, 'scripts'))
        copyFileSync(join(__dirname, 'check-authorizer-runtime.mjs'), join(fixture, 'scripts/check-authorizer-runtime.mjs'))
        const otherMajor = Number(process.versions.node.split('.')[0]) + 1
        writeFileSync(join(fixture, 'authorizer.tf'), `runtime = "nodejs${otherMajor}.x"\n`)
        const result = spawnSync(process.execPath, [join(fixture, 'scripts/check-authorizer-runtime.mjs')], {
            encoding: 'utf8',
        })
        assert.equal(result.status, 1)
        assert.ok(result.stderr.includes(`Authorizer runtime probe must use Node.js ${otherMajor} to match Terraform`))
        assert.doesNotMatch(result.stderr, /unzip|ENOENT/)
    } finally {
        rmSync(fixture, { recursive: true, force: true })
    }
})
