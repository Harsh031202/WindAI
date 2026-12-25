use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, UNIX_EPOCH};

use axum::extract::{DefaultBodyLimit, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::net::TcpListener;

use crate::claude_code::{self, ClaudeSessions};
use crate::icon_resolver::IconResolver;
use crate::paths::{atomic_write_json, now_ms, user_home_dir};
use crate::types::{
    AlertPayload, BuildAgent, BuildSession, BuildSessionSource, BuildSessionState, BuildTaskItem,
    TaskItemStatus,
};

const BRIDGE_ADDR: &str = "127.0.0.1:48921";
const MAX_HTTP_BODY_BYTES: usize = 128 * 1024;
const TASK_SCAN_INTERVAL_MS: u64 = 2500;
const MCP_PRIORITY_WINDOW_MS: i64 = 5 * 60_000;
/// Edited files and tool output travel inside Claude Code's hook events.
const MAX_HOOK_BODY_BYTES: usize = 8 * 1024 * 1024;
/// How long a finished session stays in front of one that still runs.
const FINISHED_HOLD_MS: i64 = 15_000;
const ANTIGRAVITY_KEY: &str = "antigravity";

struct ActiveTaskFile {
    path: PathBuf,
    started_at: i64,
    mtime_ms: i64,
}

struct BuildInner {
    explicit_session: Option<BuildSession>,
    explicit_updated_at_ms: i64,
    task_session: Option<BuildSession>,
    active_task_file: Option<ActiveTaskFile>,
    /// What Antigravity shows.
    effective_session: Option<BuildSession>,
    claude: ClaudeSessions,
    /// The session the island shows, out of Antigravity's and Claude's.
    front: Option<String>,
    /// The user switched to it.
    pinned: Option<String>,
    last_sent: Option<BuildSession>,
    last_notified_completion_key: String,
}

pub struct BuildServer {
    app: AppHandle,
    icon_resolver: Arc<IconResolver>,
    is_quitting: Arc<AtomicBool>,
    app_started_at: i64,
    status_file_path: PathBuf,
    brain_dir: PathBuf,
    inner: Mutex<BuildInner>,
}

fn make_idle_session(source: BuildSessionSource) -> BuildSession {
    BuildSession {
        active: false,
        session_title: String::new(),
        tasks: Vec::new(),
        live_activity: None,
        state: BuildSessionState::Idle,
        started_at: 0,
        finished_at: None,
        summary: None,
        source,
        antigravity_icon_data_url: None,
        agent: BuildAgent::Antigravity,
        waiting: false,
        others: 0,
    }
}

impl BuildServer {
    pub fn new(
        app: AppHandle,
        icon_resolver: Arc<IconResolver>,
        is_quitting: Arc<AtomicBool>,
        app_started_at: i64,
    ) -> Arc<Self> {
        let home = user_home_dir();
        let status_file_path = home.join(".dynamic-island").join("build-status.json");
        let brain_dir = home.join(".gemini").join("antigravity").join("brain");

        // Always start with a clean empty/idle slate on launch — never hydrate prior sessions.
        let server = Arc::new(Self {
            app,
            icon_resolver,
            is_quitting,
            app_started_at,
            status_file_path,
            brain_dir,
            inner: Mutex::new(BuildInner {
                explicit_session: None,
                explicit_updated_at_ms: 0,
                task_session: None,
                active_task_file: None,
                effective_session: None,
                claude: ClaudeSessions::new(),
                front: None,
                pinned: None,
                last_sent: None,
                last_notified_completion_key: String::new(),
            }),
        });
        server.mirror_to_file(&make_idle_session(BuildSessionSource::Http));
        server
    }

    pub fn start(self: &Arc<Self>) {
        let http_state = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let app = Router::new()
                .route("/health", get(handle_get_status))
                .route("/build", get(handle_get_status).post(handle_legacy_post).delete(handle_reset))
                .route("/build/plan", post(handle_plan))
                .route("/build/step", post(handle_step))
                .route("/build/activity", post(handle_activity))
                .route("/build/complete", post(handle_complete))
                .route("/build/reset", post(handle_reset))
                .route(
                    claude_code::HOOK_PATH,
                    post(handle_claude_hook).layer(DefaultBodyLimit::max(MAX_HOOK_BODY_BYTES)),
                )
                .layer(DefaultBodyLimit::max(MAX_HTTP_BODY_BYTES))
                .with_state(http_state);

            let listener = match TcpListener::bind(BRIDGE_ADDR).await {
                Ok(l) => l,
                Err(err) => {
                    eprintln!("Build telemetry HTTP port {BRIDGE_ADDR} unavailable: {err}");
                    return;
                }
            };

            let _ = axum::serve(listener, app).await;
        });

        let watcher_state = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            watcher_state.scan_recent_task_md();
            loop {
                tokio::time::sleep(Duration::from_millis(TASK_SCAN_INTERVAL_MS)).await;
                if watcher_state.is_quitting.load(Ordering::Relaxed) {
                    break;
                }
                watcher_state.scan_recent_task_md();
                watcher_state.emit_if_changed();
            }
        });
    }

    pub fn get_status(&self) -> Option<BuildSession> {
        let icon = self.icon_resolver.get_cached_app_icon("antigravity");
        let mut session = pick_front(&mut *self.inner.lock().ok()?, now_ms())?;
        if session.agent == BuildAgent::Antigravity && session.antigravity_icon_data_url.is_none() {
            session.antigravity_icon_data_url = icon;
        }
        Some(session)
    }

    /// Clears the session in front and leaves the others.
    pub fn dismiss(&self) -> Option<BuildSession> {
        let was_claude = self.inner.lock().ok().is_some_and(|mut g| {
            let front = g.front.clone().unwrap_or_default();
            g.claude.remove(&front).is_some()
        });
        if was_claude {
            self.emit_updates(None);
        } else {
            let _ = self.reset_state();
        }
        self.get_status()
    }

    /// Shows the next session that runs, for when several do.
    pub fn show_next(&self) {
        if let Ok(mut g) = self.inner.lock() {
            pin_next(&mut g);
        }
        self.emit_updates(None);
    }

    fn apply_claude_hook(&self, event: &Value) {
        let now = now_ms();
        let alert = {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            if claude_code::apply(&mut g.claude, event, now) {
                g.pinned = None;
                event["session_id"]
                    .as_str()
                    .and_then(|id| g.claude.get(id))
                    .and_then(|s| finished_alert(&s.build, now))
            } else {
                None
            }
        };
        if alert.is_some() {
            self.emit_updates(alert);
        } else {
            self.emit_if_changed();
        }
    }

    /// Hook events come often and time alone can change what is in front, so only real changes go out.
    fn emit_if_changed(&self) {
        let now = self.get_status();
        if self.inner.lock().is_ok_and(|g| g.last_sent != now) {
            self.emit_updates(None);
        }
    }

    fn reset_state(&self) -> Option<BuildSession> {
        let (session, alert) = {
            let Ok(mut g) = self.inner.lock() else {
                return None;
            };
            g.explicit_session = None;
            g.explicit_updated_at_ms = 0;
            g.task_session = None;
            g.last_notified_completion_key.clear();
            self.mirror_to_file(&make_idle_session(BuildSessionSource::Http));
            recompute_effective_locked(&mut g, false)
        };
        self.emit_updates(alert);
        session
    }

    fn mirror_to_file(&self, session: &BuildSession) {
        if let Ok(json) = serde_json::to_string_pretty(session) {
            let _ = atomic_write_json(&self.status_file_path, &json);
        }
    }

    fn emit_updates(&self, alert: Option<AlertPayload>) {
        if self.is_quitting.load(Ordering::Relaxed) {
            return;
        }
        let icon = self.icon_resolver.get_cached_app_icon("antigravity");
        if icon.is_none() {
            self.icon_resolver.request_app_icon("antigravity");
        }
        let session = self.get_status();
        if let Ok(mut g) = self.inner.lock() {
            g.last_sent = session.clone();
        }
        let _ = self.app.emit("build:updated", &session);
        if let Some(mut a) = alert {
            if let AlertPayload::Build {
                ref mut antigravity_icon_data_url,
                agent: BuildAgent::Antigravity,
                ..
            } = a
            {
                if antigravity_icon_data_url.is_none() {
                    *antigravity_icon_data_url = icon;
                }
            }
            let _ = self.app.emit("island:alert", &a);
        }
    }

    fn apply_plan(&self, payload: &Value, source: BuildSessionSource) -> Option<BuildSession> {
        let now = now_ms();
        let session_title = non_empty_str(payload.get("sessionTitle"))
            .unwrap_or_else(|| "Antigravity Session".to_string());
        let tasks = normalize_task_array(payload.get("tasks"));
        let live_activity = non_empty_str(payload.get("liveActivity"));
        let all_done = !tasks.is_empty() && tasks.iter().all(|t| t.status == TaskItemStatus::Done);
        let has_error = tasks.iter().any(|t| t.status == TaskItemStatus::Error);
        let state = if has_error {
            BuildSessionState::Error
        } else if all_done {
            BuildSessionState::Done
        } else {
            BuildSessionState::Running
        };

        let session = BuildSession {
            active: true,
            session_title,
            tasks,
            live_activity,
            state,
            started_at: now,
            finished_at: if state != BuildSessionState::Running {
                Some(now)
            } else {
                None
            },
            summary: None,
            source,
            antigravity_icon_data_url: None,
            agent: BuildAgent::Antigravity,
            waiting: false,
            others: 0,
        };

        let (eff, alert) = {
            let Ok(mut g) = self.inner.lock() else {
                return None;
            };
            self.mirror_to_file(&session);
            g.explicit_session = Some(session);
            g.explicit_updated_at_ms = now;
            recompute_effective_locked(&mut g, state != BuildSessionState::Running)
        };
        self.emit_updates(alert);
        eff
    }

    fn apply_step(&self, payload: &Value, source: BuildSessionSource) -> Option<BuildSession> {
        let now = now_ms();
        let (eff, alert) = {
            let Ok(mut g) = self.inner.lock() else {
                return None;
            };
            let mut base = g.explicit_session.clone().unwrap_or_else(|| BuildSession {
                active: true,
                session_title: non_empty_str(payload.get("sessionTitle"))
                    .unwrap_or_else(|| "Antigravity Session".to_string()),
                tasks: Vec::new(),
                live_activity: None,
                state: BuildSessionState::Running,
                started_at: now,
                finished_at: None,
                summary: None,
                source,
                antigravity_icon_data_url: None,
                agent: BuildAgent::Antigravity,
                waiting: false,
                others: 0,
            });

            let status = normalize_task_status(payload.get("status").and_then(|v| v.as_str()));
            let target_id = non_empty_str(payload.get("id"));
            let target_index = payload
                .get("index")
                .and_then(|v| v.as_f64())
                .filter(|n| n.is_finite() && *n >= 0.0)
                .map(|n| n.floor() as usize);

            let mut updated = false;
            if let Some(ref tid) = target_id {
                if let Some(task) = base.tasks.iter_mut().find(|t| &t.id == tid) {
                    task.status = status;
                    updated = true;
                }
            }
            if !updated {
                if let Some(idx) = target_index {
                    if let Some(task) = base.tasks.get_mut(idx) {
                        task.status = status;
                    }
                }
            }

            if let Some(raw_act) = payload.get("liveActivity").and_then(|v| v.as_str()) {
                let trimmed = raw_act.trim();
                base.live_activity = if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.to_string())
                };
            }

            let all_done = !base.tasks.is_empty()
                && base.tasks.iter().all(|t| t.status == TaskItemStatus::Done);
            let prev_state = base.state;

            if status == TaskItemStatus::Error {
                base.state = BuildSessionState::Error;
                base.finished_at = Some(now);
            } else if all_done {
                base.state = BuildSessionState::Done;
                base.finished_at = Some(now);
                if base.summary.is_none() {
                    let n = base.tasks.len();
                    base.summary = Some(format!(
                        "{n} {} completed",
                        if n == 1 { "task" } else { "tasks" }
                    ));
                }
            } else {
                base.state = BuildSessionState::Running;
                base.finished_at = None;
            }

            base.active = true;
            base.source = source;

            self.mirror_to_file(&base);
            let became_finished = prev_state == BuildSessionState::Running
                && matches!(base.state, BuildSessionState::Done | BuildSessionState::Error);
            g.explicit_session = Some(base);
            g.explicit_updated_at_ms = now;
            recompute_effective_locked(&mut g, became_finished)
        };
        self.emit_updates(alert);
        eff
    }

    fn apply_activity(&self, payload: &Value, source: BuildSessionSource) -> Option<BuildSession> {
        let now = now_ms();
        let activity = payload
            .get("liveActivity")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .unwrap_or("");

        let (eff, alert) = {
            let Ok(mut g) = self.inner.lock() else {
                return None;
            };
            let mut base = g.explicit_session.clone().unwrap_or_else(|| BuildSession {
                active: true,
                session_title: "Antigravity Session".to_string(),
                tasks: Vec::new(),
                live_activity: None,
                state: BuildSessionState::Running,
                started_at: now,
                finished_at: None,
                summary: None,
                source,
                antigravity_icon_data_url: None,
                agent: BuildAgent::Antigravity,
                waiting: false,
                others: 0,
            });
            base.active = true;
            base.live_activity = if activity.is_empty() {
                None
            } else {
                Some(activity.to_string())
            };
            base.source = source;

            self.mirror_to_file(&base);
            g.explicit_session = Some(base);
            g.explicit_updated_at_ms = now;
            recompute_effective_locked(&mut g, false)
        };
        self.emit_updates(alert);
        eff
    }

    fn apply_complete(&self, payload: &Value, source: BuildSessionSource) -> Option<BuildSession> {
        let now = now_ms();
        let final_state = match payload.get("state").and_then(|v| v.as_str()) {
            Some("error") => BuildSessionState::Error,
            _ => BuildSessionState::Done,
        };
        let incoming_title = non_empty_str(payload.get("sessionTitle"));
        let summary = non_empty_str(payload.get("summary"));

        let (eff, alert) = {
            let Ok(mut g) = self.inner.lock() else {
                return None;
            };
            let existing = g.explicit_session.clone();
            let is_standalone = match (&existing, &incoming_title) {
                (None, _) => true,
                (Some(ex), Some(t)) => t != &ex.session_title && ex.state != BuildSessionState::Running,
                _ => false,
            };

            let next = if is_standalone {
                BuildSession {
                    active: true,
                    session_title: incoming_title.unwrap_or_else(|| "Task Complete".to_string()),
                    tasks: Vec::new(),
                    live_activity: summary.clone(),
                    state: final_state,
                    started_at: now,
                    finished_at: Some(now),
                    summary,
                    source,
                    antigravity_icon_data_url: None,
                    agent: BuildAgent::Antigravity,
                    waiting: false,
                    others: 0,
                }
            } else {
                let mut ex = existing.unwrap();
                ex.active = true;
                if let Some(t) = incoming_title {
                    ex.session_title = t;
                }
                if final_state == BuildSessionState::Done {
                    for task in &mut ex.tasks {
                        task.status = TaskItemStatus::Done;
                    }
                }
                ex.state = final_state;
                ex.finished_at = Some(now);
                if let Some(s) = summary {
                    ex.summary = Some(s);
                }
                ex.source = source;
                ex
            };

            self.mirror_to_file(&next);
            g.explicit_session = Some(next);
            g.explicit_updated_at_ms = now;
            recompute_effective_locked(&mut g, true)
        };
        self.emit_updates(alert);
        eff
    }

    fn apply_legacy_post(&self, payload: &Value, source: BuildSessionSource) -> Option<BuildSession> {
        let now = now_ms();
        let (eff, alert) = {
            let Ok(mut g) = self.inner.lock() else {
                return None;
            };
            let normalized = normalize_build_session(payload, source, g.explicit_session.as_ref());
            let finished = normalized.as_ref().is_some_and(|s| {
                matches!(s.state, BuildSessionState::Done | BuildSessionState::Error)
            });
            if let Some(ref s) = normalized {
                self.mirror_to_file(s);
                g.explicit_session = Some(s.clone());
                g.explicit_updated_at_ms = now;
            } else {
                self.mirror_to_file(&make_idle_session(source));
                g.explicit_session = None;
                g.explicit_updated_at_ms = 0;
            }
            recompute_effective_locked(&mut g, finished)
        };
        self.emit_updates(alert);
        eff
    }

    fn scan_recent_task_md(&self) {
        if self.is_quitting.load(Ordering::Relaxed) || !self.brain_dir.is_dir() {
            return;
        }
        let Ok(entries) = fs::read_dir(&self.brain_dir) else {
            return;
        };

        let mut latest_file: Option<PathBuf> = None;
        let mut latest_mtime: i64 = 0;

        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let candidate = path.join("task.md");
            if !candidate.is_file() {
                continue;
            }
            let Ok(meta) = fs::metadata(&candidate) else {
                continue;
            };
            let Ok(modified) = meta.modified() else {
                continue;
            };
            let mtime_ms = modified
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            if mtime_ms >= self.app_started_at && mtime_ms > latest_mtime {
                latest_mtime = mtime_ms;
                latest_file = Some(candidate);
            }
        }

        let Some(latest_path) = latest_file else {
            return;
        };

        let should_skip = self.inner.lock().ok().is_some_and(|g| {
            g.active_task_file.as_ref().is_some_and(|af| {
                af.path == latest_path && (latest_mtime - af.mtime_ms).abs() < 1
            })
        });
        if should_skip {
            return;
        }

        let Ok(content) = fs::read_to_string(&latest_path) else {
            return;
        };

        let out = {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            let Some(parsed) = parse_task_markdown(
                &content,
                &latest_path,
                g.active_task_file.as_ref(),
                g.task_session.as_ref(),
            ) else {
                return;
            };
            g.active_task_file = Some(ActiveTaskFile {
                path: latest_path,
                started_at: parsed.started_at,
                mtime_ms: latest_mtime,
            });
            g.task_session = Some(parsed);
            recompute_effective_locked(&mut g, false)
        };
        self.emit_updates(out.1);
    }
}

