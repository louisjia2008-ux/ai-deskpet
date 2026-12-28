import base64
import json
import multiprocessing
import os
import sqlite3
import subprocess
import sys
import time
import unittest
from contextlib import ExitStack, closing, nullcontext
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "wechat-runtime"))

import vm_console as ui
import wechat_moments as moments


def png(color="skyblue", size=(64, 48)):
    encoded = BytesIO()
    Image.new("RGB", size, color).save(encoded, format="PNG", pnginfo=None)
    return encoded.getvalue()


def request(**changes):
    value = {"id": "a" * 64, "text": "今天降温了\n好冷 https://example.com", "visibility": "private",
             "images": [base64.b64encode(png()).decode()]}
    value.update(changes)
    return json.dumps(value, ensure_ascii=False).encode()


def busy_listener(lock_path, pipe, rounds):
    """One fake-background process repeatedly occupies the real desktop lock."""
    ui.VM_LOCK_PATH = lock_path
    with pipe:
        attempt = 0
        while attempt < rounds:
            try:
                with ui.vm_operation():
                    pipe.send(attempt)
                    time.sleep(2.0)
                    attempt += 1
            except ui.OperationBusy:
                pass
            time.sleep(0.3)


class ParseTest(unittest.TestCase):
    def test_accepts_multiline_text_and_reencodes_images(self):
        parsed = moments.parse_post(request())
        self.assertEqual(parsed["text"], "今天降温了\n好冷 https://example.com")
        with Image.open(BytesIO(parsed["images"][0])) as image:
            self.assertEqual((image.format, image.size), ("PNG", (64, 48)))

    def test_rejects_unsafe_requests(self):
        for changes in ({"id": "short"}, {"visibility": "friends"}, {"text": ""}, {"text": "a‮b"},
                        {"text": "x" * 1001}, {"images": []}, {"images": ["not base64!"]},
                        {"images": [base64.b64encode(b"GIF89a").decode()]}, {"extra": 1}):
            with self.subTest(changes=changes), self.assertRaises((ValueError, TypeError)):
                moments.parse_post(request(**changes))

    def test_post_and_preview_remove_internal_markers_and_reject_marker_only_text(self):
        body = "[mood:happy][sticker:none] 今天有点[sticker:none]冷"
        preview = {"id": "a" * 64, "binding": "b" * 64, "text": body, "image": base64.b64encode(png()).decode()}
        self.assertEqual(moments.parse_post(request(text=body))["text"], "今天有点冷")
        self.assertEqual(moments.parse_preview(json.dumps(preview).encode())["text"], "今天有点冷")
        with self.assertRaises(ValueError):
            moments.parse_post(request(text="[mood:happy] [sticker:none]"))
        with self.assertRaises(ValueError):
            moments.parse_preview(json.dumps({**preview, "text": "[sticker:none]"}).encode())

    def test_labels_tolerate_icons_read_as_text(self):
        self.assertTrue(moments.label_matches("S Visible To", moments.LABELS["visible"]))
        self.assertTrue(moments.label_matches("Say something..", moments.LABELS["placeholder"], prefix=True))
        self.assertFalse(moments.label_matches("Posted", moments.LABELS["post"]))
        self.assertFalse(moments.label_matches("Visible To All", moments.LABELS["visible"]))


