use std::path::PathBuf;

fn main() {
    // The version and the exe icon come from here, and tauri_build only watches its own config file.
    println!("cargo:rerun-if-changed=../package.json");
    println!("cargo:rerun-if-changed=../resources/icon.ico");
    build_ggml();
    tauri_build::build()
}

/// What the command model (`src/gemma.c`) counts with.
fn build_ggml() {
    println!("cargo:rerun-if-changed=ggml");
    println!("cargo:rerun-if-changed=src/gemma.c");
    println!("cargo:rerun-if-env-changed=CMAKE");
    if std::env::var_os("CMAKE").is_none() {
        if let Some(cmake) = visual_studio_cmake() {
            std::env::set_var("CMAKE", cmake);
        }
    }

    let mut config = cmake::Config::new("ggml");
    // Static, because WindAI needs none of Microsoft's C++ files on the user's PC.
    config.profile("Release").static_crt(true);
    // Given by hand, because the cmake package drops them for Visual Studio. It is far slower then.
    for flag in ["/O2", "/Ob2", "/DNDEBUG", "/utf-8", "/MP4"] {
        config.cflag(flag).cxxflag(flag);
    }
    config.cxxflag("/EHsc");
    for (name, value) in [
        ("BUILD_SHARED_LIBS", "OFF"),
        ("GGML_BUILD_TESTS", "OFF"),
        ("GGML_BUILD_EXAMPLES", "OFF"),
        ("GGML_NATIVE", "OFF"), // for every PC with AVX2, not only for the one that builds it
        ("GGML_AVX", "ON"),
        ("GGML_AVX2", "ON"),
        ("GGML_FMA", "ON"),
        ("GGML_F16C", "ON"),
        ("GGML_BMI2", "ON"),
        ("GGML_LLAMAFILE", "ON"), // faster matrix sums
        ("GGML_OPENMP", "OFF"),   // would need vcomp140.dll
    ] {
        config.define(name, value);
    }
    let built = config.build();

    cc::Build::new()
        .file("src/gemma.c")
        .include("ggml/include")
        .static_crt(true)
        .compile("gemma");
    println!("cargo:rustc-link-search=native={}", built.join("lib").display());
    for lib in ["ggml", "ggml-cpu", "ggml-base"] {
        println!("cargo:rustc-link-lib=static={lib}");
    }
    println!("cargo:rustc-link-lib=advapi32");
}

/// The Build Tools bring their own CMake, but do not put it on the PATH.
fn visual_studio_cmake() -> Option<PathBuf> {
    let vswhere = PathBuf::from(std::env::var_os("ProgramFiles(x86)")?)
        .join(r"Microsoft Visual Studio\Installer\vswhere.exe");
    let found = std::process::Command::new(vswhere)
        .args(["-latest", "-products", "*", "-find", r"Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe"])
        .output()
        .ok()?;
    let path = String::from_utf8(found.stdout).ok()?;
    path.lines().next().map(PathBuf::from)
}
