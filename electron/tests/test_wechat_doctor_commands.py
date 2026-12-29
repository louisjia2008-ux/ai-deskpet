"""Only the verified owner command lane can dispatch checkups."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'wechat-runtime'))
import wechat_replies as replies
from wechat_friend_replies import friend_owner_command
from wechat_replies import cloud_request_from_bytes
import json


class DoctorCommandsTest(unittest.TestCase):
    def test_explicit_once_only_delegation_uses_owner_command_route(self):
        self.assertTrue(replies.owner_command_candidate('交给后台：对比这两个方案'))
        self.assertFalse(friend_owner_command('交给后台：对比这两个方案'))
        self.assertFalse(replies.owner_command_candidate('有没有后台任务这个功能'))

    def test_width_whitespace_normalization_and_ephemeral_reports(self):
        for text in ('体检', '  /checkup  ', '　／ＣＨＥＣＫＵＰ　'):
            self.assertTrue(replies.doctor_checkup_command(text))
            self.assertTrue(replies.owner_command_candidate(text))
            self.assertTrue(replies.ephemeral_owner_reply(text))
            self.assertFalse(friend_owner_command(text))
            with patch.object(replies, '_host_reply', return_value={'reply': '【医生】合成体检结果'}) as bridge:
                self.assertEqual(replies.owner_command_plan(Path('.'), {'text': text})['reply'], '【医生】合成体检结果')
                self.assertEqual(bridge.call_args.kwargs['timeout'], 180)
        self.assertFalse(replies.doctor_checkup_command('帮我体检一下'))
        self.assertFalse(replies.owner_command_candidate('帮我体检一下'))

    def test_care_frequency_utterances_reach_only_the_owner_command_lane(self):
        for text in ('以后少主动找我', '请把陪伴频率调回正常', '查看陪伴频率', 'Please check in less often', '／care-frequency normal'):
            self.assertTrue(replies.owner_command_candidate(text), text)
            self.assertFalse(friend_owner_command(text), text)
        for text in ('她说以后少主动找我', '我想知道该怎么查看陪伴频率', 'We should check in at the hotel', '以后少主动找我？'):
            self.assertFalse(replies.care_frequency_candidate(text), text)

    def test_shared_commands_and_short_answers_reach_only_the_owner_lane(self):
        for text in ('/model sol', '／模型 sol', '／状态', '／set 写日记 开', '/撤销'):
            self.assertTrue(replies.owner_command_candidate(text), text)
        for text in ('改吧', '改吧。', '不改了', '撤销', '以后直接做', '以后直接做「早间新闻」', '停掉 周报', '今日小结', '今天做了什么？', 'Go ahead'):
            self.assertTrue(replies.owner_command_candidate(text), text)
            self.assertFalse(friend_owner_command(text), text)
        for text in ('那就改吧我觉得可以', '今天做了什么好吃的', '好的', '改吧\n再说', '以后直接做' + '很长' * 40):
            self.assertFalse(replies.owner_phrase_candidate(text), text)

    def test_friend_cannot_inject_an_owner_command_flag(self):
        request = {'target': 'friend', 'groupId': None, 'friendId': 'e' * 32, 'binding': 'a' * 64,
                   'eventId': 'b' * 64, 'text': '体检', 'history': [], 'split': False, 'stickers': False}
        self.assertEqual(cloud_request_from_bytes((json.dumps(request) + '\n').encode()), request)
        with self.assertRaises(ValueError):
            cloud_request_from_bytes((json.dumps({**request, 'ownerCommand': True}) + '\n').encode())
