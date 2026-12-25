//! Turns Claude Code's hook events into Build sessions, and adds those hooks to its settings.
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use serde_json::{json, Map, Value};

use crate::paths::{atomic_write_json, user_home_dir};
use crate::types::{
    BuildAgent, BuildSession, BuildSessionSource, BuildSessionState, BuildTaskItem, TaskItemStatus,
};

pub const HOOK_PATH: &str = "/claude/hook";
const HOOK_URL: &str = "http://127.0.0.1:48921/claude/hook";
const HOOK_EVENTS: [&str; 9] = [
    "UserPromptSubmit",
    "PreToolUse",
    "PostToolUse",
    "PermissionRequest",
    "TaskCreated",
    "Stop",
    "StopFailure",
    "Interrupt",
    "SessionEnd",
];
/// Longer than the longest foreground command (10 minutes), so only a killed session goes this quiet.
const STALE_MS: i64 = 15 * 60_000;
const THINKING: &str = "Thinking...";

pub struct ClaudeSession {
    pub build: BuildSession,
    prompt_id: String,
    used_tool: bool,
    updated_at: i64,
}

pub type ClaudeSessions = HashMap<String, ClaudeSession>;

pub fn prune(sessions: &mut ClaudeSessions, now: i64) {
    sessions.retain(|_, s| now - s.updated_at <= STALE_MS);
}

/// Applies one hook event. True when it needs the user: a finished turn, a failed one or a question.
pub fn apply(sessions: &mut ClaudeSessions, event: &Value, now: i64) -> bool {
    let id = text(event, "session_id");
    let name = text(event, "hook_event_name");
    if id.is_empty() {
        return false;
    }
    if name == "SessionEnd" {
        // A finished one stays, so the "Task Finished" banner still opens something.
        if sessions.get(id).is_some_and(|s| s.build.finished_at.is_none()) {
            sessions.remove(id);
        }
        return false;
    }
    let from_subagent = !text(event, "agent_id").is_empty();
    // Seen for the first time in the middle of a turn when WindAI started later than Claude.
    let starts = !from_subagent && matches!(name, "UserPromptSubmit" | "PreToolUse");
    if starts && !sessions.contains_key(id) {
        sessions.insert(id.to_string(), new_session(event, now));
    }
    let Some(s) = sessions.get_mut(id) else {
        return false;
    };
    s.updated_at = now;
    if starts && s.build.state != BuildSessionState::Running {
        s.used_tool = false;
        s.build.state = BuildSessionState::Running;
        s.build.started_at = now;
        s.build.finished_at = None;
        s.build.summary = None;
        s.build.live_activity = Some(THINKING.to_string());
        if s.build.tasks.iter().all(|t| t.status == TaskItemStatus::Done) {
            s.build.tasks.clear();
        }
    }
    if s.build.state != BuildSessionState::Running {
        return false;
    }

    let tool = text(event, "tool_name");
    let input = &event["tool_input"];
    let was_waiting = s.build.waiting;
    let waits_for_this = || s.build.live_activity.as_deref() == Some(&waiting_text(tool, input));
    match name {
        "UserPromptSubmit" => {
            s.prompt_id = text(event, "prompt_id").to_string();
            if let Some(title) = short(text(event, "session_title")) {
                s.build.session_title = title;
            }
        }
        "PreToolUse" => {
            // Hooks run in the background, so this can land just after the question it leads to.
            if was_waiting && !waits_for_this() {
                s.build.waiting = false;
                s.build.live_activity = Some(THINKING.to_string());
            }
            if from_subagent {
                return false;
            }
            s.used_tool = true;
            update_tasks(&mut s.build.tasks, tool, input);
            if matches!(tool, "AskUserQuestion" | "ExitPlanMode") {
                s.build.waiting = true;
                s.build.live_activity = Some(waiting_text(tool, input));
            } else if !s.build.waiting {
                if let Some(activity) = describe(tool, input) {
                    s.build.live_activity = Some(activity);
                }
            }
        }
        // shortcut: nothing reports the approval itself, so an approved command keeps saying
        // "waiting" until it ends. Fix when Claude Code gets a hook for it.
        "PermissionRequest" => {
            s.build.waiting = true;
            s.build.live_activity = Some(waiting_text(tool, input));
        }
        "PostToolUse" => {
            if was_waiting && waits_for_this() {
                s.build.waiting = false;
                s.build.live_activity = Some(THINKING.to_string());
            }
        }
        "TaskCreated" if !from_subagent => {
            let (task_id, label) = (text(event, "task_id"), text(event, "task_subject"));
            if !label.is_empty() && s.build.tasks.iter().all(|t| t.id != task_id) {
                s.build.tasks.push(task(task_id, label, "pending"));
            }
        }
        "Stop" if !from_subagent => {
            let agents_left = event["background_tasks"].as_array().is_some_and(|all| {
                all.iter().any(|t| matches!(text(t, "type"), "subagent" | "workflow"))
            });
            s.build.waiting = false;
            if agents_left {
                s.build.live_activity = Some("Waiting for its agents".to_string());
            } else if s.used_tool {
                finish(s, BuildSessionState::Done, now);
                s.build.summary = Some(s.build.session_title.clone());
                return true;
            } else {
                // Only a chat reply: nothing was built, so there is nothing to announce.
                finish(s, BuildSessionState::Idle, now);
            }
        }
        "StopFailure" if !from_subagent => {
            finish(s, BuildSessionState::Error, now);
            let reason = text(event, "error").replace('_', " ");
            s.build.summary = Some(format!("{}: {reason}", s.build.session_title));
            return true;
        }
        // A new message also interrupts, and its own event may already be here.
        "Interrupt" if !from_subagent && text(event, "prompt_id") == s.prompt_id => {
            finish(s, BuildSessionState::Idle, now);
        }
        _ => {}
    }
    s.build.waiting && !was_waiting
}

