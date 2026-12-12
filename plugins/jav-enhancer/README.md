# JAV Enhancer

Improve JAV browsing, scene detail pages and browser-tab identity using the metadata already stored in Stash.

Detail-page presentation preserves native title components and composes with independent native scene adapters in either loading order. Neither plugin requires the other or recognizes its private classes or markers.

## Requirements and scope

Supported test targets are **Stash v0.31.1 and v0.32.0**, using the native layouts. Grid, list, preview wall, scene details, selection, navigation and narrow-screen behavior are covered by browser regressions.

Other releases are not guaranteed to work. On **v0.29.3 and v0.30.1**, grid enhancement works in the compatibility checks, but list and preview-wall enhancement do not: those versions do not expose the required `SceneList` extension point. Older detail-page structures also differ from the supported test targets. Development builds and later releases require separate validation.

A non-empty **Studio code** (`code`) activates the enhancement. The plugin uses that value as the scene code without guessing from file names or checking StashBox membership. Non-JAV scenes with codes are also enhanced; scenes without codes keep their native presentation.

The plugin uses existing metadata. It does not scrape, request additional media metadata, change stored scene metadata, or require another plugin. Its browser-tab setting is available in **Settings → Plugins → JAV Enhancer**.

## Browsing layouts

| View | Presentation |
| --- | --- |
| Grid | Show the code and release date on the cover, with performer names below the stored scene title. |
| List | Make the code the primary heading in the title cell, with the stored title underneath. Reuse the existing performer column. |
| Preview wall | Show the code and stored title in a persistent footer, with performers on the left and the date anchored at the bottom right. |
| Scene details | Show the code prominently above the stored title. Long codes and titles wrap. |

### Grid cards

Without a rating ribbon, the code appears at the upper left and the studio at the upper right, with their vertical centers aligned. With a rating ribbon, the code and studio stack at the upper right: code above studio, right edges aligned. Long codes truncate to avoid the ribbon and studio text. The code uses `1.2em` text without a badge background.

The release date appears at the lower left of the cover. Performer names occupy the native date position below the title, remain on one line, and link to performer detail pages. Names follow the stored order, use English commas, and truncate when space runs out; hovering the performer text shows all names in a tooltip.

On devices with hover support, selection is displayed as follows:

| Card state | Pointer outside the card | Pointer over the card |
| --- | --- | --- |
| Unselected | Normal code, white in the default theme | Code hidden; unchecked native checkbox visible |
| Selected | Light blue code with a subtle dark shadow; checkbox hidden | Code hidden; checked native checkbox visible |

When the pointer is directly over an upper-right code, that code reappears while the studio, date, and native preview overlays stay hidden. Clicking the code retains the native scene-link behavior, including deselection when applicable.

The checkbox remains available for mouse, touch, keyboard, and Shift selection. Touch devices retain the code indicator after a tap. Home-page cards use the same presentation without selection controls. Selection does not move the code, and performer links below the cover remain available during preview.

### List and preview wall

Grid and preview wall layouts include all performer names on one line, separated by English commas, with overflow truncated. The list retains its two-name limit and `+N` indicator in the existing performer column. Enable **Performers** in Stash's table column selector to show that column.

For coded scenes, preview wall metadata remains visible even when Stash's normal wall title setting is disabled. Names stay to the left of the date without a `+N` indicator. The plugin preserves native navigation, selection, and preview behavior.

Missing titles, dates, and performer names do not produce placeholder text. Coded grid scenes without titles omit the native file-name fallback.

## Scene detail pages

For a scene with a code, the detail header shows the code prominently, with the stored scene title underneath. Long codes and titles wrap instead of being clipped. A missing title is omitted rather than replaced by a file name. The plugin uses the existing title without inferring or translating an original title.

The existing studio link/logo, release date, resolution, toolbar, player, editing controls, performer cards, group navigation, and detail tabs remain available. The detail enhancement only changes the heading presentation.

## Browser tab titles

**Show code in browser tabs** is enabled by default, including installations without a saved value. Turn it off in **Settings → Plugins → JAV Enhancer** to use native tab-title behavior; cards and visible detail headings are unaffected. The setting uses Stash's native automatic-save flow and applies when opening a scene after saving. Independent title-display adapters remain active.

