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
const alias = 'public-homepage-current.html'
const invalidAliases = [
    'public-homepage-current.htm',
    'public-homepage-CURRENT.html',
    'public-homepage-current.html.bak',
    '/public-homepage-current.html',
    '../public-homepage-current.html',
    'public-homepage-current.html?version=1',
    'public-homepage-current.html#fragment',
    'public-homepage-%63urrent.html',
]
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

test('one validated mode separates preparation, reserved guarding and root association', () => {
    requireWebsiteCompatibility(sources)
    assert.match(
        sources['public-homepage.tf'],
        /contains\(\["disabled", "prepare", "guarded", "enabled"\], var\.public_homepage_html_mode\)/,
    )
    assert.match(sources['cloudfront.tf'], /count\s*=\s*var\.public_homepage_html_mode == "disabled" \? 0 : 1/)
    assert.equal(
        sources['cloudfront.tf'].match(/for_each = var\.public_homepage_html_mode == "enabled" \? \[1\] : \[\]/g).length,
        1,
    )
    assert.equal(
        sources['cloudfront.tf'].match(
            /for_each = contains\(\["guarded", "enabled"\], var\.public_homepage_html_mode\) \? \[1\] : \[\]/g,
        ).length,
        1,
    )
    assert.match(
        sources['cloudfront.tf'],
        /precondition\s*\{\s*condition\s*=\s*var\.public_homepage_html_document == "public-homepage-current\.html" \|\| can\(regex\(/,
    )
})

test('existing SPA/apex bytes and reviewed public homepage template stay pinned', () => {
    for (const [file, hash] of [
        ['public-homepage.js.tftpl', 'af745828c2b06cef792f0ee9eec18c075017223efd66c0a292e3a31a87652140'],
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
    `/${alias}`,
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
        ...invalidAliases,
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
function localDispatch(mode, input, filename = document) {
    const enabled = mode === 'enabled'
    const guarded = ['guarded', 'enabled'].includes(mode)
    const behavior =
        enabled && input.uri === '/'
            ? 'public-root'
            : guarded && input.uri.startsWith('/public-homepage-')
              ? 'reserved-document'
              : input.uri === '/index.html'
                ? 'index'
                : input.uri.startsWith('/images/')
                  ? 'images'
                  : input.uri.startsWith('/cv/')
                    ? 'cv'
                    : 'default'
    const output = ['public-root', 'reserved-document'].includes(behavior)
        ? functionFor(filename)({ request: input })
        : behavior === 'default'
          ? spa.handler({ request: input })
          : input
    return { selectedBehavior: behavior, output }
}

// Evaluate only the reviewed literal expressions, never arbitrary HCL or JavaScript.
// This is a source contract, not a Terraform plan or native edge routing proof.
function literalModeProjection(mode, filename) {
    requireWebsiteCompatibility(sources)
    const allowed = JSON.parse(sources['public-homepage.tf'].match(/contains\((\[[^\]]+\]), var\.public_homepage_html_mode\)/)[1])
    assert.ok(allowed.includes(mode), 'invalid mode')
    assert.ok(filename === '' || filename === alias || /^public-homepage-[a-f0-9]{64}\.html$/.test(filename), 'invalid document')
    const count = sources['cloudfront.tf'].match(
        /resource "aws_cloudfront_function" "public_homepage" \{\s*count\s*=\s*([^\n]+)/,
    )[1]
    assert.equal(count.trim(), 'var.public_homepage_html_mode == "disabled" ? 0 : 1')
    const functions = mode === 'disabled' ? 0 : 1
    assert.ok(!functions || filename !== '', 'prepared function requires document')
    const behaviors = [
        ...sources['cloudfront.tf'].matchAll(
            /dynamic "ordered_cache_behavior" \{\s*for_each = ([^\n]+)\s*content \{\s*path_pattern\s*=\s*"([^"\n]+)"/g,
        ),
    ]
        .filter(([, expression]) => {
            if (expression === 'var.public_homepage_html_mode == "enabled" ? [1] : []') return mode === 'enabled'
            assert.equal(expression, 'contains(["guarded", "enabled"], var.public_homepage_html_mode) ? [1] : []')
            return ['guarded', 'enabled'].includes(mode)
        })
        .map(([, , pattern]) => pattern)
    return { functions, behaviors }
}

for (const [mode, functions, behaviors] of [
    ['disabled', 0, []],
    ['prepare', 1, []],
    ['guarded', 1, ['/public-homepage-*']],
    ['enabled', 1, ['/', '/public-homepage-*']],
]) {
    test(`${mode} has the exact literal optional function/behavior inventory`, () => {
        for (const filename of [document, alias])
            assert.deepEqual(literalModeProjection(mode, filename), { functions, behaviors })
        if (mode === 'disabled') assert.deepEqual(literalModeProjection(mode, ''), { functions, behaviors })
    })
}

test('guarded rejects reserved GET/HEAD before publication while root and private routing stay neutral', () => {
    for (const method of ['GET', 'HEAD']) {
        assert.deepEqual(localDispatch('guarded', request('/', method)), localDispatch('prepare', request('/', method)))
        for (const path of ['/prijava', '/pocetna', '/auth', '/unknown', '/images/synthetic.png', '/cv/synthetic.pdf'])
            assert.deepEqual(localDispatch('guarded', request(path, method)), localDispatch('prepare', request(path, method)))
        for (const filename of [document, alias]) {
            const result = localDispatch('guarded', request(`/${filename}`, method), filename)
            assert.equal(result.selectedBehavior, 'reserved-document')
            assert.equal(result.output.statusCode, 404)
            assert.equal(result.output.headers['cache-control'].value, 'no-store')
            assert.equal('body' in result.output, method === 'GET')
        }
    }
})

test('invalid modes/documents cannot produce a reviewed source inventory', () => {
    for (const mode of ['', 'guard', 'ENABLED', 'preparation', null])
        assert.throws(() => literalModeProjection(mode, document), /invalid mode/)
    for (const mode of ['prepare', 'guarded', 'enabled']) {
        assert.throws(() => literalModeProjection(mode, ''), /requires document/)
        for (const filename of [
            ...invalidAliases,
            'index.html',
            `public-homepage-${'a'.repeat(63)}.html`,
            `public-homepage-${'A'.repeat(64)}.html`,
            '../index.html',
            `${document}?x=1`,
        ])
            assert.throws(() => literalModeProjection(mode, filename), /invalid document/)
    }
})

test('literal root keeps originally selected disabled-cache behavior after URI rewrite', () => {
    const result = localDispatch('enabled', request('/'))
    assert.equal(result.selectedBehavior, 'public-root')
    assert.equal(result.output.uri, `/${document}`)
    assert.equal(localDispatch('enabled', request(`/${document}`)).output.statusCode, 404)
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
                JSON.parse(JSON.stringify(localDispatch('enabled', request(uri, method)))),
                JSON.parse(JSON.stringify(localDispatch('disabled', request(uri, method)))),
            )
    }
    assert.equal(localDispatch('disabled', request(`/${document}`)).selectedBehavior, 'default')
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
        'contains(["disabled", "prepare", "guarded", "enabled"], var.public_homepage_html_mode)',
        'true',
    ],
    [
        'root prematurely enabled in guarded',
        'cloudfront.tf',
        'for_each = var.public_homepage_html_mode == "enabled" ? [1] : []',
        'for_each = contains(["guarded", "enabled"], var.public_homepage_html_mode) ? [1] : []',
    ],
    [
        'reserved guard missing in guarded',
        'cloudfront.tf',
        'for_each = contains(["guarded", "enabled"], var.public_homepage_html_mode) ? [1] : []',
        'for_each = var.public_homepage_html_mode == "enabled" ? [1] : []',
    ],
    [
        'reserved guard associated in prepare',
        'cloudfront.tf',
        'for_each = contains(["guarded", "enabled"], var.public_homepage_html_mode) ? [1] : []',
        'for_each = contains(["prepare", "guarded", "enabled"], var.public_homepage_html_mode) ? [1] : []',
    ],
    [
        'function missing in guarded',
        'cloudfront.tf',
        'var.public_homepage_html_mode == "disabled" ? 0 : 1',
        'contains(["disabled", "guarded"], var.public_homepage_html_mode) ? 0 : 1',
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

test('proposal guard rejects reversed optional behavior ordering', () => {
    const source = sources['cloudfront.tf']
    const first = source.indexOf('  dynamic "ordered_cache_behavior"')
    const second = source.indexOf('  dynamic "ordered_cache_behavior"', first + 1)
    const end = source.indexOf('  ordered_cache_behavior {', second)
    assert.ok(first > 0 && second > first && end > second)
    const reversed = source.slice(0, first) + source.slice(second, end) + source.slice(first, second) + source.slice(end)
    assert.notEqual(reversed, source)
    assert.throws(() => requireWebsiteCompatibility({ ...sources, 'cloudfront.tf': reversed }))
})

for (const method of ['GET', 'HEAD']) {
    test(`${method} exact current alias rewrites only enabled root and preserves request identity`, () => {
        const input = request('/', method)
        input.querystring = { repeat: { value: '%2F', multiValue: [{ value: '%2F' }, { value: '' }] } }
        input.cookies = { synthetic: { value: 'retained' } }
        const before = JSON.stringify(input)
        const result = localDispatch('enabled', input, alias)
        assert.equal(result.selectedBehavior, 'public-root')
        assert.equal(result.output, input)
        assert.equal(result.output.uri, `/${alias}`)
        assert.equal(JSON.stringify({ ...result.output, uri: '/' }), before)
        for (const mode of ['disabled', 'prepare', 'guarded'])
            assert.deepEqual(localDispatch(mode, request('/', method), alias), localDispatch(mode, request('/', method)))
    })
}

for (const [label, file, before, after] of [
    ['alias validation broadened', 'public-homepage.tf', '== "public-homepage-current.html"', '!= ""'],
    ['alias precondition broadened', 'cloudfront.tf', '== "public-homepage-current.html"', '!= ""'],
]) {
    test(`proposal guard rejects ${label}`, () => {
        assert.ok(sources[file].includes(before))
        assert.throws(() => requireWebsiteCompatibility({ ...sources, [file]: sources[file].replace(before, after) }))
    })
}

// A deliberately bounded source contract, not an IAM evaluator or deployed-policy proof.
const compactIam = (source) => source.replace(/#.*$/gm, '').replace(/\s+/g, '')
const readIam = readFileSync(join(root, 'github-oidc.tf'), 'utf8')
function homepageReadStatements(source, mode) {
    assert.ok(['disabled', 'prepare', 'guarded', 'enabled'].includes(mode))
    const blocks = [...source.matchAll(/ {2}dynamic "statement" \{\n[\s\S]*?\n {2}\}\n/g)].map((match) => match[0])
    assert.equal(blocks.length, 2, 'Exactly two conditional homepage read statements are reviewed')
    const deployPolicy = source.match(/^data "aws_iam_policy_document" "github_frontend_deploy" \{\n[\s\S]*?^\}/m)?.[0]
    assert.ok(deployPolicy, 'Frontend deployment policy must exist')
    assert.ok(
        blocks.every((block) => deployPolicy.includes(block)),
        'Both reads belong only to the frontend deployment policy',
    )
    const reads = [
        ['cloudfront:GetDistribution', 'arn:aws:cloudfront::672791741750:distribution/E3QIPLNGFSS6DH'],
        ['cloudfront:GetFunction', 'arn:aws:cloudfront::672791741750:function/studup-public-homepage'],
    ]
    for (const [index, [action, resource]] of reads.entries()) {
        assert.equal(
            compactIam(blocks[index]),
            compactIam(`dynamic "statement" {
                for_each = contains(["guarded", "enabled"], var.public_homepage_html_mode) ? [1] : []
                content {
                    effect = "Allow"
                    actions = ["${action}"]
                    resources = ["${resource}"]
                }
            }`),
            'Homepage reads must preserve exact modes, singleton action and fixed resource',
        )
    }
    let unchanged = source
    for (const block of blocks) unchanged = unchanged.replace(block, '')
    assert.equal(
        createHash('sha256').update(compactIam(unchanged)).digest('hex'),
        '9e383c55cadd9831dd5887d55d3292a314bdccb225dbf0da7f71dae8a9204486',
        'Existing role trust, bucket permissions and invalidation statement must stay unchanged',
    )
    return ['guarded', 'enabled'].includes(mode) ? reads.map(([action, resource]) => ({ action, resource })) : []
}
for (const mode of ['disabled', 'prepare', 'guarded', 'enabled']) {
    test(`homepage publisher CloudFront reads are scoped and mode-gated: ${mode}`, () => {
        const projected = homepageReadStatements(readIam, mode)
        assert.equal(projected.length, ['guarded', 'enabled'].includes(mode) ? 2 : 0)
        assert.deepEqual(
            projected.map((entry) => entry.action),
            projected.length ? ['cloudfront:GetDistribution', 'cloudfront:GetFunction'] : [],
        )
    })
}
for (const [name, before, after] of [
    ['prepare grant', '["guarded", "enabled"]', '["prepare", "guarded", "enabled"]'],
    ['disabled grant', '["guarded", "enabled"]', '["disabled", "guarded", "enabled"]'],
    ['unconditional grant', 'contains(["guarded", "enabled"], var.public_homepage_html_mode) ? [1] : []', '[1]'],
    ['inverted grant', '? [1] : []', '? [] : [1]'],
    ['distribution wildcard', 'distribution/E3QIPLNGFSS6DH"]\n    }', 'distribution/*"]\n    }'],
    ['foreign account', 'arn:aws:cloudfront::672791741750:distribution/', 'arn:aws:cloudfront::123456789012:distribution/'],
    ['foreign distribution', 'distribution/E3QIPLNGFSS6DH"]\n    }', 'distribution/EFOREIGN"]\n    }'],
    ['function wildcard', 'function/studup-public-homepage', 'function/*'],
    ['foreign function', 'function/studup-public-homepage', 'function/studup-spa-routing'],
    ['function write', '["cloudfront:GetFunction"]', '["cloudfront:UpdateFunction"]'],
    ['extra read', '["cloudfront:GetFunction"]', '["cloudfront:GetFunction", "cloudfront:ListFunctions"]'],
    ['distribution write', '["cloudfront:GetDistribution"]', '["cloudfront:UpdateDistribution"]'],
    ['unrelated S3 widening', '"s3:GetObject",', '"s3:*",'],
]) {
    test(`homepage publisher read contract rejects ${name}`, () => {
        const mutant = readIam.replace(before, after)
        assert.notEqual(mutant, readIam, 'Mutation must actually change source')
        assert.throws(() => homepageReadStatements(mutant, 'guarded'))
    })
}

test('homepage read statements cannot be moved outside the frontend deployment policy', () => {
    const block = readIam.match(/ {2}dynamic "statement" \{\n[\s\S]*?\n {2}\}\n/)[0]
    assert.throws(() => homepageReadStatements(`${readIam.replace(block, '')}\n${block}`, 'guarded'))
})
