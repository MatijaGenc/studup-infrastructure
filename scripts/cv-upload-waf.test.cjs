const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const test = require('node:test')
const source = readFileSync(join(__dirname, '..', 'waf.tf'), 'utf8')

// Read balanced Terraform blocks so assertions cannot accidentally match siblings.
function blocks(text, kind) {
    const result = []
    const pattern = new RegExp(`\\b${kind}\\s*\\{`, 'g')
    for (const match of text.matchAll(pattern)) {
        let depth = 1
        let index = match.index + match[0].length
        const start = index
        for (; depth && index < text.length; index += 1) {
            if (text[index] === '{') depth += 1
            if (text[index] === '}') depth -= 1
        }
        assert.equal(depth, 0)
        result.push(text.slice(start, index - 1))
    }
    return result
}
const regional = source.split('resource "aws_wafv2_web_acl" "cloudfront"')[0]
const rules = blocks(regional, 'rule')
const exception = rules.find((r) => r.includes('name     = "body-size-except-owner-cv-upload"'))
const common = rules.find((r) => r.includes('name     = "aws-common-rules"'))

test('only regional body-size managed action changes to COUNT', () => {
    const overrides = blocks(common, 'rule_action_override')
    assert.equal(overrides.length, 1)
    assert.match(overrides[0], /name\s*=\s*"SizeRestrictions_BODY"/)
    assert.equal(blocks(overrides[0], 'count').length, 1)
    assert.equal(blocks(source, 'rule_action_override').length, 1)
    const marker = 'resource "aws_wafv2_web_acl" "cloudfront"'
    const cloudfront = source.split(marker)[1]
    assert.equal(blocks(cloudfront, 'rule_action_override').length, 0)
    assert.equal(blocks(cloudfront, 'label_match_statement').length, 0)
    assert.doesNotMatch(cloudfront, /body-size-except-owner-cv-upload/)
    for (const [name, group, priority] of [
        ['aws-sqli-rules', 'AWSManagedRulesSQLiRuleSet', 1],
        ['aws-xss-rules', 'AWSManagedRulesKnownBadInputsRuleSet', 2],
    ]) {
        for (const collection of [rules, blocks(cloudfront, 'rule')]) {
            const rule = collection.find((r) => r.includes(`"${name}"`))
            assert.ok(rule)
            assert.match(rule, new RegExp(`priority\\s*=\\s*${priority}`))
            assert.match(rule, /vendor_name\s*=\s*"AWS"/)
            assert.ok(rule.includes(`"${group}"`))
            assert.equal(blocks(blocks(rule, 'override_action')[0], 'none').length, 1)
            assert.equal(blocks(rule, 'rule_action_override').length, 0)
        }
    }
    const rate = rules.find((r) => r.includes('"rate-limit-100-in-5-min"'))
    assert.match(rate, /priority\s*=\s*3/)
    assert.equal(blocks(blocks(rate, 'action')[0], 'block').length, 1)
    assert.match(rate, /limit\s*=\s*100/)
    assert.match(rate, /evaluation_window_sec\s*=\s*300/)
    assert.match(rate, /aggregate_key_type\s*=\s*"IP"/)
})

test('label consumer blocks, runs after producer, and has exactly the three conjunctive exceptions', () => {
    assert.ok(exception)
    assert.match(exception, /priority\s*=\s*4/)
    assert.match(common, /priority\s*=\s*0/)
    assert.equal(blocks(blocks(exception, 'action')[0], 'block').length, 1)
    assert.equal(blocks(regional, 'allow').length, 1, 'only existing default allow remains')
    const outer = blocks(exception, 'and_statement')[0]
    assert.equal(blocks(exception, 'label_match_statement').length, 1)
    assert.match(outer, /scope\s*=\s*"LABEL"/)
    assert.match(outer, /key\s*=\s*"awswaf:managed:aws:core-rule-set:SizeRestrictions_Body"/)
    assert.equal(blocks(exception, 'not_statement').length, 1)
    const negated = blocks(exception, 'not_statement')[0]
    assert.equal(blocks(negated, 'and_statement').length, 1)
    assert.equal(blocks(exception, 'or_statement').length, 0)
    const matches = blocks(negated, 'byte_match_statement')
    assert.equal(matches.length, 3)
    const conditions = matches.map((m) => {
        assert.match(m, /positional_constraint\s*=\s*"EXACTLY"/)
        assert.match(m, /type\s*=\s*"NONE"/)
        const field = blocks(m, 'field_to_match')[0]
        const key = field.includes('single_header') ? 'host' : field.includes('uri_path') ? 'path' : 'method'
        if (key === 'host') assert.match(field, /name\s*=\s*"host"/)
        if (key === 'method') assert.match(field, /method\s*\{/)
        return [key, m.match(/search_string\s*=\s*"([^"]+)"/)[1]]
    })
    assert.deepEqual(Object.fromEntries(conditions), {
        host: 'userapi.studup.net',
        method: 'POST',
        path: '/data-api/users/me/cv',
    })
    const blocked = (labeled, request) => labeled && !conditions.every(([key, value]) => request[key] === value)
    const cv = { host: 'userapi.studup.net', method: 'POST', path: '/data-api/users/me/cv' }
    assert.equal(blocked(true, cv), false)
    for (const host of ['', 'openapi.studup.net', 'userapi.studup.net.attacker.test', 'userapi.studup.net:443'])
        assert.equal(blocked(true, { ...cv, host }), true)
    for (const method of ['GET', 'PUT', 'DELETE', 'post']) assert.equal(blocked(true, { ...cv, method }), true)
    for (const path of [
        '/data-api/users/me/cv/',
        '/data-api/users/me/cv/extra',
        '/data-api/users/me/avatar',
        '/open-api/auth/register',
    ])
        assert.equal(blocked(true, { ...cv, path }), true)
    assert.equal(blocked(false, { host: '', method: 'GET', path: '/' }), false, 'unlabeled traffic unaffected')
})
