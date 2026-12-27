use std::collections::HashSet;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::detect::{file_mtime_ms, read_lossy_string};

const MAX_OPEN_LANES: usize = 40;
const MAX_CLOSED_LANES: usize = 16;
const LANE_ACTIVITY_TAIL_BYTES: u64 = 16_384;
const LANE_ACTIVITY_LIMIT: usize = 6;
const BUS_MESSAGE_LIMIT: usize = 120;

/// Managed role binding from `~/.dori/roles.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DoriRoleEntry {
    pub role: String,
    pub runtime: String,
    pub raw_id: String,
    #[serde(rename = "ref")]
    pub ref_str: String,
    pub created_ms: u64,
}

/// Checkpoint entry from `state/lanes/<key>/checkpoints.jsonl`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaneCheckpoint {
    pub at: String,
    pub step: String,
    pub result: String,
    pub evidence: Vec<String>,
}

/// Report entry from `state/lanes/<key>/reports.jsonl` or inline `log`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaneReport {
    pub at: String,
    pub kind: String,
    pub state: String,
    pub text: String,
}

/// Lane metadata and recent activity matching `dori_hc.py`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DoriLaneEntry {
    pub key: String,
    pub title: String,
    pub runtime: String,
    pub raw_id: String,
    pub group: String,
    pub status: String,
    pub model: String,
    pub cwd: String,
    pub brief: String,
    pub done: String,
    pub thread: String,
    pub opened_at: String,
    pub updated_at: String,
    pub claim_evidence: String,
    pub claim_at: String,
    pub managed: bool,
    pub internal: bool,
    pub managed_by: String,
    pub ownership: String,
    pub created_ms: u64,
    pub checkpoint_count: usize,
    pub last_checkpoint: Option<LaneCheckpoint>,
    pub checkpoints: Vec<LaneCheckpoint>,
    pub last_report: Option<LaneReport>,
    pub reports: Vec<LaneReport>,
}

/// Lane summary counters matching `dori_hc.py`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DoriLaneCounts {
    pub total_lanes: usize,
    pub open_lanes: usize,
    pub closed_lanes: usize,
}

/// Unified HC session state matching `load_dori_hc_state()` in `dori_hc.py`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DoriHcState {
    pub roles: Vec<DoriRoleEntry>,
    pub roles_mtime_ms: u64,
    pub lanes: Vec<DoriLaneEntry>,
    pub counts: DoriLaneCounts,
}

/// Agent entry in `~/.dori/agents.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomAgent {
    pub id: String,
    pub name: String,
    pub transport: String,
    pub icon: String,
    pub enabled: bool,
    pub role: String,
    pub bridge_only: bool,
    pub direct_targetable: bool,
    pub aliases: Vec<String>,
    pub webhook_ready: bool,
    pub ready: bool,
    pub cooldown_sec: i64,
    pub max_hops: i64,
    pub room: String,
}

/// Room entry in `~/.dori/agents.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRoom {
    pub id: String,
    pub name: String,
    pub transport: String,
    pub channel: String,
}

/// Bus message entry in `~/.dori/state/agent-bus.jsonl`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentBusMessage {
    pub id: String,
    pub at: String,
    pub room_id: String,
    pub thread_id: String,
    pub from_agent: String,
    pub origin_agent: String,
    pub origin_name: String,
    pub via_bridge: String,
    pub mentions: Vec<Value>,
    pub transport: String,
    pub hop: i64,
    pub max_hops: i64,
    pub text: String,
}

/// Unified Agent Room state matching `load_agent_room_state()` in `dori_rooms.py`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRoomState {
    pub has_config: bool,
    pub paused: bool,
    pub max_hops: i64,
    pub cooldown_sec: i64,
    pub agents: Vec<RoomAgent>,
    pub rooms: Vec<AgentRoom>,
    pub messages: Vec<AgentBusMessage>,
}

impl Default for AgentRoomState {
    fn default() -> Self {
        Self {
            has_config: false,
            paused: false,
            max_hops: 4,
            cooldown_sec: 15,
            agents: Vec::new(),
            rooms: Vec::new(),
            messages: Vec::new(),
        }
    }
}

