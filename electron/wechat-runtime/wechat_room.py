"""Joining a group chat uncalled: when it may happen at all, and what the model gets to see.

These limits hold whatever the model answers. A line in the group can at most make DeskPet think once; it cannot make it
speak more often, reach a tool, or see anything but these few lines.
"""
import re
import time
import unicodedata

# seconds between uncalled lines, seconds between two considerations, lines in 24 hours
ROOM_LEVELS = {"quiet": (45 * 60, 15 * 60, 6), "normal": (12 * 60, 5 * 60, 20), "lively": (4 * 60, 2 * 60, 50)}
ROOM_LINES = 24
ROOM_KEPT = 40
ROOM_KEPT_SECONDS = 3 * 60 * 60
ROOM_LINE_LENGTH = 160
# People write in bursts. She waits for a pause; when a room never pauses she takes the next line after a while.
ROOM_PAUSE = 5
ROOM_CALLED_PAUSE = 2
ROOM_PATIENCE = 45
# Someone who goes on right after her line is talking with her.
ROOM_FLOW = 3 * 60
ROOM_FLOW_LINES = 3
ROOM_BREATH = 12
ROOM_NIGHT = range(0, 8)
TRIGGER = re.compile(r"(room|called):(quiet|normal|lively)\Z")
_KINDS = {"image": "[图片]", "voice": "[语音]", "video": "[视频]", "sticker": "[表情]"}


def is_room_turn(observation):
    return bool(TRIGGER.match(str((observation or {}).get("group_social_trigger", ""))))


def room_text(text, kind="text"):
    """One printable line, or a short word for what was shared."""
    if kind != "text":
        return _KINDS.get(kind)
    line = "".join(" " if char.isspace() else char for char in unicodedata.normalize("NFC", text)
                   if char.isspace() or unicodedata.category(char) not in {"Cc", "Cs", "Zl", "Zp"})
    return " ".join(line.split())[:ROOM_LINE_LENGTH].strip() or None


def room_trigger(level, name, text):
    """Decided from the line alone, so a line replayed by the database is judged the same way again."""
    name = unicodedata.normalize("NFC", name or "").strip().casefold()
    called = len(name) >= 2 and name in unicodedata.normalize("NFC", text).casefold()
    return f"{'called' if called else 'room'}:{level}"


def may_join(trigger, now, spoken, thought):
    """`spoken` and `thought`: when she last wrote uncalled lines here, and when she last considered one."""
    called, level = TRIGGER.match(trigger).groups()
    gap, think, per_day = ROOM_LEVELS[level]
    last = max(spoken, default=float("-inf"))
    if len(spoken) >= per_day or now - last < ROOM_BREATH:
        return False
    recent = sum(now - at < 600 for at in spoken)
    if recent < ROOM_FLOW_LINES and (called == "called" or now - last <= ROOM_FLOW):
        return True
    return (called != "called" and time.localtime(now).tm_hour not in ROOM_NIGHT
            and now - last >= gap and now - max(thought, default=float("-inf")) >= think)


def room_context(level, name, rows):
    """What the model may see: the last lines with a letter for each member, never a name or an account."""
    letters = {}
    lines = []
    for who, text in rows[-ROOM_LINES:]:
        if who not in ("you", "owner"):
            who = letters.setdefault(who, chr(ord("A") + min(len(letters), 25)))
        lines.append({"who": who, "text": text})
    name = unicodedata.normalize("NFC", name or "").strip().casefold()
    called = len(name) >= 2 and any(name in line["text"].casefold() for line in lines[-3:] if line["who"] != "you")
    return {"level": level, "called": called, "lines": lines}


def valid_room_lines(lines):
    return (isinstance(lines, list) and 1 <= len(lines) <= ROOM_LINES and all(
        isinstance(line, dict) and set(line) == {"who", "text"} and isinstance(line["who"], str)
        and re.fullmatch(r"you|owner|[A-Z]", line["who"]) and isinstance(line["text"], str)
        and 1 <= len(line["text"]) <= ROOM_LINE_LENGTH and line["text"].strip()
        and not any(unicodedata.category(char) in {"Cc", "Cs", "Zl", "Zp"} for char in line["text"]) for line in lines))


def valid_room(value):
    return (isinstance(value, dict) and set(value) == {"level", "called", "lines"} and value["level"] in ROOM_LEVELS
            and type(value["called"]) is bool and valid_room_lines(value["lines"]))
