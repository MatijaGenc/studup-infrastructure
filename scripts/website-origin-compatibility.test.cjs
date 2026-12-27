const assert = require('node:assert/strict')
const { readFileSync, readdirSync } = require('node:fs')
const { join } = require('node:path')
const test = require('node:test')
const { requireWebsiteCompatibility } = require('./website-origin-compatibility.cjs')

const root = join(__dirname, '..')
const sources = Object.fromEntries(
    readdirSync(root)
        .filter((name) => name.endsWith('.tf') || name.endsWith('.tf.json'))
        .map((name) => [name, readFileSync(join(root, name), 'utf8')]),
)

test('reviewed REST/OAC migration retains routing and rollback dependencies', () => {
    requireWebsiteCompatibility(sources)
})

test('comments and harmless whitespace do not change the compatibility contract', () => {
    requireWebsiteCompatibility(
        Object.fromEntries(
            Object.entries(sources).map(([name, text]) => [
                name,
                `# review comment\n${text.replaceAll(' = ', '  =  ')}\n/* harmless comment */\n`,
            ]),
        ),
    )
})

const mutations = [
    [
        'changed image origin',
        'cloudfront.tf',
        'domain_name = aws_s3_bucket.profile_images.bucket_regional_domain_name',
        'domain_name = aws_s3_bucket.website.bucket_regional_domain_name',
    ],
    ['missing policy import', 's3.tf', 'to = aws_s3_bucket_policy.website_cloudfront', 'to = aws_s3_bucket_policy.other'],
    ['wrong import bucket', 's3.tf', 'id = "studup-website"', 'id = "other"'],
    [
        'restored public website grant',
        's3.tf',
        '        Sid    = "AllowCloudFrontOAC"',
        '        Sid = "Statement1"\n Effect = "Allow"\n Principal = "*"\n Action = "s3:GetObject"\n Resource = "arn:aws:s3:::studup-website/*"\n },\n {\n        Sid    = "AllowCloudFrontOAC"',
    ],
    ['missing order between policy and public block', 's3.tf', '  depends_on = [aws_s3_bucket_policy.website_cloudfront]\n', ''],
    ['widened OAC source', 's3.tf', '"AWS:SourceArn" = aws_cloudfront_distribution.studup.arn', '"AWS:SourceArn" = "*"'],
    ['changed OAC principal', 's3.tf', 'Service = "cloudfront.amazonaws.com"', 'Service = "s3.amazonaws.com"'],
    [
        'wrong signing protocol',
        'cloudfront.tf',
        'signing_protocol                  = "sigv4"',
        'signing_protocol                  = "other"',
    ],
    [
        'missing root redirect association',
        'cloudfront.tf',
        'function_arn = aws_cloudfront_function.root_redirect.arn',
        '# function_arn = aws_cloudfront_function.root_redirect.arn',
    ],
    ['missing REST default index', 'cloudfront.tf', '? "" : "index.html"', '? "" : "other.html"'],
    ['default index hides the homepage behavior', 'cloudfront.tf', '? "" : "index.html"', '? "index.html" : "index.html"'],

    [
        'unsigned OAC requests',
        'cloudfront.tf',
        'signing_behavior                  = "always"',
        'signing_behavior                  = "never"',
    ],
    [
        'website endpoint regression',
        'cloudfront.tf',
        'domain_name              = aws_s3_bucket.website.bucket_regional_domain_name',
        'domain_name              = aws_s3_bucket_website_configuration.website.website_endpoint',
    ],
    ['missing root index', 's3.tf', 'suffix = "index.html"', '# suffix = "index.html"'],
    ['changed website error handling', 's3.tf', 'key = "index.html"', 'key = "error.html"'],
    [
        'commented SPA association',
        'cloudfront.tf',
        'function_arn = aws_cloudfront_function.spa_routing.arn',
        '// function_arn = aws_cloudfront_function.spa_routing.arn',
    ],
    ['changed canonical destination', 's3.tf', 'host_name = "www.studup.net"', 'host_name = "other.example"'],
    ['reopened website access', 's3.tf', 'restrict_public_buckets = true', 'restrict_public_buckets = false'],
    ['reopened website policy', 's3.tf', 'block_public_policy     = true', 'block_public_policy     = false'],
    ['missing image behavior', 'cloudfront.tf', 'path_pattern           = "images/*"', 'path_pattern           = "other/*"'],
    [
        'CV origin redirected to website',
        'cloudfront.tf',
        'target_origin_id       = "stud-up-cv-files"',
        'target_origin_id       = aws_s3_bucket_website_configuration.website.website_endpoint',
    ],
    [
        'new global error fallback',
        'cloudfront.tf',
        'aliases             = ["www.studup.net"]',
        'aliases             = ["www.studup.net"]\n custom_error_response { error_code = 403 response_code = 200 response_page_path = "/index.html" }',
    ],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: Terraform expression is literal.
    ['wildcard REST policy resource', 's3.tf', '"${aws_s3_bucket.profile_images.arn}/*"', '"*"'],
    ['changed root redirect transport', 's3.tf', 'protocol  = "https"', 'protocol  = "http"'],
]
for (const [label, file, before, after] of mutations) {
    test(`compatibility gate rejects ${label}`, () => {
        assert.ok(sources[file].includes(before), 'mutation must modify source')
        assert.throws(
            () => requireWebsiteCompatibility({ ...sources, [file]: sources[file].replace(before, after) }),
            /website compatibility/,
        )
    })
}

