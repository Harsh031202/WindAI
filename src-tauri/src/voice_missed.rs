//! The words of commands that came to nothing, on this PC only, to make voice better. Off unless the user puts the file there.

use std::fs;
use std::path::Path;

/// A file with a sentence on each line.
pub fn list() -> std::path::PathBuf {
    crate::paths::windai_appdata_dir().join("voice-not-understood.txt")
}

/// Nobody says more in a command, so longer ones are talk that nobody wants on a list.
const LONGEST: usize = 14;
const FULL: u64 = 100_000;

/// `why`: "unknown", "asked" or what the island said. Never what was typed or is a password.
pub fn note(list: &Path, heard: &str, why: &str) {
    use std::io::Write;
    let is_short = (1..=LONGEST).contains(&heard.split_whitespace().count());
    let has_room = fs::metadata(list).is_ok_and(|file| file.len() < FULL);
    if !is_short || !has_room {
        return;
    }
    if let Ok(mut file) = fs::File::options().append(true).open(list) {
        let _ = writeln!(file, "{}\t{why}", heard.replace(['\t', '\n', '\r'], " "));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_short_sentences_and_only_with_the_file() {
        let list = std::env::temp_dir().join(format!("windai-voice-list-{}.txt", std::process::id()));
        note(&list, "Loop this song", "unknown");
        assert!(!list.exists(), "off without its file");
        fs::write(&list, "").unwrap();
        note(&list, "Loop this song", "unknown");
        note(&list, &"talk ".repeat(LONGEST + 1), "unknown");
        note(&list, "", "unknown");
        assert_eq!(fs::read_to_string(&list).unwrap(), "Loop this song\tunknown\n");
        fs::remove_file(&list).unwrap();
    }
}