fn recompute_effective_locked(
    g: &mut BuildInner,
    force_notify_completion: bool,
) -> (Option<BuildSession>, Option<AlertPayload>) {
    let prev = g.effective_session.clone();
    let now = now_ms();
    let explicit_has_priority = g
        .explicit_session
        .as_ref()
        .is_some_and(|s| s.active && now - g.explicit_updated_at_ms <= MCP_PRIORITY_WINDOW_MS);

    let next = if explicit_has_priority {
        g.explicit_session.clone()
    } else {
        g.task_session.clone()
    };

    g.effective_session = next.clone();

    let transitioned_to_final = prev.as_ref().is_some_and(|p| p.state == BuildSessionState::Running)
        && next.as_ref().is_some_and(|n| {
            matches!(n.state, BuildSessionState::Done | BuildSessionState::Error)
        });

    let mut alert = None;
    if let Some(ref n) = next {
        if matches!(n.state, BuildSessionState::Done | BuildSessionState::Error)
            && (transitioned_to_final || force_notify_completion)
        {
            let state_str = if n.state == BuildSessionState::Done {
                "done"
            } else {
                "error"
            };
            let key = format!(
                "{}|{}|{}|{}",
                n.session_title,
                state_str,
                n.finished_at.unwrap_or(0),
                n.summary.as_deref().unwrap_or("")
            );
            if key != g.last_notified_completion_key {
                g.last_notified_completion_key = key;
                alert = finished_alert(n, now);
                g.pinned = None;
            }
        }
    }

    (next, alert)
}

