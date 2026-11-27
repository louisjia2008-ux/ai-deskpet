"""Act on a verifiable, visible friend Moment using the official Linux desktop UI."""

from contextlib import contextmanager, suppress
from contextvars import ContextVar
from dataclasses import dataclass
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import signal
import sys
from tempfile import TemporaryDirectory
import time
import unicodedata

from PIL import Image

import vm_console as ui
from wechat_friends_moments import read_friends_moments
from wechat_messages import key
from wechat_moments import MOMENT_ERRORS, POST_ID, SIDEBAR_MOMENTS, wait_window, window_named
from wechat_official_digest import verified_owner_pin
from wechat_replies import clean_reply_text
from wechat_service import is_paused
from wechat_state import WeChatState


FEED_TITLE_PATTERN = '(Moments|朋友圈)'
LIKE = frozenset(('like', '赞', '点赞'))
UNLIKE = frozenset(('unlike', '取消', '取消赞', '取消点赞'))
COMMENT = frozenset(('comment', '评论'))
SEND = frozenset(('send', '发送'))
# The browser viewer's active websocket or VNC session owns the guest until disconnected.
VIEWER_IDLE = '''viewer=$(ss -Htn state established '( sport = :5938 or sport = :5939 )') || exit 1
[ -z "$viewer" ] || exit 1
'''


class AuthorityEnded(ui.TestError):
    pass


check_authority = ContextVar('moment_check_authority', default=lambda: None)


def parse_request(raw):
    value = json.loads(raw)
    if not isinstance(value, dict) or value.get('action') not in ('like', 'comment'):
        raise ValueError('invalid action')
    fields = {'binding', 'post', 'action'} | ({'comment'} if value['action'] == 'comment' else set())
    if 'validUntil' in value:
        fields.add('validUntil')
        if type(value['validUntil']) is not int or not 0 < value['validUntil'] <= 2**53 - 1:
            raise ValueError('invalid expiry')
    if set(value) != fields or not isinstance(value['binding'], str) or not POST_ID.fullmatch(value['binding']):
        raise ValueError('invalid binding')
    post = value['post']
    if (not isinstance(post, dict) or set(post) != {'author', 'text', 'at', 'images'}
            or not isinstance(post['author'], str) or not 0 < len(post['author'].strip()) <= 80
            or not isinstance(post['text'], str) or not post['text'].strip() or len(post['text'].encode('utf-16-le')) >= 1200
            or type(post['at']) is not int or post['at'] <= 0
            or type(post['images']) is not int or not 0 <= post['images'] <= 18):
        raise ValueError('target is incomplete')
    if value['action'] == 'comment':
        comment = value['comment']
        if (not isinstance(comment, str) or not comment.strip() or len(comment.encode('utf-16-le')) > 240
                or comment != clean_reply_text(comment) or any(unicodedata.category(c) in ('Cc', 'Zl', 'Zp')
                or unicodedata.bidirectional(c) in ('LRE', 'RLE', 'PDF', 'LRO', 'RLO', 'LRI', 'RLI', 'FSI', 'PDI')
                or c in '\u061c\u200e\u200f' for c in comment)):
            raise ValueError('invalid comment')
    return value


def matches_time(label, created, now):
    age = int(now) - created
    if age < 0:
        return False
    text = key(label).lower()
    if text in ('刚刚', 'just now', 'moments ago'):
        return age < 60
    match = re.fullmatch(r'(\d+)\s*(分钟|小时|天)前|(\d+|an?|one)\s+(min(?:ute)?s?|h(?:ou)?rs?|days?)\s+ago', text)
    if not match:
        return False
    number = match[1] or match[3]
    amount = int(number) if number.isdecimal() else 1
    unit = match[2] or match[4]
    seconds = 60 if unit == '分钟' or unit.startswith('min') else 3600 if unit == '小时' or unit.startswith('h') else 86400
    return amount == age // seconds


@dataclass(frozen=True)
class Card:
    author_y: int
    footer_y: int
    left: int


