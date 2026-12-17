// ShellTeam's service worker (SHE-222): "Share to ShellTeam" from a phone.
//
// It does one thing. When something is shared to the installed app (a
// WhatsApp voice note, a photo, a link), the phone POSTs it to /share-target.
// The worker keeps the shared files on the phone, then opens the dashboard at
// /?share=<id>; the dashboard hands them to the cockpit, which asks which chat
// they go to. The POST never reaches the server, so it needs no cookie.
//
// Every other request goes to the network untouched: nothing is cached.
'use strict';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);
    if (event.request.method !== 'POST' || url.origin !== location.origin || url.pathname !== '/share-target') return;
    event.respondWith(keepShare(event.request));
});

async function keepShare(request) {
    const form = await request.formData();
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const cache = await caches.open('shellteam-share');
    const files = form.getAll('files').filter((f) => f && typeof f !== 'string' && f.size > 0);
    await Promise.all(files.map((f, i) => cache.put(`/share/${id}/${i}`, new Response(f, {
        headers: { 'Content-Type': f.type || 'application/octet-stream', 'X-Name': encodeURIComponent(f.name || `shared-${i}`) },
    }))));
    const [title, text, link] = ['title', 'text', 'url'].map((k) => (form.get(k) || '').toString().trim());
    // Apps often repeat themselves: a link in both "text" and "url", a title that is the text.
    const parts = [title && !text.includes(title) ? title : '', text, link && !text.includes(link) ? link : ''].filter(Boolean);
    await cache.put(`/share/${id}/meta`, new Response(JSON.stringify({ count: files.length, text: parts.join('\n') }), {
        headers: { 'Content-Type': 'application/json' },
    }));
    return Response.redirect(`/?share=${id}`, 303);
}
