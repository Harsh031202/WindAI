use std::cmp::Ordering;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{AppHandle, Emitter};
use tokio::sync::Notify;
use uuid::Uuid;

use crate::paths::{atomic_write_json, now_ms, windai_appdata_dir};
use crate::types::{AlertPayload, TodoItem};

const MAX_SLEEP_MS: u64 = 2_147_483_647;

pub struct TodoStore {
    file_path: PathBuf,
    todos: Mutex<Vec<TodoItem>>,
    reschedule: Arc<Notify>,
}

impl TodoStore {
    pub fn new() -> Arc<Self> {
        let dir = windai_appdata_dir();
        let _ = fs::create_dir_all(&dir);
        let file_path = dir.join("todos.json");
        let loaded = load_todos(&file_path);

        Arc::new(Self {
            file_path,
            todos: Mutex::new(loaded),
            reschedule: Arc::new(Notify::new()),
        })
    }

    pub fn get_all(&self) -> Vec<TodoItem> {
        self.todos.lock().map(|t| t.clone()).unwrap_or_default()
    }

    fn save(&self, todos: &[TodoItem]) {
        if let Ok(json) = serde_json::to_string_pretty(todos) {
            let _ = atomic_write_json(&self.file_path, &json);
        }
    }

    fn notify_scheduler(&self) {
        self.reschedule.notify_one();
    }

    pub fn add(&self, title: &str, remind_at: Option<i64>) -> Vec<TodoItem> {
        let trimmed = title.trim();
        if trimmed.is_empty() {
            return self.get_all();
        }
        let clipped: String = trimmed.chars().take(240).collect();
        let item = TodoItem {
            id: Uuid::new_v4().to_string(),
            title: clipped,
            completed: false,
            created_at: now_ms(),
            completed_at: None,
            remind_at,
            reminded: false,
        };

        let next = {
            let Ok(mut guard) = self.todos.lock() else {
                return Vec::new();
            };
            guard.push(item);
            let snapshot = guard.clone();
            self.save(&snapshot);
            snapshot
        };
        self.notify_scheduler();
        next
    }

    pub fn update(&self, id: &str, title: Option<String>, remind_at: Option<Option<i64>>) -> Vec<TodoItem> {
        let now = now_ms();
        let mut changed = false;
        let next = {
            let Ok(mut guard) = self.todos.lock() else {
                return Vec::new();
            };
            for item in guard.iter_mut() {
                if item.id != id {
                    continue;
                }
                if let Some(ref raw_title) = title {
                    let trimmed = raw_title.trim();
                    if !trimmed.is_empty() {
                        let clipped: String = trimmed.chars().take(240).collect();
                        if clipped != item.title {
                            item.title = clipped;
                            changed = true;
                        }
                    }
                }
                if let Some(new_remind) = remind_at {
                    let next_reminded = match new_remind {
                        None => false,
                        Some(ts) => {
                            if item.completed {
                                true
                            } else {
                                ts <= now
                            }
                        }
                    };
                    if new_remind != item.remind_at || next_reminded != item.reminded {
                        item.remind_at = new_remind;
                        item.reminded = next_reminded;
                        changed = true;
                    }
                }
            }
            let snapshot = guard.clone();
            if changed {
                self.save(&snapshot);
            }
            snapshot
        };
        if changed {
            self.notify_scheduler();
        }
        next
    }

    pub fn toggle(&self, id: &str) -> Vec<TodoItem> {
        let now = now_ms();
        let next = {
            let Ok(mut guard) = self.todos.lock() else {
                return Vec::new();
            };
            for item in guard.iter_mut() {
                if item.id != id {
                    continue;
                }
                let completed = !item.completed;
                item.completed = completed;
                item.completed_at = if completed { Some(now) } else { None };
                item.reminded = if completed {
                    true
                } else {
                    item.remind_at.is_some_and(|ts| ts <= now)
                };
            }
            let snapshot = guard.clone();
            self.save(&snapshot);
            snapshot
        };
        self.notify_scheduler();
        next
    }