fn finished_alert(session: &BuildSession, now: i64) -> Option<AlertPayload> {
    let title = match session.state {
        BuildSessionState::Done => "Task Finished",
        BuildSessionState::Error => "Task Failed",
        _ => return None,
    };
    Some(AlertPayload::Build {
        id: format!("build:{now}"),
        title: title.to_string(),
        session_title: session.session_title.clone(),
        summary: session.summary.clone(),
        state: session.state,
        timestamp: now,
        antigravity_icon_data_url: None,
        agent: session.agent,
    })
}

/// Everything that has something to show, with its key.
fn all_sessions(g: &BuildInner) -> Vec<(&str, &BuildSession)> {
    let claude = g.claude.iter().map(|(id, s)| (id.as_str(), &s.build));
    g.effective_session
        .iter()
        .map(|s| (ANTIGRAVITY_KEY, s))
        .chain(claude)
        .filter(|(_, s)| s.state != BuildSessionState::Idle)
        .collect()
}

/// One session is in front and stays there while it runs. Only the user's choice, a question or
/// a finish changes that, so sessions that run side by side do not take turns on their own.
fn pick_front(g: &mut BuildInner, now: i64) -> Option<BuildSession> {
    claude_code::prune(&mut g.claude, now);
    let all = all_sessions(g);
    let running = |s: &BuildSession| s.state == BuildSessionState::Running;
    let picked = all
        .iter()
        .max_by_key(|(key, s)| {
            let just_finished = s.finished_at.is_some_and(|t| now - t < FINISHED_HOLD_MS);
            let tier = if running(s) && g.pinned.as_deref() == Some(key) {
                3
            } else if s.waiting || just_finished {
                2
            } else {
                i32::from(running(s))
            };
            (tier, g.front.as_deref() == Some(key), s.finished_at.unwrap_or(s.started_at))
        })
        .map(|(key, s)| {
            let others = all.iter().filter(|(k, o)| k != key && running(o)).count();
            (key.to_string(), BuildSession { others, ..(*s).clone() })
        });
    let (key, session) = picked.unzip();
    g.front = key;
    session
}

