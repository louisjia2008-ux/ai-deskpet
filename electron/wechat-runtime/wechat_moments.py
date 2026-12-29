"""Publish one owner-approved WeChat Moment through the official desktop composer.

Every step is located by OCR label inside a verified official WeChat window. The
composer text is read back before posting, the post is recorded before the click,
and an ID that was ever attempted is never posted again.
"""

import base64
from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
import time

from PIL import Image, ImageChops, ImageDraw, ImageOps, UnidentifiedImageError

import vm_console as ui
from wechat_messages import key
from wechat_replies import clean_reply_text
from wechat_service import is_paused, prepare_runtime
from wechat_state import WeChatState


POST_ID = re.compile(r"[0-9a-f]{64}\Z")
MAX_REQUEST_BYTES = 12 * 1024 * 1024
MAX_TEXT = 1000
MAX_IMAGES = 9
MOMENTS_LOCK_WAIT = 60
GUEST_DIR = "$HOME/.local/state/deskpet-wechat/moments"
# Offsets measured on WeChat 4.1.13 (English UI) relative to the window origins.
SIDEBAR_MOMENTS = (31, 258)
MOMENTS_CAMERA = (67, 25)
MOMENTS_CLOSE = (407, 25)
# Between letters of a scope at most 6 px are blank; 17 px separate it from the row's 8 px arrow.
SCOPE_GAP = 11
LABELS = {
    "placeholder": ("Say something", "这一刻的想法"),
    "visible": ("Visible To", "谁可以看"),
    "all": ("All", "公开"),
    "private": ("Private", "私密"),
    "ok": ("OK", "确定", "完成"),
    "post": ("Post", "发表"),
    "discard": ("Discard", "不保留", "不保存"),
    "cancel": ("Cancel", "取消"),
}
STAGES = (
    "open_window", "camera", "select_file", "attach_images", "placeholder", "paste",
    "text_verify", "visibility", "post_button", "window_changed", "ledger", "confirm",
)
MOMENT_ERRORS = (ui.TestError, OSError, ValueError, sqlite3.Error, subprocess.SubprocessError)
FAILURE_DIRECTORY = "moments-failures"
FAILURE_FILE = re.compile(r"[0-9]{8}T[0-9]{12}Z-(?:" + "|".join(STAGES) + r")\.png\Z")
FAILURE_LIMIT = 5
FAILURE_AGE = 7 * 24 * 60 * 60
RESTRICTION_TERMS = {
    "account": ("安全风险", "功能限制", "解除限制", "账号受限", "security risk", "account restricted",
                "account restriction", "feature restricted", "lift restrictions"),
    "publish": ("无法发表", "无法发布朋友圈", "禁止发表朋友圈", "暂时不能发朋友圈", "暂时无法发朋友圈",
                "cannot post", "unable to post", "can't post", "posting is restricted"),
    "temporary": ("暂时无法", "暂时不能", "temporarily unavailable", "temporarily unable"),
    "context": ("账号", "安全", "朋友圈", "account", "security", "moments"),
    "network": ("网络", "超时", "network", "timed out"),
    "dismiss": ("OK", "确定", "我知道了", "知道了", "关闭", "取消", "Got it", "Close", "Cancel"),
}


def prune_failure_screenshots(runtime, *, limit=FAILURE_LIMIT, now=None):
    folder = Path(runtime) / FAILURE_DIRECTORY
    if not folder.exists() and not folder.is_symlink():
        return
    folder = prepare_runtime(folder)
    cutoff = (time.time() if now is None else now) - FAILURE_AGE
    samples = []
    for sample in folder.iterdir():
        if not FAILURE_FILE.fullmatch(sample.name):
            continue
        try:
            info = sample.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISREG(info.st_mode) and info.st_mtime > cutoff:
            samples.append((info.st_mtime_ns, sample))
        elif stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode):
            sample.unlink(missing_ok=True)
    for _, sample in sorted(samples, reverse=True)[limit:]:
        sample.unlink(missing_ok=True)


def save_failure_screenshot(runtime, path, stage):
    try:
        data = path.read_bytes()
        folder = prepare_runtime(prepare_runtime(runtime) / FAILURE_DIRECTORY)
        prune_failure_screenshots(runtime, limit=FAILURE_LIMIT - 1)
        timestamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
        destination = folder / f"{timestamp}-{stage}.png"
        fd = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(data)
        except OSError:
            destination.unlink(missing_ok=True)
            raise
        return str(destination)
    except OSError:
        return None


@dataclass(frozen=True)
class RestrictionNotice:
    xid: int
    dismiss: dict | None
    publish_denied: bool


