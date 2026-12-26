"""Deliver one waiting Make event from Bambuddy to the local T3 host.

One launchd invocation, no long-running process. The delivery key can only
list/acknowledge opaque event IDs. T3 verifies the signature and deduplicates
by event ID. A lost response leaves the event available for the next wake.
"""

import hashlib
import hmac
import http.client
import json
import sys
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID

ROOT = Path(__file__).resolve().parent
RUNTIME = Path.home() / ".t3/userdata/server-runtime.json"
DELIVERY = "/api/v1/library/workshop/delivery"


def exchange(conn, method, path, headers, body=None):
    try:
        conn.request(method, path, body=body, headers=headers)
        response = conn.getresponse()
        return response.status, response.getheader("x-t3-hook-outcome"), response.read(4096)
    finally:
        conn.close()


def forward(config, port, event):
    # Only a pair of canonical UUIDs crosses this boundary. In particular
    # neither the prompt nor the source URL is part of the webhook message.
    payload = {field: str(UUID(event[field])) for field in ("request_id", "event_id")}
    if event != payload:
        raise ValueError("Unexpected delivery")
    body = json.dumps(payload, separators=(",", ":")).encode()
    signature = hmac.new(config["signing_key"].encode(), body, hashlib.sha256).hexdigest()
    status, outcome, _ = exchange(
        http.client.HTTPConnection("127.0.0.1", port, timeout=20),
        "POST",
        config["hook_path"],
        {"Content-Type": "application/json", "X-Hub-Signature-256": "sha256=" + signature},
        body,
    )
    return status == 202 and outcome in ("accepted", "duplicate")


def deliver(config, port):
    url = urlsplit(config["bambuddy"])
    if url.scheme not in ("http", "https") or not url.hostname:
        raise ValueError("Invalid origin")
    client = http.client.HTTPSConnection if url.scheme == "https" else http.client.HTTPConnection
    headers = {"X-API-Key": config["delivery_key"], "Content-Type": "application/json"}
    status, _, body = exchange(client(url.hostname, url.port, timeout=8), "GET", DELIVERY, headers)
    if status != 200:
        return "unavailable"
    pending = json.loads(body)
    if pending == []:
        return "idle"
    if not isinstance(pending, list) or len(pending) != 1:
        return "invalid"
    event = pending[0]
    if not forward(config, port, event):
        return "waiting"
    status, _, _ = exchange(
        client(url.hostname, url.port, timeout=8),
        "POST",
        DELIVERY + "/" + event["request_id"],
        headers,
        json.dumps({"event_id": event["event_id"]}).encode(),
    )
    return "delivered" if status == 204 else "retry"


def main():
    try:
        config = json.loads((ROOT / "connection.json").read_bytes())
        runtime = json.loads(RUNTIME.read_bytes())
        outcome = deliver(config, int(runtime["port"]))
    except (OSError, KeyError, TypeError, ValueError, AttributeError, http.client.HTTPException):
        # An offline Mac, sleeping T3 or an interrupted download is normal.
        # Never log request data, credentials or the private webhook path.
        outcome = "offline"
    if sys.stdout.isatty():
        print(outcome)
    return 0 if outcome in ("idle", "delivered") else 1


if __name__ == "__main__":
    sys.exit(main())
