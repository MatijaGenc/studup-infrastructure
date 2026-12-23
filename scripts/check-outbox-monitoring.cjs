const { readFileSync, statSync } = require('node:fs')
const { resolve, join } = require('node:path')

// A deliberately bounded reader for the literal source contract in monitoring.tf.
// Terraform validation handles full syntax. This checks only this literal resource shape.
// It does not evaluate Terraform, prove deployed coverage, or test SNS delivery.
function tokens(source) {
    if (typeof source !== 'string' || Buffer.byteLength(source) > 1024 * 1024)
        throw new Error('Monitoring source must be bounded text')
    const lexical =
        /(\s+)|(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"\\]|\\.)*")|(-?\d+(?:\.\d+)?)|([A-Za-z_][A-Za-z0-9_-]*)|([{}[\]=.,():?+*!<>/-])/y
    const result = []
    while (lexical.lastIndex < source.length) {
        const match = lexical.exec(source)
        if (!match) throw new Error('Unsupported monitoring syntax')
        if (match[1] || match[2]) continue
        if (match[3]) {
            try {
                result.push({ kind: 'string', value: JSON.parse(match[3]) })
            } catch {
                throw new Error('Unsupported monitoring string')
            }
        } else if (match[4]) result.push({ kind: 'number', value: match[4] })
        else if (match[5]) result.push({ kind: 'identifier', value: match[5] })
        else result.push({ kind: match[6], value: match[6] })
    }
    return result
}

