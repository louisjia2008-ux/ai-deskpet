"""Receipt-only owner worker for the follow-up integration tests. No VM transport."""
from hashlib import sha256
import json
from pathlib import Path
import sys
from types import SimpleNamespace


def no_transport(*args, **kwargs):
    raise AssertionError("The ledger fixture cannot send WeChat messages.")


sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "wechat-runtime"))
# The production ledger is independent of these desktop-only dependencies.
sys.modules["vm_console"] = SimpleNamespace()
sys.modules["wechat_db_intake"] = SimpleNamespace(DbIntake=no_transport)
sys.modules["wechat_replies"] = SimpleNamespace(clean_reply_text=no_transport)
sys.modules["wechat_service"] = SimpleNamespace(is_paused=no_transport)
from wechat_owner_delivery import OwnerDeliveryLedger
from wechat_state import WeChatState

request = json.load(sys.stdin)
assert set(request) == {"id", "binding", "text", "recordTranscript"}
assert request["recordTranscript"] is False
digest = sha256(("\0digest-private\0" + request["text"]).encode("utf-8")).hexdigest()
with WeChatState(Path(sys.argv[1])) as state:
    ledger = OwnerDeliveryLedger(state.db)
    state.db.execute("CREATE TABLE IF NOT EXISTS synthetic_sends (id TEXT)")
    previous = ledger.previous(request["id"], request["binding"], digest)
    if previous is None:
        assert ledger.begin(request["id"], request["binding"], digest)
        assert ledger.finish(request["id"], "sent", lambda: state.db.execute(
            "INSERT INTO synthetic_sends VALUES (?)", (request["id"],)))
    print(json.dumps({"previous": previous, "status": ledger.previous(request["id"], request["binding"], digest),
                      "sends": state.db.execute("SELECT COUNT(*) FROM synthetic_sends").fetchone()[0]}))
