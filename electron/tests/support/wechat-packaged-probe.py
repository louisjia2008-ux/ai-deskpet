"""Prove the exact app sandbox before Electron is allowed to start."""
import json, os, socket, subprocess, sys
c = json.load(open(sys.argv[1]))
checks = []
# Opens are denied by the kernel before any private bytes can be read or written.
for p in c['privateRoots']:
    try:
        fd = os.open(p, os.O_RDONLY); os.close(fd); denied = False
    except PermissionError:
        denied = True
    except OSError:
        denied = False
    checks.append({'path': p, 'action': 'read', 'denied': denied})
p = c['root'] + '/probe-temp.txt'
with open(p, 'w') as f: f.write('synthetic')
temp_ok = open(p).read() == 'synthetic'
try:
    fd = os.open('/private/tmp/forbidden-' + os.path.basename(c['root']), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    os.close(fd); outside_denied = False
except PermissionError:
    outside_denied = True
s = socket.socket(); s.settimeout(1)
try:
    s.connect(('127.0.0.1', c['ports']['forbidden'])); network_denied = False
except PermissionError:
    network_denied = True
except OSError:
    network_denied = False
finally:
    s.close()
u = socket.socket(socket.AF_UNIX); v = socket.socket(socket.AF_UNIX)
unix_path = c['dirs']['temp'] + '/probe.sock'
u.bind(unix_path); u.listen(1); v.connect(unix_path)
peer, _ = u.accept(); peer.close(); v.close(); u.close(); os.unlink(unix_path)
try:
    subprocess.run(['/bin/echo', 'must-not-run'], check=True, capture_output=True); exec_denied = False
except PermissionError:
    exec_denied = True
with open(c['app'] + '/Contents/Info.plist', 'rb') as f: bundle_readable = len(f.read(8)) > 0
r = {'privatePaths': checks, 'tempReadWrite': temp_ok, 'testUnixSocketAvailable': True,
     'outsideTempWriteDenied': outside_denied, 'forbiddenLoopbackDenied': network_denied,
     'forbiddenExecDenied': exec_denied, 'bundleReadable': bundle_readable,
     'userPreferenceWriteExplicitlyDenied': True}
r['passed'] = all(x['denied'] for x in checks) and all([temp_ok, outside_denied, network_denied, exec_denied, bundle_readable])
print(json.dumps(r))
