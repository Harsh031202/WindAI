use std::fs;
use std::path::PathBuf;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

use crate::paths::{atomic_write_json, windai_appdata_dir};

pub struct GreetingState {
    selected: Option<String>,
    served: bool,
}

impl GreetingState {
    pub fn init(app: &AppHandle, name: &str) -> Self {
        Self {
            selected: Self::pick(app, name),
            served: false,
        }
    }

    pub fn consume(&mut self) -> Option<String> {
        if self.served {
            return None;
        }
        self.served = true;
        self.selected.clone()
    }

    pub fn pick(app: &AppHandle, name: &str) -> Option<String> {
        let Some(path) = resolve_greetings_path(app) else {
            eprintln!("Startup greetings file (resources/greetings.txt) not found.");
            return None;
        };
        let raw = fs::read_to_string(&path)
            .map_err(|err| eprintln!("Failed to read startup greetings file: {err}"))
            .ok()?;
        let mut lines = greetings_for(&raw, name);
        if lines.is_empty() {
            return None;
        }
        let index = pick_non_repeating_index(lines.len(), read_last_greeting_index());
        save_last_greeting_index(index);
        Some(lines.swap_remove(index))
    }
}

/// Every greeting with the name filled in. Without a name, lines that need one are left out.
fn greetings_for(raw: &str, name: &str) -> Vec<String> {
    raw.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !(name.is_empty() && line.contains("{name}")))
        .map(|line| line.replace("{name}", name))
        .collect()
}

fn resolve_greetings_path(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("greetings.txt"));
        candidates.push(res_dir.join("resources").join("greetings.txt"));
        candidates.push(res_dir.join("_up_").join("resources").join("greetings.txt"));
    }

    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("resources").join("greetings.txt"));
        candidates.push(cwd.join("..").join("resources").join("greetings.txt"));
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("greetings.txt"));
            candidates.push(dir.join("resources").join("greetings.txt"));
        }
    }

    candidates.into_iter().find(|p| p.is_file())
}

fn state_file_path() -> PathBuf {
    windai_appdata_dir().join("state.json")
}

fn read_last_greeting_index() -> Option<usize> {
    let raw = fs::read_to_string(state_file_path()).ok()?;
    let val: Value = serde_json::from_str(&raw).ok()?;
    val.get("lastGreetingIndex")
        .and_then(|v| v.as_u64())
        .map(|n| n as usize)
}

fn save_last_greeting_index(index: usize) {
    let path = state_file_path();
    let mut obj = fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();

    obj.insert("lastGreetingIndex".to_string(), json!(index));
    if let Ok(serialized) = serde_json::to_string_pretty(&Value::Object(obj)) {
        let _ = atomic_write_json(&path, &serialized);
    }
}

fn random_usize() -> usize {
    let bytes = *Uuid::new_v4().as_bytes();
    usize::from_ne_bytes(bytes[..std::mem::size_of::<usize>()].try_into().unwrap())
}

fn pick_non_repeating_index(len: usize, last_index: Option<usize>) -> usize {
    if len <= 1 {
        return 0;
    }
    let mut idx = random_usize() % len;
    if last_index == Some(idx) {
        let offset = 1 + (random_usize() % (len - 1));
        idx = (idx + offset) % len;
    }
    idx
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn name_is_filled_in_or_its_lines_are_left_out() {
        let raw = "Hello there.\n\n  Welcome back, {name}.  \n";
        assert_eq!(greetings_for(raw, "Sam"), ["Hello there.", "Welcome back, Sam."]);
        assert_eq!(greetings_for(raw, ""), ["Hello there."]);
    }

    #[test]
    fn shipped_file_has_500_unique_name_greetings_that_fit_the_pill() {
        let raw = include_str!("../../resources/greetings.txt");
        let lines: Vec<&str> = raw.lines().collect();
        let unique: std::collections::HashSet<_> = lines.iter().map(|l| l.to_lowercase()).collect();
        assert_eq!(unique.len(), lines.len());
        assert_eq!(greetings_for(raw, "").len(), 1000);
        assert_eq!(lines.iter().filter(|l| l.contains("{name}")).count(), 500);
        assert!(!greetings_for(raw, "Sam").iter().any(|l| l.contains(['{', '}'])));
        // The longest name is 24 characters and the pill holds about 60.
        for line in lines.iter().filter(|l| l.contains("{name}")) {
            assert!(line.replace("{name}", &"x".repeat(24)).len() <= 60, "{line}");
        }
    }
}
