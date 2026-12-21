"""Re-enter the remembered account after the guest WeChat restarts onto its login dialog.

WeChat restarts on its own (often early in the morning) and then waits on a dialog with the
remembered account and a green "Enter Weixin" button. One click brings it back without the
phone. A QR code, Switch Account or anything else is left for the owner.
"""

from pathlib import Path
import tempfile
import time

import vm_console as ui


QUIET_SECONDS = 60
RETRY_SECONDS = 10 * 60
BUSY_RETRY_SECONDS = 30
DAILY_LIMIT = 6


class LoginRecovery:
    def __init__(self, settings, log, clock=time.time, enter=None):
        self.settings = settings
        self.log = log
        self.clock = clock
        self.enter = enter or ui.enter_remembered_account
        self.unavailable_since = None
        self.next_try = 0.0
        self.attempts = []

    def observe(self, statuses):
        """Call once per loop with the per-conversation statuses. Returns the outcome when it looked."""
        now = self.clock()
        if not statuses or any(status != "database_unavailable" for status in statuses.values()):
            self.unavailable_since = None
            return None
        if self.unavailable_since is None:
            self.unavailable_since = now
        if now - self.unavailable_since < QUIET_SECONDS or now < self.next_try:
            return None
        self.attempts = [at for at in self.attempts if now - at < 86_400]
        if len(self.attempts) >= DAILY_LIMIT:
            return None
        self.attempts.append(now)
        self.next_try = now + RETRY_SECONDS
        try:
            with ui.vm_operation(wait=5), tempfile.TemporaryDirectory(prefix="deskpet-wechat-login-") as temporary:
                outcome = self.enter(self.settings, Path(temporary) / "screen.png")
        except ui.OperationBusy:
            self.attempts.pop()
            self.next_try = now + BUSY_RETRY_SECONDS
            outcome = "busy"
        self.log("login_recovery", at=now, outcome=outcome)
        return outcome
