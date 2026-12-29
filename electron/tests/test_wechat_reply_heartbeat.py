import json
import os
import socket
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "wechat-runtime"))
import wechat_replies as replies
import wechat_service as service

REQUEST = {"binding": "a" * 64, "validateKnowledgeReply": "b" * 64}


class ReplyHeartbeatTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(dir="/tmp")
        self.addCleanup(folder.cleanup)
        self.runtime = Path(folder.name) / "listener"
        self.runtime.mkdir(mode=0o700)

    def serve(self, delay):
        path = self.runtime / replies.CLOUD_SOCKET
        server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.addCleanup(server.close)
        server.bind(os.fspath(path))
        os.chmod(path, 0o600)
        server.listen(1)

        def answer():
            connection, _ = server.accept()
            with connection:
                while connection.recv(4096):
                    pass
                time.sleep(delay)
                try:
                    connection.sendall(b'{"valid":true}\n')
                except OSError:
                    pass
        thread = threading.Thread(target=answer, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 3)

    def test_a_listener_waiting_for_a_long_reply_is_not_taken_for_a_stuck_one(self):
        service.write_status(self.runtime, "running", private="ready", pending=2)
        path = self.runtime / service.STATUS_FILE
        old = json.loads(path.read_text())
        path.write_text(json.dumps({**old, "heartbeat_at": time.time() - 190}))
        self.serve(1.0)
        with patch.object(replies, "HEARTBEAT_SECONDS", 0.2):
            self.assertEqual(replies._host_reply(self.runtime, REQUEST, timeout=5, response_limit=128), {"valid": True})
        status = service.read_status(self.runtime, stale_after=30)
        self.assertFalse(status["stale"])
        # Only the clock moved: what it reported about the conversations is unchanged.
        self.assertEqual((status["state"], status["private"], status["pending"]), ("running", "ready", 2))

    def test_the_wait_still_ends_at_its_limit(self):
        self.serve(1.5)
        started = time.monotonic()
        with self.assertRaises(TimeoutError):
            replies._host_reply(self.runtime, REQUEST, timeout=0.6, response_limit=128)
        self.assertLess(time.monotonic() - started, 1.4)

    def test_another_listener_or_a_stopped_one_is_never_kept_alive(self):
        self.assertFalse(service.refresh_heartbeat(self.runtime))
        service.write_status(self.runtime, "stopped")
        self.assertFalse(service.refresh_heartbeat(self.runtime))
        service.write_status(self.runtime, "running")
        path = self.runtime / service.STATUS_FILE
        path.write_text(json.dumps({**json.loads(path.read_text()), "pid": os.getpid() + 1}))
        self.assertFalse(service.refresh_heartbeat(self.runtime))

    def test_the_listener_outwaits_every_budget_of_the_app(self):
        source = (Path(__file__).resolve().parents[1] / "src/main/channels/wechat/wechat-cloud.ts").read_text()
        self.assertIn("onThisMac: { assistant: 600_000, group: 300_000, simple: 240_000 }", source)
        self.assertGreaterEqual(replies.PRIVATE_REPLY_TIMEOUT, 600 + 30)
        self.assertGreaterEqual(replies.GROUP_REPLY_TIMEOUT, 300 + 30)


if __name__ == "__main__":
    unittest.main()
