"""SHE-254: a 21.6 MB frame closed the cockpit's socket at 20 MB, silently, and the page looped."""

import asyncio
import logging

import pytest
import websockets
from unittest.mock import AsyncMock, patch

from api.routers import proxy
from tests.test_proxy import _ws_scope


async def _through_the_proxy(size: int) -> list[dict]:
    async def app(ws):
        await ws.send("x" * size)
        await ws.wait_closed()

    sent, arrived = [], asyncio.Event()

    async def send(msg):
        sent.append(msg)
        if msg["type"] in ("websocket.send", "websocket.close"):
            arrived.set()

    async def receive():
        if not any(m["type"] == "websocket.accept" for m in sent):
            return {"type": "websocket.connect"}
        await arrived.wait()
        return {"type": "websocket.disconnect", "code": 1000}

    async with websockets.serve(app, "127.0.0.1", 0, max_size=None) as server:
        port = server.sockets[0].getsockname()[1]
        proxy.ports._public_ports["owner-1"] = {port}
        try:
            with patch("api.routers.proxy.resolve_username_owner", new_callable=AsyncMock,
                       return_value=("127.0.0.1", "owner-1")):
                await asyncio.wait_for(proxy.proxy_websocket(
                    _ws_scope(f"alice-{port}.localhost", path="/ws", cookies={}, forwarded_for="203.0.113.99"),
                    receive, send), 20)
        finally:
            proxy.ports._public_ports.pop("owner-1", None)
    return sent


@pytest.mark.asyncio
async def test_a_frame_over_20_mb_arrives():
    sent = await _through_the_proxy(21_573_075)
    assert [len(m["text"]) for m in sent if m["type"] == "websocket.send"] == [21_573_075]


@pytest.mark.asyncio
async def test_a_frame_over_the_limit_is_named_in_the_log(monkeypatch, caplog):
    monkeypatch.setattr(proxy, "WS_MAX_FRAME", 1000)
    with caplog.at_level(logging.WARNING, logger=proxy.log.name):
        await _through_the_proxy(5000)
    assert "too big" in caplog.text
