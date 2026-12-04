"""Choose bounded conversational bubbles; every character sent comes from the approved reply."""
import re

MAX_PARTS = 3
_SENTENCE = re.compile(r'[。！？!?；;]+[”’」』）)]*|(?<=[a-zA-Z])\.(?=\s)')
_CLAUSE = re.compile(r'[，,、](?!\d)')
_STRUCTURED = re.compile(r'https?://|www\.|[/\\\\][^\s]+[/\\\\]|`|(?:^|\s)(?:[-*•]|\d+[.)、])\s')


def part_ends(reply, parts):
    """Map the physical texts back to exact offsets, retaining whitespace between bubbles in history."""
    if not isinstance(reply, str) or not isinstance(parts, list) or not 1 <= len(parts) <= MAX_PARTS:
        return None
    ends = []
    position = 0
    for part in parts:
        if not isinstance(part, str) or not part or part != part.strip() or not all(c.isprintable() for c in part):
            return None
        while position < len(reply) and reply[position].isspace():
            position += 1
        if not reply.startswith(part, position):
            return None
        position += len(part)
        ends.append(position)
    return ends if not reply[position:].strip() else None


def owner_reply_parts(reply, preferred=None):
    if _STRUCTURED.search(reply):
        return [reply]
    if part_ends(reply, preferred):
        return preferred
    if len(reply) <= 36:
        return [reply]
    ends = [m.end() for m in _SENTENCE.finditer(reply) if m.end() < len(reply)]
    if not ends and len(reply) > 65:
        ends = [m.end() for m in _CLAUSE.finditer(reply) if m.end() < len(reply)]
    result = []
    start = 0
    for end in ends:
        if end - start < 12 or len(reply) - end < 8:
            continue
        # Combine short sentences, and distribute long responses over the remaining budget.
        desired = max(24, (len(reply) - start) // (MAX_PARTS - len(result)))
        if end - start < desired and any(end < cut <= start + desired + 12 for cut in ends):
            continue
        result.append(reply[start:end].strip())
        start = end
        if len(result) == MAX_PARTS - 1:
            break
    result.append(reply[start:].strip())
    return result if part_ends(reply, result) else [reply]
