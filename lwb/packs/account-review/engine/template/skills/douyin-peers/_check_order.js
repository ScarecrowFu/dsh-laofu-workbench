// 校验落盘数据的顺序与置顶是否自洽。
//
// 规则（2026-12-08 实测）：主页作品列表 = 置顶在前（is_top=1，可多条）
//                             + 其余严格按 create_time 倒序。
// 所以任何一条「非置顶作品比它后面的非置顶作品更早」都说明有问题：
//   要么漏识别了置顶（时间乱序但置顶列为空），
//   要么抓错了页（整位数据错位，如秋芝2046 曾采成第二页）。
//
// 用法：node skills/douyin-peers/_check_order.js   （纯本地，不联网）

const ROOT = "/path/to/account-review";
const fs = await import("node:fs/promises");

const csv = await fs.readFile(`${ROOT}/数据/douyin-对标/视频清单.csv`, "utf8");
const lines = csv.replace(/^\ufeff/, "").trim().split("\n");
// 简易 CSV 解析（本表标题里可能有逗号，需按引号切）
function parseLine(s) {
  const out = []; let cur = ""; let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}
const head = parseLine(lines[0]);
const idx = (k) => head.indexOf(k);
const rows = lines.slice(1).map((l) => {
  const v = parseLine(l);
  return {
    seq: v[idx("序号")], name: v[idx("抖音昵称")],
    发布: v[idx("发布")], 置顶: v[idx("置顶")], 标题: v[idx("标题")],
    aweme_id: v[idx("aweme_id")],
  };
});

// 按博主分组，保持文件里的原始顺序（即接口下发的顺序）
const groups = new Map();
for (const r of rows) {
  if (!groups.has(r.seq)) groups.set(r.seq, []);
  groups.get(r.seq).push(r);
}

console.log(`共 ${rows.length} 行 / ${groups.size} 位\n`);
let bad = 0;
for (const [seq, arr] of groups) {
  const name = arr[0].name;
  const tops = arr.filter((r) => r.置顶 === "是");
  // 非置顶部分应严格倒序
  const rest = arr.filter((r) => r.置顶 !== "是");
  const inv = [];
  for (let i = 0; i + 1 < rest.length; i++) {
    if (rest[i].发布 && rest[i + 1].发布 && rest[i].发布 < rest[i + 1].发布) {
      inv.push(`${rest[i].发布} < ${rest[i + 1].发布}`);
    }
  }
  // 置顶是否都在最前
  const lastTopIdx = arr.map((r, i) => (r.置顶 === "是" ? i : -1)).filter((i) => i >= 0).pop() ?? -1;
  const firstRestIdx = arr.findIndex((r) => r.置顶 !== "是");
  const topNotFirst = lastTopIdx > firstRestIdx && firstRestIdx >= 0;

  const flag = inv.length || topNotFirst ? "!!" : "ok";
  if (flag === "!!") bad++;
  console.log(`${flag} seq${String(seq).padStart(2)} ${name}`);
  console.log(`    条数 ${arr.length} · 置顶 ${tops.length} · 最新 ${arr.reduce((a, b) => (a.发布 > b.发布 ? a : b)).发布}`);
  if (inv.length) console.log(`    非置顶时间乱序 ${inv.length} 处: ${inv.slice(0, 3).join(" ; ")}`);
  if (topNotFirst) console.log(`    置顶不在最前（最后置顶@${lastTopIdx}, 首个非置顶@${firstRestIdx}）`);
  // 重复
  const dup = arr.length - new Set(arr.map((r) => r.aweme_id)).size;
  if (dup) console.log(`    !! aweme_id 重复 ${dup}`);
}
console.log(`\n${bad ? `${bad} 位有问题` : "全部自洽"}`);