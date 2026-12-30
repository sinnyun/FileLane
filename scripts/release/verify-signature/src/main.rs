//! Release-only helper; use the same maintained verifier as tauri-plugin-updater.
use minisign_verify::{PublicKey, Signature};
use std::{env, error::Error, fs};

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    if args.len() != 4 {
        return Err("expected installer, public key, signature, version".into());
    }
    let key = PublicKey::decode(&fs::read_to_string(&args[1])?)?;
    let sig = Signature::decode(&fs::read_to_string(&args[2])?)?;
    key.verify(&fs::read(&args[0])?, &sig, true)?;
    if let Some(version) = sig
        .trusted_comment()
        .split('\t')
        .find_map(|field| field.strip_prefix("version:"))
    {
        if version.trim_start_matches('v') != args[3].to_string_lossy() {
            return Err("signed version does not match requested version".into());
        }
    } else {
        println!("Signature authenticates installer bytes; no explicit signed-version field.");
    }
    println!("Tauri installer signature verified using the shipped public key.");
    Ok(())
}
