// End-to-end test: drives headless Chrome over the DevTools protocol (no deps).
//   node test/e2e.mjs            (set CHROME=/path/to/chrome if not on macOS)
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = 5199;
const BASE = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(process.execPath, [path.join(ROOT, "bin/zui.mjs"), "dev", path.join(ROOT, "examples/todos"), "--port", String(PORT)], { stdio: "ignore" });
for (let i = 0; i < 50; i++) {
	try { await fetch(BASE + "/"); break; } catch { await sleep(100); }
}
// The dev server only builds the app it watches; build the counter too.
const built = spawn(process.execPath, [path.join(ROOT, "bin/zui.mjs"), "build", path.join(ROOT, "examples/counter")], { stdio: "inherit" });
await new Promise((r) => built.on("exit", r));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "zui-chrome-"));
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9333", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
let target;
for (let i = 0; i < 50 && !target; i++) {
	try {
		const list = await (await fetch("http://127.0.0.1:9333/json")).json();
		target = list.find((t) => t.type === "page");
	} catch {}
	if (!target) await sleep(200);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let nextId = 1;
const pending = new Map();
const logs = [];
ws.addEventListener("message", (e) => {
	const m = JSON.parse(e.data);
	if (m.id && pending.has(m.id)) pending.get(m.id)(m);
	if (m.method === "Runtime.consoleAPICalled") logs.push(m.params.type + ": " + m.params.args.map((a) => a.value ?? a.description).join(" "));
	if (m.method === "Runtime.exceptionThrown") logs.push("EXC: " + JSON.stringify(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
});
const send = (method, params = {}) =>
	new Promise((r) => {
		const id = nextId++;
		pending.set(id, r);
		ws.send(JSON.stringify({ id, method, params }));
	});
const evalJs = async (expr) => {
	const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
	if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
	return r.result.result.value;
};
await send("Runtime.enable");

let failures = 0;
const check = (name, actual, expected) => {
	const ok = JSON.stringify(actual) === JSON.stringify(expected);
	if (!ok) failures++;
	console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` — got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`}`);
};
const settle = () => sleep(100);

// ---- counter ----
await send("Page.navigate", { url: `${BASE}/examples/counter/` });
await sleep(800);
check("counter renders 0", await evalJs(`document.querySelector(".value").textContent`), "0");
const btn = (label) => `[...document.querySelectorAll("button")].find(b => b.textContent === ${JSON.stringify(label)})`;
await evalJs(`${btn("+")}.click(); ${btn("+")}.click(); ${btn("+")}.click()`);
await settle();
check("counter +3", await evalJs(`document.querySelector(".value").textContent`), "3");
await evalJs(`${btn("−")}.click()`);
await settle();
check("counter −1", await evalJs(`document.querySelector(".value").textContent`), "2");
const sameNode = await evalJs(`window.__v = document.querySelector(".value"); ${btn("+")}.click(); new Promise(r => setTimeout(() => r(window.__v === document.querySelector(".value")), 100))`);
check("counter patches in place (same DOM node)", sameNode, true);
await evalJs(`${btn("reset")}.click()`);
await settle();
check("counter reset", await evalJs(`document.querySelector(".value").textContent`), "0");

// ---- todos ----
await send("Page.navigate", { url: `${BASE}/examples/todos/` });
await sleep(800);
const titles = `[...document.querySelectorAll(".todos li span")].map(s => s.textContent)`;
check("todos initial", await evalJs(titles), ["Learn ZZ", "Build zui v1"]);
check("todos initial done class", await evalJs(`[...document.querySelectorAll(".todos li")].map(l => l.className)`), ["done", ""]);
check("todos remaining", await evalJs(`document.querySelectorAll(".muted")[0].firstChild.textContent`), "1 left · ");

// type into input using real key events, keeping focus
await evalJs(`document.querySelector("input[type=text]").focus()`);
for (const ch of "Ship it") await send("Input.insertText", { text: ch });
await settle();
check("input keeps focus while typing", await evalJs(`document.activeElement === document.querySelector("input[type=text]")`), true);
check("input value", await evalJs(`document.querySelector("input[type=text]").value`), "Ship it");
await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
await settle();
check("enter submits & adds", await evalJs(titles), ["Learn ZZ", "Build zui v1", "Ship it"]);
check("input cleared", await evalJs(`document.querySelector("input[type=text]").value`), "");
check("page did not navigate", await evalJs(`location.pathname`), "/examples/todos/");

await evalJs(`document.querySelectorAll(".todos li input[type=checkbox]")[1].click()`);
await settle();
check("toggle item 2", await evalJs(`[...document.querySelectorAll(".todos li input[type=checkbox]")].map(c => c.checked)`), [true, true, false]);
check("remaining after toggle", await evalJs(`document.querySelectorAll(".muted")[0].firstChild.textContent`), "1 left · ");

await evalJs(`${btn("active")}.click()`);
await settle();
check("filter: active", await evalJs(titles), ["Ship it"]);
check("filter button marked active", await evalJs(`${btn("active")}.className`), "active");
await evalJs(`${btn("done")}.click()`);
await settle();
check("filter: done", await evalJs(titles), ["Learn ZZ", "Build zui v1"]);
await evalJs(`${btn("all")}.click()`);
await settle();
check("filter: all", await evalJs(titles), ["Learn ZZ", "Build zui v1", "Ship it"]);

await evalJs(`document.querySelectorAll(".todos li button")[0].click()`);
await settle();
check("remove item 1", await evalJs(titles), ["Build zui v1", "Ship it"]);
check("checkbox state follows model after remove", await evalJs(`[...document.querySelectorAll(".todos li input[type=checkbox]")].map(c => c.checked)`), [true, false]);

await evalJs(`${btn("clear done")}.click()`);
await settle();
check("clear done", await evalJs(titles), ["Ship it"]);

await evalJs(`document.querySelectorAll(".todos li button")[0].click()`);
await settle();
check("empty state", await evalJs(`document.querySelector(".todos > p.muted").textContent`), "Nothing to do.");

// rapid clicks are serialized
await send("Page.navigate", { url: `${BASE}/examples/counter/` });
await sleep(800);
await evalJs(`for (let i = 0; i < 50; i++) ${btn("+")}.click()`);
await sleep(500);
check("50 rapid clicks all applied in order", await evalJs(`document.querySelector(".value").textContent`), "50");

console.log("\nconsole/exceptions:", logs.length ? logs : "none");
console.log(failures ? `\n${failures} FAILED` : "\nall passed");
ws.close();
server.kill();
await new Promise((r) => { chrome.on("exit", r); chrome.kill(); });
try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
process.exit(failures ? 1 : 0);
