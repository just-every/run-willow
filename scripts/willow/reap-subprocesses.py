"""Run a command under a Linux subreaper for containers without an init."""

from ctypes import CDLL, get_errno
import os
import signal
import subprocess
import sys

if sys.platform != "linux" or len(sys.argv) < 2:
    sys.exit("Usage on Linux: python3 scripts/willow/reap-subprocesses.py COMMAND [ARGS...]")

libc = CDLL(None, use_errno=True)
PR_SET_CHILD_SUBREAPER = 36
if libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0):
    sys.exit(f"Cannot become a child subreaper: {os.strerror(get_errno())}")

process = subprocess.Popen(sys.argv[1:], start_new_session=True)


def forward_signal(signum, _frame):
    process.send_signal(signum)


signal.signal(signal.SIGINT, forward_signal)
signal.signal(signal.SIGTERM, forward_signal)

# A terminated orphan must disappear while rer is still checking shutdown.
while process.returncode is None:
    try:
        pid, status = os.wait()
    except ChildProcessError:
        # Forwarding a signal can also collect the immediate child's exit.
        process.wait()
        break
    if pid == process.pid:
        process.returncode = os.waitstatus_to_exitcode(status)

code = process.returncode
sys.exit(code if code >= 0 else 128 - code)
