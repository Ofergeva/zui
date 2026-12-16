#!/usr/bin/env node
// zui CLI
//   zui build <app-dir>                 compile <app-dir>/app.zz -> <app-dir>/compiled/ (app.js + its modules)
//   zui dev   <app-dir> [--port 5173]   build, serve, watch .zz files, live-reload the browser
//
// The ZZ compiler is found via $ZZ_COMPILER (path to dist/index.js), then a
// `zz` binary on PATH, then the sibling checkout ../../zz/dist/index.js.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FRAMEWORK_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ZUI_DIR = path.join(FRAMEWORK_DIR, "zui");

function findCompiler() {
	if (process.env.ZZ_COMPILER) return [process.execPath, process.env.ZZ_COMPILER];
	const onPath = spawnSync("which", ["zz"], { encoding: "utf8" });
	if (onPath.status === 0 && onPath.stdout.trim()) return [onPath.stdout.trim()];
	const sibling = path.resolve(FRAMEWORK_DIR, "../../zz/dist/index.js");
	if (fs.existsSync(sibling)) return [process.execPath, sibling];
	console.error("zui: ZZ compiler not found. Set ZZ_COMPILER=/path/to/zz/dist/index.js");
	process.exit(1);
}

const COMPILER = findCompiler();

// Returns null on success, or the compiler's error text.
function build(appDir) {
	const entry = path.join(appDir, "app.zz");
	if (!fs.existsSync(entry)) return `No app.zz found in ${appDir}`;

	const [cmd, ...pre] = COMPILER;
	// Browser target: app.js and every module it imports (zui, std) land under compiled/
	const res = spawnSync(cmd, [...pre, entry, "--outdir", path.join(appDir, "compiled"), "--target", "browser"], {
		cwd: appDir,
		encoding: "utf8",
	});
	const out = `${res.stdout || ""}${res.stderr || ""}`.trim();
	if (res.status !== 0 || /error/i.test(out)) return out || `compiler exited with ${res.status}`;
	return null;
}

const MIME = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json",
	".svg": "image/svg+xml",
	".png": "image/png",
	".ico": "image/x-icon",
};

const RELOAD_CLIENT = `
<script>
(() => {
  const es = new EventSource("/__zui/events");
  let box;
  es.addEventListener("reload", () => location.reload());
  es.addEventListener("error-msg", (e) => {
    box = box || document.body.appendChild(document.createElement("pre"));
    box.style.cssText = "position:fixed;inset:auto 0 0 0;margin:0;padding:16px;max-height:50vh;overflow:auto;background:#2b0b0b;color:#ffb4b4;font:13px/1.4 ui-monospace,monospace;z-index:99999;white-space:pre-wrap";
    box.textContent = "zui: compile error\\n\\n" + JSON.parse(e.data);
  });
})();
</script>`;

function commonAncestor(a, b) {
	const pa = a.split(path.sep);
	const pb = b.split(path.sep);
	let i = 0;
	while (i < pa.length && i < pb.length && pa[i] === pb[i]) i++;
	return pa.slice(0, i).join(path.sep) || path.sep;
}

function dev(appDir, port) {
	// Serve from a root that contains both the app and the framework, so the
	// app's relative import of zui.js resolves over HTTP.
	const root = commonAncestor(appDir, ZUI_DIR);
	const appUrl = "/" + path.relative(root, appDir).split(path.sep).join("/") + "/";
	const clients = new Set();
	let lastError = null;

	const broadcast = (event, data) => {
		for (const res of clients) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
	};

	const rebuild = () => {
		lastError = build(appDir);
		if (lastError) {
			console.error(`\n✗ compile failed\n${lastError}\n`);
			broadcast("error-msg", lastError);
		} else {
			console.log(`✓ compiled ${new Date().toLocaleTimeString()}`);
			broadcast("reload", "");
		}
	};

	rebuild();

	const server = http.createServer((req, res) => {
		const url = new URL(req.url, "http://localhost");

		if (url.pathname === "/__zui/events") {
			res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
			res.write(": connected\n\n");
			clients.add(res);
			if (lastError) res.write(`event: error-msg\ndata: ${JSON.stringify(lastError)}\n\n`);
			req.on("close", () => clients.delete(res));
			return;
		}

		let filePath = path.normalize(path.join(root, decodeURIComponent(url.pathname)));
		if (!filePath.startsWith(root)) {
			res.writeHead(403).end("forbidden");
			return;
		}
		if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) filePath = path.join(filePath, "index.html");
		if (!fs.existsSync(filePath)) {
			res.writeHead(404).end("not found");
			return;
		}

		const ext = path.extname(filePath);
		let body = fs.readFileSync(filePath);
		if (ext === ".html") body = body.toString().replace(/<\/body>/i, `${RELOAD_CLIENT}</body>`);
		res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream", "Cache-Control": "no-store" });
		res.end(body);
	});

	server.listen(port, "127.0.0.1", () => {
		console.log(`zui dev → http://localhost:${port}${appUrl}`);
	});

	// Watch the app and the framework sources; debounce bursts of events.
	let timer = null;
	const onChange = (_evt, file) => {
		if (!file || !String(file).endsWith(".zz")) return;
		clearTimeout(timer);
		timer = setTimeout(rebuild, 50);
	};
	fs.watch(appDir, { recursive: true }, onChange);
	fs.watch(ZUI_DIR, onChange);
}

const [, , command, target, ...rest] = process.argv;
if (!command || !target || !["build", "dev"].includes(command)) {
	console.log("usage: zui build <app-dir>\n       zui dev <app-dir> [--port 5173]");
	process.exit(command ? 1 : 0);
}

const appDir = path.resolve(target);
if (command === "build") {
	const err = build(appDir);
	if (err) {
		console.error(err);
		process.exit(1);
	}
	console.log(`✓ built ${path.join(appDir, "compiled", "app.js")}`);
} else {
	const portIdx = rest.indexOf("--port");
	const port = portIdx >= 0 ? Number(rest[portIdx + 1]) : 5173;
	dev(appDir, port);
}
