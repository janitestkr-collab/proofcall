#!/usr/bin/env node
/**
 * ProofCall Zero-Dependency Chrome CDP Visual & Functional E2E Test Suite
 *
 * Usage:
 *   node test/e2e-visual.mjs
 *   node test/e2e-visual.mjs --url https://proofcall.quiet-ledger-27a12e8884b5.workers.dev
 *
 * Guardrails:
 *   - Zero npm dependencies (uses Node 24 built-in WebSocket + fetch + child_process)
 *   - Chrome user-data-dir and TEMP honour PROOFCALL_TMP_DIR / TEMP / os.tmpdir()
 *   - Always kills Chrome & deletes temporary profile dir in finally {}
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

const DEFAULT_URL = 'https://proofcall.quiet-ledger-27a12e8884b5.workers.dev';
const DEFAULT_OUT_DIR = path.join(PROJECT_ROOT, 'docs', 'screenshots');
const SAFE_TMP_ROOT = process.env.PROOFCALL_TMP_DIR || process.env.TEMP || os.tmpdir();

function parseArgs(argv) {
  const args = { url: DEFAULT_URL, outDir: DEFAULT_OUT_DIR };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--url' && argv[i + 1]) {
      args.url = argv[i + 1];
      i += 1;
    } else if (token.startsWith('--url=')) {
      args.url = token.slice('--url='.length);
    } else if (token === '--out' && argv[i + 1]) {
      args.outDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (token.startsWith('--out=')) {
      args.outDir = path.resolve(token.slice('--out='.length));
    }
  }
  return args;
}

function findBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const exe of candidates) {
    if (fs.existsSync(exe)) return exe;
  }
  throw new Error(`No Chrome or Edge executable found in: ${candidates.join(', ')}`);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 9222;
      server.close(() => resolve(port));
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCdpTarget(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {
      // Chrome still booting
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for Chrome CDP target on port ${port}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;

      const onOpen = () => {
        ws.removeEventListener('error', onEarlyErr);
        resolve();
      };
      const onEarlyErr = (err) => {
        reject(new Error(`CDP WebSocket connection failed: ${err?.message || 'error'}`));
      };

      ws.addEventListener('open', onOpen, { once: true });
      ws.addEventListener('error', onEarlyErr, { once: true });

      ws.addEventListener('message', (event) => {
        let msg;
        try {
          msg = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (msg.id !== undefined) {
          const entry = this.pending.get(msg.id);
          if (!entry) return;
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(`CDP ${entry.method} failed: ${msg.error.message}`));
          } else {
            entry.resolve(msg.result);
          }
        } else if (msg.method) {
          const handlers = this.eventHandlers.get(msg.method);
          if (handlers) {
            for (const fn of handlers) fn(msg.params);
          }
        }
      });

      ws.addEventListener('close', () => {
        for (const [, entry] of this.pending) {
          clearTimeout(entry.timer);
          entry.reject(new Error('CDP WebSocket closed unexpectedly'));
        }
        this.pending.clear();
      });
    });
  }

  on(method, fn) {
    if (!this.eventHandlers.has(method)) this.eventHandlers.set(method, new Set());
    this.eventHandlers.get(method).add(fn);
  }

  send(method, params = {}, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error(`Cannot send ${method}: CDP socket is not open`));
        return;
      }
      const id = this.nextId;
      this.nextId += 1;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout after ${timeoutMs}ms for ${method}`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, awaitPromise = true) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise,
    });
    if (res.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Runtime evaluation exception';
      throw new Error(desc);
    }
    return res.result?.value;
  }

  async waitFor(expression, timeoutMs = 25000, label = 'condition') {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const val = await this.evaluate(`Boolean(${expression})`, false);
        if (val) return true;
      } catch {
        // Retry until timeout
      }
      await sleep(180);
    }
    throw new Error(`Timed out waiting ${timeoutMs}ms for ${label}: ${expression}`);
  }

  async click(selector) {
    const clicked = await this.evaluate(
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return { ok: false, reason: 'not-found' };
        el.scrollIntoView({ block: 'center', inline: 'center' });
        el.click();
        return { ok: true };
      })()`,
      false
    );
    if (!clicked?.ok) {
      throw new Error(`Failed to click ${selector}: ${clicked?.reason || 'unknown'}`);
    }
  }

  async captureScreenshot(filePath) {
    const { data } = await this.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
    });
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const buf = Buffer.from(data, 'base64');
    fs.writeFileSync(filePath, buf);
    return buf.length;
  }

  close() {
    try {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.close();
      }
    } catch {
      // Ignore close fault
    }
  }
}

async function removeDirWithRetry(dirPath) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      if (fs.existsSync(dirPath)) {
        fs.rmSync(dirPath, { recursive: true, force: true });
      }
      return;
    } catch {
      await sleep(250);
    }
  }
}

async function inspectLayoutMetrics(cdp) {
  return cdp.evaluate(
    `(() => {
      const rectOf = (el) => {
        const r = el.getBoundingClientRect();
        return {
          left: Math.round(r.left),
          top: Math.round(r.top),
          right: Math.round(r.right),
          bottom: Math.round(r.bottom),
          width: Math.round(r.width),
          height: Math.round(r.height),
        };
      };
      const intersects = (a, b, tol = 2) => {
        if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
        return !(
          a.right <= b.left + tol ||
          b.right <= a.left + tol ||
          a.bottom <= b.top + tol ||
          b.bottom <= a.top + tol
        );
      };

      const groups = [
        { name: 'topbar', els: [document.querySelector('.brand-cluster'), document.querySelector('.header-actions')].filter(Boolean) },
        { name: 'agent-pills', els: Array.from(document.querySelectorAll('.agent-pill')) },
        { name: 'hero-top', els: [document.querySelector('.hero-badges'), document.querySelector('.hero-proof-group')].filter(Boolean) },
        { name: 'stat-cells', els: Array.from(document.querySelectorAll('.stat-cell')) },
        { name: 'action-buttons', els: [document.querySelector('#btn-back'), document.querySelector('#btn-fade')].filter(Boolean) },
        { name: 'chain-pills', els: Array.from(document.querySelectorAll('.step-pill')) },
        { name: 'footer', els: [document.querySelector('.footer-left'), document.querySelector('.footer-right')].filter(Boolean) },
      ];

      const overlaps = [];
      for (const g of groups) {
        const rects = g.els.map((el) => ({ el, r: rectOf(el) }));
        for (let i = 0; i < rects.length; i += 1) {
          for (let j = i + 1; j < rects.length; j += 1) {
            if (intersects(rects[i].r, rects[j].r)) {
              overlaps.push({
                group: g.name,
                aIndex: i,
                bIndex: j,
                aRect: rects[i].r,
                bRect: rects[j].r,
              });
            }
          }
        }
      }

      const heroCard = document.querySelector('#hero-card');
      const heroThesis = document.querySelector('#hero-thesis');
      const footer = document.querySelector('.footer');
      const appShell = document.querySelector('.app-shell');
      const cgAttr = document.querySelector('#cg-attribution');
      const visibleWords = (appShell?.innerText || '')
        .trim()
        .split(/\\s+/)
        .filter(Boolean).length;

      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
        overlaps,
        heroThesisText: (heroThesis?.innerText || '').trim(),
        heroThesisLength: (heroThesis?.innerText || '').trim().length,
        heroCardBottomY: heroCard ? Math.round(heroCard.getBoundingClientRect().bottom) : null,
        footerBottomY: footer ? Math.round(footer.getBoundingClientRect().bottom) : null,
        mainVisibleWordCount: visibleWords,
        agentPillCount: document.querySelectorAll('.agent-pill').length,
        stepPillCount: document.querySelectorAll('.step-pill').length,
        historyRowCount: document.querySelectorAll('.history-row').length,
        attributionText: (cgAttr?.innerText || '').trim(),
        attributionHref: cgAttr?.getAttribute('href') || '',
      };
    })()`,
    false
  );
}

async function main() {
  const { url, outDir } = parseArgs(process.argv.slice(2));
  const browserExe = findBrowserExecutable();
  const port = await getFreePort();
  const runId = crypto.randomBytes(5).toString('hex');
  const userDataDir = path.join(SAFE_TMP_ROOT, `chrome-proofcall-${runId}`);

  fs.mkdirSync(SAFE_TMP_ROOT, { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  const chromeArgs = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--window-size=1440,900',
    '--force-device-scale-factor=1',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ];

  const chromeProc = spawn(browserExe, chromeArgs, {
    stdio: 'ignore',
    env: {
      ...process.env,
      TEMP: SAFE_TMP_ROOT,
      TMP: SAFE_TMP_ROOT,
    },
  });

  const pageErrors = [];
  const consoleErrors = [];
  let cdp = null;

  try {
    const wsUrl = await waitForCdpTarget(port, 15000);
    cdp = new CdpClient(wsUrl);
    await cdp.connect();

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    cdp.on('Runtime.exceptionThrown', (params) => {
      const text =
        params?.exceptionDetails?.exception?.description ||
        params?.exceptionDetails?.text ||
        'Uncaught exception';
      pageErrors.push(text);
    });

    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params?.type === 'error') {
        const msg = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        consoleErrors.push(msg || 'console.error');
      }
    });

    cdp.on('Log.entryAdded', (params) => {
      if (params?.entry?.level === 'error') {
        consoleErrors.push(`[Log] ${params.entry.text || 'browser error'}`);
      }
    });

    // Navigate & wait for live hydration
    await cdp.send('Page.navigate', { url });
    await cdp.waitFor('document.body && document.body.dataset.hydrated === "true"', 25000, 'arena hydration');

    // If cold KV has zero calls, run a live cycle automatically so all 4 views show real stamped calls
    const needsSeedTick = await cdp.evaluate(
      'Boolean(document.querySelector("#btn-back") && document.querySelector("#btn-back").disabled)',
      false
    );
    if (needsSeedTick) {
      await cdp.click('#btn-run-cycle');
      await cdp.waitFor(
        'document.querySelector("#btn-back") && !document.querySelector("#btn-back").disabled',
        35000,
        'initial live cycle stamp'
      );
    }

    await cdp.evaluate('document.fonts ? document.fonts.ready.then(() => true) : true', true);
    await sleep(500);

    // Inspect 1440x900 layout metrics
    const layout1440 = await inspectLayoutMetrics(cdp);

    // Screenshot 1: Initial 5-second Hero Arena
    const shot1Path = path.join(outDir, '01-hero-arena.png');
    const shot1Bytes = await cdp.captureScreenshot(shot1Path);

    // Quick 1280x800 zero-overlap & zero-overflow check (then restore 1440x900)
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await sleep(200);
    const layout1280 = await inspectLayoutMetrics(cdp);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await sleep(200);

    // Screenshot 2: Click BACK — Simulate on Mainnet (Free)
    await cdp.click('#btn-back');
    await cdp.waitFor(
      'document.querySelector("#action-result-ribbon")?.dataset?.mode === "back" && document.querySelector("#action-result-ribbon")?.dataset?.state === "done"',
      35000,
      'BACK Mainnet simulation result'
    );
    await sleep(450);
    const backRibbonText = await cdp.evaluate(
      '(document.querySelector("#action-result-ribbon")?.innerText || "").trim()',
      false
    );
    const shot2Path = path.join(outDir, '02-live-cycle-back-sim.png');
    const shot2Bytes = await cdp.captureScreenshot(shot2Path);

    // Screenshot 3: Click 5-Step Tool-Chain Pill -> Provenance Drawer + Live Verify
    await cdp.click('.step-pill[data-step="1"]');
    await cdp.waitFor(
      'document.querySelector("#provenance-drawer")?.classList.contains("open") && document.querySelector("#verify-card")?.dataset?.verifyState === "done"',
      25000,
      'Provenance drawer live verification'
    );
    await sleep(450);
    const verifySummaryText = await cdp.evaluate(
      '(document.querySelector("#verify-badges")?.innerText || "").trim()',
      false
    );
    const shot3Path = path.join(outDir, '03-provenance-drawer.png');
    const shot3Bytes = await cdp.captureScreenshot(shot3Path);

    // Screenshot 4: FADE Blink Counter-Vow + Drawer x402 Sandbox (200) & MCP tools/list
    await cdp.click('#btn-close-drawer');
    await sleep(250);
    await cdp.click('#btn-fade');
    await cdp.waitFor(
      'document.querySelector("#action-result-ribbon")?.dataset?.mode === "fade" && document.querySelector("#action-result-ribbon")?.dataset?.state === "done"',
      25000,
      'FADE Solana Blink counter-vow'
    );
    const fadeRibbonText = await cdp.evaluate(
      '(document.querySelector("#action-result-ribbon")?.innerText || "").trim()',
      false
    );

    await cdp.click('#btn-open-protocols');
    await cdp.waitFor(
      'document.querySelector("#provenance-drawer")?.classList.contains("open") && !document.querySelector("#panel-protocols")?.hidden',
      10000,
      'x402 & MCP drawer tab open'
    );
    await cdp.click('#btn-test-x402-sandbox');
    await cdp.click('#btn-test-mcp');
    await cdp.waitFor(
      'document.querySelector("#x402-status-line")?.dataset?.x402Sandbox === "done" && document.querySelector("#mcp-status-line")?.dataset?.mcpState === "done"',
      25000,
      'x402 Sandbox 200 and MCP tools/list results'
    );
    await sleep(450);
    const shot4Path = path.join(outDir, '04-fade-blink-x402.png');
    const shot4Bytes = await cdp.captureScreenshot(shot4Path);

    const screenshots = [
      { name: '01-hero-arena.png', path: shot1Path, bytes: shot1Bytes },
      { name: '02-live-cycle-back-sim.png', path: shot2Path, bytes: shot2Bytes },
      { name: '03-provenance-drawer.png', path: shot3Path, bytes: shot3Bytes },
      { name: '04-fade-blink-x402.png', path: shot4Path, bytes: shot4Bytes },
    ];

    const failures = [];
    if (pageErrors.length > 0) failures.push(`Uncaught page errors: ${pageErrors.join(' | ')}`);
    if (consoleErrors.length > 0) failures.push(`Console errors: ${consoleErrors.join(' | ')}`);
    if (layout1440.horizontalOverflow) failures.push(`1440x900 horizontal overflow (${layout1440.scrollWidth} > ${layout1440.viewport.width})`);
    if (layout1280.horizontalOverflow) failures.push(`1280x800 horizontal overflow (${layout1280.scrollWidth} > ${layout1280.viewport.width})`);
    if (layout1440.overlaps.length > 0) failures.push(`1440x900 element overlaps detected: ${layout1440.overlaps.length}`);
    if (layout1280.overlaps.length > 0) failures.push(`1280x800 element overlaps detected: ${layout1280.overlaps.length}`);
    for (const s of screenshots) {
      if (!fs.existsSync(s.path) || s.bytes <= 20480) {
        failures.push(`Screenshot ${s.name} missing or <= 20KB (${s.bytes} bytes)`);
      }
    }

    const report = {
      ok: failures.length === 0,
      url,
      pageErrors,
      consoleErrors,
      layout1440,
      layout1280: {
        viewport: layout1280.viewport,
        horizontalOverflow: layout1280.horizontalOverflow,
        overlapsCount: layout1280.overlaps.length,
        heroCardBottomY: layout1280.heroCardBottomY,
        footerBottomY: layout1280.footerBottomY,
      },
      interactions: {
        backRibbonText,
        verifySummaryText,
        fadeRibbonText,
      },
      screenshots,
      failures,
    };

    console.log(JSON.stringify(report, null, 2));
    if (failures.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    if (cdp) {
      try {
        await cdp.send('Browser.close', {}, 2500);
      } catch {
        // Ignore if already disconnected
      }
      cdp.close();
    }
    try {
      chromeProc.kill('SIGKILL');
    } catch {
      // Process already exited
    }
    await sleep(350);
    await removeDirWithRetry(userDataDir);
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, fatalError: err?.stack || String(err) }, null, 2));
  process.exit(1);
});
