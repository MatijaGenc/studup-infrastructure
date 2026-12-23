const assert = require('node:assert/strict')
const { readFileSync, mkdtempSync, writeFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { spawnSync } = require('node:child_process')
const test = require('node:test')
const { validateOutboxMonitoring } = require('./check-outbox-monitoring.cjs')

const source = readFileSync(join(__dirname, '..', 'monitoring.tf'), 'utf8')
const filterHeader = 'resource "aws_cloudwatch_log_metric_filter" "outbox_delivery_failures"'
const alarmHeader = 'resource "aws_cloudwatch_metric_alarm" "outbox_delivery_failures"'
const filterStart = source.indexOf(filterHeader)
const alarmStart = source.indexOf(alarmHeader)
const filter = source.slice(filterStart, alarmStart)
const alarm = source.slice(alarmStart)
const scoped = filter + alarm
function mutate(before, after) {
    assert.ok(scoped.includes(before), 'mutation must change the protected fixture')
    return source.slice(0, filterStart) + scoped.replace(before, after)
}

test('current outbox delivery chain passes without evaluating Terraform or sending notifications', () => {
    assert.equal(validateOutboxMonitoring(source), true)
})

for (const [name, before, after] of [
    ['missing filter', filterHeader, 'resource "aws_cloudwatch_log_metric_filter" "other"'],
    ['missing alarm', alarmHeader, 'resource "aws_cloudwatch_metric_alarm" "other"'],
    ['wrong log group', 'aws_cloudwatch_log_group.outbox_worker.name', 'aws_cloudwatch_log_group.other.name'],
    ['wrong completion event', 'Outbox worker completed', 'Outbox worker started'],
    ['wrong failure field', '$.failed > 0', '$.delivered > 0'],
    ['changed failure predicate', '$.failed > 0', '$.failed >= 0'],
    ['disconnected metric name', 'metric_name         = "OutboxDeliveryFailures"', 'metric_name         = "Other"'],
    ['disconnected metric namespace', 'namespace           = "StudUp"', 'namespace           = "Other"'],
    ['wrong transformation metric', 'name      = "OutboxDeliveryFailures"', 'name      = "Other"'],
    ['wrong transformation namespace', 'namespace = "StudUp"', 'namespace = "Other"'],
    ['zero metric value', 'value     = "1"', 'value     = "0"'],
    ['wrong SNS action', 'aws_sns_topic.alarms.arn', 'aws_sns_topic.other.arn'],
    ['empty SNS actions', '[aws_sns_topic.alarms.arn]', '[]'],
    ['extra SNS action', '[aws_sns_topic.alarms.arn]', '[aws_sns_topic.alarms.arn, aws_sns_topic.other.arn]'],
    ['disabled actions', 'alarm_actions       =', 'actions_enabled = false\n  alarm_actions       ='],
    ['string enabled actions', 'alarm_actions       =', 'actions_enabled = "true"\n  alarm_actions       ='],
    ['wrong comparison direction', '"GreaterThanThreshold"', '"LessThanThreshold"'],
    ['counted filter', `${filterHeader} {`, `${filterHeader} { count = 0`],
    ['for_each alarm', `${alarmHeader} {`, `${alarmHeader} { for_each = []`],
    ['dynamic filter', 'metric_transformation {', 'dynamic "metric_transformation" {'],
    ['unknown protected attribute', `${alarmHeader} {`, `${alarmHeader} { unknown_attribute = true`],
    ['ignored wiring changes', `${alarmHeader} {`, `${alarmHeader} { lifecycle { ignore_changes = [alarm_actions] }`],
    ['indexed reference', 'aws_sns_topic.alarms.arn', 'aws_sns_topic.alarms[0].arn'],
    ['computed value', 'value     = "1"', 'value     = tostring(1)'],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: Terraform expression must remain literal in this negative fixture.
    ['interpolated metric', 'metric_name         = "OutboxDeliveryFailures"', 'metric_name         = "${local.metric}"'],
    ['duplicate attribute', 'value     = "1"', 'value = "1"\n    value = "0"'],
    [
        'duplicate transformation',
        'metric_transformation {',
        'metric_transformation { name = "decoy" }\n  metric_transformation {',
    ],
]) {
    test(`source contract rejects ${name}`, () => assert.throws(() => validateOutboxMonitoring(mutate(before, after))))
}

for (const [name, addition] of [
    ['filter', filter],
    ['alarm', alarm],
]) {
    test(`duplicate ${name} resource cannot hide an alternative definition`, () => {
        assert.throws(() => validateOutboxMonitoring(source + addition))
    })
}

test('comments containing a valid chain cannot replace disconnected actual wiring', () => {
    for (const comment of [
        `/* ${scoped} */`,
        scoped
            .split('\n')
            .map((line) => `// ${line}`)
            .join('\n'),
        scoped
            .split('\n')
            .map((line) => `# ${line}`)
            .join('\n'),
    ]) {
        assert.throws(() =>
            validateOutboxMonitoring(`${comment}\n${mutate('aws_sns_topic.alarms.arn', 'aws_sns_topic.other.arn')}`),
        )
        assert.throws(() => validateOutboxMonitoring(source.slice(0, filterStart) + comment))
    }
})

test('quoted description decoys cannot repair disconnected wiring', () => {
    const changed = mutate('aws_sns_topic.alarms.arn', 'aws_sns_topic.other.arn')
    const description = JSON.stringify(`/* } */ ${scoped}`)
    assert.throws(() =>
        validateOutboxMonitoring(changed.replace('"Outbox worker reported failed notification deliveries"', description)),
    )
})

test('comments, comment-like strings and literal whitespace do not change the contract', () => {
    const changed = source
        .replace('metric_transformation {', 'metric_transformation /* scoped */ {')
        .replace('metric_name         = "OutboxDeliveryFailures"', 'metric_name # explanation\n = "OutboxDeliveryFailures"')
        .replace(
            '"Outbox worker reported failed notification deliveries"',
            '"Braces } and comment markers // # /* are description text"',
        )
    assert.equal(validateOutboxMonitoring(changed), true)
})

test('explicit literal true keeps SNS actions enabled', () => {
    assert.equal(
        validateOutboxMonitoring(mutate('alarm_actions       =', 'actions_enabled = true\n  alarm_actions       =')),
        true,
    )
})

for (const [name, before, after] of [
    ['threshold', 'threshold           = "0"', 'threshold           = 12'],
    ['period', 'period              = "300"', 'period              = 60'],
    ['evaluation periods', 'evaluation_periods  = "1"', 'evaluation_periods  = 3'],
    ['statistic', 'statistic           = "Sum"', 'statistic           = "Average"'],
    ['missing-data choice', 'treat_missing_data  = "notBreaching"', 'treat_missing_data  = "missing"'],
]) {
    test(`owner ${name} remains editable`, () => assert.equal(validateOutboxMonitoring(mutate(before, after)), true))
}

test('unrelated alarms remain outside this source contract', () => {
    const changed = source.slice(0, filterStart).replace('threshold           = "5"', 'threshold           = "999"') + scoped
    assert.equal(validateOutboxMonitoring(changed), true)
})

test('malformed, unsupported and oversized inputs fail closed', () => {
    for (const input of [
        `${source}/* unclosed`,
        `${source}"unclosed`,
        `${source}\nlocals { value = 1 }`,
        null,
        ' '.repeat(1024 * 1024 + 1),
    ]) {
        assert.throws(() => validateOutboxMonitoring(input))
    }
})

test('CLI reads a bounded local file, reports failure and rejects excess arguments', () => {
    const directory = mkdtempSync(join(tmpdir(), 'studup-outbox-monitoring-'))
    try {
        const path = join(directory, 'monitoring.tf')
        const script = join(__dirname, 'check-outbox-monitoring.cjs')
        writeFileSync(path, source)
        const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })
        assert.equal(run(path).status, 0)
        writeFileSync(path, mutate('aws_sns_topic.alarms.arn', 'aws_sns_topic.other.arn'))
        assert.equal(run(path).status, 1)
        assert.equal(run(directory).status, 1)
        assert.equal(run(path, path).status, 1)
    } finally {
        rmSync(directory, { recursive: true, force: true })
    }
})

