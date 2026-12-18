# Changelog

All notable changes to this plugin are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/), and this project
adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.4.0] — 2026-12-18

### Added

- 品牌行右侧常驻**版本胶囊**：显示宿主版本号的尾段（如 `rc.4`），点开是这一版的更新内容。
- 设置 → 品牌与版本新增「版本」分组：胶囊可显示或隐藏，也能直接打开本版说明。
- 更新说明正文来自 GitHub Releases，读一次后缓存在本机；版本不变就不再联网。

### Changed

- 插件更名为 `brand-deck`（品牌控制台）：由「品牌替换」与「版本说明」两个插件合并而成，
  模块 id、配置键、存储前缀、包名与仓库名全部换新。
- 品牌位能力沿用 1.3.3：文字/图片、字体族与字重、斜体、宽度与对齐、间距、深浅主题预览。

### Notes

- 名称变化等同换身份：配置按版本隔离，升级后品牌位回到宿主默认，需要重新填文字或图片。
- 合并自 `deepseek-harness-brand-replace` 1.3.3 与 `version-notes` 1.0.4，两者原有能力在本版完整保留。
