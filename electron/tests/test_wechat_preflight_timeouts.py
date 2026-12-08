"""Synthetic timeouts retain the real title/capture/OCR and durable send boundaries.

No guest, OCR executable, desktop input or provider is invoked by these tests.
The two home-derived VM paths are patched even when vm_operation is replaced.
"""
from contextlib import ExitStack, nullcontext
from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "wechat-runtime"))

import vm_console as ui
import wechat_listener as listener
from wechat_messages import VisibleMessage
from wechat_state import WeChatState


class PreflightTimeoutTest(unittest.TestCase):
    binding, event_id = "f" * 64, "e" * 64
    answer = "Synthetic prepared reply"
    fingerprint = "a" * 64

    def setUp(self):
        folder = TemporaryDirectory(prefix="wechat-timeout-")
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.root.chmod(0o700)
        self.path = self.root / "frame.png"
        self.database = self.root / "ledger.sqlite"
        self.settings = {
            "account_name": "Fixture account", "window_class": "wechat",
            "window": [0, 0, 120, 100], "size": [120, 100],
            "targets": {"private": {"title": "Fixture owner"}},
            "ocr": str(self.root / "fixture-ocr"), "header": [0, 0, 120, 10],
            "chat": [0, 10, 120, 40], "draft": [20, 50, 50, 28],
            "draft_click": [25, 55], "send": [60, 51, 40, 20], "send_click": [82, 63],
        }
        (self.root / "owner.json").write_text(json.dumps({
            "account": self.settings["account_name"], "title": "Fixture owner",
            "fingerprint": self.fingerprint,
        }), encoding="utf-8")
        frame = BytesIO()
        Image.new("RGB", (120, 100), (247, 247, 247)).save(frame, format="PNG")
        self.png = frame.getvalue()
        self.ocr_calls = 0
        self.process_timeouts = []
        self.quote_menu = False
        self.timeout_at = set()
        self.clicks = []
        self.click_timeout = False
        self.original_owner_fingerprint = listener.owner_fingerprint
        self.original_open_quote = ui.open_quote
        self.state = WeChatState(self.database)
        self.addCleanup(lambda: self.state.db.close())
        observed = {"text": "Synthetic incoming message", "sender": "Fixture owner",
                    "database": {"account_id": "fixture", "conversation_id": "owner", "target": "private"}}
        with self.state.db:
            self.state.db.execute("INSERT INTO wechat_occurrences VALUES (?, ?, 1, ?, 'pending', NULL)",
                                  (self.event_id, self.binding, json.dumps(observed)))
            self.state.db.execute("INSERT INTO wechat_transcript_scopes VALUES (?, 'private', 'fixture')", (self.binding,))
        self.assertTrue(self.state.prepare(self.event_id, self.answer))
        self.guard, self.eligible = listener.QueueGuard(), {}
        self.incoming = VisibleMessage("incoming", "Fixture owner", observed["text"], False, False, (5, 15, 40, 20))
        self.outgoing = VisibleMessage("outgoing", "Fixture account", self.answer, False, False, (30, 30, 60, 20))
        stack = self.enterContext(ExitStack())
        # Keep real Path.home()/HOME; neither default VM path may escape this fixture.
        stack.enter_context(patch.object(ui, "SSH_CONFIG", self.root / "ssh.config"))
        stack.enter_context(patch.object(ui, "VM_LOCK_PATH", self.root / "desktop.lock"))
        self.process = stack.enter_context(patch.object(subprocess, "run", side_effect=self.fake_process))
        for name in ("Popen", "call", "check_call", "check_output"):
            stack.enter_context(patch.object(subprocess, name, side_effect=AssertionError("Unexpected process launch")))
        self.inputs = {name: stack.enter_context(patch.object(ui, name))
                       for name in ("click", "paste", "clear_clipboard", "open_quote", "refocus_wechat", "focus_wechat_editor")}
        self.click_send = stack.enter_context(patch.object(ui, "click_send", side_effect=self.synthetic_click))
        stack.enter_context(patch.object(ui, "vm_operation", side_effect=nullcontext))
        stack.enter_context(patch.object(ui.time, "sleep"))
        stack.enter_context(patch.object(ui, "active_window_id", return_value=123))
        stack.enter_context(patch.object(ui, "sticker_editor_ready", return_value=True))
        stack.enter_context(patch.object(ui, "read_draft", return_value=self.answer))
        stack.enter_context(patch.object(ui, "conversation_messages", side_effect=lambda *_: (
            (self.incoming, self.outgoing) if self.clicks else (self.incoming,))))
        stack.enter_context(patch.object(listener, "owner_fingerprint", return_value=self.fingerprint))
        for name, value in (("is_paused", False), ("reply_route_matches", True), ("database_event_allowed", True),
                            ("database_message_bubble", None), ("database_receipt", None), ("prepared_sticker", None),
                            ("log", None), ("log_failure", None)):
            stack.enter_context(patch.object(listener, name, return_value=value))

    def fake_process(self, args, **options):
        """Only a read-only synthetic capture or configured synthetic OCR is admissible."""
        self.process_timeouts.append((args[0], len(args), options.get("timeout")))
        if args[0] == "/usr/bin/ssh":
            self.assertEqual(args[1:4], ["-F", str(self.root / "ssh.config"), ui.SSH_HOST])
            self.assertIn("import -window root png:-", args[-1])
            for forbidden in (" click ", "mousedown", "mouseup", "xdotool key", "xclip"):
                self.assertNotIn(forbidden, args[-1])
            self.assertIsNone(options.get("input"))
            return subprocess.CompletedProcess(args, 0, stdout=self.png, stderr=b"")
        if args[0] == self.settings["ocr"]:
            self.ocr_calls += 1
            if self.ocr_calls in self.timeout_at:
                raise subprocess.TimeoutExpired(args, options.get("timeout", 8))
            line = ({"text": "Quote", "x": 20, "y": 25, "width": 40, "height": 8}
                    if self.quote_menu and len(args) > 2 else
                    {"text": "Fixture owner", "x": 5, "y": 1, "width": 80, "height": 8})
            return subprocess.CompletedProcess(args, 0, stdout=json.dumps([line]).encode(), stderr=b"")
        raise AssertionError("Unexpected subprocess; real execution is forbidden")

    def synthetic_click(self, *_args):
        self.clicks.append(self.answer)
        if self.click_timeout:
            raise subprocess.TimeoutExpired("synthetic click boundary", 8)

    def deliver(self, **options):
        event, = self.state.pending(self.binding)
        return listener.deliver(self.state, self.binding, "private", event, self.settings, self.path, self.root, **options)

    def assert_no_input(self):
        for operation in self.inputs.values():
            operation.assert_not_called()
        self.click_send.assert_not_called()
        self.assertEqual(self.clicks, [])

    def assert_prepared(self):
        event, = self.state.pending(self.binding)
        self.assertEqual((event.id, event.status, event.reply), (self.event_id, "prepared", self.answer))
        self.assertEqual(self.state.uncertain(self.binding), ())

    def test_configured_ocr_timeout_is_diagnostic_before_any_input(self):
        self.timeout_at = {1}
        try:
            with self.assertRaises(ui.DiagnosticTestError) as failure:
                ui.open_target(self.settings, self.path, "private")
            self.assertEqual(failure.exception.code, "send_ocr_failed")
        finally:
            self.assert_no_input()
            self.assert_prepared()

    def test_initial_target_ocr_timeout_is_preflight_blocked(self):
        self.timeout_at = {1}
        try:
            self.assertEqual(self.deliver(), "send_preflight_blocked")
        finally:
            self.assert_no_input()
            self.assert_prepared()

    def test_initial_owner_verification_ocr_timeout_is_preflight_blocked(self):
        # open_target succeeds. Real verify_owner/owner_profile times out in its
        # initial title capture, before opening the native details or profile.
        self.timeout_at = {2}
        with patch.object(listener, "owner_fingerprint", side_effect=self.original_owner_fingerprint):
            try:
                self.assertEqual(self.deliver(), "send_preflight_blocked")
            finally:
                self.assert_no_input()
                self.assert_prepared()
                self.assertEqual(self.ocr_calls, 2)

    def test_transient_preflight_failure_keeps_the_same_reply_and_clicks_once(self):
        self.timeout_at = {1}
        escaped = None
        try:
            first = self.deliver()
        except (ui.TestError, subprocess.SubprocessError) as error:
            # Continue the recovery half on the old implementation, then expose
            # its escaped exception as RED instead of losing the recovery proof.
            escaped, first = error, "escaped_preflight_exception"
        self.assert_no_input()
        self.assert_prepared()
        self.guard.settle(self.state, self.binding, "private", self.event_id, first, self.eligible, now=0)
        self.assertEqual(self.deliver(), "ready")
        self.guard.settle(self.state, self.binding, "private", self.event_id, "ready", self.eligible, now=1)
        self.assertEqual(self.clicks, [self.answer])
        self.assertFalse(self.state.pending(self.binding))
        self.assertFalse(self.state.uncertain(self.binding))
        self.assertEqual(self.state.history(self.binding)[-1], {"role": "assistant", "text": self.answer})
        self.assertEqual(self.guard.retries.failures, {})
        self.assertIsNone(escaped, "Initial preflight escaped instead of being classified")
        self.assertEqual(first, "send_preflight_blocked")

    def test_ocr_budget_covers_all_three_entry_points_without_extending_ssh(self):
        # Exercise the real full-frame reader and both direct cropped OCR paths.
        # CSS/source text or the value of the constant alone cannot prove this.
        ui.open_target(self.settings, self.path, "private")
        self.assert_no_input()
        self.settings["quote_preview"] = [0, 50, 120, 20]
        before = len(self.process_timeouts)
        self.assertFalse(ui.verified_quote_preview(self.settings, self.path, self.incoming))
        preview_calls = self.process_timeouts[before:]
        self.assertTrue(any(binary == self.settings["ocr"] and argc > 2
                            for binary, argc, _timeout in preview_calls))
        self.quote_menu = True
        before = len(self.process_timeouts)
        with patch.object(ui, "verified_quote_preview", return_value=True):
            self.original_open_quote(self.settings, self.path, "private", self.incoming)
        menu_calls = self.process_timeouts[before:]
        self.assertTrue(any(binary == self.settings["ocr"] and argc > 2
                            for binary, argc, _timeout in menu_calls))
        ocr = [timeout for binary, _argc, timeout in self.process_timeouts if binary == self.settings["ocr"]]
        ssh = [timeout for binary, _argc, timeout in self.process_timeouts if binary == "/usr/bin/ssh"]
        self.assertTrue(ocr)
        self.assertTrue(ssh)
        self.assertEqual(set(ocr), {30})
        self.assertEqual(set(ssh), {8})
        self.click_send.assert_not_called()
        self.assert_prepared()

    def test_initial_desktop_recovery_errors_escape_unchanged(self):
        # Both new local catch sites must preserve owner priority and the outer
        # desktop/window recovery branch rather than consume a message retry.
        for stage in ("open_target", "verify_owner"):
            for error in (ui.OperationBusy("fixture busy"), ui.OwnerOperationPending("fixture owner"),
                          BlockingIOError("fixture lock"), ui.WindowCaptureError(41)):
                with self.subTest(stage=stage, error=type(error).__name__):
                    owner = ui if stage == "open_target" else listener
                    report = Mock()
                    with patch.object(owner, stage, side_effect=error):
                        with self.assertRaises(type(error)) as raised:
                            self.deliver(report_failure=report)
                    self.assertIs(raised.exception, error)
                    report.assert_not_called()
                    self.assert_no_input()
                    self.assert_prepared()

    def test_timeout_after_click_stays_uncertain_and_is_not_replayed_on_restart(self):
        self.click_timeout = True
        self.assertEqual(self.deliver(), "send_uncertain")
        self.guard.settle(self.state, self.binding, "private", self.event_id, "send_uncertain", self.eligible, now=0)
        self.assertFalse(self.state.pending(self.binding))
        self.assertEqual([event.id for event in self.state.uncertain(self.binding)], [self.event_id])
        self.assertEqual(self.state.history(self.binding), [])
        self.state.db.close()
        self.state = WeChatState(self.database)
        self.state.recover_attempted(self.binding)
        # Run the real restart reconciliation with no receipt, not deliver again.
        with (patch.object(listener.DbIntake, "pins", return_value={}),
              patch.object(listener, "database_send_matches", return_value=False),
              patch.object(listener, "verify_owner_window"),
              patch.object(listener.ui, "verify_title", return_value=False)):
            listener.reconcile_conversation_sends(self.state, self.settings, self.path, self.root,
                                                 {}, {"private": self.binding}, {}, Mock())
        self.assertFalse(self.state.pending(self.binding))
        self.assertEqual([event.id for event in self.state.uncertain(self.binding)], [self.event_id])
        self.assertEqual(self.clicks, [self.answer])
        self.assertEqual(self.state.history(self.binding), [])


if __name__ == "__main__":
    unittest.main()
