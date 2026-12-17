// ShellTeam's theme (SHE-217): "device" (the default: follow the device's
// light or dark setting), "light" or "dark", chosen in Settings.
//
// Loaded first, blocking, in the <head> of every ShellTeam screen, so a page is
// drawn in the right theme from its first paint. The choice lives in a cookie
// every ShellTeam address can read: the dashboard writes it for its own host
// and every subdomain (the cockpit, the files), and cookies ignore ports (a
// localhost or bare-IP box). Pages style themselves from
// <html data-theme="light|dark">.
//
// The same file serves the dashboard pages (/static/theme.js), the cockpit (a
// link in its public folder) and the file editor (copied by install.sh).
(function () {
    'use strict';
    var COOKIE = 'shellteam_theme';
    var CHOICES = ['device', 'light', 'dark'];
    var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;

    function choice() {
        var m = document.cookie.match(/(?:^|;\s*)shellteam_theme=([a-z]+)/);
        return m && CHOICES.indexOf(m[1]) >= 0 ? m[1] : 'device';
    }

    function resolved(c) {
        c = c || choice();
        if (c !== 'device') return c;
        return media && media.matches ? 'light' : 'dark';
    }

    // The phone's status bar follows the page. This script runs before the
    // <meta> is parsed, so it is synced again once the page has loaded.
    function syncStatusBar() {
        var meta = document.querySelector('meta[name="theme-color"]');
        if (!meta) return;
        if (!meta.dataset.dark) meta.dataset.dark = meta.content;
        meta.content = document.documentElement.dataset.theme === 'light' ? '#fbfaf7' : meta.dataset.dark;
    }

    function apply() {
        var theme = resolved();
        var root = document.documentElement;
        if (root.dataset.theme === theme) return;
        root.dataset.theme = theme;
        root.style.colorScheme = theme;
        syncStatusBar();
        document.dispatchEvent(new CustomEvent('shellteam-theme', { detail: { theme: theme } }));
    }

    // A host name can carry the cookie for its subdomains; an IP address or a
    // single-label host (localhost) cannot, and needs none (ports share it).
    function cookieDomain() {
        var h = location.hostname;
        if (h.indexOf('.') < 0 || /^[\d.]+$/.test(h) || h.indexOf(':') >= 0) return '';
        return '; Domain=' + h;
    }

    // Tell every framed ShellTeam screen to look again (the cockpit, the
    // terminal, the files): they read the same cookie.
    function broadcast(win) {
        var frames = win.document ? win.document.querySelectorAll('iframe') : [];
        for (var i = 0; i < frames.length; i++) {
            try { frames[i].contentWindow.postMessage({ source: 'shellteam-dashboard', kind: 'theme' }, '*'); } catch (e) { /* gone */ }
        }
    }

    function set(c) {
        if (CHOICES.indexOf(c) < 0) throw new Error('unknown theme "' + c + '"');
        document.cookie = COOKIE + '=' + c + '; Path=/; Max-Age=31536000; SameSite=Lax'
            + (location.protocol === 'https:' ? '; Secure' : '') + cookieDomain();
        apply();
        broadcast(window);
    }

    if (media) {
        var onChange = function () { if (choice() === 'device') apply(); };
        if (media.addEventListener) media.addEventListener('change', onChange);
        else if (media.addListener) media.addListener(onChange);
    }
    window.addEventListener('message', function (e) {
        var d = e.data;
        if (!d || d.kind !== 'theme' || d.source !== 'shellteam-dashboard') return;
        apply();
        broadcast(window);   // and to the screens this one frames
    });
    // A tab left open in the background picks up a choice made elsewhere.
    document.addEventListener('visibilitychange', function () { if (!document.hidden) apply(); });

    document.addEventListener('DOMContentLoaded', syncStatusBar);

    window.ShellTeamTheme = { choice: choice, resolved: resolved, set: set, apply: apply };
    apply();
})();
