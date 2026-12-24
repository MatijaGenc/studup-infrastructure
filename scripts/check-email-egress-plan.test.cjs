const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { checkPlan } = require('./check-email-egress-plan.cjs')
function fixture() {
    const changes = []
    const add = (address, type, after) =>
        changes.push({ address, type, mode: 'managed', change: { actions: ['create'], before: null, after } })
    add('aws_eip.lambda_nat[0]', 'aws_eip', { domain: 'vpc' })
    add('aws_nat_gateway.lambda[0]', 'aws_nat_gateway', { subnet_id: 'subnet-092c16abf2550d361', connectivity_type: 'public' })
    for (const [index, az] of ['eu-south-1a', 'eu-south-1b', 'eu-south-1c'].entries()) {
        add(`aws_subnet.lambda_private["${az}"]`, 'aws_subnet', {
            availability_zone: az,
            cidr_block: `172.31.${128 + index}.0/24`,
            map_public_ip_on_launch: false,
            vpc_id: 'vpc-07269dbd3168692b5',
        })
        add(`aws_route_table.lambda_private["${az}"]`, 'aws_route_table', { vpc_id: 'vpc-07269dbd3168692b5' })
        add(`aws_route.lambda_internet["${az}"]`, 'aws_route', { destination_cidr_block: '0.0.0.0/0' })
        add(`aws_route_table_association.lambda_private["${az}"]`, 'aws_route_table_association', {})
    }
    const plan = {
        variables: { lambda_internet_egress_enabled: { value: true } },
        resource_changes: changes,
        configuration: { root_module: { resources: [] } },
    }
    const ref = (address, fields) =>
        plan.configuration.root_module.resources.push({
            address,
            expressions: Object.fromEntries(Object.entries(fields).map(([field, references]) => [field, { references }])),
        })
    ref('aws_nat_gateway.lambda', { allocation_id: ['aws_eip.lambda_nat[0].id', 'aws_eip.lambda_nat[0]', 'aws_eip.lambda_nat'] })
    ref('aws_route.lambda_internet', {
        nat_gateway_id: ['aws_nat_gateway.lambda[0].id', 'aws_nat_gateway.lambda[0]', 'aws_nat_gateway.lambda'],
        route_table_id: ['aws_route_table.lambda_private', 'each.key'],
    })
    ref('aws_route_table_association.lambda_private', {
        route_table_id: ['aws_route_table.lambda_private', 'each.key'],
        subnet_id: ['aws_subnet.lambda_private', 'each.key'],
    })
    ref('aws_vpc_endpoint.s3', {
        route_table_ids: ['data.aws_route_table.default.id', 'data.aws_route_table.default', 'aws_route_table.lambda_private'],
    })
    for (const address of ['aws_lambda_function.data_handler', 'aws_lambda_function.outbox_worker'])
        update(
            plan,
            address,
            { vpc_config: [{ security_group_ids: ['sg'], subnet_ids: ['old'] }] },
            { vpc_config: [{ security_group_ids: ['sg'] }] },
            { vpc_config: [{ subnet_ids: true }] },
        )
    update(plan, 'aws_vpc_endpoint.s3', { route_table_ids: ['rtb-0038913e817889fe3'] }, {}, { route_table_ids: true })
    return plan
}
function update(plan, address, before, after, unknown = {}) {
    plan.resource_changes.push({
        address,
        mode: 'managed',
        change: { actions: ['update'], before, after, after_unknown: unknown },
    })
}
test('accepts fresh bounded network creation and subnet-only application updates', () => {
    const plan = fixture()
    update(
        plan,
        'aws_lambda_function.data_handler',
        {
            environment: [{ variables: { STRICT: 'true' } }],
            vpc_config: [{ security_group_ids: ['sg'], subnet_ids: ['old'], vpc_id: 'vpc' }],
        },
        { environment: [{ variables: { STRICT: 'true' } }], vpc_config: [{ security_group_ids: ['sg'], vpc_id: 'vpc' }] },
        { vpc_config: [{ subnet_ids: true }] },
    )
    assert.deepEqual(checkPlan(plan), [])
})
test('default-off permits no infrastructure mutations', () => {
    assert.ok(checkPlan({ resource_changes: [] }).length)
    const plan = fixture()
    plan.variables.lambda_internet_egress_enabled.value = false
    assert.ok(checkPlan(plan).length)
})
for (const address of [
    'aws_db_instance.dev',
    'aws_db_subnet_group.default',
    'aws_lambda_function.db_migrator',
    'aws_iam_role.lambda',
]) {
    test(`rejects unrelated ${address} mutation`, () => {
        const plan = fixture()
        update(plan, address, {}, { changed: true })
        assert.ok(checkPlan(plan).length)
    })
}
for (const field of ['environment', 'runtime', 's3_key', 'role']) {
    test(`rejects application ${field} mutation`, () => {
        const plan = fixture()
        update(plan, 'aws_lambda_function.data_handler', { [field]: 'old' }, { [field]: 'new' })
        assert.ok(checkPlan(plan).length)
    })
}
test('rejects unsafe CIDR/public subnet, IGW route, missing NAT and replacement', () => {
    for (const mutate of [
        (p) => {
            p.resource_changes[2].change.after.cidr_block = '172.31.0.0/20'
        },
        (p) => {
            p.resource_changes[2].change.after.map_public_ip_on_launch = true
        },
        (p) => {
            p.resource_changes[4].change.after.gateway_id = 'igw'
        },
        (p) => {
            p.resource_changes.splice(1, 1)
        },
        (p) => {
            p.resource_changes[0].change.actions = ['delete', 'create']
        },
    ]) {
        const plan = fixture()
        mutate(plan)
        assert.ok(checkPlan(plan).length)
    }
})
test('discovery remains stable after dedicated subnets and route tables exist', () => {
    const fs = require('node:fs')
    const path = require('node:path')
    const source = fs.readFileSync(path.join(__dirname, '../data.tf'), 'utf8')
    // These constraints prevent the second refresh from selecting all VPC
    // subnets (moving RDS) or matching four route tables instead of the main one.
    assert.match(source, /name\s*=\s*"subnet-id"/)
    assert.match(source, /name\s*=\s*"association.main"\s*values\s*=\s*\["true"\]/)
    assert.equal((source.match(/"subnet-0[0-9a-f]+"/g) || []).length, 3)
})

