const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { readFileSync, readdirSync } = require('node:fs')
const { join } = require('node:path')
const test = require('node:test')
const vm = require('node:vm')
const { requireWebsiteCompatibility, disabledHomepageCloudfrontTokens } = require('./website-origin-compatibility.cjs')

const root = join(__dirname, '..')
const sources = Object.fromEntries(
    readdirSync(root)
        .filter((name) => name.endsWith('.tf'))
        .map((name) => [name, readFileSync(join(root, name), 'utf8')]),
)
const template = readFileSync(join(root, 'cloudfront-functions/public-homepage.js.tftpl'), 'utf8')
const document = `public-homepage-${'a'.repeat(64)}.html`
function functionFor(filename = document) {
    const context = vm.createContext({})
    // Test rendering of the single validated Terraform template variable.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: Render the literal Terraform template variable in this offline test.
    vm.runInContext(template.replace('${public_homepage_document}', filename), context)
    return context.handler
}
const homepage = functionFor()
const spa = vm.createContext({})
vm.runInContext(readFileSync(join(root, 'cloudfront-functions/spa-routing.js'), 'utf8'), spa)
const request = (uri, method = 'GET') => ({ method, uri, headers: { accept: { value: 'text/html' } }, querystring: {} })

test('default-off projection preserves every existing CloudFront HCL token from main2aa376e', () => {
    requireWebsiteCompatibility(sources)
    const projection = disabledHomepageCloudfrontTokens(sources['cloudfront.tf'])
    assert.equal(
        createHash('sha256').update(JSON.stringify(projection)).digest('hex'),
        'eda32c8121b013371e0ca186db73ba299daefadcd53de8c5d82e5c9291e5fc30',
    )
    assert.match(sources['public-homepage.tf'], /variable "public_homepage_html_mode"[\s\S]*?default\s*=\s*"disabled"/)
})

