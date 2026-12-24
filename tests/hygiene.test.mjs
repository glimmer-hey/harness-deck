import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 卫生检查：把 1.5.0 这轮清理过的坑钉住，防止回潮。
 * 这些断言都盯「源码里不该再出现什么」，比行为测试更便宜，也更难被误改绕过。
 */
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const src = readFileSync(join(root, "client.js"), "utf8");

test("已删除的死函数不再出现", () => {
  for (const name of ["inventoryService", "pluginSearchText"]) {
    assert.ok(
      !new RegExp(`function ${name}\\s*\\(`).test(src),
      `${name} 又被加回来了；它要么已废弃，要么取的是被禁止的 Loader 条目来源`
    );
  }
});

test("不再拼不存在的 release tag 链接", () => {
  assert.ok(!/releases\/tag\//.test(src), "兜底链接应指向 releases 列表页；真实 tag 带产品名前缀，拼出来会 404");
});

test("写盘失败有出口：flush 返回结果且设置页会提示", () => {
  assert.ok(/function flush\(silent\)/.test(src), "flush 应接受 silent 参数并返回是否成功");
  assert.ok(/writeFailed\(\)/.test(src), "设置页应读取写入失败原因并提示");
  assert.ok(/config\.write\.error/.test(src), "写盘失败应留一条诊断记录");
});

test("新版本检查有 TTL 缓存，且可在浮层内手动触发", () => {
  assert.ok(/UPDATE_TTL\s*=/.test(src), "缺 TTL 常量：没有它要么每次启动都联网，要么永远不检查");
  assert.ok(/async function checkLatest\(force\)/.test(src), "缺 checkLatest(force)：手动检查入口靠它");
  assert.ok(/检查更新/.test(src) && /上次检查/.test(src), "浮层底部应有「检查更新」按钮与「上次检查」提示");
});

test("启动时会触发一次新版本检查（否则命中说明缓存后发现不了新版）", () => {
  assert.ok(/checkLatest\(false\)/.test(src), "启动路径应调用 checkLatest(false)");
});

test("浮层徽标：有新版本与「更新由宿主完成」共用同一套 pill 样式，且都不可点", () => {
  assert.ok(/const pill = \(text, tone\)/.test(src), "徽标必须都走 pill 助手，避免各自一套样式");
  assert.ok(/pill\("有新版本 " \+ target, "accent"\)/.test(src), "应有「有新版本 X」徽标");
  assert.ok(/pill\("更新由宿主完成", "plain"\)/.test(src), "「更新由宿主完成」应用白色 plain 色调");
  assert.ok(!/openHostUpdate/.test(src), "该徽标只是提示，不应代点宿主元素");
  assert.ok(!/data-br-new/.test(src), "胶囊不再画圆点，提示集中在浮层徽标上");
});

test("有新版本时胶囊使用宿主主题色", () => {
  assert.ok(/chip\.style\.borderColor = "var\(--dsw-alias-state-business-primary/.test(src), "胶囊边框应改为宿主业务色");
  assert.ok(/const newest = updateKind\(\) === "upgrade"/.test(src), "胶囊只在「不降档」的更新时上色");
});

test("稳定度分档：alpha < beta < rc < 正式，降档只算可选预览", () => {
  assert.ok(/const STABILITY = \{ alpha: 1, beta: 2, rc: 3, stable: 4 \}/.test(src), "应有稳定度分档表");
  assert.ok(/function updateKind\(\)/.test(src), "应有 updateKind() 区分升级与预览");
  assert.ok(/=== "preview"/.test(src), "降档应走 preview 分支");
  assert.ok(/可选预览 /.test(src), "降档时应用「可选预览」措辞，而不是「有新版本」");
});

test("降档预览：徽标可点、能来回切、底部不再多一颗按钮", () => {
  assert.ok(/const pillAction = \(text, tone, onClick, title\)/.test(src), "可点徽标应复用同一套 pill 样式");
  assert.ok(/可选预览 " \+ latestRelease\.version \+ " · "/.test(src), "预览徽标应合并档位文字，不再单开一颗");
  assert.ok(/返回当前版/.test(src), "查看预览版后必须能回到当前版");
  assert.ok(!/" 说明"/.test(src), "底部不应再有独立的「查看 X 说明」按钮");
});

test("浮层底部单行不换行：状态文字省略、按钮各自固定宽", () => {
  assert.ok(/flex-wrap:nowrap;overflow:hidden/.test(src), "底部应禁止默认换行");
  assert.ok(/white-space:nowrap;overflow:hidden;text-overflow:ellipsis/.test(src), "状态文字过长应省略而不是折行");
});

test("扫描状态文案只有一处实现，打开与手动检查口径一致", () => {
  assert.ok(/const paintScan = \(result\)/.test(src), "状态文案应集中在一个函数里");
  const calls = (src.match(/paintScan\(result\)/g) || []).length;
  assert.ok(calls >= 2, `打开与手动检查都应调用 paintScan（实际 ${calls} 处）`);
});

test("没有完全静默的 catch：要么说明理由，要么给出可见反馈", () => {
  const empties = src.match(/catch \([\w$]+\) \{\}/g) || [];
  assert.deepEqual(empties, [], `发现 ${empties.length} 处空 catch，失败会被吞掉`);
});

test("图片处理与清除配置失败会给出可见反馈", () => {
  assert.ok(/setPickError\(/.test(src), "图片处理失败应写入提示状态");
  assert.ok(/config\.reset\.error/.test(src), "清除配置失败应留诊断");
});

test("品牌位兜底定时器被收集并在卸载时清理", () => {
  assert.ok(/const brandTimers = \[/.test(src), "重试用的 setTimeout id 应被收集");
  assert.ok(/brandTimers\.forEach\(clearTimeout\)/.test(src), "卸载清理里应清掉这些定时器");
});