def native_author_row(path, line, region):
    """The official light feed draws the linked name beside the upper edge of its avatar."""
    x, y, w, h = (line[field] for field in ('x', 'y', 'width', 'height'))
    left, top, _, _ = region
    if x - 50 < left or y - 13 < top:
        return False
    with Image.open(path, formats=('PNG',)) as image:
        name = image.crop((x, y, x + w, y + h)).convert('RGB')
        avatar = image.crop((x - 50, y - 13, x - 9, y + 12)).convert('RGB')
    if sum(1 for r, g, b in name.get_flattened_data()
           if b - r >= 20 and b - g >= 6 and 40 <= r < 190) < 4:
        return False
    # Compare a strip above the avatar against the first few rows of its square.
    for j in range(4, 18):
        edges = [i for i in range(avatar.width)
                 if max(abs(a - b) for a, b in zip(avatar.getpixel((i, j-3)), avatar.getpixel((i, j+2)))) > 28]
        if len(edges) >= 17 and max(edges) - min(edges) >= 20:
            return True
    return False


def card_for(lines, region, post, now, path=None):
    """A complete author/caption/time sequence in one aligned column, above the action glyph."""
    x, y, w, h = region
    hits = []
    ordered = sorted(lines, key=lambda line: (line['y'], line['x']))
    for index, author in enumerate(ordered):
        left = author['x']
        if (key(author['text']) != key(post['author']) or not x + 35 < left < x + w // 2
                or author['y'] <= y + 35 or author['y'] + author['height'] >= y + h):
            continue
        if path is not None and not native_author_row(path, author, region):
            continue
        body = ''
        last_y = author['y'] + author['height']
        for line in ordered[index + 1:]:
            if abs(line['x'] - left) > 9:
                continue
            if line['y'] < last_y - 3 or line['y'] + line['height'] >= y + h - 2:
                break
            if body == ui.normalize(post['text']) and matches_time(line['text'], post['at'], now):
                # Allow an image block only on a post known to contain images.
                if post['images'] or line['y'] - last_y <= 46:
                    hits.append(Card(author['y'], ui.center(line)[1], left))
                break
            if line['y'] - last_y > 20:
                break
            body += ui.normalize(line['text'])
            if not ui.normalize(post['text']).startswith(body):
                break
            last_y = line['y'] + line['height']
    return hits[0] if len(hits) == 1 else None