fn pin_next(g: &mut BuildInner) {
    let mut running: Vec<(i64, &str)> = all_sessions(g)
        .into_iter()
        .filter(|(_, s)| s.state == BuildSessionState::Running)
        .map(|(key, s)| (s.started_at, key))
        .collect();
    running.sort_unstable();
    let current = running.iter().position(|(_, key)| g.front.as_deref() == Some(key));
    let next = running.get(current.map_or(0, |i| (i + 1) % running.len()));
    g.pinned = next.map(|(_, key)| key.to_string());
}

fn resolve_source(headers: &HeaderMap, payload: &Value) -> BuildSessionSource {
    let hdr = headers
        .get("x-island-source")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let body_src = payload
        .get("source")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if hdr == "mcp" || body_src == "mcp" {
        BuildSessionSource::Mcp
    } else {
        BuildSessionSource::Http
    }
}

async fn handle_get_status(State(server): State<Arc<BuildServer>>) -> impl IntoResponse {
    let status = server.get_status();
    (StatusCode::OK, Json(json!({ "ok": true, "status": status })))
}

async fn handle_reset(State(server): State<Arc<BuildServer>>) -> impl IntoResponse {
    let _ = server.reset_state();
    (
        StatusCode::OK,
        Json(json!({ "ok": true, "status": make_idle_session(BuildSessionSource::Http) })),
    )
}

