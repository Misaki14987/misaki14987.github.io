import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

const baseUrl = process.argv.find((argument) => argument.startsWith("http"))
  ?? "http://127.0.0.1:4321";
const profile = await mkdtemp(join(tmpdir(), "blog-theme-check-"));
const chrome = spawn(process.env.CHROME_BIN || "google-chrome", [
  "--headless",
  "--disable-gpu",
  "--no-sandbox",
  "--remote-debugging-port=0",
  `--user-data-dir=${profile}`,
  "about:blank",
], { stdio: ["ignore", "ignore", "pipe"] });

const timeout = (ms) => new Promise((_, reject) =>
  setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms).unref());

const debuggerUrl = Promise.race([
  new Promise((resolve, reject) => {
    let output = "";
    chrome.stderr.setEncoding("utf8");
    chrome.stderr.on("data", (chunk) => {
      output += chunk;
      const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) resolve(match[1]);
    });
    chrome.once("error", reject);
    chrome.once("exit", (code) => reject(new Error(`Chrome exited with ${code}`)));
  }),
  timeout(10_000),
]);

let socket;

try {
  socket = new WebSocket(await debuggerUrl);
  await Promise.race([
    new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    }),
    timeout(5_000),
  ]);

  let nextId = 0;
  const pending = new Map();
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (!message.id) return;
    const callback = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) callback.reject(new Error(message.error.message));
    else callback.resolve(message.result);
  });

  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });

  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Page.enable", {}, sessionId);
  await send("Network.enable", {}, sessionId);
  await send("Network.setBlockedURLs", { urls: ["https://events.vercount.one/*"] }, sessionId);
  await send("Emulation.setEmulatedMedia", {
    media: "screen",
    features: [
      { name: "prefers-color-scheme", value: "light" },
      { name: "prefers-reduced-motion", value: "no-preference" },
    ],
  }, sessionId);

  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
    }, sessionId);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };

  const waitFor = async (expression, expected) => {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      try {
        if (await evaluate(expression) === expected) return;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Expected ${expression} to equal ${JSON.stringify(expected)}`);
  };

  const colorScheme = "getComputedStyle(document.documentElement).colorScheme";
  const toggle = "document.querySelector('[data-edition-toggle]')";
  await send("Page.navigate", { url: `${baseUrl}/` }, sessionId);
  await waitFor("document.readyState", "complete");
  await waitFor(colorScheme, "light");
  await evaluate(`${toggle}.click()`);
  await waitFor(colorScheme, "dark");

  await evaluate(`
    document.addEventListener("astro:page-load", () => { window.articleOpened = true; }, { once: true });
    document.querySelector('main a[href^="/posts/"]').click();
  `);
  await waitFor("window.articleOpened && location.pathname.startsWith('/posts/') && !!document.querySelector('article h1')", true);
  await waitFor(colorScheme, "dark");
  console.log("Night edition persists across client navigation");

  await send("Page.navigate", { url: `${baseUrl}/#articles` }, sessionId);
  await waitFor("location.hash", "#articles");
  await waitFor("document.readyState", "complete");
  await waitFor(colorScheme, "dark");
  await waitFor("Math.abs(document.querySelector('#articles').getBoundingClientRect().top) < 120", true);
  console.log("Night edition persists on reload and the section anchor is visible");

  await send("Emulation.setDeviceMetricsOverride", {
    width: 360,
    height: 800,
    deviceScaleFactor: 1,
    mobile: true,
  }, sessionId);
  await waitFor("window.innerWidth", 360);
  await waitFor("document.documentElement.scrollWidth <= window.innerWidth", true);
  console.log("Mobile page fits the viewport");

  await send("Emulation.setEmulatedMedia", {
    media: "screen",
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  }, sessionId);
  await evaluate(`${toggle}.click()`);
  await waitFor(colorScheme, "light");
  console.log("Edition can be switched with reduced motion enabled");
} finally {
  socket?.close();
  const exited = new Promise((resolve) => chrome.once("exit", resolve));
  chrome.kill();
  if (chrome.exitCode === null) {
    await Promise.race([
      exited,
      new Promise((resolve) => setTimeout(resolve, 2_000)),
    ]);
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
