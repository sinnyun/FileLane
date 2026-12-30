"""Verify actual managed-app independent launch against a synthetic Windows dev tree.

Runs nothing but a GUI-subsystem fixture executable with no visible window.
Creates a private KILL_ON_JOB_CLOSE job containing only synthetic processes.
The linked Rust fixture includes the production independent_launch.rs directly,
so no competing Cargo build is needed if the existing windows rlib is available.
"""
from __future__ import annotations
import argparse
import ctypes as C
from ctypes import wintypes as W
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT=Path(__file__).resolve().parent.parent
FIXTURE=ROOT/"scripts/fixtures/managed-app-policy/independent-launch-fixture.rs"
SOURCE=ROOT/"src-tauri/src/core/managed_apps/independent_launch.rs"
COLLABORATIVE=ROOT/"src-tauri/src/core/managed_apps/collaborative_launch.rs"
K=C.WinDLL("kernel32",use_last_error=True)
N=C.WinDLL("ntdll")
H=W.HANDLE
SIZE=C.c_size_t
U64=C.c_ulonglong
class Basic(C.Structure):
    _fields_=[("PerProcessUserTimeLimit",C.c_longlong),("PerJobUserTimeLimit",C.c_longlong),
              ("LimitFlags",W.DWORD),("MinimumWorkingSetSize",SIZE),("MaximumWorkingSetSize",SIZE),
              ("ActiveProcessLimit",W.DWORD),("Affinity",SIZE),("PriorityClass",W.DWORD),("SchedulingClass",W.DWORD)]
class IoCounters(C.Structure):
    _fields_=[(n,U64) for n in ("ReadOperationCount","WriteOperationCount","OtherOperationCount","ReadTransferCount","WriteTransferCount","OtherTransferCount")]
class Extended(C.Structure):
    _fields_=[("BasicLimitInformation",Basic),("IoInfo",IoCounters),("ProcessMemoryLimit",SIZE),
              ("JobMemoryLimit",SIZE),("PeakProcessMemoryUsed",SIZE),("PeakJobMemoryUsed",SIZE)]
class ProcessBasic(C.Structure):
    _fields_=[("ExitStatus",W.LONG),("PebBaseAddress",C.c_void_p),("AffinityMask",SIZE),
              ("BasePriority",W.LONG),("UniqueProcessId",SIZE),("InheritedFromUniqueProcessId",SIZE)]
K.CreateJobObjectW.argtypes=[C.c_void_p,W.LPCWSTR];K.CreateJobObjectW.restype=H
K.SetInformationJobObject.argtypes=[H,C.c_int,C.c_void_p,W.DWORD];K.SetInformationJobObject.restype=W.BOOL
K.AssignProcessToJobObject.argtypes=[H,H];K.AssignProcessToJobObject.restype=W.BOOL
K.IsProcessInJob.argtypes=[H,H,C.POINTER(W.BOOL)];K.IsProcessInJob.restype=W.BOOL
K.OpenProcess.argtypes=[W.DWORD,W.BOOL,W.DWORD];K.OpenProcess.restype=H
K.QueryFullProcessImageNameW.argtypes=[H,W.DWORD,W.LPWSTR,C.POINTER(W.DWORD)];K.QueryFullProcessImageNameW.restype=W.BOOL
K.WaitForSingleObject.argtypes=[H,W.DWORD];K.WaitForSingleObject.restype=W.DWORD
K.CloseHandle.argtypes=[H];K.CloseHandle.restype=W.BOOL
N.NtQueryInformationProcess.argtypes=[H,C.c_int,C.c_void_p,W.ULONG,C.POINTER(W.ULONG)];N.NtQueryInformationProcess.restype=W.LONG
WAIT_OBJECT_0=0; WAIT_TIMEOUT=0x102
PROCESS_QUERY_LIMITED_INFORMATION=0x1000;SYNCHRONIZE=0x100000
JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE=0x2000


def win_ok(v):
    if not v: raise C.WinError(C.get_last_error())
    return v

def wait_for(root,name,timeout=15):
    until=time.monotonic()+timeout
    path=root/name
    while time.monotonic()<until:
        for err in root.glob("*.error"): raise RuntimeError(f"{err.name}: {err.read_text(encoding='utf8')}")
        if path.is_file() and path.stat().st_size>0:return path
        time.sleep(.04)
    raise RuntimeError("missing synthetic marker: "+name)

