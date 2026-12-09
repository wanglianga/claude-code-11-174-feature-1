// Chromium 实测：访谈工作台 · 只读回放 + 可操作本地原型
// 运行：node tests/verify.mjs
//
// 口径：
//   * “实际取得的回放资料” = 页面实际传输的字节，取自 PerformanceResourceTiming
//     的 transferSize（无则 encodedBodySize）；统计导航文档 + 所有同源资源
//     （index.html / app.js / sessions.json / replay-index.json）。三次冷开各自新建
//     browser context（禁用缓存），逐次计量后求和。
//   * “画面稳定” = 连续两次采样（间隔 350ms）场景文本完全一致且无在途请求。
//   * “还原时实际应用的动作数” = 从最近检查点逐个 apply 的动作数。
//
// 覆盖：
//   A. 三次冷开长会次，分别跳 142 / 143 / 144，合计取得 ≤ 140 KiB；逐次记录
//      画面内容、取得字节、应用动作数。
//   B. 回放中实际点击“改期”按钮 + 返回原型复核：原订单与会次历史保持原样。
//   C. 实际完成一轮新原型任务（目录→误入配件→返回→M17→上午改晚间→完成→退出），
//      回放其真实动作，核对退出后无新增。
//   D. 主持提示 / 本人解释另记，不进入动作日志。
//   E. 相邻三动作连续复核（142/143/144 同一次会话内），字节不重复累计。

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'tests', 'shots');
fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

const require = createRequire(import.meta.url);
let chromium;
try {
  chromium = require('playwright').chromium;
} catch {
  chromium = require('/opt/node-22/lib/node_modules/playwright').chromium;
}

const PYTHON = fs.existsSync('/opt/python-3.12/bin/python3') ? '/opt/python-3.12/bin/python3' : 'python3';
const KIB = 1024;
const LIMIT = 140 * KIB; // 143360 字节