function validateOutboxMonitoring(source) {
    const input = tokens(source)
    let at = 0
    function take(kind) {
        const token = input[at++]
        if (!token || token.kind !== kind) throw new Error('Unsupported monitoring source shape')
        return token.value
    }
    function value() {
        const token = input[at]
        if (!token) throw new Error('Missing monitoring value')
        if (token.kind === 'string') {
            at++
            if (token.value.includes('${') || token.value.includes('%{')) throw new Error('Protected values must be literal')
            return { kind: 'string', value: token.value }
        }
        if (token.kind === 'number') {
            at++
            return token
        }
        if (token.kind === '[') {
            at++
            const items = []
            while (input[at]?.kind !== ']') {
                items.push(value())
                if (input[at]?.kind === ',') at++
                else if (input[at]?.kind !== ']') throw new Error('Unsupported monitoring list')
            }
            take(']')
            return { kind: 'list', value: items }
        }
        if (token.kind === 'identifier') {
            const parts = [take('identifier')]
            while (input[at]?.kind === '.') {
                at++
                parts.push(take('identifier'))
            }
            if (parts.length === 1 && ['true', 'false'].includes(parts[0])) return { kind: 'boolean', value: parts[0] === 'true' }
            if (parts.length !== 3) throw new Error('Protected references must be direct resource attributes')
            return { kind: 'reference', value: parts.join('.') }
        }
        throw new Error('Unsupported protected monitoring expression')
    }
    function body() {
        take('{')
        const attributes = new Map()
        const blocks = new Map()
        while (input[at]?.kind !== '}') {
            const name = take('identifier')
            if (attributes.has(name) || blocks.has(name)) throw new Error('Duplicate protected monitoring member')
            if (input[at]?.kind === '=') {
                at++
                attributes.set(name, value())
            } else {
                blocks.set(name, body())
            }
        }
        take('}')
        return { attributes, blocks }
    }
    function skipBody() {
        take('{')
        let depth = 1
        while (depth) {
            const token = input[at++]
            if (!token) throw new Error('Unclosed monitoring resource')
            if (token.kind === '{') depth++
            if (token.kind === '}') depth--
        }
    }
    const protectedResources = new Map([
        ['aws_sns_topic.alarms', null],
        ['aws_sns_topic_subscription.alarms_email', null],
        ['aws_cloudwatch_log_metric_filter.outbox_delivery_failures', null],
        ['aws_cloudwatch_metric_alarm.outbox_delivery_failures', null],
    ])
    const seen = new Set()
    while (at < input.length) {
        if (take('identifier') !== 'resource') throw new Error('Monitoring file must contain resource declarations only')
        const type = take('string')
        const name = take('string')
        const key = `${type}.${name}`
        if (seen.has(key)) throw new Error('Duplicate monitoring resource')
        seen.add(key)
        if (protectedResources.has(key)) protectedResources.set(key, body())
        else skipBody()
    }
    function resource(key) {
        const result = protectedResources.get(key)
        if (!result) throw new Error('Required outbox monitoring resource missing')
        return result
    }
    function shape(block, names, blockNames = []) {
        for (const name of block.attributes.keys())
            if (!names.includes(name)) throw new Error('Unsupported protected monitoring attribute')
        for (const name of block.blocks.keys())
            if (!blockNames.includes(name)) throw new Error('Unsupported protected monitoring block')
    }
    function exact(block, name, kind, expected) {
        const actual = block.attributes.get(name)
        if (!actual || actual.kind !== kind || actual.value !== expected)
            throw new Error('Outbox monitoring wiring does not match the source contract')
    }
    function nonemptyString(block, name) {
        const actual = block.attributes.get(name)
        if (actual?.kind !== 'string' || !actual.value.trim()) throw new Error('Notification settings must be nonempty literals')
    }
    const topic = resource('aws_sns_topic.alarms')
    shape(topic, ['name'])
    nonemptyString(topic, 'name')
    const subscription = resource('aws_sns_topic_subscription.alarms_email')
    shape(subscription, ['topic_arn', 'protocol', 'endpoint'])
    exact(subscription, 'topic_arn', 'reference', 'aws_sns_topic.alarms.arn')
    exact(subscription, 'protocol', 'string', 'email')
    nonemptyString(subscription, 'endpoint')

    const filter = resource('aws_cloudwatch_log_metric_filter.outbox_delivery_failures')
    shape(filter, ['name', 'pattern', 'log_group_name'], ['metric_transformation'])
    exact(filter, 'name', 'string', 'studup-outbox-delivery-failures')
    exact(filter, 'pattern', 'string', '{ $.msg = "Outbox worker completed" && $.failed > 0 }')
    exact(filter, 'log_group_name', 'reference', 'aws_cloudwatch_log_group.outbox_worker.name')
    const transformation = filter.blocks.get('metric_transformation')
    if (!transformation) throw new Error('Outbox delivery metric transformation missing')
    shape(transformation, ['name', 'namespace', 'value'])
    exact(transformation, 'name', 'string', 'OutboxDeliveryFailures')
    exact(transformation, 'namespace', 'string', 'StudUp')
    exact(transformation, 'value', 'string', '1')

    const alarm = resource('aws_cloudwatch_metric_alarm.outbox_delivery_failures')
    shape(alarm, [
        'alarm_name',
        'comparison_operator',
        'evaluation_periods',
        'metric_name',
        'namespace',
        'period',
        'statistic',
        'threshold',
        'alarm_description',
        'alarm_actions',
        'treat_missing_data',
        'actions_enabled',
    ])
    exact(alarm, 'alarm_name', 'string', 'studup-outbox-delivery-failures')
    exact(alarm, 'comparison_operator', 'string', 'GreaterThanThreshold')
    exact(alarm, 'metric_name', 'string', transformation.attributes.get('name').value)
    exact(alarm, 'namespace', 'string', transformation.attributes.get('namespace').value)
    const actions = alarm.attributes.get('alarm_actions')
    if (actions?.kind !== 'list' || actions.value.length !== 1)
        throw new Error('Outbox alarm must route to the existing SNS topic')
    if (actions.value[0].kind !== 'reference' || actions.value[0].value !== 'aws_sns_topic.alarms.arn')
        throw new Error('Outbox alarm SNS routing is disconnected')
    if (alarm.attributes.has('actions_enabled')) exact(alarm, 'actions_enabled', 'boolean', true)
    // These are owner-controlled choices. Validate literal source shape, not values.
    for (const name of ['evaluation_periods', 'period', 'statistic', 'threshold', 'treat_missing_data', 'alarm_description']) {
        const actual = alarm.attributes.get(name)
        if (!actual || !['string', 'number'].includes(actual.kind))
            throw new Error('Alarm owner settings must remain explicit literals')
    }
    return true
}

module.exports = { validateOutboxMonitoring }
if (require.main === module) {
    try {
        if (process.argv.length > 3) throw new Error('Use an optional local monitoring file path')
        const path = resolve(process.argv[2] || join(__dirname, '..', 'monitoring.tf'))
        if (!statSync(path).isFile() || statSync(path).size > 1024 * 1024)
            throw new Error('Monitoring input must be a bounded local file')
        validateOutboxMonitoring(readFileSync(path, 'utf8'))
        process.stdout.write('Outbox monitoring source wiring PASS (deployment and notification delivery are not checked)\n')
    } catch (error) {
        process.stderr.write(`${error.message}\n`)
        process.exitCode = 1
    }
}
