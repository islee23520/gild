//! sRGB color primitives, WCAG 2.1 contrast calculation, and hue-preserving contrast clamping.

use crate::{OmarchyError, ThemeMode, WCAG_AA_TEXT_RATIO};

/// Minimum WCAG 2.1 AA contrast ratio for graphical objects, borders, and UI components.
pub const WCAG_AA_UI_RATIO: f64 = 3.0;

/// Pure black `#000000`.
pub const BLACK: Rgb = Rgb::new(0, 0, 0);
/// Pure white `#ffffff`.
pub const WHITE: Rgb = Rgb::new(255, 255, 255);

/// Maximum relative luminance for a dark surface that still allows `#ffffff` at >= 4.5:1.
const DARK_SURFACE_MAX_LUM: f64 = 0.175;
/// Minimum relative luminance for a light surface that still allows `#000000` at >= 4.5:1.
const LIGHT_SURFACE_MIN_LUM: f64 = 0.185;

/// Opaque 8-bit sRGB color.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rgb {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

impl Rgb {
    #[must_use]
    pub const fn new(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b }
    }

    /// Parses `#RRGGBB` or `#RGB` hexadecimal color strings.
    ///
    /// # Errors
    /// Returns [`OmarchyError::InvalidHexColor`] if the string is not a valid hex color.
    pub fn from_hex(input: &str) -> Result<Self, OmarchyError> {
        let trimmed = input.trim();
        let hex = trimmed
            .strip_prefix('#')
            .ok_or_else(|| OmarchyError::InvalidHexColor(input.to_owned()))?;
        match hex.len() {
            3 => {
                let r = parse_hex_nibble(hex.as_bytes()[0], input)?;
                let g = parse_hex_nibble(hex.as_bytes()[1], input)?;
                let b = parse_hex_nibble(hex.as_bytes()[2], input)?;
                Ok(Self::new(r * 17, g * 17, b * 17))
            }
            6 => {
                let r = parse_hex_byte(&hex[0..2], input)?;
                let g = parse_hex_byte(&hex[2..4], input)?;
                let b = parse_hex_byte(&hex[4..6], input)?;
                Ok(Self::new(r, g, b))
            }
            _ => Err(OmarchyError::InvalidHexColor(input.to_owned())),
        }
    }

    /// Formats as lowercase 6-digit `#rrggbb` matching `theme-tokens-v1.schema.json`.
    #[must_use]
    pub fn to_hex(self) -> String {
        format!("#{:02x}{:02x}{:02x}", self.r, self.g, self.b)
    }

    /// Computes WCAG 2.1 relative luminance in `[0.0, 1.0]`.
    #[must_use]
    pub fn relative_luminance(self) -> f64 {
        let r = linearize_srgb_channel(self.r);
        let g = linearize_srgb_channel(self.g);
        let b = linearize_srgb_channel(self.b);
        0.2126 * r + 0.7152 * g + 0.0722 * b
    }

    /// Computes WCAG 2.1 contrast ratio in `[1.0, 21.0]`.
    #[must_use]
    pub fn contrast_ratio(self, other: Self) -> f64 {
        let l1 = self.relative_luminance();
        let l2 = other.relative_luminance();
        let (lighter, darker) = if l1 >= l2 { (l1, l2) } else { (l2, l1) };
        (lighter + 0.05) / (darker + 0.05)
    }

    /// Linearly blends `self` toward `target` by `weight` in `0..=255` (`0` = self, `255` = target).
    #[must_use]
    pub fn mix(self, target: Self, weight: u8) -> Self {
        Self {
            r: mix_channel(self.r, target.r, weight),
            g: mix_channel(self.g, target.g, weight),
            b: mix_channel(self.b, target.b, weight),
        }
    }
}

/// Computes the WCAG 2.1 contrast ratio between two `#RRGGBB` (or `#RGB`) colors.
///
/// # Errors
/// Returns [`OmarchyError::InvalidHexColor`] if either argument is not a valid hex color.
pub fn wcag_contrast_ratio(fg_hex: &str, bg_hex: &str) -> Result<f64, OmarchyError> {
    let fg = Rgb::from_hex(fg_hex)?;
    let bg = Rgb::from_hex(bg_hex)?;
    Ok(fg.contrast_ratio(bg))
}

/// Ensures a background surface tier stays within the luminance pole of `mode` so
/// foreground text can always achieve `>= 4.5:1` across `[bg, chrome, raised]`.
#[must_use]
pub fn normalize_surface_for_mode(surface: Rgb, mode: ThemeMode) -> Rgb {
    match mode {
        ThemeMode::Dark => {
            if surface.relative_luminance() <= DARK_SURFACE_MAX_LUM {
                return surface;
            }
            binary_search_mix(surface, BLACK, |c| {
                c.relative_luminance() <= DARK_SURFACE_MAX_LUM
            })
        }
        ThemeMode::Light => {
            if surface.relative_luminance() >= LIGHT_SURFACE_MIN_LUM {
                return surface;
            }
            binary_search_mix(surface, WHITE, |c| {
                c.relative_luminance() >= LIGHT_SURFACE_MIN_LUM
            })
        }
    }
}

