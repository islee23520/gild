//! Omarchy theme state loader with `theme.generation` deduplication and static fallback.

use std::path::PathBuf;

use crate::hyprland::{discover_live_hyprland_socket, query_hyprland_rounding, ReconnectBackoff};
use crate::live::LiveThemeWatcher;
use crate::palette::{clamp_radius, normalize_palette, static_fallback_tokens, NormalizeRequest};
use crate::snapshot::{
    hash_opt_str, hash_str, parse_generation_u64, read_consistent_snapshot, read_optional_file,
};
use crate::toml_parse::parse_shell_font_base_size;
use crate::{OmarchyError, OmarchyPaths, ThemeChangedEvent, ThemeSource, ThemeTokens};

const THEME_CHANGED_EVENT_TYPE: &str = "theme.changed";

#[derive(Debug, Clone, PartialEq, Eq)]
enum LoadedState {
    Static {
        user_shell_hash: u64,
        radius_bits: u64,
    },
    Omarchy {
        generation_raw: String,
        colors_hash: u64,
        name_hash: u64,
        theme_shell_hash: u64,
        user_shell_hash: u64,
        radius_bits: u64,
    },
}

impl OmarchyPaths {
    /// Builds default Omarchy and Hyprland paths from standard XDG environment variables.
    #[must_use]
    pub fn from_env() -> Self {
        let home = std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .map(PathBuf::from)
            .unwrap_or_default();
        let state_home = std::env::var_os("XDG_STATE_HOME")
            .filter(|v| !v.is_empty())
            .map_or_else(|| home.join(".local").join("state"), PathBuf::from);
        let config_home = std::env::var_os("XDG_CONFIG_HOME")
            .filter(|v| !v.is_empty())
            .map_or_else(|| home.join(".config"), PathBuf::from);
        let xdg_runtime_dir = std::env::var_os("XDG_RUNTIME_DIR")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from);
        let hyprland_instance_signature = std::env::var("HYPRLAND_INSTANCE_SIGNATURE")
            .ok()
            .filter(|v| !v.trim().is_empty());

        Self {
            state_current_dir: state_home.join("omarchy").join("current"),
            config_dir: config_home.join("omarchy"),
            xdg_runtime_dir,
            hyprland_instance_signature,
        }
    }
}

impl ThemeChangedEvent {
    #[must_use]
    pub fn new(host_core_id: String, id: String, ts: u64, tokens: ThemeTokens) -> Self {
        Self {
            event_type: THEME_CHANGED_EVENT_TYPE.to_owned(),
            id,
            ts,
            host_core_id,
            tokens,
        }
    }
}

/// Event-driven Omarchy theme watcher supporting atomic directory rename & `theme.generation` dedup.
#[derive(Debug)]
pub struct OmarchyThemeWatcher {
    paths: OmarchyPaths,
    last_generation: Option<u64>,
    last_state: Option<LoadedState>,
    radius: f64,
    event_counter: u64,
}

impl OmarchyThemeWatcher {
    /// Creates a new watcher without failing if Omarchy or Hyprland are absent.
    ///
    /// # Errors
    /// Reserved for future initialization validation; currently always succeeds.
    pub fn new(paths: OmarchyPaths) -> Result<Self, OmarchyError> {
        let initial_radius = paths
            .xdg_runtime_dir
            .as_deref()
            .and_then(|rt| {
                discover_live_hyprland_socket(rt, paths.hyprland_instance_signature.as_deref())
            })
            .and_then(|sock2| query_hyprland_rounding(&sock2))
            .unwrap_or(0.0);

        Ok(Self {
            paths,
            last_generation: None,
            last_state: None,
            radius: clamp_radius(initial_radius),
            event_counter: 0,
        })
    }

    /// Updates cached Hyprland `decoration:rounding` radius in px (`[0.0, 32.0]`).
    pub fn set_radius(&mut self, radius: f64) {
        self.radius = clamp_radius(radius);
    }

    /// Loads current theme tokens, returning `Ok(None)` when `theme.generation` and overrides
    /// have not changed, or static fallback tokens when the Omarchy state directory is absent.
    ///
    /// # Errors
    /// Returns [`OmarchyError`] on non-`NotFound` I/O errors or malformed TOML/hex colors.
    pub fn load_current(&mut self) -> Result<Option<ThemeTokens>, OmarchyError> {
        self.load_current_inner(false)
    }

    /// Loads current theme tokens and wraps any emitted payload in a `theme.changed` SSE envelope.
    ///
    /// # Errors
    /// Returns [`OmarchyError`] if loading or normalizing the active theme fails.
    pub fn load_event(
        &mut self,
        host_core_id: &str,
        ts_ms: u64,
    ) -> Result<Option<ThemeChangedEvent>, OmarchyError> {
        self.load_event_inner(host_core_id, ts_ms, false)
    }

    #[must_use]
    pub fn current_generation(&self) -> Option<u64> {
        self.last_generation
    }

    #[must_use]
    pub fn paths(&self) -> &OmarchyPaths {
        &self.paths
    }

