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

test("标题区只标精确档位，未安装事实写在来源行", () => {
  assert.ok(/pill\(stabilityLabel\(target\), "muted"\)/.test(src), "档位徽标应使用精确档位（内测/公测/发布候选/正式版）");
  assert.ok(!/pill\("更新由宿主完成"/.test(src), "「更新需在宿主完成」应并进来源行，不再单独占一枚徽标");
  assert.ok(/未安装，更新需在宿主完成/.test(src), "预览未安装版本时，来源行必须写明这一点");
});
test("有新版本时胶囊使用宿主主题色", () => {
  assert.ok(/chip\.style\.borderColor = "var\(--dsw-alias-state-business-primary/.test(src), "胶囊边框应改为宿主业务色");
  assert.ok(/const newest = updateKind\(\) === "upgrade"/.test(src), "胶囊只在「不降档」的更新时上色");
});

test("稳定度分档：alpha < beta < rc < 正式，降档只算可选预览", () => {
  assert.ok(/const STABILITY = \{ alpha: 1, beta: 2, rc: 3, stable: 4 \}/.test(src), "应有稳定度分档表");
  assert.ok(/function updateKind\(\)/.test(src), "应有 updateKind() 区分升级与预览");
  assert.ok(/return "preview"/.test(src), "降档应走 preview 分支");
  assert.ok(/预览 " \+ previewTarget\(\)\.version/.test(src), "降档时状态行应用「预览」措辞，而不是「有新版本」");
});

test("升级候选与预览候选分开：降档的内测版不占「有新版本」", () => {
  assert.ok(/let upgradeRelease = null/.test(src), "应单独记录升级候选");
  assert.ok(/const upgradeTarget = \(\) =>/.test(src), "应有升级候选的取值函数");
  assert.ok(/const previewTarget = \(\) =>/.test(src), "应有预览候选的取值函数");
  assert.ok(/stabilityOf\(v\) >= floor/.test(src), "升级候选的判定应按稳定度下限筛，而不是只挑最高版");
  assert.ok(/showingLatest \? up\.version : version/.test(src), "默认展示的应是升级候选，不是降档的内测版");
});

test("可点徽标用 link 档：蓝色、无下划线", () => {
  assert.ok(/tone === "link"/.test(src), "pill 应有 link 档定义");
  assert.ok(/"预览 " \+ pv\.version \+ " 说明"[\s\S]{0,60}"link"/.test(src), "预览入口应用 link 档");
  assert.ok(/\+ " 说明"[\s\S]{0,40}"link"/.test(src), "返回入口应用 link 档");
  assert.ok(!/text-decoration:underline/.test(src), "link 档不应带下划线");
});
test("返回当前版只在展示非当前版时出现，且点击后退出精确模式", () => {
  assert.ok(/const showBack = !!runningVersion && !!target && target !== runningVersion/.test(src), "只在看的不是当前安装版本时才出现返回入口");
  assert.ok(/openOverlay\(runningVersion, true\)/.test(src), "返回必须带 exact=true：不带的话自动跳转逻辑会立刻把人弹回新版，当前版说明永远打不开");
  assert.ok(/if \(result\.ok && !exact && upgradeTarget\(\)/.test(src), "自动跳新版只能在用户没指定版本时发生");
});

test("降档预览：入口可点、能来回切、底部不再多一颗按钮", () => {
  assert.ok(/const pillAction = \(text, tone, onClick, title\)/.test(src), "可点徽标应复用同一套 pill 样式");
  assert.ok(/预览 " \+ pv\.version \+ " 说明"/.test(src), "预览入口文案应直接说「预览 X 说明」");
  assert.ok(/返回当前版 " \+ \(runningVersion \|\| ""\) \+ " 说明"/.test(src), "返回入口文案应说「返回当前版 X 说明」");
  assert.ok(!/peek/.test(src), "底部不应再有独立的「查看 X 说明」按钮");
});

test("三个版本目标都能点到：当前版、新版本、预览", () => {
  assert.ok(/const showUpgradeOffer = !!up && up\.version !== target/.test(src), "看当前版时必须留着「新版本」入口，否则离开新版就回不去");
  assert.ok(/新版本 " \+ up\.version \+ " 说明"/.test(src), "新版本入口要有自己的文案");
  assert.ok(/openOverlay\(up\.version, true\)/.test(src), "新版本入口要带 exact，避免被自动跳转接管");
});
test("浮层底部单行不换行：状态文字省略、按钮各自固定宽", () => {
  assert.ok(/flex-wrap:nowrap;overflow:hidden/.test(src), "底部应禁止默认换行");
  assert.ok(/white-space:nowrap;overflow:hidden;text-overflow:ellipsis/.test(src), "状态文字过长应省略而不是折行");
});

test("发布说明里的 ### 小标题按标题渲染，不再显示原文", () => {
  assert.ok(/line\.indexOf\("### "\) === 0/.test(src), "应识别三级标题");
  assert.ok(/line\.slice\(4\)/.test(src), "三级标题应去掉 ### 前缀再渲染");
});

test("诊断写入降噪：状态没翻转就不落盘", () => {
  const guard = src.indexOf('if (want === registered) return;');
  const write = src.indexOf('diag("brand.sync"');
  assert.ok(guard > 0 && write > guard, "brand.sync 的诊断应写在状态判断之后");
});

test("打开浮层不会连发两次 releases 请求", () => {
  assert.ok(/async function fetchReleases\(force\)/.test(src), "fetchReleases 应支持强制刷新");
  assert.ok(/releasesMemo/.test(src), "应有短时记忆复用同一份列表");
  assert.ok(/fetchReleases\(force\)/.test(src), "手动检查应穿透缓存");
});

test("浮层高度只由 CSS 决定，不随内容量变化", () => {
  assert.ok(/height:53vh;max-height:53vh/.test(src), "卡片应固定 53vh（原 76vh 减 30%）");
  assert.ok(!/card\.style\.height/.test(src), "不得再写内联高度——内联值会盖掉 CSS，导致两次打开高度不一致");
  assert.ok(!/lastCardHeight/.test(src), "不应记住上次的像素高度");
  assert.ok(!/measureNatural|settleHeight/.test(src), "不应再测量或结算内容高度");
  assert.ok(!/transition:height/.test(src), "高度恒定后不需要高度过渡");
});

test("发布说明拆成中英两段，语言切换行被跳过", () => {
  assert.ok(/const splitRelease = \(body\) =>/.test(src), "应把正文拆成中英两段");
  assert.ok(/id="en-/.test(src), "应按 en- 前缀定位英文段");
  assert.ok(/\(中文\|简体中文\|English\|EN\)/.test(src), "应跳过纯文本的语言切换行");
  assert.ok(/notesLang/.test(src), "语言选择应记在配置里");
});

test("切换版本不重建外壳、正文不清空", () => {
  assert.ok(/if \(!overlayUi\) overlayUi = buildOverlayShell\(\)/.test(src), "外壳只在缺失时创建一次");
  assert.ok(/ui\.body\.style\.opacity = "0\.55"/.test(src), "切换时保留旧正文并降不透明度，避免闪空");
  assert.ok(!/openOverlay\(version, exact\) \{\s*closeOverlay\(\)/.test(src), "切换不应先关掉旧浮层");
});

test("档位只剩 muted 与 link，已死的 accent/plain 分支被删掉", () => {
  assert.ok(!/tone === "accent"/.test(src), "accent 档已无调用方，应删除");
  assert.ok(!/tone === "plain"/.test(src), "plain 档已无调用方，应删除");
  assert.ok(/tone === "link"/.test(src), "link 档仍在用");
});

test("正文排版：隐藏语言切换行、长链接压成可点入口", () => {
  assert.ok(/language-switch|中文 \| English|indexOf\("\|"\) >= 0/.test(src), "应识别并跳过语言切换行");
  assert.ok(/full changelog/i.test(src), "应识别 Full Changelog 行");
  assert.ok(/查看完整变更/.test(src), "Changelog 应压成「查看完整变更」");
});

test("关闭入口只有一处；底部条内容垂直居中", () => {
  assert.ok(!/node\("button"[^)]*"关闭"\)/.test(src), "底部不应再有「关闭」按钮，只保留右上角 ×");
  assert.ok(/padding:12px 28px;flex-wrap:nowrap/.test(src), "底部条上下内边距应相等，内容才垂直居中");
  assert.ok(!/padding:12px 28px;border-top/.test(src), "底栏不再自画通栏线，改用内缩内线");
  assert.ok(/footRule = node\("div", "flex:0 0 auto;height:1px;background:var\(--dsw-alias-border-l1,var\(--border-subtle,#ffffff14\)\);margin:0 28px"\)/.test(src), "内线与正文标题线同缩进（28px）、同色");
  assert.ok(!/padding:12px 28px 18px/.test(src), "不得再用上下不等的内边距");
});

test("切换版本只换内容，不销毁重建浮层", () => {
  assert.ok(/function buildOverlayShell\(\)/.test(src), "应先建一次壳");
  assert.ok(/function renderOverlay\(ui, version, exact\)/.test(src), "渲染应只接收壳与版本参数");
  assert.ok(/if \(!overlayUi\) overlayUi = buildOverlayShell\(\);/.test(src), "openOverlay 只在没有壳时建壳");
  assert.ok(!/function openOverlay\(version, exact\) \{\s*closeOverlay\(\);/.test(src), "openOverlay 不应先拆掉旧浮层");
  assert.ok(/overlayUi\.renderToken \+= 1; overlayUi = null;/.test(src), "关闭时应让未回来的请求作废");
});

test("浮层有无障碍语义与焦点管理", () => {
  assert.ok(/setAttribute\("role", "dialog"\)/.test(src), "浮层应声明 role=dialog");
  assert.ok(/setAttribute\("aria-modal", "true"\)/.test(src), "浮层应声明 aria-modal");
  assert.ok(/overlayPriorFocus/.test(src), "关闭后应把焦点还回原处");
});

test("扫描状态文案只有一处实现，打开与手动检查口径一致", () => {
  assert.ok(/ui\.paintScan = \(result\)/.test(src), "状态文案应集中在一个函数里");
  const calls = (src.match(/paintScan\(result\)/g) || []).length;
  assert.ok(calls >= 2, `打开与手动检查都应调用 paintScan（实际 ${calls} 处）`);
});

test("主题令牌的回退值唯一，卡片裁切圆角", () => {
  const fallbacks = new Set((src.match(/--border-subtle,#[0-9a-f]{6}/g) || []).map((m) => m.split(",")[1]));
  assert.equal(fallbacks.size, 1, `同一令牌出现多种回退值：${[...fallbacks].join(" / ")}`);
  assert.ok(/height:53vh;max-height:53vh;display:flex;flex-direction:column;overflow:hidden;border-radius:16px/.test(src), "卡片应裁切，避免分隔线顶到圆角");
});

test("正文滚动条被隐藏，卡片内所有线宽度一致", () => {
  assert.ok(/body\.id = PLUGIN_ID \+ "-notes"/.test(src), "正文滚动区需要可定位的 id");
  assert.ok(/-notes\{scrollbar-width:none/.test(src), "应隐藏 Firefox 滚动条");
  assert.ok(/-notes::-webkit-scrollbar\{width:0;height:0;\}/.test(src), "应隐藏 WebKit 滚动条");
  assert.ok(/padding:4px 28px 8px/.test(src) && /margin:0 28px/.test(src), "正文内边距与底栏内线缩进必须同为 28px");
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

test("关联服务键先试冒号（0.4 的键名），再回退旧点号", () => {
  assert.ok(/function remoteService\(name\)/.test(src), "关联服务键应集中在一处解析，便于两代键名共存");
  assert.match(src, /name\.replace\("\.", ":"\)/, "应先试冒号形式的键名（0.4 起 remote:pluginManager）");
  assert.ok(!/\.get\("remote\.pluginManager"\)/.test(src), "不要再直接写旧的点号键，0.4 之后会被移除");
});

test("主题令牌跟着 0.4 改名，且不留已消失的令牌", () => {
  assert.ok(/--dsw-alias-state-warn-primary/.test(src), "警告色应使用 0.4 的 --dsw-alias-state-warn-primary");
  assert.ok(!/--dsw-alias-state-warning-primary/.test(src), "0.4 已把该令牌改名，旧名解析不到值");
  assert.ok(!/--dsw-alias-bg-subtle/.test(src), "0.4 没有 --dsw-alias-bg-subtle，应改用 --dsw-alias-bg-layer-2");
});