/// Answers with an empty body: Claude Code would read anything else as an instruction.
async fn handle_claude_hook(
    State(server): State<Arc<BuildServer>>,
    Json(event): Json<Value>,
) -> StatusCode {
    server.apply_claude_hook(&event);
    StatusCode::OK
}

async fn handle_plan(
    State(server): State<Arc<BuildServer>>,
    headers: HeaderMap,
    Json(payload): Json<Value>,
) -> impl IntoResponse {
    let source = resolve_source(&headers, &payload);
    let status = server.apply_plan(&payload, source);
    (StatusCode::OK, Json(json!({ "ok": true, "status": status })))
}

async fn handle_step(
    State(server): State<Arc<BuildServer>>,
    headers: HeaderMap,
    Json(payload): Json<Value>,
) -> impl IntoResponse {
    let source = resolve_source(&headers, &payload);
    let status = server.apply_step(&payload, source);
    (StatusCode::OK, Json(json!({ "ok": true, "status": status })))
}

async fn handle_activity(
    State(server): State<Arc<BuildServer>>,
    headers: HeaderMap,
    Json(payload): Json<Value>,
) -> impl IntoResponse {
    let source = resolve_source(&headers, &payload);
    let status = server.apply_activity(&payload, source);
    (StatusCode::OK, Json(json!({ "ok": true, "status": status })))
}