class PostReceiptTest(unittest.TestCase):
    def test_existing_exact_draft_read_only_and_incomplete_ledger_is_never_absent(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            state_path = root / "listener.db"
            draft, digest = "a" * 64, "b" * 64
            raw = json.dumps({"id": draft}).encode()

            def read():
                return moments.moment_post_receipt(state_path, raw)

            self.assertEqual(read(), "unavailable")
            self.assertFalse(state_path.exists())
            with closing(sqlite3.connect(state_path)) as db:
                db.execute("CREATE TABLE unrelated(value TEXT)")
                self.assertEqual(read(), "unavailable")
                self.assertEqual(db.execute("SELECT name FROM sqlite_schema WHERE type = 'table'").fetchall(), [("unrelated",)])
                ledger = moments.MomentLedger(db)
                self.assertTrue(ledger.begin("c" * 64, digest))
                unchanged = state_path.read_bytes()
                self.assertEqual(read(), "absent")
                self.assertEqual(state_path.read_bytes(), unchanged)
                self.assertTrue(ledger.begin(draft, digest))
                self.assertEqual(read(), "uncertain")
                ledger.finish(draft, "posted")
                self.assertEqual(read(), "posted")
                db.execute("UPDATE wechat_moment_posts SET status = 'uncertain' WHERE id = ?", (draft,))
                db.commit()
                self.assertEqual(read(), "uncertain")
                db.execute("UPDATE wechat_moment_posts SET digest = 'damaged' WHERE id = ?", (draft,))
                db.commit()
                self.assertEqual(read(), "unavailable")
                db.execute("DROP TABLE wechat_moment_posts")
                db.execute("CREATE TABLE wechat_moment_posts(id TEXT, status TEXT)")
                db.commit()
                self.assertEqual(read(), "unavailable")

    def test_command_does_not_initialize_runtime_or_accept_ambiguous_ids(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            db_path, runtime = root / "listener.db", root / "missing-runtime"
            script = Path(moments.__file__).with_name("wechat_listener.py")
            draft = "d" * 64
            raw = json.dumps({"id": draft}).encode()
            cmd = [sys.executable, str(script), "--config", str(root / "missing-config"),
                   "--state", str(db_path), "--runtime", str(runtime), "moments-post-receipt"]
            def run():
                reply = subprocess.run(cmd, input=raw, capture_output=True, check=True, timeout=8)
                return json.loads(reply.stdout)

            self.assertEqual(run(), {"status": "unavailable"})
            self.assertEqual(list(root.iterdir()), [])
            with closing(sqlite3.connect(db_path)) as db:
                moments.MomentLedger(db)
            self.assertEqual(run(), {"status": "absent"})
            self.assertEqual(list(root.iterdir()), [db_path])
            for invalid in (b"{}", b'[]', b"x" * 257, json.dumps({"id": draft, "extra": True}).encode(),
                            json.dumps({"id": draft.upper()}).encode(), json.dumps({"id": "d" * 63}).encode(),
                            ('{"id":"' + draft + '","id":"' + draft + '"}').encode()):
                with self.subTest(invalid=invalid):
                    self.assertEqual(moments.moment_post_receipt(db_path, invalid), "unavailable")
            db_path.write_bytes(b"damaged")
            self.assertEqual(run(), {"status": "unavailable"})


class PostTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.state = self.root / "listener.db"
        self.request = moments.parse_post(request())

    def post(self, publish, *, open_target=None, paused=False, lock=None, guest=None):
        with (
            patch.object(moments.ui, "vm_operation", side_effect=lock or (lambda **_: nullcontext())),
            patch.object(moments, "is_paused", return_value=paused),
            patch.object(moments.ui, "open_target", side_effect=open_target),
            patch.object(moments.ui, "guest", return_value=b"/home/agent", side_effect=guest),
            patch.object(moments, "close_moments"),
            patch.object(moments, "publish", side_effect=publish),
        ):
            return moments.post_moment({}, self.root, self.state, self.request)

    def test_records_the_attempt_before_the_click_and_never_posts_an_id_twice(self):
        calls = []

        def publish(settings, path, value, guest_paths, *, before_post, diagnostics):
            calls.append(guest_paths)
            self.assertTrue(before_post())

        self.assertEqual(self.post(publish), {"status": "posted"})
        self.assertEqual(calls, [["/home/agent/.local/state/deskpet-wechat/moments/" + "a" * 16 + "-0.png"]])
        self.assertEqual(self.post(publish), {"status": "posted"})
        self.assertEqual(len(calls), 1)
        changed = dict(self.request, text="另一段文字")
        with patch.object(moments, "publish", side_effect=AssertionError("must not publish")):
            self.request = changed
            self.assertEqual(self.post(publish), {"status": "conflict"})

    def test_unconfirmed_after_the_click_is_uncertain_and_failure_before_it_is_retryable(self):
        def unconfirmed(settings, path, value, guest_paths, *, before_post, diagnostics):
            before_post()
            diagnostics.stage = "confirm"
            raise ui.TestError("fixture no receipt")

        def blocked(settings, path, value, guest_paths, *, before_post, diagnostics):
            diagnostics.stage = "post_button"
            raise ui.TestError("朋友圈界面没有唯一的「Post」。")

        self.assertEqual(self.post(blocked), {"status": "retry", "stage": "post_button"})
        self.assertEqual(self.post(unconfirmed), {"status": "uncertain", "stage": "confirm"})
        self.assertEqual(self.post(unconfirmed), {"status": "uncertain"})
        with sqlite3.connect(self.state) as db:
            self.assertEqual(db.execute("SELECT status FROM wechat_moment_posts").fetchall(), [("uncertain",)])

    def test_busy_paused_and_window_error_have_distinct_pre_publish_outcomes(self):
        def forbidden(*_args, **_kwargs):
            self.fail("the composer must not publish")

        def locked(**_options):
            raise ui.OperationBusy("fixture busy")

        def moments_window_missing(*_args, diagnostics, **_kwargs):
            diagnostics.stage = "open_window"
            raise ui.TestError("fixture Moments window")

        with self.subTest("busy"):
            self.assertEqual(self.post(forbidden, lock=locked), {"status": "busy"})
        with self.subTest("paused"):
            self.assertEqual(self.post(forbidden, paused=True), {"status": "paused"})
            self.assertEqual(self.post(forbidden, lock=locked, paused=True), {"status": "paused"})
        with self.subTest("window error"):
            failure = {"status": "window_error", "stage": "open_window"}
            self.assertEqual(self.post(forbidden, open_target=ui.TestError("fixture window")), failure)
            self.assertEqual(self.post(moments_window_missing), failure)
        with sqlite3.connect(self.state) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM wechat_moment_posts").fetchone()[0], 0)

    def test_post_setup_error_is_kept_when_guest_cleanup_also_fails(self):
        def failed_window(*_args, diagnostics, **_kwargs):
            diagnostics.stage = "open_window"
            raise ui.TestError("fixture Moments window")

        def guest(command, *_args):
            if command.startswith("rm -f"):
                raise OSError("fixture cleanup failure")
            return b"/home/agent"

        self.assertEqual(self.post(failed_window, guest=guest,
                                   open_target=[None, OSError("fixture restore failure")]),
                         {"status": "window_error", "stage": "open_window"})

    def test_twenty_posts_against_a_high_frequency_cross_process_listener(self):
        rounds = 20
        os.chmod(self.root, 0o700)
        lock_path = self.root / "desktop.lock"
        ctx = multiprocessing.get_context("spawn")
        receiver, writer = ctx.Pipe(duplex=False)
        worker = ctx.Process(target=busy_listener, args=(lock_path, writer, rounds), daemon=True)
        worker.start()
        writer.close()
        durations = []
        started = None

        def publish(_settings, _path, _request, _paths, *, before_post, diagnostics):
            durations.append(time.monotonic() - started)
            self.assertTrue(before_post())

        outcomes = []
        try:
            with (
                receiver,
                patch.object(ui, "VM_LOCK_PATH", lock_path),
                patch.object(moments, "MOMENTS_LOCK_WAIT", 5),
                patch.object(ui, "open_target"),
                patch.object(ui, "guest", return_value=b"/home/fixture"),
                patch.object(moments, "close_moments"),
                patch.object(moments, "publish", side_effect=publish),
            ):
                for attempt in range(rounds):
                    self.assertTrue(receiver.poll(6), f"listener did not start poll {attempt}")
                    self.assertEqual(receiver.recv(), attempt)
                    started = time.monotonic()
                    payload = {**self.request, "id": f"{attempt:064x}"}
                    outcomes.append(moments.post_moment({}, self.root, self.state, payload)["status"])
                    self.assertEqual(outcomes[-1], "posted")
        finally:
            worker.join(3)
            if worker.is_alive():
                worker.terminate()
                worker.join(3)
        self.assertEqual(worker.exitcode, 0)
        self.assertEqual(len(durations), rounds)
        self.assertTrue(all(0 < seconds < 5 for seconds in durations))
        with sqlite3.connect(self.state) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM wechat_moment_posts WHERE status='posted'").fetchone()[0], rounds)
        print(json.dumps({
            "scenario": "cross_process_moments_contention", "attempts": rounds, "posted": outcomes.count("posted"),
            "listener_hold_s": 2.0, "listener_gap_s": 0.3, "test_wait_budget_s": 5,
            "avg_wait_s": round(sum(durations) / rounds, 3), "max_wait_s": round(max(durations), 3),
        }), flush=True)


class RehearsalTest(unittest.TestCase):
    """The daily walk through the real posting steps. It may do anything except post."""

    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.state = self.root / "listener.db"
        self.events = []

    def rehearse(self, *, busy=False, paused=False, scope_ok=lambda choice: True, closes=True, lock=None):
        import wechat_db_intake
        import wechat_listener
        import wechat_self_test

        window = ("7", 0, 0, 600, 700)
        closing = iter([True, closes])
        with ExitStack() as stack:
            def mock(target, name, **options):
                return stack.enter_context(patch.object(target, name, **options))
            mock(ui, "vm_operation", side_effect=lock or (lambda **_: nullcontext()))
            mock(moments, "is_paused", return_value=paused)
            mock(wechat_listener, "owner_record", return_value={})
            mock(wechat_listener, "private_binding_key", return_value="owner")
            mock(wechat_db_intake.DbIntake, "pins", return_value={"owner": object()})
            mock(wechat_self_test, "owner_busy", return_value=busy)
            mock(ui, "open_target", side_effect=lambda *_: self.events.append("chat"))
            mock(ui, "guest", side_effect=lambda command, *_: self.events.append(command) or b"/home/agent")
            mock(ui, "paste", side_effect=lambda text: self.events.append(f"paste {text}"))
            mock(ui, "clear_clipboard")
            mock(ui, "snapshot", side_effect=OSError("fixture has no screen"))
            mock(moments, "wait_window", return_value=window)
            mock(moments, "window_named", return_value=window)
            mock(moments, "wait_file_picker_closed")
            mock(moments, "composer_text", return_value=moments.REHEARSAL_TEXT)
            mock(moments, "lines_in", return_value=[])
            mock(moments, "require_label", side_effect=lambda _s, _p, _r, kind, **_o: {**line(kind), "kind": kind})
            mock(moments, "confirm_visibility", side_effect=lambda _s, _p, _r, choice: self.events.append(f"scope {choice}"))
            mock(moments, "visibility_matches", side_effect=lambda _s, _p, _r, _l, choice: scope_ok(choice))
            mock(moments, "click_line", side_effect=lambda label: self.events.append(f"click {label['kind']}"))
            mock(moments, "close_moments", side_effect=lambda *_: self.events.append("close") or next(closing))
            mock(moments, "confirmed", side_effect=AssertionError("a rehearsal posts nothing"))
            mock(moments.time, "sleep")
            clock = iter(range(1000))
            mock(moments.time, "monotonic", side_effect=lambda: next(clock))
            return moments.rehearse_moment({"window": (0, 0, 800, 600), "ocr": "fixture"}, self.root, self.state)

    def test_checks_both_scopes_ends_on_private_and_never_clicks_post(self):
        self.assertEqual(self.rehearse(), {"status": "passed"})
        self.assertEqual([event for event in self.events if event.startswith("scope")], ["scope all", "scope private"])
        self.assertNotIn("click post", self.events)
        self.assertEqual((self.events[0], self.events.count("close"), self.events[-1]), ("close", 2, "chat"))
        self.assertTrue(self.events[-2].startswith("rm -f"))
        with sqlite3.connect(self.state) as db:
            tables = {row[0] for row in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")}
            self.assertFalse("wechat_moment_posts" in tables and db.execute("SELECT count(*) FROM wechat_moment_posts").fetchone()[0])

    def test_names_the_step_that_changed_and_still_discards_the_draft(self):
        result = self.rehearse(scope_ok=lambda choice: choice != "all")
        self.assertEqual((result["status"], result["stage"]), ("failed", "visibility"))
        self.assertEqual(self.events.count("close"), 2)
        self.assertNotIn("click post", self.events)

    def test_a_draft_left_over_the_chat_is_a_failure(self):
        self.assertEqual(self.rehearse(closes=False), {"status": "failed", "stage": "window_changed"})

    def test_yields_to_the_owner_a_pause_and_other_work(self):
        def locked(**_options):
            raise ui.OperationBusy("fixture busy")
        self.assertEqual(self.rehearse(busy=True), {"status": "skipped"})
        self.assertEqual(self.rehearse(paused=True), {"status": "paused"})
        self.assertEqual(self.rehearse(lock=locked), {"status": "busy"})
        self.assertEqual(self.events, [])

    def test_the_picture_is_accepted_by_the_same_reader_as_a_real_one(self):
        with Image.open(BytesIO(moments.rehearsal_image())) as image:
            self.assertEqual((image.format, image.size), ("PNG", (240, 240)))
        self.assertTrue(moments.normalized_image(moments.rehearsal_image()))


def line(text, x=30, y=30):
    return {"text": text, "x": x, "y": y, "width": 60, "height": 22}


class VisibilityTest(unittest.TestCase):
    def test_english_scope_dialog_requires_the_official_row_and_its_description(self):
        # Coordinates and official labels only. Two OCR readings of the same dialog were captured on Dec 8 and 11.
        header = {**line("Visible To", 569, 313), "height": 16}
        subtitle = {**line("All contacts", 596, 382), "height": 14}
        private = line("Private", 593, 418)
        lower_option = line("Visible To", 596, 474)
        ok = {**line("OK", 646, 660), "width": 26}
        cancel = line("Cancel", 755, 662)
        footer = [private, lower_option, ok, cancel]
        titles = [
            {**line("AII", 588, 366), "width": 32, "height": 16},
            {**line("• AlI", 563, 362), "height": 32},
        ]

        def locate(lines, choice="all"):
            with patch.object(moments, "lines_in", return_value=lines):
                return moments.find_label({}, Path("unused"), (0, 0, 1440, 1000), moments.LABELS[choice])

        for title in titles:
            controls = [header, title, subtitle, *footer]
            with self.subTest(title=title["text"]):
                self.assertEqual(locate(controls), title)
                self.assertEqual(locate(controls, "private"), private)
                self.assertEqual(locate([*controls, line("All", 10, 10)]), title)
                for missing in (header, subtitle, private, ok, cancel):
                    self.assertIsNone(locate([item for item in controls if item is not missing]))
                for duplicate in (subtitle, title, header, cancel):
                    self.assertIsNone(locate([*controls, duplicate]))
                self.assertIsNone(locate([header, {**title, "text": "Private"}, subtitle, *footer]))
                self.assertIsNone(locate([header, {**title, "x": 350}, subtitle, *footer]))
                self.assertIsNone(locate([header, title, {**subtitle, "text": "Some contacts"}, *footer]))
                self.assertIsNone(locate([header, title, {**subtitle, "y": 431}, *footer]))
        self.assertFalse(moments.label_matches("AII", moments.LABELS["all"]))

    @staticmethod
    def composer(path, *values, arrow=True):
        """The scope row as WeChat draws it: label, value near the right edge, arrow, then the dimmed feed."""
        frame = Image.new("RGB", (430, 200), "#aeaeae")
        draw = ImageDraw.Draw(frame)
        draw.rectangle((35, 20, 394, 179), fill="#fafafa")
        for x, width in values:
            for stroke in range(x, x + width, 5):  # Letters, a few pixels apart.
                draw.rectangle((stroke, 114, min(stroke + 2, x + width - 1), 126), fill="#181818")
        if arrow:
            draw.line((345, 115, 352, 121, 345, 127), fill="#888888", width=1)
        draw.rectangle((400, 112, 420, 128), fill="#181818")  # The feed behind the composer.
        frame.save(path)
        return (0, 0, *frame.size)

    def test_only_the_composer_can_confirm_the_approved_scope(self):
        visible = line("Visible To", x=89, y=110)
        with TemporaryDirectory() as temp:
            path = Path(temp) / "composer.png"
            region = self.composer(path, (311, 17))
            for read, choice, expected in (
                (["All"], "all", True), (["AlI"], "all", True), (["AII"], "all", True), (["A|I"], "all", True),
                (["All"], "private", False), (["AlI"], "private", False),
                (["Private"], "private", True), (["Private"], "all", False),
                (["Not All"], "all", False), (["AI"], "all", False), (["All, Amy"], "all", False),
                (["All", "Private"], "all", False), ([], "all", False),
            ):
                with self.subTest(read=read, choice=choice), \
                        patch.object(ui, "recognize", return_value=[line(text) for text in read]):
                    self.assertEqual(moments.visibility_matches({"ocr": "fake-ocr"}, path, region, [visible], choice), expected)
            for anchors in ([], [visible, visible]):
                with self.subTest(anchors=len(anchors)), patch.object(ui, "recognize", side_effect=AssertionError):
                    self.assertFalse(moments.visibility_matches({"ocr": "fake-ocr"}, path, region, anchors, "all"))

    def test_the_scope_is_read_without_the_arrow_or_the_feed(self):
        # Dec 28: Vision joined the value and its arrow into "All＞", so an approved post was held back twice.
        visible = line("Visible To", x=89, y=110)
        with TemporaryDirectory() as temp:
            path = Path(temp) / "composer.png"
            for values, arrow, width in (
                ([(311, 17)], True, 17),
                ([(280, 48)], True, 48),
                ([(311, 17)], False, 17),
                ([(149, 2), (311, 17)], True, 17),  # The label's box ended inside its last letter.
                ([(240, 30), (311, 17)], True, None),  # Two values: never a guess.
                ([], True, None),
            ):
                with self.subTest(values=values, arrow=arrow):
                    value = moments.scope_value(path, self.composer(path, *values, arrow=arrow), visible)
                    self.assertEqual(value and value.width - 20, width)
            self.assertIsNone(moments.scope_value(path, (0, 0, 380, 200), visible))  # No composer edge in sight.


class LeftoverWindowTest(unittest.TestCase):
    """2026-12-08: a scope dialog over the composer survived cleanup and hid the chat for hours."""

    LAYERS = {
        "scope": [line("Visible To", y=60), line("All", y=100), line("OK", x=120, y=410), line("Cancel", x=240, y=410)],
        "composer": [line("Say something"), line("Visible To", y=360), line("Post", x=120, y=450), line("Cancel", x=240, y=450)],
        "save": [line("Save this draft?"), line("Save", x=120, y=300), line("Discard", x=240, y=300)],
        "feed": [line("Moments"), line("好友", y=200)],
    }

    def run_close(self, layers):
        stack = list(layers)
        clicks = []

        def click(label):
            clicks.append(label["text"])
            if label["text"] in ("Cancel", "Discard") and stack:
                stack.pop(0)
                if label["text"] == "Cancel" and stack and stack[0] == "feed" and clicks.count("Cancel") == 2:
                    stack.insert(0, "save")

        def guest(command, *_args):
            if "mousemove" in command and stack == ["feed"]:
                stack.pop(0)
            return b""

        window = (43, 500, 220, 440, 560)
        with patch.object(moments, "window_named", side_effect=lambda name: window if name == "Moments" and stack else None), \
                patch.object(moments, "lines_in", side_effect=lambda *_: self.LAYERS[stack[0]]), \
                patch.object(moments, "click_line", side_effect=click), \
                patch.object(ui, "guest", side_effect=guest), \
                patch.object(moments.time, "sleep"):
            return moments.close_moments({"ocr": "fake"}, Path("unused.png")), clicks, stack

    def test_scope_dialog_over_the_composer_is_peeled_down_to_no_window(self):
        closed, clicks, stack = self.run_close(["scope", "composer", "feed"])
        self.assertTrue(closed)
        self.assertEqual(stack, [])
        self.assertEqual(clicks, ["Cancel", "Cancel", "Discard"])
        self.assertNotIn("Post", clicks)
        self.assertNotIn("OK", clicks)

    def test_reports_a_window_it_could_not_close(self):
        with patch.object(moments, "window_named", side_effect=lambda name: (43, 0, 0, 10, 10) if name == "Moments" else None), \
                patch.object(moments, "lines_in", return_value=[line("Moments")]), \
                patch.object(ui, "guest", return_value=b""), patch.object(moments.time, "sleep"):
            self.assertFalse(moments.close_moments({"ocr": "fake"}, Path("unused.png"), rounds=2))

    def test_scope_ok_is_clicked_only_after_the_dialog_stops_moving_and_again_if_it_stays_open(self):
        positions = iter([line("OK", y=717), line("OK", y=669), line("OK", y=669), line("OK", y=669), line("OK", y=669)])
        clicks, ok_visible = [], iter([True, False])

        def require(_settings, _path, _region, kind, **_options):
            return next(positions) if kind == "ok" else {**line(kind), "text": kind}

        with patch.object(moments, "require_label", side_effect=require), \
                patch.object(moments, "click_line", side_effect=lambda label: clicks.append((label["text"], label["y"]))), \
                patch.object(moments, "find_label", side_effect=lambda *_a, **_k: line("OK") if next(ok_visible) else None), \
                patch.object(moments.time, "sleep"):
            moments.confirm_visibility({}, Path("unused.png"), (0, 0, 800, 600), "all")
        self.assertEqual(clicks, [("visible", 30), ("all", 30), ("OK", 669), ("OK", 669)])


class FakeComposer:
    """Only this fixture receives guest commands. It models focus, overlays, and receipts."""

    private = ui.WeChatWindow(42, (0, 0, 800, 600), True, True)
    moments = ui.WeChatWindow(43, (160, 100, 430, 480), True, True)
    popup = ui.WeChatWindow(44, (210, 200, 330, 180), True, False)
    caption = "今天降温了\n好冷 https://example.com"
    warning = "当前账号存在安全风险，暂时无法发表朋友圈"

    def __init__(self, stage=None, *, restriction=None, warning=None):
        self.stage = stage
        self.restriction = restriction
        self.warning = warning or self.warning
        self.active = self.private
        self.opened = False
        self.events = []
        self.frames = []
        self.crops = []

    def fail_at(self, stage, error=ui.TestError):
        if self.stage == stage:
            raise error("fixture failure")

    def guest(self, command, _payload=None):
        left, top, _, _ = self.moments.geometry
        if command.startswith("xdotool mousemove 31 258 click"):
            self.fail_at("open_window")
            self.opened = True
            self.active = self.popup if self.restriction == "open" else self.moments
        elif command.startswith(f"xdotool mousemove {left + 67} {top + 25} click"):
            self.fail_at("camera")
        elif command.startswith("cat >"):
            self.fail_at("upload")
        elif command.startswith("wechat") or command.startswith(ui.WECHAT_X11_IDENTITY):
            self.events.append(("dismiss", command))
            self.active = self.moments
        elif command.startswith(f"xdotool mousemove {left + 407} {top + 25} click"):
            self.events.append("close_moments")
            self.opened = False
            self.active = self.private
        return b"/home/fixture"

    def window_named(self, name):
        if name == "Moments" and self.opened:
            xid, geometry = self.moments.xid, self.moments.geometry
            return ((999 if self.stage == "window_changed" else xid), *geometry)
        if name == "Select File" and self.opened and self.stage == "attach_images":
            raise ui.TestError("fixture attachment failure")
        return None

    def wait_window(self, name):
        if name == "Select File":
            self.fail_at("select_file")
            return 45, 230, 250, 400, 300
        return self.moments.xid, *self.moments.geometry

    def open_target(self, _settings, _path, target):
        self.events.append(("open_target", target))
        self.active = self.private

    def require_label(self, _settings, _path, _region, kind, **_options):
        if self.stage == kind or (self.stage == "visibility" and kind == "visible") or (
                self.stage == "post_button" and kind == "post"):
            raise ui.TestError("fixture missing label")
        return {**line(kind.title()), "text": kind}

    def click_line(self, label):
        if label["text"] == "post":
            self.events.append("click_post")
            self.fail_at("click_post")
            if self.restriction == "after_click":
                self.active = self.popup

    def snapshot(self, path):
        warning = self.active == self.popup
        frame = Image.new("RGB", (800, 600), "red")
        draw = ImageDraw.Draw(frame)
        left, top, width, height = self.active.geometry
        draw.rectangle((left, top, left + width - 1, top + height - 1), fill="white")
        if self.active == self.moments:
            draw.rectangle((left + width - 35, top, left + width - 1, top + height - 1), fill="#aeaeae")
        font_path = Path("/System/Library/Fonts/Hiragino Sans GB.ttc")
        font = ImageFont.truetype(str(font_path), size=18) if font_path.exists() else ImageFont.load_default()
        draw.text((left + 19, top + 25), self.warning if warning else "Moment composer", fill="black", font=font)
        draw.text((left + 19, top + 96), "OK" if warning else "Visibility", fill="black", font=font)
        if self.active == self.moments:
            draw.rectangle((410, 474, 457, 486), fill="black")  # "Private" on the scope row,
            draw.line((475, 475, 482, 481, 475, 487), fill="gray", width=1)  # and its arrow.
        frame.save(path)
        self.frames.append(path.read_bytes())
        self.events.append("snapshot")
        return [800, 600]

    def recognize(self, _ocr, path):
        if Path(path).name == "visibility.png":
            return [line("Private")]
        with Image.open(path) as crop:
            self.crops.append((crop.size, crop.getpixel((0, 0))))
        if self.active == self.popup:
            return [line(self.warning), line("OK", 180, 100)]
        return [line("Visibility"), line("正常文案")]

    def begin(self, ledger, post_id, digest):
        self.fail_at("ledger", sqlite3.OperationalError)
        return self.real_begin(ledger, post_id, digest)

    def run(self, runtime, state, payload):
        self.real_begin = moments.MomentLedger.begin
        settings = {"window": self.private.geometry, "ocr": "fake-ocr"}
        with ExitStack() as stack:
            for target, overrides in (
                (ui, {
                    "vm_operation": lambda **_: nullcontext(),
                    "guest": self.guest, "open_target": self.open_target, "snapshot": self.snapshot, "recognize": self.recognize,
                    "wechat_desktop": lambda: ui.WeChatDesktop(self.active.xid, (self.private, self.active)),
                    "paste": lambda _: self.fail_at("paste"), "clear_clipboard": lambda: None,
                }),
                (moments, {
                    "is_paused": lambda _: False,
                    "window_named": self.window_named, "wait_window": self.wait_window,
                    "require_label": self.require_label, "click_line": self.click_line,
                    "composer_text": lambda *_: "" if self.stage == "text_verify" else payload["text"],
                    "lines_in": lambda *_: [line("Visible To", x=220, y=470), line("Private", x=410, y=470)],
                    "find_label": lambda *_args, **_kwargs: None,
                    "confirmed": lambda *_: self.stage != "confirm" and self.restriction != "after_click",
                }),
                (moments.time, {"sleep": lambda _: None}),
            ):
                for name, override in overrides.items():
                    stack.enter_context(patch.object(target, name, side_effect=override))
            stack.enter_context(patch.object(moments.MomentLedger, "begin", autospec=True, side_effect=self.begin))
            return moments.post_moment(settings, runtime, state, payload)


class CaptureTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.request = moments.parse_post(request())

    def test_failures_return_the_actual_stage_and_save_the_frame_before_restoring(self):
        cases = [(stage, stage, "window_error" if stage == "open_window" else "uncertain" if stage == "confirm" else "retry")
                 for stage in moments.STAGES]
        cases.extend([("upload", "attach_images", "retry"), ("click_post", "post_button", "uncertain")])
        for failure, stage, status in cases:
            with self.subTest(failure=failure):
                host = FakeComposer(stage=failure)
                result = host.run(self.root, self.root / f"{failure}.db", self.request)
                self.assertEqual((result["status"], result["stage"]), (status, stage))
                screenshot = Path(result["screenshotPath"])
                self.assertTrue(moments.FAILURE_FILE.fullmatch(screenshot.name))
                self.assertTrue(screenshot.name.endswith(f"-{stage}.png"))
                self.assertEqual(screenshot.read_bytes(), host.frames[-1])
                self.assertEqual(screenshot.stat().st_mode & 0o777, 0o600)
                self.assertEqual(screenshot.parent.stat().st_mode & 0o777, 0o700)
                self.assertEqual(host.events[-1], ("open_target", "private"))
                self.assertLessEqual(len(list(screenshot.parent.glob("*.png"))), 5)

    def test_restriction_on_open_is_captured_and_dismissed_then_the_draft_id_can_be_reused(self):
        state = self.root / "restricted.db"
        host = FakeComposer(restriction="open")
        result = host.run(self.root, state, self.request)
        self.assertEqual((result["status"], result["stage"]), ("restricted", "open_window"))
        self.assertNotIn("click_post", host.events)
        self.assertEqual(host.crops, [((330, 180), (255, 255, 255))])
        self.assertEqual(Path(result["screenshotPath"]).read_bytes(), host.frames[0])
        actions = [event[0] for event in host.events if isinstance(event, tuple)]
        self.assertEqual(actions, ["open_target", "dismiss", "open_target"])
        dismiss_command = next(event[1] for event in host.events if isinstance(event, tuple) and event[0] == "dismiss")
        self.assertIn('getactivewindow)" = "44"', dismiss_command)
        self.assertIn("mousemove 420 311 click 1", dismiss_command)
        self.assertIn("close_moments", host.events)
        self.assertEqual(host.active, host.private)
        self.assertEqual(FakeComposer().run(self.root, state, self.request), {"status": "posted"})

    def test_after_click_requires_an_explicit_publish_refusal_to_release_the_ledger(self):
        for warning, status in [(FakeComposer.warning, "restricted"), ("当前账号存在安全风险，部分功能受限", "uncertain")]:
            with self.subTest(status=status):
                state = self.root / f"{status}.db"
                host = FakeComposer(restriction="after_click", warning=warning)
                result = host.run(self.root, state, self.request)
                self.assertEqual((result["status"], result["stage"]), (status, "confirm"))
                self.assertEqual(host.events.count("click_post"), 1)
                if status == "restricted":
                    self.assertEqual(FakeComposer().run(self.root, state, self.request), {"status": "posted"})
                else:
                    self.assertEqual(FakeComposer().run(self.root, state, self.request), {"status": "uncertain"})

    def test_ordinary_feed_caption_and_network_error_are_not_account_restrictions(self):
        valid = [line(FakeComposer.warning), line("确定", y=80)]
        self.assertIsNotNone(moments.restriction_lines(valid, "", inline=True))
        self.assertIsNone(moments.restriction_lines(valid[:1], "", inline=True))
        self.assertIsNone(moments.restriction_lines(valid, FakeComposer.warning, inline=True))
        self.assertIsNone(moments.restriction_lines([line("网络异常，暂时无法发表朋友圈")], "", inline=False))
        host = FakeComposer(stage="open_window")
        self.assertEqual(host.run(self.root, self.root / "chat.db", self.request)["status"], "window_error")
        self.assertEqual(host.crops, [])

    def test_periodic_retention_deletes_seven_day_old_samples_without_a_new_failure(self):
        sample = self.root / "screen.png"
        sample.write_bytes(png())
        for stage in moments.STAGES:
            moments.save_failure_screenshot(self.root, sample, stage)
        directory = self.root / moments.FAILURE_DIRECTORY
        self.assertEqual(len(list(directory.glob("*.png"))), 5)
        stale = next(directory.glob("*.png"))
        now = time.time()
        cutoff = now - moments.FAILURE_AGE
        os.utime(stale, (cutoff, cutoff))
        moments.prune_failure_screenshots(self.root, now=now)
        self.assertFalse(stale.exists())
        self.assertEqual(len(list(directory.glob("*.png"))), 4)


if __name__ == "__main__":
    unittest.main()
