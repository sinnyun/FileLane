"""Scoped native proof for test-file-interactions-isolated; never empties a populated user clipboard or recycle bin."""
import ctypes
from contextlib import contextmanager
from functools import lru_cache
from ctypes import wintypes as w
import hashlib
import os
from pathlib import Path
import subprocess
import time


class Clipboard:
    def __init__(self):
        self.user = ctypes.WinDLL("user32", use_last_error=True)
        self.kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        self.shell = ctypes.WinDLL("shell32", use_last_error=True)
        self.user.GetClipboardData.argtypes = [w.UINT]
        self.user.GetClipboardData.restype = w.HANDLE
        self.kernel.GlobalSize.argtypes = [w.HANDLE]
        self.kernel.GlobalSize.restype = ctypes.c_size_t
        self.kernel.GlobalLock.argtypes = [w.HANDLE]
        self.kernel.GlobalLock.restype = ctypes.c_void_p
        self.kernel.GlobalUnlock.argtypes = [w.HANDLE]
        self.shell.DragQueryFileW.argtypes = [w.HANDLE, w.UINT, w.LPWSTR, w.UINT]
        self.user.GetClipboardSequenceNumber.restype = w.DWORD
        self.owned_sequence = None

    @contextmanager
    def locked(self):
        for _ in range(12):
            if self.user.OpenClipboard(None):
                break
            time.sleep(.03)
        else:
            raise RuntimeError("Windows clipboard is busy; no data changed")
        try:
            yield
        finally:
            self.user.CloseClipboard()

    def empty(self):
        with self.locked():
            return self.user.CountClipboardFormats() == 0

    def owns_or_empty(self):
        with self.locked():
            return (self.user.CountClipboardFormats() == 0 or
                    self.user.GetClipboardSequenceNumber() == self.owned_sequence)

    def check_paths(self, expected):
        """Return exact-match evidence only; never emit clipboard contents."""
        with self.locked():
            handle = self.user.GetClipboardData(15)  # CF_HDROP
            if not handle or self.shell.DragQueryFileW(handle, 0xffffffff, None, 0) != len(expected):
                return False
            for i, path in enumerate(expected):
                buf = ctypes.create_unicode_buffer(32768)
                if not self.shell.DragQueryFileW(handle, i, buf, len(buf)) or Path(buf.value) != path:
                    return False
            self.owned_sequence = self.user.GetClipboardSequenceNumber()
            return True

    def check_path_text(self, expected):
        with self.locked():
            h = self.user.GetClipboardData(13)  # CF_UNICODETEXT
            ptr = self.kernel.GlobalLock(h) if h else None
            if not ptr:
                return False
            try:
                # Read no more than one expected fixture path.
                expected_bytes = (str(expected) + "\0").encode("utf-16le")
                if self.kernel.GlobalSize(h) < len(expected_bytes) or ctypes.string_at(ptr, len(expected_bytes)) != expected_bytes:
                    return False
                self.owned_sequence = self.user.GetClipboardSequenceNumber()
                return True
            finally:
                self.kernel.GlobalUnlock(h)

    def release_our_data(self):
        # Recheck while locked: never erase a new clipboard from another app.
        with self.locked():
            if self.owned_sequence is not None and self.user.GetClipboardSequenceNumber() == self.owned_sequence:
                if not self.user.EmptyClipboard():
                    raise RuntimeError("Failed to clear synthetic clipboard after test")


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def recycled_payload(original, expected_sha):
    """Probe only $I/$R pairs with this run's unique synthetic extension and original path."""
    if not original.suffix.startswith(".fltest") or not original.parent.name.startswith("synthetic-interaction-"):
        raise ValueError("Missing isolated fixture marker")
    sid = current_sid()
    recycle = Path(original.anchor) / "$Recycle.Bin" / sid
    return find_payload(original, expected_sha, recycle)


@lru_cache(maxsize=1)
def current_sid():
    sid = subprocess.check_output(["powershell", "-NoProfile", "-Command",
            "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value"], text=True).strip()
    if not sid.startswith("S-1-") or not all(c in "S0123456789-" for c in sid):
        raise RuntimeError("No current Windows SID")
    return sid


def find_payload(original, expected_sha, recycle):
    for info in recycle.glob("$I*" + original.suffix):
        # $I header includes original path; $R contains the original bytes.
        if (str(original) + "\0").encode("utf-16le") not in info.read_bytes():
            continue
        payload = info.with_name("$R" + info.name[2:])
        if payload.is_file() and sha(payload) == expected_sha:
            return payload
    return None


def restore_verified(original, payload, digest):
    """Use Shell restore only on our already-verified temporary recycle object. Never empty the bin."""
    if recycled_payload(original, digest) != payload or original.exists():
        raise RuntimeError("Refusing unsafe recycle restore")
    env = {**os.environ, "FILELANE_TEST_RECYCLE":str(payload), "FILELANE_TEST_ORIGINAL":str(original)}
    script = """
$ErrorActionPreference='Stop'
$folder=(New-Object -ComObject Shell.Application).NameSpace(10)
$ours=$folder.ParseName($env:FILELANE_TEST_RECYCLE)
if($null -eq $ours -or $ours.Path -ine $env:FILELANE_TEST_RECYCLE){throw 'Shell did not identify the already-verified synthetic object'}
$ours.InvokeVerb('undelete')
"""
    subprocess.run(["powershell","-NoProfile","-NonInteractive","-Command",script],
                   env=env, check=True, timeout=15, capture_output=True)