With the setting enabled, scene detail tabs show `CODE · Title | Scenes | Site title`. The scene label follows the Stash interface language and the site title follows native configuration. The code is not repeated when the displayed title already begins with that complete code. A missing title retains Stash's filename fallback in the browser tab; the visible detail heading still omits it. Scenes without codes retain native tab titles.

The plugin adapts the native title template, leaving native title content available to independent display adapters. It does not watch or write `document.title`, poll, or query additional metadata. Leaving the detail page removes the enhancement and resumes the host's title. Native title/configuration APIs must be available; otherwise cards and detail headings continue without the tab enhancement. A code containing the native `%s` template placeholder is left out of tab enhancement.

## Theme compatibility

The default Stash interface is the styling reference. Third-party and custom themes have not been individually validated.

Normal grid text and detail headings inherit theme text colors. Selected grid codes use a fixed light blue (`#66B3FF`), and preview wall headings use white text over a dark gradient. These colors may need adjustment for a custom theme.

Card positions, rating-ribbon clearance, studio alignment, and checkbox/hover behavior depend on the native component structure and styles. Themes that reposition or replace these elements, change their dimensions, or override rules with `!important` may cause overlap or inconsistent visibility. Changing only colors is less likely to affect functionality, but does not guarantee visual compatibility.

## Installation

Add this repository's source URL in **Settings → Plugins → Available Plugins**, then install **JAV Enhancer**:

```text
https://leothevan2444.github.io/stash-plugins/main/index.yml
```

This address requires a successful GitHub Pages deployment. For local installation testing, run `make accept` and use this source URL in the installation test instance:

```text
http://source:8080/main/index.yml
```

Refresh the browser after installation or an update. When developing with source mounted, use **Reload Plugins**, then refresh the browser.

### Renamed package

This plugin replaces the development package **JAV Scene Cards** (`jav-scene-cards`) and now uses the package ID `jav-enhancer`. Uninstall the old package before installing JAV Enhancer, then refresh the browser. Installing both would apply overlapping card patches. This repository publishes only the new package; existing scene metadata is unaffected.

## Disable or uninstall

Disable or uninstall the plugin from **Settings → Plugins**, then refresh the browser. Refreshing is necessary because an already loaded page retains its registered UI patches. Stored titles, codes, performers, and other library metadata are unchanged.

## Development and verification

From the repository root:

```bash
make setup
make check test build
make test-ui
```

Browser tests use the real Stash application with synthetic scene responses and non-explicit placeholder covers. They do not edit the library's scene metadata. Screenshots are written to `.local/screenshots/`; browser reports and traces are under `.local/` and excluded from Git.

The implementation uses Stash's `SceneCard.Image`, `SceneCard.Details`, `SceneCard`, `SceneList`, and `ScenePage` patches. Stable render wrappers adapt the existing table and wall components without duplicating Stash's source, installing DOM observers, or mounting separate React roots. These adapters depend on Stash's component structure; changes to that structure may require adapter updates.

### Code structure

| File | Responsibility |
| --- | --- |
| `jav-enhancer.yml` | Package metadata and ordered JavaScript/CSS entry points. |
| `jav-enhancer.js` | One-time registration of all features. |
| `shared.js` / `shared.css` | Metadata normalization, stable render adapters, and shared presentation. |
| `cards/grid.js` / `cards/grid.css` | Grid and home-page cards, selection, and preview overlays. |
| `cards/list.js` / `cards/list.css` | Existing table headings and performer cells. |
| `cards/wall.js` / `cards/wall.css` | Preview wall footer and metadata layout. |
| `scene-details.js` / `scene-details.css` | Detail code/title hierarchy and wrapping. |

The manifest loads shared helpers and feature modules before the registration entry point. Stash serves these files directly, so no bundler or additional runtime dependency is required. CommonJS exports allow the same modules to run in Node unit tests. Keep feature-specific presentation and patches in their own module; add shared abstractions only when multiple features need them.