def menu_glyph(path, region, row):
    """Locate the two equal dots of the native action button on this footer's right edge."""
    x, y, w, h = region
    with Image.open(path, formats=('PNG',)) as frame:
        if not (0 <= x and 0 <= y < row - 6 < row + 6 < y + h <= frame.height and x + w <= frame.width):
            return None
        strip = frame.crop((x + w - 66, row - 7, x + w - 7, row + 8)).convert('RGB')
    points = {(i, j) for j in range(strip.height) for i in range(strip.width)
              if max(strip.getpixel((i, j))) < 195 and min(strip.getpixel((i, j))) < 150}
    dots = []
    while points:
        blob = {points.pop()}
        queue = list(blob)
        while queue:
            i, j = queue.pop()
            adjacent = {(i+1, j), (i-1, j), (i, j+1), (i, j-1)} & points
            points -= adjacent
            blob.update(adjacent)
            queue.extend(adjacent)
        xs, ys = zip(*blob)
        dx, dy = max(xs) - min(xs) + 1, max(ys) - min(ys) + 1
        if 2 <= dx <= 6 and 2 <= dy <= 6 and abs(dx-dy) <= 1 and len(blob) >= dx * dy * 0.65:
            dots.append(((min(xs) + max(xs)) // 2, (min(ys) + max(ys)) // 2, len(blob)))
    if len(dots) != 2:
        return None
    a, b = sorted(dots)
    if not 5 <= b[0] - a[0] <= 13 or abs(a[1]-b[1]) > 1 or abs(a[2]-b[2]) > 3:
        return None
    return (x + w - 66 + (a[0] + b[0]) // 2, row - 7 + a[1])


def menu_pair(lines, point):
    x, y = point
    near = [line for line in lines if x - 210 <= line['x'] < line['x'] + line['width'] < x
            and abs(ui.center(line)[1] - y) <= 9]
    def label(line):
        return key(line['text']).lower().lstrip('♡♥❤○◯ ').strip()
    likes = [line for line in near if label(line) in LIKE | UNLIKE]
    comments = [line for line in near if label(line) in COMMENT]
    if len(likes) == len(comments) == 1 and likes[0]['x'] + likes[0]['width'] < comments[0]['x']:
        return label(likes[0]) in UNLIKE, ui.center(likes[0]), ui.center(comments[0])
    return None


def checked(window, command, payload=None, *, cleanup=False):
    if not cleanup:
        check_authority.get()()
    xid, left, top, width, height = window
    return ui.guest(VIEWER_IDLE + ui.WECHAT_X11_IDENTITY + f'''
        export LC_ALL=C
        window={int(xid)}
        case "$(xdotool getwindowname "$window")" in Moments|朋友圈) ;; *) exit 1 ;; esac
        [ "$(xdotool getactivewindow)" = "$window" ] && wechat_window_props "$window" >/dev/null &&
        [ "$(wechat_window_geometry "$window")" = '{int(left)} {int(top)} {int(width)} {int(height)} IsViewable' ] || exit 1
    ''' + command, payload)


def click(window, point, *, valid_until=None):
    x, y = ui.checked_input(point, window[1:])
    expiry = '' if valid_until is None else f'[ "$(date +%s%3N)" -lt {int(valid_until)} ] || {{ printf expired; exit 0; }}\n'
    if checked(window, expiry + f'xdotool mousemove {x} {y} click 1') == b'expired':
        raise AuthorityEnded('Action expired in the guest before clicking.')


@contextmanager
def opened_feed(settings):
    check_authority.get()()
    ui.guest(VIEWER_IDLE)
    geometry = tuple(settings['window'])
    desktop = ui.wechat_desktop(geometry)
    windows = [window for window in desktop.windows if window.mapped]
    if (len(windows) != 1 or not windows[0].normal or windows[0].geometry != geometry
            or windows[0].xid != desktop.active or window_named(FEED_TITLE_PATTERN) is not None):
        raise ui.TestError('Dedicated desktop is occupied.')
    left, top, _, _ = geometry
    ui.click_send(left + SIDEBAR_MOMENTS[0], top + SIDEBAR_MOMENTS[1], desktop.active, geometry)
    window = wait_window(FEED_TITLE_PATTERN)
    try:
        yield window
    finally:
        with suppress(*MOMENT_ERRORS):
            checked(window, 'xdotool key --clearmodifiers alt+F4', cleanup=True)


def screen(settings, window, path):
    ui.write_snapshot(path, checked(window, 'import -window root png:-'))
    return ui.points(settings['ocr'], path, window[1:])


def locate_card(settings, window, path, post, *, scroll=False):
    x, y, w, h = window[1:]
    for page in range(5 if scroll else 1):
        if page:
            checked(window, f'xdotool mousemove {x + w // 2} {y + h // 2} click --repeat 3 5')
            time.sleep(.3)
        lines = screen(settings, window, path)
        card = card_for(lines, window[1:], post, time.time(), path)
        if card:
            point = menu_glyph(path, window[1:], card.footer_y)
            if point:
                return lines, card, point
    raise ui.TestError('Moment cannot be located uniquely.')


def open_menu(settings, window, path, post, *, scroll=False):
    lines, card, point = locate_card(settings, window, path, post, scroll=scroll)
    if menu_pair(lines, point):
        raise ui.TestError('Menu already occupied.')
    click(window, point)
    time.sleep(.25)
    lines = screen(settings, window, path)
    pair = menu_pair(lines, point)
    if card_for(lines, window[1:], post, time.time(), path) != card or not pair:
        raise ui.TestError('Native menu did not open on that Moment.')
    return card, point, pair, lines


def editor_controls(lines, baseline, window, text):
    """Recognize a newly appeared bottom editor and a separate submit button on its row."""
    x, y, w, h = window[1:]
    old = {(key(line['text']), ui.center(line)) for line in baseline}
    added = [line for line in lines if y + h - 140 < ui.center(line)[1] < y + h - 3
             and (key(line['text']), ui.center(line)) not in old]
    sends = [line for line in added if key(line['text']).lower() in SEND and line['x'] > x + w * .6]
    fields = [line for line in added if key(line['text']) == key(text) and line['x'] < x + w * .6] if text else [
        line for line in added if key(line['text']).lower().rstrip('… .。') in COMMENT | {'说点什么', 'write a comment'}
        and line['x'] < x + w * .6]
    if len(sends) != 1 or len(fields) != 1 or abs(ui.center(sends[0])[1] - ui.center(fields[0])[1]) > 32:
        return None
    return ui.center(fields[0]), ui.center(sends[0])


def own_comment(lines, card, name, comment, window, path):
    """Read contiguous sender-labelled rows below this footer, stopping at a new card or gap."""
    column = sorted((line for line in lines if line['y'] > card.footer_y and line['x'] >= card.left - 3),
                    key=lambda line: (line['y'], line['x']))
    account_name = unicodedata.normalize('NFC', name).strip()
    body = unicodedata.normalize('NFC', comment).strip()
    end = card.footer_y
    indent = None
    match = False
    for line in column:
        top = line['y']
        first = end == card.footer_y
        if top < end - 2:
            return False
        if top - end > (34 if first else 12):
            break
        if native_author_row(path, line, window[1:]):
            break
        if line['x'] > card.left + 34 or (indent is not None and abs(line['x'] - indent) > 5):
            return False
        text = unicodedata.normalize('NFC', line['text']).strip()
        if first and not re.search(r'[:：]', text) and (text.startswith(('♡', '♥', '❤'))
                or account_name in (item.strip() for item in re.split(r'[,，、]', text))):
            # When a post is liked, WeChat can place its list of likes above the first comment.
            end = top + line['height']
            continue
        parts = re.split(r'[:：]', text, maxsplit=1)
        if len(parts) != 2 or not all(part.strip() for part in parts):
            # A wrapped next line can make an exact-looking first line only a prefix.
            return False
        if match:
            return True
        indent = line['x']
        end = top + line['height']
        match = parts[0].strip() == account_name and parts[1].strip() == body
    return match


def interact_ui(settings, window, path, request, reserve, submit):
    post = request['post']
    card, point, pair, before = open_menu(settings, window, path, post, scroll=True)
    if request['action'] == 'like':
        if pair[0]:
            return 'already'
        reserve()
        # Re-read the target and menu after scope/ledger work and immediately before the click.
        lines = screen(settings, window, path)
        if card_for(lines, window[1:], post, time.time(), path) != card or menu_pair(lines, point) != pair:
            raise ui.TestError('Target moved.')
        submit(window, pair[1])
        time.sleep(.4)
        return 'sent' if open_menu(settings, window, path, post)[2][0] else 'uncertain'

    comment = request['comment']
    if own_comment(before, card, settings['account_name'], comment, window, path):
        return 'already'
    lines = screen(settings, window, path)
    if card_for(lines, window[1:], post, time.time(), path) != card or menu_pair(lines, point) != pair:
        raise ui.TestError('Comment target moved.')
    click(window, pair[2])
    time.sleep(.3)
    lines = screen(settings, window, path)
    controls = editor_controls(lines, before, window, None)
    if not controls or card_for(lines, window[1:], post, time.time(), path) != card:
        raise ui.TestError('Cannot verify empty comment editor.')
    click(window, controls[0])
    try:
        # An existing draft can look exactly like the placeholder. Copy proves the editor is empty.
        ui.clear_clipboard()
        selection = 'xdotool key --clearmodifiers ctrl+a ctrl+c && sleep .2 && xclip -selection clipboard -out -target UTF8_STRING'
        if checked(window, selection):
            raise ui.TestError('Comment editor is occupied.')
        checked(window, 'xdotool key --clearmodifiers End')
        checked(window, 'xclip -selection clipboard -in >/dev/null 2>&1 && xdotool key --clearmodifiers ctrl+v', comment.encode())
        time.sleep(.3)
        lines = screen(settings, window, path)
        controls = editor_controls(lines, before, window, comment)
        if not controls or card_for(lines, window[1:], post, time.time(), path) != card:
            raise ui.TestError('Comment was not staged on the target.')
        # Verify exact clipboard readback, including punctuation and whitespace, and keep focus in the editor.
        ui.clear_clipboard()
        copied = checked(window, selection)
        if copied != comment.encode():
            raise ui.TestError('Comment readback differs.')
        checked(window, 'xdotool key --clearmodifiers End')
        reserve()
        lines = screen(settings, window, path)
        if editor_controls(lines, before, window, comment) != controls or card_for(lines, window[1:], post, time.time(), path) != card:
            raise ui.TestError('Comment target moved.')
        submit(window, controls[1])
        for delay in (.4, .6, 1):
            time.sleep(delay)
            lines = screen(settings, window, path)
            current = card_for(lines, window[1:], post, time.time(), path)
            if current and own_comment(lines, current, settings['account_name'], comment, window, path):
                return 'sent'
        return 'uncertain'
    finally:
        with suppress(*MOMENT_ERRORS):
            ui.clear_clipboard()


def act(settings, runtime, database, request, *, cancelled=lambda: False):
    attempted = reserved = False
    valid_until = request.get('validUntil')

    def require_authority():
        if cancelled() or valid_until is not None and int(time.time() * 1000) >= valid_until:
            raise AuthorityEnded('Action expired or revoked.')

    token = check_authority.set(require_authority)
    try:
        require_authority()
        with ui.vm_operation(), WeChatState(database) as state:
            db = state.db
            binding, owner = verified_owner_pin(settings, runtime, database)
            if binding != request['binding'] or is_paused(runtime):
                return 'unavailable'
            post = request['post']
            identity = [owner.account_id, post['author'], post['at'], post['text'], request['action'], request.get('comment')]
            digest = sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()
            with db:
                db.execute('CREATE TABLE IF NOT EXISTS wechat_moment_interactions (id TEXT PRIMARY KEY, status TEXT NOT NULL)')
            row = db.execute('SELECT status FROM wechat_moment_interactions WHERE id=?', (digest,)).fetchone()
            if row:
                return 'already' if row[0] == 'sent' else 'uncertain'
            result = read_friends_moments(settings, runtime, database, {'binding': binding, 'days': 1, 'until': int(time.time())},
                                          verified_author=post['author'])
            comparable = [p for p in result['posts'] if key(p['author']) == key(post['author']) and ui.normalize(p['text']) == ui.normalize(post['text'])]
            if comparable != [post] or result['truncated']:
                return 'unavailable'

            def reserve():
                nonlocal reserved
                require_authority()
                if is_paused(runtime) or verified_owner_pin(settings, runtime, database) != (binding, owner):
                    raise ui.TestError('Binding changed.')
                with db:
                    if db.execute('INSERT OR IGNORE INTO wechat_moment_interactions VALUES (?, ?)', (digest, 'attempted')).rowcount != 1:
                        raise ui.TestError('Action already reserved.')
                reserved = True

            def submit(window, point):
                nonlocal attempted
                require_authority()
                if is_paused(runtime):
                    raise AuthorityEnded('Listener paused.')
                attempted = True
                try:
                    click(window, point, valid_until=valid_until)
                except AuthorityEnded:
                    # Both the host check and an explicit guest expiry reply precede any click.
                    attempted = False
                    raise

            try:
                with TemporaryDirectory(prefix='deskpet-moment-interaction-') as tmp, opened_feed(settings) as window:
                    status = interact_ui(settings, window, Path(tmp) / 'frame.png', request, reserve, submit)
            finally:
                if reserved and not attempted:
                    with db:
                        db.execute("DELETE FROM wechat_moment_interactions WHERE id=? AND status='attempted'", (digest,))
            if status in ('sent', 'already'):
                with db:
                    db.execute('INSERT OR REPLACE INTO wechat_moment_interactions VALUES (?, ?)', (digest, 'sent'))
            return status
    except (*MOMENT_ERRORS, TypeError, KeyError):
        return 'uncertain' if attempted else 'unavailable'
    finally:
        check_authority.reset(token)


def interaction_control(settings, runtime, database):
    raw = sys.stdin.buffer.read(8193)
    try:
        if len(raw) > 8192:
            raise ValueError('request too large')
        request = parse_request(raw)
    except (ValueError, TypeError):
        status = 'unavailable'
    else:
        if 'validUntil' not in request:
            status = act(settings, runtime, database, request)
        else:
            # The main process starts this worker directly, then revokes it on disable/quit.
            parent = os.getppid()
            revoked = False
            def revoke(_signum, _frame):
                nonlocal revoked
                revoked = True
            previous = signal.signal(signal.SIGTERM, revoke)
            try:
                status = act(settings, runtime, database, request,
                             cancelled=lambda: revoked or parent == 1 or os.getppid() != parent)
            finally:
                signal.signal(signal.SIGTERM, previous)
    print(json.dumps({'status': status}))