test('new policy in another Terraform file cannot bypass the website exclusion', () => {
    assert.throws(
        () =>
            requireWebsiteCompatibility({
                ...sources,
                'extra.tf': 'resource "aws_s3_bucket_policy" "blanket" { bucket = "studup-website" policy = file("deny.json") }',
            }),
        /policy inventory changed/,
    )
})

test('moved and duplicate protected resources require review', () => {
    const moved = { ...sources, 'moved.tf': sources['s3.tf'] }
    delete moved['s3.tf']
    assert.throws(() => requireWebsiteCompatibility(moved), /moved/)
    assert.throws(() => requireWebsiteCompatibility({ ...sources, 'duplicate.tf': sources['s3.tf'] }), /duplicate/)
})

test('unrelated cache tuning and attribute order do not require migration', () => {
    const original = sources['cloudfront.tf']
    const tuned = original.replace('default_ttl = 86400', 'default_ttl = 43200')
    assert.notEqual(tuned, original, 'cache tuning control must modify source')
    const reordered = tuned.replace(
        '    domain_name              = aws_s3_bucket.website.bucket_regional_domain_name\n    origin_id                = aws_s3_bucket.website.bucket_regional_domain_name',
        '    origin_id = aws_s3_bucket.website.bucket_regional_domain_name\n    domain_name = aws_s3_bucket.website.bucket_regional_domain_name',
    )
    assert.notEqual(reordered, tuned, 'attribute ordering control must modify source')
    requireWebsiteCompatibility({ ...sources, 'cloudfront.tf': reordered })
})

test('dynamic protected source shapes require explicit review', () => {
    assert.throws(
        () =>
            requireWebsiteCompatibility({
                ...sources,
                'cloudfront.tf': sources['cloudfront.tf'].replace(
                    'aliases             = ["www.studup.net"]',
                    'aliases             = ["www.studup.net"]\n dynamic "custom_error_response" { for_each = [] content {} }',
                ),
            }),
        /website compatibility/,
    )
})

test('new module, Terraform JSON and conditional protected resources require review', () => {
    assert.throws(
        () => requireWebsiteCompatibility({ ...sources, 'extra.tf': 'module "policies" { source = "./policy" }' }),
        /website compatibility/,
    )
    assert.throws(() => requireWebsiteCompatibility({ ...sources, 'extra.tf.json': '{}' }), /website compatibility/)
    assert.throws(
        () =>
            requireWebsiteCompatibility({
                ...sources,
                's3.tf': sources['s3.tf'].replace(
                    'resource "aws_s3_bucket_website_configuration" "website" {',
                    'resource "aws_s3_bucket_website_configuration" "website" { count = 0',
                ),
            }),
        /website compatibility/,
    )
})