/// Loads live roles and lane sessions from `home_dir/.dori` matching `dori_hc.py`.
#[must_use]
pub fn load_dori_hc_state(home_dir: &Path) -> DoriHcState {
    let base = home_dir.join(".dori");
    if !base.is_dir() {
        return DoriHcState::default();
    }

    let (roles, roles_mtime_ms) = load_roles_entries(&base);
    let lanes_dir = base.join("state").join("lanes");
    let mut lane_files: Vec<(u64, String, PathBuf)> = Vec::new();
    if let Ok(entries) = fs::read_dir(&lanes_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || !name.ends_with(".json") || !entry.path().is_file() {
                continue;
            }
            let mt = file_mtime_ms(&entry.path());
            lane_files.push((mt, name, entry.path()));
        }
    }
    lane_files.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));

    let mut open_lanes = Vec::new();
    let mut closed_lanes = Vec::new();
    let mut total_open = 0usize;
    let mut total_closed = 0usize;

    for (mt, name, path) in lane_files {
        let Some((mut entry, is_closed, raw_log)) = parse_lane_file(&path, &name, mt) else {
            continue;
        };
        if is_closed {
            total_closed += 1;
            if closed_lanes.len() < MAX_CLOSED_LANES {
                populate_lane_activity(&lanes_dir, &mut entry, raw_log.as_deref());
                closed_lanes.push(entry);
            }
        } else {
            total_open += 1;
            if open_lanes.len() < MAX_OPEN_LANES {
                populate_lane_activity(&lanes_dir, &mut entry, raw_log.as_deref());
                open_lanes.push(entry);
            }
        }
    }

    let mut lanes = open_lanes;
    lanes.extend(closed_lanes);

    DoriHcState {
        roles,
        roles_mtime_ms,
        lanes,
        counts: DoriLaneCounts {
            total_lanes: total_open + total_closed,
            open_lanes: total_open,
            closed_lanes: total_closed,
        },
    }
}

/// Loads Agent Room config, state, and bus messages from `home_dir/.dori` matching `dori_rooms.py`.
#[must_use]
pub fn load_agent_room_state(home_dir: &Path) -> AgentRoomState {
    let base = home_dir.join(".dori");
    if !base.is_dir() {
        return AgentRoomState::default();
    }

    let mut out = AgentRoomState::default();
    let wh_ready_ids = load_webhook_ready_ids(&base.join("agent-webhooks.json"));
    load_agents_config(&base.join("agents.json"), &wh_ready_ids, &mut out);
    load_room_state_overrides(&base.join("state").join("agent-room-state.json"), &mut out);
    load_bus_messages(&base.join("state").join("agent-bus.jsonl"), &mut out);
    out
}

fn parse_ref(raw_ref: &str, default_rt: &str) -> (String, String) {
    let s = raw_ref.trim();
    if s.is_empty() {
        return (String::new(), String::new());
    }
    if let Some((head, tail)) = s.split_once(':') {
        if matches!(head, "hc" | "herdr" | "omo" | "tmux" | "kitty") {
            return (head.to_owned(), tail.trim().to_owned());
        }
    }
    (default_rt.to_owned(), s.to_owned())
}

fn clip_text(raw: &str, max_chars: usize) -> String {
    let collapsed: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let count = collapsed.chars().count();
    if count <= max_chars {
        return collapsed;
    }
    let keep = max_chars.saturating_sub(1);
    let prefix: String = collapsed.chars().take(keep).collect();
    format!("{}…", prefix.trim_end())
}

