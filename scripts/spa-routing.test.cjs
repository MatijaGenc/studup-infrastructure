const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')

const code = readFileSync(require('node:path').join(__dirname, '../cloudfront-functions/spa-routing.js'), 'utf8')

test('edge entrypoints avoid optional chaining outside CloudFront documented operators', () => {
    const redirect = readFileSync(require('node:path').join(__dirname, '../cloudfront-functions/root-redirect.js'), 'utf8')
    assert.doesNotMatch(code, /\?\./)
    assert.doesNotMatch(redirect, /\?\./)
})

test('missing or null headers keep unknown requests on the origin path', () => {
    for (const headers of [undefined, null]) {
        const request = { method: 'GET', uri: '/unknown', headers }
        assert.equal(context.handler({ request }), request)
    }
})
const context = {}
vm.createContext(context)
vm.runInContext(code, context)
const route = (uri) => context.handler({ request: { uri } }).uri

test('routes every known SPA entry to index.html', () => {
    for (const uri of [
        '/landing',
        '/auth',
        '/privacy',
        '/home',
        '/about-me',
        '/support',
        '/requests-and-complains',
        '/alerts',
        '/admin',
        '/notifications',
        '/auth/',
    ])
        assert.equal(route(uri), '/index.html', uri)
})

test('preserves assets, root and unknown URLs', () => {
    for (const uri of ['/', '/assets/index-abc.js', '/resources/logo.svg', '/missing-page', '/offline.html'])
        assert.equal(route(uri), uri, uri)
})

test('routes Croatian entries and trailing slashes while preserving query data', () => {
    for (const uri of [
        '/prijava',
        '/privatnost',
        '/uvjeti-koristenja',
        '/podaci-o-tvrtki',
        '/pocetna',
        '/nadi-posao',
        '/nadi-studenata',
        '/o-meni',
        '/podrska',
        '/zahtjevi-i-prigovori',
        '/alarmi-za-poslove',
        '/administracija',
        '/obavijesti',
    ]) {
        const querystring = { keep: { value: '1' } }
        for (const path of [uri, `${uri}/`]) {
            const result = context.handler({ request: { uri: path, querystring } })
            assert.equal(result.uri, '/index.html', path)
            assert.equal(result.querystring, querystring)
        }
    }
})

test('Croatian-looking assets and unknown subroutes are not rewritten', () => {
    for (const uri of ['/pocetna.js', '/prijava.css', '/administracija/unknown', '/api/pocetna', '/assets/pocetna.svg']) {
        assert.equal(route(uri), uri, uri)
    }
})

test('unknown browser navigation gets a static Croatian 404 without reflecting input', () => {
    const request = {
        method: 'GET',
        uri: '/missing-<script>alert(1)</script>',
        headers: { accept: { value: 'application/xhtml+xml, Text/HTML; charset=utf-8;q=0.9' } },
        querystring: { session: { value: 'private-test-marker' } },
    }
    const before = JSON.stringify(request)
    const result = context.handler({ request })
    assert.equal(result.statusCode, 404)
    assert.equal(result.headers['content-type'].value, 'text/html; charset=utf-8')
    assert.equal(result.headers['cache-control'].value, 'no-store')
    assert.match(result.body, /<html lang="hr">/)
    assert.match(result.body, /<title>StudUp/)
    assert.match(result.body, /<h1>StudUp — Stranica nije pronađena<\/h1>/)
    assert.match(result.body, /href="https:\/\/www\.studup\.net\/"/)
    assert.doesNotMatch(result.body, /script|private-test-marker|missing-|<img|<link|<style/)
    assert.equal(JSON.stringify(request), before)
})

test('HEAD unknown HTML navigation returns 404 headers without a body', () => {
    const result = context.handler({ request: { method: 'HEAD', uri: '/unknown', headers: { accept: { value: 'text/html' } } } })
    assert.equal(result.statusCode, 404)
    assert.equal(result.body, undefined)
    assert.equal(result.headers['cache-control'].value, 'no-store')
})

test('root, assets and protected prefixes stay requests even when accepting HTML', () => {
    for (const uri of [
        '/',
        '/index.html',
        '/missing.js',
        '/favicon.ico',
        '/images/missing',
        '/cv/missing',
        '/assets/missing',
        '/resources/missing',
        '/images',
        '/cv',
    ]) {
        for (const method of ['GET', 'HEAD']) {
            const request = { method, uri, headers: { accept: { value: 'text/html' } }, querystring: { keep: { value: '1' } } }
            assert.equal(context.handler({ request }), request, uri)
            assert.equal(request.uri, uri)
        }
    }
})

test('known routes rewrite for HEAD and preserve headers and query strings', () => {
    const request = {
        method: 'HEAD',
        uri: '/auth',
        headers: { accept: { value: 'text/html' } },
        querystring: { keep: { value: '1' } },
    }
    assert.equal(context.handler({ request }), request)
    assert.equal(request.uri, '/index.html')
    assert.equal(request.querystring.keep.value, '1')
})

test('non-HTML, disabled HTML, and non-navigation methods stay origin requests', () => {
    for (const accept of [
        undefined,
        { value: 'application/json' },
        { value: 'text/*' },
        { value: 'text/html;q=0' },
        { value: 'text/html;q=invalid' },
        { value: 'application/json', multiValue: [{ value: 'application/json' }, { value: 'text/html' }] },
    ]) {
        const request = { method: 'GET', uri: '/unknown', headers: { accept } }
        assert.equal(context.handler({ request }), request)
    }
    const request = { method: 'POST', uri: '/unknown', headers: { accept: { value: 'text/html' } } }
    assert.equal(context.handler({ request }), request)
})