const reviewRegressions = [
    [
        'shadowing behavior',
        'cloudfront.tf',
        '  ordered_cache_behavior {',
        '  ordered_cache_behavior { path_pattern = "*" target_origin_id = "stud-up-cv-files" }\n  ordered_cache_behavior {',
    ],
    [
        'ordered behavior precedence',
        'cloudfront.tf',
        'path_pattern               = "index.html"',
        'path_pattern               = "cv/*"',
    ],
    [
        'root ordered behavior',
        'cloudfront.tf',
        '  aliases = ["studup.net"]',
        '  aliases = ["studup.net"]\n ordered_cache_behavior { path_pattern = "*" target_origin_id = "studup-root-redirect" }',
    ],
    ['disabled distribution', 'cloudfront.tf', 'enabled         = true', 'enabled         = false'],
    ['website physical bucket rename', 's3.tf', 'bucket = "studup-website"', 'bucket = "replacement"'],
    ['root physical bucket rename', 's3.tf', 'bucket = "studup-root-redirect"', 'bucket = "replacement"'],
    [
        'protected lifecycle ignore',
        's3.tf',
        'resource "aws_s3_bucket_website_configuration" "website" {',
        'resource "aws_s3_bucket_website_configuration" "website" { lifecycle { ignore_changes = all }',
    ],
    [
        'expanded distribution ignore',
        'cloudfront.tf',
        '      default_cache_behavior[0].default_ttl,',
        '      origin, default_cache_behavior[0].default_ttl,',
    ],
    ['external Statement concatenation', 's3.tf', 'Statement = [', 'Statement = concat(local.additional_statements, ['],
]
for (const [label, file, before, after] of reviewRegressions) {
    test(`compatibility gate rejects ${label}`, () => {
        assert.ok(sources[file].includes(before), 'regression mutation must modify source')
        let changed = sources[file].replace(before, after)
        if (label === 'external Statement concatenation') changed = changed.replace('    ]\n  })', '    ])\n  })')
        assert.throws(() => requireWebsiteCompatibility({ ...sources, [file]: changed }), /website compatibility/)
    })
}

test('CV policy cannot append external statements through concat', () => {
    const marker = 'resource "aws_s3_bucket_policy" "cv_files_https"'
    const start = sources['s3.tf'].indexOf(marker)
    assert.ok(start >= 0)
    const prefix = sources['s3.tf'].slice(0, start)
    const original = sources['s3.tf'].slice(start)
    const changed = original
        .replace('Statement = [', 'Statement = concat(local.additional_statements, [')
        .replace('    ]\n  })', '    ])\n  })')
    assert.notEqual(changed, original, 'CV concat mutation must modify source')
    assert.throws(() => requireWebsiteCompatibility({ ...sources, 's3.tf': prefix + changed }), /literal Statement list/)
})

for (const [policyName, bucket] of [
    ['cv_files_https', 'cv_files'],
    ['profile_images_cloudfront', 'profile_images'],
]) {
    test(`${bucket} deny cannot index the Resource array and drop object coverage`, () => {
        const start = sources['s3.tf'].indexOf(`resource "aws_s3_bucket_policy" "${policyName}"`)
        assert.ok(start >= 0)
        const prefix = sources['s3.tf'].slice(0, start)
        const original = sources['s3.tf'].slice(start)
        const resource = `          "\${aws_s3_bucket.${bucket}.arn}/*",\n        ]`
        assert.ok(original.includes(resource), 'indexing regression must modify the deny resource array')
        const changed = original.replace(resource, `${resource}[0]`)
        assert.throws(() => requireWebsiteCompatibility({ ...sources, 's3.tf': prefix + changed }), /Resource/)
    })
}

for (const bucket of ['website', 'root_redirect']) {
    const anchor = `domain_name              = aws_s3_bucket.${bucket}.bucket_regional_domain_name`
    for (const [label, config] of [
        ['empty S3 identity', 's3_origin_config { origin_access_identity = "" }'],
        ['nonempty S3 identity', 's3_origin_config { origin_access_identity = "origin-access-identity/cloudfront/OTHER" }'],
        [
            'custom origin',
            'custom_origin_config { http_port = 80 https_port = 443 origin_protocol_policy = "https-only" origin_ssl_protocols = ["TLSv1.2"] }',
        ],
        ['VPC origin', 'vpc_origin_config { vpc_origin_id = "vo_other" }'],
    ]) {
        test(`compatibility gate rejects ${label} on ${bucket} OAC origin`, () => {
            assert.ok(sources['cloudfront.tf'].includes(anchor), 'mutation must modify source')
            const changed = sources['cloudfront.tf'].replace(anchor, `${anchor}\n    ${config}`)
            assert.throws(() => requireWebsiteCompatibility({ ...sources, 'cloudfront.tf': changed }), /OAC-only REST origin/)
        })
    }
}

for (const bucket of ['profile_images', 'cv_files']) {
    const identity = `origin_access_identity = aws_cloudfront_origin_access_identity.${bucket}.cloudfront_access_identity_path`
    for (const [label, replacement] of [
        ['missing', ''],
        ['empty', 'origin_access_identity = ""'],
        ['changed', 'origin_access_identity = "origin-access-identity/cloudfront/OTHER"'],
    ]) {
        test(`compatibility gate rejects ${label} private ${bucket} OAI identity`, () => {
            assert.ok(sources['cloudfront.tf'].includes(identity), 'mutation must modify source')
            const changed = sources['cloudfront.tf'].replace(identity, replacement)
            assert.throws(() => requireWebsiteCompatibility({ ...sources, 'cloudfront.tf': changed }), /website compatibility/)
        })
    }
}
