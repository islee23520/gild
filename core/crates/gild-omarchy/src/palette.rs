//! WCAG AA `ThemeTokens` v1 palette normalization and static fallback generation.

use std::collections::BTreeMap;

use crate::color::{
    clamp_contrast, normalize_surface_for_mode, pick_on_surface, Rgb, BLACK, WCAG_AA_UI_RATIO,
    WHITE,
};
use crate::toml_parse::{
    parse_colors_kv, parse_shell_font_base_size, resolve_mode, resolve_opt_color,
    MAX_FONT_BASE_SIZE, MIN_FONT_BASE_SIZE,
};
use crate::{OmarchyError, ThemeMode, ThemeSource, ThemeTokens, WCAG_AA_TEXT_RATIO};

pub const DEFAULT_FONT_BASE_SIZE: f64 = 12.0;
pub const MIN_RADIUS: f64 = 0.0;
pub const MAX_RADIUS: f64 = 32.0;
const MAX_THEME_NAME_LEN: usize = 64;

pub(crate) struct NormalizeRequest<'a> {
    pub name: &'a str,
    pub generation: u64,
    pub colors_toml: &'a str,
    pub theme_shell_toml: Option<&'a str>,
    pub user_shell_toml: Option<&'a str>,
    pub radius: f64,
    pub source: ThemeSource,
}

struct ModeDefaults {
    bg: Rgb,
    fg: Rgb,
    accent: Rgb,
    secondary: Rgb,
    error: Rgb,
    green: Rgb,
    yellow: Rgb,
}

struct ResolvedCore {
    bg: Rgb,
    chrome: Rgb,
    raised: Rgb,
    fg: Rgb,
    muted: Rgb,
    dim: Rgb,
    border: Rgb,
    accent: Rgb,
    accent_fg: Rgb,
    secondary: Rgb,
    secondary_fg: Rgb,
    error: Rgb,
    error_fg: Rgb,
    green: Rgb,
    yellow: Rgb,
}

/// Parses `colors.toml` (with optional `shell.toml` override) and clamps every required
/// foreground/background pair to WCAG AA `>= 4.5:1` (borders `>= 3.0:1`).
///
/// # Errors
/// Returns [`OmarchyError::ParseToml`] or [`OmarchyError::InvalidHexColor`] on invalid input.
pub fn parse_and_normalize_colors_toml(
    name: &str,
    generation: u64,
    colors_toml: &str,
    shell_toml_override: Option<&str>,
) -> Result<ThemeTokens, OmarchyError> {
    normalize_palette(&NormalizeRequest {
        name,
        generation,
        colors_toml,
        theme_shell_toml: None,
        user_shell_toml: shell_toml_override,
        radius: 0.0,
        source: ThemeSource::Omarchy,
    })
}

struct TokenMeta<'a> {
    name: &'a str,
    generation: u64,
    mode: ThemeMode,
    font_base_size: f64,
    radius: f64,
    source: ThemeSource,
}

/// Returns the default static `ThemeTokens` v1 palette for non-Omarchy environments.
#[must_use]
pub fn static_fallback_tokens() -> ThemeTokens {
    let empty = BTreeMap::new();
    let core = resolve_core_colors(&empty, None, ThemeMode::Dark).unwrap_or_else(|_| {
        let bg = Rgb::new(0x1a, 0x1b, 0x26);
        let fg = Rgb::new(0xc0, 0xca, 0xf5);
        ResolvedCore {
            bg, chrome: bg.mix(BLACK, 20), raised: bg.mix(WHITE, 16),
            fg, muted: fg, dim: fg, border: fg,
            accent: Rgb::new(0x7a, 0xa2, 0xf7), accent_fg: BLACK,
            secondary: Rgb::new(0xbb, 0x9a, 0xf7), secondary_fg: BLACK,
            error: Rgb::new(0xf7, 0x76, 0x8e), error_fg: BLACK,
            green: Rgb::new(0x9e, 0xce, 0x6a), yellow: Rgb::new(0xe0, 0xaf, 0x68),
        }
    });
    let ansi = build_ansi_palette(&empty, &core)
        .unwrap_or_else(|_| std::array::from_fn(|_| core.fg.to_hex()));
    let meta = TokenMeta {
        name: "default", generation: 0, mode: ThemeMode::Dark,
        font_base_size: DEFAULT_FONT_BASE_SIZE, radius: 0.0, source: ThemeSource::Static,
    };
    tokens_from_core(&meta, &core, ansi)
}