async fn handle_complete(
    State(server): State<Arc<BuildServer>>,
    headers: HeaderMap,
    Json(payload): Json<Value>,
) -> impl IntoResponse {
    let source = resolve_source(&headers, &payload);
    let status = server.apply_complete(&payload, source);
    (StatusCode::OK, Json(json!({ "ok": true, "status": status })))
}

async fn handle_legacy_post(
    State(server): State<Arc<BuildServer>>,
    headers: HeaderMap,
    Json(payload): Json<Value>,
) -> impl IntoResponse {
    let source = resolve_source(&headers, &payload);
    let status = server.apply_legacy_post(&payload, source);
    (StatusCode::OK, Json(json!({ "ok": true, "status": status })))
}

fn non_empty_str(val: Option<&Value>) -> Option<String> {
    let s = val?.as_str()?.trim();
    if s.is_empty() {
        None
    } else {
        Some(s.to_string())
    }
}

fn normalize_task_status(raw: Option<&str>) -> TaskItemStatus {
    match raw {
        Some("done") => TaskItemStatus::Done,
        Some("in_progress") => TaskItemStatus::InProgress,
        Some("error") => TaskItemStatus::Error,
        _ => TaskItemStatus::Pending,
    }
}

fn normalize_task_array(raw: Option<&Value>) -> Vec<BuildTaskItem> {
    let Some(arr) = raw.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (idx, entry) in arr.iter().enumerate() {
        let Some(obj) = entry.as_object() else {
            continue;
        };
        let Some(label) = non_empty_str(obj.get("label")) else {
            continue;
        };
        let id = non_empty_str(obj.get("id")).unwrap_or_else(|| format!("task-{}", idx + 1));
        let status = normalize_task_status(obj.get("status").and_then(|v| v.as_str()));
        out.push(BuildTaskItem { id, label, status });
    }
    out
}

