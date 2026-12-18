# Harness deck (`harness-deck`)

One sidebar plugin with two jobs: replace the brand text next to the whale with your own text or image,
and keep a version chip at the right edge of the brand row that opens this release's notes. The whale
mark is left untouched and everything is reversible.

![icon](icon.svg)

## What it does

**Brand slot**

- Text or image; the image wins when both are set, and an empty form means stock appearance.
- Separate light and dark artwork, switched with the theme; one image serves both when only one is set.
- Font options for text: family, weight and italic.
- Layout: height 12–24 px, width 0–200 px (0 = shrink to content), alignment, and 0–80 px gap to the whale.
- Live preview of both themes while editing.

**Version entry**

- A chip showing the tail of the running host version (for example `rc.4`).
- Click it to open the release notes: version, pre-release badge, date, bullet list and a link to GitHub.
- No polling: a bounded retry on boot, then only the brand row itself and window focus are watched.
- Notes are cached locally, so a restart with the same version makes no request.

## Install

1. Open **Settings → Plugins**.
2. Paste the repository URL: `https://github.com/glimmer-hey/harness-deck`
3. Enable the plugin.

A local directory path works too when developing.

## Usage

Open **Settings → Harness deck**: brand, image, font, layout, preview, version and plugin-search groups, with a **restore host default** button at the bottom.

## Privacy

The only network request is a public GitHub Releases lookup for the release notes. Brand text, images
and the notes cache stay in this browser profile (localStorage).

## Compatibility

Requires DeepSeek Harness `0.2.2-rc.1` or newer; `0.2.0` and `0.2.1` have no `settings.section` slot.

## Disclaimer

Independent, unofficial plugin. Not affiliated with, endorsed or sponsored by DeepSeek. No DeepSeek
logo or brand artwork is bundled.

## License

MIT, see [LICENSE](LICENSE).