pub(crate) fn normalize_palette(req: &NormalizeRequest<'_>) -> Result<ThemeTokens, OmarchyError> {
    let kv = parse_colors_kv(req.colors_toml)?;
    let raw_bg = resolve_opt_color(&kv, &["background", "bg"])?;
    let mode = resolve_mode(&kv, raw_bg)?;
    let core = resolve_core_colors(&kv, raw_bg, mode)?;
    let ansi = build_ansi_palette(&kv, &core)?;

    let mut font_base_size = DEFAULT_FONT_BASE_SIZE;
    for shell_src in [req.theme_shell_toml, req.user_shell_toml].into_iter().flatten() {
        if let Some(size) = parse_shell_font_base_size(shell_src)? {
            font_base_size = size;
        }
    }

    let meta = TokenMeta {
        name: req.name, generation: req.generation, mode,
        font_base_size, radius: req.radius, source: req.source,
    };
    Ok(tokens_from_core(&meta, &core, ansi))
}

fn tokens_from_core(meta: &TokenMeta<'_>, core: &ResolvedCore, ansi: [String; 16]) -> ThemeTokens {
    ThemeTokens {
        schema_version: 1,
        name: sanitize_theme_name(meta.name),
        generation: meta.generation,
        mode: meta.mode,
        bg: core.bg.to_hex(), chrome: core.chrome.to_hex(), raised: core.raised.to_hex(),
        fg: core.fg.to_hex(), muted: core.muted.to_hex(), dim: core.dim.to_hex(),
        border: core.border.to_hex(),
        accent: core.accent.to_hex(), accent_fg: core.accent_fg.to_hex(),
        secondary: core.secondary.to_hex(), secondary_fg: core.secondary_fg.to_hex(),
        error: core.error.to_hex(), error_fg: core.error_fg.to_hex(),
        green: core.green.to_hex(), yellow: core.yellow.to_hex(),
        ansi,
        font_base_size: meta.font_base_size.clamp(MIN_FONT_BASE_SIZE, MAX_FONT_BASE_SIZE),
        radius: clamp_radius(meta.radius),
        source: Some(meta.source),
    }
}

pub(crate) fn clamp_radius(radius: f64) -> f64 {
    if radius.is_finite() { radius.clamp(MIN_RADIUS, MAX_RADIUS) } else { 0.0 }
}

fn resolve_core_colors(
    kv: &BTreeMap<String, String>,
    raw_bg: Option<Rgb>,
    mode: ThemeMode,
) -> Result<ResolvedCore, OmarchyError> {
    let d = defaults_for_mode(mode);
    let bg = normalize_surface_for_mode(raw_bg.unwrap_or(d.bg), mode);
    let (chrome_keys, chrome_fb, raised_fb) = match mode {
        ThemeMode::Dark => (
            &["chrome", "dark_background", "darker_background"][..],
            bg.mix(BLACK, 20),
            bg.mix(WHITE, 16),
        ),
        ThemeMode::Light => (
            &["chrome", "darker_background", "dark_background"][..],
            bg.mix(BLACK, 12),
            bg.mix(WHITE, 128),
        ),
    };
    let chrome = normalize_surface_for_mode(resolve_opt_color(kv, chrome_keys)?.unwrap_or(chrome_fb), mode);
    let raised = normalize_surface_for_mode(
        resolve_opt_color(kv, &["raised", "lighter_background"])?.unwrap_or(raised_fb),
        mode,
    );
    let surfaces = [bg, chrome, raised];

    let fg = clamp_contrast(
        resolve_opt_color(kv, &["foreground", "fg", "bright_foreground"])?.unwrap_or(d.fg),
        &surfaces, mode, WCAG_AA_TEXT_RATIO,
    );
    let muted = clamp_contrast(
        resolve_opt_color(kv, &["muted", "light_foreground", "dark_foreground"])?.unwrap_or_else(|| fg.mix(bg, 72)),
        &surfaces, mode, WCAG_AA_TEXT_RATIO,
    );
    let dim = clamp_contrast(
        resolve_opt_color(kv, &["dim", "dark_foreground", "muted"])?.unwrap_or_else(|| fg.mix(bg, 110)),
        &surfaces, mode, WCAG_AA_TEXT_RATIO,
    );
    let border = clamp_contrast(
        resolve_opt_color(kv, &["border", "selection", "muted"])?.unwrap_or_else(|| fg.mix(bg, 140)),
        &surfaces, mode, WCAG_AA_UI_RATIO,
    );
    let accent = clamp_contrast(
        resolve_opt_color(kv, &["accent", "blue", "cyan"])?.unwrap_or(d.accent),
        &[bg], mode, WCAG_AA_TEXT_RATIO,
    );
    let accent_fg = pick_on_surface(resolve_opt_color(kv, &["accent_fg", "accent_foreground"])?, accent);
    let secondary = clamp_contrast(
        resolve_opt_color(kv, &["secondary", "magenta", "cyan", "orange"])?.unwrap_or(d.secondary),
        &[bg], mode, WCAG_AA_TEXT_RATIO,
    );
    let secondary_fg = pick_on_surface(resolve_opt_color(kv, &["secondary_fg", "secondary_foreground"])?, secondary);
    let error = clamp_contrast(
        resolve_opt_color(kv, &["error", "red"])?.unwrap_or(d.error),
        &[bg], mode, WCAG_AA_TEXT_RATIO,
    );
    let error_fg = pick_on_surface(resolve_opt_color(kv, &["error_fg", "error_foreground"])?, error);
    let green = clamp_contrast(
        resolve_opt_color(kv, &["green", "bright_green"])?.unwrap_or(d.green),
        &[bg], mode, WCAG_AA_TEXT_RATIO,
    );
    let yellow = clamp_contrast(
        resolve_opt_color(kv, &["yellow", "orange", "bright_yellow"])?.unwrap_or(d.yellow),
        &[bg], mode, WCAG_AA_TEXT_RATIO,
    );

    Ok(ResolvedCore {
        bg, chrome, raised, fg, muted, dim, border,
        accent, accent_fg, secondary, secondary_fg, error, error_fg, green, yellow,
    })
}

