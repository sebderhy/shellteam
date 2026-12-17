"""SHE-222: "Share to ShellTeam". On a phone, a WhatsApp voice note (or any
file, link or text) is shared from the share sheet to the installed ShellTeam
app and lands in a chat the owner picks, the voice note transcribed.

The phone POSTs the shared files to the manifest's share_target action. A
service worker catches that POST on the phone itself and hands the files to the
dashboard page, so they never depend on a cookie riding a POST made by the
share sheet. Before the worker is installed, the POST reaches the server, which
says to share again (nothing is lost silently).
"""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = ROOT / "frontend" / "static" / "manifest.webmanifest"


def test_the_app_is_a_share_target_for_voice_notes_files_and_text():
    t = json.loads(MANIFEST.read_text())["share_target"]
    assert t["action"] == "/share-target"
    assert t["method"] == "POST" and t["enctype"] == "multipart/form-data"
    p = t["params"]
    assert {p["title"], p["text"], p["url"]} == {"title", "text", "url"}
    (files,) = p["files"]
    assert files["name"] == "files"
    # WhatsApp shares a voice note as audio/ogg (an .opus file).
    assert "audio/*" in files["accept"] and ".opus" in files["accept"]
    assert "image/*" in files["accept"] and "application/pdf" in files["accept"]


def test_the_service_worker_is_served_at_the_root_for_the_whole_app(client):
    r = client.get("/sw.js")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/javascript")
    assert r.headers["cache-control"] == "no-cache"   # a fixed worker reaches phones at once
    assert "/share-target" in r.text


def test_the_service_worker_only_takes_the_share_post():
    sw = (ROOT / "frontend" / "sw.js").read_text()
    # Every other request goes to the network untouched: no caching of the
    # owner's pages or files on the phone.
    assert "respondWith" in sw
    assert "caches.open('shellteam-share')" in sw
    assert "request.method !== 'POST'" in sw and "pathname !== '/share-target'" in sw


def test_a_share_that_reaches_the_server_says_to_share_again(client):
    r = client.post("/share-target", files={"files": ("note.opus", b"x", "audio/ogg")}, follow_redirects=False)
    assert r.status_code == 303
    assert r.headers["location"] == "/?share=retry"


def test_the_dashboard_installs_the_worker_and_hands_shares_to_the_cockpit():
    html = (ROOT / "frontend" / "dashboard.html").read_text()
    assert "navigator.serviceWorker.register('/sw.js'" in html
    assert "kind: 'share'" in html
    # Shared files go to the cockpit's own address, never to '*'.
    assert "new URL(COCKPIT_URL, location.href).origin" in html