fn finish(s: &mut ClaudeSession, state: BuildSessionState, now: i64) {
    s.build.state = state;
    s.build.waiting = false;
    s.build.live_activity = None;
    s.build.finished_at = Some(now);
}

fn new_session(event: &Value, now: i64) -> ClaudeSession {
    let prompt = text(event, "prompt").trim_start();
    // Prompts written by the app itself start with a tag.
    let title = Some(prompt)
        .filter(|p| !p.starts_with('<'))
        .and_then(short)
        .or_else(|| text(event, "cwd").rsplit(['\\', '/']).find_map(short))
        .unwrap_or_else(|| "Claude Code".to_string());
    ClaudeSession {
        build: BuildSession {
            active: true,
            session_title: title,
            tasks: Vec::new(),
            live_activity: None,
            state: BuildSessionState::Idle,
            started_at: now,
            finished_at: None,
            summary: None,
            source: BuildSessionSource::Http,
            antigravity_icon_data_url: None,
            agent: BuildAgent::Claude,
            waiting: false,
            others: 0,
        },
        prompt_id: text(event, "prompt_id").to_string(),
        used_tool: false,
        updated_at: now,
    }
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or("")
}

/// The first line, cut to what the island can show. None when there is nothing to show.
fn short(raw: &str) -> Option<String> {
    let line = raw.trim().lines().next()?.trim();
    (!line.is_empty()).then(|| line.chars().take(80).collect())
}

fn task(id: &str, label: &str, status: &str) -> BuildTaskItem {
    BuildTaskItem {
        id: id.to_string(),
        label: label.to_string(),
        status: match status {
            "completed" => TaskItemStatus::Done,
            "in_progress" => TaskItemStatus::InProgress,
            _ => TaskItemStatus::Pending,
        },
    }
}

/// Claude Code has three task lists: tasks (terminal), todos (older versions) and the desktop app's plan.
fn update_tasks(tasks: &mut Vec<BuildTaskItem>, tool: &str, input: &Value) {
    let whole_list = |items: &Value| -> Option<Vec<BuildTaskItem>> {
        let items = items.as_array()?.iter().enumerate();
        Some(
            items
                .filter(|(_, t)| !text(t, "content").is_empty())
                .map(|(i, t)| task(&format!("plan-{i}"), text(t, "content"), text(t, "status")))
                .collect(),
        )
    };
    match tool {
        "TodoWrite" => {
            if let Some(list) = whole_list(&input["todos"]) {
                *tasks = list;
            }
        }
        "TaskUpdate" => {
            let id = text(input, "taskId");
            if text(input, "status") == "deleted" {
                tasks.retain(|t| t.id != id);
            } else if let Some(t) = tasks.iter_mut().find(|t| t.id == id) {
                if let Some(label) = short(text(input, "subject")) {
                    t.label = label;
                }
                if let Some(status) = input["status"].as_str() {
                    t.status = task("", "", status).status;
                }
            }
        }
        "mcp__ccd_turn__update_plan" => {
            if let Some(list) = whole_list(&input["items"]) {
                *tasks = list;
                return;
            }
            let set = |tasks: &mut Vec<BuildTaskItem>, step: &Value, status| {
                let index = step.as_f64().map_or(0, |n| n as usize);
                if let Some(t) = index.checked_sub(1).and_then(|i| tasks.get_mut(i)) {
                    t.status = status;
                }
            };
            for step in input["done"].as_array().into_iter().flatten() {
                set(tasks, step, TaskItemStatus::Done);
            }
            set(tasks, &input["start"], TaskItemStatus::InProgress);
            if input["advance"] == true {
                for t in tasks.iter_mut().filter(|t| t.status == TaskItemStatus::InProgress) {
                    t.status = TaskItemStatus::Done;
                }
                if let Some(t) = tasks.iter_mut().find(|t| t.status == TaskItemStatus::Pending) {
                    t.status = TaskItemStatus::InProgress;
                }
            }
        }
        // The desktop app checks its list off here.
        "mcp__ccd_turn__wrap_up" => {
            for t in tasks {
                t.status = TaskItemStatus::Done;
            }
        }
        _ => {}
    }
}

