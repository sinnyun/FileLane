#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::process::ExitCode;

use filelane_backend_lib::{run_desktop, run_headless};

const HELP: &str = "\
FileLane backend — Tauri desktop shell + embedded Axum REST API

USAGE:
    filelane-backend [OPTIONS]

OPTIONS:
    --headless, --server-only    Run only the REST API (no desktop window)
    -h, --help                   Print this help
    -V, --version                Print the backend version

ENVIRONMENT:
    FILELANE_API_PORT            Loopback port for the REST API (default: 47821)
    RUST_LOG                     Log filter (default: info)
";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();

    if args.iter().any(|arg| arg == "-h" || arg == "--help") {
        print!("{HELP}");
        return ExitCode::SUCCESS;
    }

    if args.iter().any(|arg| arg == "-V" || arg == "--version") {
        println!("filelane-backend {}", env!("CARGO_PKG_VERSION"));
        return ExitCode::SUCCESS;
    }

    let headless = match args.as_slice() {
        [] => false,
        [arg] if arg == "--headless" || arg == "--server-only" => true,
        _ => {
            eprintln!("error: unsupported arguments: {}\n\n{HELP}", args.join(" "));
            return ExitCode::from(2);
        }
    };

    let result = if headless {
        run_headless()
    } else {
        run_desktop()
    };

    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("FileLane backend failed: {error}");
            ExitCode::FAILURE
        }
    }
}
