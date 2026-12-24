const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const test = require('node:test')
const { requireTransportDeny, resourceBlock } = require('./s3-policy-guards.cjs')

const root = join(__dirname, '..')
const trail = readFileSync(join(root, 'cloudtrail.tf'), 'utf8')
const database = readFileSync(join(root, 'rds.tf'), 'utf8')

test('the activity trail covers every region and can detect changed log files', () => {
    const block = resourceBlock(trail, 'aws_cloudtrail', 'account_activity')
    for (const setting of ['is_multi_region_trail', 'include_global_service_events', 'enable_log_file_validation']) {
        assert.match(block, new RegExp(`${setting}\\s+= true`))
    }
    // Data events are billed per event, so adding them needs a cost review.
    assert.doesNotMatch(trail, /event_selector/)
})

test('activity records are private, protected and kept for one year', () => {
    const access = resourceBlock(trail, 'aws_s3_bucket_public_access_block', 'account_activity')
    for (const setting of ['block_public_acls', 'ignore_public_acls', 'block_public_policy', 'restrict_public_buckets']) {
        assert.match(access, new RegExp(`${setting}\\s+= true`))
    }
    assert.match(resourceBlock(trail, 'aws_s3_bucket', 'account_activity'), /prevent_destroy = true/)
    assert.match(resourceBlock(trail, 'aws_s3_bucket_lifecycle_configuration', 'account_activity'), /\n\s+days = 365\n/)
})

test('records are encrypted with a protected key that only this trail may use', () => {
    const key = resourceBlock(trail, 'aws_kms_key', 'account_activity')
    assert.match(key, /prevent_destroy = true/)
    assert.equal(key.match(/Service = "/g).length, 1)
    assert.match(key, /"aws:SourceArn" = local\.activity_trail_arn/)
    assert.match(resourceBlock(trail, 'aws_cloudtrail', 'account_activity'), /kms_key_id\s+= aws_kms_key\.account_activity\.arn/)
})

test('only this trail may write records, and only over TLS', () => {
    const policy = resourceBlock(trail, 'aws_s3_bucket_policy', 'account_activity')
    requireTransportDeny(policy, 'account_activity')
    assert.equal(policy.match(/Effect\s+= "Allow"/g).length, 2)
    assert.equal(policy.match(/Service = "cloudtrail\.amazonaws\.com"/g).length, 2)
    assert.equal(policy.match(/"aws:SourceArn"\s+= local\.activity_trail_arn/g).length, 2)
})

test('the single-zone database keeps 30 days of backups and deletion protection', () => {
    const block = resourceBlock(database, 'aws_db_instance', 'dev')
    assert.match(block, /multi_az\s+= false/)
    assert.match(block, /backup_retention_period\s+= 30/)
    assert.match(block, /deletion_protection\s+= true/)
    assert.match(block, /prevent_destroy = true/)
})
