const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const test = require('node:test')

const root = join(__dirname, '..')
const lambda = readFileSync(join(root, 'lambda.tf'), 'utf8')
const monitoring = readFileSync(join(root, 'monitoring.tf'), 'utf8')
const rotation = readFileSync(join(root, 'rotation-lambda.tf'), 'utf8')

function block(source, type, name) {
    const start = source.indexOf(`resource "${type}" "${name}" {`)
    assert.ok(start >= 0, `${type}.${name} must exist`)
    const end = source.indexOf('\n}', start)
    return source.slice(start, end)
}

for (const [name, task, schedule] of [
    ['account_deletions', 'account-deletions', 'rate(1 hour)'],
    ['availability_check', 'availability-check', 'rate(5 minutes)'],
    ['work_reminders', 'work-reminders', 'cron(0 10 * * ? *)'],
    ['log_retention', 'log-retention', 'cron(30 2 * * ? *)'],
]) {
    test(`${task} runs on the worker with its exact task name and a scoped permission`, () => {
        assert.ok(block(lambda, 'aws_cloudwatch_event_rule', name).includes(`"${schedule}"`))
        const target = block(lambda, 'aws_cloudwatch_event_target', name)
        assert.match(target, new RegExp(`rule\\s+= aws_cloudwatch_event_rule\\.${name}\\.name`))
        assert.match(target, /arn\s+= aws_lambda_function\.outbox_worker\.arn/)
        assert.match(target, new RegExp(`task\\s*= "${task}"`))
        assert.match(
            block(lambda, 'aws_lambda_permission', `${name}_events`),
            new RegExp(`source_arn\\s+= aws_cloudwatch_event_rule\\.${name}\\.arn`),
        )
    })
}

test('the availability check covers the database-backed health endpoint and the website', () => {
    const target = block(lambda, 'aws_cloudwatch_event_target', 'availability_check')
    assert.ok(target.includes('"https://openapi.studup.net/health"'))
    assert.ok(target.includes('"https://www.studup.net/"'))
})

test('a silent checker raises the availability alarm and recovery is announced', () => {
    const alarm = block(monitoring, 'aws_cloudwatch_metric_alarm', 'availability')
    assert.match(alarm, /comparison_operator\s+= "LessThanThreshold"/)
    assert.match(alarm, /treat_missing_data\s+= "breaching"/)
    assert.match(alarm, /alarm_actions\s+= \[aws_sns_topic\.alarms\.arn\]/)
    assert.match(alarm, /ok_actions\s+= \[aws_sns_topic\.alarms\.arn\]/)
})

test('failed deletions, leftover files and a stopped schedule all raise alarms', () => {
    const filter = block(monitoring, 'aws_cloudwatch_log_metric_filter', 'account_deletion_failures')
    assert.ok(filter.includes('$.failed > 0 || $.storageFailed > 0'))
    for (const name of ['account_deletion_failures', 'account_deletion_runs'])
        assert.match(block(monitoring, 'aws_cloudwatch_metric_alarm', name), /alarm_actions\s+= \[aws_sns_topic\.alarms\.arn\]/)
    assert.match(block(monitoring, 'aws_cloudwatch_metric_alarm', 'account_deletion_runs'), /treat_missing_data\s+= "breaching"/)
})

test('application and rotation logs expire', () => {
    assert.match(block(lambda, 'aws_cloudwatch_log_group', 'data_handler'), /retention_in_days = 30/)
    assert.match(block(rotation, 'aws_cloudwatch_log_group', 'db_password_rotation'), /retention_in_days = 30/)
})
