// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2026 Charu Punjani. Licensed under the Business Source License 1.1.

/** PUNZI Service Worker.
 *
 *   HTML page navigations: network first (then the cache, then the cached root page as an offline shell)
 *   Hashed static assets under /_next/static/ (chunks, CSS, media): cache first (the URL identifies the content)
 *   /fonts/: network first (font filenames are not hashed)
 *   Other same-origin GETs: cache first; a miss is fetched, and kept if cacheable; a request for part of a saved file gets that part
 *
 * There is no precache manifest: the cache fills as cacheable pages and
 * resources are fetched.
 */

// Cache names include a build tag. The build replaces the placeholder below with the SHA-256
// identity of the final export, so any change to the export gives new cache names; activation
// deletes old caches. In development the placeholder remains, and the fallback below gives
// each page load a fresh tag.
var BUILD_TAG = '252c9ab7499722546d7f338c37daa14482a5405cfd2a5ddd1d5aa54219d9cba4'
// Split, so the file holds the placeholder only once and the build changes only BUILD_TAG.
if (BUILD_TAG === '__PUNZI_' + 'BUILD_HASH__') {
  // In development the registrar appends ?v=<per-load value>.
  BUILD_TAG = new URL(self.location.href).searchParams.get('v') || 'dev'
}
// Paths are relative to the worker's scope. Under a scope other than '/', cache names get a
// scope prefix, so this worker cannot delete another scope's caches on the same origin.
const SCOPE_PATH = new URL(self.registration.scope).pathname
const CACHE_PREFIX = SCOPE_PATH === '/'
  ? 'punzi-'
  : 'punzi-scope-' + encodeURIComponent(SCOPE_PATH) + '-'
const STATIC_CACHE_PREFIX = CACHE_PREFIX + 'static-'
const RUNTIME_CACHE_PREFIX = CACHE_PREFIX + 'runtime-'
const STATIC_CACHE = STATIC_CACHE_PREFIX + BUILD_TAG
const RUNTIME_CACHE = RUNTIME_CACHE_PREFIX + BUILD_TAG
const OFFLINE_FALLBACK = SCOPE_PATH
// Kill switch: if this file at the scope root holds {"kill":true}, the worker deletes its caches
// and unregisters itself. It is fetched with no-store at activation and, without delaying the
// response, on each navigation; a 404 changes nothing.
const KILL_SENTINEL = SCOPE_PATH + 'sw-kill.json'

function isPunziCache(k) {
  return k.startsWith(STATIC_CACHE_PREFIX) || k.startsWith(RUNTIME_CACHE_PREFIX)
}

function checkKillSwitch() {
  return fetch(KILL_SENTINEL, { cache: 'no-store' }).then(function (res) {
    if (!res || !res.ok) return
    return res.json().then(function (body) {
      if (!body || body.kill !== true) return
      return caches.keys().then(function (keys) {
        return Promise.all(keys.filter(isPunziCache).map(function (k) { return caches.delete(k) }))
      }).then(function () {
        return self.registration.unregister()
      }).then(function () {
        return self.clients.matchAll({ includeUncontrolled: true }).then(function (clients) {
          clients.forEach(function (c) { c.postMessage({ type: 'SW_KILLED' }) })
        })
      })
    })
  }).catch(function () { /* a failed request, a body that is not JSON or a failed cleanup: nothing to do */ })
}

self.addEventListener('install', function () {
  self.skipWaiting()
})

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys
          .filter(function (k) {
            return isPunziCache(k) && k !== STATIC_CACHE && k !== RUNTIME_CACHE
          })
          .map(function (k) { return caches.delete(k) })
      )
    }).then(function () { return self.clients.claim() })
      .then(function () { return checkKillSwitch() })
  )
})

self.addEventListener('fetch', function (e) {
  var req = e.request
  if (req.method !== 'GET') return

  var url = new URL(req.url)
  // Same-origin only. Parsed origins are compared, since a string prefix would also match
  // https://punzi.xyz.example.com.
  if (url.origin !== self.location.origin) return

  // HTML navigations: network first, so a new deployment's chunk hashes are picked up at once.
  // The cached copy is the fallback when the network fails or the host answers with an error.
  if (req.mode === 'navigate') {
    // Check the kill switch on navigations without blocking the page.
    e.waitUntil(checkKillSwitch())
    e.respondWith(networkFirst(req, RUNTIME_CACHE))
    return
  }

  // Font filenames are not hashed, so fonts are fetched network first.
  if (url.pathname.startsWith(SCOPE_PATH + 'fonts/')) {
    e.respondWith(networkFirst(req, STATIC_CACHE))
    return
  }

  // Hashed static assets: cache first. Their filenames identify their content.
  if (url.pathname.startsWith(SCOPE_PATH + '_next/static/')) {
    e.respondWith(cacheFirst(req, STATIC_CACHE))
    return
  }

  // Other same-origin GETs (images, audio, JSON): cache first; a miss is fetched and kept if
  // isCacheableResponse accepts it.
  e.respondWith(cacheFirst(req, RUNTIME_CACHE))
})

