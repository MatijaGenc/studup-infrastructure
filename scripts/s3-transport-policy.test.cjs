const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const test = require('node:test')
const { requirePrivateCvPolicy, requireTransportDeny, resourceBlock } = require('./s3-policy-guards.cjs')

const source = readFileSync(join(__dirname, '..', 's3.tf'), 'utf8')

function checkPolicies(text) {
    const profile = resourceBlock(text, 'aws_s3_bucket_policy', 'profile_images_cloudfront')
    requireTransportDeny(profile, 'profile_images')
    const oai = profile.slice(
        profile.indexOf('Sid    = "AllowCloudFrontOAI"'),
        profile.indexOf('Sid       = "DenyInsecureTransport"'),
    )
    assert.match(oai, /Effect\s*=\s*"Allow"/)
    assert.match(oai, /AWS\s*=\s*aws_cloudfront_origin_access_identity\.profile_images\.iam_arn/)
    assert.match(oai, /Action\s*=\s*"s3:GetObject"/)
    assert.match(oai, /Resource\s*=\s*"\$\{aws_s3_bucket\.profile_images\.arn\}\/\*"/)
    assert.deepEqual(
        [...profile.matchAll(/Effect\s*=\s*"([^"]+)"/g)].map((match) => match[1]),
        ['Allow', 'Deny'],
    )
    requirePrivateCvPolicy(resourceBlock(text, 'aws_s3_bucket_policy', 'cv_files_https'))
    for (const match of text.matchAll(/resource "aws_s3_bucket_policy" "([^"]+)"/g)) {
        const block = resourceBlock(text, 'aws_s3_bucket_policy', match[1])
        if (/aws_s3_bucket\.(?:website|root_redirect)\b/.test(block)) assert.doesNotMatch(block, /aws:SecureTransport/)
    }
}

test('REST buckets deny insecure non-service requests while OAI access and website origins remain unchanged', () => {
    checkPolicies(source)
})

for (const [label, before, after] of [
    ['missing TLS deny', '"DenyInsecureTransport"', '"RemovedDeny"'],
    ['missing bucket ARN', '          aws_s3_bucket.profile_images.arn,\n', ''],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: Terraform expression is intentionally literal.
    ['missing object ARN', '          "${aws_s3_bucket.profile_images.arn}/*",\n', ''],
    ['inverted transport condition', '"aws:SecureTransport"       = "false"', '"aws:SecureTransport"       = "true"'],
    ['missing service exception', '"aws:PrincipalIsAWSService" = "false"', '"aws:OtherKey" = "false"'],
    [
        'CV access grant',
        resourceBlock(source, 'aws_s3_bucket_policy', 'cv_files_https'),
        resourceBlock(source, 'aws_s3_bucket_policy', 'cv_files_https').replace('Effect    = "Deny"', 'Effect    = "Allow"'),
    ],
    [
        'website blanket deny',
        resourceBlock(source, 'aws_s3_bucket_policy', 'root_redirect_public_read'),
        resourceBlock(source, 'aws_s3_bucket_policy', 'root_redirect_public_read')
            .replace('Effect    = "Allow"', 'Effect    = "Deny"')
            .replace(
                'Action    = "s3:GetObject"',
                'Action    = "s3:*"\n        Condition = { Bool = { "aws:SecureTransport" = "false" } }',
            ),
    ],
]) {
    test(`transport guard rejects ${label}`, () => {
        assert.ok(source.includes(before), 'mutation must modify source')
        assert.throws(() => checkPolicies(source.replace(before, after)))
    })
}

for (const bucket of ['profile_images', 'cv_files']) {
    const name = bucket === 'profile_images' ? 'profile_images_cloudfront' : 'cv_files_https'
    const statement = requireTransportDeny(resourceBlock(source, 'aws_s3_bucket_policy', name), bucket)
    const expectedTls = statement.match(/"aws:SecureTransport"\s*=\s*"(false|true)"/)[1]
    const expectedService = statement.match(/"aws:PrincipalIsAWSService"\s*=\s*"(false|true)"/)[1]
    for (const secure of [false, true]) {
        for (const service of [false, true]) {
            test(`${bucket}: secure=${secure}, service=${service} only determines explicit deny, never grants access`, () => {
                const result =
                    String(secure) === expectedTls && String(service) === expectedService ? 'explicit-deny' : 'no-grant'
                assert.equal(result, !secure && !service ? 'explicit-deny' : 'no-grant')
            })
        }
    }
}
