const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { readdirSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

const root = join(__dirname, '..')
const directory = join(root, 'test-environment')
const files = readdirSync(directory).filter((name) => name.endsWith('.tf'))
const source = files.map((name) => readFileSync(join(directory, name), 'utf8')).join('\n')

const credential = `Basic ${Buffer.from('studup:example-password').toString('base64')}`

function loadHandler() {
    const routing = readFileSync(join(root, 'cloudfront-functions/spa-routing.js'), 'utf8')
    assert.equal(routing.split('function handler(event)').length, 2, 'the shared routing entry point was renamed')
    const code = readFileSync(join(directory, 'website-access.js.tftpl'), 'utf8')
        .replace('${spa_routing}', () => routing.replace('function handler(event)', 'function routePage(event)'))
        .replace('${credential_hash}', createHash('sha256').update(credential).digest('hex'))
    return new Function('require', `${code}\nreturn handler`)(require)
}

function request(uri, authorization) {
    const headers = { accept: { value: 'text/html' } }
    if (authorization) headers.authorization = { value: authorization }
    return { request: { method: 'GET', uri, headers } }
}

test('the test website shows nothing without the password', () => {
    const handler = loadHandler()
    for (const given of [undefined, '', 'Basic', `${credential}x`, credential.toLowerCase()]) {
        assert.equal(handler(request('/', given)).statusCode, 401)
        assert.equal(handler(request('/assets/index.js', given)).statusCode, 401)
    }
})

test('the right password opens pages and is not passed on to storage', () => {
    const page = loadHandler()(request('/prijava', credential))
    assert.equal(page.uri, '/index.html')
    assert.equal(page.headers.authorization, undefined)
})

test('the test environment keeps its own state and never names production data', () => {
    assert.match(source, /key\s*=\s*"test-environment\/terraform\.tfstate"/)
    for (const production of [
        'dev.cwkb6xgemtnz',
        'stud-up-profile-images',
        'stud-up-cv-files',
        '"studup-website"',
        '"DataHandler"',
        'studup-jwt-secret',
        'studup-app-database-password',
        'studup-database-password',
        'lambda-rds-sg',
        'terraform_remote_state',
    ]) {
        assert.ok(!source.includes(production), `test environment refers to production: ${production}`)
    }
})

test('only the four shared lookups are read from the production setup', () => {
    const lookups = [...source.matchAll(/^data "([a-z0-9_]+)"/gm)].map((match) => match[1])
    assert.deepEqual(lookups.filter((name) => name !== 'aws_iam_policy_document').sort(), [
        'aws_acm_certificate',
        'aws_route53_zone',
        'aws_subnets',
        'aws_vpc',
    ])
})

test('the test copy sends no email by default', () => {
    assert.match(source, /variable "email_allowlist"[\s\S]*?default\s*=\s*\[\]/)
    assert.match(source, /:\s*"not-configured"/)
})

test('the test copy is off by default and switches itself off after a test', () => {
    assert.match(source, /variable "running"[\s\S]*?default\s*=\s*false/)
    assert.match(source, /state\s*=\s*var\.running \? "available" : "stopped"/)
    assert.match(source, /state\s*=\s*var\.running \? "ENABLED" : "DISABLED"/)
    assert.match(source, /stop_schedule = var\.running \? "cron\(0 2 \* \* \? \*\)" : "cron\(30 \* \* \* \? \*\)"/)
    assert.match(source, /resources = \[aws_db_instance\.test\.arn\]/)
})

test('the switch works only in the test directory and never approves by itself', () => {
    const script = readFileSync(join(root, 'scripts/test-environment.sh'), 'utf8')
    assert.match(script, /cd "\$\(dirname "\$0"\)\/\.\.\/test-environment"/)
    assert.ok(!script.includes('auto-approve'))
})
