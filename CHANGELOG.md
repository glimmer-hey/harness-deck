# Changelog

All notable changes to this plugin are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/), and this project
adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.4.1] — 2026-12-19

### Changed

- **升级不再清空个人设置**：配置读取从「版本标记必须一致，否则回默认」改为「结构兼容就沿用」，只把版本标记改写成当前版本。品牌位文字与图片、三个功能开关都会原样保留；单个字段有坏值时仍由校验退回默认。
- **npm 改由 GitHub Actions 受信发布（trusted publishing）**，包带来源证明（provenance）。功能与 1.4.0 完全一致，本次只补发布链路。

### Notes

- 1.4.0 是命令行手动发布，没有来源证明；1.4.1 起走 CI（持续集成）签发。已装用户无需改任何配置。

## [1.4.0] — 2026-12-19

### Added

- **品牌位**：文字/图片、字体族与字重、斜体、宽度与对齐、间距、深浅主题预览（沿用 1.3.3）。
- **版本胶囊**：品牌行右侧常驻宿主版本胶囊（全称可折两行），点开看本版更新说明；说明正文来自 GitHub Releases，读一次后缓存在本机。
- **插件搜索**：`设置 → 插件` 页签栏里的「插件搜索」页签，按名称、模块名或描述筛选组合包；分「官方插件 · 可选 / 第三方插件 · 已启用 / 第三方插件 · 未启用」三组；每条行内可展开「N 个子插件」、启停开关、卸载（二次确认）。
- 三个功能各有独立开关：品牌位 启用/停用、版本胶囊 显示/隐藏、搜索页签 显示/隐藏；另有胶囊文字 全称/尾段。

### Changed

- 插件改名为 `harness-deck`（Harness 甲板），设置页项目名同步改为「Harness 甲板」；模块 id、配置键、存储前缀、包名与仓库名全部换新。
- 由「品牌替换」与「版本说明」两个插件合并而成。

### Notes

- 名称变化等同换身份：配置按版本隔离，升级后品牌位回到宿主默认，需要重新填文字或图片。
- 合并自 `dsh-brand-replace` 1.3.3 与 `version-notes` 1.0.4。
