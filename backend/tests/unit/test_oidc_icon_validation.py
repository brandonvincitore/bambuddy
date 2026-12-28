"""Unit tests for the icon_url Pydantic validator (#1333).

Mirrors the issuer_url validator pattern: HTTPS-only + private/loopback/
link-local IP literals rejected. Hostname-based URLs are accepted without
DNS resolution (deliberate, see _validate_issuer_url).
"""

import pytest

from backend.app.schemas.auth import OIDCProviderCreate


def _make_payload(icon_url: str | None) -> dict:
    """Minimal valid OIDCProviderCreate payload with the given icon_url."""
    return {
        "name": "Test",
        "issuer_url": "https://idp.example.com",
        "client_id": "client",
        "client_secret": "secret",
        "icon_url": icon_url,
    }


def test_icon_url_none_accepted():
    OIDCProviderCreate(**_make_payload(None))


def test_icon_url_valid_https_accepted():
    OIDCProviderCreate(**_make_payload("https://example.com/icon.png"))


def test_icon_url_hostname_accepted_no_dns():
    # "localhost" is a hostname, not a bare IP — DNS resolution is deliberately
    # not performed here (matches _validate_issuer_url policy). The runtime
    # SSRF guard (assert_safe_public_https_url) handles the bare-IP cases
    # again; hostnames are caught only by the IDP-itself-misconfigured path.
    OIDCProviderCreate(**_make_payload("https://idp.internal.corp/icon.png"))


@pytest.mark.parametrize(
    ("url", "pattern"),
    [
        pytest.param("http://example.com/icon.png", "icon_url must start with https", id="http"),
        # Pydantic passes the empty string to the validator without coercing it to None.
        pytest.param("", "icon_url must start with https", id="empty"),
        pytest.param("https://192.168.1.1/icon.png", "private", id="private-192"),
        pytest.param("https://10.0.0.5/icon.png", "private", id="private-10"),
        pytest.param("https://172.16.0.1/icon.png", "private", id="private-172"),
        pytest.param("https://127.0.0.1/icon.png", "loopback", id="loopback"),
        # This address qualifies as both cloud metadata and link-local.
        pytest.param("https://169.254.169.254/icon.png", "cloud metadata|link-local", id="link-local-metadata"),
        # The schema applies the same checks as the fetch-time guard.
        pytest.param("https://2130706433/icon.png", "numeric-encoded", id="decimal-ip"),
        pytest.param("https://0x7f000001/icon.png", "numeric-encoded", id="hex-ip"),
        pytest.param("https://100.100.100.200/icon.png", "cloud metadata", id="alibaba-metadata"),
        pytest.param("https://0.0.0.0/icon.png", "unspecified", id="unspecified"),
        pytest.param("https://224.0.0.1/icon.png", "multicast", id="multicast"),
        # Unwraps to private IPv4.
        pytest.param("https://[::ffff:192.168.1.1]/icon.png", "private", id="mapped-private"),
    ],
)
def test_icon_url_rejects_unsafe_values(url, pattern):
    with pytest.raises(ValueError, match=pattern):
        OIDCProviderCreate(**_make_payload(url))
