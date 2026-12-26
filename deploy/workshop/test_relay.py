import hashlib
import hmac
import json
import unittest
from unittest.mock import patch
from uuid import uuid4

import relay


class DeliveryTest(unittest.TestCase):
    def setUp(self):
        self.config = {
            "hook_path": "/test",
            "bambuddy": "http://example.invalid",
            "delivery_key": "delivery-only",
            "signing_key": "test-only",
        }
        self.event = {"request_id": str(uuid4()), "event_id": str(uuid4())}
        self.waiting = (200, None, json.dumps([self.event]).encode())

    @patch("relay.exchange")
    def test_ack_only_accepted_or_duplicate(self, send):
        for outcome in ("accepted", "duplicate", "filtered", None):
            send.reset_mock()
            send.side_effect = [self.waiting, (202, outcome, b""), (204, None, b"")]
            result = relay.deliver(self.config, 1234)
            _, _, path, headers, body = send.call_args_list[1].args
            self.assertEqual(path, "/test")
            self.assertEqual(json.loads(body), self.event)
            self.assertNotIn("X-API-Key", headers)
            self.assertEqual(
                headers["X-Hub-Signature-256"], "sha256=" + hmac.new(b"test-only", body, hashlib.sha256).hexdigest()
            )
            if outcome in ("accepted", "duplicate"):
                self.assertEqual(result, "delivered")
                self.assertEqual(send.call_count, 3)
                self.assertEqual(send.call_args.args[2], relay.DELIVERY + "/" + self.event["request_id"])
            else:
                self.assertEqual(result, "waiting")
                self.assertEqual(send.call_count, 2)

    @patch("relay.exchange")
    def test_unavailable_or_idle(self, send):
        for status, body, result in [(401, b"", "unavailable"), (200, b"[]", "idle")]:
            send.reset_mock()
            send.return_value = (status, None, body)
            self.assertEqual(relay.deliver(self.config, 1234), result)
            self.assertEqual(send.call_count, 1)

    @patch("relay.exchange")
    def test_untrusted_input(self, send):
        for bad in ({"prompt": "hello"}, {"request_id": "../path"}):
            send.reset_mock()
            send.return_value = (200, None, json.dumps([{**self.event, **bad}]).encode())
            with self.assertRaises(ValueError):
                relay.deliver(self.config, 1234)
            self.assertEqual(send.call_count, 1)
