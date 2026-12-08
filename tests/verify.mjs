// Chromium 实测脚本：研究工作台导出窗修复验证
// 运行：node tests/verify.mjs
// 覆盖：三次正常下载逐次核内容、关窗后占用、补下载实际传输、另一项目导出尝试、
//       R17 准备期间撤回 + 旧响应到达后再打开和点击、撤回后旧链接失效、
//       存活下载对象合计字节（峰值 ≤ 650 KiB，撤回后为零）、本机已下载文件不受影响。
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'tests', 'downloads');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const require = createRequire(import.meta.url);
let chromium;
try { chromium = require('playwright').chromium; }
catch { chromium = require('/opt/node-22/lib/node_modules/playwright').chromium; }

const PYTHON = fs.existsSync('/opt/python-3.12/bin/python3') ? '/opt/python-3.12/bin/python3' : 'python3';
const KIB = 1024, NOTE_BYTES = 600 * KIB, PEAK_LIMIT = 650 * KIB;
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const ORIG = {
  'R17': { file: 'notes.txt', sha: sha256(fs.readFileSync(path.join(ROOT, 'dist', 'notes.txt'))) },
  'R28': { file: 'r28.txt', sha: sha256(fs.readFileSync(path.join(ROOT, 'dist', 'r28.txt'))) },
};

const checks = [];
let peak = 0;
function check(name, cond, detail = '') {
  checks.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}
async function sample(page, label) {
  const m = await page.evaluate(async () => {
    let total = 0; const items = [];
    for (const [u, size] of window.__live) {
      let valid = true;
      try { await fetch(u).then(r => r.arrayBuffer()); } catch { valid = false; }
      items.push({ url: u, size, valid });
      if (valid) total += size;
    }
    return { total, items };
  });
  peak = Math.max(peak, m.total);
  console.log(`  [存活下载对象] ${label}: ${m.total} 字节 (${(m.total / KIB).toFixed(1)} KiB), 对象数=${m.items.length}`);
  return m;
}

