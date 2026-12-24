const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const root = path.join(__dirname, '..')

test('indefinite writes must be chosen explicitly for every plan', () => {
    const variables = fs.readFileSync(path.join(root, 'variables.tf'), 'utf8')
    const block = variables.match(/variable "job_indefinite_writes_enabled" \{([^}]+)\}/)?.[1]
    assert.ok(block, 'explicit producer rollout variable must exist')
    assert.match(block, /type\s*=\s*bool/)
    assert.doesNotMatch(block, /default\s*=/)
})

test('only DataHandler receives the exact string-valued producer switch', () => {
    const lambda = fs.readFileSync(path.join(root, 'lambda.tf'), 'utf8')
    const mapping = /JOB_INDEFINITE_WRITES_ENABLED\s*=\s*tostring\(var\.job_indefinite_writes_enabled\)/g
    assert.equal([...lambda.matchAll(mapping)].length, 1)
    const worker = lambda.indexOf('resource "aws_lambda_function" "outbox_worker"')
    assert.ok(worker > 0)
    assert.match(lambda.slice(0, worker), mapping)
    assert.doesNotMatch(lambda.slice(worker), /JOB_INDEFINITE_WRITES_ENABLED/)
    assert.doesNotMatch(lambda, /ignore_changes\s*=\s*\[[^\]]*environment/s)
})

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
const block = (source, header) => {
    const start = source.indexOf(`${header} {\n`)
    assert.ok(start >= 0, `${header} must exist`)
    return source.slice(start, source.indexOf('\n}', start))
}

for (const name of [
    'admin_reason_enforcement',
    'admin_confirmation_enforcement',
    'job_indefinite_writes_enabled',
    'lambda_internet_egress_enabled',
    'vapid_public_key',
    'vapid_private_key',
])
    test(`${name} has no default that could roll production back`, () => {
        const variable = block(read('variables.tf'), `variable "${name}"`)
        assert.doesNotMatch(variable, /^\s*default\s*=/m)
        assert.match(variable, /^\s*nullable\s*=\s*false$/m)
    })

for (const [file, type, name] of [
    ['rds.tf', 'aws_db_instance', 'dev'],
    ['lambda-egress.tf', 'aws_nat_gateway', 'lambda'],
    ['lambda-egress.tf', 'aws_eip', 'lambda_nat'],
])
    test(`${type}.${name} is protected from removal`, () => {
        assert.match(block(read(file), `resource "${type}" "${name}"`), /^\s*prevent_destroy\s*=\s*true$/m)
    })

for (const name of ['vapid_public_key', 'vapid_private_key'])
    test(`${name} rejects an empty value`, () => {
        assert.ok(block(read('variables.tf'), `variable "${name}"`).includes(`length(var.${name}) > 0`))
    })
