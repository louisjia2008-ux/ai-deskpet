"""Replies DeskPet is writing while the listener goes on receiving and sending.

Only the wait for DeskPet happens in a thread. Everything that touches the database, the VM or the queue stays on the
listener's own thread, and a finished reply passes the same checks before it is sent as one that was waited for.
"""
from concurrent.futures import ThreadPoolExecutor
import threading

from wechat_replies import ReplyYielded

# DeskPet's own model answers four conversations at once. One of them is always left for the owner.
GUEST_DRAFTS = 3
# Long enough for a canned answer, short enough that nobody notices.
AT_ONCE = 0.05


class Draft:
    def __init__(self, event_id, kept, guest):
        self.event_id = event_id
        self.kept = kept
        self.guest = guest
        self.withdrawn = threading.Event()
        self.future = None

    def check(self):
        if self.withdrawn.is_set():
            raise ReplyYielded()

    def settled(self, seconds=0.0):
        if not self.future.done() and seconds:
            try:
                self.future.exception(timeout=seconds)
            except Exception:
                pass
        return self.future.done()


class ReplyDrafts:
    """At most one reply being written for each conversation."""

    def __init__(self):
        self._pool = ThreadPoolExecutor(max_workers=GUEST_DRAFTS + 1, thread_name_prefix="wechat-reply")
        self._drafts = {}
        self._finished = threading.Event()

    def __len__(self):
        return len(self._drafts)

    def start(self, binding, event_id, write, kept=None, *, guest=True):
        """Asks for a reply and gives it a moment; None when too many guests are being answered already."""
        self.drop(binding)
        if guest and sum(draft.guest and not draft.settled() for draft in self._drafts.values()) >= GUEST_DRAFTS:
            return None
        draft = Draft(event_id, kept, guest)
        draft.future = self._pool.submit(write, draft.check)
        draft.future.add_done_callback(lambda _: self._finished.set())
        self._drafts[binding] = draft
        draft.settled(AT_ONCE)
        return draft

    def find(self, binding, event_id):
        draft = self._drafts.get(binding)
        if draft is not None and draft.event_id != event_id:
            self.drop(binding)
            return None
        return draft

    def take(self, binding):
        return self._drafts.pop(binding, None)

    def writing(self, binding):
        draft = self._drafts.get(binding)
        return draft is not None and not draft.settled()

    def ready(self, binding):
        draft = self._drafts.get(binding)
        return draft is not None and draft.settled()

    def drop(self, binding):
        draft = self._drafts.pop(binding, None)
        if draft is not None:
            draft.withdrawn.set()
        return draft is not None

    def keep(self, current):
        """Withdraws every reply whose message is no longer the next one of its conversation."""
        for binding, draft in list(self._drafts.items()):
            if not current(binding, draft.event_id):
                self.drop(binding)

    def wait(self, seconds):
        """Until the next poll, or until a reply is there to be sent."""
        self._finished.wait(seconds)
        self._finished.clear()

    def close(self):
        for binding in list(self._drafts):
            self.drop(binding)
        self._pool.shutdown(wait=False, cancel_futures=True)
