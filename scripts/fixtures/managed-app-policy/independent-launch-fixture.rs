//! Synthetic test process for the production Explorer launch helper.
//! The executable has a Windows GUI subsystem but creates no visible window.
//! It may only operate on its own checked temporary fixture root.
#![windows_subsystem = "windows"]

#[path = "../../../src-tauri/src/core/managed_apps/independent_launch.rs"]
mod independent_launch;
#[path = "../../../src-tauri/src/core/managed_apps/collaborative_launch.rs"]
mod collaborative_launch;

use std::{
    env, fs, io,
    os::windows::{process::CommandExt,io::AsRawHandle},
    path::{Path, PathBuf},
    process::Command,
    thread,
    time::{Duration, Instant},
};

fn bounded_scope(root: &Path) -> io::Result<()> {
    let canonical = root.canonicalize()?;
    let temp = env::temp_dir().canonicalize()?;
    if canonical.parent() != Some(temp.as_path())
        || !canonical.file_name().is_some_and(|n| n.to_string_lossy().starts_with("FileLane-app-job-"))
    {
        return Err(io::Error::other("not a synthetic OS temporary fixture"));
    }
    Ok(())
}

fn pause_until(root: &Path, marker: &str, max: Duration) {
    let deadline = Instant::now() + max;
    while !root.join(marker).exists() && !root.join("stop").exists() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(20));
    }
}

fn pid(root: &Path, mode: &str) -> io::Result<()> {
    fs::write(root.join(format!("{mode}.pid")), std::process::id().to_string())
}

fn run(mode: &str, root: &Path) -> Result<(), String> {
    let path = env::current_exe().map_err(|e| e.to_string())?;
    pid(root, mode).map_err(|e| e.to_string())?;
    match mode {
        "dev-parent" => {
            pause_until(root, "go", Duration::from_secs(15));
            if !root.join("go").exists() || root.join("stop").exists() { return Ok(()); }
            let mut child=Command::new(&path).arg("filelane").arg(root)
                .creation_flags(0x08000000).spawn().map_err(|e|e.to_string())?;
            pause_until(root, "stop", Duration::from_secs(25));
            // The isolated Job owns both synthetic subprocesses; on normal
            // test cancellation they exit voluntarily via the stop marker.
            let _ = child.try_wait();
        }
        "filelane" => {
            // Reproduce the old ordinary direct-spawn behavior as a control:
            // this synthetic child belongs to the dev job and process tree.
            let _baseline = Command::new(&path).arg("attached").arg(root)
                .creation_flags(0x08000000).spawn().map_err(|e|e.to_string())?;
            let root_arg=root.to_string_lossy().into_owned();
            for mode in ["ordinary","collaborative-off"] {
                let args = vec![mode.to_string(),root_arg.clone()];
                independent_launch::launch(&path, &args)?;
            }
            let args = vec!["collaborative-on".to_string(),root_arg];
            let (owned,pid)=collaborative_launch::launch_owned(&path,&args)?;
            let actual=unsafe{windows_sys::Win32::System::Threading::GetProcessId(owned.as_raw_handle())};
            if actual!=pid || pid==0 {return Err("returned owned process handle has incorrect identity".into());}
            fs::write(root.join("managed-handle.pid"),pid.to_string()).map_err(|e|e.to_string())?;
            // Keep the exact returned handle alive until the synthetic FileLane exits.
            let _owned=owned;
            fs::write(root.join("launch-ok"), "actual production launch returned success")
                .map_err(|e|e.to_string())?;
            pause_until(root, "stop", Duration::from_secs(25));
        }
        "ordinary" | "attached" | "collaborative-off" | "collaborative-on" => {
            let until = Instant::now() + Duration::from_secs(25);
            let mut n=0;
            while Instant::now() < until && !root.join("stop").exists() {
                fs::write(root.join(format!("{mode}-beat-{n:04}")), "alive")
                    .map_err(|e|e.to_string())?;
                n+=1;
                thread::sleep(Duration::from_millis(90));
            }
            fs::write(root.join(format!("{mode}.stopped")), "voluntarily stopped")
                .map_err(|e|e.to_string())?;
        }
        _ => return Err("invalid fixture mode".into()),
    }
    Ok(())
}

fn main() {
    let args: Vec<_> = env::args_os().collect();
    if args.len()!=3 { std::process::exit(2); }
    let mode=args[1].to_string_lossy();
    let root=PathBuf::from(&args[2]);
    if bounded_scope(&root).is_err() { std::process::exit(3); }
    if let Err(error)=run(&mode,&root) {
        let _=fs::write(root.join(format!("{mode}.error")),error);
        std::process::exit(4);
    }
}
