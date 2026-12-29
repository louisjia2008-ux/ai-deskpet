"""Several conversations are answered at once; what is sent still goes out one after another, the owner first."""

from contextlib import ExitStack
from pathlib import Path
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "wechat-runtime"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import wechat_listener as listener
from test_wechat_db_intake import ACCOUNT, ALL, CONTACT, FINGERPRINT, GROUP, OWNER, ROOM, poll, row
from wechat_db_intake import DbIntake, DbScope
from wechat_drafts import ReplyDrafts
from wechat_replies import ReplyYielded
from wechat_state import WeChatState


class DraftsTest(unittest.TestCase):
    def setUp(self):
        self.drafts = ReplyDrafts()
        self.addCleanup(self.drafts.close)
        self.gate = threading.Event()
        self.addCleanup(self.gate.set)

    def held(self, stop):
        while not self.gate.wait(0.005):
            stop()
        return "written"

    def test_three_guests_at_once_and_one_place_always_left_for_the_owner(self):
        for guest in "abc":
            self.assertIsNotNone(self.drafts.start(guest, guest, self.held))
        self.assertIsNone(self.drafts.start("d", "d", self.held))
        owner = self.drafts.start("owner", "1", lambda stop: "hello", guest=False)
        self.assertTrue(owner.settled())
        self.gate.set()
        self.assertEqual(self.drafts.take("a").future.result(5), "written")

    def test_a_reply_is_withdrawn_when_its_message_is_gone(self):
        draft = self.drafts.start("room", "1", self.held)
        self.drafts.keep(lambda binding, event: True)
        self.assertTrue(self.drafts.writing("room"))
        self.drafts.keep(lambda binding, event: False)
        with self.assertRaises(ReplyYielded):
            draft.future.result(5)
        self.assertIsNone(self.drafts.find("room", "1"))

    def test_another_message_never_gets_an_earlier_answer(self):
        self.drafts.start("room", "1", lambda stop: "answer to 1")
        self.assertIsNone(self.drafts.find("room", "2"))
        self.assertIsNone(self.drafts.take("room"))


class ListenerTest(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name)
        (self.root / "owner.json").touch(mode=0o600)
        self.state = WeChatState(self.root / "ledger.db")
        self.addCleanup(self.state.db.close)
        self.intake = DbIntake(self.state, ACCOUNT, FINGERPRINT, (
            DbScope(OWNER, "private", CONTACT, display_name="主号"), DbScope(ROOM, "group", GROUP, policy=ALL)))
        self.intake.enroll()
        request = self.intake.request()
        self.intake.apply(request, poll(request))
        self.now = [listener.time.time()]
        self.sent = []

    def admit(self, *rows):
        request = self.intake.request()
        self.intake.apply(request, poll(request, rows))

    def private(self, local, text):
        return row(local=local, created=int(self.now[0]), body=text)

    def room(self, local, text):
        return row(GROUP, local=local, sender="member", created=int(self.now[0]), body=text)

    def listen(self, write, each_poll):
        """Runs the real loop; `each_poll` plays the outside world between two polls."""
        polls = 0

        def turn(*_args):
            nonlocal polls
            polls += 1
            self.assertLess(polls, 60, "the loop never settled")
            each_poll(polls)
            self.now[0] += 1

        def deliver(state, _binding, target, event, *_args, **_options):
            self.assertTrue(state.mark_attempted(event.id))
            self.assertTrue(state.mark_sent(event.id))
            self.sent.append((target, event.reply))
            return "ready"

        values = {"is_paused": False, "enrolled_groups": {"group": object()}, "enrolled_bindings": {"private": OWNER, "group": ROOM},
                  "transcript_scopes": {OWNER: ("private", "主号"), ROOM: ("group", "群")}, "database_event_allowed": True,
                  "observe_database": {"private": "ready", "group": "ready"}, "event_group_policy": ("ready", None),
                  "settings_for_group": {"account_name": "小桌宠"}, "group_speaker": {}, "reply_group_id": None,
                  "read_reply_settings": {**listener.DEFAULT_REPLY, "stickers": False}, "read_cloud_route": "route",
                  "reply_route_matches": True, "announce_reply": None, "owner_command_plan": None, "write_status": None}
        clock = SimpleNamespace(time=lambda: self.now[0], monotonic=lambda: self.now[0], sleep=turn)
        with ExitStack() as stack:
            for key, value in values.items():
                stack.enter_context(patch.object(listener, key, return_value=value))
            stack.enter_context(patch.object(listener, "deliver", side_effect=deliver))
            stack.enter_context(patch.object(listener, "cloud_reply_plan", side_effect=write))
            stack.enter_context(patch.object(listener.FriendReplyLane, "step", return_value=None))
            stack.enter_context(patch.object(listener, "time", clock))
            stack.enter_context(patch("wechat_state.time", SimpleNamespace(time=lambda: self.now[0])))
            stack.enter_context(patch.object(ReplyDrafts, "wait", lambda _drafts, _seconds: (threading.Event().wait(0.01), turn())))
            with self.assertRaises(StopIteration):
                listener.run(self.state, {"account_name": "小桌宠"}, Path("/unused"), self.root)

    def test_a_long_reply_to_a_group_does_not_hold_the_owner_and_the_other_way_round(self):
        gates = {"private": threading.Event(), "group": threading.Event()}
        asked = []

        def write(_runtime, request, _route, *, stop):
            asked.append(request["target"])
            while not gates[request["target"]].wait(0.005):
                stop()
            return {"reply": f"to {request['target']}", "sticker": False}

        self.admit(self.room(11, "群里问一句"))

        def world(polls):
            if polls == 2:
                self.admit(self.private(11, "主人问一句"))
            if len(asked) == 2 and not self.sent:
                gates["private"].set()
            if self.sent == [("private", "to private")]:
                gates["group"].set()
            if len(self.sent) == 2:
                raise StopIteration

        self.listen(write, world)
        self.assertEqual(asked, ["group", "private"])
        self.assertEqual(self.sent, [("private", "to private"), ("group", "to group")])

    def test_the_owner_stops_a_reply_while_it_is_being_written(self):
        stopped = []

        def write(_runtime, request, _route, *, stop):
            try:
                while True:
                    threading.Event().wait(0.005)
                    stop()
            except ReplyYielded:
                stopped.append(request["text"])
                raise

        self.admit(self.private(11, "给我写一篇很长的文章"))
        started = Mock()

        def world(polls):
            pending = self.state.pending(OWNER)
            if polls == 5:
                started(len(pending))
                self.admit(self.private(12, "/stop"))
            if self.sent:
                raise StopIteration

        self.listen(write, world)
        self.assertEqual(self.sent, [("private", listener.STOPPED_NOTICE)])
        started.assert_called_once_with(1)
        for _ in range(200):
            if stopped:
                break
            threading.Event().wait(0.01)
        self.assertEqual(stopped, ["给我写一篇很长的文章"])
        self.assertEqual(self.state.pending(OWNER), ())


if __name__ == "__main__":
    unittest.main()
