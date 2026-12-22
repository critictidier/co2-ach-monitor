/* Minimal headless Chrome driver over the DevTools protocol. Needs Node 22 or newer and nothing else. */

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export function findChrome() {
  const names = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"];
  const paths = (process.env.PATH || "").split(":").flatMap((dir) => names.map((name) => join(dir, name)));
  return [
    process.env.CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ...paths,
  ].find((path) => path && existsSync(path));
}

const firstLine = (stream, pattern) =>
  new Promise((resolve, reject) => {
    const lines = createInterface({ input: stream });
    lines.on("line", (line) => {
      const match = pattern.exec(line);
      if (match) resolve(match[1]);
    });
    lines.on("close", () => reject(new Error(`Process ended before printing ${pattern}`)));
  });

export class Browser {
  static async launch() {
    const browser = new Browser();
    browser.profile = mkdtempSync(join(tmpdir(), "co2-ach-"));
    browser.process = spawn(
      findChrome(),
      [
        "--headless=new",
        "--remote-debugging-port=0",
        `--user-data-dir=${browser.profile}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-background-timer-throttling",
        "--disable-backgrounding-occluded-windows",
        "--disable-renderer-backgrounding",
        "--hide-scrollbars",
        "--force-device-scale-factor=1",
        ...(process.env.CI ? ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"] : []),
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "pipe"] }
    );
    const url = await firstLine(browser.process.stderr, /DevTools listening on (ws:.*)/);
    browser.socket = new WebSocket(url);
    browser.pending = new Map();
    browser.pages = new Map();
    browser.next = 0;
    browser.socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.id) {
        const { resolve, reject } = browser.pending.get(message.id);
        browser.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      } else browser.pages.get(message.sessionId)?.event(message.method, message.params);
    };
    await new Promise((resolve, reject) => Object.assign(browser.socket, { onopen: resolve, onerror: reject }));
    return browser;
  }

  send(method, params = {}, sessionId) {
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  async page(url, { width = 1184, height = 1500, touch = false, timezone = "Europe/London", prepare } = {}) {
    const { browserContextId } = await this.send("Target.createBrowserContext");
    const { targetId } = await this.send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
    const page = new Page(this, sessionId, browserContextId);
    this.pages.set(sessionId, page);
    page.origin = new URL(url).origin;
    await Promise.all([
      page.send("Page.enable"),
      page.send("Runtime.enable"),
      page.send("Log.enable"),
      page.send("Network.enable"),
      page.send("Emulation.setFocusEmulationEnabled", { enabled: true }),
      page.send("Emulation.setTimezoneOverride", { timezoneId: timezone }),
      page.send("Emulation.setTouchEmulationEnabled", { enabled: touch }),
      page.resize(width, height),
    ]);
    if (prepare) await page.send("Page.addScriptToEvaluateOnNewDocument", { source: prepare });
    await page.send("Page.navigate", { url });
    return page;
  }

  async close() {
    this.socket.close();
    const ended = new Promise((done) => this.process.once("exit", done));
    this.process.kill();
    await ended;
    rmSync(this.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

class Page {
  constructor(browser, sessionId, context) {
    Object.assign(this, { browser, sessionId, context, problems: [] });
  }

  send(method, params) {
    return this.browser.send(method, params, this.sessionId);
  }

  /** Collect anything a user would find in the console, and any request leaving the host. */
  event(method, params) {
    if (method === "Runtime.exceptionThrown") {
      const { exception, text } = params.exceptionDetails;
      this.problems.push(`uncaught: ${exception?.description || exception?.value || text}`);
    } else if (method === "Runtime.consoleAPICalled" && ["error", "warning", "assert"].includes(params.type))
      this.problems.push(`console.${params.type}: ${params.args.map((a) => a.value ?? a.description).join(" ")}`);
    else if (method === "Log.entryAdded" && ["error", "warning"].includes(params.entry.level))
      this.problems.push(`log: ${params.entry.text} ${params.entry.url || ""}`);
    else if (method === "Network.requestWillBeSent" && !/^(data|blob|about):/.test(params.request.url))
      if (new URL(params.request.url).origin !== this.origin) this.problems.push(`external request: ${params.request.url}`);
  }

  async eval(expression) {
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(`${exceptionDetails.exception?.description || exceptionDetails.text}\n  in ${expression}`);
    return result.value;
  }

  async until(expression, what = expression, timeout = process.env.CI ? 25000 : 10000) {
    const end = Date.now() + timeout;
    for (;;) {
      const value = await this.eval(`(() => { try { return ${expression} } catch { return false } })()`);
      if (value) return value;
      if (this.problems.some((p) => p.startsWith("uncaught"))) throw new Error(`The page threw while waiting for ${what}`);
      if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
      await sleep(30);
    }
  }

  resize(width, height) {
    return this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  }

  mouse(type, x, y, extra = {}) {
    return this.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, ...extra });
  }

  async drag(from, to, steps = 8) {
    await this.mouse("mouseMoved", from.x, from.y, { button: "none" });
    await this.mouse("mousePressed", from.x, from.y, { buttons: 1 });
    for (let i = 1; i <= steps; i++)
      await this.mouse("mouseMoved", from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps, { buttons: 1 });
    await this.mouse("mouseReleased", to.x, to.y);
  }

  async touchDrag(from, to, steps = 8) {
    const point = (p) => [{ x: p.x, y: p.y }];
    await this.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(from) });
    for (let i = 1; i <= steps; i++)
      await this.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: point({ x: from.x + ((to.x - from.x) * i) / steps, y: from.y }),
      });
    await this.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }

  async screenshot(path, scale = 1) {
    const height = await this.eval("Math.ceil(document.documentElement.scrollHeight)");
    const width = await this.eval("innerWidth");
    const { data } = await this.send("Page.captureScreenshot", {
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width, height, scale },
    });
    writeFileSync(path, Buffer.from(data, "base64"));
  }

  async close() {
    await this.browser.send("Target.disposeBrowserContext", { browserContextId: this.context });
    this.browser.pages.delete(this.sessionId);
  }
}
