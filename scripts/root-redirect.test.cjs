const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')
const code = readFileSync(require('node:path').join(__dirname, '../cloudfront-functions/root-redirect.js'), 'utf8')
const context = vm.createContext({})
vm.runInContext(code, context)
const request = (overrides = {}) => ({ method: 'GET', uri: '/', querystring: {}, ...overrides })
const run = (input) => context.handler({ request: input })
const location = (input) => run(input).headers.location.value
const base = 'https://www.studup.net'

test('GET and HEAD redirect paths to the constant HTTPS canonical host', () => {
    for (const method of ['GET', 'HEAD']) {
        assert.equal(run(request({ method })).statusCode, 301)
        assert.equal(location(request({ method, uri: '/auth/%2F/%252F/%C4%8D' })), `${base}/auth/%2F/%252F/%C4%8D`)
    }
})

test('preserves encoded query bytes, plus, unicode, repeated and empty values', () => {
    const querystring = {
        '%6B': { value: '%2F%252F+%20' },
        unicode: { value: 'č😀' },
        repeat: { value: 'first', multiValue: [{ value: 'first' }, { value: '' }, { value: 'x=y' }] },
        flag: { value: '' },
        '': { value: '' },
    }
    assert.equal(
        location(request({ uri: '/č😀', querystring })),
        `${base}/č😀?%6B=%2F%252F+%20&unicode=č😀&repeat=first&repeat=&repeat=x=y&flag=&=`,
    )
})

test('never trusts request headers or host-looking paths as a destination', () => {
    const result = location(
        request({
            uri: '//evil.example/path',
            headers: {
                host: { value: 'evil.example' },
                referer: { value: 'https://evil.example/?secret=value' },
                'x-forwarded-host': { value: 'evil.example\r\nInjected: yes' },
            },
        }),
    )
    assert.equal(result, `${base}//evil.example/path`)
    assert.equal(new URL(result).hostname, 'www.studup.net')
    assert.equal(
        location(request({ uri: '/%0d%0aevil', querystring: { next: { value: '%0D%0A%26x%3D1' } } })),
        `${base}/%0d%0aevil?next=%0D%0A%26x%3D1`,
    )
})

test('rejects unsafe raw characters and malformed event shapes without redirecting', () => {
    const invalid = [
        request({ uri: 'https://evil.example' }),
        request({ uri: '/a\r\nb' }),
        request({ uri: '/a?b' }),
        request({ uri: '/a#b' }),
        request({ uri: '/\\evil' }),
        request({ uri: '/\ud800' }),
        request({ querystring: null }),
        request({ querystring: [] }),
        request({ querystring: { a: null } }),
        request({ querystring: { a: { value: 1 } } }),
        request({ querystring: { a: { value: 'x\ny' } } }),
        request({ querystring: { 'a&b': { value: 'ok' } } }),
        request({ querystring: { a: { value: 'x#y' } } }),
        request({ querystring: { a: { value: 'x&y' } } }),
        request({ querystring: { a: { value: '', multiValue: [] } } }),
        request({ querystring: { a: { value: '', multiValue: [null] } } }),
        request({ querystring: { a: { value: '', multiValue: 'x' } } }),
    ]
    for (const input of invalid) {
        const result = run(input)
        assert.equal(result.statusCode, 400)
        assert.equal(result.headers.location, undefined)
    }
    assert.equal(context.handler(null).statusCode, 400)
    assert.equal(run(request({ method: 'POST' })).statusCode, 405)
})

test('bounds destination URL by the documented 8192-byte limit including UTF-8', () => {
    const uri = `/${'x'.repeat(8192 - base.length - 1)}`
    assert.equal(Buffer.byteLength(location(request({ uri }))), 8192)
    assert.equal(run(request({ uri: `${uri}x` })).statusCode, 414)
    assert.equal(run(request({ uri: `/${'č'.repeat(4090)}` })).statusCode, 414)
    assert.equal(run(request({ querystring: { a: { value: 'x'.repeat(8192) } } })).statusCode, 414)
    assert.equal(
        run(request({ querystring: { a: { value: '', multiValue: Array.from({ length: 4097 }, () => ({ value: '' })) } } }))
            .statusCode,
        414,
    )
})

test('does not mutate the event and has no logging dependency', () => {
    const input = request({ querystring: { a: { value: 'one', multiValue: [{ value: 'one' }, { value: 'two' }] } } })
    const before = JSON.stringify(input)
    Object.freeze(input.querystring.a.multiValue)
    Object.freeze(input.querystring.a)
    Object.freeze(input.querystring)
    Object.freeze(input)
    assert.equal(location(input), `${base}/?a=one&a=two`)
    assert.equal(JSON.stringify(input), before)
    assert.doesNotMatch(code, /console\.|require\(|fetch\(/)
})
