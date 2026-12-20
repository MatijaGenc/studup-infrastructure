const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const root = path.join(__dirname, '..')

test('indefinite writes remain opt-in during schema and runtime rollout', () => {
    const variables = fs.readFileSync(path.join(root, 'variables.tf'), 'utf8')
    const block = variables.match(/variable "job_indefinite_writes_enabled" \{([^}]+)\}/)?.[1]
    assert.ok(block, 'explicit producer rollout variable must exist')
    assert.match(block, /type\s*=\s*bool/)
    assert.match(block, /default\s*=\s*false/)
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
