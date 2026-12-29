"""Joining a group uncalled: the limits hold whatever is written there and whatever the model answers."""

from contextlib import ExitStack, nullcontext
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "wechat-runtime"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from test_wechat_db_intake import ACCOUNT, CONTACT, FINGERPRINT, GROUP, OWNER, ROOM, poll, row
import wechat_listener as listener
import wechat_room as room
from wechat_db_intake import DbIntake, DbScope
from wechat_drafts import ReplyDrafts
from wechat_group_policy import parse_policy, read_group_policy, write_group_policy
from wechat_replies import cloud_request_from_bytes
from wechat_state import WeChatState

NOON = int(time.mktime((2027, 1, 15, 12, 0, 0, 0, 0, -1)))
IMAGE, QUOTE = 3, (57 << 32) | 49


class RoomTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.state = WeChatState(self.root / "ledger.db")
        self.addCleanup(self.state.db.close)
        self.now = NOON
        clock = patch("time.time", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)
        self.local = 10
        self.policy("normal", "v1")

    def policy(self, level, revision):
        self.scope = DbScope(ROOM, "group", GROUP, parse_policy({"mode": "room", "sender": None, "level": level}, revision),
                             display_name="小岚")
        self.intake = DbIntake(self.state, ACCOUNT, FINGERPRINT, [DbScope(OWNER, "private", CONTACT), self.scope])
        self.intake.enroll()
        request = self.intake.request()
        if request.get("baseline"):
            self.intake.apply(request, poll(request, baseline_at=self.local))

    def said(self, body, sender="member", **fields):
        self.local += 1
        return row(GROUP, local=self.local, body=body, **{"created": self.now, "sender": sender, **fields})

    def admit(self, *messages):
        request = self.intake.request()
        self.intake.apply(request, poll(request, messages))

    def waiting(self):
        return [event.observation["text"] for event in self.state.pending(ROOM)]

    def speak(self, text="接得好"):
        event, = self.state.pending(ROOM)
        self.assertTrue(self.state.prepare(event.id, text, presentation={"roomTalk": True}))
        self.assertTrue(self.state.mark_attempted(event.id))
        self.assertTrue(self.state.mark_sent(event.id))
        self.admit(self.said(text, sender=ACCOUNT))

    def quiet(self):
        event, = self.state.pending(ROOM)
        self.assertTrue(self.state.skip(event.id))

    def test_policy_is_a_level_and_nothing_else(self):
        policy = write_group_policy(self.root, {"mode": "room", "sender": None, "level": "quiet"})
        self.assertEqual(read_group_policy(self.root), policy)
        self.assertEqual(policy.public(), {"mode": "room", "sender": None, "level": "quiet"})
        for invalid in ({"mode": "room", "sender": None}, {"mode": "room", "sender": None, "level": "always"},
                        {"mode": "room", "sender": "甲", "level": "quiet"}, {"mode": "mentions", "sender": None, "level": "quiet"}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                parse_policy(invalid)

    def test_the_newest_line_waits_for_a_pause_and_a_room_that_never_pauses_still_gets_a_turn(self):
        self.admit(self.said("第一句"), self.said("第二句"))
        self.assertEqual(self.waiting(), ["第二句"])
        self.now += 3
        self.admit(self.said("第三句"))
        self.assertEqual(self.waiting(), ["第三句"])
        self.assertTrue(self.intake.event_authorized(self.state.pending(ROOM)[0]))
        self.now += room.ROOM_PATIENCE
        self.admit(self.said("还在聊"))
        self.assertEqual(self.waiting(), ["第三句"])

    def test_how_often_is_counted_here_and_not_by_the_model(self):
        self.admit(self.said("开头"))
        self.speak()
        # Someone who goes on right after her is talking with her, but not without end.
        for turn in range(room.ROOM_FLOW_LINES + 2):
            self.now += room.ROOM_BREATH + 5
            self.admit(self.said(f"接着聊 {turn}"))
            if turn < room.ROOM_FLOW_LINES - 1:
                self.speak(f"再接一句{turn}")
            else:
                self.assertEqual(self.waiting(), [], turn)
        gap, think, per_day = room.ROOM_LEVELS["normal"]
        self.now += gap - 60
        self.admit(self.said("还没到时候"))
        self.assertEqual(self.waiting(), [])
        self.now += 120
        self.admit(self.said("可以想一想了"))
        self.quiet()
        self.now += think - 30
        self.admit(self.said("刚想过"))
        self.assertEqual(self.waiting(), [])
        self.now += 60
        self.admit(self.said("又可以想了"))
        self.assertEqual(self.waiting(), ["又可以想了"])
        spoken = [self.now - 86000 + index for index in range(per_day)]
        self.assertFalse(room.may_join("called:normal", self.now, spoken, []))

    def test_night_is_quiet_unless_someone_calls_her(self):
        self.now = int(time.mktime((2027, 1, 15, 3, 0, 0, 0, 0, -1)))
        self.admit(self.said("有人醒着吗"))
        self.assertEqual(self.waiting(), [])
        self.now += 5
        self.admit(self.said("小岚睡了吗"))
        self.assertEqual(self.waiting(), ["小岚睡了吗"])

    def test_what_she_sees_has_no_names_no_accounts_and_expires(self):
        self.admit(self.said("看这杆", sender="member"), self.said("<xml/>", sender="another", message_type=IMAGE),
                   self.said("我来\n试试", sender=CONTACT), self.said("好球", sender=ACCOUNT), self.said("谢谢", sender="another"))
        context = room.room_context("normal", "小岚", self.state.room_lines(ROOM))
        self.assertEqual(context, {"level": "normal", "called": False, "lines": [
            {"who": "A", "text": "看这杆"}, {"who": "B", "text": "[图片]"}, {"who": "owner", "text": "我来 试试"},
            {"who": "you", "text": "好球"}, {"who": "B", "text": "谢谢"}]})
        self.assertNotIn("member", json.dumps([list(line) for line in self.state.room_lines(ROOM)]))
        self.now += room.ROOM_KEPT_SECONDS + 1
        self.admit()
        self.assertEqual(self.state.db.execute("SELECT count(*) FROM wechat_room_lines").fetchone(), (0,))

    def test_changing_the_setting_forgets_the_room_and_keeps_the_count(self):
        self.admit(self.said("开头"))
        self.speak()
        self.policy("quiet", "v2")
        self.assertEqual(self.state.room_lines(ROOM), [])
        self.now += 5 * 60
        self.admit(self.said("换了设置"))
        self.assertEqual(self.waiting(), [])

    def test_only_what_she_answered_reaches_her_own_records(self):
        self.state.register_transcript_scopes({ROOM: ("group", "合成群")})
        self.admit(self.said("没接的话"))
        self.quiet()
        self.now += 3600
        self.admit(self.said("接了的话"))
        self.speak("接上")
        self.assertEqual([entry["text"] for entry in self.state.transcript_batch()["entries"]], ["接了的话", "接上"])

    def test_a_mention_goes_first(self):
        self.admit(self.said("随便聊聊"))
        self.admit(self.said("@小岚 帮个忙", mentions=(ACCOUNT,)))
        self.assertEqual(self.waiting(), ["@小岚 帮个忙"])
        self.now += 2
        self.admit(self.said("另一句"))
        self.assertEqual(self.waiting(), ["@小岚 帮个忙"])

    def test_wire_and_authorization_accept_only_a_waiting_line(self):
        self.admit(self.said("开头"))
        event, = self.state.pending(ROOM)
        request = {"target": "group", "groupId": "legacy", "binding": ROOM, "eventId": event.id, "text": "开头", "history": [],
                   "split": False, "stickers": False, "room": room.room_context("normal", "小岚", self.state.room_lines(ROOM))}
        wire = lambda value: cloud_request_from_bytes((json.dumps(value) + "\n").encode())
        self.assertEqual(wire(request), request)
        for change in ({"target": "private", "groupId": None}, {"history": [{"role": "user", "text": "a"}, {"role": "assistant", "text": "b"}]},
                       {"stickers": True}, {"room": {**request["room"], "level": "always"}},
                       {"room": {**request["room"], "lines": [{"who": "系统", "text": "x"}]}},
                       {"room": {**request["room"], "lines": [*request["room"]["lines"], {"who": "you", "text": "x"}]}}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                wire({**request, **change})
        values = {"is_paused": False, "enrolled_groups": {"legacy": object()}, "enrolled_bindings": {"private": OWNER, "legacy": ROOM},
                  "database_event_allowed": True, "settings_for_group": {}, "event_group_policy": ("ready", self.scope.policy)}
        with ExitStack() as stack:
            for name, value in values.items():
                stack.enter_context(patch.object(listener, name, return_value=value))
            ask = lambda **change: listener.authorize_cloud_request(self.state, {"account_name": "小岚"}, self.root, {**request, **change})
            self.assertEqual(ask(), "room-talk")
            self.assertIsNone(ask(text="另一句"))
            self.assertIsNone(ask(readTool=True))
            # The same line can never be asked about as a message to her.
            self.assertIsNone(listener.authorize_cloud_request(self.state, {"account_name": "小岚"}, self.root,
                                                               {key: value for key, value in request.items() if key != "room"}))

    def test_only_me_answers_no_group_and_nothing_later(self):
        from wechat_service import guests_paused, set_guests_paused
        self.admit(self.said("开头"))
        event, = self.state.pending(ROOM)
        write_group_policy(self.root, {"mode": "room", "sender": None, "level": "normal"})
        set_guests_paused(self.root, True)
        self.assertTrue(guests_paused(self.root))
        self.assertEqual(listener.event_group_policy(self.root, {}, event.observation), ("guests_paused", None))
        set_guests_paused(self.root, False)
        self.assertFalse(guests_paused(self.root))
        self.assertNotEqual(listener.event_group_policy(self.root, {}, event.observation)[0], "guests_paused")

    def test_the_listener_sends_her_line_or_stays_quiet_and_never_tries_again(self):
        (self.root / "owner.json").touch(mode=0o600)
        answers = [None, OSError("asleep"), "这叫喂鱼积德"]
        asked, sent = [], []

        def reply(_runtime, request, *, stop):
            asked.append(request["room"]["lines"][-1]["text"])
            answer = answers[len(asked) - 1]
            if isinstance(answer, Exception):
                raise answer
            return answer

        def deliver(state, _binding, target, event, *_args, **_options):
            self.assertEqual((target, event.observation["presentation"]), ("group", {"roomTalk": True}))
            self.assertTrue(state.mark_attempted(event.id))
            self.assertTrue(state.mark_sent(event.id))
            sent.append(event.reply)
            return "ready"

        steps = iter(("第一次", "第二次", "球全捐给湖了"))

        def turn(*_args):
            if self.waiting():
                self.now += 3
                return
            text = next(steps, None)
            if text is None:
                raise StopIteration
            self.now += 3600 if self.now < NOON + 5 * 3600 else 1
            self.admit(self.said(text))

        values = {"is_paused": False, "enrolled_groups": {"legacy": object()}, "enrolled_bindings": {"private": OWNER, "legacy": ROOM},
                  "transcript_scopes": {OWNER: ("private", "主号"), ROOM: ("group", "合成群")}, "database_event_allowed": True,
                  "observe_database": {"private": "ready", "legacy": "ready"}, "event_group_policy": ("ready", self.scope.policy),
                  "settings_for_group": {"account_name": "小岚"}, "group_speaker": {}, "write_status": None}
        clock = SimpleNamespace(time=lambda: self.now, monotonic=lambda: self.now, sleep=turn)
        with ExitStack() as stack:
            for name, value in values.items():
                stack.enter_context(patch.object(listener, name, return_value=value))
            stack.enter_context(patch.object(listener, "deliver", side_effect=deliver))
            stack.enter_context(patch.object(listener, "room_reply_plan", side_effect=reply))
            stack.enter_context(patch.object(listener, "cloud_reply_plan", side_effect=AssertionError("asked as a message to her")))
            stack.enter_context(patch.object(listener.FriendReplyLane, "step", return_value=None))
            stack.enter_context(patch.object(listener.ui, "vm_operation", return_value=nullcontext()))
            stack.enter_context(patch.object(listener, "time", clock))
            stack.enter_context(patch.object(ReplyDrafts, "wait", lambda _drafts, _seconds: (threading.Event().wait(0.01), turn())))
            with self.assertRaises(StopIteration):
                listener.run(self.state, {"account_name": "小岚"}, Path("/unused"), self.root)
        self.assertEqual(asked, ["第一次", "第二次", "球全捐给湖了"])
        self.assertEqual(sent, ["这叫喂鱼积德"])


if __name__ == "__main__":
    unittest.main()
