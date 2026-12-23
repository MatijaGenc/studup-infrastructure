const assert = require('node:assert/strict')

function resourceBlock(source, type, name) {
    const marker = `resource "${type}" "${name}"`
    const start = source.indexOf(marker)
    assert.notEqual(start, -1, `missing ${marker}`)
    const open = source.indexOf('{', start)
    let depth = 0
    for (let index = open; index < source.length; index += 1) {
        if (source[index] === '{') depth += 1
        else if (source[index] === '}') {
            depth -= 1
            if (depth === 0) return source.slice(start, index + 1)
        }
    }
    assert.fail(`unterminated ${marker}`)
}

function requireTransportDeny(policy, bucket) {
    const sid = policy.indexOf('"DenyInsecureTransport"')
    assert.notEqual(sid, -1, 'transport deny must exist')
    const start = policy.lastIndexOf('{', sid)
    let end = start
    let depth = 0
    do {
        if (policy[end] === '{') depth += 1
        if (policy[end] === '}') depth -= 1
        end += 1
    } while (depth > 0 && end < policy.length)
    assert.equal(depth, 0)
    const statement = policy.slice(start, end)
    assert.match(statement, /Effect\s*=\s*"Deny"/)
    assert.match(statement, /Principal\s*=\s*"\*"/)
    assert.match(statement, /Action\s*=\s*"s3:\*"/)
    const resources = statement.match(/Resource\s*=\s*\[([^\]]+)\]/)?.[1]
    assert.ok(resources)
    const expected = `aws_s3_bucket.${bucket}.arn,"\u0024{aws_s3_bucket.${bucket}.arn}/*",`
    assert.equal(resources.replace(/\s/g, ''), expected)
    assert.match(
        statement,
        /Condition\s*=\s*\{\s*Bool\s*=\s*\{\s*"aws:SecureTransport"\s*=\s*"false"\s*"aws:PrincipalIsAWSService"\s*=\s*"false"\s*\}\s*\}/,
    )
    for (const key of ['Effect', 'Principal', 'Action', 'Resource', 'Condition', 'Bool']) {
        assert.equal([...statement.matchAll(new RegExp(`\\b${key}\\s*=`, 'g'))].length, 1)
    }
    return statement
}

function requirePrivateCvPolicy(policy) {
    requireTransportDeny(policy, 'cv_files')
    assert.deepEqual(
        [...policy.matchAll(/Effect\s*=\s*"([^"]+)"/g)].map((match) => match[1]),
        ['Deny'],
    )
    for (const field of ['Action', 'Resource', 'Principal', 'Condition']) {
        assert.equal([...policy.matchAll(new RegExp(`\\b${field}\\s*=`, 'g'))].length, 1)
    }
    assert.doesNotMatch(policy, /cloudfront|origin_access_identity/i)
}

module.exports = { requirePrivateCvPolicy, requireTransportDeny, resourceBlock }