    /// Starts event-driven filesystem watching (parent directories for atomic swaps) and
    /// optional Hyprland `.socket2.sock` listening with zero timer polling.
    ///
    /// # Errors
    /// Returns [`OmarchyError::Watch`] if the OS filesystem watcher cannot be initialized.
    pub fn start_watching(
        self,
        host_core_id: impl AsRef<str>,
    ) -> Result<LiveThemeWatcher, OmarchyError> {
        self.start_watching_with_backoff(host_core_id, ReconnectBackoff::default())
    }

    /// Starts event-driven watching with a caller-specified Hyprland reconnect backoff policy.
    ///
    /// # Errors
    /// Returns [`OmarchyError::Watch`] if the OS filesystem watcher cannot be initialized.
    pub fn start_watching_with_backoff(
        self,
        host_core_id: impl AsRef<str>,
        backoff: ReconnectBackoff,
    ) -> Result<LiveThemeWatcher, OmarchyError> {
        LiveThemeWatcher::start(self, host_core_id.as_ref(), backoff)
    }

    pub(crate) fn load_event_inner(
        &mut self,
        host_core_id: &str,
        ts_ms: u64,
        suppress_transient_missing: bool,
    ) -> Result<Option<ThemeChangedEvent>, OmarchyError> {
        let Some(tokens) = self.load_current_inner(suppress_transient_missing)? else {
            return Ok(None);
        };
        self.event_counter = self.event_counter.saturating_add(1);
        let id = format!("{host_core_id}:theme:{}:{}", tokens.generation, self.event_counter);
        Ok(Some(ThemeChangedEvent::new(
            host_core_id.to_owned(),
            id,
            ts_ms,
            tokens,
        )))
    }

    fn load_current_inner(
        &mut self,
        suppress_transient_missing: bool,
    ) -> Result<Option<ThemeTokens>, OmarchyError> {
        let user_shell_opt = read_optional_file(&self.paths.config_dir.join("shell.toml"))?;
        let user_shell_hash = hash_opt_str(user_shell_opt.as_deref());
        let radius_bits = self.radius.to_bits();

        let Some(snapshot) = read_consistent_snapshot(&self.paths.state_current_dir)? else {
            if suppress_transient_missing
                && matches!(self.last_state, Some(LoadedState::Omarchy { .. }))
            {
                return Ok(None);
            }
            let next_state = LoadedState::Static { user_shell_hash, radius_bits };
            if self.last_state.as_ref() == Some(&next_state) {
                return Ok(None);
            }
            let mut tokens = static_fallback_tokens();
            if let Some(shell_src) = user_shell_opt.as_deref() {
                match parse_shell_font_base_size(shell_src) {
                    Ok(Some(size)) => tokens.font_base_size = size,
                    Ok(None) => {}
                    Err(err) => tracing::warn!(%err, "ignoring malformed user shell.toml"),
                }
            }
            tokens.radius = self.radius;
            self.last_generation = None;
            self.last_state = Some(next_state);
            return Ok(Some(tokens));
        };

        let colors_hash = hash_str(&snapshot.colors_toml);
        let theme_shell_hash = hash_opt_str(snapshot.theme_shell_opt.as_deref());
        let name = snapshot
            .name_opt
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("omarchy");
        let name_hash = hash_str(name);
        let (generation_raw, generation_u64) = resolve_generation(
            snapshot.gen_opt.as_deref(),
            colors_hash,
            self.last_generation,
            self.last_state.as_ref(),
        );

        let next_state = LoadedState::Omarchy {
            generation_raw,
            colors_hash,
            name_hash,
            theme_shell_hash,
            user_shell_hash,
            radius_bits,
        };
        if self.last_state.as_ref() == Some(&next_state) {
            return Ok(None);
        }

        let tokens = normalize_palette(&NormalizeRequest {
            name,
            generation: generation_u64,
            colors_toml: &snapshot.colors_toml,
            theme_shell_toml: snapshot.theme_shell_opt.as_deref(),
            user_shell_toml: user_shell_opt.as_deref(),
            radius: self.radius,
            source: ThemeSource::Omarchy,
        })?;

        self.last_generation = Some(generation_u64);
        self.last_state = Some(next_state);
        Ok(Some(tokens))
    }
}

fn resolve_generation(
    raw_gen_file: Option<&str>,
    colors_hash: u64,
    last_gen: Option<u64>,
    last_state: Option<&LoadedState>,
) -> (String, u64) {
    if let Some(trimmed) = raw_gen_file.map(str::trim).filter(|s| !s.is_empty()) {
        return (trimmed.to_owned(), parse_generation_u64(trimmed));
    }
    let content_key = format!("hash:{colors_hash:016x}");
    let unchanged = matches!(
        last_state,
        Some(LoadedState::Omarchy { generation_raw, .. }) if generation_raw == &content_key
    );
    let num = if unchanged { last_gen.unwrap_or(1) } else { last_gen.unwrap_or(0).saturating_add(1) };
    (content_key, num)
}
