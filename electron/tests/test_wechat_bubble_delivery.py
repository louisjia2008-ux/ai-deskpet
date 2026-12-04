"""Synthetic owner conversations exercise per-click guards, restart and late receipts."""
from contextlib import ExitStack, nullcontext
import json
from pathlib import Path
import sys
import time
from tempfile import TemporaryDirectory
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "wechat-runtime"))

import wechat_listener as listener
from wechat_bubbles import owner_reply_parts, part_ends
from wechat_replies import reply_parts_field
from wechat_state import WeChatState, digest_day_end


class BubbleTextTest(unittest.TestCase):
    def test_structured_parts_and_exact_complete_boundaries(self):
        parts = ["好哇！", "你先说说？", "我听着呢。"]
        reply = parts[0] + " " + parts[1] + parts[2]
        self.assertEqual(owner_reply_parts(reply, parts), parts)
        self.assertEqual(part_ends(reply, parts), [3, 9, len(reply)])
        for wrong in ([parts[0], parts[2]], ["你先说说？", "好哇！"], ["a"]*4, [], "wrong"):
            self.assertEqual(reply_parts_field({"parts": wrong}, reply, True), {})
        self.assertEqual(reply_parts_field({"parts": parts}, reply, False), {})
        self.assertEqual(owner_reply_parts('短句。'), ['短句。'])
        self.assertEqual(owner_reply_parts('去 https://example.org/a 看。', ['去', 'https://example.org/a 看。']), ['去 https://example.org/a 看。'])
        long = ('我先记下来啦。' + '明天有空再来说这件事。')*14
        planned = owner_reply_parts(long)
        self.assertTrue(1 < len(planned) <= 3); self.assertEqual(''.join(planned), long)