fn val_str(val: Option<&Value>) -> String {
    match val {
        Some(Value::String(s)) => s.trim().to_owned(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        _ => String::new(),
    }
}

fn val_u64(val: Option<&Value>) -> u64 {
    val.and_then(Value::as_u64).unwrap_or(0)
}

fn time_str(val: Option<&Value>) -> String {
    match val {
        Some(Value::String(s)) => s.trim().to_owned(),
        Some(Value::Number(n)) => {
            if let Some(u) = n.as_u64() {
                if u > 0 {
                    return u.to_string();
                }
            }
            String::new()
        }
        _ => String::new(),
    }
}

fn load_roles_entries(base: &Path) -> (Vec<DoriRoleEntry>, u64) {
    let rp = base.join("roles.json");
    if !rp.is_file() {
        return (Vec::new(), 0);
    }
    let mtime_ms = file_mtime_ms(&rp);
    let Some(raw) = read_lossy_string(&rp) else {
        return (Vec::new(), mtime_ms);
    };
    let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(&raw) else {
        return (Vec::new(), mtime_ms);
    };

    let mut roles = Vec::new();
    for (role_name, raw_val) in obj {
        if let Some(ro) = raw_val.as_object() {
            let ref_str = ["ref", "id", "address"]
                .iter()
                .find_map(|k| {
                    let s = val_str(ro.get(*k));
                    (!s.is_empty()).then_some(s)
                })
                .unwrap_or_default();
            let default_rt = {
                let rt = val_str(ro.get("runtime"));
                if rt.is_empty() {
                    "herdr".to_owned()
                } else {
                    rt
                }
            };
            let (runtime, raw_id) = parse_ref(&ref_str, &default_rt);
            if raw_id.is_empty() {
                continue;
            }
            let created_ms = val_u64(ro.get("createdMs").or_else(|| ro.get("created_ms")));
            roles.push(DoriRoleEntry {
                role: role_name.trim().to_owned(),
                runtime,
                raw_id,
                ref_str,
                created_ms,
            });
        } else {
            let ref_str = val_str(Some(&raw_val));
            let (runtime, raw_id) = parse_ref(&ref_str, "herdr");
            if raw_id.is_empty() {
                continue;
            }
            roles.push(DoriRoleEntry {
                role: role_name.trim().to_owned(),
                runtime,
                raw_id,
                ref_str,
                created_ms: 0,
            });
        }
    }
    (roles, mtime_ms)
}

fn read_jsonl_tail(path: &Path, max_bytes: u64, limit: usize) -> (Vec<Value>, usize) {
    let Ok(mut fh) = fs::File::open(path) else {
        return (Vec::new(), 0);
    };
    let Ok(meta) = fh.metadata() else {
        return (Vec::new(), 0);
    };
    let size = meta.len();
    let mut buf = Vec::new();
    if size > max_bytes {
        if fh.seek(SeekFrom::Start(size - max_bytes)).is_err() {
            return (Vec::new(), 0);
        }
        if fh.read_to_end(&mut buf).is_err() {
            return (Vec::new(), 0);
        }
        if let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            buf.drain(..=pos);
        }
    } else if fh.read_to_end(&mut buf).is_err() {
        return (Vec::new(), 0);
    }

    let text = String::from_utf8_lossy(&buf);
    let mut recs = Vec::new();
    for line in text.lines() {
        let s = line.trim();
        if !s.starts_with('{') {
            continue;
        }
        if let Ok(val @ Value::Object(_)) = serde_json::from_str::<Value>(s) {
            recs.push(val);
        }
    }
    let total = recs.len();
    let tail = if total > limit {
        recs.split_off(total - limit)
    } else {
        recs
    };
    (tail, total)
}

