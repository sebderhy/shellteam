"""SHE-226: on a machine other people can log in to, loopback is not private.

Three doors any local account could walk through before:
  * the control plane skipped the sign-in for a request from the box's own
    address ("in-box trust");
  * the cockpit never checked who was asking (the proxy now proves itself to
    it with the box's internal secret);
  * the file server listened on a loopback port (now a unix socket only the
    owner can open).
"""

import asyncio
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
import respx

from api import config
from api.routers import proxy
from api.routers.proxy import proxy_subdomain, proxy_websocket, serve_owner_file
from api.services import internal_auth
from tests._owner_session import session_token

SECRET = "test-internal-ai-secret"
COCKPIT = config.AI_CHAT_PORT_NUM
REPO = Path(__file__).resolve().parents[1]


def _request(host, *, cookies=None, headers=None, method="GET", client_ip="127.0.0.1", body=b""):
    request = MagicMock()
    request.headers = {"host": host, **(headers or {})}
    request.cookies = cookies or {}
    request.method = method
    request.url = MagicMock(query="", scheme="http")
    request.query_params = {}
    request.body = AsyncMock(return_value=body)
    request.client = SimpleNamespace(host=client_ip)
    return request


@pytest.fixture(autouse=True)
def _no_port_is_public(monkeypatch):
    # Other tests leave ports marked public in the module-level registry.
    monkeypatch.setattr(proxy.ports, "is_port_public", lambda owner, port: False)


def _owner_resolves():
    return patch(
        "api.routers.proxy.resolve_username_owner",
        new_callable=AsyncMock,
        return_value=("127.0.0.1", config.OWNER_ID),
    )


class TestNoTrustByAddress:
    @pytest.mark.asyncio
    @respx.mock
    async def test_a_local_request_with_no_sign_in_does_not_reach_an_app(self):
        app = respx.get("http://127.0.0.1:3000/").mock(return_value=httpx.Response(200))
        with _owner_resolves():
            resp = await proxy_subdomain(_request("alice-3000.localhost"), "")
        assert resp.status_code == 401
        assert not app.called

    @pytest.mark.asyncio
    @respx.mock
    async def test_a_local_request_with_no_sign_in_does_not_reach_the_cockpit(self):
        cockpit = respx.get(f"http://127.0.0.1:{COCKPIT}/app.js").mock(return_value=httpx.Response(200))
        with _owner_resolves():
            resp = await proxy_subdomain(_request(f"alice-{COCKPIT}.localhost"), "app.js")
        assert resp.status_code == 401
        assert not cockpit.called

    @pytest.mark.asyncio
    async def test_a_local_socket_with_no_sign_in_is_closed(self):
        scope = {
            "type": "websocket", "path": "/ws/shell", "query_string": b"",
            "headers": [(b"host", f"alice-{COCKPIT}.localhost".encode())],
            "client": ("127.0.0.1", 50000),
        }
        sent = []

        async def receive():
            return {"type": "websocket.connect"}

        async def send(msg):
            sent.append(msg)

        connect = MagicMock(side_effect=ConnectionRefusedError("never reached"))
        with _owner_resolves(), patch("api.routers.proxy.websockets.connect", connect):
            await proxy_websocket(scope, receive, send)
        assert not connect.called
        assert any(m.get("type") == "websocket.close" and m.get("code") == 1008 for m in sent)


class TestTheProxyProvesItselfToTheCockpit:
    def test_a_client_cannot_send_the_secret_header_itself(self):
        request = _request("alice-3000.localhost", headers={"X-Shellteam-Internal": "guess", "accept": "*/*"})
        forwarded = proxy._sanitize_forwarded_headers(request)
        assert "X-Shellteam-Internal" not in forwarded
        assert forwarded["accept"] == "*/*"

    @pytest.mark.asyncio
    @respx.mock
    async def test_the_cockpit_gets_the_secret_and_an_app_never_does(self):
        cockpit = respx.get(f"http://127.0.0.1:{COCKPIT}/app.js").mock(return_value=httpx.Response(200))
        app = respx.get("http://127.0.0.1:3000/").mock(return_value=httpx.Response(200))
        cookies = {"shellteam_token": session_token()}
        with _owner_resolves():
            await proxy_subdomain(_request(f"alice-{COCKPIT}.localhost", cookies=cookies), "app.js")
            await proxy_subdomain(_request("alice-3000.localhost", cookies=cookies), "")
        assert cockpit.calls.last.request.headers["x-shellteam-internal"] == SECRET
        assert "x-shellteam-internal" not in app.calls.last.request.headers

    def test_socket_headers_carry_the_secret_to_the_cockpit_only(self):
        assert proxy._own_service_headers(COCKPIT) == {internal_auth.INTERNAL_HEADER: SECRET}
        assert proxy._own_service_headers(3000) == {}

    @pytest.mark.asyncio
    @respx.mock
    async def test_the_editor_file_api_goes_straight_to_the_cockpit(self):
        """It used to pass through the file server, which marked it with a
        header anyone on loopback could send."""
        route = respx.post(f"http://127.0.0.1:{COCKPIT}/_api/write").mock(return_value=httpx.Response(200, json={}))
        request = _request(
            "localhost", method="POST", body=b"{}",
            cookies={"shellteam_token": session_token()},
            headers={"origin": "http://localhost", "content-type": "application/json"},
        )
        resp = await serve_owner_file(request, "_api/write")
        assert resp.status_code == 200
        sent = route.calls.last.request.headers
        assert sent["x-shellteam-internal"] == SECRET
        assert sent["x-forwarded-by"] == "control-plane"
        # The control plane checked the Origin and vouches; the cockpit's own
        # cross-site gate would refuse the dashboard's (caught in a live run).
        assert "origin" not in sent


class TestTheFileServerIsASocketOnlyTheOwnerOpens:
    @pytest.mark.asyncio
    async def test_files_are_fetched_over_the_unix_socket(self, tmp_path, monkeypatch):
        sock = tmp_path / "files.sock"
        seen = []

        async def handle(reader, writer):
            seen.append((await reader.readuntil(b"\r\n\r\n")).decode())
            writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nhello")
            await writer.drain()
            writer.close()

        server = await asyncio.start_unix_server(handle, path=str(sock))
        monkeypatch.setattr(proxy, "FILES_SOCKET", str(sock))
        try:
            request = _request("localhost", cookies={"shellteam_token": session_token()})
            resp = await serve_owner_file(request, "notes/a.txt")
        finally:
            server.close()
            await server.wait_closed()
        assert resp.status_code == 200 and resp.body == b"hello"
        assert seen and seen[0].startswith("GET /notes/a.txt ")

    def test_the_socket_lives_in_the_owners_runtime_dir(self):
        assert config.FILES_SOCKET.endswith("/shellteam/files.sock")
        nginx = (REPO / "deploy/nginx/shellteam.conf").read_text()
        assert "listen unix:@FILES_SOCKET@" in nginx
        assert "127.0.0.1" not in "\n".join(l for l in nginx.splitlines() if l.strip().startswith("listen"))
        assert "proxy_pass" not in nginx  # no route from the file server into the cockpit
        unit = (REPO / "deploy/systemd/shellteam-nginx.service").read_text()
        assert "mkdir -p -m 700 %t/shellteam" in unit


class TestInBoxCallersPresentTheSecret:
    def test_every_control_plane_call_into_the_cockpit_uses_the_one_helper(self):
        for rel in ("api/routers/computers.py", "api/routers/mirror.py"):
            src = (REPO / rel).read_text()
            assert "cockpit_headers()" in src, rel
