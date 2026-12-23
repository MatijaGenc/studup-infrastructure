// CloudFront Functions JavaScript runtime 2.0, viewer-request.
// AWS's normalize-query-string example concatenates event keys/values directly:
// https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/example_cloudfront_functions_normalize_query_string_parameters_section.html
// Do not decode/re-encode: %2F, %252F and + must retain their wire representation.
// The event object cannot retain interleaved duplicate-key ordering or distinguish
// a bare flag from flag=. All values remain present, grouped by event key order.
function handler(event) {
    const base = 'https://www.studup.net'
    // CloudFront's documented maximum URL length, in bytes (including destination).
    const maxBytes = 8192
    function error(statusCode, statusDescription) {
        return { statusCode: statusCode, statusDescription: statusDescription, headers: {} }
    }
    function object(value) {
        return value !== null && typeof value === 'object' && !Array.isArray(value)
    }
    function bytes(value) {
        if (typeof value !== 'string' || value.length > maxBytes) return -1
        try {
            return encodeURIComponent(value).replace(/%[0-9A-F]{2}/g, 'x').length
        } catch (_) {
            return -1
        }
    }
    function safe(value, forbidden) {
        if (typeof value !== 'string' || forbidden.test(value)) return false
        for (let i = 0; i < value.length; i++) {
            const code = value.charCodeAt(i)
            if (code <= 32 || code === 127) return false
        }
        return true
    }
    if (!object(event) || !object(event.request)) return error(400, 'Bad Request')
    const request = event.request
    if (request.method !== 'GET' && request.method !== 'HEAD') return error(405, 'Method Not Allowed')
    if (!safe(request.uri, /[?#\\]/) || request.uri.charAt(0) !== '/') return error(400, 'Bad Request')
    let length = bytes(request.uri)
    if (length < 0) return error(400, 'Bad Request')
    length += base.length
    if (length > maxBytes) return error(414, 'URI Too Long')
    const query = request.querystring
    if (!object(query)) return error(400, 'Bad Request')
    const keys = Object.keys(query)
    // Even empty key/value pairs need at least two URL bytes (?= or &=).
    if (keys.length > maxBytes / 2) return error(414, 'URI Too Long')
    const parts = []
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        if (!safe(key, /[&#=]/)) return error(400, 'Bad Request')
        const keyBytes = bytes(key)
        if (keyBytes < 0) return error(400, 'Bad Request')
        const entry = query[key]
        if (!object(entry) || typeof entry.value !== 'string') return error(400, 'Bad Request')
        let values = [entry]
        if (Object.keys(entry).includes('multiValue')) {
            if (!Array.isArray(entry.multiValue) || entry.multiValue.length === 0) return error(400, 'Bad Request')
            if (entry.multiValue.length > maxBytes / 2) return error(414, 'URI Too Long')
            values = entry.multiValue
        }
        for (let j = 0; j < values.length; j++) {
            if (!object(values[j]) || !safe(values[j].value, /[&#]/)) return error(400, 'Bad Request')
            const valueBytes = bytes(values[j].value)
            if (valueBytes < 0) return error(400, 'Bad Request')
            length += keyBytes + valueBytes + 2
            if (length > maxBytes) return error(414, 'URI Too Long')
            parts.push(`${key}=${values[j].value}`)
        }
    }
    return {
        statusCode: 301,
        statusDescription: 'Moved Permanently',
        headers: { location: { value: base + request.uri + (parts.length ? `?${parts.join('&')}` : '') } },
    }
}