    pub fn snooze(&self, id: &str, minutes: f64) -> Vec<TodoItem> {
        let safe_mins = if minutes.is_finite() && minutes > 0.0 {
            minutes.min(1440.0)
        } else {
            5.0
        };
        let next_remind_at = now_ms() + (safe_mins * 60_000.0).round() as i64;
        let mut changed = false;
        let next = {
            let Ok(mut guard) = self.todos.lock() else {
                return Vec::new();
            };
            for item in guard.iter_mut() {
                if item.id == id {
                    item.completed = false;
                    item.completed_at = None;
                    item.remind_at = Some(next_remind_at);
                    item.reminded = false;
                    changed = true;
                }
            }
            let snapshot = guard.clone();
            if changed {
                self.save(&snapshot);
            }
            snapshot
        };
        if changed {
            self.notify_scheduler();
        }
        next
    }

    pub fn delete(&self, id: &str) -> Vec<TodoItem> {
        let next = {
            let Ok(mut guard) = self.todos.lock() else {
                return Vec::new();
            };
            let before = guard.len();
            guard.retain(|t| t.id != id);
            let snapshot = guard.clone();
            if guard.len() != before {
                self.save(&snapshot);
            }
            snapshot
        };
        self.notify_scheduler();
        next
    }

    pub fn clear_completed(&self) -> Vec<TodoItem> {
        let next = {
            let Ok(mut guard) = self.todos.lock() else {
                return Vec::new();
            };
            let before = guard.len();
            guard.retain(|t| !t.completed);
            let snapshot = guard.clone();
            if guard.len() != before {
                self.save(&snapshot);
            }
            snapshot
        };
        self.notify_scheduler();
        next
    }

    pub fn sort_by_time(&self) -> Vec<TodoItem> {
        let Ok(mut guard) = self.todos.lock() else {
            return Vec::new();
        };
        guard.sort_by(|a, b| match (a.remind_at, b.remind_at) {
            (Some(ta), Some(tb)) => ta.cmp(&tb),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => a.created_at.cmp(&b.created_at),
        });
        let snapshot = guard.clone();
        self.save(&snapshot);
        snapshot
    }

    pub fn mark_due_triggered(&self, now: i64) -> (Vec<TodoItem>, Vec<TodoItem>) {
        let mut triggered = Vec::new();
        let all = {
            let Ok(mut guard) = self.todos.lock() else {
                return (Vec::new(), Vec::new());
            };
            for item in guard.iter_mut() {
                if !item.completed && !item.reminded {
                    if let Some(remind_at) = item.remind_at {
                        if remind_at <= now {
                            item.reminded = true;
                            triggered.push(item.clone());
                        }
                    }
                }
            }
            let snapshot = guard.clone();
            if !triggered.is_empty() {
                self.save(&snapshot);
            }
            snapshot
        };
        (triggered, all)
    }

    pub fn start_scheduler(self: &Arc<Self>, app: AppHandle) {
        let store = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            loop {
                let now = now_ms();
                let (triggered, all) = store.mark_due_triggered(now);
                for todo in triggered {
                    let _ = app.emit("todos:updated", &all);
                    let _ = app.emit(
                        "island:alert",
                        AlertPayload::Reminder {
                            id: format!("rem:{}:{now}", todo.id),
                            todo_id: todo.id,
                            title: todo.title,
                            subtitle: "Reminder due now".to_string(),
                            timestamp: now,
                        },
                    );
                }

                let next_due = all
                    .iter()
                    .filter(|t| !t.completed && !t.reminded)
                    .filter_map(|t| t.remind_at)
                    .min();

                match next_due {
                    Some(ts) => {
                        let wait_ms = (ts - now_ms()).clamp(100, MAX_SLEEP_MS as i64) as u64;
                        tokio::select! {
                            _ = tokio::time::sleep(Duration::from_millis(wait_ms)) => {}
                            _ = store.reschedule.notified() => {}
                        }
                    }
                    None => {
                        store.reschedule.notified().await;
                    }
                }
            }
        });
    }
}

fn load_todos(path: &PathBuf) -> Vec<TodoItem> {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Vec<TodoItem>>(&raw).ok())
        .unwrap_or_default()
}