def in_job(handle,job):
    value=W.BOOL()
    win_ok(K.IsProcessInJob(handle,job,C.byref(value)))
    return bool(value.value)

def inherited_parent(handle):
    info=ProcessBasic()
    returned=W.ULONG()
    status=N.NtQueryInformationProcess(handle,0,C.byref(info),C.sizeof(info),C.byref(returned))
    assert status>=0,hex(status&0xffffffff)
    return info.InheritedFromUniqueProcessId

def marked_handle(path,exe):
    pid=int(path.read_text(encoding="utf8"))
    handle=win_ok(K.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION|SYNCHRONIZE,False,pid))
    buf=C.create_unicode_buffer(32768);size=W.DWORD(len(buf))
    try:
        win_ok(K.QueryFullProcessImageNameW(handle,0,buf,C.byref(size)))
        assert os.path.samefile(buf.value,exe), "marker does not refer to our synthetic application"
        return pid,handle
    except BaseException:
        K.CloseHandle(handle); raise

def run(root,exe):
    checks=[]
    job=win_ok(K.CreateJobObjectW(None,None))
    parent=None; handles=[]
    try:
        limits=Extended();limits.BasicLimitInformation.LimitFlags=JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        win_ok(K.SetInformationJobObject(job,9,C.byref(limits),C.sizeof(limits)))
        parent=subprocess.Popen([str(exe),"dev-parent",str(root)],creationflags=subprocess.CREATE_NO_WINDOW)
        wait_for(root,"dev-parent.pid")
        win_ok(K.AssignProcessToJobObject(job,parent._handle))
        assert in_job(parent._handle,job)
        (root/"go").write_text("assigned before launch",encoding="utf8")
        wait_for(root,"launch-ok",20); wait_for(root,"attached-beat-0000")
        modes=("ordinary","collaborative-off","collaborative-on")
        for mode in modes: wait_for(root,mode+"-beat-0000")
        filelane_pid,filelane=marked_handle(wait_for(root,"filelane.pid"),exe);handles.append(filelane)
        attached_pid,attached=marked_handle(wait_for(root,"attached.pid"),exe);handles.append(attached)
        independent={}
        for mode in modes:
            pid,handle=marked_handle(wait_for(root,mode+".pid"),exe)
            handles.append(handle);independent[mode]=(pid,handle)
        assert len({parent.pid,filelane_pid,attached_pid,*[pid for pid,_ in independent.values()]})==6
        assert in_job(filelane,job) and in_job(attached,job)
        assert all(not in_job(handle,job) for _,handle in independent.values()), "a new child inherited dev Job"
        lineage={"filelane":inherited_parent(filelane),"attached":inherited_parent(attached),**{mode:inherited_parent(h) for mode,(_,h) in independent.items()}}
        assert lineage["filelane"]==parent.pid and lineage["attached"]==filelane_pid
        assert all(lineage[mode] not in {parent.pid,filelane_pid,attached_pid} for mode in modes), "a new launch remains in process tree"
        # Verify the production collaborative API handed FileLane the exact new
        # process handle rather than a PID inferred from a name or existing app.
        owned_pid=int(wait_for(root,"managed-handle.pid").read_text(encoding="utf8"))
        assert owned_pid==independent["collaborative-on"][0]
        checks.append({"step":"production independent and opt-in collaborative helpers escape actual synthetic KILL_ON_JOB_CLOSE job and recursive process tree","jobMembership":{"devParent":True,"filelane":True,"directSpawn":True,**{mode:False for mode in modes}},"pids":{"devParent":parent.pid,"filelane":filelane_pid,"directSpawn":attached_pid,**{mode:pid for mode,(pid,_) in independent.items()}},"parentPids":lineage,"verifiedOwnedPid":owned_pid})
        # Closing the private job kills only its three known synthetic test members.
        before={mode:len(list(root.glob(mode+"-beat-*"))) for mode in modes}
        win_ok(K.CloseHandle(job));job=None
        parent.wait(timeout=8)
        assert K.WaitForSingleObject(filelane,5000)==WAIT_OBJECT_0
        assert K.WaitForSingleObject(attached,5000)==WAIT_OBJECT_0
        deadline=time.monotonic()+4
        while not all(len(list(root.glob(mode+"-beat-*")))>before[mode] for mode in modes) and time.monotonic()<deadline:
            time.sleep(.06)
        after={mode:len(list(root.glob(mode+"-beat-*"))) for mode in modes}
        assert all(K.WaitForSingleObject(h,0)==WAIT_TIMEOUT and after[mode]>before[mode] for mode,(_,h) in independent.items())
        checks.append({"step":"when synthetic dev root and FileLane terminate forcibly, direct spawn dies but all three detached applications continue","heartbeatsBefore":before,"heartbeatsAfter":after,"allIndependentAlive":True})
        (root/"stop").write_text("stop only our fixture",encoding="utf8")
        for mode,(_,h) in independent.items():
            assert K.WaitForSingleObject(h,6000)==WAIT_OBJECT_0
            wait_for(root,mode+".stopped")
        checks.append({"step":"all independently launched synthetic apps exited voluntarily via test-owned marker; no force kill or real app operated"})
        return checks
    finally:
        (root/"stop").write_text("test scope cleanup",encoding="utf8")
        if job:K.CloseHandle(job)
        if parent:
            try:parent.wait(timeout=8)
            except subprocess.TimeoutExpired:
                # This handle is the exact Process object created by this test.
                parent.terminate();parent.wait(timeout=3)
        for h in handles:K.CloseHandle(h)

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--windows-rlib",type=Path)
    a=p.parse_args()
    if os.name!="nt":raise SystemExit("Windows required")
    work=Path(tempfile.mkdtemp(prefix="FileLane-app-job-独立 test-")).resolve()
    print("Evidence:",work,flush=True)
    exe=work/"SyntheticApp.exe"
    build=ROOT/"src-tauri/target/debug/build"
    deps=ROOT/"src-tauri/target/debug/deps"
    if a.windows_rlib:rlib=a.windows_rlib.resolve(strict=True)
    else:
        # Recent Cargo may store artifact outputs in package-specific build dirs.
        candidates=list(build.glob("windows/*/out/libwindows-*.rlib")) or list(deps.glob("libwindows-*.rlib"))
        assert candidates, "Specify the windows 0.62.2 rlib corresponding to the current toolchain"
        rlib=max(candidates,key=lambda path:path.stat().st_mtime_ns)
    windows_sys=max(build.glob("windows-sys/*/out/libwindows_sys-*.rlib"),key=lambda path:path.stat().st_mtime_ns)
    tracing=max(build.glob("tracing/*/out/libtracing-*.rlib"),key=lambda path:path.stat().st_mtime_ns)
    dependency_dirs={rlib.parent,deps,*[path for pattern in ("windows*/*/out","tracing*/*/out","pin-project-lite/*/out","once_cell/*/out","log/*/out") for path in build.glob(pattern) if path.is_dir()]}
    compile_args=["rustc","--edition=2024",str(FIXTURE),"-o",str(exe),"-C","linker=rust-lld","--extern","windows="+str(rlib),"--extern","windows_sys="+str(windows_sys),"--extern","tracing="+str(tracing)]
    for path in sorted(dependency_dirs): compile_args.extend(["-L","dependency="+str(path)])
    result=subprocess.run(compile_args,capture_output=True,timeout=120,creationflags=subprocess.CREATE_NO_WINDOW)
    (work/"compile.log").write_bytes(result.stdout+result.stderr)
    assert result.returncode==0,(result.stdout+result.stderr).decode(errors="replace")[-3000:]
    evidence={"sourceSHA256":hashlib.sha256(SOURCE.read_bytes()).hexdigest(),"collaborativeSourceSHA256":hashlib.sha256(COLLABORATIVE.read_bytes()).hexdigest(),"checks":[],"error":None}
    try:evidence["checks"]=run(work,exe)
    except Exception as e:evidence["error"]=str(e);raise
    finally:
        (work/"results.json").write_text(json.dumps(evidence,ensure_ascii=False,indent=2),encoding="utf8")
        print(json.dumps(evidence,ensure_ascii=False,indent=2),flush=True)
if __name__=="__main__":main()