fn defaults_for_mode(mode: ThemeMode) -> ModeDefaults {
    match mode {
        ThemeMode::Dark => ModeDefaults {
            bg: Rgb::new(0x1a, 0x1b, 0x26), fg: Rgb::new(0xc0, 0xca, 0xf5),
            accent: Rgb::new(0x7a, 0xa2, 0xf7), secondary: Rgb::new(0xbb, 0x9a, 0xf7),
            error: Rgb::new(0xf7, 0x76, 0x8e), green: Rgb::new(0x9e, 0xce, 0x6a),
            yellow: Rgb::new(0xe0, 0xaf, 0x68),
        },
        ThemeMode::Light => ModeDefaults {
            bg: Rgb::new(0xf8, 0xfa, 0xfc), fg: Rgb::new(0x1e, 0x29, 0x3b),
            accent: Rgb::new(0x25, 0x63, 0xeb), secondary: Rgb::new(0x7c, 0x3a, 0xed),
            error: Rgb::new(0xdc, 0x26, 0x26), green: Rgb::new(0x15, 0x80, 0x3d),
            yellow: Rgb::new(0xa1, 0x62, 0x07),
        },
    }
}

fn build_ansi_palette(kv: &BTreeMap<String, String>, core: &ResolvedCore) -> Result<[String; 16], OmarchyError> {
    let specs: [(&[&str], Rgb); 16] = [
        (&["color0", "ansi0", "black", "darker_background", "dark_background"], core.bg),
        (&["color1", "ansi1", "red"], core.error),
        (&["color2", "ansi2", "green"], core.green),
        (&["color3", "ansi3", "yellow"], core.yellow),
        (&["color4", "ansi4", "blue"], core.accent),
        (&["color5", "ansi5", "magenta"], core.secondary),
        (&["color6", "ansi6", "cyan"], core.accent),
        (&["color7", "ansi7", "white", "light_foreground"], core.fg),
        (&["color8", "ansi8", "bright_black", "muted"], core.muted),
        (&["color9", "ansi9", "bright_red", "red"], core.error),
        (&["color10", "ansi10", "bright_green", "green"], core.green),
        (&["color11", "ansi11", "bright_yellow", "yellow"], core.yellow),
        (&["color12", "ansi12", "bright_blue", "blue"], core.accent),
        (&["color13", "ansi13", "bright_magenta", "magenta"], core.secondary),
        (&["color14", "ansi14", "bright_cyan", "cyan"], core.accent),
        (&["color15", "ansi15", "bright_white", "bright_foreground"], core.fg),
    ];
    let mut out = std::array::from_fn(|_| String::new());
    for (idx, (keys, fallback)) in specs.iter().enumerate() {
        out[idx] = resolve_opt_color(kv, keys)?.unwrap_or(*fallback).to_hex();
    }
    Ok(out)
}

fn sanitize_theme_name(name: &str) -> String {
    let trimmed = name.trim();
    if trimmed.is_empty() { "omarchy".to_owned() } else { trimmed.chars().take(MAX_THEME_NAME_LEN).collect() }
}
