# Harness deck (`harness-deck`)

Three small things in one plugin: replace the brand text next to the whale with your own text or image,
keep a version chip at the right edge of the brand row that opens release notes — **the newest release's
notes come first when it is not installed yet**, with a badge saying the update itself happens in the host —
and add a **plugin search** tab to the Plugins page (filter, sort, jump to details). Settings holds five
groups: brand, typography, version, plugin search and diagnostics. The whale mark is left untouched and
everything is reversible.

![icon](icon.svg)

## What it does

**Brand slot**

- Text or image; the image wins when both are set, and an empty form means stock appearance.
- Separate light and dark artwork, switched with the theme; one image serves both when only one is set.
- Font options for text: family, weight and italic.
- Layout: height 12–24 px, width 0–200 px (0 = shrink to content), alignment, and 0–80 px gap to the whale.
- Live preview of both themes while editing.

**Version entry**

- A chip showing the running host version, full form by default (wrapped over two lines, e.g. `0.3.0` / `rc.4`); it can be switched to the tail only.
- Click it to open the release notes: version, pre-release badge, date, bullet list and a link to GitHub.
- No polling: a bounded retry on boot, then only the brand row itself and window focus are watched.
- Notes are cached locally, so a restart with the same version makes no request.
- Release notes follow the newest release: when a newer release exists but is not installed, the overlay shows **that** release's notes and flags the newer release on the title (like an app store); otherwise it shows the installed version's notes. The latest release is checked at most once per 6 hours, or immediately from the overlay's "Check now" button, which also shows when the last check ran. A plain "Updated by the host" badge marks that the update itself happens in the host: this plugin only scans and shows, never updates and never clicks host controls.

**Plugin search**

- The `Plugins` page tab groups every bundle into official-but-optional, third-party enabled, and third-party disabled.
- Type to filter by bundle name, sub-plugin module name or description.
- Each row shows "N sub-plugins" and expands into the full list with per-plugin state.
- Toggle bundles or single sub-plugins; uninstalling asks for confirmation.
- Scope (all / enabled only) and order (name / state), plus `Esc` to clear the search box.
- "Details" jumps to the host's plugin page, where install and update live.
- The whole tab can be hidden from the settings section.

## Install

1. Open **Settings → Plugins**.
2. Paste the repository URL: `https://github.com/glimmer-hey/harness-deck`
3. Enable the plugin.

You can also `npm i harness-deck` or search for `harness-deck` in the plugin market. For local development
point the profile at the source directory with a `file:` dependency — npm only carries the public release.

## Usage

Open **Settings → Harness deck**: four groups plus diagnostics.

| Group | Contains |
|---|---|
| Brand | brand slot on/off, text, light and dark artwork, image fit |
| Typography | font family, weight, italic, height, width, alignment, gap, with a live preview |
| Version | chip visibility, full or tail label, release notes, newer-release shortcut |
| Plugin search | show or hide the search tab |
| Diagnostics | plugin and host version, the last 10 diagnostic events, clear button |

A **restore host default** button sits at the bottom.

## Privacy

The only network access is a read-only public GitHub Releases lookup, used for the release notes and the
newer-version check: once per 6 hours at most, or right away when you press "Check now". Brand text,
images and the caches stay in this browser profile (localStorage).

## Updating

Public releases are published to npm by GitHub Actions with trusted publishing and a provenance
attestation; update through the plugin manager. A local `file:` install just needs a page refresh after
the source changes.

## Compatibility

- Lower bound: `0.2.2-rc.1`. Releases `0.2.0` and `0.2.1` have no `settings.section` slot.
- Upper bound: `< 0.5.0-0`. Minor-version ceiling, so `0.4.x` release candidates stay usable; `0.5.0` needs a fresh check.
- Verified baseline: `0.4.0-rc.1`, with the brand slot, version chip and plugin search all checked on a real host.
- 0.4 differences: the associated service key is tried as `remote:pluginManager` first with the old dotted key as fallback, the warning colour uses `--dsw-alias-state-warn-primary`, and the overlay background, text and rules fall back through host tokens instead of staying dark-only.

`package.json`'s `engines` field is the source of truth.

## Troubleshooting

- Settings change but nothing happens in the UI: read `harness-deck.diag` in localStorage — the last 40 registration events and the raw error (event names and errors only, never your brand text or image).
- `1.4.1` shipped without the brand component; upgrade to `1.4.2` or newer.
- Since `1.4.1` the configuration survives version bumps, so text, images and switches are kept.

## Disclaimer

Independent, unofficial plugin. Not affiliated with, endorsed or sponsored by DeepSeek. No DeepSeek
logo or brand artwork is bundled.

## License

MIT, see [LICENSE](LICENSE).
