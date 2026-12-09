// 对照实测：复现附件原始回放页（tests/original）的两个缺陷。
// 仅用于定位问题来源，不作为交付验收。运行：node tests/repro-orig.mjs
//
// 原始页为 `tests/original/` 里的 index.html + app.js（附件 dist 原样留存）。
// 脚本临时组装站点目录（原页 + 原 session.json），用 Chromium 冷开并跳转。
//
// 缺陷 1：打开单个时点即 fetch 整个 /session.json（180 × 20 800 B 重复界面数据）。
// 缺陷 2：回放中点击“回放中改为上午”会直接调用 setPreference 修改订单并记录。

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIG = path.join(ROOT, 'tests', 'original');
const require = createRequire(import.meta.url);
let chromium;
try { chromium = require('playwright').chromium; }
catch { chromium = require('/opt/node-22/lib/node_modules/playwright').chromium; }

const PYTHON = fs.existsSync('/opt/python-3.12/bin/python3') ? '/opt/python-3.12/bin/python3' : 'python3';

// 组装临时站点：原始页 + 原始数据（fixture 的 session.json 留存于 tests/original/data 或 tools）
const SITE = fs.mkdtempSync(path.join(os.tmpdir(), 'orig-replay-'));
fs.mkdirSync(path.join(SITE, 'dist'), { recursive: true });
for (const f of ['index.html', 'app.js', 'lab.json']) fs.copyFileSync(path.join(ORIG, f), path.join(SITE, 'dist', f));
const dataSrc = path.join(ROOT, 'tools', 'session.json');
fs.copyFileSync(dataSrc, path.join(SITE, 'dist', 'session.json'));
fs.writeFileSync(path.join(SITE, 'dist', 'lab.json'), JSON.stringify({ delay_ms: {} }));

function startServer() {
  const port = 9000 + Math.floor(Math.random() * 500);
  const child = spawn(PYTHON, [path.join(ROOT, 'lab.py'), path.join(SITE, 'dist')], {
    env: { ...process.env, LAB_PORT: String(port), LAB_HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server start timeout')), 5000);
    child.stdout.on('data', buf => {
      const m = String(buf).match(/http:\/\/127\.0\.0\.1:\d+/);
      if (m) { clearTimeout(timer); resolve({ url: m[0], child }); }
    });
  });
}

async function transferred(page) {
  return page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const res = performance.getEntriesByType('resource');
    const size = e => (e.transferSize > 0 ? e.transferSize : e.encodedBodySize || 0);
    let total = nav ? size(nav) : 0;
    for (const e of res) if (e.name.startsWith(location.origin)) total += size(e);
    return total;
  });
}

(async () => {
  const { url, child } = await startServer();
  const browser = await chromium.launch();
  const KIB = 1024;
  try {
    // ---- 缺陷 1：冷开 + 跳 142，单次取得的字节
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(url + '/');
    await page.fill('#step', '142');
    await page.click('#old');          // 加载旧会次
    await page.click('#jump');         // 跳转
    await page.waitForTimeout(600);
    const oneShot = await transferred(page);
    console.log(`缺陷 1 单次跳转取得 ${oneShot} B (${(oneShot / KIB).toFixed(1)} KiB) ` +
      `= 整场 session.json（${fs.statSync(path.join(SITE, 'dist', 'session.json')).size} B）`);
    // 冷开三次分别跳 142/143/144 的合计
    let sum = 0;
    for (const n of [142, 143, 144]) {
      const c = await browser.newContext();
      const p = await c.newPage();
      await p.goto(url + '/');
      await p.fill('#step', String(n));
      await p.click('#old');
      await p.click('#jump');
      await p.waitForTimeout(500);
      sum += await transferred(p);
      await c.close();
    }
    console.log(`缺陷 1 三次冷开(142/143/144)合计取得 ${sum} B (${(sum / KIB).toFixed(1)} KiB)，` +
      `超过 140 KiB 上限 ${sum > 140 * KIB ? '是' : '否'}（上限 ${140 * KIB} B）`);

    // ---- 缺陷 2：回放中点击“改为上午”直接改单
    await page.click('#replay-write');
    await page.waitForTimeout(150);
    const afterWrite = await page.evaluate(() => ({
      order: document.getElementById('order').textContent,
      count: document.getElementById('replay-count').textContent,
      journal: [...document.querySelectorAll('#journal li')].map(li => li.textContent),
    }));
    console.log(`缺陷 2 回放中点击“改为上午”后：订单=${afterWrite.order}，` +
      `回放计数=${afterWrite.count}，新增日志=${afterWrite.journal.slice(-2).join(' | ')}`);
    const mutated = afterWrite.journal.some(t => t.startsWith('偏好'));
    console.log(`缺陷 2 回放写入实际改动订单：${mutated ? '是（复现）' : '否'}`);
    await ctx.close();
  } finally {
    await browser.close();
    child.kill();
    fs.rmSync(SITE, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exit(1); });