fn parse_lane_file(
    path: &Path,
    filename: &str,
    mtime_ms: u64,
) -> Option<(DoriLaneEntry, bool, Option<Vec<Value>>)> {
    let raw = read_lossy_string(path)?;
    let Value::Object(data) = serde_json::from_str::<Value>(&raw).ok()? else {
        return None;
    };
    let stem = filename.strip_suffix(".json").unwrap_or(filename);
    let key = {
        let k = val_str(data.get("key"));
        if k.is_empty() {
            stem.trim().to_owned()
        } else {
            k
        }
    };
    if key.is_empty() {
        return None;
    }

    let sref = data.get("sessionRef").and_then(Value::as_object);
    let mut rt = sref
        .map(|s| val_str(s.get("runtime")).to_ascii_lowercase())
        .unwrap_or_default();
    let mut raw_id = sref
        .map(|s| val_str(s.get("id")))
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let p = val_str(data.get("pane"));
            (!p.is_empty()).then_some(p)
        })
        .or_else(|| {
            let p = val_str(data.get("paneId"));
            (!p.is_empty()).then_some(p)
        })
        .unwrap_or_default();
    if raw_id.contains(':') {
        let fallback_rt = if rt.is_empty() { "hc" } else { rt.as_str() };
        let (p_rt, p_id) = parse_ref(&raw_id, fallback_rt);
        if rt.is_empty() {
            rt = p_rt;
        }
        raw_id = p_id;
    }
    if rt.is_empty() {
        rt = if raw_id.starts_with('t') || raw_id.contains('/') {
            "hc".to_owned()
        } else {
            "herdr".to_owned()
        };
    }

    let raw_status = val_str(data.get("status")).to_ascii_lowercase();
    let is_closed = raw_status == "closed" || raw_status == "done";
    let status = if raw_status.is_empty() {
        "open".to_owned()
    } else {
        raw_status
    };

    let claim = data.get("claim").and_then(Value::as_object);
    let final_rec = data.get("final").and_then(Value::as_object);
    let claim_ev_raw = claim
        .map(|c| val_str(c.get("evidence")))
        .filter(|s| !s.is_empty())
        .or_else(|| final_rec.map(|f| val_str(f.get("text"))))
        .unwrap_or_default();
    let claim_at = claim
        .map(|c| time_str(c.get("at")))
        .filter(|s| !s.is_empty())
        .or_else(|| final_rec.map(|f| time_str(f.get("at"))))
        .unwrap_or_default();
    let opened_at = {
        let a = time_str(data.get("openedAt"));
        if a.is_empty() {
            time_str(data.get("createdAt"))
        } else {
            a
        }
    };
    let updated_at = {
        let la = time_str(data.get("lastActivityAt"));
        if !la.is_empty() {
            la
        } else if !claim_at.is_empty() {
            claim_at.clone()
        } else if mtime_ms > 0 {
            mtime_ms.to_string()
        } else {
            String::new()
        }
    };

    let title_src = {
        let t = val_str(data.get("title"));
        if t.is_empty() {
            key.clone()
        } else {
            t
        }
    };
    let raw_log = data.get("log").and_then(Value::as_array).cloned();

    let entry = DoriLaneEntry {
        key,
        title: clip_text(&title_src, 120),
        runtime: rt,
        raw_id,
        group: sref.map(|s| val_str(s.get("group"))).unwrap_or_default(),
        status,
        model: val_str(data.get("model")),
        cwd: val_str(data.get("cwd")),
        brief: val_str(data.get("brief")),
        done: clip_text(&val_str(data.get("done")), 180),
        thread: val_str(data.get("thread")),
        opened_at,
        updated_at,
        claim_evidence: clip_text(&claim_ev_raw, 280),
        claim_at,
        managed: data
            .get("managed")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        internal: data
            .get("internal")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        managed_by: {
            let m = val_str(data.get("managedBy"));
            if m.is_empty() {
                val_str(data.get("managed_by"))
            } else {
                m
            }
        },
        ownership: val_str(data.get("ownership")),
        created_ms: val_u64(data.get("createdMs").or_else(|| data.get("created_ms"))),
        checkpoint_count: 0,
        last_checkpoint: None,
        checkpoints: Vec::new(),
        last_report: None,
        reports: Vec::new(),
    };

    Some((entry, is_closed, raw_log))
}

fn populate_lane_activity(
    lanes_dir: &Path,
    entry: &mut DoriLaneEntry,
    raw_log: Option<&[Value]>,
) {
    let ldir = lanes_dir.join(&entry.key);
    let (cp_recs, cp_count) = read_jsonl_tail(
        &ldir.join("checkpoints.jsonl"),
        LANE_ACTIVITY_TAIL_BYTES,
        LANE_ACTIVITY_LIMIT,
    );
    let (rp_recs, _) = read_jsonl_tail(
        &ldir.join("reports.jsonl"),
        LANE_ACTIVITY_TAIL_BYTES,
        LANE_ACTIVITY_LIMIT,
    );

    let mut checkpoints = Vec::new();
    for rec in cp_recs {
        let Some(obj) = rec.as_object() else {
            continue;
        };
        let step = clip_text(&val_str(obj.get("step")), 80);
        let res_raw = {
            let r = val_str(obj.get("result"));
            if r.is_empty() {
                val_str(obj.get("summary"))
            } else {
                r
            }
        };
        let result = clip_text(&res_raw, 220);
        let evidence = obj
            .get("evidence")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .take(4)
                    .map(|v| val_str(Some(v)))
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        if !step.is_empty() || !result.is_empty() {
            checkpoints.push(LaneCheckpoint {
                at: time_str(obj.get("at")),
                step,
                result,
                evidence,
            });
        }
    }

    let mut reports = Vec::new();
    for rec in rp_recs {
        let Some(obj) = rec.as_object() else {
            continue;
        };
        let txt_raw = {
            let t = val_str(obj.get("text"));
            if t.is_empty() {
                val_str(obj.get("message"))
            } else {
                t
            }
        };
        let text = clip_text(&txt_raw, 220);
        if !text.is_empty() {
            let kind = {
                let k = val_str(obj.get("kind"));
                if !k.is_empty() {
                    k
                } else {
                    let t = val_str(obj.get("type"));
                    if t.is_empty() {
                        "report".to_owned()
                    } else {
                        t
                    }
                }
            };
            reports.push(LaneReport {
                at: time_str(obj.get("at")),
                kind,
                state: val_str(obj.get("state")),
                text,
            });
        }
    }

    if reports.is_empty() {
        if let Some(log_items) = raw_log {
            let start = log_items.len().saturating_sub(LANE_ACTIVITY_LIMIT);
            for item in &log_items[start..] {
                let Some(obj) = item.as_object() else {
                    continue;
                };
                let text = clip_text(&val_str(obj.get("text")), 220);
                if !text.is_empty() {
                    let kind = {
                        let k = val_str(obj.get("kind"));
                        if k.is_empty() {
                            "log".to_owned()
                        } else {
                            k
                        }
                    };
                    reports.push(LaneReport {
                        at: time_str(obj.get("at")),
                        kind,
                        state: String::new(),
                        text,
                    });
                }
            }
        }
    }

    let last_cp = checkpoints.last().cloned();
    let last_rp = reports.last().cloned();
    let latest_at = [
        entry.updated_at.as_str(),
        last_cp.as_ref().map_or("", |c| c.at.as_str()),
        last_rp.as_ref().map_or("", |r| r.at.as_str()),
    ]
    .into_iter()
    .filter(|s| !s.is_empty())
    .max()
    .map(str::to_owned);
    if let Some(latest) = latest_at {
        entry.updated_at = latest;
    }

    entry.checkpoint_count = cp_count;
    entry.last_checkpoint = last_cp;
    entry.checkpoints = checkpoints;
    entry.last_report = last_rp;
    entry.reports = reports;
}

