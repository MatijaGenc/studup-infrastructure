function handler(event) {
    const request = event.request
    const uri = request.uri
    const routes = [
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
    ]
    const normalized = uri.length > 1 && uri.charAt(uri.length - 1) === '/' ? uri.slice(0, -1) : uri
    if (routes.indexOf(normalized) !== -1) {
        request.uri = '/index.html'
        return request
    }
    // Keep root, object paths, and dedicated asset prefixes on their origin path.
    // Only browser HTML navigation to an unknown page gets the static 404.
    if (uri === '/' || /\.[^/]*$/.test(uri) || /^\/(images|cv|assets|resources)(\/|$)/i.test(uri)) return request
    if (request.method !== 'GET' && request.method !== 'HEAD') return request
    // biome-ignore lint/complexity/useOptionalChain: CloudFront documents a limited operator set without optional chaining.
    const accept = request.headers && request.headers.accept
    let acceptsHtml = false
    if (accept && typeof accept.value === 'string') {
        const types = accept.value.split(',')
        for (let i = 0; i < types.length; i++) {
            const parameters = types[i].split(';')
            if (parameters[0].trim().toLowerCase() !== 'text/html') continue
            let quality = 1
            for (let j = 1; j < parameters.length; j++) {
                const match = /^\s*q\s*=\s*(.*?)\s*$/i.exec(parameters[j])
                if (match) quality = Number(match[1])
            }
            if (quality > 0 && quality <= 1) acceptsHtml = true
        }
    }
    if (acceptsHtml) {
        const response = {
            statusCode: 404,
            statusDescription: 'Not Found',
            headers: {
                'content-type': { value: 'text/html; charset=utf-8' },
                'cache-control': { value: 'no-store' },
            },
        }
        if (request.method === 'GET') {
            response.body =
                '<!doctype html><html lang="hr"><head><meta charset="utf-8"><title>StudUp — Stranica nije pronađena</title></head><body><h1>StudUp — Stranica nije pronađena</h1><p>Tražena stranica ne postoji.</p><a href="https://www.studup.net/">Povratak na početnu stranicu</a></body></html>'
        }
        return response
    }
    return request
}
