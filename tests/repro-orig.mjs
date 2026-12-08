// 对照实测：复现附件原始发布版（tests/original）的两个缺陷。
// 仅用于证明问题来源，不作为交付验收。运行：node tests/repro-orig.mjs
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = process.env.APP_DIR ? path.resolve(process.env.APP_DIR) : path.join(ROOT, 'tests', 'original');
// 组装运行目录：旧版页面 + 数据文件（数据文件与修复版一致，取自 dist/）
const APP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orig-release-'));
for (const f of fs.readdirSync(SRC)) fs.copyFileSync(path.join(SRC, f), path.join(APP_DIR, f));
for (const f of ['notes.txt', 'r28.txt'])
  if (!fs.existsSync(path.join(APP_DIR, f))) fs.copyFileSync(path.join(ROOT, 'dist', f), path.join(APP_DIR, f));
const require = createRequire(import.meta.url);
let chromium;
try { chromium = require('playwright').chromium; }
catch { chromium = require('/opt/node-22/lib/node_modules/playwright').chromium; }
const PYTHON = fs.existsSync('/opt/python-3.12/bin/python3') ? '/opt/python-3.12/bin/python3' : 'python3';
const KIB = 1024;

async function main() {
  const server = spawn(PYTHON, ['lab.py', APP_DIR], { cwd: ROOT, env: { ...process.env, LAB_HOST: '127.0.0.1', LAB_PORT: '0' } });
  const url = await new Promise((res, rej) => {
    let buf = '';
    server.stdout.on('data', d => { buf += d; const i = buf.indexOf('\n'); if (i >= 0) res(buf.slice(0, i).trim()); });
    server.on('exit', c => rej(new Error('server exited ' + c)));
  });
  console.log(`对照对象: ${SRC}（运行目录 ${APP_DIR}）@ ${url}`);

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ acceptDownloads: true });
  await ctx.addInitScript(() => {
    const live = new Map();
    const oc = URL.createObjectURL.bind(URL), orv = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = b => { const u = oc(b); live.set(u, b.size); return u; };
    URL.revokeObjectURL = u => { live.delete(u); return orv(u); };
    window.__live = live;
  });
  const page = await ctx.newPage();
  const liveBytes = () => page.evaluate(() => [...window.__live.values()].reduce((a, b) => a + b, 0));
  let downloads = 0;
  page.on('download', () => downloads++);

  try {
    await page.goto(url);
    await page.waitForSelector('#project[data-ready="yes"]');

    // 缺陷 1：连续「打开 → 下载 → 关闭」三轮
    for (let i = 1; i <= 3; i++) {
      await page.click('#open');
      await Promise.all([page.waitForEvent('download'), page.click('#make')]);
      await page.click('#close');
      console.log(`第 ${i} 轮 下载+关窗 后, 存活下载对象合计 ${await liveBytes()} 字节 (${(await liveBytes()) / KIB} KiB)`);
    }
    const leaked = await liveBytes();
    console.log(`缺陷 1 [${leaked > 650 * KIB ? '复现' : '未复现'}] 关窗三轮后仍存活 ${leaked} 字节 (${(leaked / KIB).toFixed(1)} KiB) — 超过 650 KiB 上限`);

    // 缺陷 2：准备期间撤回，旧响应到达后仍成交；再打开还能继续下载
    await page.click('#open');
    const before = downloads;
    await Promise.all([
      page.waitForRequest(r => r.url().endsWith('/notes.txt')),
      page.click('#make'),
    ]);
    await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/withdraw')),
      page.click('#revoke'),
    ]);
    await page.waitForTimeout(1200); // 等旧响应（0.46s 延迟）落地
    console.log(`缺陷 2a [${downloads > before ? '复现' : '未复现'}] 撤回后旧响应仍生成下载: 新增下载 ${downloads - before} 次, 存活 ${await liveBytes()} 字节`);
    await page.click('#close');
    await page.click('#open');
    const before2 = downloads;
    await page.click('#make');
    await page.waitForTimeout(1200);
    console.log(`缺陷 2b [${downloads > before2 ? '复现' : '未复现'}] 撤回后再打开导出窗点击, 新增下载 ${downloads - before2} 次, 存活 ${await liveBytes()} 字节`);
  } finally {
    await browser.close();
    server.kill();
  }
}
main().catch(e => { console.error('对照脚本异常:', e); process.exit(2); });