fn load_webhook_ready_ids(wh_path: &Path) -> HashSet<String> {
    let mut ids = HashSet::new();
    let Some(raw) = read_lossy_string(wh_path) else {
        return ids;
    };
    let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(&raw) else {
        return ids;
    };
    for (k, v) in obj {
        if let Some(vo) = v.as_object() {
            if !val_str(vo.get("url")).is_empty() {
                ids.insert(k.trim().to_ascii_lowercase());
            }
        }
    }
    ids
}

fn load_agents_config(cfg_path: &Path, wh_ready_ids: &HashSet<String>, out: &mut AgentRoomState) {
    let Some(raw) = read_lossy_string(cfg_path) else {
        return;
    };
    let Ok(Value::Object(cfg)) = serde_json::from_str::<Value>(&raw) else {
        return;
    };
    out.has_config = true;
    if let Some(mh) = cfg.get("maxHops").and_then(Value::as_i64) {
        if mh > 0 {
            out.max_hops = mh;
        }
    }
    if let Some(cs) = cfg.get("cooldownSec").and_then(Value::as_i64) {
        if cs >= 0 {
            out.cooldown_sec = cs;
        }
    }
    if let Some(p) = cfg.get("paused").and_then(Value::as_bool) {
        out.paused = p;
    }

    if let Some(raw_agents) = cfg.get("agents").and_then(Value::as_array) {
        for item in raw_agents {
            let Some(a) = item.as_object() else {
                continue;
            };
            let aid = {
                let id = val_str(a.get("id"));
                if id.is_empty() {
                    val_str(a.get("name"))
                } else {
                    id
                }
            };
            if aid.is_empty() {
                continue;
            }
            let name = {
                let n = val_str(a.get("name"));
                if !n.is_empty() {
                    n
                } else {
                    let dn = val_str(a.get("displayName"));
                    if dn.is_empty() {
                        aid.clone()
                    } else {
                        dn
                    }
                }
            };
            let aliases = a
                .get("aliases")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .map(|v| val_str(Some(v)))
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let has_wh = wh_ready_ids.contains(&aid.to_ascii_lowercase());
            let has_slack_uid = !val_str(a.get("slackUserId")).is_empty();
            let transport = {
                let t = val_str(a.get("transport")).to_ascii_lowercase();
                if t.is_empty() {
                    "mcp".to_owned()
                } else {
                    t
                }
            };
            out.agents.push(RoomAgent {
                id: aid,
                name,
                transport,
                icon: val_str(a.get("icon")),
                enabled: a.get("enabled").and_then(Value::as_bool).unwrap_or(true),
                role: val_str(a.get("role")).to_ascii_lowercase(),
                bridge_only: a
                    .get("bridgeOnly")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                direct_targetable: a
                    .get("directTargetable")
                    .and_then(Value::as_bool)
                    .unwrap_or(true),
                aliases,
                webhook_ready: has_wh,
                ready: has_wh || has_slack_uid,
                cooldown_sec: a
                    .get("cooldownSec")
                    .and_then(Value::as_i64)
                    .unwrap_or(out.cooldown_sec),
                max_hops: a
                    .get("maxHops")
                    .and_then(Value::as_i64)
                    .unwrap_or(out.max_hops),
                room: val_str(a.get("room")),
            });
        }
    }

    if let Some(raw_rooms) = cfg.get("rooms").and_then(Value::as_array) {
        for item in raw_rooms {
            let Some(r) = item.as_object() else {
                continue;
            };
            let rid = {
                let id = val_str(r.get("id"));
                if id.is_empty() {
                    val_str(r.get("name"))
                } else {
                    id
                }
            };
            if rid.is_empty() {
                continue;
            }
            let name = {
                let n = val_str(r.get("name"));
                if n.is_empty() {
                    rid.clone()
                } else {
                    n
                }
            };
            let transport = {
                let t = val_str(r.get("transport")).to_ascii_lowercase();
                if t.is_empty() {
                    "bus".to_owned()
                } else {
                    t
                }
            };
            out.rooms.push(AgentRoom {
                id: rid,
                name,
                transport,
                channel: val_str(r.get("channel")),
            });
        }
    }
}