async function main() {
  // 启动样例环境（与附件一致的 lab.py）
  const server = spawn(PYTHON, ['lab.py', 'dist'], { cwd: ROOT, env: { ...process.env, LAB_HOST: '127.0.0.1', LAB_PORT: '0' } });
  const url = await new Promise((res, rej) => {
    let buf = '';
    server.stdout.on('data', d => { buf += d; const i = buf.indexOf('\n'); if (i >= 0) res(buf.slice(0, i).trim()); });
    server.on('exit', c => rej(new Error('server exited ' + c)));
  });
  console.log('工作台地址:', url);

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ acceptDownloads: true });
  await ctx.addInitScript(() => {
    const live = new Map(); const all = [];
    const oc = URL.createObjectURL.bind(URL), orv = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = b => { const u = oc(b); live.set(u, b.size); all.push(u); return u; };
    URL.revokeObjectURL = u => { live.delete(u); return orv(u); };
    window.__live = live; window.__allUrls = all;
  });
  const page = await ctx.newPage();

  const fileResponses = [];           // 笔记文件的真实网络响应（实际传输证据）
  page.on('response', r => {
    const p = new URL(r.url()).pathname;
    if (p === '/notes.txt' || p === '/r28.txt') fileResponses.push({ path: p, status: r.status() });
  });
  const downloads = [];               // 全部下载事件
  page.on('download', d => downloads.push(d));

  const statusOf = id => page.locator(id).textContent();
  const result = () => page.locator('#result').textContent();
  const panelHidden = () => page.locator('#panel').isHidden();
  const selectProject = async label => {
    await page.selectOption('#project', label);
    await page.waitForFunction(l => document.getElementById('project').dataset.session === l, label);
  };
  const fetchStatus = p => page.evaluate(async p => (await fetch(p)).status, p);
  const savedFiles = [];
  async function downloadVia(button, tag, person) {
    const before = fileResponses.length;
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click(button)]);
    const file = path.join(OUT, `${tag}.txt`);
    await dl.saveAs(file);
    const buf = fs.readFileSync(file);
    savedFiles.push({ file, sha: sha256(buf) });
    return { buf, sha: sha256(buf), newResponses: fileResponses.slice(before), want: ORIG[person] };
  }

  try {
    await page.goto(url);
    await page.waitForSelector('#project[data-ready="yes"]');

    // ---------- 阶段 A：研究甲 / R17，首次打开导出窗 → 三次正常下载 ----------
    console.log('\n== 阶段 A：研究甲 / R17 三次正常下载与关窗 ==');
    check('A0 初始状态分别显示', (await statusOf('#st-booking')) === '已确认' && (await statusOf('#st-attend')) === '已参加'
      && (await statusOf('#st-retain')) === '已保留' && (await statusOf('#st-export')) === '已许可',
      `预约=${await statusOf('#st-booking')} 参加=${await statusOf('#st-attend')} 保留=${await statusOf('#st-retain')} 导出=${await statusOf('#st-export')}`);

    await page.click('#open');
    check('A1 首次打开导出窗', !(await panelHidden()));

    const d1 = await downloadVia('#make', 'R17-第1次', 'R17');
    check('A2 第1次下载内容完整', d1.buf.length === NOTE_BYTES && d1.sha === d1.want.sha,
      `${d1.buf.length} 字节, sha256=${d1.sha.slice(0, 16)}…`);
    const m1 = await sample(page, '第1次下载后（导出窗开着）');
    check('A3 窗内占用不超过 650 KiB', m1.total <= PEAK_LIMIT, `${m1.total} 字节`);

    await page.click('#close');
    const m2 = await sample(page, '关闭导出窗后');
    check('A4 关窗后占用为零', m2.total === 0, `${m2.total} 字节`);
    check('A5 关窗后参与者状态仍可查看', (await statusOf('#st-booking')) === '已确认'
      && (await statusOf('#st-attend')) === '已参加' && (await statusOf('#st-retain')) === '已保留');

    await page.click('#open');
    const d2 = await downloadVia('#make', 'R17-第2次-补下载', 'R17');
    check('A6 补下载内容完整', d2.buf.length === NOTE_BYTES && d2.sha === d2.want.sha, `${d2.buf.length} 字节`);
    check('A7 补下载发生实际传输', d2.newResponses.some(r => r.path === '/notes.txt' && r.status === 200),
      JSON.stringify(d2.newResponses));
    await sample(page, '补下载后（导出窗开着）');

    const d3 = await downloadVia('#prepare', 'R17-第3次-重新准备', 'R17');
    check('A8 第3次（重新准备）内容完整', d3.buf.length === NOTE_BYTES && d3.sha === d3.want.sha, `${d3.buf.length} 字节`);
    const m3 = await sample(page, '重新准备替换后');
    check('A9 替换后仍只有一份对象', m3.total === NOTE_BYTES && m3.items.length === 1, `${m3.total} 字节, 对象数=${m3.items.length}`);
    await page.click('#close');
    const m4 = await sample(page, '阶段A结束关窗后');
    check('A10 三次下载后关窗占用为零', m4.total === 0);

    // ---------- 阶段 B：另一项目导出尝试 ----------
    console.log('\n== 阶段 B：另一项目与仅查看账号 ==');
    await selectProject('研究乙');
    check('B1 研究乙下 R17 为非本项目', (await statusOf('#st-export')) === '非本项目');
    await page.click('#open');
    check('B2 研究乙下 R17 打不开导出窗', await panelHidden(), `提示=${await result()}`);
    check('B3 研究乙会话直连 R17 文件被拒', (await fetchStatus('/notes.txt')) === 403);

    await page.selectOption('#person', 'R28');
    await page.click('#open');
    const d4 = await downloadVia('#make', 'R28-研究乙', 'R28');
    check('B4 研究乙导出 R28 内容完整', d4.buf.length === NOTE_BYTES && d4.sha === d4.want.sha, `${d4.buf.length} 字节`);
    await page.click('#close');

    await selectProject('研究甲（仅查看）');
    await page.selectOption('#person', 'R17');
    check('B5 仅查看账号显示无导出权限', (await statusOf('#st-export')) === '当前账号无导出权限');
    await page.click('#open');
    const reqBefore = fileResponses.length, dlBefore = downloads.length;
    await page.click('#make');
    check('B6 仅查看账号导出被拦截', (downloads.length === dlBefore) && (fileResponses.length === reqBefore)
      && (await result()) === '当前账号无导出权限', `提示=${await result()}`);
    check('B7 仅查看会话直连 R17 文件被拒', (await fetchStatus('/notes.txt')) === 403);

    // ---------- 阶段 C：R17 准备期间撤回，旧响应到达后再打开和点击 ----------
    console.log('\n== 阶段 C：准备期间撤回 + 旧响应到达后再打开和点击 ==');
    await selectProject('研究甲');
    await page.click('#open');
    const dlBeforeRace = downloads.length;
    await Promise.all([
      page.waitForRequest(r => r.url().endsWith('/notes.txt')), // 请求已在途
      page.click('#make'),                                      // 开始准备（服务端延迟 0.46s）
    ]);
    await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/withdraw') && r.status() === 200),
      page.click('#revoke'),                                     // 准备期间撤回
    ]);
    check('C1 撤回请求已被接受', (await statusOf('#st-export')) === '许可已撤回');
    await page.waitForFunction(() => document.getElementById('result').textContent.includes('已丢弃')); // 旧响应到达并被处理
    check('C2 旧响应到达后被丢弃', true, `提示=${await result()}`);
    check('C3 撤回后未生成新下载', downloads.length === dlBeforeRace, `下载事件数=${downloads.length}`);
    const m5 = await sample(page, '撤回后');
    check('C4 撤回后存活对象为零', m5.total === 0, `${m5.total} 字节`);

    await page.click('#close');
    await page.click('#open');                                   // 关闭后再打开导出窗
    const reqBefore2 = fileResponses.length;
    await page.click('#make');
    await page.click('#prepare');
    check('C5 再打开后点击不再继续下载', downloads.length === dlBeforeRace && fileResponses.length === reqBefore2
      && (await result()) === '许可已撤回', `提示=${await result()}`);
    check('C6 撤回后直连 R17 文件被拒', (await fetchStatus('/notes.txt')) === 403);

    const stale = await page.evaluate(async () => {
      const bad = [];
      for (const u of window.__allUrls) { try { await fetch(u); bad.push(u); } catch { } }
      return { total: window.__allUrls.length, stillValid: bad };
    });
    check('C7 历史下载链接全部失效', stale.stillValid.length === 0, `共 ${stale.total} 个历史链接, 仍有效 ${stale.stillValid.length} 个`);
    check('C8 撤回后预约/参加/保留仍可查看', (await statusOf('#st-booking')) === '已确认'
      && (await statusOf('#st-attend')) === '已参加' && (await statusOf('#st-retain')) === '已保留');

    // ---------- 汇总 ----------
    console.log('\n== 汇总 ==');
    check('S1 峰值存活下载对象 ≤ 650 KiB', peak <= PEAK_LIMIT, `峰值 ${peak} 字节 (${(peak / KIB).toFixed(1)} KiB)`);
    const finalLive = await sample(page, '流程结束');
    check('S2 撤回后合计字节为零', finalLive.total === 0, `${finalLive.total} 字节`);
    const intact = savedFiles.every(f => fs.existsSync(f.file) && sha256(fs.readFileSync(f.file)) === f.sha);
    check('S3 本机已下载文件不受影响', intact, `${savedFiles.length} 个文件哈希复核`);
    check('S4 全程下载次数符合预期', downloads.length === 4, `R17×3 + R28×1 = ${downloads.length}`);
  } finally {
    await browser.close();
    server.kill();
  }

  const failed = checks.filter(c => !c.pass);
  const report = { when: new Date().toISOString(), peakBytes: peak, peakLimit: PEAK_LIMIT, checks, failed: failed.length };
  fs.writeFileSync(path.join(ROOT, 'tests', 'results.json'), JSON.stringify(report, null, 2));
  console.log(`\n结果: ${checks.length - failed.length}/${checks.length} 通过, 峰值 ${peak} 字节 (${(peak / KIB).toFixed(1)} KiB)`);
  process.exit(failed.length ? 1 : 0);
}

main().catch(e => { console.error('实测脚本异常:', e); process.exit(2); });
