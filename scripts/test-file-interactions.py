"""One entry point for targeted FileLane file-interaction regressions. Defaults to a read-only plan."""
import argparse
import contextlib
from pathlib import Path
import os
import shutil
import subprocess
import sys
import tempfile

ROOT=Path(__file__).resolve().parent.parent
CORE="src/core/__tests__/"
PLUGIN="src/plugins/__tests__/"
TOOLS="src/core/file-tools/__tests__/"
AREAS={
  "basic":([CORE+"file-browser.test.tsx",CORE+"browser-context-menu.test.tsx",
            CORE+"file-mutation-safety.test.tsx",TOOLS+"transfer-queue-conflict.test.tsx",TOOLS+"disk-undo.test.ts"],
           ["test-file-interactions-isolated.py"]),
  "rename":([CORE+"browser-inline-rename.test.tsx"],["test-browser-rename-isolated.py"]),
  "drop":([TOOLS+"external-drop.test.ts",TOOLS+"external-drop-host.test.ts",CORE+"file-browser.test.tsx",PLUGIN+"feature-public-archive.test.tsx"],
          ["test-external-file-drop-isolated.py"]),
  "refresh":([CORE+"browser-live-refresh.test.tsx",PLUGIN+"folder-live-refresh.test.tsx"],
             ["test-live-file-refresh-isolated.py"]),
  "selection":([CORE+"file-browser-marquee.test.tsx","src/shared/marqueeSelection.test.tsx",PLUGIN+"folder-grid-selection.test.tsx"],
               ["test-file-marquee-isolated.py"]),
  "canvas":([PLUGIN+"folder-grid-transfer.test.tsx",CORE+"focused-folder-browser.test.tsx",PLUGIN+"folder-browser-focus.test.tsx",
             CORE+"design-quicklook.test.ts"],["test-folder-focus-browser-isolated.py"]),
  "canvas-drop":([PLUGIN+"folder-child-drop.test.tsx",PLUGIN+"folder-grid-transfer.test.tsx",
                  PLUGIN+"folder-grid-selection.test.tsx",PLUGIN+"canvas-file-drag.test.tsx",
                  "src/plugins/workspace-reactflow/logic/folderGrid.test.ts"],
                 ["test-canvas-subfolder-drop-isolated.py"]),
  "library":(["src/plugins/workspace-library/library.test.tsx"],["test-archive-sync-isolated.py"]),
  "archive":([PLUGIN+"feature-public-archive.test.tsx",PLUGIN+"archive-workspace.test.tsx"],
             ["test-public-archive-isolated.py"]),
}

@contextlib.contextmanager
def exclusive():
    import msvcrt
    path=Path(tempfile.gettempdir())/"filelane-file-interaction-native.lock"
    with path.open("a+b") as f:
        if f.tell()==0: f.write(b"x");f.flush()
        f.seek(0)
        try: msvcrt.locking(f.fileno(),msvcrt.LK_NBLCK,1)
        except OSError: raise SystemExit("BUSY: another native interaction runner is active; no processes stopped")
        try: yield
        finally: f.seek(0);msvcrt.locking(f.fileno(),msvcrt.LK_UNLCK,1)

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("level",nargs="?",choices=["plan","quick","native"],default="plan")
    p.add_argument("--area",nargs="+",choices=[*AREAS,"all"],default=["basic"])
    p.add_argument("--drive-pointer",action="store_true",help="Reserve the desktop for cross-process OLE drop; never implicit.")
    args=p.parse_args()
    areas=list(AREAS) if "all" in args.area else list(dict.fromkeys(args.area))
    tests=list(dict.fromkeys(t for a in areas for t in AREAS[a][0]))
    native=list(dict.fromkeys(t for a in areas for t in AREAS[a][1]))
    for t in tests+[f"scripts/{s}" for s in native]:
        if not (ROOT/t).is_file(): raise SystemExit("Missing mapped test (plan is stale): "+t)
    if args.level=="plan":
        print("PLAN ONLY | areas:",", ".join(areas),"| no app, tests or builds started")
        print("Bridge/DOM (not Windows):",*tests,sep="\n  ")
        print("Native (separate Windows sessions, sequential):",*native,sep="\n  ")
        print("See docs/archive/specs/FILE_INTERACTION_TESTING.md for evidence boundaries.")
        return 0
    if args.level=="quick":
        bun=shutil.which("bun")
        if not bun: raise SystemExit("Bun not found")
        return subprocess.run([bun,"run","test:web",*tests],cwd=ROOT).returncode
    if os.name!="nt": raise SystemExit("Native acceptance requires Windows")
    if "drop" in areas and not args.drive_pointer:
        raise SystemExit("External OLE requires a reserved interactive desktop; add --drive-pointer, or omit --area drop. No tests started.")
    with exclusive():
        for filename in native:
            cmd=[sys.executable,"-B",str(ROOT/"scripts"/filename)]
            if filename in ("test-file-marquee-isolated.py","test-folder-focus-browser-isolated.py"):
                cmd=[sys.executable,"-B",str(ROOT/"scripts"/"test-file-interactions-isolated.py"),"--safe-host",filename]
            if filename=="test-external-file-drop-isolated.py":cmd.append("--drive-pointer")
            print("RUN",filename,flush=True)
            code=subprocess.run(cmd,cwd=ROOT).returncode
            if code!=0:
                print("STOPPED",filename,("PARTIAL (some cases not run)" if code==2 else "failed or blocked"),flush=True)
                return code
    return 0

if __name__=="__main__":
    raise SystemExit(main())