function isCacheableResponse(req, response) {
  // A gateway can return its HTML error page with HTTP 200 under an asset URL.
  // Do not retain redirects, partial responses or bodies with the wrong MIME.
  if (!response || response.status !== 200 || response.type !== 'basic' || response.redirected !== false) return false
  var mime = response.headers.get('content-type') || ''
  mime = mime.split(';', 1)[0].trim().toLowerCase()
  var pathname = new URL(req.url).pathname.toLowerCase()
  var destination = req.destination || ''
  // The destination is inferred from the path only when the request declares none.
  if (!destination) {
    if (pathname.startsWith((SCOPE_PATH + 'fonts/').toLowerCase()) || /\.(?:woff2?|ttf|otf|eot)$/.test(pathname)) destination = 'font'
    else if (/\.(?:js|mjs|cjs)$/.test(pathname)) destination = 'script'
    else if (/\.css$/.test(pathname)) destination = 'style'
    else if (/\.html?$/.test(pathname)) destination = 'document'
    else if (/\.(?:png|jpe?g|gif|webp|avif|svg|ico)$/.test(pathname)) destination = 'image'
    else if (/\.(?:mp3|wav|ogg|m4a|flac)$/.test(pathname)) destination = 'audio'
    else if (/\.(?:json|webmanifest)$/.test(pathname)) destination = 'manifest'
  }
  if (req.mode === 'navigate' || destination === 'document' || destination === 'iframe') {
    return mime === 'text/html' || mime === 'application/xhtml+xml'
  }
  if (destination === 'script' || destination === 'worker' || destination === 'sharedworker' || destination === 'serviceworker') {
    return mime === 'text/javascript' || mime === 'application/javascript' || mime === 'text/ecmascript' || mime === 'application/ecmascript'
  }
  if (destination === 'style') return mime === 'text/css'
  if (destination === 'font') {
    return /^font\/(?:woff2?|ttf|otf|sfnt)$/.test(mime) || /^application\/(?:font-woff|x-font-woff|x-font-ttf|x-font-opentype|vnd\.ms-fontobject)$/.test(mime)
  }
  if (destination === 'image') return mime.startsWith('image/')
  if (destination === 'audio') return mime.startsWith('audio/')
  if (destination === 'manifest') return mime === 'application/json' || mime === 'application/manifest+json'
  // Unknown resource types must still carry a MIME and must not be HTML shells.
  return mime !== '' && mime !== 'text/html' && mime !== 'application/xhtml+xml'
}

function persistResponse(req, response, cacheName) {
  // The returned chain keeps the worker alive until the copy is stored; a storage or clone
  // failure still serves the response.
  return Promise.resolve()
    .then(function () {
      var clone = response.clone()
      return caches.open(cacheName).then(function (cache) { return cache.put(req, clone) })
    })
    .catch(function () { /* storage unavailable or full: serve the network response */ })
    .then(function () { return response })
}

function offlineShellMarkup(html) {
  var base = new URL(OFFLINE_FALLBACK, self.location.origin).href
    .replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  var additions = '<base href="' + base + '"><meta name="punzi-offline-fallback" content="true">'
  // Walk only the leading whitespace, comments, doctype and html tag, then insert at the start
  // of the head (a page without one gets one); no other bytes are searched or rewritten.
  var offset = 0
  while (offset < html.length) {
    var rest = html.slice(offset)
    var whitespace = /^\s+/.exec(rest)
    if (whitespace) { offset += whitespace[0].length; continue }
    if (rest.startsWith('<!--')) {
      var commentEnd = html.indexOf('-->', offset + 4)
      if (commentEnd === -1) break
      offset = commentEnd + 3
      continue
    }
    var tag = /^<(html|head|!doctype)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/i.exec(rest)
    if (!tag) break
    offset += tag[0].length
    if (tag[1].toLowerCase() === 'head') {
      return html.slice(0, offset) + additions + html.slice(offset)
    }
  }
  return html.slice(0, offset) + '<head>' + additions + '</head>' + html.slice(offset)
}