def restriction_lines(lines, draft_text, *, inline):
    """Read warning text from a WeChat dialog, excluding the entered caption."""
    normalize = ui.normalize
    caption = normalize(draft_text)
    dismiss_words = {normalize(word) for word in RESTRICTION_TERMS["dismiss"]}
    buttons = [line for line in lines if normalize(line["text"]) in dismiss_words]
    dismiss = buttons[0] if len(buttons) == 1 else None
    if inline and dismiss is None:
        return None
    if dismiss is not None and inline:
        # An inline dialog's message is directly above its dismiss control.
        lines = [line for line in lines if 0 < dismiss["y"] - line["y"] <= 150]
    body = "".join(text for line in sorted(lines, key=lambda line: (line["y"], line["x"]))
                   if (text := normalize(line["text"])) and text not in dismiss_words and text not in caption)

    def has(kind):
        return any(normalize(word) in body for word in RESTRICTION_TERMS[kind])

    account = has("account")
    if not account and has("network"):
        return None
    publish_denied = has("publish")
    if account or publish_denied or (has("temporary") and has("context")):
        return dismiss, publish_denied
    return None


def recognize_notice(ocr, path, region):
    # Physically crop the capture so the OCR process cannot recognize the chat underneath it.
    left, top, width, height = region
    crop = path.with_name("notice.png")
    with Image.open(path, formats=("PNG",)) as frame:
        frame.crop((left, top, left + width, top + height)).save(crop)
    return [{**line, "x": left + line["x"], "y": top + line["y"]}
            for line in ui.recognize(ocr, crop)]