for (const [name, before, after] of [
    ['missing notification topic', 'resource "aws_sns_topic" "alarms"', 'resource "aws_sns_topic" "other"'],
    [
        'missing email subscription',
        'resource "aws_sns_topic_subscription" "alarms_email"',
        'resource "aws_sns_topic_subscription" "other"',
    ],
    ['disconnected email subscription', 'topic_arn = aws_sns_topic.alarms.arn', 'topic_arn = aws_sns_topic.other.arn'],
    ['wrong subscription protocol', 'protocol  = "email"', 'protocol  = "https"'],
    ['empty topic name', 'name = "studup-alarms"', 'name = ""'],
    ['counted topic', 'resource "aws_sns_topic" "alarms" {', 'resource "aws_sns_topic" "alarms" { count = 0'],
    [
        'for_each subscription',
        'resource "aws_sns_topic_subscription" "alarms_email" {',
        'resource "aws_sns_topic_subscription" "alarms_email" { for_each = []',
    ],
]) {
    test(`notification wiring rejects ${name}`, () => {
        assert.ok(source.includes(before))
        assert.throws(() => validateOutboxMonitoring(source.replace(before, after)))
    })
}

test('notification recipient and topic name remain editable nonempty literals', () => {
    const changed = source
        .replace(/endpoint\s*=\s*"[^"]*"/, 'endpoint = "synthetic-owner@example.invalid"')
        .replace('name = "studup-alarms"', 'name = "reviewed-notifications"')
    assert.equal(validateOutboxMonitoring(changed), true)
    assert.throws(() => validateOutboxMonitoring(source.replace(/endpoint\s*=\s*"[^"]*"/, 'endpoint = "  "')))
})

test('comment and string decoys cannot replace notification source resources', () => {
    const prefix = source.slice(0, source.indexOf('resource "aws_cloudwatch_metric_alarm"'))
    assert.throws(() =>
        validateOutboxMonitoring(
            `/* ${prefix} */\n${source.replace('resource "aws_sns_topic" "alarms"', 'resource "aws_sns_topic" "other"')}`,
        ),
    )
    assert.throws(() => validateOutboxMonitoring(`${source}\n${prefix}`))
})
