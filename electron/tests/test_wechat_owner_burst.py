"""Synthetic ingress, restart and listener-loop checks for the bound owner's text turns."""
from contextlib import ExitStack
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from test_wechat_db_intake import ACCOUNT, CONTACT, FINGERPRINT, OWNER, DbIntake, DbScope, WeChatState, poll, row
import wechat_listener as listener
import wechat_state as ledger


class OwnerBurstTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        (self.root / "owner.json").touch()
        self.now = 1_800_000_000
        self.local_id = 10
        self.clock = SimpleNamespace(time=lambda: self.now, monotonic=lambda: self.now)
        self.stack = self.enterContext(ExitStack())
        self.stack.enter_context(patch.object(ledger, "time", self.clock))
        self.reopen()
        self.intake.enroll()
        request = self.intake.request()
        self.intake.apply(request, poll(request))
        self.state.register_transcript_scopes({OWNER: ("private", "Fixture owner")})

    def reopen(self):
        self.state = self.enterContext(WeChatState(self.root / "fixture.db"))
        self.intake = DbIntake(self.state, ACCOUNT, FINGERPRINT, (DbScope(OWNER, "private", CONTACT, display_name="Owner"),))

    def receive(self, *texts):
        messages = []
        for text in texts:
            self.local_id += 1
            messages.append(row(local=self.local_id, created=self.now, body=text))
        request = self.intake.request()
        return self.intake.apply(request, poll(request, messages))

    def settle(self, *, backlog=False):
        head = self.state.pending(OWNER)[0]
        return self.state.settle_owner_input(OWNER, head.id, listener.ordinary_owner_fragment, backlog=backlog)

    def test_silence_tracks_last_fragment_and_sealed_turn_is_immutable_across_restart(self):
        self.receive("周五去打球，", "先约下午两点")
        self.assertIsNone(self.settle())
        self.now += 4
        self.receive("改到三点")
        self.assertIsNone(self.settle())
        self.reopen()
        self.now += 4
        self.assertIsNone(self.settle())
        self.now += 1
        frozen = self.settle()
        self.assertEqual(listener.reply_texts(frozen, 'private'), ("周五去打球，\n先约下午两点\n改到三点",) * 2 + (False,))
        self.assertTrue(self.intake.event_authorized(frozen))
        self.assertFalse(self.state.owner_input_after(OWNER, frozen.observation["owner_burst"]["through"]))
        self.receive("这次换一件事")
        self.reopen()
        self.assertTrue(self.state.owner_input_after(OWNER, frozen.observation["owner_burst"]["through"]))
        self.assertEqual(self.settle(), frozen)
        self.assertEqual([e.observation["text"] for e in self.state.pending(OWNER)], ["周五去打球，", "这次换一件事"])
        self.assertEqual([e["text"] for e in self.state.transcript_batch()["entries"]], ["周五去打球，", "先约下午两点", "改到三点", "这次换一件事"])

    def test_last_look_before_a_reply_is_known_but_not_while_the_owner_asked_to_wait(self):
        self.assertFalse(self.state.owner_turn_closes_within(OWNER, 3))
        self.receive("明天去看海")
        self.assertFalse(self.state.owner_turn_closes_within(OWNER, 3))
        self.assertIsNone(self.settle())
        self.assertFalse(self.state.owner_turn_closes_within(OWNER, 3))
        self.now += 3
        self.assertIsNone(self.settle())
        self.assertTrue(self.state.owner_turn_closes_within(OWNER, 3))
        self.receive("还没想好，等我说完")
        self.assertIsNone(self.settle())
        self.now += 60
        self.assertFalse(self.state.owner_turn_closes_within(OWNER, 3))

    def test_explicit_hold_keeps_context_across_40_seconds_and_natural_punctuation_extends_quiet(self):
        self.receive("帮我安排周六，等我说完")
        self.assertIsNone(self.settle())
        self.now += 40
        self.assertIsNone(self.settle())
        self.assertFalse(listener.owner_turn_waiting(self.state, OWNER))
        self.reopen()
        self.receive("地点是练习场，")
        self.now += 10
        self.assertIsNone(self.settle())
        self.receive("带上球杆")
        self.now += 5
        self.assertEqual(listener.reply_texts(self.settle(), "private")[0], "帮我安排周六，等我说完\n地点是练习场，\n带上球杆")

    def test_explicit_command_ends_a_held_request_without_authorizing_its_prefix(self):
        self.receive("帮我建一个任务，等我说完", "/confirm 765432", "换个话题")
        self.assertIsNone(self.settle())
        self.assertEqual([e.observation["text"] for e in self.state.pending(OWNER)], ["/confirm 765432", "换个话题"])
        self.assertEqual(self.settle().observation["text"], "/confirm 765432")

    def test_already_queued_correction_crosses_the_normal_window_but_independent_topic_stays_separate(self):
        self.receive("帮我设置周四下午的提醒")
        self.assertIsNone(self.settle())
        self.now += 8
        self.receive("不对，改成周五下午")
        self.assertIsNone(self.settle())
        self.now += 8
        self.receive("今晚打球带什么好")
        frozen = self.settle()
        self.assertEqual(listener.reply_texts(frozen, "private")[0], "帮我设置周四下午的提醒\n不对，改成周五下午")
        self.assertEqual(self.state.pending_count(OWNER), 2)

    def test_queue_capacity_holds_cursor_and_an_oversize_turn_never_exposes_its_prefix(self):
        texts = [str(i) + "字" * 925 for i in range(9)]
        result = self.receive(*texts)
        self.assertTrue(result.has_more)
        self.assertEqual(self.state.pending_count(OWNER), 6)
        self.assertIsNone(self.settle(backlog=True))
        self.assertEqual(self.state.pending_count(OWNER), 1)
        request = self.intake.request()
        self.intake.apply(request, poll(request, [row(local=11+i, created=self.now, body=texts[i]) for i in range(6, 9)]))
        self.assertIsNone(self.settle())
        self.now += 5
        frozen = self.settle().observation
        self.assertTrue(frozen["owner_burst"]["overflow"])
        self.assertEqual(frozen["owner_burst"]["count"], 9)
        self.assertEqual(frozen["owner_burst"]["text"], "")
        self.assertIsNotNone(listener.burst_notice(frozen))
        self.assertEqual(len(self.state.transcript_batch()["entries"]), 9)

    def test_listener_waits_for_four_messages_and_sends_one_answer_to_the_final_correction(self):
        lines = ["十分钟后提醒我", "是要提醒我和教练联系", "等等，我刚看了日程", "改成周五下午三点"]
        started = self.now
        def observe(*_args):
            n = self.now - started
            if n in (0, 3, 6, 9):
                self.receive(lines[n // 3])
                head = self.state.pending(OWNER)[0]
                direct = {"target": "private", "groupId": None, "binding": OWNER, "eventId": head.id,
                          "text": lines[0], "ownerCommand": True, "history": [], "split": False, "stickers": False}
                self.assertIsNone(listener.authorize_cloud_request(self.state, {}, self.root, direct))
            return {"private": "ready"}
        def model(_runtime, request, *_args, stop):
            self.assertGreaterEqual(self.now - started, 14)
            self.assertEqual(request["text"], "\n".join(lines))
            with WeChatState(self.root / "fixture.db") as ledger:  # DeskPet asks from another process.
                self.assertEqual(listener.authorize_cloud_request(ledger, {}, self.root, request), "fixture-route")
            return {"reply": "按你最后说的周五下午三点。", "sticker": False}
        def deliver(state, _binding, _target, event, *_args, **_kwargs):
            self.assertTrue(state.mark_attempted(event.id))
            self.assertTrue(state.mark_sent(event.id))
            return "ready"
        def sleep(_seconds):
            if self.now - started >= 18:
                raise StopIteration
            self.now += 3
        self.clock.sleep = sleep
        self.stack.enter_context(patch.object(listener, "time", self.clock))
        for name, value in {"is_paused": False, "enrolled_groups": {}, "enrolled_bindings": {"private": OWNER},
                "transcript_scopes": {OWNER: ("private", "Owner")}, "database_event_allowed": True,
                "read_reply_settings": {**listener.DEFAULT_REPLY}, "read_cloud_route": "fixture-route",
                "reply_route_matches": True, "write_status": None, "log": None}.items():
            self.stack.enter_context(patch.object(listener, name, return_value=value))
        self.stack.enter_context(patch.object(listener, "observe_database", side_effect=observe))
        self.stack.enter_context(patch.object(listener.FriendReplyLane, "step", return_value=None))
        self.stack.enter_context(patch.object(listener, "deliver", side_effect=deliver))
        generate = self.stack.enter_context(patch.object(listener, "cloud_reply_plan", side_effect=model))
        owner_command = self.stack.enter_context(patch.object(listener, "owner_command_plan"))
        tool = self.stack.enter_context(patch.object(listener, "read_tool_plan"))
        with self.assertRaises(StopIteration):
            listener.run(self.state, {"account_name": "Fixture"}, self.root / "unused.png", self.root)
        generate.assert_called_once()
        owner_command.assert_not_called()
        tool.assert_not_called()
        self.assertEqual(self.state.pending_count(OWNER), 0)
        self.assertEqual(self.state.history(OWNER, owner=True)[-2]["text"], "\n".join(lines))
