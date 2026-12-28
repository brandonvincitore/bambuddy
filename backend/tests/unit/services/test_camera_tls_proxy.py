"""Tests for the camera TLS proxy and RTSP URL rewriting."""

import asyncio
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from backend.app.services.camera import close_tls_proxy, create_tls_proxy, rewrite_rtsp_request_url

PROXY_URL = b"rtsp://127.0.0.1:45221"
REAL_URL = b"rtsps://192.168.1.100:322"


class TestRewriteRtspRequestUrl:
    """Tests for RTSP request-line URL rewriting."""

    def test_rewrites_describe_request_line(self):
        data = b"DESCRIBE rtsp://127.0.0.1:45221/streaming/live/1 RTSP/1.0\r\nCSeq: 1\r\n\r\n"
        result = rewrite_rtsp_request_url(data, PROXY_URL, REAL_URL)

        assert b"DESCRIBE rtsps://192.168.1.100:322/streaming/live/1 RTSP/1.0\r\n" in result

    def test_rewrites_setup_request_line(self):
        data = b"SETUP rtsp://127.0.0.1:45221/streaming/live/1/trackID=0 RTSP/1.0\r\nCSeq: 3\r\n\r\n"
        result = rewrite_rtsp_request_url(data, PROXY_URL, REAL_URL)

        assert b"SETUP rtsps://192.168.1.100:322/streaming/live/1/trackID=0 RTSP/1.0\r\n" in result

    def test_rewrites_play_request_line(self):
        data = b"PLAY rtsp://127.0.0.1:45221/streaming/live/1 RTSP/1.0\r\nCSeq: 5\r\n\r\n"
        result = rewrite_rtsp_request_url(data, PROXY_URL, REAL_URL)

        assert b"PLAY rtsps://192.168.1.100:322/streaming/live/1 RTSP/1.0\r\n" in result

    def test_preserves_authorization_header(self):
        """Digest auth embeds the URI in a hash — rewriting it breaks auth."""
        data = (
            b"DESCRIBE rtsp://127.0.0.1:45221/streaming/live/1 RTSP/1.0\r\n"
            b"CSeq: 2\r\n"
            b'Authorization: Digest username="bblp", '
            b'uri="rtsp://127.0.0.1:45221/streaming/live/1", '
            b'response="abc123"\r\n'
            b"\r\n"
        )
        result = rewrite_rtsp_request_url(data, PROXY_URL, REAL_URL)

        # Request line IS rewritten
        assert b"DESCRIBE rtsps://192.168.1.100:322/streaming/live/1 RTSP/1.0\r\n" in result
        # Authorization header is NOT rewritten
        assert b'uri="rtsp://127.0.0.1:45221/streaming/live/1"' in result
        assert b'response="abc123"' in result

    def test_no_rewrite_on_non_rtsp_data(self):
        """Binary RTP data and other non-RTSP data should pass through unchanged."""
        # Interleaved RTP data (starts with $)
        data = b"$\x00\x00\x10" + b"\x00" * 16
        result = rewrite_rtsp_request_url(data, PROXY_URL, REAL_URL)
        assert result == data

    def test_no_rewrite_on_empty_data(self):
        assert rewrite_rtsp_request_url(b"", PROXY_URL, REAL_URL) == b""

    def test_only_first_rtsp_line_rewritten(self):
        """If somehow multiple RTSP/1.0 lines exist, only the first is rewritten."""
        data = (
            b"DESCRIBE rtsp://127.0.0.1:45221/streaming/live/1 RTSP/1.0\r\n"
            b"CSeq: 1\r\n"
            b"X-Custom: rtsp://127.0.0.1:45221/other RTSP/1.0\r\n"
            b"\r\n"
        )
        result = rewrite_rtsp_request_url(data, PROXY_URL, REAL_URL)

        lines = result.split(b"\r\n")
        # First line rewritten
        assert lines[0] == b"DESCRIBE rtsps://192.168.1.100:322/streaming/live/1 RTSP/1.0"
        # Hypothetical other line NOT rewritten
        assert lines[2] == b"X-Custom: rtsp://127.0.0.1:45221/other RTSP/1.0"

    def test_preserves_crlf_structure(self):
        data = b"DESCRIBE rtsp://127.0.0.1:45221/streaming/live/1 RTSP/1.0\r\nCSeq: 1\r\n\r\n"
        result = rewrite_rtsp_request_url(data, PROXY_URL, REAL_URL)

        # Must still end with double CRLF (empty line terminates headers)
        assert result.endswith(b"\r\n\r\n")
        # Must have CSeq intact
        assert b"CSeq: 1\r\n" in result


class TestCreateTlsProxy:
    """Tests for TLS proxy server lifecycle."""

    async def test_proxy_returns_port_and_server(self):
        """Verify proxy creates a listening server on an ephemeral port."""
        # Use a non-routable target — we just test the server starts, not the TLS connection
        port, server = await create_tls_proxy("192.0.2.1", 322)

        assert isinstance(port, int)
        assert port > 0
        assert server.is_serving()

        server.close()
        await server.wait_closed()

    async def test_proxy_accepts_connection(self):
        """Verify proxy accepts TCP connections (TLS to target will fail, but accept works)."""
        port, server = await create_tls_proxy("192.0.2.1", 322)

        try:
            # Connect to the proxy — it should accept the connection
            reader, writer = await asyncio.wait_for(
                asyncio.open_connection("127.0.0.1", port),
                timeout=2.0,
            )
            # The proxy will try to connect to 192.0.2.1:322 (non-routable), fail,
            # and close our connection. That's expected.
            writer.close()
            await writer.wait_closed()
        except (ConnectionError, TimeoutError):
            pass  # Expected — target is unreachable

        server.close()
        await server.wait_closed()

    async def test_proxy_cleanup(self):
        """Verify proxy stops serving after close."""
        port, server = await create_tls_proxy("192.0.2.1", 322)
        assert server.is_serving()

        server.close()
        await server.wait_closed()

        assert not server.is_serving()


@pytest.mark.parametrize("closed_peer", ["printer", "viewer"])
async def test_tls_proxy_absorbs_closed_transport(closed_peer):
    """uvloop raises RuntimeError when either peer disappears during a write."""
    request = b"DESCRIBE " + PROXY_URL + b"/streaming/live/1 RTSP/1.0\r\n\r\n"
    viewer, printer = MagicMock(), MagicMock()
    for peer in (viewer, printer):
        peer.read = AsyncMock(side_effect=[request, b""])
        peer.drain = AsyncMock()
        peer.is_closing.return_value = False
    closed = printer if closed_peer == "printer" else viewer
    closed.write.side_effect = RuntimeError("transport closed")

    with patch("asyncio.start_server", new_callable=AsyncMock) as start:
        start.return_value = MagicMock()
        start.return_value.sockets[0].getsockname.return_value = ("127.0.0.1", 45221)
        start.return_value.wait_closed = AsyncMock()
        _, server = await create_tls_proxy("192.168.1.100", 322)
        handle = start.call_args.args[0]
    try:
        with patch("asyncio.open_connection", new_callable=AsyncMock, return_value=(printer, printer)):
            await handle(viewer, viewer)
        printer.write.assert_called_once_with(request.replace(PROXY_URL, REAL_URL))
        viewer.write.assert_called_once_with(request)
        closed.close.assert_called()
    finally:
        await close_tls_proxy(server)