fn normalize_build_session(
    raw: &Value,
    default_source: BuildSessionSource,
    previous: Option<&BuildSession>,
) -> Option<BuildSession> {
    let obj = raw.as_object()?;
    let active = obj.get("active").and_then(|v| v.as_bool()).unwrap_or(true);
    if !active {
        return None;
    }
    let state = match obj.get("state").and_then(|v| v.as_str()) {
        Some("done") => BuildSessionState::Done,
        Some("error") => BuildSessionState::Error,
        Some("idle") => return None,
        _ => BuildSessionState::Running,
    };
    let session_title = non_empty_str(obj.get("sessionTitle"))
        .or_else(|| non_empty_str(obj.get("title")))
        .unwrap_or_else(|| "Antigravity Session".to_string());
    let tasks = normalize_task_array(obj.get("tasks"));
    let live_activity = non_empty_str(obj.get("liveActivity"))
        .or_else(|| non_empty_str(obj.get("description")));
    let summary = non_empty_str(obj.get("summary"));
    let source = match obj.get("source").and_then(|v| v.as_str()) {
        Some("mcp") => BuildSessionSource::Mcp,
        Some("http") => BuildSessionSource::Http,
        Some("task_md") => BuildSessionSource::TaskMd,
        _ => default_source,
    };
    let now = now_ms();
    let started_at = obj
        .get("startedAt")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite() && *n > 0.0)
        .map(|n| n as i64)
        .or_else(|| {
            previous
                .filter(|p| p.state == BuildSessionState::Running)
                .map(|p| p.started_at)
        })
        .unwrap_or(now);
    let finished_at = if state == BuildSessionState::Running {
        None
    } else {
        obj.get("finishedAt")
            .and_then(|v| v.as_f64())
            .filter(|n| n.is_finite())
            .map(|n| n as i64)
            .or_else(|| previous.and_then(|p| p.finished_at))
            .or(Some(now))
    };

    Some(BuildSession {
        active: true,
        session_title,
        tasks,
        live_activity,
        state,
        started_at,
        finished_at,
        summary,
        source,
        antigravity_icon_data_url: None,
        agent: BuildAgent::Antigravity,
        waiting: false,
        others: 0,
    })
}

