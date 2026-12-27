---
schemaVersion: gestalt-design-md-v5.1
name: "Gild Design System"
aesthetic: "Dark editorial terminal-craft — deep obsidian graphite canvas, disciplined architectural hairlines, crisp emerald signal accent, tabular monospace instrumentation, and strict WCAG AA contrast."
profile: "editorial-showcase"
platform: "web-editorial-launch"
spacing_base_px: 8
colors:
  - "#0B0E12"
  - "#11161C"
  - "#161D26"
  - "#25303F"
  - "#EEF2F6"
  - "#B6C2CF"
  - "#93A2B3"
  - "#34D399"
  - "#047857"
  - "#065F46"
  - "#FFFFFF"
  - "#0D2820"
  - "#FBBF24"
  - "#B91C1C"
fonts:
  - "IBM Plex Sans"
  - "IBM Plex Sans KR"
  - "JetBrains Mono"
forbidden:
  - "Avoid generic purple-to-pink SaaS gradients and uncalibrated neon glow"
  - "No unmotivated pill-badge spam or fake pulsing dots on static headings"
  - "Avoid off-palette rainbow accents outside declared Color Tokens in page chrome"
  - "Never ship low-contrast muted text below WCAG AA 4.5:1 or opacity-dimmed labels"
---

# Gild Design System

## Aesthetic Direction
Dark editorial terminal-craft engineered for a zero-knowledge multi-machine AI agent workspace. The visual language favors calm architectural precision over noisy marketing flourishes: deep obsidian graphite planes, crisp `1px` structural hairlines, disciplined emerald signals reserved strictly for active state and primary actions, and generous vertical cadence across desktop and mobile viewports.

## Color Tokens

### Core Surfaces & Hairlines
- **Ground / Canvas** (`#0B0E12`): Deep obsidian graphite background reducing harsh pure-black contrast glare.
- **Surface / Chrome** (`#11161C`): Sticky navigation bar, architectural ledger bands, and terminal chrome.
- **Surface / Panel** (`#161D26`): Interactive preview dock, installer container, and authentication workspace panels.
- **Border / Hairline** (`#25303F`): Clean structural separation (`1px solid`); strong focus/active dividers use `#374659`.

### Ink & Readability (WCAG AA Verified >= 4.5:1)
- **Primary Ink** (`#EEF2F6`): Display headlines, primary headings, active controls (`>= 15:1` on canvas and panels).
- **Secondary Ink** (`#B6C2CF`): Body prose and descriptions (`>= 8.4:1` across all surfaces).
- **Muted Ink** (`#93A2B3`): Metadata, table headers, hints, and secondary labels (`>= 5.8:1` on `#161D26`, `>= 6.4:1` on `#11161C`, `>= 7.3:1` on `#0B0E12`).

### Signal & Semantic Accents
- **Emerald Signal** (`#34D399`): Interactive links, focus rings, active borders, and architectural accents (`>= 9.3:1` on `#161D26`).
- **Emerald Primary Fill** (`#065F46`, hover `#047857`) + **White Ink** (`#FFFFFF`): Primary CTA buttons (`7.56:1` default / `5.49:1` hover; refined dark-emerald fill with crisp `#34D399` hairline edge).
- **Emerald Soft Tint** (`#0D2820`): Approved/verified surface fills paired with `#6EE7B7` or `#34D399` ink.
- **Warning / Pending** (`#FBBF24` on `#2A200B`): Pending invite state and in-flight work indicators.
- **Danger / Unread** (`#B91C1C` with `#FFFFFF`, `6.47:1`): Revoked status, unread counts, and error alerts.

## Typography Scale
- **Display**: `IBM Plex Sans`, `IBM Plex Sans KR`, system sans — Tight optical tracking (`-0.03em` to `-0.035em` on headings `>= 32px`), crisp line-height `1.08-1.18`, `word-break: keep-all`.
- **Body**: `IBM Plex Sans KR`, `IBM Plex Sans`, system sans — `15px-16.5px`, line-height `1.65`, comfortable reading measure (`<= 62ch`).
- **Mono**: `JetBrains Mono`, ui-monospace — `font-variant-numeric: tabular-nums` for versions, safety codes, command lines, commit hashes, and architecture indices.

## Spacing, Radius & Motion
- **Base Unit**: `8px` spatial grid (`4px` micro, `8px` compact, `12px` inner, `16px` control, `24px` group, `32px` grid gutter, `64px-80px` section band).
- **Radii**: `6px` badges/code chips, `8px-10px` buttons/inputs/tabs, `14px` docks, `18px-20px` editorial frames.
- **Motion**: Composited transitions only (`background-color`, `border-color`, `color`, `transform`, `140ms-200ms`, `cubic-bezier(0.2, 0.8, 0.2, 1)`), strictly disabled under `@media (prefers-reduced-motion: reduce)`.
- **Focus Hygiene**: Visible `2px solid #34D399` `:focus-visible` outlines with `2px` offset, unclipped by `overflow: hidden`.

## Interactive Product Preview Exception
The embedded `#preview-stage` showcases Gild's live Omarchy WCAG AA theme synchronization across 8 authentic app palettes (`atom-one-dark`, `tokyo-night`, `jade-horse`, `catppuccin`, `nord`, `gruvbox`, `latte`, `rose-pine`). Each theme's `--m-*` CSS custom properties live strictly in `style.css` (zero inline hex swatches in `index.html`) and enforce `>= 4.5:1` contrast for muted text, active buttons, and unread badges.

## Anti-Slop Constraints
- Avoid generic purple-to-pink SaaS gradients and uncalibrated neon glow
- No unmotivated pill-badge spam or fake pulsing dots on static headings
- Avoid off-palette rainbow accents outside declared Color Tokens in page chrome
- Never ship low-contrast muted text below WCAG AA 4.5:1 or opacity-dimmed labels