for (const address of ['aws_lambda_function.data_handler', 'aws_lambda_function.outbox_worker', 'aws_vpc_endpoint.s3']) {
    test(`rejects missing required ${address} update`, () => {
        const plan = fixture()
        plan.resource_changes = plan.resource_changes.filter((resource) => resource.address !== address)
        assert.ok(checkPlan(plan).length)
    })
}
test('rejects removed S3 routing and wrong resource references', () => {
    const plan = fixture()
    plan.resource_changes.at(-1).change.after = { route_table_ids: ['new1', 'new2', 'new3', 'new4'] }
    plan.resource_changes.at(-1).change.after_unknown = {}
    assert.ok(checkPlan(plan).length)
    for (const index of [0, 1, 2, 3]) {
        const wrong = fixture()
        const expressions = wrong.configuration.root_module.resources[index].expressions
        expressions[Object.keys(expressions)[0]].references = ['wrong.resource']
        assert.ok(checkPlan(wrong).length)
    }
})
test('rejects security group change, unknown environment and malformed plan', () => {
    const plan = fixture()
    plan.resource_changes.find(
        (r) => r.address === 'aws_lambda_function.data_handler',
    ).change.after.vpc_config[0].security_group_ids = ['other']
    assert.ok(checkPlan(plan).length)
    assert.ok(checkPlan({}).length)
    assert.ok(checkPlan({ variables: { lambda_internet_egress_enabled: { value: true } }, resource_changes: [{}] }).length)
})

test('explicit network stage requires S3 and all networking while forbidding function changes', () => {
    const plan = fixture()
    assert.ok(checkPlan(plan, 'network-stage').length)
    plan.resource_changes = plan.resource_changes.filter((resource) => !resource.address.startsWith('aws_lambda_function.'))
    assert.deepEqual(checkPlan(plan, 'network-stage'), [])
    assert.ok(checkPlan(plan).length)
    plan.resource_changes.pop()
    assert.ok(checkPlan(plan, 'network-stage').length)
})

test('nested false unknown metadata is known; nested true metadata is rejected', () => {
    const plan = fixture()
    plan.resource_changes = plan.resource_changes.filter((resource) => !resource.address.startsWith('aws_lambda_function.'))
    const endpoint = plan.resource_changes.at(-1).change
    const metadata = { cidr_blocks: ['10.0.0.0/8'], dns_options: [{ private_dns_specified_domains: [] }] }
    Object.assign(endpoint.before, structuredClone(metadata))
    Object.assign(endpoint.after, structuredClone(metadata))
    Object.assign(endpoint.after_unknown, { cidr_blocks: [false], dns_options: [{ private_dns_specified_domains: [] }] })
    assert.deepEqual(checkPlan(plan, 'network-stage'), [])
    endpoint.after_unknown.dns_options = [{ private_dns_specified_domains: [true] }]
    assert.ok(checkPlan(plan, 'network-stage').length)
    endpoint.after_unknown.dns_options = [{ private_dns_specified_domains: [] }]
    endpoint.after.cidr_blocks = ['0.0.0.0/0']
    assert.ok(checkPlan(plan, 'network-stage').length)
})

for (const [file, name] of [
    ['rotation-lambda.tf', 'db_password_rotation'],
    ['migration.tf', 'db_migrator'],
])
    test(`${name} reaches Secrets Manager through the private application subnets`, () => {
        const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
        const start = source.indexOf(`resource "aws_lambda_function" "${name}" {`)
        assert.ok(start >= 0)
        assert.match(source.slice(start), /subnet_ids\s*=\s*local\.application_subnet_ids/)
    })
