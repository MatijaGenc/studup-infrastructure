const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, chmodSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { loadCommands, runGateChain } = require('./check.cjs')

for (const failingPackage of ['authorizer', 'rotation']) {
    test(`the packaged runtime command runs both checks and propagates ${failingPackage} failure`, () => {
        const dir = mkdtempSync(join(tmpdir(), 'studup-runtime-wiring-'))
        try {
            const script = require('../package.json').scripts['test:runtime']
            const log = join(dir, 'executed.txt')
            mkdirSync(join(dir, 'scripts'))
            mkdirSync(join(dir, '.venv-quality/bin'), { recursive: true })
            writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { 'test:runtime': script } }))
            writeFileSync(
                join(dir, 'scripts/check-authorizer-runtime.mjs'),
                `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(log)}, 'authorizer\\n'); process.exit(${failingPackage === 'authorizer' ? 17 : 0});`,
            )
            const python = join(dir, '.venv-quality/bin/python3')
            writeFileSync(
                python,
                `#!/usr/bin/env node\nconst assert = require('node:assert/strict'); assert.deepEqual(process.argv.slice(2), ['scripts/check-rotation-runtime.py']); require('node:fs').appendFileSync(${JSON.stringify(log)}, 'rotation\\n'); process.exit(17);\n`,
            )
            chmodSync(python, 0o755)
            const result = require('node:child_process').spawnSync('npm', ['run', 'test:runtime', '--silent'], {
                cwd: dir,
                env: process.env,
                encoding: 'utf8',
            })
            assert.equal(result.status, 17, result.stderr)
            assert.deepEqual(
                readFileSync(log, 'utf8').trim().split('\n'),
                failingPackage === 'authorizer' ? ['authorizer'] : ['authorizer', 'rotation'],
            )
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
}
for (const failingGate of ['secret:scan', 'typecheck', 'lint', 'build', 'test', 'test:runtime', 'check:monitoring']) {
    test(`a failing ${failingGate} child stops later checks and preserves its failure`, () => {
        const dir = mkdtempSync(join(tmpdir(), 'studup-gates-'))
        try {
            const log = join(dir, 'executed.txt')
            const names = [
                'secret:scan',
                'typecheck',
                'lint',
                'build',
                'test',
                'test:runtime',
                'check:monitoring',
                'must-not-run',
            ]
            const commands = names.map((name) => [
                process.execPath,
                '-e',
                `require('node:fs').appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(`${name}\n`)}); process.exit(${name === failingGate ? 23 : 0})`,
            ])
            assert.equal(runGateChain(commands, dir), 23)
            assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), names.slice(0, names.indexOf(failingGate) + 1))
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
}
test('missing commands fail closed rather than reporting success', () => {
    assert.notEqual(runGateChain([['studup-no-such-quality-command']], tmpdir()), 0)
})
test('all required gates are configured and reference real package scripts', () => {
    assert.ok(loadCommands(join(__dirname, '..')).length >= 5)
})
test('a configuration without a build gate is rejected', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studup-gates-config-'))
    try {
        writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: {}, qualityGates: { manager: 'npm', gates: [] } }))
        assert.throws(() => loadCommands(dir), /Required quality gate missing/)
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

for (const deletion of [false, true]) {
    test(`pre-push ${deletion ? 'skips deletion-only updates' : 'propagates a failing code gate'}`, () => {
        const dir = mkdtempSync(join(tmpdir(), 'studup-hook-'))
        try {
            const root = join(__dirname, '..')
            const pkg = require('../package.json')
            const manager = pkg.qualityGates.manager
            const marker = join(dir, 'gate-called')
            const fake = join(dir, manager)
            writeFileSync(fake, `#!/bin/sh\nprintf '%s' invoked > '${marker}'\nexit 17\n`)
            chmodSync(fake, 0o755)
            const hook = existsSync(join(root, '.husky/pre-push'))
                ? join(root, '.husky/pre-push')
                : join(root, '.githooks/pre-push')
            const sha = deletion ? '0'.repeat(40) : '1'.repeat(40)
            const result = require('node:child_process').spawnSync('sh', [hook], {
                cwd: root,
                env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
                input: `refs/heads/task ${sha} refs/heads/task ${'2'.repeat(40)}\n`,
            })
            assert.equal(result.status, deletion ? 0 : 17)
            assert.equal(existsSync(marker), !deletion)
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
}

for (const gate of [
    'secret:scan',
    'check:docs',
    'validate:terraform',
    'licenses:python:check',
    'test:runtime',
    'check:monitoring',
]) {
    for (const omission of ['script', 'chain']) {
        test(`mandatory ${gate} cannot be disabled through the ${omission}`, () => {
            const dir = mkdtempSync(join(tmpdir(), 'studup-required-gate-'))
            try {
                const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8'))
                if (omission === 'script') delete pkg.scripts[gate]
                else pkg.qualityGates.gates = pkg.qualityGates.gates.filter((name) => name !== gate)
                writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg))
                assert.throws(() => loadCommands(dir), new RegExp(`Required quality gate missing: ${gate}`))
            } finally {
                rmSync(dir, { recursive: true, force: true })
            }
        })
    }
}

for (const omission of ['script', 'chain']) {
    test(`license metadata gate cannot be removed from the ${omission}`, () => {
        const dir = mkdtempSync(join(tmpdir(), 'studup-license-gate-'))
        try {
            const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8'))
            if (omission === 'script') delete pkg.scripts['licenses:check']
            else pkg.qualityGates.gates = pkg.qualityGates.gates.filter((name) => name !== 'licenses:check')
            writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg))
            assert.throws(() => loadCommands(dir), /Required quality gate missing: licenses:check/)
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
}
