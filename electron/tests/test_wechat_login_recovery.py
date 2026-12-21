from contextlib import contextmanager
from pathlib import Path
import sys
import unittest

RUNTIME_CODE = Path(__file__).resolve().parents[1] / 'wechat-runtime'
sys.path.insert(0, str(RUNTIME_CODE))
import vm_console as ui
import wechat_login_recovery as recovery


class LoginRecoveryTest(unittest.TestCase):
    def setUp(self):
        self.now = 1_000.0
        self.calls = []
        self.logged = []
        self.outcome = 'entered'
        self.busy = False

        @contextmanager
        def operation(wait=0.0):
            if self.busy:
                raise ui.OperationBusy('busy')
            yield

        original = ui.vm_operation
        ui.vm_operation = operation
        self.addCleanup(setattr, ui, 'vm_operation', original)

        def enter(settings, path):
            self.calls.append(path)
            return self.outcome

        self.login = recovery.LoginRecovery({}, lambda event, **fields: self.logged.append((event, fields)),
                                            clock=lambda: self.now, enter=enter)

    def tick(self, seconds, status='database_unavailable'):
        self.now += seconds
        return self.login.observe({'private': status, 'group': status})

    def test_waits_a_minute_of_outage_then_enters_once(self):
        self.assertIsNone(self.tick(0))
        self.assertIsNone(self.tick(30))
        self.assertEqual(self.tick(31), 'entered')
        self.assertEqual(self.logged[-1][0], 'login_recovery')
        self.assertIsNone(self.tick(60))
        self.assertEqual(len(self.calls), 1)

    def test_never_looks_while_any_conversation_still_reads(self):
        self.login.observe({'private': 'ready', 'group': 'database_unavailable'})
        self.now += 3600
        self.assertIsNone(self.login.observe({'private': 'ready', 'group': 'database_unavailable'}))
        self.assertIsNone(self.login.observe({}))
        self.assertEqual(self.calls, [])

    def test_recovery_resets_the_quiet_period(self):
        self.tick(0)
        self.tick(50)
        self.tick(5, status='ready')
        self.assertIsNone(self.tick(20))
        self.assertIsNone(self.tick(50))
        self.assertEqual(self.tick(11), 'entered')

    def test_spaces_retries_and_caps_them_per_day(self):
        self.outcome = 'qr_required'
        self.tick(0)
        outcomes = [self.tick(61)] + [self.tick(recovery.RETRY_SECONDS) for _ in range(10)]
        self.assertEqual(outcomes.count('qr_required'), recovery.DAILY_LIMIT)
        self.now += 86_400
        self.assertEqual(self.tick(0), 'qr_required')

    def test_busy_desktop_is_retried_soon_without_using_an_attempt(self):
        self.busy = True
        self.tick(0)
        self.assertEqual(self.tick(61), 'busy')
        self.busy = False
        self.assertIsNone(self.tick(10))
        self.assertEqual(self.tick(recovery.BUSY_RETRY_SECONDS), 'entered')
        self.assertEqual(len(self.login.attempts), 1)


if __name__ == '__main__':
    unittest.main()