fn strip_md_inline(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find("<!--") {
        out.push_str(&rest[..start]);
        if let Some(end) = rest[start + 4..].find("-->") {
            rest = &rest[start + 4 + end + 3..];
        } else {
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out.chars()
        .filter(|c| !matches!(c, '`' | '*' | '_'))
        .collect::<String>()
        .trim()
        .to_string()
}

fn parse_task_markdown(
    markdown: &str,
    file_path: &Path,
    active_task_file: Option<&ActiveTaskFile>,
    previous_session: Option<&BuildSession>,
) -> Option<BuildSession> {
    let mut heading = "Antigravity Task".to_string();
    for line in markdown.lines() {
        let trimmed = line.trim_start();
        if let Some(rest) = trimmed
            .strip_prefix("### ")
            .or_else(|| trimmed.strip_prefix("## "))
            .or_else(|| trimmed.strip_prefix("# "))
        {
            let clean = strip_md_inline(rest);
            if !clean.is_empty() {
                heading = clean;
                break;
            }
        }
    }

    let mut tasks = Vec::new();
    for line in markdown.lines() {
        let trimmed = line.trim_start();
        let after_bullet = trimmed
            .strip_prefix("- [")
            .or_else(|| trimmed.strip_prefix("* ["));
        let Some(rest) = after_bullet else {
            continue;
        };
        let bytes = rest.as_bytes();
        if bytes.len() < 3 || bytes[1] != b']' || bytes[2] != b' ' {
            continue;
        }
        let status = match bytes[0] {
            b'x' | b'X' => TaskItemStatus::Done,
            b'/' => TaskItemStatus::InProgress,
            b' ' => TaskItemStatus::Pending,
            _ => continue,
        };
        let clean = strip_md_inline(&rest[3..]);
        if clean.is_empty() {
            continue;
        }
        tasks.push(BuildTaskItem {
            id: format!("md-{}", tasks.len() + 1),
            label: clean,
            status,
        });
    }

    if tasks.is_empty() {
        return None;
    }

    let completed = tasks
        .iter()
        .filter(|t| t.status == TaskItemStatus::Done)
        .count();
    let is_done = completed == tasks.len();
    let state = if is_done {
        BuildSessionState::Done
    } else {
        BuildSessionState::Running
    };
    let live_activity = if is_done {
        format!("{completed}/{} tasks completed", tasks.len())
    } else {
        tasks
            .iter()
            .find(|t| t.status == TaskItemStatus::InProgress)
            .or_else(|| tasks.iter().find(|t| t.status == TaskItemStatus::Pending))
            .unwrap_or(&tasks[0])
            .label
            .clone()
    };

    let now = now_ms();
    let same_file = active_task_file.is_some_and(|af| af.path == file_path);
    let started_at = if same_file
        && (previous_session.is_some_and(|p| p.state == BuildSessionState::Running) || is_done)
    {
        active_task_file.map(|af| af.started_at).unwrap_or(now)
    } else {
        now
    };

    let finished_at = if is_done {
        previous_session.and_then(|p| p.finished_at).or(Some(now))
    } else {
        None
    };
    let summary = if is_done {
        let n = tasks.len();
        Some(format!(
            "{n} {} completed",
            if n == 1 { "task" } else { "tasks" }
        ))
    } else {
        None
    };

    Some(BuildSession {
        active: true,
        session_title: heading,
        tasks,
        live_activity: Some(live_activity),
        state,
        started_at,
        finished_at,
        summary,
        source: BuildSessionSource::TaskMd,
        antigravity_icon_data_url: None,
        agent: BuildAgent::Antigravity,
        waiting: false,
        others: 0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn front(g: &mut BuildInner, now: i64) -> (String, usize) {
        let others = pick_front(g, now).map_or(0, |s| s.others);
        (g.front.clone().unwrap_or_default(), others)
    }

    fn hook(g: &mut BuildInner, id: &str, name: &str, now: i64) {
        let event = json!({ "session_id": id, "hook_event_name": name, "tool_name": "Bash" });
        if claude_code::apply(&mut g.claude, &event, now) {
            g.pinned = None;
        }
    }

    #[test]
    fn sessions_side_by_side_do_not_push_each_other_away() {
        let antigravity = normalize_build_session(
            &json!({ "sessionTitle": "AG", "startedAt": 1 }),
            BuildSessionSource::Mcp,
            None,
        );
        let mut g = BuildInner {
            explicit_session: None,
            explicit_updated_at_ms: 0,
            task_session: None,
            active_task_file: None,
            effective_session: antigravity,
            last_notified_completion_key: String::new(),
            claude: ClaudeSessions::new(),
            front: None,
            pinned: None,
            last_sent: None,
        };
        let is = |key: &str, others: usize| (key.to_string(), others);
        assert_eq!(front(&mut g, 5), is(ANTIGRAVITY_KEY, 0));
        hook(&mut g, "a", "PreToolUse", 10);
        hook(&mut g, "b", "PreToolUse", 20);
        assert_eq!(front(&mut g, 20), is(ANTIGRAVITY_KEY, 2), "stays while it runs");
        for want in ["a", "b", ANTIGRAVITY_KEY, "a"] {
            pin_next(&mut g);
            assert_eq!(front(&mut g, 21), is(want, 2));
        }
        hook(&mut g, "b", "PermissionRequest", 30);
        assert_eq!(front(&mut g, 30), is("b", 2), "a question comes to the front");
        hook(&mut g, "b", "PostToolUse", 31);
        assert_eq!(front(&mut g, 31), is("b", 2), "and stays after the answer");
        hook(&mut g, "a", "Stop", 40);
        assert_eq!(front(&mut g, 41), is("a", 2), "so does a finish, for a moment");
        assert_eq!(front(&mut g, 40 + FINISHED_HOLD_MS).0, "b", "then the newest one that runs");
        g.effective_session = None;
        hook(&mut g, "b", "SessionEnd", 50);
        assert_eq!(front(&mut g, 60 + FINISHED_HOLD_MS), is("a", 0));
    }
}