test('one validated mode separates function preparation from distribution association', () => {
    requireWebsiteCompatibility(sources)
    assert.match(
        sources['public-homepage.tf'],
        /contains\(\["disabled", "prepare", "enabled"\], var\.public_homepage_html_mode\)/,
    )
    assert.match(sources['cloudfront.tf'], /count\s*=\s*var\.public_homepage_html_mode == "disabled" \? 0 : 1/)
    assert.equal(
        sources['cloudfront.tf'].match(/for_each = var\.public_homepage_html_mode == "enabled" \? \[1\] : \[\]/g).length,
        2,
    )
    assert.match(sources['cloudfront.tf'], /precondition\s*\{\s*condition\s*=\s*var\.public_homepage_html_document != ""/)
})

test('existing SPA and apex function bytes stay unchanged', () => {
    for (const [file, hash] of [
        ['spa-routing.js', '0d0e78d65ba291befe76f19ed34329a7784bcbaf6d8ab9a09c25271c747b2656'],
        ['root-redirect.js', '8ee6687ae52e46b45304de2b154af40833aac9845d2cf83092946ab8e17edc32'],
    ])
        assert.equal(
            createHash('sha256')
                .update(readFileSync(join(root, 'cloudfront-functions', file)))
                .digest('hex'),
            hash,
        )
})

for (const method of ['GET', 'HEAD']) {
    test(`${method} literal root rewrites only URI and preserves query/header/cookie identity`, () => {
        const input = request('/', method)
        input.querystring = {
            repeat: { value: '%2F', multiValue: [{ value: '%2F' }, { value: '%252F' }, { value: '' }] },
            plus: { value: 'a+b' },
            empty: { value: '' },
        }
        input.cookies = { synthetic: { value: 'retained' } }
        const before = JSON.stringify({ ...input, uri: '/' })
        const output = homepage({ request: input })
        assert.equal(output, input)
        assert.equal(output.uri, `/${document}`)
        assert.equal(JSON.stringify({ ...output, uri: '/' }), before)
    })
}

for (const uri of [
    `/${document}`,
    '/public-homepage-',
    '/public-homepage-other.html',
    '//',
    '/./',
    '/a/../',
    '/%2F',
    '/%70ublic-homepage-other.html',
    '/PUBLIC-HOMEPAGE-other.html',
]) {
    test(`homepage function rejects nonliteral root when invoked for ${uri}`, () => {
        for (const method of ['GET', 'HEAD']) {
            const result = homepage({ request: request(uri, method) })
            assert.equal(result.statusCode, 404)
            assert.equal(result.headers['cache-control'].value, 'no-store')
            assert.equal('body' in result, method === 'GET')
            assert.ok(!JSON.stringify(result).includes(uri))
        }
    })
}

test('missing/malformed input and unapproved document cannot rewrite', () => {
    for (const event of [null, {}, { request: {} }, { request: { uri: 1 } }]) assert.equal(homepage(event).statusCode, 400)
    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS'])
        assert.equal(homepage({ request: request('/', method) }).statusCode, 405)
    for (const filename of [
        '',
        'index.html',
        `public-homepage-${'a'.repeat(63)}.html`,
        `public-homepage-${'A'.repeat(64)}.html`,
    ]) {
        const result = functionFor(filename)({ request: request('/') })
        assert.equal(result.statusCode, 503)
        assert.equal(result.headers['cache-control'].value, 'no-store')
    }
    assert.ok(Buffer.byteLength(template) < 10 * 1024)
    assert.doesNotMatch(template, /\?\.|\beval\s*\(|\brequire\s*\(/)
})

// Deliberately models literal paths only. CloudFront's native normalization and
// behavior matching remain rollout gates, not conclusions from this emulator.
function localDispatch(enabled, input) {
    const behavior =
        enabled && input.uri === '/'
            ? 'public-root'
            : enabled && input.uri.startsWith('/public-homepage-')
              ? 'reserved-document'
              : input.uri === '/index.html'
                ? 'index'
                : input.uri.startsWith('/images/')
                  ? 'images'
                  : input.uri.startsWith('/cv/')
                    ? 'cv'
                    : 'default'
    const output = ['public-root', 'reserved-document'].includes(behavior)
        ? homepage({ request: input })
        : behavior === 'default'
          ? spa.handler({ request: input })
          : input
    return { selectedBehavior: behavior, output }
}

test('literal root keeps originally selected disabled-cache behavior after URI rewrite', () => {
    const result = localDispatch(true, request('/'))
    assert.equal(result.selectedBehavior, 'public-root')
    assert.equal(result.output.uri, `/${document}`)
    assert.equal(localDispatch(true, request(`/${document}`)).output.statusCode, 404)
    // Direct reserved requests select the guard; internal rewriting never
    // restarts behavior selection. The HCL guard checks CachingDisabled on both.
    requireWebsiteCompatibility(sources)
})

test('canonical/legacy/private/unknown/object paths keep the existing handler and behavior', () => {
    const routes = [...readFileSync(join(root, 'cloudfront-functions/spa-routing.js'), 'utf8').matchAll(/'([^']+)'/g)]
        .map((match) => match[1])
        .filter((value) => value.startsWith('/') && value !== '/')
    for (const uri of [
        ...routes.flatMap((route) => [route, `${route}/`]),
        '/unknown',
        '/index.html',
        '/assets/missing.js',
        '/resources/font.ttf',
        '/images/synthetic.png',
        '/cv/synthetic.pdf',
    ]) {
        for (const method of ['GET', 'HEAD'])
            assert.deepEqual(
                JSON.parse(JSON.stringify(localDispatch(true, request(uri, method)))),
                JSON.parse(JSON.stringify(localDispatch(false, request(uri, method)))),
            )
    }
    assert.equal(localDispatch(false, request(`/${document}`)).selectedBehavior, 'default')
})

for (const [label, file, before, after] of [
    ['default enabled', 'public-homepage.tf', 'default     = "disabled"', 'default     = "enabled"'],
    ['unconditional function', 'cloudfront.tf', 'var.public_homepage_html_mode == "disabled" ? 0 : 1', '1'],
    [
        'unconditional behaviors',
        'cloudfront.tf',
        'for_each = var.public_homepage_html_mode == "enabled" ? [1] : []',
        'for_each = [1]',
    ],
    [
        'prepare associations',
        'cloudfront.tf',
        'for_each = var.public_homepage_html_mode == "enabled" ? [1] : []',
        'for_each = var.public_homepage_html_mode != "disabled" ? [1] : []',
    ],
    [
        'missing function prepare stage',
        'cloudfront.tf',
        'var.public_homepage_html_mode == "disabled" ? 0 : 1',
        'var.public_homepage_html_mode == "enabled" ? 1 : 0',
    ],
    [
        'unvalidated mode',
        'public-homepage.tf',
        'contains(["disabled", "prepare", "enabled"], var.public_homepage_html_mode)',
        'true',
    ],
    ['wildcard root', 'cloudfront.tf', 'path_pattern               = "/"', 'path_pattern = "/*"'],
    ['missing reserved guard', 'cloudfront.tf', 'path_pattern               = "/public-homepage-*"', 'path_pattern = "/other-*"'],
    [
        'cached HTML',
        'cloudfront.tf',
        'cache_policy_id            = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"',
        'cache_policy_id = "658327ea-f89d-4fab-a63d-7e88639e58f6"',
    ],
    [
        'changed origin',
        'cloudfront.tf',
        'target_origin_id           = aws_s3_bucket.website.bucket_regional_domain_name',
        'target_origin_id = "stud-up-cv-files"',
    ],
    [
        'changed association',
        'cloudfront.tf',
        'function_arn = aws_cloudfront_function.public_homepage[0].arn',
        'function_arn = aws_cloudfront_function.spa_routing.arn',
    ],
    ['document wildcard validation', 'public-homepage.tf', '[a-f0-9]{64}', '.*'],
]) {
    test(`proposal guard rejects ${label}`, () => {
        assert.ok(sources[file].includes(before), 'mutation must change actual source')
        assert.throws(() => requireWebsiteCompatibility({ ...sources, [file]: sources[file].replace(before, after) }))
    })
}
