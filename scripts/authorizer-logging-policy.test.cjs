const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const test = require('node:test')

const source = readFileSync(join(__dirname, '..', 'authorizer.tf'), 'utf8')

function loggingPolicy(text) {
    const block = (type, name) => {
        const resource = text.match(new RegExp(`resource "${type}" "${name}" \\{[\\s\\S]*?\\n\\}`))?.[0]
        assert.ok(resource, `${type}.${name} must exist`)
        return resource
    }
    const group = block('aws_cloudwatch_log_group', 'api_authorizer')
    assert.match(group, /name\s*=\s*"\/aws\/lambda\/studup-api-authorizer"/)
    assert.match(group, /retention_in_days\s*=\s*30\b/)
    const policy = block('aws_iam_role_policy', 'api_authorizer_logs')
    assert.match(policy, /role\s*=\s*aws_iam_role\.api_authorizer\.id/)
    for (const field of ['Effect', 'Action', 'Resource']) {
        assert.equal([...policy.matchAll(new RegExp(`\\b${field}\\s*=`, 'g'))].length, 1, `exactly one ${field} assignment`)
    }
    assert.match(policy, /Effect\s*=\s*"Allow"/)
    const actionArray = policy.match(/Action\s*=\s*\[([^\]]*)\]/)?.[1]
    assert.ok(actionArray, 'explicit action list is required')
    assert.match(actionArray, /^(?:\s*"[^"]+"\s*,?\s*)+$/)
    const actions = [...actionArray.matchAll(/"([^"]+)"/g)].map((match) => match[1]).sort()
    assert.deepEqual(actions, ['logs:CreateLogStream', 'logs:PutLogEvents'])
    assert.match(policy, /^\s*Resource\s*=\s*"\$\{aws_cloudwatch_log_group\.api_authorizer\.arn\}:\*"\s*$/m)
    const lambda = block('aws_lambda_function', 'api_authorizer')
    assert.match(
        lambda,
        /logging_config\s*\{\s*log_group\s*=\s*aws_cloudwatch_log_group\.api_authorizer\.name\s*log_format\s*=\s*"Text"\s*\}/,
    )
    assert.match(
        lambda,
        /depends_on\s*=\s*\[aws_cloudwatch_log_group\.api_authorizer,\s*aws_iam_role_policy\.api_authorizer_logs\]/,
    )
    assert.doesNotMatch(text, /AWSLambdaBasicExecutionRole/)
}

test('authorizer logs only to its precreated retained group after the policy is ready', () => {
    loggingPolicy(source)
})

for (const [name, before, after] of [
    // biome-ignore lint/suspicious/noTemplateCurlyInString: Terraform interpolation must remain literal in this mutation.
    ['wildcard resource', '${aws_cloudwatch_log_group.api_authorizer.arn}:*', '*'],
    ['group creation permission', 'logs:CreateLogStream', 'logs:CreateLogGroup'],
    ['wildcard logs action', 'logs:CreateLogStream', 'logs:*'],
    ['unrelated action', '"logs:PutLogEvents",', '"logs:PutLogEvents", "s3:GetObject",'],
    [
        'additional allow statement',
        '    ]\n  })\n}\n\nresource "aws_lambda_function"',
        '      { Effect = "Allow", Action = ["*"], Resource = "*" },\n    ]\n  })\n}\n\nresource "aws_lambda_function"',
    ],
    [
        'missing group resource',
        'resource "aws_cloudwatch_log_group" "api_authorizer"',
        'resource "aws_cloudwatch_log_group" "other"',
    ],
    [
        'missing group reference',
        'log_group  = aws_cloudwatch_log_group.api_authorizer.name',
        'log_group  = "/aws/lambda/unrelated"',
    ],
    ['unbounded retention', 'retention_in_days = 30', 'retention_in_days = 0'],
    ['missing IAM dependency', ', aws_iam_role_policy.api_authorizer_logs]', ']'],
    ['structured logging change', 'log_format = "Text"', 'log_format = "JSON"'],
]) {
    test(`logging guard rejects ${name}`, () => {
        assert.ok(source.includes(before), 'mutation must change the fixture')
        assert.throws(() => loggingPolicy(source.replace(before, after)))
    })
}
