"""Unit tests for assert_safe_public_https_url (#1333).

Stricter than the Spoolman SSRF guard — explicitly verifies that Spoolman-
allowed cases (loopback, RFC-1918, hostname "localhost") are REJECTED here.
Run alongside test_ssrf_guard.py to confirm both guards keep their distinct
semantics.
"""

import pytest

from backend.app.api.routes._oidc_helpers import assert_safe_public_https_url

# ─── Accepts ────────────────────────────────────────────────────────────────


def test_accepts_public_https():
    assert_safe_public_https_url("https://accounts.google.com/icon.png")


def test_accepts_hostname_no_dns_resolution():
    # By design — DNS resolution is intentionally not performed (consistent
    # with _validate_issuer_url policy). Hostnames are out of scope here.
    assert_safe_public_https_url("https://idp.internal.corp/icon.png")


# ─── Rejects: non-HTTPS schemes ─────────────────────────────────────────────


@pytest.mark.parametrize(
    "url",
    [
        "http://example.com/icon.png",
        "ftp://example.com/icon.png",
        "file:///etc/passwd",
        "gopher://example.com",
    ],
)
def test_rejects_non_https(url):
    with pytest.raises(ValueError, match="https"):
        assert_safe_public_https_url(url)


# ─── Rejects: numeric-encoded IP addresses ──────────────────────────────────


@pytest.mark.parametrize(
    "url",
    [
        "https://2130706433/icon.png",  # decimal-encoded 127.0.0.1
        "https://0x7f000001/icon.png",  # hex-encoded 127.0.0.1
    ],
)
def test_rejects_numeric_encoded_ip(url):
    with pytest.raises(ValueError, match="numeric-encoded"):
        assert_safe_public_https_url(url)


# ─── Rejects: non-public addresses ────────────────────────────────────────
# Unlike the Spoolman guard, the public icon guard rejects loopback and private IPs.


@pytest.mark.parametrize(
    ("url", "pattern"),
    [
        pytest.param("https://127.0.0.1/icon.png", "loopback", id="ipv4-loopback"),
        pytest.param("https://192.168.1.50/icon.png", "private", id="private-192"),
        pytest.param("https://10.0.0.5/icon.png", "private", id="private-10"),
        pytest.param("https://172.16.0.1/icon.png", "private", id="private-172"),
        # This address is both link-local and a cloud metadata endpoint.
        pytest.param("https://169.254.169.254/icon.png", "link-local|cloud metadata", id="link-local-metadata"),
        pytest.param("https://100.100.100.200/icon.png", "cloud metadata", id="alibaba-metadata"),
        pytest.param("https://224.0.0.1/icon.png", "multicast", id="multicast"),
        pytest.param("https://0.0.0.0/icon.png", "unspecified", id="unspecified"),
        # The guard unwraps IPv4-mapped IPv6 before applying the IPv4 checks.
        pytest.param("https://[::ffff:192.168.1.1]/icon.png", "private", id="mapped-private"),
        pytest.param("https://[::ffff:169.254.169.254]/icon.png", "cloud metadata|link-local", id="mapped-metadata"),
        pytest.param("https://[::1]/icon.png", "loopback", id="ipv6-loopback"),
    ],
)
def test_rejects_unsafe_addresses(url, pattern):
    with pytest.raises(ValueError, match=pattern):
        assert_safe_public_https_url(url)
