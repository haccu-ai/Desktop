"""Retire the packaged headless launcher before a Windows update."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import select
import signal
import socket
import stat
import sys
import time


def snapshot(path):
    try:
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_size > 2048:
                raise RuntimeError("Unexpected MIRA ownership record")
            return info.st_dev, info.st_ino, stream.read(2049)
    except FileNotFoundError:
        return None


def owns_socket(process, address):
    inodes = {row[6] for line in Path("/proc/net/unix").read_text().splitlines()
              if len(row := line.split()) == 8 and row[7] == "@" + address}
    for fd in (process / "fd").iterdir():
        try:
            if os.readlink(fd) in {"socket:[" + inode + "]" for inode in inodes}:
                return True
        except FileNotFoundError:
            continue
    return False


@contextmanager
def inspect_processes():
    user = os.geteuid()
    if os.getuid() == 0:
        os.seteuid(0)
    try:
        yield
    finally:
        os.seteuid(user)


def stop_remaining_session(owner, session, uid):
    # WSL starts the launcher in its own session. Descendants still draining
    # after launcher exit get a bounded grace period before forced retirement.
    if session != owner:
        return
    deadline = time.monotonic() + 3
    while True:
        found = False
        for entry in Path("/proc").glob("[0-9]*"):
            pid = int(entry.name)
            if pid == owner:
                continue
            try:
                handle = os.pidfd_open(pid)
            except ProcessLookupError:
                continue
            try:
                if entry.stat().st_uid != uid or os.getsid(pid) != session:
                    continue
                if (entry / "stat").read_text().rsplit(")", 1)[1].split()[0] == "Z":
                    continue
                found = True
                if time.monotonic() >= deadline:
                    signal.pidfd_send_signal(handle, signal.SIGKILL)
            except (FileNotFoundError, ProcessLookupError):
                continue
            finally:
                os.close(handle)
        if not found:
            return
        if time.monotonic() > deadline + 5:
            raise RuntimeError("MIRA session could not be stopped")
        time.sleep(0.1)


def verify_quiet(uid, program, session=None):
    with inspect_processes():
        for entry in Path("/proc").glob("[0-9]*"):
            try:
                pid = int(entry.name)
                if pid == os.getpid() or entry.stat().st_uid != uid:
                    continue
                if (entry / "stat").read_text().rsplit(")", 1)[1].split()[0] == "Z":
                    continue
                if session is None or os.getsid(pid) == session or (entry / "exe").resolve(strict=True).is_relative_to(program):
                    raise RuntimeError("MIRA runtime is still active")
            except (FileNotFoundError, ProcessLookupError):
                continue


def check_discovery(receipt):
    # Only the exact receipt written by launcher.mjs. Never signal a PID
    # or visit a URL obtained from this file; either may have been reused.
    if receipt is None:
        return
    match = re.fullmatch(
        rb'\{"pid":[1-9][0-9]*,"publicUrl":"http://127\.0\.0\.1:([1-9][0-9]{0,4})",'
        rb'"progressUrl":"http://127\.0\.0\.1:\1","startedAt":"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z",'
        rb'"incarnationId":"[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}"\}\n',
        receipt[2])
    if not match or int(match[1]) > 65535:
        raise RuntimeError("Unrecognised MIRA discovery record")


def retire(root, program, user):
    account = pwd.getpwnam(user)
    if os.getuid() == 0:
        os.setgroups([])
        os.setgid(account.pw_gid)
        os.seteuid(account.pw_uid)
    if os.geteuid() != account.pw_uid:
        raise RuntimeError("Unexpected runtime user")
    if not root.exists():
        return
    info = root.lstat()
    if root.resolve() != root or not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid():
        raise RuntimeError("Unexpected data directory")
    identity = f"linux\0{info.st_dev:016x}{info.st_ino:016x}"
    digest = hashlib.sha256(identity.encode()).hexdigest()
    address = "mira-incarnation-" + digest
    binary = program / "node/bin/node"
    argv = [os.fsencode(binary), os.fsencode(program / "src/launcher.mjs"), b"--no-browser", b""]
    for process in Path("/proc").glob("[0-9]*"):
        pid = int(process.name)
        try:
            if process.stat().st_uid != account.pw_uid:
                continue
            handle = os.pidfd_open(pid)
        except (FileNotFoundError, ProcessLookupError):
            continue
        try:
            try:
                if (process / "cmdline").read_bytes().split(b"\0") != argv:
                    continue
                if not os.path.samefile(process / "exe", binary) or not owns_socket(process, address):
                    continue
            except (FileNotFoundError, ProcessLookupError):
                continue
            marker = root / "containment.debt"
            original = snapshot(marker)
            if original and not re.fullmatch(rb"MIRA_CONTAINMENT_DEBT_V1\nroot=" + digest.encode() +
                                              rb"\nnonce=[0-9a-f]{64}\n", original[2]):
                raise RuntimeError("Unrecognised MIRA containment record")
            discovery = root / "runtime.json"
            receipt = snapshot(discovery)
            if receipt and json.loads(receipt[2]).get("pid") != pid:
                raise RuntimeError("Different launcher owns discovery")
            session = os.getsid(pid)
            wait = select.poll()
            wait.register(handle, select.POLLIN)
            signal.pidfd_send_signal(handle, signal.SIGTERM)
            if not wait.poll(30000):
                signal.pidfd_send_signal(handle, signal.SIGKILL)
                if not wait.poll(5000):
                    raise RuntimeError("MIRA launcher did not exit")
            # Exclude a successor before retiring the exact captured record.
            with socket.socket(socket.AF_UNIX) as lease:
                lease.bind("\0" + address)
                stop_remaining_session(pid, session, account.pw_uid)
                verify_quiet(account.pw_uid, program, session)
                observed = snapshot(discovery)
                current = snapshot(marker)
                if observed is not None and observed != receipt:
                    raise RuntimeError("MIRA discovery record changed")
                if current is not None and current != original:
                    raise RuntimeError("MIRA containment record changed")
                if observed is not None:
                    discovery.unlink()
                if current is not None:
                    marker.unlink()
            return
        finally:
            os.close(handle)

    # A WSL shutdown can leave either or both records. Without a live
    # launcher, require the exclusive lease and a completely quiet account.
    marker = root / "containment.debt"
    discovery = root / "runtime.json"
    with socket.socket(socket.AF_UNIX) as lease:
        lease.bind("\0" + address)
        original = snapshot(marker)
        receipt = snapshot(discovery)
        if original is None and receipt is None:
            return
        if original and not re.fullmatch(rb"MIRA_CONTAINMENT_DEBT_V1\nroot=" + digest.encode() +
                            rb"\nnonce=[0-9a-f]{64}\n", original[2]):
            raise RuntimeError("Unrecognised MIRA containment record")
        check_discovery(receipt)
        verify_quiet(account.pw_uid, program)
        if snapshot(discovery) != receipt or snapshot(marker) != original:
            raise RuntimeError("MIRA ownership changed")
        if receipt:
            discovery.unlink()
        if original:
            marker.unlink()


if __name__ == "__main__":
    retire(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
