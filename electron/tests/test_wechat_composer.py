"""Exercise composer ownership without a VM, native OCR or real chat data."""
from contextlib import ExitStack, nullcontext, redirect_stderr
from io import BytesIO, StringIO
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, call, patch

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "wechat-runtime"))

import vm_console as ui
import wechat_listener as listener
import wechat_owner_delivery as delivery
from wechat_db_intake import DbIntake, DbScope
from wechat_messages import VisibleMessage
from wechat_state import UnsentStickerDraft, WeChatState


class ComposerTest(unittest.TestCase):
    window = 123
    message = "Fixture reply"
    original = VisibleMessage("incoming", "Owner", "Fixture prompt", False, False, (610, 310, 80, 40))

    def setUp(self):
        self.stack = self.enterContext(ExitStack())
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.path = self.root / "frame.png"
        self.settings = {
            "window": (280, 180, 880, 640), "size": (1440, 1000), "ocr": "fixture",
            "draft": (594, 675, 552, 86), "draft_click": (623, 700),
            "send_click": (1117, 787), "send": (1070, 766, 76, 43),
            "chat": (581, 260, 578, 385), "quote_preview": (588, 738, 472, 32),
        }
        self.blank = Image.new("RGB", self.settings["size"], (250, 250, 250))
        self.blank.putpixel((1101, 780), (237, 237, 237))
        self.blank.save(self.path)
        self.art = Image.new("RGB", (240, 240), "white")
        ImageDraw.Draw(self.art).ellipse((30, 30, 210, 210), fill="navy")
        png = BytesIO()
        self.art.save(png, format="PNG")
        self.png = png.getvalue()
        self.sticker = self.blank.copy()
        self.sticker.putpixel((1101, 780), (0, 185, 111))
        self.sticker.paste(self.art.resize((200, 200)), (605, 563))
        ImageDraw.Draw(self.sticker).rectangle((807, 561, 808, 764), fill=(0, 195, 117))
        self.before = Mock(return_value=True)
        self.receipt = Mock(return_value=True)
        self.stub("guest", side_effect=AssertionError("Unexpected guest input"))
        self.stub("open_target")
        self.stub("clear_clipboard")
        self.stub("click")
        self.stub("paste")
        self.stub("open_quote")
        self.stub("clear_quote_preview", return_value=True)
        self.stub("active_window_id", return_value=self.window)
        self.stub("verify_title", return_value=True)
        self.stub("read_draft", return_value=self.message)
        self.stub("conversation_messages", return_value=(self.original,))
        self.stub("recognize", return_value=[])
        self.stub("sticker_receipt_box", return_value=None)
        self.stub("click_send")
        self.stub("focus_wechat_editor", side_effect=self.edit)
        self.stack.enter_context(patch.object(ui.time, "sleep"))

    def stub(self, name, **options):
        return self.stack.enter_context(patch.object(ui, name, **options))

    def edit(self, settings, window, *, clear=False, image_png=None):
        self.assertEqual(window, self.window)
        (self.blank if clear else self.sticker).save(self.path)

    def send_sticker(self, **options):
        return ui.run_sticker("private", self.settings, self.path, self.png, before_send=self.before,
                              receipt=self.receipt, **options)

    def send_text(self, *, quoted=False, **options):
        quote = {"sender": self.original.sender, "text": self.original.text} if quoted else None
        return ui.run_test("send", "private", self.message, self.settings, self.path, quote=quote,
                           before_send=self.before, receipt=self.receipt, **options)

    def assert_not_sent(self):
        self.before.assert_not_called()
        ui.click_send.assert_not_called()
        self.receipt.assert_not_called()

    def test_failed_sticker_verification_clears_only_our_staged_image(self):
        with patch.object(ui, "sticker_draft_verified", return_value=False), self.assertRaises(ui.TestError) as failure:
            self.send_sticker()
        self.assertEqual(failure.exception.code, "send_draft_mismatch")
        self.assertEqual(ui.focus_wechat_editor.call_args_list, [
            call(self.settings, self.window, image_png=ui.prepare_sticker(self.png)[0]),
            call(self.settings, self.window, clear=True),
        ])
        self.assertTrue(ui.sticker_editor_ready(self.settings, self.path))
        self.assert_not_sent()

    def test_only_the_button_crop_reads_send_and_the_caret_is_outside_the_checks(self):
        self.sticker.save(self.path)
        signature = ui.sticker_image_signature(self.art)

        def labels(_ocr, _path, crop=None):
            text = "Send" if crop == self.settings["send"] else "5end"
            return [{"text": text, "x": 1090, "y": 780, "width": 40, "height": 15}]

        ui.recognize.side_effect = labels
        self.assertTrue(ui.sticker_draft_verified(self.settings, self.path, signature))
        ui.recognize.assert_called_once_with("fixture", self.path, self.settings["send"])
        self.assertFalse(ui.sticker_draft_verified(self.settings, self.path, Image.new("RGB", (32, 32), "black")))
        ui.recognize.side_effect = None
        for labels in ([], [{"text": "Send?"}], [{"text": "Send"}, {"text": "发送"}]):
            ui.recognize.return_value = labels
            self.assertFalse(ui.sticker_draft_verified(self.settings, self.path, signature))
        ui.recognize.return_value = [{"text": "发送"}]
        self.assertTrue(ui.sticker_draft_verified(self.settings, self.path, signature))
        ImageDraw.Draw(self.sticker).text((850, 680), "also text", fill="black")
        self.sticker.save(self.path)
        self.assertFalse(ui.sticker_draft_verified(self.settings, self.path, signature))

    def test_late_render_is_observed_without_pasting_or_clicking_twice(self):
        ui.focus_wechat_editor.side_effect = None

        def paint(delay):
            if delay == 0.3:
                self.sticker.save(self.path)

        ui.time.sleep.side_effect = paint
        ui.recognize.side_effect = lambda _, __, area=None: [{"text": "Send"}] if area == self.settings["send"] else []
        database = Mock(return_value=True)
        self.assertTrue(self.send_sticker(database_receipt=lambda **_: database)["ok"])
        ui.focus_wechat_editor.assert_called_once()
        self.before.assert_called_once()
        ui.click_send.assert_called_once()
        database.assert_called_once()
        self.receipt.assert_called_once()

    def test_duplicate_and_already_occupied_composer_are_never_modified(self):
        ui.sticker_receipt_box.return_value = (800, 410, 200)
        with self.assertRaises(ui.TestError) as duplicate:
            self.send_sticker()
        self.assertEqual(duplicate.exception.code, "send_duplicate")
        self.sticker.save(self.path)
        with self.assertRaises(ui.TestError) as occupied:
            self.send_sticker()
        self.assertEqual(occupied.exception.code, "send_draft_occupied")
        ui.focus_wechat_editor.assert_not_called()
        self.assert_not_sent()

    def test_draft_appearing_during_database_baseline_is_not_ours(self):
        for send in (self.send_text, self.send_sticker):
            self.blank.save(self.path)
            with self.assertRaises(ui.TestError) as failure:
                send(database_receipt=lambda *a, **kw: self.sticker.save(self.path))
            self.assertEqual(failure.exception.code, "send_draft_occupied")
        ui.focus_wechat_editor.assert_not_called()
        ui.paste.assert_not_called()
        self.assert_not_sent()

    def test_window_or_title_change_during_verification_prevents_cleanup(self):
        for check, replacement in ((ui.active_window_id, 999), (ui.verify_title, False)):
            def mismatch(*_):
                check.return_value = replacement
                return False

            with patch.object(ui, "sticker_draft_verified", side_effect=mismatch), self.assertRaises(ui.TestError):
                self.send_sticker()
            ui.focus_wechat_editor.assert_called_once()
            self.assertIn("image_png", ui.focus_wechat_editor.call_args.kwargs)
            ui.focus_wechat_editor.reset_mock()
            self.blank.save(self.path)
            ui.active_window_id.return_value = self.window
            ui.verify_title.return_value = True
        self.assert_not_sent()

    def test_failed_clear_preserves_original_failure(self):
        ui.focus_wechat_editor.side_effect = [None, subprocess.TimeoutExpired("fixture", 1)]
        with self.assertRaises(ui.TestError) as failure:
            self.send_sticker()
        self.assertEqual(failure.exception.code, "send_draft_mismatch")
        ui.focus_wechat_editor.assert_called_with(self.settings, self.window, clear=True)
        self.assert_not_sent()

    def test_missing_diagnostics_cannot_block_immediate_cleanup(self):
        tracker = self.tracker()
        with (patch.object(ui, "redacted_send_frame", side_effect=OSError("fixture")),
              patch.object(ui, "lone_sticker_digest", side_effect=OSError("fixture")),
              self.assertRaises(ui.TestError) as failure):
            self.send_sticker(sticker_draft=tracker)
        self.assertEqual(failure.exception.code, "send_draft_mismatch")
        ui.focus_wechat_editor.assert_called_with(self.settings, self.window, clear=True)
        self.assertIsNone(tracker.pending())
        self.assert_not_sent()

    def test_after_click_uncertainty_never_clears_or_replays(self):
        ui.click_send.side_effect = subprocess.TimeoutExpired("fixture", 1)
        with patch.object(ui, "sticker_draft_verified", return_value=True), self.assertRaises(ui.AttemptUncertain):
            self.send_sticker()
        self.before.assert_called_once()
        ui.focus_wechat_editor.assert_called_once()
        ui.click_send.assert_called_once()
        self.receipt.assert_not_called()

    def test_text_copy_mismatch_and_timeout_both_clear_the_staged_text(self):
        for result in ("other", subprocess.TimeoutExpired("fixture", 1)):
            ui.read_draft.side_effect = [result]
            with self.assertRaises((ui.TestError, subprocess.TimeoutExpired)):
                self.send_text()
            ui.focus_wechat_editor.assert_called_once_with(self.settings, self.window, clear=True)
            ui.focus_wechat_editor.reset_mock()
        ui.clear_quote_preview.assert_not_called()
        self.assert_not_sent()

    def test_existing_matching_text_is_not_cleared_when_the_send_is_refused(self):
        self.blank.putpixel((1101, 780), (0, 185, 111))
        self.blank.save(self.path)
        self.before.return_value = False
        with self.assertRaises(ui.TestError) as failure:
            self.send_text()
        self.assertEqual(failure.exception.code, "send_attempt_unrecorded")
        ui.paste.assert_not_called()
        ui.focus_wechat_editor.assert_not_called()
        ui.click_send.assert_not_called()

    def test_lone_quote_with_no_text_is_closed_before_a_text_send_but_blocks_a_sticker(self):
        # Only this app drives the VM's WeChat. A leftover quote with nothing typed is
        # closed before a text send (installed behaviour), and never sent with it.
        ui.read_draft.return_value = ""
        with patch.object(ui, "points", return_value=[{"text": "Leftover quote"}]):
            with self.assertRaises(ui.TestError) as failure:
                self.send_text()
            self.assertEqual(failure.exception.code, "send_draft_occupied")
            ui.clear_quote_preview.assert_called_once()
            ui.clear_quote_preview.reset_mock()
            with self.assertRaises(ui.TestError) as failure:
                self.send_sticker()
            self.assertEqual(failure.exception.code, "send_draft_occupied")
        ui.clear_quote_preview.assert_not_called()
        ui.paste.assert_not_called()
        self.assert_not_sent()

    def test_quote_mismatch_only_undoes_completed_staging_steps(self):
        for previews, pasted in (([False], False), ([True, False], True)):
            with patch.object(ui, "verified_quote_preview", side_effect=previews), self.assertRaises(ui.TestError) as failure:
                self.send_text(quoted=True)
            self.assertEqual(failure.exception.code, "send_quote_mismatch")
            ui.clear_quote_preview.assert_called_once()
            ui.clear_quote_preview.reset_mock()
            self.assertEqual(ui.focus_wechat_editor.called, pasted)
        self.assert_not_sent()

    def test_listener_partial_reply_and_later_owner_notice_share_only_the_unsent_sticker(self):
        # A confirmed prefix can give "delivery ready" despite a failed final sticker.
        # Use real listener, state and owner delivery code across separate connections.
        db = self.root / "listener.db"
        owner = {"account": "Companion", "title": self.original.sender, "fingerprint": "f" * 64}
        (self.root / "owner.json").write_text(json.dumps(owner))
        self.settings.update(account_name=owner["account"], targets={"private": {"title": owner["title"]}})
        binding = listener.private_binding_key(self.settings, owner)
        event_id = "1" * 64
        observation = {"text": self.original.text, "sender": self.original.sender,
                       "database": {"account_id": "fixture", "conversation_id": "owner", "target": "private"}}
        plan = {"ownerChatBubbles": True, "split": True, "parts": [self.message], "sticker": True}
        self.stub("vm_operation", side_effect=lambda **kw: nullcontext())
        for name, value in (("owner_fingerprint", owner["fingerprint"]), ("reply_route_matches", True),
                            ("database_event_allowed", True), ("prepared_sticker", self.png),
                            ("read_reply_settings", {"split": True, "stickers": True}),
                            ("database_receipt", lambda *a, **kw: lambda: True), ("log", None)):
            self.stack.enter_context(patch.object(listener, name, return_value=value))

        def capture(_settings, path, _target):
            if path != self.path:
                path.write_bytes(self.path.read_bytes())
            return True

        ui.open_target.side_effect = ui.verify_title.side_effect = capture
        # Simulate an ignored BackSpace on the original attempt.
        ui.focus_wechat_editor.side_effect = lambda *a, **kw: None if kw.get("clear") else self.edit(*a, **kw)
        with WeChatState(db) as state:
            DbIntake(state, "fixture", owner["fingerprint"], (DbScope(binding, "private", "owner"),)).enroll()
            state.db.execute("INSERT INTO wechat_occurrences VALUES (?, ?, 1, ?, 'pending', NULL)",
                             (event_id, binding, json.dumps(observation)))
            self.assertTrue(state.prepare(event_id, self.message, presentation=plan))
            event, = state.pending(binding)
            self.assertEqual(listener.deliver(state, binding, "private", event, self.settings, self.path, self.root), "ready")
            self.assertEqual(state.history(binding)[-1]["text"], self.message)
            self.assertEqual(state.pending(binding), ())
            self.assertEqual(state.uncertain(binding), ())
            self.assertIsNotNone(UnsentStickerDraft(state, binding).pending())
        ui.click_send.assert_called_once()
        ui.focus_wechat_editor.reset_mock()
        ui.focus_wechat_editor.side_effect = self.edit
        # The caret blink must not change the proof.
        self.sticker.paste((250, 250, 250), (807, 561, 809, 765))
        self.sticker.save(self.path)
        request = {"id": "2" * 64, "binding": binding, "text": "Fixture digest", "digestKind": "groups"}
        reasons = []

        def notice():
            return delivery.owner_deliver(self.settings, self.root, db, request, report_preflight=reasons.append)

        ui.read_draft.return_value = request["text"]
        self.assertEqual(notice(), "retry")
        self.assertEqual(reasons, ["send_draft_occupied"])
        ui.focus_wechat_editor.assert_not_called()
        ui.click_send.assert_called_once()
        with redirect_stderr(StringIO()) as log:
            self.assertEqual(notice(), "sent")
            self.assertEqual(notice(), "sent")
        recovered = json.loads(log.getvalue())
        self.assertEqual(set(recovered), {"event", "at", "target", "outcome"})
        self.assertEqual((recovered["event"], recovered["outcome"]), ("sticker_draft_recovery", "cleared"))
        ui.focus_wechat_editor.assert_called_once_with(self.settings, self.window, clear=True)
        self.assertEqual(ui.paste.call_args_list, [call(self.message), call(request["text"])])
        self.assertEqual(ui.click_send.call_count, 2)
        with WeChatState(db) as state:
            digest, phase, at = state.db.execute("SELECT digest, phase, recovery_at FROM wechat_unsent_stickers").fetchone()
            self.assertEqual((digest, phase), (None, "cleared"))
            self.assertGreater(at, 0)
            self.assertEqual(state.db.execute("SELECT status FROM wechat_owner_deliveries").fetchall(), [("sent",)])

    def tracker(self, binding="a" * 64):
        state = self.enterContext(WeChatState(self.root / "listener.db"))
        return UnsentStickerDraft(state, binding)

    def assert_occupied(self, tracker):
        with self.assertRaises(ui.TestError) as failure:
            self.send_sticker(sticker_draft=tracker)
        self.assertEqual(failure.exception.code, "send_draft_occupied")
        self.assert_not_sent()

    def leave_sticker(self, tracker):
        self.sticker.save(self.path)
        with patch.object(ui, "focus_wechat_editor"):
            ui.discard_staged_sticker(self.settings, self.path, "private", self.window,
                                      ui.sticker_image_signature(self.art), tracker)
        self.assertIsNotNone(tracker.pending())

    def test_unrecorded_or_wrong_sticker_is_never_a_cleanup_candidate(self):
        tracker = self.tracker()
        self.sticker.save(self.path)
        with patch.object(ui, "focus_wechat_editor"):
            ui.discard_staged_sticker(self.settings, self.path, "private", self.window,
                                      Image.new("RGB", (32, 32), "black"), tracker)
        self.assertIsNone(tracker.pending())
        for _ in range(3):
            self.assert_occupied(tracker)
        ui.focus_wechat_editor.assert_not_called()

    def test_changed_art_extra_content_or_another_window_invalidates_the_record(self):
        tracker = self.tracker()
        for point in ((700, 680), (807, 600), (812, 582), (1020, 753), None):
            with self.subTest(point=point):
                self.leave_sticker(tracker)
                self.assert_occupied(tracker)
                if point is None:
                    ui.active_window_id.return_value = 456
                else:
                    changed = self.sticker.copy()
                    changed.putpixel(point, (0, 0, 0))
                    changed.save(self.path)
                self.assert_occupied(tracker)
                self.assertIsNone(tracker.pending())
                ui.active_window_id.return_value = self.window
        ui.focus_wechat_editor.assert_not_called()

    def test_other_binding_blank_or_stale_record_cannot_clear_identical_art(self):
        tracker, other = self.tracker(), self.tracker("b" * 64)
        self.leave_sticker(tracker)
        self.assert_occupied(other)
        self.assert_occupied(other)
        self.assert_occupied(tracker)
        self.blank.save(self.path)
        self.assertTrue(ui.composer_ready(self.settings, self.path, "private", self.window, tracker))
        self.assertIsNone(tracker.pending())
        for delta in (-1, tracker.MAX_AGE + 1):
            with patch.object(ui.time, "time", return_value=100000):
                self.leave_sticker(tracker)
                self.assert_occupied(tracker)
            with patch.object(ui.time, "time", return_value=100000 + delta):
                self.assert_occupied(tracker)
                self.assertIsNone(tracker.pending())
        ui.focus_wechat_editor.assert_not_called()

    def test_new_content_between_claim_and_clear_stops_recovery(self):
        tracker = self.tracker()
        self.leave_sticker(tracker)
        self.assert_occupied(tracker)

        def change(*_):
            changed = self.sticker.copy()
            ImageDraw.Draw(changed).text((840, 700), "manual edit", fill="black")
            changed.save(self.path)
            return True

        with patch.object(ui, "same_send_target", side_effect=change):
            self.assert_occupied(tracker)
        ui.focus_wechat_editor.assert_not_called()
        self.assertIsNone(tracker.pending())

    def test_recovery_timeout_consumes_permission_even_across_a_restart(self):
        tracker = self.tracker()
        self.leave_sticker(tracker)
        ui.focus_wechat_editor.side_effect = subprocess.TimeoutExpired("fixture", 1)
        self.assert_occupied(tracker)
        self.assert_occupied(tracker)
        reopened = self.tracker()
        self.assert_occupied(reopened)
        self.assert_occupied(reopened)
        ui.focus_wechat_editor.assert_called_once_with(self.settings, self.window, clear=True)
        self.assertEqual(reopened.state.db.execute("SELECT digest, phase FROM wechat_unsent_stickers").fetchone(),
                         (None, "unconfirmed"))

    def test_no_recovery_permission_after_successful_cleanup_or_possible_send(self):
        tracker = self.tracker()
        with self.assertRaises(ui.TestError) as failure:
            self.send_sticker(sticker_draft=tracker)
        self.assertEqual(failure.exception.send_frame.getpixel((1101, 780)), (0, 185, 111))
        self.assertEqual(failure.exception.send_frame.getpixel((700, 680)), (0, 0, 0))
        self.assertIsNone(tracker.pending())
        self.assertTrue(ui.sticker_editor_ready(self.settings, self.path))
        ui.click_send.side_effect = subprocess.TimeoutExpired("fixture", 1)
        with patch.object(ui, "sticker_draft_verified", return_value=True), self.assertRaises(ui.AttemptUncertain):
            self.send_sticker(sticker_draft=tracker)
        self.assertIsNone(tracker.pending())
        self.assertFalse(ui.sticker_editor_ready(self.settings, self.path))
