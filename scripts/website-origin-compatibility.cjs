const assert = require('node:assert/strict')
const { requireTransportDeny, requirePrivateCvPolicy } = require('./s3-policy-guards.cjs')

// A narrow contract for the currently reviewed literal HCL shapes, not a general
// Terraform parser or proof of live state. Unknown protected shapes need review.
function tokens(source) {
    const result = []
    const lex = /\s+|#[^\n]*|\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|[A-Za-z_][A-Za-z_0-9-]*|[^\s]/gy
    let offset = 0
    while (offset < source.length) {
        lex.lastIndex = offset
        const match = lex.exec(source)
        assert.ok(match, 'website compatibility: unsupported token')
        offset = lex.lastIndex
        if (!/^(?:\s|#|\/\/|\/\*)/.test(match[0])) result.push(match[0])
    }
    assert.ok(
        !result.some((item, index) => item === '<' && result[index + 1] === '<'),
        'website compatibility: heredoc requires review',
    )
    return result
}

function endBlock(items, open) {
    let depth = 0
    for (let index = open; index < items.length; index += 1) {
        if (items[index] === '{') depth += 1
        if (items[index] === '}' && --depth === 0) return index + 1
    }
    assert.fail('website compatibility: unterminated block')
}

function body(items) {
    const attrs = new Map()
    const blocks = new Map()
    for (let index = 0; index < items.length; ) {
        const key = items[index++]
        assert.match(key, /^[A-Za-z_][A-Za-z_0-9-]*$/, 'website compatibility: unsupported body')
        assert.notEqual(key, 'dynamic', 'website compatibility: dynamic blocks require review')
        if (items[index] === '{') {
            const end = endBlock(items, index)
            blocks.set(key, [...(blocks.get(key) || []), items.slice(index + 1, end - 1)])
            index = end
        } else {
            assert.equal(items[index++], '=', 'website compatibility: unsupported assignment')
            const start = index
            let depth = 0
            while (index < items.length) {
                if (
                    depth === 0 &&
                    index > start &&
                    /^[A-Za-z_][A-Za-z_0-9-]*$/.test(items[index]) &&
                    (items[index + 1] === '{' || (items[index + 1] === '=' && items[index + 2] !== '='))
                )
                    break
                if (['{', '[', '('].includes(items[index])) depth += 1
                if (['}', ']', ')'].includes(items[index])) depth -= 1
                assert.ok(depth >= 0, 'website compatibility: unsupported expression')
                index += 1
            }
            assert.equal(depth, 0, 'website compatibility: unbalanced expression')
            assert.ok(!attrs.has(key), 'website compatibility: duplicate assignment')
            attrs.set(key, items.slice(start, index))
        }
    }
    return { attrs, blocks }
}

function homepageBehavior(pattern) {
    return tokens(`dynamic "ordered_cache_behavior" {
      for_each = ${pattern === '/' ? 'var.public_homepage_html_mode == "enabled"' : 'contains(["guarded", "enabled"], var.public_homepage_html_mode)'} ? [1] : []
      content {
        path_pattern = "${pattern}"
        target_origin_id = aws_s3_bucket.website.bucket_regional_domain_name
        viewer_protocol_policy = "redirect-to-https"
        allowed_methods = ["GET", "HEAD"]
        cached_methods = ["GET", "HEAD"]
        compress = true
        cache_policy_id = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
        response_headers_policy_id = aws_cloudfront_response_headers_policy.csp.id
        function_association {
          event_type = "viewer-request"
          function_arn = aws_cloudfront_function.public_homepage[0].arn
        }
      }
    }`)
}

// Only these two exact default-disabled blocks are reviewed. Every other dynamic
// shape still fails closed, including dynamic blocks nested in their content.
function withoutHomepageBehaviors(items) {
    const result = []
    const patterns = ['/', '/public-homepage-*']
    let seen = 0
    for (let index = 0; index < items.length; ) {
        if (items[index] !== 'dynamic') {
            result.push(items[index++])
            continue
        }
        assert.equal(items[index + 1], '"ordered_cache_behavior"', 'website compatibility: unreviewed dynamic block')
        assert.equal(items[index + 2], '{', 'website compatibility: unsupported dynamic block')
        const end = endBlock(items, index + 2)
        assert.ok(seen < 2, 'website compatibility: duplicate optional homepage behavior')
        assert.deepEqual(
            items.slice(index, end),
            homepageBehavior(patterns[seen++]),
            'website compatibility: homepage proposal requires review',
        )
        index = end
    }
    assert.equal(seen, 2, 'website compatibility: both optional homepage behaviors required')
    // Outside enabled mode the reviewed condition is exactly the original index.
    const start = result.indexOf('default_root_object') + 2
    const condition = tokens('var.public_homepage_html_mode == "enabled" ? "" : "index.html"')
    assert.deepEqual(
        result.slice(start, start + condition.length),
        condition,
        'website compatibility: default root object requires review',
    )
    result.splice(start, condition.length, '"index.html"')
    return result
}

function disabledHomepageCloudfrontTokens(source) {
    const input = tokens(source)
    const result = []
    for (let index = 0; index < input.length; ) {
        if (input[index] !== 'resource') {
            result.push(input[index++])
            continue
        }
        const end = endBlock(input, index + 3)
        if (input[index + 1] === '"aws_cloudfront_function"' && input[index + 2] === '"public_homepage"') {
            index = end
            continue
        }
        if (input[index + 1] === '"aws_cloudfront_distribution"' && input[index + 2] === '"studup"') {
            result.push(...input.slice(index, index + 4), ...withoutHomepageBehaviors(input.slice(index + 4, end - 1)), '}')
        } else result.push(...input.slice(index, end))
        index = end
    }
    return result
}

function requireWebsiteCompatibility(sources) {
    const found = new Map()
    const imports = []
    for (const [file, source] of Object.entries(sources)) {
        assert.ok(!file.endsWith('.tf.json'), 'website compatibility: Terraform JSON requires review')
        const items = tokens(source)
        for (let index = 0; index < items.length; index += 1) {
            assert.ok(
                !(items[index] === 'module' && items[index + 2] === '{'),
                'website compatibility: module inventory requires review',
            )
            if (items[index] === 'import' && items[index + 1] === '{') {
                const end = endBlock(items, index + 1)
                imports.push({ file, node: body(items.slice(index + 2, end - 1)) })
                index = end - 1
                continue
            }
            if (items[index] !== 'resource') continue
            assert.equal(items[index + 3], '{', 'website compatibility: unsupported resource')
            const key = `${JSON.parse(items[index + 1])}.${JSON.parse(items[index + 2])}`
            const end = endBlock(items, index + 3)
            assert.ok(!found.has(key), 'website compatibility: duplicate resource')
            found.set(key, { file, items: items.slice(index + 4, end - 1) })
            index = end - 1
        }
    }
    const get = (type, name) => {
        const resource = found.get(`${type}.${name}`)
        assert.ok(resource, `website compatibility: missing ${type}.${name}`)
        assert.equal(
            resource.file,
            type.startsWith('aws_cloudfront') ? 'cloudfront.tf' : 's3.tf',
            'website compatibility: moved resource requires review',
        )
        const items =
            type === 'aws_cloudfront_distribution' && name === 'studup'
                ? withoutHomepageBehaviors(resource.items)
                : resource.items
        assert.ok(!items.includes('dynamic'), 'website compatibility: dynamic protected source requires review')
        const node = body(items)
        assert.ok(
            !node.attrs.has('count') && !node.attrs.has('for_each'),
            'website compatibility: conditional protected resources require review',
        )
        for (const lifecycle of node.blocks.get('lifecycle') || []) {
            const ignores = body(lifecycle).attrs.get('ignore_changes')
            if (!ignores) continue
            const allowed = tokens(
                '[ default_cache_behavior[0].default_ttl, default_cache_behavior[0].max_ttl, default_cache_behavior[0].min_ttl, ]',
            )
            assert.ok(
                type === 'aws_cloudfront_distribution' && name === 'studup',
                'website compatibility: protected ignore_changes requires review',
            )
            assert.deepEqual(ignores, allowed, 'website compatibility: only existing cache TTL ignores are reviewed')
        }
        return node
    }
    const attr = (node, key, expected) =>
        assert.deepEqual(node.attrs.get(key), tokens(expected), `website compatibility: ${key} requires reviewed migration`)
    const one = (node, key) => {
        assert.equal(node.blocks.get(key)?.length, 1, `website compatibility: exactly one ${key} required`)
        return body(node.blocks.get(key)[0])
    }
    const inventory = (type, names) =>
        assert.deepEqual(
            [...found.keys()].filter((key) => key.startsWith(`${type}.`)).sort(),
            names.map((name) => `${type}.${name}`).sort(),
            `website compatibility: ${type} inventory changed`,
        )
    inventory('aws_s3_bucket_policy', [
        'account_activity',
        'cv_files_https',
        'profile_images_cloudfront',
        'root_redirect_public_read',
        'website_cloudfront',
    ])
    inventory('aws_s3_bucket_website_configuration', ['website', 'root_redirect'])
    inventory('aws_s3_bucket_public_access_block', ['website', 'root_redirect', 'profile_images', 'cv_files', 'account_activity'])
    inventory('aws_cloudfront_distribution', ['studup', 'root_redirect'])
    inventory('aws_cloudfront_origin_access_control', ['website'])
    inventory('aws_cloudfront_function', ['spa_routing', 'root_redirect', 'public_homepage'])
    const optionalFunction = found.get('aws_cloudfront_function.public_homepage')
    assert.equal(optionalFunction.file, 'cloudfront.tf', 'website compatibility: moved homepage function')
    const homepageFunction = body(optionalFunction.items)
    assert.deepEqual([...homepageFunction.attrs.keys()].sort(), [
        'code',
        'comment',
        'count',
        'name',
        'provider',
        'publish',
        'runtime',
    ])
    attr(homepageFunction, 'count', 'var.public_homepage_html_mode == "disabled" ? 0 : 1')
    attr(homepageFunction, 'provider', 'aws.us-east-1')
    attr(homepageFunction, 'name', '"studup-public-homepage"')
    attr(homepageFunction, 'runtime', '"cloudfront-js-2.0"')
    attr(homepageFunction, 'publish', 'true')
    attr(
        homepageFunction,
        'code',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: Match the literal Terraform path expression.
        'templatefile("${path.module}/cloudfront-functions/public-homepage.js.tftpl", { public_homepage_document = var.public_homepage_html_document })',
    )
    assert.deepEqual([...homepageFunction.blocks.keys()], ['lifecycle'])
    const homepageLifecycle = one(homepageFunction, 'lifecycle')
    assert.equal(homepageLifecycle.attrs.size, 0, 'website compatibility: homepage lifecycle overrides require review')
    assert.deepEqual([...homepageLifecycle.blocks.keys()], ['precondition'])
    const precondition = one(homepageLifecycle, 'precondition')
    assert.deepEqual([...precondition.attrs.keys()].sort(), ['condition', 'error_message'])
    assert.equal(precondition.blocks.size, 0)
    attr(
        precondition,
        'condition',
        'var.public_homepage_html_document == "public-homepage-current.html" || can(regex("^public-homepage-[a-f0-9]{64}\\\\.html$", var.public_homepage_html_document))',
    )
    const variableItems = tokens(sources['public-homepage.tf'] || '')
    const variables = new Map()
    for (let index = 0; index < variableItems.length; ) {
        assert.equal(variableItems[index], 'variable', 'website compatibility: literal homepage variables required')
        const name = JSON.parse(variableItems[index + 1])
        assert.ok(!variables.has(name), 'website compatibility: duplicate homepage variable')
        assert.equal(variableItems[index + 2], '{')
        const end = endBlock(variableItems, index + 2)
        variables.set(name, body(variableItems.slice(index + 3, end - 1)))
        index = end
    }
    assert.deepEqual([...variables.keys()].sort(), ['public_homepage_html_document', 'public_homepage_html_mode'])
    const mode = variables.get('public_homepage_html_mode')
    assert.deepEqual([...mode.attrs.keys()].sort(), ['default', 'description', 'type'])
    assert.deepEqual([...mode.blocks.keys()], ['validation'])
    attr(mode, 'type', 'string')
    attr(mode, 'default', '"disabled"')
    attr(
        one(mode, 'validation'),
        'condition',
        'contains(["disabled", "prepare", "guarded", "enabled"], var.public_homepage_html_mode)',
    )
    const document = variables.get('public_homepage_html_document')
    assert.deepEqual([...document.attrs.keys()].sort(), ['default', 'description', 'type'])
    assert.deepEqual([...document.blocks.keys()], ['validation'])
    attr(document, 'type', 'string')
    attr(document, 'default', '""')
    attr(
        one(document, 'validation'),
        'condition',
        'var.public_homepage_html_document == "" || var.public_homepage_html_document == "public-homepage-current.html" || can(regex("^public-homepage-[a-f0-9]{64}\\\\.html$", var.public_homepage_html_document))',
    )
    const oac = get('aws_cloudfront_origin_access_control', 'website')
    attr(oac, 'origin_access_control_origin_type', '"s3"')
    attr(oac, 'signing_behavior', '"always"')
    attr(oac, 'signing_protocol', '"sigv4"')
    const policyImports = imports.filter(
        ({ node }) => node.attrs.get('to')?.join('') === 'aws_s3_bucket_policy.website_cloudfront',
    )
    assert.equal(policyImports.length, 1, 'website compatibility: existing website policy import required')
    assert.equal(policyImports[0].file, 's3.tf', 'website compatibility: moved import requires review')
    assert.deepEqual(
        [...policyImports[0].node.attrs.keys()].sort(),
        ['id', 'to'],
        'website compatibility: literal import required',
    )
    attr(policyImports[0].node, 'id', '"studup-website"')
    for (const name of ['spa_routing', 'root_redirect']) {
        const fn = get('aws_cloudfront_function', name)
        attr(fn, 'provider', 'aws.us-east-1')
        attr(fn, 'runtime', '"cloudfront-js-2.0"')
        attr(fn, 'publish', 'true')
        attr(fn, 'code', `file("\${path.module}/cloudfront-functions/${name.replaceAll('_', '-')}.js")`)
    }
    const endpoint = (name) => `aws_s3_bucket.${name}.bucket_regional_domain_name`
    for (const [name, distributionName, originId] of [
        ['website', 'studup', endpoint('website')],
        ['root_redirect', 'root_redirect', '"studup-root-redirect"'],
    ]) {
        attr(get('aws_s3_bucket', name), 'bucket', JSON.stringify(name === 'website' ? 'studup-website' : 'studup-root-redirect'))
        const website = get('aws_s3_bucket_website_configuration', name)
        attr(website, 'bucket', `aws_s3_bucket.${name}.id`)
        if (name === 'website') {
            attr(one(website, 'index_document'), 'suffix', '"index.html"')
            attr(one(website, 'error_document'), 'key', '"index.html"')
        } else {
            const redirect = one(website, 'redirect_all_requests_to')
            attr(redirect, 'host_name', '"www.studup.net"')
            attr(redirect, 'protocol', '"https"')
        }
        const access = get('aws_s3_bucket_public_access_block', name)
        attr(access, 'bucket', `aws_s3_bucket.${name}.id`)
        for (const flag of ['block_public_policy', 'restrict_public_buckets'])
            attr(access, flag, name === 'website' ? 'true' : 'false')
        for (const flag of ['block_public_acls', 'ignore_public_acls']) attr(access, flag, 'true')
        // The public grant must be gone before S3 starts refusing public policies.
        if (name === 'website') attr(access, 'depends_on', '[aws_s3_bucket_policy.website_cloudfront]')
        const distribution = get('aws_cloudfront_distribution', distributionName)
        attr(distribution, 'enabled', 'true')
        assert.ok(!distribution.attrs.has('depends_on'), 'website compatibility: distribution ordering requires review')
        const patterns = (distribution.blocks.get('ordered_cache_behavior') || []).map((entry) =>
            body(entry).attrs.get('path_pattern'),
        )
        assert.deepEqual(
            patterns,
            name === 'website' ? ['index.html', 'images/*', 'cv/*'].map((pattern) => tokens(JSON.stringify(pattern))) : [],
            'website compatibility: ordered behavior inventory/order changed',
        )
        assert.equal(
            distribution.blocks.get('custom_error_response')?.length || 0,
            0,
            'website compatibility: distribution-wide errors require review',
        )
        const origins = (distribution.blocks.get('origin') || []).map(body)
        const selected = origins.filter(
            (origin) => JSON.stringify(origin.attrs.get('origin_id')) === JSON.stringify(tokens(originId)),
        )
        assert.equal(selected.length, 1, 'website compatibility: website origin identity changed')
        assert.equal(origins.length, name === 'website' ? 3 : 1, 'website compatibility: origin inventory changed')
        if (name === 'website') {
            for (const [bucket, id] of [
                ['profile_images', 'stud-up-profile-images'],
                ['cv_files', 'stud-up-cv-files'],
            ]) {
                const origin = origins.find((entry) => entry.attrs.get('origin_id')?.join('') === JSON.stringify(id))
                assert.ok(origin, 'website compatibility: dedicated origin missing')
                attr(origin, 'domain_name', `aws_s3_bucket.${bucket}.bucket_regional_domain_name`)
                attr(
                    one(origin, 's3_origin_config'),
                    'origin_access_identity',
                    `aws_cloudfront_origin_access_identity.${bucket}.cloudfront_access_identity_path`,
                )
                assert.ok(!origin.attrs.has('origin_access_control_id'), 'website compatibility: existing OAI must remain')
            }
        }
        attr(selected[0], 'domain_name', endpoint(name))
        // Provider 6.75.0 omits empty S3 identity blocks on read and supplies
        // the required empty API identity when expanding an OAC-only origin.
        for (const config of ['s3_origin_config', 'custom_origin_config', 'vpc_origin_config']) {
            assert.ok(!selected[0].blocks.has(config), 'website compatibility: OAC-only REST origin required')
        }
        attr(selected[0], 'origin_access_control_id', 'aws_cloudfront_origin_access_control.website.id')
        const behavior = one(distribution, 'default_cache_behavior')
        attr(behavior, 'target_origin_id', originId)
        attr(behavior, 'viewer_protocol_policy', '"redirect-to-https"')
        const association = one(behavior, 'function_association')
        attr(association, 'event_type', '"viewer-request"')
        attr(association, 'function_arn', `aws_cloudfront_function.${name === 'website' ? 'spa_routing' : 'root_redirect'}.arn`)
        if (name === 'website') {
            attr(distribution, 'default_root_object', '"index.html"')
            const ordered = (distribution.blocks.get('ordered_cache_behavior') || []).map(body)
            for (const [pattern, target] of [
                ['index.html', originId],
                ['images/*', '"stud-up-profile-images"'],
                ['cv/*', '"stud-up-cv-files"'],
            ]) {
                const matches = ordered.filter(
                    (entry) =>
                        JSON.stringify(entry.attrs.get('path_pattern')) === JSON.stringify(tokens(JSON.stringify(pattern))),
                )
                assert.equal(matches.length, 1, 'website compatibility: dedicated behavior missing')
                attr(matches[0], 'target_origin_id', target)
            }
        }
    }
    for (const [name, bucket] of [
        ['profile_images_cloudfront', 'profile_images'],
        ['cv_files_https', 'cv_files'],
        ['root_redirect_public_read', 'root_redirect'],
        ['website_cloudfront', 'website'],
    ]) {
        const policy = get('aws_s3_bucket_policy', name)
        attr(policy, 'bucket', `aws_s3_bucket.${bucket}.id`)
        const expression = policy.attrs.get('policy') || []
        assert.deepEqual(
            expression.slice(0, 3),
            ['jsonencode', '(', '{'],
            'website compatibility: literal jsonencode object required',
        )
        const objectEnd = endBlock(expression, 2)
        assert.deepEqual(expression.slice(objectEnd), [')'], 'website compatibility: unsupported policy expression')
        const document = body(expression.slice(3, objectEnd - 1))
        assert.deepEqual(
            [...document.attrs.keys()].sort(),
            ['Statement', 'Version'],
            'website compatibility: unsupported policy fields',
        )
        assert.equal(document.blocks.size, 0, 'website compatibility: unsupported policy document')
        attr(document, 'Version', '"2012-10-17"')
        const list = document.attrs.get('Statement')
        assert.equal(list[0], '[', 'website compatibility: literal Statement list required')
        const statements = []
        let index = 1
        while (list[index] === '{') {
            const end = endBlock(list, index)
            statements.push({
                node: body(list.slice(index + 1, end - 1)),
                text: list.slice(index, end).join(' ').replaceAll(' . ', '.'),
            })
            index = end
            if (list[index] === ',') index += 1
        }
        assert.deepEqual(list.slice(index), [']'], 'website compatibility: literal Statement objects required')
        assert.equal(
            statements.length,
            bucket === 'profile_images' ? 2 : 1,
            'website compatibility: unexpected policy statements',
        )
        for (const [statementIndex, { node, text }] of statements.entries()) {
            const oacGrant = bucket === 'website'
            const deny = bucket === 'cv_files' || (bucket === 'profile_images' && statementIndex === 1)
            assert.equal(node.blocks.size, 0, 'website compatibility: unsupported statement blocks')
            assert.deepEqual(
                [...node.attrs.keys()].sort(),
                (deny || oacGrant
                    ? ['Sid', 'Effect', 'Principal', 'Action', 'Resource', 'Condition']
                    : ['Sid', 'Effect', 'Principal', 'Action', 'Resource']
                ).sort(),
                'website compatibility: unsupported statement fields',
            )
            if (oacGrant) {
                attr(node, 'Sid', '"AllowCloudFrontOAC"')
                attr(node, 'Effect', '"Allow"')
                attr(node, 'Principal', '{ Service = "cloudfront.amazonaws.com" }')
                attr(node, 'Action', '"s3:GetObject"')
                attr(node, 'Resource', `"\${aws_s3_bucket.website.arn}/*"`)
                attr(node, 'Condition', '{ StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.studup.arn } }')
            } else if (deny) {
                attr(node, 'Effect', '"Deny"')
                attr(node, 'Principal', '"*"')
                attr(node, 'Action', '"s3:*"')
                attr(node, 'Resource', `[aws_s3_bucket.${bucket}.arn, "\${aws_s3_bucket.${bucket}.arn}/*",]`)
                attr(node, 'Condition', '{ Bool = { "aws:SecureTransport" = "false" "aws:PrincipalIsAWSService" = "false" } }')
                if (bucket === 'cv_files') requirePrivateCvPolicy(text)
                else requireTransportDeny(text, bucket)
            } else {
                attr(node, 'Effect', '"Allow"')
                attr(node, 'Action', '"s3:GetObject"')
                attr(
                    node,
                    'Principal',
                    bucket === 'profile_images'
                        ? '{ AWS = aws_cloudfront_origin_access_identity.profile_images.iam_arn }'
                        : '"*"',
                )
                // Terraform interpolation is an intentional literal source contract.
                attr(node, 'Resource', `"\${aws_s3_bucket.${bucket}.arn}/*"`)
            }
        }
    }
}

module.exports = { requireWebsiteCompatibility, disabledHomepageCloudfrontTokens }