class BubbleDeliveryTest(unittest.TestCase):
    binding, event_id = "f" * 64, "e" * 64
    parts = ["先跟我说说。", "那最后一杆呢？", "后来怎么样？"]
    def setUp(self):
        self.temp = TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.state = WeChatState(self.root / 'ledger.sqlite'); self.addCleanup(self.state.db.close)
        self.reply = ' '.join(self.parts)
        observed = {"text": "打完球了", "sender": "owner", "database": {"account_id": "fixture", "conversation_id": "owner", "target": "private"},
                    "owner_burst": {"through": 1, "text": "打完球了"}}
        with self.state.db:
            self.state.db.execute("INSERT INTO wechat_occurrences VALUES (?, ?, 1, ?, 'pending', NULL)",
                                  (self.event_id, self.binding, json.dumps(observed)))
            self.state.db.execute("INSERT INTO wechat_transcript_scopes VALUES (?, 'private', 'fixture')", (self.binding,))
        self.assertTrue(self.state.prepare(self.event_id, self.reply, presentation={"ownerChatBubbles": True, "split": True, "parts": self.parts}))
        self.event = self.state.pending(self.binding)[0]
        self.clicked = []
        self.fresh = Mock(return_value=True)
        self.queued = Mock(return_value=False)
        stack = self.enterContext(ExitStack())
        for name in ('is_paused', 'verify_owner', 'log', 'database_receipt'):
            stack.enter_context(patch.object(listener, name, return_value=False))
        stack.enter_context(patch.object(listener, 'prepared_sticker', return_value=None))
        for name in ('reply_route_matches', 'database_event_allowed'):
            stack.enter_context(patch.object(listener, name, return_value=True))
        stack.enter_context(patch.object(listener, 'owner_bubble_can_continue', self.fresh))
        stack.enter_context(patch.object(self.state, 'owner_input_after', self.queued, create=True))
        stack.enter_context(patch.object(listener, 'read_reply_settings', return_value={'split': True, 'stickers': False}))
        stack.enter_context(patch.object(listener.ui, 'vm_operation', side_effect=nullcontext))
        stack.enter_context(patch.object(listener.ui, 'open_target'))
        stack.enter_context(patch.object(listener.time, 'sleep'))

    def deliver(self, *, unknown_at=None):
        def fake_send(_action, _target, text, _settings, _path, **options):
            options['remember_visual']({'kind': 'text', 'text': text})
            self.assertTrue(options['before_send']())
            self.clicked.append(text)
            if len(self.clicked) == unknown_at:
                raise listener.ui.AttemptUncertain('synthetic missing receipt')
            self.assertTrue(options['receipt']())
        with patch.object(listener.ui, 'run_test', side_effect=fake_send):
            return listener.deliver(self.state, self.binding, 'private', self.event, {}, self.root / 'frame', self.root)

    def assert_history(self, answer):
        self.assertEqual(self.state.history(self.binding)[-1], {'role': 'assistant', 'text': answer})
        self.assertEqual(self.state.db.execute("SELECT text FROM wechat_transcript WHERE role='assistant'").fetchall(), [(answer,)])

    def test_three_confirmed_parts_are_archived_as_one_complete_turn(self):
        self.assertEqual(self.deliver(), 'ready')
        self.assertEqual(self.clicked, self.parts)
        self.assert_history(self.reply)
        self.assertEqual(self.fresh.call_count, 2)

    def test_a_single_confirmed_text_survives_an_interrupted_optional_sticker(self):
        self.state.db.execute("UPDATE wechat_occurrences SET reply=?, observation=json_set(observation, '$.presentation.parts', json(?))",
                              (self.parts[0], json.dumps(self.parts[:1])))
        self.event = self.state.pending(self.binding)[0]
        self.fresh.return_value = False
        def staged_sticker(_target, _settings, _path, _image, **options):
            options['before_send']()
            self.fail('An interrupted sticker reached the click')
        with patch.object(listener, 'prepared_sticker', return_value=b'synthetic'), \
             patch.object(listener, 'read_reply_settings', return_value={'split': True, 'stickers': True}), \
             patch.object(listener.ui, 'run_sticker', side_effect=staged_sticker) as sticker:
            self.assertEqual(self.deliver(), 'ready')
        sticker.assert_called_once()
        self.assertEqual(self.clicked, self.parts[:1])
        self.assert_history(self.parts[0])

    def test_second_or_third_paste_cannot_send_after_db_detects_a_new_turn(self):
        self.fresh.side_effect = [True, False]
        self.assertEqual(self.deliver(), 'ready')
        self.assertEqual(self.clicked, self.parts[:2]); self.assert_history(' '.join(self.parts[:2]))
        self.assertFalse(self.state.pending(self.binding))

    def test_an_already_queued_new_turn_stops_after_first_receipt(self):
        self.queued.return_value = True
        self.assertEqual(self.deliver(), 'ready')
        self.assertEqual(self.clicked, self.parts[:1]); self.assert_history(self.parts[0]); self.fresh.assert_not_called()

    def test_digest_context_publishes_only_confirmed_prefix_with_digest_expiry_and_original_event_id(self):
        expiry = digest_day_end(time.time())
        self.state.db.execute("UPDATE wechat_occurrences SET observation=json_set(observation,'$.presentation.dailyDigestUntil',?) WHERE id=?",
                              (expiry, self.event_id))
        self.event = self.state.pending(self.binding)[0]
        self.queued.return_value = True
        self.assertEqual(self.deliver(), 'ready')
        self.assertEqual(self.state.db.execute("SELECT reply, expires_at FROM wechat_digest_history").fetchall(), [(self.parts[0], expiry)])
        self.assertEqual(self.state.db.execute("SELECT reply FROM wechat_history").fetchall(), [])
        self.assertEqual(self.state.db.execute("SELECT text FROM wechat_transcript WHERE role='assistant'").fetchall(), [])
        [receipt] = self.state.transcript_batch()['entries']
        self.assertEqual((receipt['id'], receipt['binding'], receipt['text'], receipt['wechatDigest']),
                         (self.event_id, self.binding, self.parts[0], True))

    def test_disabling_bubbles_after_the_first_receipt_withdraws_the_rest(self):
        with patch.object(listener, 'read_reply_settings', side_effect=[
                {'split': True, 'stickers': False}, {'split': False, 'stickers': False}]):
            self.assertEqual(self.deliver(), 'ready')
        self.assertEqual(self.clicked, self.parts[:1]); self.assert_history(self.parts[0])

    def test_unknown_second_click_records_only_first_when_manually_resolved(self):
        self.assertEqual(self.deliver(unknown_at=2), 'send_uncertain')
        [uncertain] = self.state.uncertain(self.binding)
        self.assertEqual(uncertain.observation['confirmed_text_end'], len(self.parts[0]))
        self.assertEqual(self.state.history(self.binding), [])
        self.assertEqual(self.state.acknowledge_uncertain(self.binding), 1)
        self.assert_history(self.parts[0]); self.assertEqual(self.clicked, self.parts[:2])

    def replay_receipts(self, confirmed):
        pin = SimpleNamespace(retired=False, target='private', account_id='fixture', conversation_id='owner')
        with patch.object(listener.DbIntake, 'pins', return_value={self.binding: pin}), \
             patch.object(listener, 'database_send_matches', return_value=confirmed), \
             patch.object(listener, 'verify_owner_window'), patch.object(listener.ui, 'active_window_id', return_value=1), \
             patch.object(listener.ui, 'verify_title', return_value=False), patch.object(listener.ui, 'run_test') as send:
            listener.reconcile_conversation_sends(self.state, {}, self.root / 'frame', self.root, {},
                                                   {'private': self.binding}, {self.binding: pin}, Mock())
            send.assert_not_called()

    def test_restart_after_first_receipt_never_replays_or_waits_for_a_second_receipt(self):
        end = len(self.parts[0])
        self.assertTrue(self.state.mark_attempted(self.event_id, receipt_proof={'version': 1, 'final': False, 'bubble_end': end}))
        self.assertTrue(self.state.confirm_bubble_part(self.event_id, end))
        self.state.recover_attempted(self.binding)
        self.replay_receipts(False)
        self.assert_history(self.parts[0])
        self.assertFalse(self.state.uncertain(self.binding))

    def test_late_second_receipt_concludes_only_acknowledged_prefix(self):
        self.assertEqual(self.deliver(unknown_at=2), 'send_uncertain')
        self.replay_receipts(False)
        self.assertFalse(self.state.history(self.binding))
        self.replay_receipts(True)
        self.replay_receipts(True)
        self.assert_history(' '.join(self.parts[:2]))
