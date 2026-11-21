use std::{env, process::Command};

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }

    let Ok(output) = Command::new("xcrun").arg("--show-sdk-path").output() else {
        return;
    };

    if !output.status.success() {
        return;
    }

    let sdk_path = String::from_utf8_lossy(&output.stdout).trim().to_string();

    if sdk_path.is_empty() {
        return;
    }

    println!("cargo:rustc-link-search=native={sdk_path}/usr/lib");
}
