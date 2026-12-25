fn main() {
    // The version and the exe icon come from here, and tauri_build only watches its own config file.
    println!("cargo:rerun-if-changed=../package.json");
    println!("cargo:rerun-if-changed=../resources/icon.ico");
    tauri_build::build()
}