const results = [];
function check(id, ok, detail) {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} — ${detail}`);
}

async function startServer() {
  const port = 8000 + Math.floor(Math.random() * 900);
  const child = spawn(PYTHON, [path.join(ROOT, 'lab.py'), 'dist'], {
    env: { ...process.env, LAB_PORT: String(port), LAB_HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server start timeout')), 5000);
    child.stdout.on('data', buf => {
      const m = String(buf).match(/http:\/\/127\.0\.0\.1:\d+/);
      if (m) { clearTimeout(timer); resolve(m[0]); }
    });
    child.stderr.on('data', buf => process.env.LAB_VERBOSE && console.error('[srv]', String(buf)));
  });
  return { url, child };
}

// 页面传输字节：导航文档 + 所有同源资源
async function transferred(page) {
  return page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const res = performance.getEntriesByType('resource');
    const size = e => e.transferSize > 0 ? e.transferSize : (e.encodedBodySize || 0);
    const items = [];
    let total = 0;
    if (nav) { const b = size(nav); total += b; items.push({ name: 'index.html', bytes: b }); }
    for (const e of res) {
      if (e.name.startsWith(location.origin)) {
        const b = size(e);
        total += b;
        items.push({ name: e.name.slice(location.origin.length) || '/', bytes: b, kind: e.initiatorType });
      }
    }
    return { total, items, resourcesOnly: items.filter(i => i.kind && i.kind !== 'navigation').reduce((a, b) => a + b.bytes, 0) };
  });
}

async function sceneText(page, sel) {
  return (await page.locator(sel).innerText()).replace(/\s+/g, ' ').trim();
}

// 等待画面稳定：两次采样一致 + 无在途请求
async function waitStable(page, sel) {
  let prev = null;
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(350);
    const cur = await sceneText(page, sel);
    const busy = await page.evaluate(() => performance.getEntriesByType('resource')
      .filter(e => e.responseEnd === 0).length);
    if (cur === prev && busy === 0) return { text: cur, ticks: i + 1 };
    prev = cur;
  }
  return { text: prev, ticks: 30 };
}

async function coldOpen(browser, url, session, step) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const q = `/?mode=replay&session=${encodeURIComponent(session)}&step=${encodeURIComponent(step)}`;
  await page.goto(url + q);
  await page.waitForFunction(() => !!window.workbench, null, { timeout: 10000 });
  return { ctx, page };
}

(async () => {
  const { url, child } = await startServer();
  const browser = await chromium.launch();
  try {
    // ---------------------------------------------------------------- A
    console.log(`\n== A. 三次冷开长会次：142 / 143 / 144，合计 ≤ 140 KiB ==`);
    const pts = [142, 143, 144];
    let budgetSum = 0, resourcesSum = 0;
    const perPoint = [];
    for (const n of pts) {
      const { ctx, page } = await coldOpen(browser, url, 'long-archive', n);
      const stable = await waitStable(page, '#rp-view');
      const meta = await page.evaluate(() => ({
        applied: window.workbench.replay.log().at(-1).applied,
        checkpoint: window.workbench.replay.log().at(-1).checkpoint,
        position: window.workbench.replay.position(),
        state: window.workbench.replay.state(),
        cum: window.workbench.replay.totalBytes(),
      }));
      const tx = await transferred(page);
      await page.screenshot({ path: path.join(OUT_DIR, `cold-${n}.png`), fullPage: true });
      budgetSum += tx.total;
      resourcesSum += tx.resourcesOnly;
      perPoint.push({ n, text: stable.text, applied: meta.applied, checkpoint: meta.checkpoint,
        bytes: tx.total, resources: tx.resourcesOnly, items: tx.items, ticks: stable.ticks, state: meta.state });
      console.log(`  #${n}: 画面「${stable.text}」 应用 ${meta.applied} 动作（检查点 ${meta.checkpoint}）` +
        ` 取得 ${tx.total} B（其中回放资料 ${tx.resourcesOnly} B），稳定于第 ${stable.ticks} 次采样`);
      await ctx.close();
    }
    check('A1', perPoint[0].state.pref === '上午' && perPoint[0].state.model === 'M17' && perPoint[0].state.view === '目录',
      `第 142 动作画面 = 目录·M17·上午`);
    check('A2', perPoint[1].state.pref === '晚间' && perPoint[1].state.view === '订单',
      `第 143 动作画面 = 订单·M17·晚间`);
    check('A3', perPoint[2].state.view === '完成' && perPoint[2].state.pref === '晚间',
      `第 144 动作画面 = 完成·M17·晚间`);
    check('A4', perPoint[0].applied === 2 && perPoint[1].applied === 3 && perPoint[2].applied === 4,
      `还原实际应用动作数 = 2 / 3 / 4（自检查点 140）`);
    check('A5', budgetSum <= LIMIT, `三次冷开合计取得 ${budgetSum} B ≤ ${LIMIT} B（140 KiB）`);
    check('A6', resourcesSum <= LIMIT, `其中回放资料合计 ${resourcesSum} B ≤ ${LIMIT} B`);

    // ---------------------------------------------------------------- E
    console.log(`\n== E. 相邻三动作连续复核（同一会话内） ==`);
    const { ctx: ctxE, page: pageE } = await coldOpen(browser, url, 'long-archive', 142);
    await waitStable(pageE, '#rp-view');
    for (const n of [143, 144]) {
      await pageE.evaluate(n => window.workbench.replay.jump(n), n);
      await waitStable(pageE, '#rp-view');
    }
    const eLog = await pageE.evaluate(() => window.workbench.replay.log());
    const eCum = await pageE.evaluate(() => window.workbench.replay.totalBytes());
    check('E1', eLog.map(e => e.applied).join(',') === '2,3,4', `连续复核应用动作数 = ${eLog.map(e => e.applied).join(',')}`);
    check('E2', eLog.slice(1).every(e => e.bytes === 0), `第 143/144 步不重复取资料（缓存命中，新增 0 B）`);
    check('E3', eCum <= LIMIT, `同一会话累计取得 ${eCum} B ≤ 140 KiB`);
    await ctxE.close();

    // ---------------------------------------------------------------- B
    console.log(`\n== B. 回放中实际点击改期 + 返回原型复核：原订单与会次不变 ==`);
    const { ctx: ctxB, page: pageB } = await coldOpen(browser, url, 'long-archive', 143);
    await waitStable(pageB, '#rp-view');
    const protoBefore = await pageB.evaluate(() => window.workbench.prototype.state());
    const roundListBefore = await pageB.evaluate(() => [...document.querySelectorAll('#rp-session option')].map(o => o.value));
    const replayedSnapshot = await pageB.evaluate(() => JSON.stringify(window.workbench.replay.log()));

    // 实际点击“改为上午”（回放里是旧按钮，可能再次改单）
    await pageB.locator('#rp-act-morning').click();
    await pageB.locator('#rp-confirm-yes').click();
    await pageB.waitForTimeout(200);
    const afterWriteProto = await pageB.evaluate(() => window.workbench.prototype.state());
    const afterWriteOpts = await pageB.evaluate(() => [...document.querySelectorAll('#rp-session option')].map(o => o.value));
    const blocked = await pageB.evaluate(() => [...document.querySelectorAll('#rp-log li')].map(li => ({
      text: li.textContent, blocked: li.dataset.blocked })).filter(x => x.blocked));

    // 返回原型复核订单
    await pageB.locator('#rp-act-back').click();
    await pageB.waitForTimeout(200);
    const afterBack = await pageB.evaluate(() => window.workbench.prototype.state());
    const actCount = await pageB.evaluate(() => window.workbench.prototype.actions().length);
    const protoScene = await sceneText(pageB, '#proto-view');
    await pageB.screenshot({ path: path.join(OUT_DIR, 'replay-write-blocked.png'), fullPage: true });

    check('B1', JSON.stringify(afterWriteProto) === JSON.stringify(protoBefore),
      `点击回放“改为上午”后原型订单不变（仍 ${afterWriteProto.model || '未选'}·${afterWriteProto.pref}）`);
    check('B2', blocked.some(x => x.text.includes('只读拦截')), `回放写入被只读拦截并留痕：${blocked.map(x => x.text).join(' / ') || '无'}`);
    check('B3', JSON.stringify(afterBack) === JSON.stringify(protoBefore), `返回原型复核后订单仍为 ${afterBack.model || '未选'}·${afterBack.pref}`);
    check('B4', actCount === 0, `原型未因回放产生任何动作记录（${actCount} 条）`);
    check('B5', JSON.stringify(roundListBefore) === JSON.stringify(afterWriteOpts), `会次列表未因回放写入而改变`);
    check('B6', blocked.length > 0 && blocked.every(x => x.blocked === 'yes' && x.text.includes('未施加')),
      `每次回放写入点击都被只读拦截（共 ${blocked.length} 次，均标注“未施加”）`);
    check('B7', protoScene.includes('未选择型号') || protoScene.includes('M17'), `原型复核画面：${protoScene}`);
    await ctxB.close();

    // ---------------------------------------------------------------- C
    console.log(`\n== C. 实际完成一轮新原型任务并回放，核对退出后无新增 ==`);
    const { ctx: ctxC, page: pageC } = await coldOpen(browser, url, 'new-round', 0);
    await pageC.evaluate(() => window.workbench.modes.setMode('prototype'));
    const seq = [
      ['act-entry'], ['act-accessory'], ['act-back'], ['act-m17'], ['act-evening'], ['act-done'],
    ];
    for (const [id] of seq) { await pageC.locator('#' + id).click(); }
    // 另记主持提示 / 本人解释
    await pageC.fill('#note-hint', '请确认送达偏好');
    await pageC.fill('#note-explanation', '晚饭后才方便收，改到晚间');
    await pageC.locator('#note-add').click();
    // 某节点后退出
    await pageC.locator('#act-exit').click();
    const liveActions = await pageC.evaluate(() => window.workbench.prototype.actions());
    const liveState = await pageC.evaluate(() => window.workbench.prototype.state());
    const recFlag = await pageC.evaluate(() => window.workbench.prototype.recording());
    const savedId = await pageC.evaluate(() => window.workbench.prototype.savedId());
    const notes = await pageC.evaluate(() => window.workbench.prototype.notes());
    const journal = await pageC.evaluate(() => [...document.querySelectorAll('#proto-journal li')].map(li => li.textContent));

    // 退出后尝试再点（按钮应禁用，点击无效）
    const disabledAfterExit = await pageC.evaluate(() => ({
      entry: document.getElementById('act-entry').disabled,
      evening: document.getElementById('act-evening').disabled,
      note: document.getElementById('note-add').disabled,
    }));
    await pageC.evaluate(() => window.workbench.prototype.actions().length); // 只读
    await pageC.waitForTimeout(100);

    check('C1', recFlag === false, `退出后 recording=false`);
    check('C2', liveActions.map(a => a[0]).join('>') === 'enter>error>back>model>order>done>exit',
      `本轮动作序列 = ${liveActions.map(a => a[0]).join('>')}`);
    check('C3', liveState.pref === '晚间' && liveState.model === 'M17' && liveState.view === '完成',
      `末态 = 完成·M17·晚间`);
    check('C4', disabledAfterExit.entry && disabledAfterExit.evening && disabledAfterExit.note,
      `退出后操作按钮均禁用（动作/说明不再新增）`);
    check('C5', notes.some(n => n.role === '主持') && notes.some(n => n.role === '本人') && notes.every(n => !liveActions.some(a => a[0] === n.role)),
      `主持/本人说明另记（${notes.length} 条），不与动作混淆`);

    // 回放刚记录的真实动作
    await pageC.evaluate(() => window.workbench.modes.setMode('replay'));
    const totalBeforeReplay = await pageC.evaluate(() => window.workbench.prototype.actions().length);
    await pageC.evaluate(id => {
      document.getElementById('rp-session').value = id;
      document.getElementById('rp-session').dispatchEvent(new Event('change'));
    }, savedId);
    await pageC.waitForTimeout(300);
    const rpTotal = await pageC.evaluate(() => document.getElementById('rp-meta').textContent);
    // 逐动作核对真实记录
    const steps = [];
    for (let n = 1; n <= liveActions.length; n++) {
      await pageC.evaluate(n => window.workbench.replay.jump(n), n);
      await pageC.waitForTimeout(120);
      steps.push({
        n,
        scene: (await pageC.locator('#rp-view').innerText()).replace(/\s+/g, ' ').trim(),
        label: await pageC.locator('#rp-view h3').innerText(),
        applied: (await pageC.evaluate(() => window.workbench.replay.log().at(-1).applied)),
      });
    }
    const totalAfterReplay = await pageC.evaluate(() => window.workbench.prototype.actions().length);
    const localBytes = await pageC.evaluate(() => window.workbench.replay.totalBytes());

    check('C6', rpTotal.includes(savedId), `回放所选会次 = ${savedId}`);
    check('C7', steps.length === liveActions.length && totalAfterReplay === totalBeforeReplay,
      `回放真实动作 ${steps.length} 个，原型动作数保持 ${totalBeforeReplay}`);
    check('C8', localBytes === 0, `回放本地新会次取得 0 字节（无整场下载）`);
    check('C9', steps.at(-1).scene.includes('完成') && steps.at(-1).scene.includes('晚间'),
      `回放末动作画面 = ${steps.at(-1).scene}`);
    // 本轮只有 7 个动作（<检查点间隔 10），最近检查点恒为 0，故第 n 步应用 n 个动作。
    const journalLabels = journal.map(j => j.split('→').pop().trim());
    check('C10', steps.every((s, i) => s.applied === i + 1) &&
      steps.every((s, i) => journalLabels[i] === s.label) && localBytes === 0,
      `真实动作逐条还原：第 n 步应用 n 动作、画面与原型日志标签一致、0 字节下载`);
    await pageC.screenshot({ path: path.join(OUT_DIR, 'new-round.png'), fullPage: true });
    await ctxC.close();

    // ---------------------------------------------------------------- 数据完整性
    console.log(`\n== F. 回放数据完整性 ==`);
    const idx = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist', 'replay-index.json'), 'utf8'));
    const rebuilt = (() => {
      let st = { model: idx.initial[0], pref: idx.initial[1], view: idx.initial[2] };
      const labels = [];
      for (const [kind, arg] of idx.actions) {
        if (kind === 'model') { st = { model: arg, pref: '上午', view: '目录' }; }
        else if (kind === 'order') { st = { ...st, pref: arg, view: '订单' }; }
        else if (kind === 'done') { st = { ...st, view: '完成' }; }
        else if (kind === 'enter' || kind === 'back') { st = { ...st, view: '目录' }; }
        else if (kind === 'error') { st = { ...st, view: '配件' }; }
        labels.push(stateLabel(st));
      }
      return labels;
    })();
    function stateLabel(s) {
      const { model, pref, view } = s;
      if (view === '完成') return `完成 · ${model} · ${pref}`;
      if (view === '订单') return `订单 · ${model} · ${pref}`;
      if (view === '配件') return `配件 · 保护套 · ${pref}`;
      if (model === 'M17') return `目录 · ${model} · ${pref}`;
      if (model) return `浏览 · ${model} · ${pref}`;
      return '目录 · 上午';
    }
    const shaFull = s => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
    check('F1', idx.total === 180 && idx.actions.length === 180, `长会次 180 动作`);
    check('F2', shaFull(rebuilt.join('\n')) === idx.integrity.sha256,
      `索引完整性 SHA-256 匹配：还原全部 ${rebuilt.length} 动作，第 142/143/144 = ${rebuilt[141]} / ${rebuilt[142]} / ${rebuilt[143]}`);
    check('F3', idx.checkpoints['140'] && idx.checkpoints['150'], `检查点覆盖 140 / 150`);
  } finally {
    await browser.close();
    child.kill();
  }

  // 汇总
  const passed = results.filter(r => r.ok).length;
  console.log(`\n合计 ${passed}/${results.length} 项通过`);
  const report = {
    generatedAt: new Date().toISOString(),
    limitBytes: LIMIT,
    points: results,
  };
  fs.writeFileSync(path.join(ROOT, 'tests', 'verify-output.txt'),
    results.map(r => `${r.ok ? 'PASS' : 'FAIL'} ${r.id} — ${r.detail}`).join('\n') + `\n\n合计 ${passed}/${results.length}\n`);
  fs.writeFileSync(path.join(ROOT, 'tests', 'results.json'), JSON.stringify(report, null, 2));
  process.exit(passed === results.length ? 0 : 1);
})().catch(err => { console.error(err); process.exit(2); });
