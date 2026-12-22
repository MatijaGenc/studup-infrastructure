const fs = require('node:fs')
const { isDeepStrictEqual } = require('node:util')

function hasUnknownLeaves(value) {
    if (value === true) return true
    return value !== null && typeof value === 'object' && Object.values(value).some(hasUnknownLeaves)
}

// Fail closed: this incident repair may create only the dedicated networking,
// extend S3 routing, and move the two application functions between subnets.
function checkPlan(plan, mode = 'full') {
    const errors = []
    if (!['full', 'network-stage'].includes(mode)) return ['Unsupported review mode']
    if (!plan || !Array.isArray(plan.resource_changes) || plan.variables?.lambda_internet_egress_enabled?.value !== true)
        return ['Production rollout requires explicit enabled flag and resource_changes array']
    const configuration = plan.configuration?.root_module?.resources || []
    const refs = (address, field) => configuration.find((r) => r.address === address)?.expressions?.[field]?.references || []
    const requireRefs = (address, field, required) => {
        const actual = refs(address, field)
        if (!required.every((ref) => actual.includes(ref)) || actual.some((ref) => !required.includes(ref)))
            errors.push(`Unexpected configuration reference: ${address}.${field}`)
    }
    requireRefs('aws_nat_gateway.lambda', 'allocation_id', [
        'aws_eip.lambda_nat[0].id',
        'aws_eip.lambda_nat[0]',
        'aws_eip.lambda_nat',
    ])
    requireRefs('aws_route.lambda_internet', 'nat_gateway_id', [
        'aws_nat_gateway.lambda[0].id',
        'aws_nat_gateway.lambda[0]',
        'aws_nat_gateway.lambda',
    ])
    requireRefs('aws_route.lambda_internet', 'route_table_id', ['aws_route_table.lambda_private', 'each.key'])
    requireRefs('aws_route_table_association.lambda_private', 'route_table_id', ['aws_route_table.lambda_private', 'each.key'])
    requireRefs('aws_route_table_association.lambda_private', 'subnet_id', ['aws_subnet.lambda_private', 'each.key'])
    requireRefs('aws_vpc_endpoint.s3', 'route_table_ids', [
        'data.aws_route_table.default.id',
        'data.aws_route_table.default',
        'aws_route_table.lambda_private',
    ])
    const creates = new Set([
        'aws_eip.lambda_nat[0]',
        'aws_nat_gateway.lambda[0]',
        ...['eu-south-1a', 'eu-south-1b', 'eu-south-1c'].flatMap((az) =>
            [
                'aws_subnet.lambda_private',
                'aws_route_table.lambda_private',
                'aws_route.lambda_internet',
                'aws_route_table_association.lambda_private',
            ].map((type) => `${type}["${az}"]`),
        ),
    ])
    const seen = new Set()
    const enabled = plan.variables?.lambda_internet_egress_enabled?.value === true
    for (const resource of plan.resource_changes || []) {
        if (resource?.mode === 'data') continue
        if (!resource?.change || !Array.isArray(resource.change.actions) || !resource.change.actions.length) {
            errors.push('Malformed resource change')
            continue
        }
        const { actions, before, after, after_unknown: unknown = {} } = resource.change
        if (actions.every((action) => action === 'no-op')) continue
        const address = resource.address
        if (enabled && creates.has(address) && isDeepStrictEqual(actions, ['create'])) {
            seen.add(address)
            if (resource.type === 'aws_route_table' && after.vpc_id !== 'vpc-07269dbd3168692b5')
                errors.push(`Unsafe route table VPC: ${address}`)
            if (resource.type === 'aws_subnet') {
                const index = ['eu-south-1a', 'eu-south-1b', 'eu-south-1c'].indexOf(after.availability_zone)
                if (
                    index < 0 ||
                    after.cidr_block !== `172.31.${128 + index}.0/24` ||
                    after.map_public_ip_on_launch !== false ||
                    after.vpc_id !== 'vpc-07269dbd3168692b5'
                )
                    errors.push(`Unsafe private subnet: ${address}`)
            }
            if (
                resource.type === 'aws_nat_gateway' &&
                (after.subnet_id !== 'subnet-092c16abf2550d361' || after.connectivity_type !== 'public')
            )
                errors.push('Unsafe NAT placement')
            if (resource.type === 'aws_route' && (after.destination_cidr_block !== '0.0.0.0/0' || after.gateway_id))
                errors.push(`Unsafe internet route: ${address}`)
            continue
        }
        const allowed =
            address === 'aws_vpc_endpoint.s3'
                ? ['route_table_ids']
                : mode === 'full' && ['aws_lambda_function.data_handler', 'aws_lambda_function.outbox_worker'].includes(address)
                  ? ['vpc_config', 'last_modified']
                  : []
        if (!enabled || !allowed.length || !isDeepStrictEqual(actions, ['update'])) {
            errors.push(`Unexpected change: ${address} (${actions.join(',')})`)
            continue
        }
        seen.add(address)
        if (address === 'aws_vpc_endpoint.s3') {
            if (!Array.isArray(before?.route_table_ids) || !before.route_table_ids.includes('rtb-0038913e817889fe3'))
                errors.push('Missing original S3 main route table')
            // Unknown new IDs are resolved through the exact configuration references above.
            if (
                Array.isArray(after?.route_table_ids) &&
                !before.route_table_ids.every((id) => after.route_table_ids.includes(id))
            )
                errors.push('Removed existing S3 route table')
            if (!unknown.route_table_ids && after?.route_table_ids?.length !== before?.route_table_ids?.length + 3)
                errors.push('Missing S3 route-table expansion')
        }
        for (const key of new Set([...Object.keys(before || {}), ...Object.keys(after || {}), ...Object.keys(unknown)])) {
            if (!allowed.includes(key) && (!isDeepStrictEqual(before?.[key], after?.[key]) || hasUnknownLeaves(unknown[key])))
                errors.push(`Unexpected field: ${address}.${key}`)
        }
        if (address.startsWith('aws_lambda_function.')) {
            const oldVpc = before.vpc_config?.[0]
            const newVpc = after.vpc_config?.[0]
            if (
                !oldVpc ||
                !newVpc ||
                Object.keys(unknown.vpc_config?.[0] || {}).some((key) => key !== 'subnet_ids') ||
                Object.keys(oldVpc).some((key) => key !== 'subnet_ids' && !isDeepStrictEqual(oldVpc[key], newVpc[key]))
            )
                errors.push(`Unexpected VPC field: ${address}`)
        }
    }
    for (const address of mode === 'full'
        ? ['aws_lambda_function.data_handler', 'aws_lambda_function.outbox_worker', 'aws_vpc_endpoint.s3']
        : ['aws_vpc_endpoint.s3'])
        if (!seen.has(address)) errors.push(`Missing required update: ${address}`)
    if (enabled) for (const address of creates) if (!seen.has(address)) errors.push(`Missing network creation: ${address}`)
    return errors
}

if (require.main === module) {
    const errors = checkPlan(
        JSON.parse(fs.readFileSync(process.argv[2], 'utf8')),
        process.argv[3] === '--network-stage' ? 'network-stage' : process.argv[3] ? 'invalid' : 'full',
    )
    if (errors.length) {
        console.error(errors.join('\n'))
        process.exitCode = 1
    } else console.log('Email egress plan passed the bounded-change guard')
}
module.exports = { checkPlan }