fn waiting_text(tool: &str, input: &Value) -> String {
    match tool {
        "AskUserQuestion" => "Waiting for your answer".to_string(),
        "ExitPlanMode" => "Waiting for you to approve the plan".to_string(),
        _ => match describe(tool, input) {
            Some(activity) => format!("Waiting for your OK: {activity}"),
            None => "Waiting for your OK".to_string(),
        },
    }
}

/// What a tool call does, in a few words. None for Claude's own bookkeeping.
fn describe(tool: &str, input: &Value) -> Option<String> {
    let file = |key: &str| {
        let name = text(input, key).rsplit(['\\', '/']).next().unwrap_or("");
        if name.is_empty() { "a file".to_string() } else { name.to_string() }
    };
    Some(match tool {
        "TaskCreate" | "TaskUpdate" | "TaskList" | "TaskGet" | "TodoWrite" | "ToolSearch" => return None,
        _ if tool.starts_with("mcp__ccd_") => return None,
        "Bash" | "PowerShell" => short(text(input, "description"))
            .or_else(|| short(text(input, "command")).map(|c| format!("Running {c}")))
            .unwrap_or_else(|| "Running a command".to_string()),
        "Edit" | "Write" => format!("Editing {}", file("file_path")),
        "NotebookEdit" => format!("Editing {}", file("notebook_path")),
        "Read" => format!("Reading {}", file("file_path")),
        "Grep" | "Glob" => match short(text(input, "pattern")) {
            Some(pattern) => format!("Searching for {pattern}"),
            None => "Searching files".to_string(),
        },
        "WebSearch" => "Searching the web".to_string(),
        "WebFetch" => "Reading a web page".to_string(),
        "Agent" | "Task" => match short(text(input, "description")) {
            Some(job) => format!("Agent: {job}"),
            None => "Running an agent".to_string(),
        },
        _ => format!("Calling tool: {}", tool.rsplit("__").next().unwrap_or(tool)),
    })
}

fn settings_path() -> PathBuf {
    user_home_dir().join(".claude").join("settings.json")
}

fn hook_group(event: &str) -> Value {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    json!({ "hooks": [{
        "type": "command",
        "command": format!(r"{root}\System32\curl.exe"),
        "args": ["-s", "-m", "2", "--noproxy", "*", "-H", "Content-Type: application/json",
                 "--data-binary", "@-", HOOK_URL],
        // Runs beside Claude, so it never slows it down. The last one must arrive before Claude exits.
        "async": event != "SessionEnd",
        "timeout": 5
    }]})
}

fn is_our_hook(hook: &Value) -> bool {
    hook["args"].as_array().is_some_and(|args| args.iter().any(|a| a == HOOK_URL))
}

/// Adds or removes WindAI's hooks and leaves everything else as it is. None when a part of the
/// file is not in the expected shape: it must not be touched then.
fn with_hooks(mut root: Map<String, Value>, enabled: bool) -> Option<Map<String, Value>> {
    let mut hooks = match root.get("hooks") {
        None => Map::new(),
        Some(h) => h.as_object()?.clone(),
    };
    for groups in hooks.values_mut() {
        let groups = groups.as_array_mut()?;
        groups.retain_mut(|group| {
            let Some(list) = group["hooks"].as_array_mut() else {
                return true;
            };
            let before = list.len();
            list.retain(|h| !is_our_hook(h));
            before == list.len() || !list.is_empty()
        });
    }
    if enabled {
        for event in HOOK_EVENTS {
            let groups = hooks.entry(event).or_insert_with(|| json!([]));
            groups.as_array_mut()?.push(hook_group(event));
        }
    } else {
        hooks.retain(|event, groups| groups != &json!([]) || !HOOK_EVENTS.contains(&event.as_str()));
    }
    if hooks.is_empty() {
        root.shift_remove("hooks");
    } else {
        root.insert("hooks".to_string(), Value::Object(hooks));
    }
    Some(root)
}

