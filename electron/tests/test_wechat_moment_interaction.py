"""Offline Moments interaction checks. No guest account or real desktop is opened."""

from contextlib import ExitStack, nullcontext
import json
import os
import selectors
import signal
import subprocess
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'wechat-runtime'))
import wechat_moment_interaction as social


NOW = 1_800_000_000
POST = {'author': 'Fixture Friend', 'text': '春天到了', 'at': NOW - 150, 'images': 0}
BINDING = 'f' * 64
REQUEST = {'action': 'like', 'post': POST, 'binding': BINDING}
WINDOW = (42, 10, 20, 420, 600)


def line(text, x, y, width=50):
    return {'text': text, 'x': x, 'y': y, 'width': width, 'height': 14}


def feed(at=0):
    return [line('Fixture Friend', 80, 130 + at), line('春天到了', 80, 152 + at), line('2 minutes ago', 80, 184 + at)]


class InteractionTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.frame = self.root / 'frame.png'
        self.settings = {'account_name': 'Fixture account', 'ocr': '/fixture', 'window': (0, 0, 800, 600)}
        self.patches = ExitStack()
        self.addCleanup(self.patches.close)
        self.replace(social.time, 'time', return_value=NOW)
        self.replace(social.time, 'sleep')

    def replace(self, target, name, **kwargs):
        return self.patches.enter_context(patch.object(target, name, **kwargs))

    def test_contract_and_time_units(self):
        self.assertEqual(social.parse_request(json.dumps(REQUEST)), REQUEST)
        good = dict(REQUEST, action='comment', comment='赞！')
        self.assertEqual(social.parse_request(json.dumps(good)), good)
        for bad in ('', 'A\nB', 'A\u2067B', 'A\u0085B', '😀' * 61):
            with self.assertRaises(ValueError):
                social.parse_request(json.dumps(dict(good, comment=bad)))
        for label in ('2 分钟前', '2 mins ago', '2 minutes ago'):
            self.assertTrue(social.matches_time(label, POST['at'], NOW))
        for label in ('just now', '3 mins ago', 'Yesterday', '2 mins ago!'):
            self.assertFalse(social.matches_time(label, POST['at'], NOW))
        self.assertFalse(social.matches_time('2 mins ago', POST['at'] * 1000, NOW))

    def test_card_requires_unique_complete_caption_author_and_time(self):
        self.assertIsNotNone(social.card_for(feed(), WINDOW[1:], POST, NOW))
        for wrong in (feed() + feed(180), feed()[1:],
                      [*feed()[:2], line('4 minutes ago', 80, 184)],
                      [*feed()[:2], line('另起一行', 80, 170), feed()[-1]],
                      [feed()[0], line('春天到', 80, 153), feed()[-1]],
                      [feed()[0], line('春天到了', 97, 153), feed()[-1]]):
            self.assertIsNone(social.card_for(wrong, WINDOW[1:], POST, NOW))

    def frame_with_dots(self, two=True, offset=0):
        image = Image.new('RGB', (800, 700), 'white')
        draw = ImageDraw.Draw(image)
        draw.rectangle((33, 127, 65, 159), fill='#99ae98')
        draw.rectangle((81, 132, 104, 140), fill='#576b95')
        draw.rounded_rectangle((385, 183, 416, 200), 3, fill='#eeeeee')
        draw.ellipse((395, 189, 398, 192), fill='#556877')
        if two:
            draw.ellipse((403, 189, 406, 192), fill='#556877')
        if offset:
            shifted = Image.new('RGB', image.size, 'white')
            shifted.paste(image, (0, offset))
            image = shifted
        image.save(self.frame)

    def test_menu_bound_to_pixel_glyph_and_both_labels(self):
        self.frame_with_dots(False)
        self.assertIsNone(social.menu_glyph(self.frame, WINDOW[1:], 191))
        self.frame_with_dots()
        point = social.menu_glyph(self.frame, WINDOW[1:], 191)
        self.assertIsNotNone(point)
        self.assertTrue(social.native_author_row(self.frame, feed()[0], WINDOW[1:]))
        self.assertFalse(social.native_author_row(self.frame, feed()[1], WINDOW[1:]))
        both = [line('♡ Like', 235, 184), line('Comment', 310, 184)]
        self.assertEqual(social.menu_pair(both, point), (False, (260, 191), (335, 191)))
        self.assertTrue(social.menu_pair([line('取消赞', 235, 184), line('评论', 310, 184)], point)[0])
        for wrong in (both[:1], [both[0], line('评论', 310, 129)], [*both, line('取消赞', 220, 184)]):
            self.assertIsNone(social.menu_pair(wrong, point))

    def exercise_screen(self, action, *, move=False, wrong_receipt=False, stale_draft=False,
                        prior_rows=(), prior_own=False, alike_name=False, receipt_delay=0):
        state = {'layer': 'feed', 'liked': False, 'posted': False, 'reserved': False}
        self.frame_with_dots()
        comment = '真好看'
        def screen(settings, window, path):
            offset = 70 if state['reserved'] and move else 0
            self.frame_with_dots(offset=offset)
            screen = feed(offset)
            if state['layer'] == 'menu':
                screen += [line('Unlike' if state['liked'] else 'Like', 235, 184), line('Comment', 310, 184)]
            if state['layer'] == 'editor':
                screen += [line(state.get('text', 'existing draft' if stale_draft else 'Comment...'), 90, 580), line('Send', 352, 580)]
            for index, text in enumerate(prior_rows):
                screen.append(line(text, 94, 210 + offset + index * 22))
            if state['posted']:
                state['receipt_polls'] = state.get('receipt_polls', 0) + 1
            if state.get('receipt_polls', 0) > receipt_delay or prior_own:
                sender = 'Fixtureaccount' if alike_name else 'Stranger' if wrong_receipt else 'Fixture account'
                screen.append(line(sender + '：' + comment, 94, 210 + offset + len(prior_rows) * 22))
            return screen
        def click(window, point):
            if point[0] > 390:
                state['layer'] = 'menu'
            elif point == (260, 191):
                self.assertTrue(state['reserved'])
                self.assertFalse(state['liked'])
                state.update(layer='feed', liked=True)
            elif point == (335, 191):
                state['layer'] = 'editor'
            elif point[0] > 350:
                self.assertTrue(state['reserved'])
                state.update(layer='feed', posted=True)
        def command(window, command, payload=None):
            if payload is not None:
                state['text'] = payload.decode()
            if 'ctrl+c' in command:
                return state.get('text', '').encode()
            return b''
        with patch.object(social, 'screen', side_effect=screen), patch.object(social, 'click', side_effect=click), \
                patch.object(social, 'checked', side_effect=command), patch.object(social.ui, 'clear_clipboard'):
            request = REQUEST if action == 'like' else dict(REQUEST, action='comment', comment=comment)
            return social.interact_ui(self.settings, WINDOW, self.frame, request, lambda: state.update(reserved=True), click)

    def test_like_confirmed_by_reopening_same_posts_unlike_menu(self):
        self.assertEqual(self.exercise_screen('like'), 'sent')
        with self.assertRaisesRegex(social.ui.TestError, 'Target moved'):
            self.exercise_screen('like', move=True)

    def test_comment_confirmed_by_own_new_line_and_exact_editor_readback(self):
        self.assertEqual(self.exercise_screen('comment'), 'sent')
        self.assertEqual(self.exercise_screen('comment', wrong_receipt=True), 'uncertain')
        with self.assertRaisesRegex(social.ui.TestError, 'empty comment editor'):
            self.exercise_screen('comment', stale_draft=True)

    def test_moved_post_while_composing_does_not_submit(self):
        with self.assertRaisesRegex(social.ui.TestError, 'target moved'):
            self.exercise_screen('comment', move=True)

    def test_adjacent_comment_rows_scoped_to_the_same_post(self):
        above = ('甲：春暖花开', '乙：周末见')
        self.assertEqual(self.exercise_screen('comment', prior_rows=above), 'sent')
        self.assertEqual(self.exercise_screen('comment', prior_rows=above, prior_own=True), 'already')
        for likes in ('Fixture account、好友甲', '♡ Friend'):
            self.assertEqual(self.exercise_screen('comment', prior_rows=(likes, *above)), 'sent')
        self.assertEqual(self.exercise_screen('comment', alike_name=True), 'uncertain')
        self.assertEqual(self.exercise_screen('comment', prior_rows=above, receipt_delay=2), 'sent')

    def test_receipt_keeps_word_boundaries_and_the_neighbouring_post_separate(self):
        self.frame_with_dots()
        card = social.card_for(feed(), WINDOW[1:], POST, NOW, self.frame)
        def confirmed(rows, comment='好 美'):
            return social.own_comment(rows, card, 'Fixture account', comment, WINDOW, self.frame)
        mine = line('Fixture account：好 美', 94, 211)
        self.assertTrue(confirmed([mine]))
        self.assertTrue(confirmed([line('Fixture account: 关于地点：海边', 94, 211)], '关于地点：海边'))
        for mistaken in ('Fixtureaccount：好 美', 'fixture account：好 美', 'Fixture account：好美'):
            self.assertFalse(confirmed([line(mistaken, 94, 211)]))
        self.assertFalse(confirmed([mine, line('但是看不清', 114, 231)]))
        self.assertFalse(confirmed([line('甲：周末见', 94, 211), line(mine['text'], 94, 271)]))
        # Another author's nickname could itself look like a comment.
        with Image.open(self.frame) as image:
            adjacent = image.copy()
        draw = ImageDraw.Draw(adjacent)
        draw.rectangle((48, 230, 79, 262), fill='#99ae98')
        draw.rectangle((95, 235, 119, 244), fill='#576b95')
        adjacent.save(self.frame)
        rows = [line('甲：周末见', 94, 211), line(mine['text'], 94, 233)]
        self.assertFalse(confirmed(rows))

    def setup_worker(self):
        owner = SimpleNamespace(account_id='fixture_account', conversation_id='owner')
        self.replace(social.ui, 'vm_operation', side_effect=lambda: nullcontext())
        self.replace(social, 'is_paused', return_value=False)
        pin = self.replace(social, 'verified_owner_pin', return_value=(BINDING, owner))
        read = self.replace(social, 'read_friends_moments', return_value={'posts': [POST], 'truncated': False})
        self.replace(social, 'opened_feed', side_effect=lambda settings: nullcontext(WINDOW))
        return read, pin, owner

    def act(self, request=REQUEST):
        return social.act(self.settings, self.root, self.root / 'state.db', request)

    def test_sent_and_uncertain_actions_survive_restarts(self):
        self.setup_worker()
        self.replace(social, 'click')
        def run(settings, window, path, request, reserve, submit):
            reserve()
            submit(window, (285, 180))
            if request['action'] == 'comment' and request['comment'] == '不同':
                raise TimeoutError()
            return 'sent'
        operation = self.replace(social, 'interact_ui', side_effect=run)
        self.assertEqual(self.act(), 'sent')
        self.assertEqual(self.act(), 'already')
        for body, result in [('赞', 'sent'), ('不同', 'uncertain'), ('不同', 'uncertain'), ('赞', 'already')]:
            self.assertEqual(self.act(dict(REQUEST, action='comment', comment=body)), result)
        self.assertEqual(operation.call_count, 3)

    def test_duplicate_different_timestamp_truncation_and_changed_binding(self):
        read, pin, owner = self.setup_worker()
        operation = self.replace(social, 'interact_ui', side_effect=lambda s, w, p, r, reserve, submit: reserve())
        for posts, truncated in (([dict(POST, at=NOW), POST], False), ([POST], True), ([], False)):
            read.return_value = {'posts': posts, 'truncated': truncated}
            self.assertEqual(self.act(), 'unavailable')
        operation.assert_not_called()
        read.return_value = {'posts': [POST], 'truncated': False}
        pin.side_effect = [(BINDING, owner), ('a' * 64, owner)]
        self.assertEqual(self.act(), 'unavailable')

    def test_expiring_or_revoked_automation_releases_only_pre_click_reservations(self):
        self.setup_worker()
        click = self.replace(social, 'click')
        expiry = dict(REQUEST, validUntil=(NOW + 3) * 1000)
        dead = [False]
        def revoke(settings, window, path, request, reserve, submit):
            reserve()
            dead[0] = True
            submit(window, (285, 180))
        operation = self.replace(social, 'interact_ui', side_effect=revoke)
        self.assertEqual(self.act(dict(REQUEST, validUntil=NOW * 1000)), 'unavailable')
        operation.assert_not_called()
        self.assertEqual(social.act(self.settings, self.root, self.root / 'state.db', expiry, cancelled=lambda: dead[0]), 'unavailable')
        click.assert_not_called()
        def send(settings, window, path, request, reserve, submit):
            reserve()
            submit(window, (285, 180))
            raise TimeoutError()
        operation.side_effect = send
        click.side_effect = social.AuthorityEnded('guest expired before clicking')
        self.assertEqual(self.act(expiry), 'unavailable')
        click.side_effect = None
        self.assertEqual(self.act(expiry), 'uncertain')
        self.assertEqual(self.act(expiry), 'uncertain')
        self.assertEqual(click.call_count, 2)

    def test_sigterm_revokes_a_running_automatic_worker(self):
        child = """
import sys, time
from unittest.mock import patch
import wechat_moment_interaction as s
def wait_for_revoke(settings, runtime, database, request, *, cancelled):
    print('ready', flush=True)
    for _ in range(300):
        if cancelled():
            return 'unavailable'
        time.sleep(.01)
    return 'error'
with patch.object(s, 'act', side_effect=wait_for_revoke):
    s.interaction_control({}, None, None)
"""
        env = dict(os.environ, PYTHONPATH=str(Path(social.__file__).parent))
        with subprocess.Popen([sys.executable, '-B', '-c', child], env=env, stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as worker:
            worker.stdin.write(json.dumps(dict(REQUEST, validUntil=(NOW + 3600) * 1000)))
            worker.stdin.close()
            with selectors.DefaultSelector() as ready:
                ready.register(worker.stdout, selectors.EVENT_READ)
                self.assertTrue(ready.select(3))
            self.assertEqual(worker.stdout.readline().strip(), 'ready')
            worker.send_signal(signal.SIGTERM)
            self.assertEqual(worker.wait(timeout=3), 0)
            self.assertEqual(json.loads(worker.stdout.read()), {'status': 'unavailable'})

    def test_open_feed_refuses_existing_modal_and_active_viewer(self):
        self.replace(social.ui, 'guest', return_value=b'')
        self.replace(social.ui, 'wechat_desktop', return_value=SimpleNamespace(windows=[], active=0))
        click = self.replace(social.ui, 'click_send')
        with self.assertRaises(social.ui.TestError), social.opened_feed(self.settings):
            self.fail()
        click.assert_not_called()
        with patch.object(social.ui, 'guest', side_effect=social.ui.TestError('viewer active')), \
                self.assertRaises(social.ui.TestError), social.opened_feed(self.settings):
            self.fail()
        click.assert_not_called()


if __name__ == '__main__':
    unittest.main()
