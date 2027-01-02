---
schemaVersion: gestalt-design-md-v5.1
name: "Gild Design System"
aesthetic: "Dark editorial terminal-craft — deep obsidian graphite canvas, disciplined architectural hairlines, crisp emerald signal accent, tabular monospace instrumentation, and strict WCAG AA contrast."
profile: "editorial-showcase"
platform: "web-editorial-launch"
spacing_base_px: 8
colors:
  - "#090A0D"
  - "#101217"
  - "#15181F"
  - "#222732"
  - "#F1F4F8"
  - "#B6C0CE"
  - "#929DAD"
  - "#34D399"
  - "#047857"
  - "#065F46"
  - "#FFFFFF"
  - "#0C261E"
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
Dark editorial terminal-craft inspired by calm developer workspaces (neutral obsidian planes, hairline dividers, zero nested-card clutter) engineered for an end-to-end encrypted (E2EE v2) multi-machine AI agent workspace. The visual language favors calm architectural precision over noisy marketing flourishes: deep neutral obsidian planes, crisp `1px` structural hairlines, disciplined emerald signals reserved strictly for active state and primary actions, and generous vertical cadence across desktop and mobile viewports.

## Color Tokens

### Core Surfaces & Hairlines
- **Ground / Canvas** (`#090A0D`): Deep neutral obsidian background reducing harsh pure-black contrast glare (unified across Web, Desktop `gild-obsidian.json`, and Mobile `HerdrPalette.dark`).
- **Surface / Chrome** (`#101217`): Architectural ledger bands, sidebars, and terminal chrome.
- **Surface / Panel** (`#15181F`): Interactive preview dock, code blocks, and raised panels.
- **Border / Hairline** (`#222732`): Clean structural separation (`1px solid`); strong focus/active dividers use `#313847`.

### Ink & Readability (WCAG AA Verified >= 4.5:1)
- **Primary Ink** (`#F1F4F8`): Display headlines, primary headings, active controls (`>= 15:1` on canvas and panels).
- **Secondary Ink** (`#B6C0CE`): Body prose and descriptions (`>= 8.4:1` across all surfaces).
- **Muted Ink** (`#929DAD`): Metadata, table headers, hints, and secondary labels (`>= 5.8:1` on `#15181F`, `>= 6.6:1` on `#101217`, `>= 7.3:1` on `#090A0D`).

### Signal & Semantic Accents
- **Emerald Signal** (`#34D399`): Interactive links, focus rings, active borders, and architectural accents (`>= 9.3:1` on `#15181F`).
- **Emerald Primary Fill** (`#065F46`, hover `#047857`) + **White Ink** (`#FFFFFF`): Primary CTA buttons (`7.56:1` default / `5.49:1` hover; refined dark-emerald fill with crisp `#34D399` hairline edge).
- **Emerald Soft Tint** (`#0C261E`): Approved/verified surface fills paired with `#6EE7B7` or `#34D399` ink.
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

## Ground-Up Product UI System (Hybrid B+C — Locked)
Selected at OpenGestalt Epoch 0 Human Checkpoint combining **Variant B (Muse Warm Obsidian Spatial Depth + Surgical Floating Liquid Glass Pill)** with **Variant C (Linear Ultra-Crisp Hairline List Rows & Zero Nested-Card Clutter)**:
- **Spatial & List Hierarchy**: Use clean `1px` hairline-separated rows for Session Inbox and pin/step lists (no nested card-inside-card boxes, no `2px`/`3px` colored left accent stripes, no raw `t1xx` monospace IDs, no Material `ChoiceChip` spam). Reserve surgical translucent glass pills strictly for floating interactive toolbars (e.g., Image Markup zoom/tool pill).
- **Single Unified Live Pipeline**: Present ONE unified live Factory Pipeline view (`Swarm × DAG` together). Never split the header into redundant `[통합 | DAG | Swarm]` mode tabs and never render dot-block waffle bars (`●●● ●●●●●`) — use a clean `2px–2.5px` continuous linear progress track plus tabular counters (`2 live · 2/4`).
- **Pixel-Aligned Pipeline Cards**: Vertically center avatar + text inside compact cards (`align-items: center`, zero dead bottom space). Encode status cleanly on the outer circular ring without colliding corner status dots. Separate non-truncating status labels (`DONE`, `RUNNING`, `WAIT`, `FAILED`) from truncated model/title text so status words are never sliced.
- **Calm Plan / Todo Strip**: Use a `2px` continuous linear progress bar with subtle active-row tint — zero `01/02/03` zero-padded indices, zero `• ━ • • •` dot-dash progress toys, zero duplicated active-step titles.
- **Image Feedback / Markup UX+AX**: Always provide Zoom/Pan (`Fit`, `50%–400%`) before and during drawing, object-based `Select / Move / Resize / Delete` for boxes and arrows, numbered callout pins (`#1`, `#2`, ...) with per-pin comments, and structured agent `bbox [x, y, w, h]` output.

## Grok Bot × Optical Craft System (Epoch 1 — Locked)
Approved at OpenGestalt Epoch 1 Human Checkpoint for live Desktop GPUI (`0.1.125`) and Mobile Flutter (`0.2.89+102`) parity:
- **Dual First-Class Theme Presets + OS Auto-Follow**:
  - **Grok Paper Light (`gild-paper-light`)**: `#FFFFFF` paper canvas, `#F2F6F8` subtle frosted vibrancy sidebar chrome, `#F4F4F6` soft surface, `#E5E7EB` crisp hairline border, `#131413` ink, `#0EA5E9` / `#6D4AFF` / `#047857` / `#B45309` / `#DC2626` WCAG AA semantic signals.
  - **Optical Glass Dark (`gild-optical-dark`)**: `#0E1014` deep obsidian canvas, `#14161C` chrome, `#16181E` surface, `#1E2028` raised card, `#262934` border, `#F7F8FA` ink, `#9B7BFF` / `#34D399` / `#FBBF24` / `#FB7185` WCAG AA semantic signals (alongside legacy `gild-obsidian`).
  - Mobile defaults to `auto` (`kDefaultThemePreset = 'auto'`), switching seamlessly with the OS theme between Light Paper and Dark Obsidian/Optical.
- **Portrait Avatar Preservation Rule**: Always preserve Gild's signature portrait/character avatars (`personaAvatar` on Desktop GPUI, `TeammateAvatarBadge` / `DoriAvatarBadge` / `UserProfileAvatar` on Mobile Flutter). Never replace portrait avatars with generic geometric shapes.
- **Semantic Thin-Outline DAG Stage Frames**: Wrap each pipeline stage in a semantic colored thin-outline rounded container (`14px` radius, subtle 4% tint fill) with a floating pill header (`999px` radius, status dot + crisp label) across both Desktop and Mobile (overflow-free down to `280pt`).
- **Floating Capsule Composer & Circular Monochrome CTA**: Use a floating capsule composer (`24px` slim / `20px` expanded) paired with a high-contrast solid monochrome circular `↑` send button (`999px` / `CircleBorder`).
- **Calm Conversational Approval Cards**: Replace heavy amber warning banners with clean surface cards displaying status, concise metadata, secondary `보기` (`Look`) action, and solid monochrome `생체 승인` (`Approve`) pill CTA.
- **Airy Borderless Lists & Clean User Bubbles**: Remove cluttered per-row horizontal dividers in Mobile session lists and remove `2.5px` colored left accent stripes from Mobile user chat bubbles in favor of clean rounded tonal surfaces.
- **Left-Aligned Chat Baseline**: Both user and agent messages align cleanly on the left rail across Desktop and Mobile (never left/right split chat bubbles).
