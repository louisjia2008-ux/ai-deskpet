from hashlib import sha256
import json,sys
from pathlib import Path
from types import SimpleNamespace
def no_transport(*a,**k):
    raise AssertionError('No real transport allowed')
sys.path.insert(0,sys.argv[2])
sys.modules['vm_console']=SimpleNamespace()
sys.modules['wechat_db_intake']=SimpleNamespace(DbIntake=no_transport)
sys.modules['wechat_replies']=SimpleNamespace(clean_reply_text=no_transport)
sys.modules['wechat_service']=SimpleNamespace(is_paused=no_transport)
from wechat_owner_delivery import OwnerDeliveryLedger
from wechat_state import WeChatState
request=json.load(sys.stdin)
assert set(request)=={'id','binding','text','recordTranscript'} and request['recordTranscript'] is False
digest=sha256(('\0digest-private\0'+request['text']).encode()).hexdigest()
with WeChatState(Path(sys.argv[1])) as state:
    ledger=OwnerDeliveryLedger(state.db)
    state.db.execute('CREATE TABLE IF NOT EXISTS acceptance_sink (id TEXT)')
    previous=ledger.previous(request['id'],request['binding'],digest)
    if previous is None:
        assert ledger.begin(request['id'],request['binding'],digest)
        assert ledger.finish(request['id'],'sent',lambda:state.db.execute('INSERT INTO acceptance_sink VALUES (?)',(request['id'],)))
    print(json.dumps({'previous':previous,'status':ledger.previous(request['id'],request['binding'],digest),'sends':state.db.execute('SELECT COUNT(*) FROM acceptance_sink').fetchone()[0]}))