function offlineShellResponse(fallback) {
  return Promise.resolve().then(function () { return fallback.clone().text() })
    .then(function (html) {
      var headers = new Headers(fallback.headers)
      // The new body is a UTF-8 string, so the cached length, encoding and validator headers do
      // not describe it.
      headers.set('content-type', 'text/html; charset=utf-8')
      ;['content-length', 'content-encoding', 'etag', 'content-md5', 'digest',
        'content-digest', 'repr-digest', 'last-modified', 'content-range',
        'accept-ranges'].forEach(function (name) { headers.delete(name) })
      return new Response(offlineShellMarkup(html), {
        status: fallback.status,
        statusText: fallback.statusText,
        headers: headers,
      })
    }).catch(function () { return fallback })
}

function rootOfflineFallback() {
  return caches.match(OFFLINE_FALLBACK, { cacheName: RUNTIME_CACHE }).then(function (fallback) {
    if (fallback) return offlineShellResponse(fallback)
  })
}

// A host error (busy, down, over a limit) is treated like an unreachable network. "Not found"
// is the page's own answer, and a challenge page the visitor must pass is shown as it is.
function hostError(response) {
  if (!response || response.status < 400 || response.status === 404 || response.status === 410) return false
  return response.headers.get('cf-mitigated') !== 'challenge'
}

function savedCopy(req, cacheName) {
  // Only this build's cache: on a shared gateway origin, the origin-wide store also holds other
  // sites' entries.
  return caches.match(req, { cacheName: cacheName }).then(function (cached) {
    if (cached) return cached
    if (req.mode !== 'navigate') return
    // No cached page for this path: offer the cached home shell, based at its scope root and
    // marked so the offline warning survives hydration or a delayed banner mount.
    return rootOfflineFallback()
  })
}

function networkFirst(req, cacheName) {
  return fetch(req).then(function (response) {
    if (isCacheableResponse(req, response)) {
      return persistResponse(req, response, cacheName)
    }
    if (hostError(response)) {
      // With nothing saved, the host's own answer is shown.
      return savedCopy(req, cacheName).catch(function () {}).then(function (saved) { return saved || response })
    }
    return response
  }).catch(function () {
    return savedCopy(req, cacheName)
  })
}

function cacheFirst(req, cacheName) {
  // Read only from this build's own cache, not the origin-wide store.
  return caches.match(req, { cacheName: cacheName }).then(function (cached) {
    if (cached) return requestedRange(req) ? partialResponse(req, cached) : cached
    return fetch(req).then(function (response) {
      if (isCacheableResponse(req, response)) {
        return persistResponse(req, response, cacheName)
      }
      return response
    })
  })
}

function requestedRange(req) {
  return (req.headers && typeof req.headers.get === 'function' && req.headers.get('range')) || null
}

// Media players ask for parts of a file so that they can seek. Answer from the saved copy
// with the part asked for; several ranges or an invalid one get the whole saved copy.
function partialResponse(req, cached) {
  // If-Range names the version the part must come from; another version gets the whole copy.
  var ifRange = req.headers.get('if-range')
  if (ifRange !== null && ifRange !== cached.headers.get('etag')) return Promise.resolve(cached)
  return cached.clone().arrayBuffer().then(function (buf) {
    var size = buf.byteLength
    var m = /^bytes=(\d*)-(\d*)$/.exec(String(requestedRange(req)).trim())
    if (!m || (m[1] === '' && m[2] === '')) return cached
    var start
    var end
    if (m[1] === '') {
      if (Number(m[2]) === 0 || size === 0) return unsatisfiable(size)
      start = Math.max(0, size - Number(m[2]))
      end = size - 1
    } else {
      start = Number(m[1])
      if (m[2] !== '' && Number(m[2]) < start) return cached
      if (start >= size) return unsatisfiable(size)
      end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
    }
    var headers = new Headers(cached.headers)
    headers.delete('content-encoding')
    headers.set('content-length', String(end - start + 1))
    headers.set('content-range', 'bytes ' + start + '-' + end + '/' + size)
    headers.set('accept-ranges', 'bytes')
    return new Response(buf.slice(start, end + 1), { status: 206, statusText: 'Partial Content', headers: headers })
  })
}

function unsatisfiable(size) {
  return new Response(null, { status: 416, headers: { 'content-range': 'bytes */' + size } })
}
