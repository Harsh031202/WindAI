fn main() {
    // The version comes from here, and tauri_build only watches its own config file.
    println!("cargo:rerun-if-changed=../package.json");
    tauri_build::build()
}
