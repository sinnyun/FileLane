#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Some(code) = filelane_lib::try_run_elevated_helper() {
        std::process::exit(code);
    }
    filelane_lib::run();
}
