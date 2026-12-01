const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/validate.yml'), 'utf8')
const source = workflow.split('script: |\n')[1].split('\n    validate:')[0]
const execute = new Function('github', 'context', 'core', `return (async () => {${source}})()`)
const prior = { id: 1, head_sha: 'candidate', head_branch: 'main', event: 'schedule' }
async function decide({ event = 'schedule', runs = [], jobs = [], fail = false } = {}) {
    const outputs = {}
    const messages = []
    let calls = 0
    const paginate = async (endpoint, options) => {
        calls++
        if (fail) throw new Error('API unavailable')
        if (endpoint === 'runs') {
            assert.equal(options.head_sha, 'candidate')
            assert.equal(options.branch, 'main')
            return runs
        }
        return typeof jobs === 'function' ? jobs(options.run_id) : jobs
    }
    paginate.iterator = async function* (endpoint, options) {
        yield { data: { workflow_runs: await paginate(endpoint, options) } }
    }
    await execute(
        { rest: { actions: { listWorkflowRuns: 'runs', listJobsForWorkflowRun: 'jobs' } }, paginate },
        { eventName: event, sha: 'candidate', runId: 9, repo: { owner: 'test', repo: 'test' } },
        {
            setOutput: (key, value) => {
                outputs[key] = value
            },
            info: (message) => {
                messages.push(message)
            },
        },
    )
    return { outputs, messages, calls }
}
test('new revisions and manual/PR runs execute validation', async () => {
    for (const event of ['schedule', 'workflow_dispatch', 'pull_request']) {
        const result = await decide({ event })
        assert.equal(result.outputs.run, 'true')
        if (event !== 'schedule') assert.equal(result.calls, 0)
    }
})
test('only successful required jobs prove this revision is already validated', async () => {
    const result = await decide({ runs: [prior], jobs: [{ name: 'validate', status: 'completed', conclusion: 'success' }] })
    assert.equal(result.outputs.run, 'false')
})
test('failed and timed-out revisions pause scheduled retries and explain recovery', async () => {
    for (const conclusion of ['failure', 'timed_out', 'action_required', 'startup_failure']) {
        const result = await decide({ runs: [prior], jobs: [{ name: 'check', conclusion }] })
        assert.equal(result.outputs.run, 'false')
        assert.match(result.messages.join(' '), /not validated.*retry manually/)
    }
})
test('successful no-ops cannot hide an older actual failure', async () => {
    const result = await decide({
        runs: [{ ...prior, id: 2 }, prior],
        jobs: (id) =>
            id === 2 ? [{ name: 'validation-needed', conclusion: 'success' }] : [{ name: 'check', conclusion: 'failure' }],
    })
    assert.equal(result.outputs.run, 'false')
    assert.match(result.messages.join(' '), /failed/)
})
test('cancelled or skipped validation can retry and does not prove success', async () => {
    for (const conclusion of ['cancelled', 'skipped']) {
        const result = await decide({ runs: [prior], jobs: [{ name: 'validate', conclusion }] })
        assert.equal(result.outputs.run, 'true')
    }
})
test('own run, another SHA, another branch and PR history do not suppress a new main revision', async () => {
    const result = await decide({
        runs: [
            { ...prior, id: 9 },
            { ...prior, head_sha: 'old' },
            { ...prior, head_branch: 'feature' },
            { ...prior, event: 'pull_request' },
        ],
        jobs: [{ name: 'check', conclusion: 'failure' }],
    })
    assert.equal(result.outputs.run, 'true')
})
test('API errors fail closed', async () => {
    await assert.rejects(decide({ fail: true }), /API unavailable/)
})
test('one two-hour poll and PR-only cancellation avoid duplicate main runs', () => {
    assert.equal((workflow.match(/- cron:/g) ?? []).length, 1)
    assert.match(workflow, /cancel-in-progress:.*github.event_name == 'pull_request'/)
})