class MomentDiagnostics:
    def __init__(self, settings, runtime, path, caption):
        self.settings = settings
        self.runtime = runtime
        self.path = path
        self.caption = caption
        self.stage = "ledger"
        self.window = None
        self.notice = None
        self.receipt_missing = False

    def capture(self):
        # Capture before any Escape, navigation, or cleanup changes the screen.
        self.notice = None
        self.path.unlink(missing_ok=True)
        try:
            ui.snapshot(self.path)
        except MOMENT_ERRORS:
            self.path.unlink(missing_ok=True)
            return
        try:
            desktop = ui.wechat_desktop()
            active = next((window for window in desktop.windows if window.xid == desktop.active and window.mapped), None)
            if active is None:
                return
            inline = self.window is not None and active.xid == self.window[0]
            if not inline and (active.normal or window_named("Select File") == (active.xid, *active.geometry)):
                return
            left, top, width, height = active.geometry
            region = (left, top, width, height)
            if inline:
                region = (left + width // 8, top + height // 5, width * 3 // 4, height * 3 // 5)
            lines = recognize_notice(self.settings["ocr"], self.path, region)
            match = restriction_lines(lines, self.caption, inline=inline)
            if match is not None:
                dismiss, publish_denied = match
                self.notice = RestrictionNotice(active.xid, dismiss, publish_denied)
        except (*MOMENT_ERRORS, KeyError, TypeError):
            pass  # The local frame can still be retained if OCR or window inspection fails.

    def failure(self, *, attempted, paused=False, allow_restriction=True):
        if self.notice is None:
            self.capture()
        status = "uncertain" if attempted else "window_error" if self.stage == "open_window" else "retry"
        if allow_restriction and self.notice and not attempted:
            status = "restricted"
        elif paused and not attempted:
            status = "paused"
        result = {"status": status, "stage": self.stage}
        if screenshot := save_failure_screenshot(self.runtime, self.path, self.stage):
            result["screenshotPath"] = screenshot
        return result


def dismiss_restriction(notice):
    if notice is None:
        return
    action = "key --clearmodifiers Escape"
    if notice.dismiss is not None:
        line = notice.dismiss
        x, y = line["x"] + line["width"] // 2, line["y"] + line["height"] // 2
        action = f"mousemove {int(x)} {int(y)} click 1"
    ui.guest(ui.WECHAT_X11_IDENTITY + f'''
        [ "$(xdotool getactivewindow)" = "{notice.xid}" ] &&
        wechat_window_props "{notice.xid}" >/dev/null &&
        xdotool {action}
    ''')
    time.sleep(0.6)


class MomentLedger:
    def __init__(self, db):
        self.db = db
        with db:
            db.execute("""
                CREATE TABLE IF NOT EXISTS wechat_moment_posts (
                    id TEXT PRIMARY KEY,
                    digest TEXT NOT NULL,
                    status TEXT NOT NULL CHECK (status IN ('attempted', 'posted', 'uncertain'))
                )
            """)

    def previous(self, post_id, digest):
        row = self.db.execute("SELECT digest, status FROM wechat_moment_posts WHERE id = ?", (post_id,)).fetchone()
        if row is None:
            return None
        if row[0] != digest:
            return "conflict"
        return "uncertain" if row[1] == "attempted" else row[1]

    def begin(self, post_id, digest):
        with self.db:
            return self.db.execute("INSERT OR IGNORE INTO wechat_moment_posts (id, digest, status) VALUES (?, ?, 'attempted')",
                                   (post_id, digest)).rowcount == 1

    def finish(self, post_id, status):
        with self.db:
            self.db.execute("UPDATE wechat_moment_posts SET status = ? WHERE id = ? AND status = 'attempted'", (status, post_id))

    def rejected(self, post_id, digest):
        """Only a verified refusal at the composer releases the reservation for the same draft."""
        with self.db:
            return self.db.execute(
                "DELETE FROM wechat_moment_posts WHERE id = ? AND digest = ? AND status = 'attempted'",
                (post_id, digest),
            ).rowcount == 1


def moment_post_receipt(state_path, raw):
    """Inspect one existing reservation. Never initialize a missing ledger on this path."""
    try:
        if len(raw) > 256:
            return "unavailable"
        # Pairs also let us reject a repeated id rather than silently taking the last one.
        fields = json.loads(raw, object_pairs_hook=tuple)
        if not isinstance(fields, tuple) or len(fields) != 1:
            return "unavailable"
        name, post_id = fields[0]
        if name != "id" or not isinstance(post_id, str) or not POST_ID.fullmatch(post_id):
            return "unavailable"
        if not stat.S_ISREG(state_path.lstat().st_mode):
            return "unavailable"
        with WeChatState(state_path, read_only=True) as state:
            columns = {(column[1], column[2].upper(), column[5]) for column in state.db.execute(
                "PRAGMA table_info(wechat_moment_posts)")}
            if not {("id", "TEXT", 1), ("digest", "TEXT", 0), ("status", "TEXT", 0)}.issubset(columns):
                return "unavailable"
            row = state.db.execute("SELECT status, digest FROM wechat_moment_posts WHERE id = ? COLLATE BINARY",
                                   (post_id,)).fetchone()
        if row is None:
            return "absent"
        status, digest = row
        if not isinstance(digest, str) or not POST_ID.fullmatch(digest):
            return "unavailable"
        return {"posted": "posted", "attempted": "uncertain", "uncertain": "uncertain"}.get(status, "unavailable")
    except (OSError, sqlite3.Error, TypeError, ValueError):
        return "unavailable"


def parse_post(raw):
    value = json.loads(raw.decode("utf-8"))
    if not isinstance(value, dict) or set(value) != {"id", "text", "visibility", "images"}:
        raise ValueError("Invalid Moments request.")
    text, images = value["text"], value["images"]
    if (not isinstance(value["id"], str) or not POST_ID.fullmatch(value["id"])
            or value["visibility"] not in ("all", "private")
            or not isinstance(text, str) or not 1 <= len(text) <= MAX_TEXT or not text.strip()
            or any(not (character.isprintable() or character == "\n") for character in text)
            or not isinstance(images, list) or not 1 <= len(images) <= MAX_IMAGES
            or any(not isinstance(item, str) for item in images)):
        raise ValueError("Invalid Moments request.")
    text = clean_reply_text(text)
    if not text:
        raise ValueError("Invalid Moments request.")
    return {**value, "text": text, "images": [normalized_image(base64.b64decode(item, validate=True)) for item in images]}


def normalized_image(data):
    """Re-encode as a plain PNG: no metadata or animation reaches the guest."""
    try:
        with Image.open(BytesIO(data), formats=("PNG", "JPEG", "WEBP")) as original:
            if getattr(original, "is_animated", False) or not all(32 <= side <= 8192 for side in original.size):
                raise ValueError("Unsupported Moments image size.")
            image = original.convert("RGB")
            if max(image.size) > 2048:
                image = ImageOps.contain(image, (2048, 2048), Image.Resampling.LANCZOS)
    except (OSError, UnidentifiedImageError, Image.DecompressionBombError) as error:
        raise ValueError("Unreadable Moments image.") from error
    encoded = BytesIO()
    image.save(encoded, format="PNG")
    return encoded.getvalue()


def post_digest(request):
    return sha256(json.dumps([request["text"], request["visibility"], [sha256(item).hexdigest() for item in request["images"]]],
                             ensure_ascii=False).encode("utf-8")).hexdigest()


def window_named(name):
    """The single official WeChat window with this exact title, as (xid, x, y, width, height)."""
    rows = ui.guest(ui.WECHAT_X11_IDENTITY + f'''
        export LC_ALL=C
        for window in $(xdotool search --name '^{name}$' 2>/dev/null); do
            props=$(wechat_window_props "$window") || continue
            geometry=$(wechat_window_geometry "$window") || continue
            case "$geometry" in *IsViewable) printf '%s %s\\n' "$window" "${{geometry% *}}" ;; esac
        done
    ''').decode("ascii").splitlines()
    if len(rows) != 1:
        return None
    return tuple(int(part) for part in rows[0].split())


def wait_window(name, seconds=6.0):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        found = window_named(name)
        if found is not None:
            return found
        time.sleep(0.3)
    raise ui.TestError(f"微信没有打开「{name}」窗口。")


def wait_file_picker_closed():
    deadline = time.monotonic() + 6
    while window_named("Select File") is not None:
        if time.monotonic() >= deadline:
            raise ui.TestError("微信的「Select File」窗口未关闭。")
        time.sleep(0.3)


def lines_in(settings, path, region):
    ui.snapshot(path)
    return ui.points(settings["ocr"], path, region)


def label_matches(text, names, *, prefix=False):
    value = key(text)
    for name in names:
        if value == name or value.endswith(" " + name) or (prefix and value.startswith(name)):
            return True
    return False


def public_scope_option(lines, subtitles):
    """Resolve the English scope dialog's first radio row, never the composer's readback."""
    def exactly(text):
        return [line for line in lines if key(line["text"]) == text]

    private, ok, cancel = exactly("Private"), exactly("OK"), exactly("Cancel")
    if any(len(hits) != 1 for hits in (subtitles, private, ok, cancel)):
        return None
    subtitle, private, ok, cancel = subtitles[0], private[0], ok[0], cancel[0]
    unit = max(1, subtitle["height"])
    if not (0 < private["y"] - subtitle["y"] <= 4 * unit and abs(private["x"] - subtitle["x"]) <= unit
            and private["y"] + private["height"] < min(ok["y"], cancel["y"])
            and abs(ok["y"] - cancel["y"]) <= unit and ok["x"] + ok["width"] < cancel["x"]):
        return None

    # The dialog also has a "Visible To" *option* below Private. Only the heading above this row counts.
    headers = [line for line in exactly("Visible To")
               if 0 < subtitle["y"] - line["y"] <= 7 * unit and abs(line["x"] - subtitle["x"]) <= 3 * unit]
    if len(headers) != 1:
        return None
    # Vision reads the small All as AII or AlI, sometimes joined to its radio bullet.
    # Only use such a glyph beside the independent exact "All contacts" description.
    row = [line for line in lines
           if headers[0]["y"] + headers[0]["height"] < line["y"] < subtitle["y"]
           and subtitle["y"] - line["y"] <= 2 * unit
           and abs(line["x"] + line["width"] / 2 - subtitle["x"]) <= 2 * unit]
    if len(row) != 1 or not re.fullmatch(r"(?:[•●]\s*)?A[lI]{2}", key(row[0]["text"])):
        return None
    return row[0]


def find_label(settings, path, region, names, *, prefix=False, seconds=0.0):
    deadline = time.monotonic() + seconds
    while True:
        lines = lines_in(settings, path, region)
        if names == LABELS["all"] and (subtitles := [line for line in lines if key(line["text"]) == "All contacts"]):
            found = public_scope_option(lines, subtitles)
        else:
            hits = [line for line in lines if label_matches(line["text"], names, prefix=prefix)]
            found = hits[0] if len(hits) == 1 else None
        if found is not None or time.monotonic() >= deadline:
            return found
        time.sleep(0.4)


def click_line(line):
    ui.guest(f"xdotool mousemove {line['x'] + line['width'] // 2} {line['y'] + line['height'] // 2} click 1")


def require_label(settings, path, region, kind, **options):
    line = find_label(settings, path, region, LABELS[kind], **options)
    if line is None:
        raise ui.TestError(f"朋友圈界面没有唯一的「{LABELS[kind][0]}」。")
    return line


def settled_label(settings, path, region, kind, seconds=3.0):
    """A label that stays put across two reads: a sliding dialog moves its buttons mid-animation."""
    deadline = time.monotonic() + seconds
    line = require_label(settings, path, region, kind, seconds=seconds)
    while True:
        time.sleep(0.25)
        again = require_label(settings, path, region, kind, seconds=max(0.0, deadline - time.monotonic()))
        if abs(again["x"] - line["x"]) <= 2 and abs(again["y"] - line["y"]) <= 2:
            return again
        if time.monotonic() >= deadline:
            raise ui.TestError(f"朋友圈界面的「{LABELS[kind][0]}」一直在移动。")
        line = again


def confirm_visibility(settings, path, region, choice):
    """Pick the approved scope in the 「Visible To」 dialog and wait until the dialog has closed."""
    click_line(require_label(settings, path, region, "visible"))
    click_line(settled_label(settings, path, region, choice))
    for _ in range(2):
        click_line(settled_label(settings, path, region, "ok"))
        time.sleep(0.6)
        if find_label(settings, path, region, LABELS["ok"]) is None:
            return
        # The first click landed while the dialog was still moving; it is still open.
    raise ui.TestError("朋友圈的可见范围窗口没有关上。")


def scope_value(path, region, visible):
    """The composer's current scope as a clean image of that one value, or None.

    The value is told apart from the row's arrow by the gap between them, never by OCR:
    Vision reads them as one word ("All＞") often enough to block an approved post.
    """
    start = visible["x"] + visible["width"]
    scan_y = visible["y"] + visible["height"] + 3
    left, top, width, height = region
    with Image.open(path, formats=("PNG",)) as source:
        end = min(left + width, source.width)
        if not (max(0, left) <= start < end and max(0, top) <= visible["y"]
                and scan_y < min(top + height, source.height)):
            return None
        row = source.crop((start, visible["y"], end, scan_y + 1)).convert("RGB")
    # The inline composer overlays a dimmed feed within the same X11 window.
    # Follow the blank strip just below the label to the edge of the composer.
    blank = row.height - 1
    background = row.getpixel((0, blank))
    boundary = next((x for x in range(1, row.width) if row.getpixel((x, blank)) != background), None)
    if boundary is None:
        return None
    row = row.crop((0, 0, boundary, visible["height"]))
    ink = ImageChops.difference(row, Image.new("RGB", row.size, background)).convert("L").point(lambda value: 255 * (value > 24))
    groups = []
    for x in range(ink.width):
        if ink.crop((x, 0, x + 1, ink.height)).getbbox() is None:
            continue
        if groups and x - groups[-1][1] <= SCOPE_GAP:
            groups[-1][1] = x
        else:
            groups.append([x, x])
    if groups and groups[0][0] <= 3:
        groups.pop(0)  # The label's own last letter, when its box was read a little short.
    if groups and groups[-1][1] - groups[-1][0] < SCOPE_GAP:
        groups.pop()  # The arrow at the end of the row.
    if len(groups) != 1:
        return None
    first, last = groups[0]
    margin = 10
    value = Image.new("RGB", (last - first + 1 + 2 * margin, row.height + 2 * margin), background)
    value.paste(row.crop((first, 0, last + 1, row.height)), (margin, margin))
    return value


def visibility_matches(settings, path, region, lines, choice):
    anchors = [line for line in lines if label_matches(line["text"], LABELS["visible"])]
    if len(anchors) != 1:
        return False
    value = scope_value(path, region, anchors[0])
    if value is None:
        return False
    enlarged = path.with_name("visibility.png")
    for scale in (5, 3):
        value.resize((value.width * scale, value.height * scale), Image.Resampling.LANCZOS).save(enlarged)
        shown = ui.recognize(settings["ocr"], enlarged)
        if not shown:
            continue
        if len(shown) != 1:
            return False
        observed = key(shown[0]["text"])
        # WeChat's font draws the l and the I alike, so the whole word may come back as AII or AlI.
        return observed in LABELS[choice] or (choice == "all" and re.fullmatch(r"A[lI|]{2}", observed) is not None)
    return False


def composer_text(x, y):
    ui.guest(f"xdotool mousemove {x} {y} click 1")
    ui.clear_clipboard()
    try:
        return ui.guest("xdotool key --clearmodifiers ctrl+a ctrl+c && sleep .2 && "
                        "xclip -selection clipboard -out -target UTF8_STRING").decode("utf-8")
    finally:
        ui.guest("xdotool key --clearmodifiers End")
        ui.clear_clipboard()


def close_moments(settings, path, rounds=6):
    """Leave no dialog, composer or Moments window behind; a draft is always discarded.

    Each round peels one layer (file picker, save-draft prompt, scope dialog, composer,
    popup) and looks again, so a dialog over the composer cannot leave the composer open.
    Returns True once no Moments window is left.
    """
    for _ in range(rounds):
        if window_named("Select File") is not None:
            ui.guest("xdotool key --clearmodifiers Escape")
            time.sleep(0.6)
            continue
        window = window_named("Moments")
        if window is None:
            return True
        xid, left, top, width, height = window
        lines = lines_in(settings, path, (left, top, width, height))

        def labels(kind):
            return [line for line in lines if label_matches(line["text"], LABELS[kind])]

        discard, cancel = labels("discard"), labels("cancel")
        if len(discard) == 1:
            click_line(discard[0])
        elif len(cancel) == 1:
            # 「Visible To」 dialog or the composer itself: Cancel backs out one layer.
            click_line(cancel[0])
        elif labels("post") or labels("ok"):
            ui.guest(f"xdotool windowactivate --sync {int(xid)} key --clearmodifiers Escape")
        else:
            # The feed, maybe under a profile card: Escape closes a popup, then the window.
            ui.guest(f"xdotool windowactivate --sync {int(xid)} key --clearmodifiers Escape")
            time.sleep(0.6)
            if window_named("Moments") == window:
                ui.guest(f"xdotool mousemove {left + MOMENTS_CLOSE[0]} {top + MOMENTS_CLOSE[1]} click 1")
        time.sleep(0.8)
    return window_named("Moments") is None and window_named("Select File") is None


def compose(settings, path, request, guest_paths, scopes, *, diagnostics):
    """Fill in one draft and check it, up to but not including the click. Returns the Post button."""
    diagnostics.stage = "open_window"
    left, top, _, _ = map(int, settings["window"])
    ui.guest(f"xdotool mousemove {left + SIDEBAR_MOMENTS[0]} {top + SIDEBAR_MOMENTS[1]} click 1")
    diagnostics.window = wait_window("Moments")
    diagnostics.capture()
    if diagnostics.notice is not None:
        raise ui.TestError("微信提示暂时无法使用朋友圈。")
    _, m_left, m_top, m_width, m_height = diagnostics.window
    region = (m_left, m_top, m_width, m_height)
    diagnostics.stage = "camera"
    ui.guest(f"xdotool mousemove {m_left + MOMENTS_CAMERA[0]} {m_top + MOMENTS_CAMERA[1]} click 1")
    diagnostics.stage = "select_file"
    wait_window("Select File")
    names = " ".join(f'"{name}"' for name in guest_paths) if len(guest_paths) > 1 else guest_paths[0]
    ui.guest(f"""[ "$(xdotool getactivewindow getwindowname)" = 'Select File' ] || exit 1
        xdotool type --delay 15 {json.dumps(names)} && sleep .3 && xdotool key --clearmodifiers Return""")
    diagnostics.stage = "attach_images"
    wait_file_picker_closed()
    diagnostics.stage = "placeholder"
    placeholder = require_label(settings, path, region, "placeholder", prefix=True, seconds=8)
    x, y = placeholder["x"] + placeholder["width"] // 2, placeholder["y"] + placeholder["height"] // 2
    diagnostics.stage = "paste"
    ui.guest(f"xdotool mousemove {x} {y} click 1")
    ui.paste(request["text"])
    time.sleep(0.4)
    ui.clear_clipboard()
    diagnostics.stage = "text_verify"
    if composer_text(x, y) != request["text"]:
        raise ui.TestError("朋友圈草稿文字与待发布内容不一致。")
    diagnostics.stage = "visibility"
    for choice in scopes:
        confirm_visibility(settings, path, region, choice)
        time.sleep(0.2)
        deadline = time.monotonic() + 3
        while not visibility_matches(settings, path, region, lines_in(settings, path, region), choice):
            if time.monotonic() >= deadline:
                raise ui.TestError("朋友圈可见范围与设置不一致。")
            time.sleep(0.4)
    diagnostics.stage = "text_verify"
    if composer_text(x, y) != request["text"]:
        raise ui.TestError("朋友圈草稿文字在发布前发生了变化。")
    diagnostics.stage = "post_button"
    post = require_label(settings, path, region, "post")
    diagnostics.stage = "window_changed"
    if window_named("Moments") != diagnostics.window:
        raise ui.TestError("朋友圈窗口在发布前发生了变化。")
    return post


def publish(settings, path, request, guest_paths, *, before_post, diagnostics):
    post = compose(settings, path, request, guest_paths, ("private" if request["visibility"] == "private" else "all",), diagnostics=diagnostics)
    diagnostics.stage = "ledger"
    if before_post() is False:
        raise ui.TestError("未能记录本次朋友圈发布，未发布。")
    since = int(time.time()) - 120
    diagnostics.stage = "post_button"
    click_line(post)
    diagnostics.stage = "confirm"
    # A restriction toast can disappear while the database receipt is still being polled.
    time.sleep(0.4)
    diagnostics.capture()
    if not confirmed(request, since):
        diagnostics.receipt_missing = True
        raise ui.TestError("未核对到本次朋友圈的发布回执。")


def confirmed(request, since, reader=None):
    """The account's own timeline in WeChat's database holds exactly this new post."""
    from wechat_db_channel import DatabaseReader, DatabaseUnavailable

    reader = reader or DatabaseReader()
    private = request["visibility"] == "private"
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        time.sleep(2)
        try:
            found = reader.read({"op": "own_moments", "since": since})["moments"]
        except (DatabaseUnavailable, KeyError, TypeError):
            continue
        if any(item.get("text") == request["text"] and item.get("private") is private for item in found):
            return True
    return False


def post_moment(settings, runtime, state_path, request):
    digest = post_digest(request)
    attempted = False
    try:
        with ui.vm_operation(wait=MOMENTS_LOCK_WAIT), TemporaryDirectory(prefix="deskpet-wechat-moment-") as tmp:
            path = Path(tmp) / "screen.png"
            diagnostics = MomentDiagnostics(settings, runtime, path, request["text"])
            restore = False
            staged = False
            ledger = None

            def before_post():
                nonlocal attempted
                if is_paused(runtime):
                    return False
                attempted = ledger.begin(request["id"], digest)
                return attempted

            try:
                with WeChatState(state_path) as state:
                    ledger = MomentLedger(state.db)
                    previous = ledger.previous(request["id"], digest)
                    if previous is not None:
                        return {"status": previous}
                    if is_paused(runtime):
                        return {"status": "paused"}
                    diagnostics.stage = "open_window"
                    restore = True
                    close_moments(settings, path)
                    ui.open_target(settings, path, "private")
                    diagnostics.stage = "attach_images"
                    staged = True
                    ui.guest(f'mkdir -p "{GUEST_DIR}" && chmod 700 "{GUEST_DIR}" && rm -f "{GUEST_DIR}"/*.png')
                    stem = request["id"][:16]
                    for index, image in enumerate(request["images"]):
                        ui.guest(f'cat > "{GUEST_DIR}/{stem}-{index}.png"', image)
                    home = ui.guest('printf %s "$HOME"').decode("utf-8")
                    guest_paths = [f"{home}/.local/state/deskpet-wechat/moments/{stem}-{index}.png"
                                   for index in range(len(request["images"]))]
                    try:
                        publish(settings, path, request, guest_paths, before_post=before_post, diagnostics=diagnostics)
                        diagnostics.stage = "ledger"
                        ledger.finish(request["id"], "posted")
                        return {"status": "posted"}
                    except MOMENT_ERRORS:
                        result = diagnostics.failure(attempted=attempted, paused=is_paused(runtime))
                        if attempted:
                            # A timeout by itself leaves the ledger sealed. Only a verified, explicit
                            # publish refusal and missing receipt allow a fresh owner-approved attempt.
                            try:
                                if (diagnostics.receipt_missing and diagnostics.notice and diagnostics.notice.publish_denied
                                        and ledger.rejected(request["id"], digest)):
                                    result["status"] = "restricted"
                                else:
                                    ledger.finish(request["id"], "uncertain")
                            except sqlite3.Error:
                                pass  # A leftover attempted row is also treated as uncertain.
                        return result
            except MOMENT_ERRORS:
                return diagnostics.failure(attempted=attempted, allow_restriction=restore)
            finally:
                if restore:
                    try:
                        if diagnostics.notice is not None and attempted:
                            diagnostics.capture()  # Recheck a warning seen earlier before dismissing it.
                        dismiss_restriction(diagnostics.notice)
                    except MOMENT_ERRORS:
                        pass
                    try:
                        close_moments(settings, path)
                    except MOMENT_ERRORS:
                        pass
                if staged:
                    try:
                        ui.guest(f'rm -f "{GUEST_DIR}"/*.png')
                    except MOMENT_ERRORS:
                        pass
                if restore:
                    try:
                        ui.open_target(settings, path, "private")
                    except MOMENT_ERRORS:
                        pass
    except ui.OperationBusy:
        return {"status": "paused" if is_paused(runtime) else "busy"}
    except MOMENT_ERRORS:
        return {"status": "uncertain" if attempted else "retry", "stage": "ledger"}


REHEARSAL_TEXT = "每日自检，不会发表"


def rehearsal_image():
    image = Image.new("RGB", (240, 240), "#f3f5f4")
    ImageDraw.Draw(image).ellipse((60, 60, 180, 180), fill="#5b8f8a")
    encoded = BytesIO()
    image.save(encoded, format="PNG")
    return encoded.getvalue()


def rehearse_moment(settings, runtime, state_path):
    """Walk through the owner's posting steps with a harmless draft, stop before Post, and discard it.

    Both scopes are chosen in turn, ending on Private. Nothing here can click Post, so a changed
    WeChat screen shows up in the morning instead of when the owner wants to share something.
    """
    from wechat_db_channel import DatabaseReader
    from wechat_db_intake import DbIntake
    from wechat_listener import owner_record, private_binding_key
    from wechat_self_test import owner_busy

    try:
        with ui.vm_operation(wait=MOMENTS_LOCK_WAIT), TemporaryDirectory(prefix="deskpet-moment-rehearsal-") as tmp:
            path = Path(tmp) / "screen.png"
            diagnostics = MomentDiagnostics(settings, runtime, path, REHEARSAL_TEXT)
            if is_paused(runtime):
                return {"status": "paused"}
            with WeChatState(state_path) as state:
                pin = DbIntake.pins(state).get(private_binding_key(settings, owner_record(settings, runtime)))
                # The owner's conversation always goes first.
                if pin is None or owner_busy(state, pin, DatabaseReader(), time.time()):
                    return {"status": "skipped"}
            guest_path = None
            try:
                diagnostics.stage = "open_window"
                close_moments(settings, path)
                ui.open_target(settings, path, "private")
                diagnostics.stage = "attach_images"
                home = ui.guest('printf %s "$HOME"').decode("utf-8")
                guest_path = f"{home}/.local/state/deskpet-wechat/moments/rehearsal-0.png"
                ui.guest(f'mkdir -p "{GUEST_DIR}" && chmod 700 "{GUEST_DIR}" && rm -f "{GUEST_DIR}"/*.png')
                ui.guest(f'cat > "{GUEST_DIR}/rehearsal-0.png"', rehearsal_image())
                compose(settings, path, {"text": REHEARSAL_TEXT}, [guest_path], ("all", "private"), diagnostics=diagnostics)
                result = {"status": "passed"}
            except MOMENT_ERRORS:
                result = diagnostics.failure(attempted=False, paused=is_paused(runtime))
                if result["status"] not in ("paused", "restricted"):
                    result["status"] = "failed"
            closed = False
            for clean in (lambda: dismiss_restriction(diagnostics.notice), lambda: close_moments(settings, path),
                          lambda: ui.guest(f'rm -f "{GUEST_DIR}"/*.png') if guest_path else None,
                          lambda: ui.open_target(settings, path, "private")):
                try:
                    closed = clean() is True or closed
                except MOMENT_ERRORS:
                    pass
            # A draft that cannot be closed would cover the chat, which matters more than the rehearsal.
            return result if closed or result["status"] != "passed" else {"status": "failed", "stage": "window_changed"}
    except ui.OperationBusy:
        return {"status": "paused" if is_paused(runtime) else "busy"}
    except (*MOMENT_ERRORS, KeyError):
        return {"status": "failed", "stage": "open_window"}


def moments_control(settings, runtime, state_path):
    raw = sys.stdin.buffer.read(MAX_REQUEST_BYTES + 1)
    try:
        if len(raw) > MAX_REQUEST_BYTES:
            raise ValueError("Moments request is too large.")
        request = parse_post(raw)
    except (ValueError, TypeError, base64.binascii.Error):
        result = {"status": "invalid_payload"}
    else:
        result = post_moment(settings, runtime, state_path, request)
    print(json.dumps(result))


def parse_preview(raw):
    value = json.loads(raw.decode("utf-8"))
    if not isinstance(value, dict) or set(value) != {"id", "binding", "text", "image"}:
        raise ValueError("Invalid Moments preview.")
    if not all(isinstance(value[name], str) and POST_ID.fullmatch(value[name]) for name in ("id", "binding")):
        raise ValueError("Invalid Moments preview identity.")
    image = base64.b64decode(value["image"], validate=True)
    if not image.startswith(b"\x89PNG\r\n\x1a\n") or len(image) > 2_000_000:
        raise ValueError("Invalid Moments preview image.")
    text = clean_reply_text(value["text"])
    if not isinstance(text, str) or not text.strip():
        raise ValueError("Invalid Moments preview.")
    return {**value, "text": text, "image": image}


def send_preview(settings, runtime, state_path, request, *, consent=True):
    """A text through the owner notice path, then its picture as one image. `consent`: the next answer is about this draft."""
    from wechat_listener import verify_owner
    from wechat_owner_delivery import OwnerDeliveryLedger, deliver_moment_preview_text, owner_delivery_pin, receipt_for_pin

    image_id = sha256(f"{request['id']}:image".encode()).hexdigest()
    digest = sha256(request["image"]).hexdigest()
    attempted = False
    try:
        with ui.vm_operation(wait=MOMENTS_LOCK_WAIT):
            status = deliver_moment_preview_text(settings, runtime, state_path,
                                                 {"id": request["id"], "binding": request["binding"], "text": request["text"]})
            if status != "sent":
                return status
            with WeChatState(state_path) as state, TemporaryDirectory(prefix="deskpet-wechat-preview-") as tmp:
                ledger = OwnerDeliveryLedger(state.db)
                previous = ledger.previous(image_id, request["binding"], digest)
                if previous is not None:
                    return previous
                if is_paused(runtime):
                    return "paused"
                pin = owner_delivery_pin(state, settings, runtime, request["binding"])
                if pin is None:
                    return "binding_invalid"
                path = Path(tmp) / "screen.png"
                try:
                    ui.open_target(settings, path, "private")
                except (ui.TestError, OSError, ValueError, subprocess.SubprocessError):
                    return "window_error"
                verify_owner(settings, path, runtime)

                def before_send():
                    nonlocal attempted
                    if is_paused(runtime) or owner_delivery_pin(state, settings, runtime, request["binding"]) != pin:
                        return False
                    attempted = ledger.begin(image_id, request["binding"], digest)
                    return attempted

                def receipt():
                    return ledger.finish(image_id, "sent", lambda: state.record_moment_preview(
                        request["id"], request["binding"], time.time()) if consent else None)

                ui.run_sticker("private", settings, path, request["image"], before_send=before_send,
                               receipt=receipt, database_receipt=receipt_for_pin(pin))
                if attempted:
                    return ledger.previous(image_id, request["binding"], digest)
                return "paused" if is_paused(runtime) else "retry"
    except ui.OperationBusy:
        return "paused" if is_paused(runtime) else "busy"
    except (ui.TestError, OSError, ValueError, sqlite3.Error, subprocess.SubprocessError):
        return "uncertain" if attempted else "retry"


def preview_control(settings, runtime, state_path, *, consent=True):
    raw = sys.stdin.buffer.read(4 * 1024 * 1024)
    try:
        request = parse_preview(raw)
    except (ValueError, TypeError, base64.binascii.Error):
        status = "invalid_payload"
    else:
        status = send_preview(settings, runtime, state_path, request, consent=consent)
    print(json.dumps({"status": status}))