/// Clamps `candidate` toward white or black with minimum hue drift until its WCAG 2.1
/// contrast ratio is `>= min_ratio` against every surface in `surfaces`.
#[must_use]
pub fn clamp_contrast(
    candidate: Rgb,
    surfaces: &[Rgb],
    mode: ThemeMode,
    min_ratio: f64,
) -> Rgb {
    if meets_all_surfaces(candidate, surfaces, min_ratio) {
        return candidate;
    }

    let (primary_pole, fallback_pole) = match mode {
        ThemeMode::Dark => (WHITE, BLACK),
        ThemeMode::Light => (BLACK, WHITE),
    };

    if meets_all_surfaces(primary_pole, surfaces, min_ratio) {
        return binary_search_mix(candidate, primary_pole, |c| {
            meets_all_surfaces(c, surfaces, min_ratio)
        });
    }
    if meets_all_surfaces(fallback_pole, surfaces, min_ratio) {
        return binary_search_mix(candidate, fallback_pole, |c| {
            meets_all_surfaces(c, surfaces, min_ratio)
        });
    }

    // Extreme mixed-pole surfaces fallback: choose whichever pole yields higher minimum contrast.
    let white_min = min_contrast(WHITE, surfaces);
    let black_min = min_contrast(BLACK, surfaces);
    if white_min >= black_min {
        WHITE
    } else {
        BLACK
    }
}

/// Picks a foreground color on a single colored surface (e.g. `accent`, `secondary`, `error`)
/// guaranteed to achieve `>= WCAG_AA_TEXT_RATIO` (`4.5:1`).
#[must_use]
pub fn pick_on_surface(candidate: Option<Rgb>, surface: Rgb) -> Rgb {
    let white_ratio = WHITE.contrast_ratio(surface);
    let black_ratio = BLACK.contrast_ratio(surface);
    let preferred_pole = if white_ratio >= black_ratio {
        WHITE
    } else {
        BLACK
    };

    match candidate {
        Some(fg) if fg.contrast_ratio(surface) >= WCAG_AA_TEXT_RATIO => fg,
        Some(fg) => binary_search_mix(fg, preferred_pole, |c| {
            c.contrast_ratio(surface) >= WCAG_AA_TEXT_RATIO
        }),
        None => preferred_pole,
    }
}

fn meets_all_surfaces(fg: Rgb, surfaces: &[Rgb], min_ratio: f64) -> bool {
    surfaces
        .iter()
        .all(|bg| fg.contrast_ratio(*bg) >= min_ratio)
}

fn min_contrast(fg: Rgb, surfaces: &[Rgb]) -> f64 {
    surfaces
        .iter()
        .map(|bg| fg.contrast_ratio(*bg))
        .fold(f64::INFINITY, f64::min)
}

fn binary_search_mix(start: Rgb, target: Rgb, predicate: impl Fn(Rgb) -> bool) -> Rgb {
    let mut lo: u16 = 0;
    let mut hi: u16 = 255;
    let mut best = target;

    while lo <= hi {
        let mid = lo + (hi - lo) / 2;
        let weight = u8::try_from(mid).unwrap_or(255);
        let candidate = start.mix(target, weight);
        if predicate(candidate) {
            best = candidate;
            if mid == 0 {
                break;
            }
            hi = mid - 1;
        } else {
            lo = mid + 1;
        }
    }
    best
}

fn mix_channel(a: u8, b: u8, weight: u8) -> u8 {
    let w = u16::from(weight);
    let inv = 255u16 - w;
    let blended = (u16::from(a) * inv + u16::from(b) * w + 127) / 255;
    u8::try_from(blended).unwrap_or(255)
}

fn linearize_srgb_channel(channel: u8) -> f64 {
    let c = f64::from(channel) / 255.0;
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

fn parse_hex_nibble(byte: u8, original: &str) -> Result<u8, OmarchyError> {
    match byte {
        b'0'..=b'9' => Ok(byte - b'0'),
        b'a'..=b'f' => Ok(byte - b'a' + 10),
        b'A'..=b'F' => Ok(byte - b'A' + 10),
        _ => Err(OmarchyError::InvalidHexColor(original.to_owned())),
    }
}

fn parse_hex_byte(pair: &str, original: &str) -> Result<u8, OmarchyError> {
    u8::from_str_radix(pair, 16).map_err(|_| OmarchyError::InvalidHexColor(original.to_owned()))
}