pub fn is_connected() -> bool {
    let Some(root) = fs::read_to_string(settings_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
    else {
        return false;
    };
    HOOK_EVENTS.iter().all(|event| {
        root["hooks"][event].as_array().is_some_and(|groups| {
            groups
                .iter()
                .any(|g| g["hooks"].as_array().is_some_and(|list| list.iter().any(is_our_hook)))
        })
    })
}

/// False when the settings could not be read or written. They are unchanged then.
pub fn set_connected(enabled: bool) -> bool {
    let path = settings_path();
    let root = match fs::read_to_string(&path) {
        Ok(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(Value::Object(root)) => {
                // Connecting again must not replace the backup from before WindAI.
                if !raw.contains(HOOK_URL)
                    && fs::write(path.with_extension("json.windai.bak"), &raw).is_err()
                {
                    return false;
                }
                root
            }
            _ => return false,
        },
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            if !enabled {
                return true;
            }
            Map::new()
        }
        Err(_) => return false,
    };
    with_hooks(root, enabled)
        .and_then(|root| serde_json::to_string_pretty(&root).ok())
        .is_some_and(|raw| atomic_write_json(&path, &raw).is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn send(all: &mut ClaudeSessions, name: &str, extra: Value, now: i64) -> bool {
        let mut event = json!({ "session_id": "a", "prompt_id": "p1", "hook_event_name": name });
        for (k, v) in extra.as_object().unwrap() {
            event[k] = v.clone();
        }
        apply(all, &event, now)
    }

    fn tool(all: &mut ClaudeSessions, name: &str, tool: &str, input: Value, now: i64) -> bool {
        send(all, name, json!({ "tool_name": tool, "tool_input": input }), now)
    }

    fn marks(all: &ClaudeSessions) -> String {
        all["a"].build.tasks.iter().map(|t| match t.status {
            TaskItemStatus::Done => 'x',
            TaskItemStatus::InProgress => '/',
            _ => '.',
        }).collect()
    }

    fn live(all: &ClaudeSessions) -> &str {
        all["a"].build.live_activity.as_deref().unwrap_or("")
    }

    #[test]
    fn a_terminal_turn_shows_tasks_step_and_finish() {
        let mut all = ClaudeSessions::new();
        send(&mut all, "UserPromptSubmit", json!({ "prompt": "Fix the clock\nplease", "cwd": r"C:\x" }), 1);
        assert_eq!((all["a"].build.session_title.as_str(), live(&all)), ("Fix the clock", THINKING));
        for (id, label) in [("1", "Alpha"), ("2", "Beta"), ("3", "Gone")] {
            send(&mut all, "TaskCreated", json!({ "task_id": id, "task_subject": label }), 2);
        }
        tool(&mut all, "PreToolUse", "TaskUpdate", json!({ "taskId": "1", "status": "completed" }), 3);
        tool(&mut all, "PreToolUse", "TaskUpdate", json!({ "taskId": "2", "status": "in_progress" }), 3);
        tool(&mut all, "PreToolUse", "TaskUpdate", json!({ "taskId": "3", "status": "deleted" }), 3);
        assert_eq!((marks(&all).as_str(), live(&all)), ("x/", THINKING));
        tool(&mut all, "PreToolUse", "Edit", json!({ "file_path": r"C:\x\clock.rs" }), 4);
        assert_eq!(live(&all), "Editing clock.rs");
        assert!(send(&mut all, "Stop", json!({ "background_tasks": [{ "type": "shell" }] }), 5));
        assert_eq!((all["a"].build.state, all["a"].build.finished_at), (BuildSessionState::Done, Some(5)));
        // The unfinished list is still there in the next turn.
        send(&mut all, "UserPromptSubmit", json!({ "prompt": "go on", "session_title": "Clock" }), 9);
        assert_eq!((marks(&all).as_str(), all["a"].build.started_at), ("x/", 9));
        assert_eq!(all["a"].build.session_title, "Clock");
    }

    #[test]
    fn the_desktop_plan_advances_and_wraps_up() {
        let mut all = ClaudeSessions::new();
        let plan = "mcp__ccd_turn__update_plan";
        let items: Vec<Value> = ["in_progress", "pending", "pending", "pending"]
            .iter().map(|s| json!({ "content": "Step", "status": s })).collect();
        tool(&mut all, "PreToolUse", plan, json!({ "items": items }), 1);
        assert_eq!(marks(&all), "/...");
        tool(&mut all, "PreToolUse", plan, json!({ "advance": true }), 2);
        assert_eq!(marks(&all), "x/..");
        tool(&mut all, "PreToolUse", plan, json!({ "done": [2, 99, 0], "start": 4 }), 3);
        assert_eq!(marks(&all), "xx./");
        tool(&mut all, "PreToolUse", "mcp__ccd_turn__wrap_up", json!({}), 4);
        assert_eq!(marks(&all), "xxxx");
    }

    #[test]
    fn waiting_starts_once_and_ends_with_the_tool_it_is_about() {
        let mut all = ClaudeSessions::new();
        let build = json!({ "command": "npm run build" });
        tool(&mut all, "PreToolUse", "Bash", build.clone(), 1);
        assert!(tool(&mut all, "PermissionRequest", "Bash", build.clone(), 2));
        assert_eq!(live(&all), "Waiting for your OK: Running npm run build");
        // Arriving late or from a parallel call, these do not answer the question.
        assert!(!tool(&mut all, "PreToolUse", "Bash", build.clone(), 3));
        tool(&mut all, "PostToolUse", "Read", json!({}), 3);
        assert!(all["a"].build.waiting);
        tool(&mut all, "PostToolUse", "Bash", build, 4);
        assert!(!all["a"].build.waiting);
        assert!(tool(&mut all, "PreToolUse", "AskUserQuestion", json!({}), 5));
        tool(&mut all, "PreToolUse", "Read", json!({}), 6);
        assert_eq!((all["a"].build.waiting, live(&all)), (false, "Reading a file"));
    }

    #[test]
    fn quiet_endings_show_no_banner() {
        let mut all = ClaudeSessions::new();
        send(&mut all, "UserPromptSubmit", json!({ "prompt": "hi" }), 1);
        assert!(!send(&mut all, "Stop", json!({}), 2));
        assert_eq!(all["a"].build.state, BuildSessionState::Idle);
        // An interrupt that belongs to the message before leaves the new turn alone.
        send(&mut all, "UserPromptSubmit", json!({ "prompt_id": "p2" }), 3);
        send(&mut all, "Interrupt", json!({}), 4);
        assert_eq!(all["a"].build.state, BuildSessionState::Running);
        send(&mut all, "Interrupt", json!({ "prompt_id": "p2" }), 5);
        assert_eq!(all["a"].build.state, BuildSessionState::Idle);
        // Agents still at work: the turn is not over.
        tool(&mut all, "PreToolUse", "Agent", json!({ "description": "Look around" }), 6);
        assert!(!send(&mut all, "Stop", json!({ "background_tasks": [{ "type": "subagent" }] }), 7));
        assert_eq!(all["a"].build.state, BuildSessionState::Running);
        assert!(send(&mut all, "StopFailure", json!({ "error": "rate_limit" }), 8));
        assert!(all["a"].build.summary.as_deref().unwrap().ends_with(": rate limit"));
        send(&mut all, "SessionEnd", json!({}), 9);
        assert!(all.contains_key("a"));
        prune(&mut all, 9 + STALE_MS);
        assert!(all.is_empty());
    }

    #[test]
    fn hooks_are_merged_and_taken_out_again() {
        let mine = r#"{"model":"opus","hooks":{"Stop":[{"hooks":[{"type":"command","command":"beep"}]}],"Setup":[]},"a":1}"#;
        let root: Map<String, Value> = serde_json::from_str(mine).unwrap();
        let on = with_hooks(root.clone(), true).unwrap();
        assert_eq!(on["hooks"]["Stop"].as_array().unwrap().len(), 2);
        assert_eq!(on["hooks"]["Stop"][0]["hooks"][0]["command"], "beep");
        assert_eq!(with_hooks(on.clone(), true).unwrap(), on, "connecting twice adds nothing");
        let off = with_hooks(on, false).unwrap();
        assert_eq!(serde_json::to_string(&off).unwrap(), mine, "same content in the same order");
        assert_eq!(with_hooks(with_hooks(Map::new(), true).unwrap(), false).unwrap(), Map::new());
        assert!(with_hooks(serde_json::from_str(r#"{"hooks":[]}"#).unwrap(), true).is_none());
    }
}