fn load_room_state_overrides(state_path: &Path, out: &mut AgentRoomState) {
    let Some(raw) = read_lossy_string(state_path) else {
        return;
    };
    let Ok(Value::Object(st)) = serde_json::from_str::<Value>(&raw) else {
        return;
    };
    if let Some(p) = st.get("paused").and_then(Value::as_bool) {
        out.paused = p;
    }
    if let Some(mh) = st.get("maxHops").and_then(Value::as_i64) {
        if mh > 0 {
            out.max_hops = mh;
        }
    }
    if let Some(cs) = st.get("cooldownSec").and_then(Value::as_i64) {
        if cs >= 0 {
            out.cooldown_sec = cs;
        }
    }
}

fn load_bus_messages(bus_path: &Path, out: &mut AgentRoomState) {
    let Some(raw) = read_lossy_string(bus_path) else {
        return;
    };
    let lines: Vec<&str> = raw.lines().collect();
    let start = lines.len().saturating_sub(BUS_MESSAGE_LIMIT);
    for line in &lines[start..] {
        let s = line.trim();
        if !s.starts_with('{') {
            continue;
        }
        let Ok(Value::Object(rec)) = serde_json::from_str::<Value>(s) else {
            continue;
        };
        let text = val_str(rec.get("text"));
        if text.is_empty() {
            continue;
        }
        let clipped: String = text.chars().take(800).collect();
        let room_id = {
            let r = val_str(rec.get("roomId"));
            if !r.is_empty() {
                r
            } else {
                let r2 = val_str(rec.get("room"));
                if r2.is_empty() {
                    "default".to_owned()
                } else {
                    r2
                }
            }
        };
        let thread_id = {
            let t = val_str(rec.get("threadId"));
            if t.is_empty() {
                val_str(rec.get("thread"))
            } else {
                t
            }
        };
        let from_agent = {
            let f = val_str(rec.get("fromAgent"));
            if !f.is_empty() {
                f
            } else {
                let s = val_str(rec.get("sender"));
                if s.is_empty() {
                    "agent".to_owned()
                } else {
                    s
                }
            }
        };
        let transport = {
            let t = val_str(rec.get("transport"));
            if t.is_empty() {
                "bus".to_owned()
            } else {
                t
            }
        };
        out.messages.push(AgentBusMessage {
            id: val_str(rec.get("id")),
            at: val_str(rec.get("at")),
            room_id,
            thread_id,
            from_agent,
            origin_agent: val_str(rec.get("originAgent")),
            origin_name: val_str(rec.get("originName")),
            via_bridge: val_str(rec.get("viaBridge")),
            mentions: rec
                .get("mentions")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
            transport,
            hop: rec.get("hop").and_then(Value::as_i64).unwrap_or(0),
            max_hops: rec
                .get("maxHops")
                .and_then(Value::as_i64)
                .unwrap_or(out.max_hops),
            text: clipped,
        });
    }
}
