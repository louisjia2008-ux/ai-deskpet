"""Opt-in group conversation triggers against a synthetic cursor, queue and clock."""
from contextlib import ExitStack, nullcontext
from dataclasses import replace
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "wechat-runtime"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from test_wechat_db_intake import ACCOUNT, CONTACT, FINGERPRINT, GROUP, OWNER, ROOM, poll, row
import wechat_listener as listener
from wechat_db_intake import DbIntake, DbScope
from wechat_group_policy import parse_policy, read_group_policy, write_group_policy
from wechat_listener import drop_expired, group_social_supported, reply_texts
from wechat_replies import cloud_request_from_bytes
from wechat_service import read_status, write_status
from wechat_state import WeChatState


class GroupSocialTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.path = self.root / "ledger.db"
        self.state = WeChatState(self.path)
        self.addCleanup(lambda: self.state.db.close())
        self.now = 1_800_000_000
        clock = patch("time.time", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)
        self.owner = DbScope(OWNER, "private", CONTACT)
        self.config = {"mode": "social", "sender": None, "keywords": ["开黑", "Golf"], "randomPercent": 0}
        self.room = DbScope(ROOM, "group", GROUP, parse_policy(self.config, "v1"))
        self.attach()
        self.local = 10

    def attach(self):
        self.intake = DbIntake(self.state, ACCOUNT, FINGERPRINT, [self.owner, self.room])
        self.intake.enroll()
        request = self.intake.request()
        if request.get("baseline"):
            self.intake.apply(request, poll(request, baseline_at=getattr(self, "local", 10)))

    def message(self, body, **fields):
        self.local += 1
        return row(GROUP, local=self.local, body=body, **{"created": self.now, "sender": "member", **fields})

    def admit(self, *messages):
        request = self.intake.request()
        self.intake.apply(request, poll(request, messages))

    def test_policy_round_trip_revision_and_worker_capability(self):
        self.assertEqual(read_group_policy(self.root).public(), {"mode": "mentions", "sender": None})
        policy = write_group_policy(self.root, self.config)
        self.assertEqual(read_group_policy(self.root), policy)
        self.assertEqual(policy, write_group_policy(self.root, self.config))
        self.assertNotEqual(policy.revision, write_group_policy(self.root, {**self.config, "randomPercent": 5}).revision)
        for invalid in ({"keywords": [], "randomPercent": 0}, {"keywords": ["x"] * 13}, {"keywords": ["a" * 33]},
                        {"keywords": ["\u200b"]}, {"randomPercent": True}, {"randomPercent": 101},
                        {"mode": "all"}, {"sender": "someone"}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                parse_policy({**self.config, **invalid})
        self.assertFalse(group_social_supported(read_status(self.root)))
        write_status(self.root, "running")
        self.assertTrue(group_social_supported(read_status(self.root)))
        self.now += 300
        self.assertFalse(group_social_supported(read_status(self.root)))

    def test_keywords_are_literal_and_native_mentions_keep_their_own_lane(self):
        self.admit(self.message("more tennis"), self.message("Golf", sender=ACCOUNT), self.message("开黑", sender=""),
                   self.message("Golf", created=self.now - 301), self.message("Golf", created=self.now + 1),
                   self.message("Golf", message_type=3), self.message("Golf", mentions=["other"]),
                   self.message("/search Golf"), self.message("周末有人打 gOLF 吗？"),
                   self.message("开黑"))
        event, = self.state.pending(ROOM)
        self.assertEqual((event.observation["text"], event.observation["group_social_trigger"]), ("开黑", "keyword"))
        self.assertTrue(self.intake.event_authorized(event))
        self.assertFalse(self.intake.event_authorized(replace(event, observation={**event.observation, "group_social_trigger": "random"})))
        self.assertEqual(reply_texts(event, "group"), (event.observation["text"], event.observation["text"], False))
        self.admit(self.message("在吗", mentions=[ACCOUNT]))
        mention, = self.state.pending(ROOM)
        self.assertNotIn("group_social_trigger", mention.observation)
        self.assertTrue(self.intake.event_authorized(mention))
        self.assertEqual(reply_texts(mention, "group")[1], "在吗")
        self.room = replace(self.room, policy=parse_policy({"mode": "off", "sender": None}, "changed"))
        self.attach()
        self.assertFalse(self.intake.event_authorized(mention))
        self.assertEqual(self.state.pending(ROOM), ())

    def test_random_skips_reactions_bare_links_and_other_members_but_keeps_configured_keywords(self):
        self.room = replace(self.room, policy=parse_policy({**self.config, "keywords": ["Golf", "收到"], "randomPercent": 100}, "v2"))
        self.attach()
        self.admit(*(self.message(text) for text in ("👍🏻", "[握手][笑脸]", "好的！", "OK 👌", "嗯嗯", "+1", "？？", "https://example.test/plan",
                                                     "https://example.test/a  https://example.test/b", "今晚打 Golf 吗 @小林", "问问＠小林要不要去",
                                                     "https://example.test/，@小林 看看")))
        self.assertEqual(self.state.pending(ROOM), ())
        self.admit(self.message("收到"))
        explicit, = self.state.pending(ROOM)
        self.assertEqual(explicit.observation["group_social_trigger"], "keyword")
        self.state.skip(explicit.id)
        self.now += 1800
        self.admit(self.message("路线发在这儿 https://example.test/walk，报名邮箱 help@example.test"))
        free_turn, = self.state.pending(ROOM)
        self.assertEqual(free_turn.observation["group_social_trigger"], "random")

    def test_one_room_burst_prefers_mentions_then_latest_keyword_over_random(self):
        self.room = replace(self.room, policy=parse_policy({**self.config, "randomPercent": 100}, "v2"))
        self.attach()
        self.admit(self.message("今天刚下班"), self.message("周末去开黑吗"), self.message("周六打 gOLF 有人吗？"), self.message("我得先去吃饭"))
        chosen, = self.state.pending(ROOM)
        self.assertEqual(chosen.observation["text"], "周六打 gOLF 有人吗？")
        self.assertTrue(self.state.prepare(chosen.id, "去哪个球场呀？"))
        self.state.db.close()
        self.state = WeChatState(self.path)
        self.attach()
        # The voluntary turn already occupies the only slot. A direct request must displace it
        # before capacity/backpressure is calculated, including a prepared turn after restart.
        with patch("wechat_db_intake._MAX_QUEUE", 1):
            self.admit(self.message("大家开黑吗"), self.message("有空吗", mentions=[ACCOUNT]))
        direct, = self.state.pending(ROOM)
        self.assertEqual(direct.observation["text"], "有空吗")
        self.assertFalse(self.state.mark_attempted(chosen.id))
        self.admit(self.message("Golf 还有位置"))
        self.assertEqual([event.id for event in self.state.pending(ROOM)], [direct.id])
        self.state.skip(direct.id)
        self.admit(self.message("Golf 约明天吧"), self.message("先休息一会"))
        right_after, = self.state.pending(ROOM)
        self.assertEqual(right_after.observation["text"], "Golf 约明天吧")

    def test_simultaneous_mention_yields_without_consuming_a_slot_or_undoing_a_send_attempt(self):
        self.admit(self.message("今晚开黑"), self.message("在吗", mentions=[ACCOUNT]))
        first, = self.state.pending(ROOM)
        self.assertEqual(first.observation["text"], "在吗")
        self.state.skip(first.id)
        self.admit(self.message("开黑还有人吗？"))
        second, = self.state.pending(ROOM)
        self.state.prepare(second.id, "可以呀")
        self.assertTrue(self.state.mark_attempted(second.id))
        self.admit(self.message("明早有空吗", mentions=[ACCOUNT]))
        self.assertTrue(self.state.mark_uncertain(second.id))
        third, = self.state.pending(ROOM)
        self.state.skip(third.id)
        self.admit(self.message("开黑"))
        self.assertEqual(self.state.pending(ROOM), ())
        self.assertEqual([event.id for event in self.state.uncertain(ROOM)], [second.id])

    def test_random_sampling_is_stable_across_restarts_and_distinguishes_messages(self):
        self.room = replace(self.room, policy=parse_policy({**self.config, "randomPercent": 50, "keywords": []}, "changed"))
        self.attach()
        messages = [self.message("普通的新消息") for _ in range(100)]
        def decisions():
            return [self.intake._observation(self.room, message, "1" * 32) is not None for message in messages]
        first = decisions()
        self.assertGreater(sum(first), 20)
        self.assertLess(sum(first), 80)
        self.attach()
        self.assertEqual(first, decisions())
        self.admit(*messages)
        event, = self.state.pending(ROOM)
        self.assertEqual(event.observation["group_social_trigger"], "random")
        self.assertTrue(self.intake.event_authorized(event))

    def test_rate_and_dedupe_survive_restart_including_uncertain_send(self):
        self.admit(self.message("开黑", server="101"))
        first, = self.state.pending(ROOM)
        self.now += 120
        self.assertTrue(self.state.prepare(first.id, "走起"))
        self.assertTrue(self.state.mark_attempted(first.id))
        self.assertTrue(self.state.mark_uncertain(first.id))
        self.state.db.close()
        self.state = WeChatState(self.path)
        self.attach()
        self.now += 1799
        self.admit(self.message("开黑", server="101"), self.message("开黑"))
        self.assertEqual(self.state.pending(ROOM), ())
        self.now += 1
        self.admit(self.message("开黑"), self.message("开黑"))
        second, = self.state.pending(ROOM)
        self.state.skip(second.id)
        self.now += 1800
        self.admit(self.message("开黑"))
        third, = self.state.pending(ROOM)
        self.state.skip(third.id)
        self.now += 1800
        self.admit(self.message("开黑"))
        self.assertEqual(self.state.pending(ROOM), ())
        self.now += 86400
        self.admit(self.message("开黑"))
        self.assertEqual(len(self.state.pending(ROOM)), 1)

    def test_a_prepared_social_reply_expires_before_a_late_send(self):
        self.admit(self.message("开黑"))
        event, = self.state.pending(ROOM)
        self.state.prepare(event.id, "走起")
        self.now += 301
        self.assertFalse(self.intake.event_authorized(self.state.pending(ROOM)[0]))
        self.assertEqual(drop_expired(self.state, ROOM, "group", self.state.pending(ROOM)), [])
        self.assertEqual(self.state.pending(ROOM), ())

    def test_group_delivery_checks_the_target_and_sends_one_plain_text_message(self):
        self.room = replace(self.room, policy=write_group_policy(self.root, self.config))
        self.attach()
        self.admit(self.message("开黑", server="123"))
        event, = self.state.pending(ROOM)
        self.state.prepare(event.id, "给我留个位置呀。", presentation={"split": False, "sticker": False})
        event, = self.state.pending(ROOM)
        sends = []

        def send(action, target, text, settings, path, *, quote, before_send, receipt, **evidence):
            self.assertIsNone(quote)
            self.assertTrue(before_send())
            sends.append((action, target, text))
            self.assertTrue(receipt())

        with (
            patch.object(listener.ui, "vm_operation", return_value=nullcontext()),
            patch.object(listener.ui, "open_target") as open_group,
            patch.object(listener, "verify_group") as verify_group,
            patch.object(listener, "database_event_allowed", side_effect=lambda *args: self.intake.event_authorized(args[-1])),
            patch.object(listener.ui, "run_test", side_effect=send),
            patch.object(listener.ui, "conversation_messages", side_effect=AssertionError("no quote lookup for a social turn")),
        ):
            path = self.root / "screen.png"
            self.assertEqual(listener.deliver(self.state, ROOM, "group", event, {}, path, self.root), "ready")
            open_group.assert_called_once_with({}, path, "group")
            verify_group.assert_called_once_with({}, path, self.root, active=True)
        self.assertEqual(sends, [("send", "group", "给我留个位置呀。")])
        self.assertEqual(self.state.pending(ROOM), ())

    def test_local_and_cloud_listener_turns_preserve_the_entire_members_message(self):
        settings = {"account_name": "助手", "targets": {"private": {"title": "主号"}, "group": {"title": "测试群"}}}
        owner = {"account": "助手", "title": "主号", "fingerprint": FINGERPRINT, "group_fingerprints": ["c" * 64]}
        (self.root / "owner.json").write_text(json.dumps(owner))
        bindings = listener.enrolled_bindings(settings, self.root)
        group = bindings["legacy"]
        owner_scope = DbScope(bindings["private"], "private", CONTACT)
        policy = write_group_policy(self.root, self.config)
        room = DbScope(group, "group", GROUP, policy)
        with WeChatState(self.root / "legacy.db") as state:
            intake = DbIntake(state, ACCOUNT, FINGERPRINT, [owner_scope, room])
            intake.enroll()
            request = intake.request()
            intake.apply(request, poll(request))
            # A previous listener could persist a random reply to a lone reaction. A restart should
            # quietly retire that old turn before trying the model or touching the conversation UI.
            with patch("wechat_db_intake._social_trigger", return_value="random"):
                request = intake.request()
                intake.apply(request, poll(request, [self.message("👍")]))
            old, = state.pending(group)
            self.assertFalse(intake.event_authorized(old))
            with (
                patch.object(listener, "observe_database", return_value={"private": "ready", "legacy": "ready"}),
                patch.object(listener.time, "sleep", side_effect=StopIteration),
                patch.object(listener, "DeskPet", side_effect=AssertionError("stale turn reached model")),
                patch.object(listener.ui, "vm_operation", side_effect=AssertionError("stale turn reached UI")),
                self.assertRaises(StopIteration),
            ):
                listener.run(state, settings, self.root / "screen.png", self.root)
            self.assertEqual(state.pending(group), ())
            for cloud in (False, True):
                with self.subTest(cloud=cloud), ExitStack() as stack:
                    self.now += 1800
                    text = "开黑" + "🏌" * 497 + ("云" if cloud else "本")
                    source = self.message(text)
                    request = intake.request()
                    intake.apply(request, poll(request, [source]))
                    if cloud:
                        path = self.root / "cloud-settings.json"
                        path.write_text(json.dumps({"private": None, "groups": {"legacy": {
                            "providerId": "b3debc88-b63a-4ac5-8e77-26f3d84f0b5a", "model": "synthetic-model"}},
                            "destinations": {"legacy": "a" * 64}}))
                        path.chmod(0o600)
                    route = listener.read_cloud_route(self.root, "group", "legacy")
                    local_model = stack.enter_context(patch.object(listener, "DeskPet"))
                    local_model.return_value.reply_plan.return_value = {"reply": "留个位置呀", "sticker": False}

                    def host(_runtime, message, **_options):
                        checked = cloud_request_from_bytes((json.dumps(message) + "\n").encode())
                        self.assertEqual(checked["text"], text)
                        # DeskPet asks from another process while the reply is written.
                        with WeChatState(self.root / "legacy.db") as ledger:
                            self.assertEqual(listener.authorize_cloud_request(ledger, settings, self.root, checked), route if cloud else "local")
                        if cloud:
                            return {"reply": "留个位置呀", "sticker": False, "routeFingerprint": route}
                        return {"persona": None, "memories": []}

                    transport = stack.enter_context(patch("wechat_replies._host_reply", side_effect=host))
                    stack.enter_context(patch.object(listener, "observe_database", return_value={"private": "ready", "legacy": "ready"}))
                    stack.enter_context(patch.object(listener.time, "sleep", side_effect=StopIteration))
                    stack.enter_context(patch.object(listener.ui, "vm_operation", return_value=nullcontext()))
                    stack.enter_context(patch.object(listener.ui, "open_target"))
                    stack.enter_context(patch.object(listener, "verify_group"))
                    def send(_action, _target, _text, _settings, _path, *, before_send, receipt, **_evidence):
                        self.assertTrue(before_send())
                        self.assertTrue(receipt())
                    delivery = stack.enter_context(patch.object(listener.ui, "run_test", side_effect=send))
                    with self.assertRaises(StopIteration):
                        listener.run(state, settings, self.root / "screen.png", self.root)
                    if cloud:
                        local_model.assert_not_called()
                    else:
                        self.assertEqual(local_model.return_value.reply_plan.call_args.args[2], text)
                    transport.assert_called_once()
                    delivery.assert_called_once()
                    self.assertEqual(state.history(group)[-2]["text"], text)
