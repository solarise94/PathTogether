/**
 * 人工矩形部分超框（保交集）+ 补白底导出 + AI 交集裁剪前端单测。
 *
 * 覆盖主站 static/app.js、分享页 static/share.js 与双语词典 static/i18n.js：
 *   1. 窄长切片（1000×585 px @ 10 µm/px = 10×5.85 mm）选 6.5×6.5 mm 预设居中跨界放置，
 *      不拦截、不缩水，并显示超框轻提示（roiBox 标签 + #roi-summary）；
 *   2. 拖拽平移 / 边角缩放 / 键盘方向键微调允许负坐标与越界且不回弹截断；
 *      试图完全拖出切片时被保交集夹取 [1-side, dim-1] 拦住；
 *   3. buildEditGeom 保留 rect 负坐标，同时保持 arrow/freehand/polygon ≥0；
 *   4. 超框矩形（草稿 roi 与已保存标注 marker）加入 AI 对话自动裁剪 bbox 为切片交集，
 *      center 同步在交集内，且 marker 保留原始 geometry/note/label；
 *   5. 主站与分享页导出裁图传真实负坐标与完整 w/h；
 *   6. i18n.js 中英词典 key 完整成对，含新增超框提示键。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const appSrc = readFileSync(resolve(here, "../../static/app.js"), "utf8");
const shareSrc = readFileSync(resolve(here, "../../static/share.js"), "utf8");
const geoSrc = readFileSync(resolve(here, "../../static/anno-geometry.js"), "utf8");
const i18nSrc = readFileSync(resolve(here, "../../static/i18n.js"), "utf8");

const SLIDE = "narrow-strip.svs";
const SLIDE_ID = "sld_narrow0001";
const NARROW_W = 1000;
const NARROW_H = 585;
const NARROW_MPP = 10; // 10 µm/px → 6.5mm = 650px > 585px

interface FakeEl extends Record<string, unknown> {
	id: string;
	tagName: string;
	hidden: boolean;
	title: string;
	type: string;
	className: string;
	childNodes: FakeEl[];
	style: Record<string, string>;
	dataset: Record<string, string>;
	textContent: string;
	innerHTML: string;
	value: string;
	disabled: boolean;
	offsetWidth: number;
	offsetHeight: number;
	clientWidth: number;
	clientHeight: number;
	children: FakeEl[];
	parentNode: FakeEl | null;
	ownerDocument: FakeDoc | null;
	classList: {
		add: (...names: string[]) => void;
		remove: (...names: string[]) => void;
		contains: (n: string) => boolean;
		toggle: (n: string, force?: boolean) => boolean;
	};
	setAttribute: (k: string, v: string) => void;
	getAttribute: (k: string) => string | null;
	addEventListener: (type: string, cb: (e?: unknown) => void) => void;
	removeEventListener: (type: string, cb: (e?: unknown) => void) => void;
	dispatch: (type: string, evt?: Record<string, unknown>) => void;
	appendChild: (c: FakeEl) => FakeEl;
	insertBefore: (c: FakeEl) => FakeEl;
	removeChild: (c: FakeEl) => FakeEl;
	remove: () => void;
	querySelector: (sel: string) => FakeEl | null;
	querySelectorAll: (sel?: string) => FakeEl[];
	closest: () => null;
	focus: () => void;
	click: () => void;
	getBoundingClientRect: () => { width: number; height: number; left: number; top: number };
	setPointerCapture: (pid: number) => void;
	releasePointerCapture: (pid: number) => void;
	hasPointerCapture: (pid: number) => boolean;
	capturedPointerId: number | null;
}

interface FakeDoc {
	readyState: string;
	cookie: string;
	body: FakeEl;
	els: Record<string, FakeEl>;
	created: FakeEl[];
	docListeners: Record<string, Array<(e?: unknown) => void>>;
	getElementById: (id: string) => FakeEl;
	createElement: (tag?: string) => FakeEl;
	addEventListener: (type: string, cb: (e?: unknown) => void) => void;
	removeEventListener: (type: string, cb: (e?: unknown) => void) => void;
	querySelector: (sel: string) => FakeEl | null;
	querySelectorAll: (sel?: string) => FakeEl[];
}

function fakeEl(id = "", tag = "div", doc: FakeDoc | null = null): FakeEl {
	const listeners: Record<string, Array<(e?: unknown) => void>> = {};
	const children: FakeEl[] = [];
	const classes = new Set<string>();
	const attrs = new Map<string, string>();
	const el: FakeEl = {
		id,
		tagName: tag.toUpperCase(),
		hidden: false,
		title: "",
		type: "",
		childNodes: children,
		style: {},
		dataset: {},
		textContent: "",
		innerHTML: "",
		value: "",
		disabled: false,
		offsetWidth: 80,
		offsetHeight: 28,
		clientWidth: 1000,
		clientHeight: 700,
		children,
		parentNode: null,
		ownerDocument: doc,
		capturedPointerId: null,
		classList: {
			add: (...names) => names.forEach((n) => classes.add(n)),
			remove: (...names) => names.forEach((n) => classes.delete(n)),
			contains: (n) => classes.has(n),
			toggle: (n, force) => {
				const on = force === undefined ? !classes.has(n) : !!force;
				if (on) classes.add(n);
				else classes.delete(n);
				return on;
			},
		},
		setAttribute: (k, v) => void attrs.set(k, String(v)),
		getAttribute: (k) => (attrs.has(k) ? (attrs.get(k) as string) : null),
		addEventListener: (type, cb) => void (listeners[type] ||= []).push(cb),
		removeEventListener: (type, cb) => {
			const arr = listeners[type] || [];
			const i = arr.indexOf(cb);
			if (i >= 0) arr.splice(i, 1);
		},
		dispatch(type, evt) {
			const e = Object.assign(
				{
					type,
					target: el,
					pointerId: 1,
					button: 0,
					buttons: 1,
					clientX: 0,
					clientY: 0,
					shiftKey: false,
					key: "",
					preventDefault() {},
					stopPropagation() {},
				},
				evt || {},
				{ type },
			);
			if (!evt || !("target" in evt)) e.target = el;
			(listeners[type] || []).slice().forEach((cb) => cb(e));
		},
		appendChild(c) {
			if (c && typeof c === "object") {
				if (c.parentNode && c.parentNode !== el) c.parentNode.removeChild(c);
				c.parentNode = el;
				children.push(c);
			}
			return c;
		},
		insertBefore(c) {
			return el.appendChild(c);
		},
		removeChild(c) {
			const i = children.indexOf(c);
			if (i >= 0) children.splice(i, 1);
			c.parentNode = null;
			return c;
		},
		remove() {
			if (el.parentNode) el.parentNode.removeChild(el);
		},
		querySelector(sel: string) {
			const cls = sel.startsWith(".") ? sel.slice(1) : null;
			for (const c of children) {
				if (cls && c.classList.contains(cls)) return c;
				if (!cls && c.id === sel.replace(/^#/, "")) return c;
				const nested = c.querySelector(sel);
				if (nested) return nested;
			}
			return null;
		},
		querySelectorAll: () => [],
		closest: () => null,
		focus() {},
		click() {},
		width: 0,
		height: 0,
		getContext: () => ({
			clearRect() {}, save() {}, restore() {}, setTransform() {}, setLineDash() {},
			beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fill() {}, arc() {},
			strokeRect() {}, fillRect() {}, fillText() {}, translate() {}, rotate() {},
			scale() {}, closePath() {}, quadraticCurveTo() {},
			measureText: (t: string) => ({ width: String(t).length * 6 }),
			drawImage() {},
			font: "", fillStyle: "", strokeStyle: "", lineWidth: 1, globalAlpha: 1,
		}),
		getBoundingClientRect: () => ({ width: 1000, height: 700, left: 0, top: 0 }),
		setPointerCapture(pid) { el.capturedPointerId = pid; },
		releasePointerCapture(pid) {
			if (el.capturedPointerId === pid) el.capturedPointerId = null;
		},
		hasPointerCapture: (pid) => el.capturedPointerId === pid,
	};
	let _innerHTML = "";
	Object.defineProperty(el, "innerHTML", {
		get: () => _innerHTML,
		set: (v: string) => {
			_innerHTML = String(v);
			if (_innerHTML === "") children.length = 0;
		},
		configurable: true,
	});
	Object.defineProperty(el, "className", {
		get: () => Array.from(classes).join(" "),
		set: (v: string) => {
			classes.clear();
			String(v).split(/\s+/).filter(Boolean).forEach((n) => classes.add(n));
		},
		configurable: true,
	});
	return el;
}

function fakeDoc(): FakeDoc {
	const doc: FakeDoc = {
		readyState: "loading",
		cookie: "csrf_token=tok",
		body: null as unknown as FakeEl,
		els: {},
		created: [],
		docListeners: {},
		getElementById(id) {
			if (!doc.els[id]) doc.els[id] = fakeEl(id, "div", doc);
			return doc.els[id];
		},
		createElement(tag = "div") {
			const el = fakeEl("", tag, doc);
			doc.created.push(el);
			return el;
		},
		addEventListener(type, cb) {
			(doc.docListeners[type] ||= []).push(cb);
		},
		removeEventListener(type, cb) {
			const arr = doc.docListeners[type] || [];
			const i = arr.indexOf(cb);
			if (i >= 0) arr.splice(i, 1);
		},
		querySelector: () => null,
		querySelectorAll: () => [],
	};
	doc.body = fakeEl("body", "body", doc);
	return doc;
}

function loadI18nDicts() {
	const doc = fakeDoc();
	(doc as unknown as Record<string, unknown>).documentElement = fakeEl("html", "html", doc);
	(doc as unknown as Record<string, unknown>).dispatchEvent = () => true;
	const w: Record<string, unknown> = {
		document: doc,
		localStorage: { getItem: () => "zh", setItem() {} },
		navigator: { language: "zh-CN" },
	};
	(globalThis as Record<string, unknown>).CustomEvent = class {
		constructor(public type: string, public init?: unknown) {}
	};
	new Function("window", "document", i18nSrc)(w, doc);
	const dictSrc = i18nSrc.replace(/\}\)\(\);\s*$/, "window.__DICT = DICT; })();");
	new Function("window", "document", dictSrc)(w, doc);
	const api = w.HP_I18N as {
		t: (k: string, vars?: Record<string, unknown>) => string;
		getLang: () => string;
		setLang: (l: string) => void;
	};
	return Object.assign(api, {
		DICT: w.__DICT as { zh: Record<string, string>; en: Record<string, string> },
	});
}

function makeViewer(doc: FakeDoc) {
	const container = doc.getElementById("viewer");
	const overlays = new Map<unknown, unknown>();
	const viewer = {
		container,
		currentOverlays: [] as unknown[],
		mouseNavEnabled: true,
		world: {
			getItemCount: () => 1,
			getItemAt: () => ({ getContentSize: () => ({ x: NARROW_W, y: NARROW_H }) }),
		},
		viewport: {
			viewerElementToImageCoordinates: (p: { x: number; y: number }) => ({ x: p.x, y: p.y }),
			imageToViewportRectangle: (x: number, y: number, w: number, h: number) => ({ x, y, w, h }),
			imageToViewerElementCoordinates: (x: number, y: number) => ({ x, y }),
			getCenter: () => ({ x: NARROW_W / 2, y: NARROW_H / 2 }),
			viewportToImageCoordinates: (p: { x: number; y: number }) => ({ x: p.x, y: p.y }),
			getZoom: () => 1,
			getRotation: () => 0,
			getFlip: () => false,
		},
		setMouseNavEnabled(v: boolean) { viewer.mouseNavEnabled = v; },
		addOverlay(opts: { element: unknown; location: unknown }) {
			overlays.set(opts.element, opts.location);
			viewer.currentOverlays.push(opts.element);
		},
		updateOverlay(el: unknown, rect: unknown) { overlays.set(el, rect); },
		getOverlayById(el: unknown) { return overlays.has(el) ? { element: el } : null; },
		removeOverlay(el: unknown) {
			overlays.delete(el);
			viewer.currentOverlays = viewer.currentOverlays.filter((x) => x !== el);
		},
		addHandler() {},
		open() {},
		close() {},
		destroy() {},
		isAnimating: () => false,
	};
	return { viewer, overlays };
}

async function bootNarrowMainApp() {
	const doc = fakeDoc();
	const i18n = loadI18nDicts();
	const mv = makeViewer(doc);
	const requests: Array<{ url: string; method: string; body?: string }> = [];
	const emitted: Array<{ type: string; payload: Record<string, unknown> }> = [];

	const fetchImpl = vi.fn((url: string, init?: RequestInit) => {
		const u = String(url);
		const method = (init?.method || "GET").toUpperCase();
		requests.push({ url: u, method, body: init?.body ? String(init.body) : undefined });
		if (u.includes("/crop")) {
			return Promise.resolve({
				ok: true,
				status: 200,
				blob: () => Promise.resolve(new Blob(["png"])),
			});
		}
		if (u.includes("/api/annotation") && method === "POST") {
			return Promise.resolve({
				ok: true, status: 200, clone() { return this; },
				json: () => Promise.resolve({ annotation_id: "anno-oob-1", revision: 1, index: 0 }),
			});
		}
		if (u.includes(`/api/slides/${SLIDE_ID}/info`) ||
			u.includes(`/api/slide/${SLIDE}/info`) ||
			u.includes(`/api/slides/${SLIDE}/info`)) {
			return Promise.resolve({
				ok: true, status: 200, clone() { return this; },
				json: () => Promise.resolve({
					name: SLIDE, slide_id: SLIDE_ID, display_name: "", original_filename: SLIDE,
					width: NARROW_W, height: NARROW_H, mpp_x: NARROW_MPP, mpp_y: NARROW_MPP,
					mpp_source: "native",
				}),
			});
		}
		if (u.includes("/api/annotations")) {
			return Promise.resolve({
				ok: true, status: 200, clone() { return this; },
				json: () => Promise.resolve({ annotations: [], by_slide: {} }),
			});
		}
		if (u.includes("/api/slides")) {
			return Promise.resolve({
				ok: true, status: 200, clone() { return this; },
				json: () => Promise.resolve([{
					name: SLIDE, slide_id: SLIDE_ID, display_name: "",
					width: NARROW_W, height: NARROW_H, mpp_x: NARROW_MPP, mpp_y: NARROW_MPP,
					mpp_source: "native",
				}]),
			});
		}
		if (u.includes("/api/projects")) {
			return Promise.resolve({
				ok: true, status: 200, clone() { return this; },
				json: () => Promise.resolve([{ pid: "p1", name: "P1", slides: [SLIDE], slide_count: 1, roi_count: 0 }]),
			});
		}
		return Promise.resolve({
			ok: true, status: 200, clone() { return this; }, json: () => Promise.resolve({}),
		});
	}) as unknown as typeof fetch;

	const osd = {
		Point: class { constructor(public x: number, public y: number) {} },
		Placement: { TOP_LEFT: 1 },
		OverlayRotationMode: { BOUNDING_BOX: 2 },
	};
	const w: Record<string, unknown> = {
		__PT_TEST_HOOKS: true,
		HP_I18N: i18n,
		HP_ViewerCore: { create: () => mv.viewer },
		HP_API: {},
		HP_APP_BOOTSTRAP: { mode: "official", capabilities: { slide_id_api: true } },
		HistoPilot: {},
		HostBridgeHost: {
			onRequest() {},
			onEvent() {},
			emit(type: string, payload: Record<string, unknown>) { emitted.push({ type, payload }); },
			request: () => Promise.reject({ code: "plugin_disabled" }),
		},
		HP_PLUGIN_BUNDLES: [],
		OpenSeadragon: osd,
		URL: { createObjectURL: () => "blob:mock", revokeObjectURL() {} },
		fetch: fetchImpl,
		location: { href: "http://local/", pathname: "/" },
		innerWidth: 1280,
		innerHeight: 900,
		matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
		requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
		addEventListener() {},
		removeEventListener() {},
		localStorage: null,
		setTimeout,
		clearTimeout,
	};
	new Function("window", geoSrc)(w);
	(globalThis as Record<string, unknown>).OpenSeadragon = osd;
	(globalThis as Record<string, unknown>).HP_ViewerCore = w.HP_ViewerCore;
	(globalThis as Record<string, unknown>).document = doc;
	(globalThis as Record<string, unknown>).window = w;
	(globalThis as Record<string, unknown>).fetch = fetchImpl;
	(globalThis as Record<string, unknown>).location = w.location;
	(globalThis as Record<string, unknown>).URL = w.URL;

	new Function("window", "document", "fetch", "location", appSrc)(w, doc, fetchImpl, w.location);
	(doc.docListeners["DOMContentLoaded"] || []).forEach((cb) => cb());

	const hooks = w.HP_PROJECT_UI as {
		openSlide: (name: string) => void;
		viewerState: {
			slide: { width: number; height: number; name: string; id: string };
			roiMode: string | null;
			roiUnit: string;
			roi: { x: number; y: number; w: number; h: number };
		};
		buildEditGeom: (it: Record<string, unknown>) => Record<string, unknown>;
		kbNudge: (it: Record<string, unknown>, dx: number, dy: number) => void;
		freezeMarkerAttachPayload: (it: Record<string, unknown>, clickPt: unknown) => Record<string, unknown> | null;
		freezeDraftAttachPayload: () => Record<string, unknown> | null;
	};
	hooks.openSlide(SLIDE);
	for (let i = 0; i < 14; i++) await Promise.resolve();
	mv.viewer.viewport = {
		viewerElementToImageCoordinates: (p: { x: number; y: number }) => ({ x: p.x, y: p.y }),
		imageToViewportRectangle: (x: number, y: number, w0: number, h0: number) => ({ x, y, w: w0, h: h0 }),
		imageToViewerElementCoordinates: (x: number, y: number) => ({ x, y }),
		getCenter: () => ({ x: NARROW_W / 2, y: NARROW_H / 2 }),
		viewportToImageCoordinates: (p: { x: number; y: number }) => ({ x: p.x, y: p.y }),
		getZoom: () => 1,
		getRotation: () => 0,
		getFlip: () => false,
	};
	return { hooks, doc, requests, emitted, i18n, viewer: mv.viewer };
}

afterEach(() => {
	vi.restoreAllMocks();
	delete (globalThis as Record<string, unknown>).window;
	delete (globalThis as Record<string, unknown>).document;
	delete (globalThis as Record<string, unknown>).fetch;
	delete (globalThis as Record<string, unknown>).location;
	delete (globalThis as Record<string, unknown>).OpenSeadragon;
	delete (globalThis as Record<string, unknown>).HP_ViewerCore;
});

describe("主站人工矩形超框交互与下游链路", () => {
	it("窄长切片（H=5.85mm < 6.5mm）选 6.5×6.5mm 预设成功居中跨界放置并显示双语超框轻提示", async () => {
		const h = await bootNarrowMainApp();
		h.i18n.setLang("zh");
		h.doc.getElementById("roi-rect-btn").dispatch("click");
		expect(h.hooks.viewerState.roiMode).toBe("rect");

		const presetSel = h.doc.getElementById("roi-preset-select");
		presetSel.value = "6.5";
		presetSel.dispatch("change");

		// 6.5mm @ 10 µm/px = 650px；切片高 585px → 居中放置 y = Math.round(585/2 - 650/2) = -32
		expect(h.hooks.viewerState.roi).toEqual({ x: 175, y: -32, w: 650, h: 650 });
		expect(h.doc.getElementById("save-btn").disabled).toBe(false);
		expect(h.doc.getElementById("save-anno-btn").disabled).toBe(false);

		// roiBox 标签与摘要显示中文超框轻提示
		const box = h.doc.created.filter((e) => e.id === "roi-box").pop() as FakeEl;
		expect(box.classList.contains("roi-oob")).toBe(true);
		const lbl = box.querySelector(".roi-label") as FakeEl;
		expect(lbl.textContent).toContain("6.50 × 6.50 mm");
		expect(lbl.textContent).toContain("超出边界（导出补白底）");

		const summary = h.doc.getElementById("roi-summary");
		expect(summary.hidden).toBe(false);
		expect(summary.classList.contains("roi-oob")).toBe(true);
		expect(summary.textContent).toContain("超出边界·补白底");

		// 切换英文后验证双语提示一致
		h.i18n.setLang("en");
		presetSel.dispatch("change");
		expect(lbl.textContent).toContain("Extends beyond slide (white-padded on export)");
		expect(summary.textContent).toContain("Beyond slide · white-padded");

		// 点击导出图片 → 请求带真实负坐标 y=-32 与完整 650×650
		h.doc.getElementById("save-btn").dispatch("click");
		await Promise.resolve();
		const cropReq = h.requests.find((r) => r.url.includes("/crop"));
		expect(cropReq?.url).toBe(`/api/slides/${SLIDE_ID}/crop?x=175&y=-32&w=650&h=650`);
	});

	it("拖拽平移与缩放不回弹截断，完全拖出切片被交集夹取拦住", async () => {
		const h = await bootNarrowMainApp();
		h.doc.getElementById("roi-rect-btn").dispatch("click");
		const presetSel = h.doc.getElementById("roi-preset-select");
		presetSel.value = "6.5";
		presetSel.dispatch("change");
		const box = h.doc.created.filter((e) => e.id === "roi-box").pop() as FakeEl;

		// 1) 向左上方拖动超出左边界（dx=-300, dy=-100）→ 保持 650×650 不回弹
		box.dispatch("pointerdown", { pointerId: 1, button: 0, buttons: 1, clientX: 400, clientY: 200, target: box });
		box.dispatch("pointermove", { pointerId: 1, button: 0, buttons: 1, clientX: 100, clientY: 100, target: box });
		expect(h.hooks.viewerState.roi).toEqual({ x: -125, y: -132, w: 650, h: 650 });

		// 2) 试图完全拖出左侧与上方（dx=-5000, dy=-5000）→ 被保交集夹取到 [1-w, W-1]
		box.dispatch("pointermove", { pointerId: 1, button: 0, buttons: 1, clientX: -4600, clientY: -4800, target: box });
		expect(h.hooks.viewerState.roi).toEqual({ x: 1 - 650, y: 1 - 650, w: 650, h: 650 });

		// 3) 试图完全拖出右侧与下方（dx=+5000, dy=+5000）→ 夹取到 [W-1, H-1]
		box.dispatch("pointermove", { pointerId: 1, button: 0, buttons: 1, clientX: 5400, clientY: 5200, target: box });
		expect(h.hooks.viewerState.roi).toEqual({ x: NARROW_W - 1, y: NARROW_H - 1, w: 650, h: 650 });
		box.dispatch("pointerup", { pointerId: 1, button: 0, buttons: 0, clientX: 5400, clientY: 5200, target: box });

		// 4) 拖左边手柄向左跨出切片左界 → 允许负 x 且宽高准确增长
		presetSel.value = "6";
		presetSel.dispatch("change"); // 600×600
		const before = { ...h.hooks.viewerState.roi };
		const leftHandle = box.children.find((c) => c.dataset.handle === "l") as FakeEl;
		box.dispatch("pointerdown", { pointerId: 2, button: 0, buttons: 1, clientX: before.x, clientY: 200, target: leftHandle });
		box.dispatch("pointermove", { pointerId: 2, button: 0, buttons: 1, clientX: -80, clientY: 200, target: leftHandle });
		box.dispatch("pointerup", { pointerId: 2, button: 0, buttons: 0, clientX: -80, clientY: 200, target: leftHandle });
		expect(h.hooks.viewerState.roi.x).toBe(-80);
		expect(h.hooks.viewerState.roi.w).toBe((before.x + before.w) - (-80));
	});

	it("键盘微调与 buildEditGeom 保留 rect 负坐标，且其他标注类型仍非负", async () => {
		const h = await bootNarrowMainApp();
		const rectItem = { type: "rect", x: 5, y: 5, w: 650, h: 650 };
		h.hooks.kbNudge(rectItem, -20, -40);
		expect(rectItem.x).toBe(-15);
		expect(rectItem.y).toBe(-35);
		// 极限左推仍保 1px 交集
		h.hooks.kbNudge(rectItem, -2000, -2000);
		expect(rectItem.x).toBe(1 - 650);
		expect(rectItem.y).toBe(1 - 650);

		expect(h.hooks.buildEditGeom({ type: "rect", x: -50.4, y: -32.2, w: 650, h: 650 })).toEqual({
			x: -50, y: -32, w: 650, h: 650,
		});
		// arrow / freehand / polygon 仍强制 >= 0
		expect(h.hooks.buildEditGeom({ type: "arrow", x1: -10, y1: -5, x2: 20, y2: 30 })).toEqual({
			x1: 0, y1: 0, x2: 20, y2: 30,
		});
		expect(h.hooks.buildEditGeom({ type: "polygon", points: [[-5, 10], [10, -3], [20, 20]] })).toEqual({
			points: [[0, 10], [10, 0], [20, 20]],
		});
	});

	it("超框矩形（草稿与已保存标注）加入 AI 对话自动裁剪 bbox 为切片交集", async () => {
		const h = await bootNarrowMainApp();
		h.doc.getElementById("roi-rect-btn").dispatch("click");
		const presetSel = h.doc.getElementById("roi-preset-select");
		presetSel.value = "6.5";
		presetSel.dispatch("change"); // { x: 175, y: -32, w: 650, h: 650 } on 1000×585

		// 1) 草稿加入 AI 对话：bbox 裁剪到 [175, 0, 650, 585]
		const draftPayload = h.hooks.freezeDraftAttachPayload();
		expect(draftPayload).toBeTruthy();
		expect(draftPayload?.bbox).toEqual({ x: 175, y: 0, w: 650, h: 585 });
		expect(draftPayload?.center).toEqual({ x: 500, y: 293 });

		// 2) 已保存超框标注加入 AI 对话：bbox 裁剪为交集，保留原始 geometry/note/label
		const savedOob = {
			annotation_id: "aid-oob-1",
			revision: 3,
			type: "rect",
			x: -50,
			y: -32,
			w: 650,
			h: 650,
			label: "6.5mm 捕获区",
			note: "窄切片上下超框",
		};
		const markerPayload = h.hooks.freezeMarkerAttachPayload(savedOob, null);
		expect(markerPayload).toBeTruthy();
		expect(markerPayload?.bbox).toEqual({ x: 0, y: 0, w: 600, h: 585 });
		expect(markerPayload?.center).toEqual({ x: 300, y: 293 });
		expect(markerPayload?.geometry).toMatchObject({ x: -50, y: -32, w: 650, h: 650 });
		expect(markerPayload?.label).toBe("6.5mm 捕获区");
		expect(markerPayload?.note).toBe("窄切片上下超框");
	});
});

describe("分享页 static/share.js 超框交互、导出与 buildEditGeom", () => {
	it("窄切片 toggleRoi(6.5) 居中超框放置、拖拽保交集、exportCrop 传负坐标与完整 w/h、buildEditGeom 保留负坐标", async () => {
		const doc = fakeDoc();
		const i18n = loadI18nDicts();
		i18n.setLang("zh");
		const mv = makeViewer(doc);
		const calls: string[] = [];
		const fetchImpl = vi.fn((url: string) => {
			const u = String(url);
			calls.push(u);
			if (u.includes("/api/config")) {
				return Promise.resolve({
					ok: true, status: 200,
					json: () => Promise.resolve({
						roi_sizes: [6, 6.5], permissions: ["view", "annotate", "download"],
						rect_policy: "preset_only",
					}),
				});
			}
			if (u.includes(`/api/slides/${SLIDE_ID}/info`) || u.includes(`/api/slide/${SLIDE}/info`)) {
				return Promise.resolve({
					ok: true, status: 200,
					json: () => Promise.resolve({
						name: SLIDE, slide_id: SLIDE_ID, width: NARROW_W, height: NARROW_H,
						mpp_x: NARROW_MPP, mpp_y: NARROW_MPP, mpp_source: "native",
					}),
				});
			}
			if (u.includes("/api/slides")) {
				return Promise.resolve({
					ok: true, status: 200,
					json: () => Promise.resolve([{
						name: SLIDE, slide_id: SLIDE_ID, display_name: SLIDE,
						width: NARROW_W, height: NARROW_H, mpp_x: NARROW_MPP, mpp_y: NARROW_MPP,
						mpp_source: "native",
					}]),
				});
			}
			if (u.includes("/api/rois")) {
				return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) });
			}
			if (u.includes("/crop")) {
				return Promise.resolve({
					ok: true, status: 200, blob: () => Promise.resolve(new Blob(["png"])),
				});
			}
			return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
		}) as unknown as typeof fetch;

		const osd = Object.assign(() => mv.viewer, {
			Point: class { constructor(public x: number, public y: number) {} },
			Placement: { TOP_LEFT: 1 },
			OverlayRotationMode: { BOUNDING_BOX: 2 },
		});
		const loc = { href: "http://local/s/tok999", pathname: "/s/tok999" };
		const w: Record<string, unknown> = {
			HP_I18N: i18n,
			HP_ViewerCore: { create: () => mv.viewer },
			__SHARE_TOKEN__: "tok999",
			OpenSeadragon: osd,
			URL: { createObjectURL: () => "blob:share", revokeObjectURL() {} },
			fetch: fetchImpl,
			location: loc,
			devicePixelRatio: 1,
			innerWidth: 1280,
			innerHeight: 900,
			addEventListener() {},
			removeEventListener() {},
			requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
			setTimeout: (fn: () => void) => fn(),
			clearTimeout() {},
		};
		new Function("window", geoSrc)(w);
		(globalThis as Record<string, unknown>).OpenSeadragon = osd;
		(globalThis as Record<string, unknown>).HP_ViewerCore = w.HP_ViewerCore;
		(globalThis as Record<string, unknown>).document = doc;
		(globalThis as Record<string, unknown>).window = w;
		(globalThis as Record<string, unknown>).fetch = fetchImpl;
		(globalThis as Record<string, unknown>).location = loc;
		(globalThis as Record<string, unknown>).URL = w.URL;

		new Function("window", "document", "fetch", "location", shareSrc)(w, doc, fetchImpl, loc);
		(doc.docListeners["DOMContentLoaded"] || []).forEach((cb) => cb());
		for (let i = 0; i < 16; i++) await Promise.resolve();

		const share = w.HP_SHARE as {
			state: {
				slide: { id: string; name: string; width: number; height: number; mppX: number; mppSource: string };
				mppX: number;
				roiSizes: number[];
				roiMode: number | null;
				roi: { x: number; y: number; side: number };
			};
			toggleRoi: (mm: number) => void;
			exportCrop: () => void;
			buildEditGeom: (it: Record<string, unknown>) => Record<string, unknown>;
		};

		// toggleRoi(6.5)：居中超框放置并显示超框轻提示
		share.toggleRoi(6.5);
		expect(share.state.roiMode).toBe(6.5);
		expect(share.state.roi).toEqual({ x: 175, y: -32, w: 650, h: 650, side: 650 });
		const box = doc.created.filter((e) => e.id === "roi-box").pop() as FakeEl;
		expect(box.classList.contains("roi-oob")).toBe(true);
		const lbl = box.querySelector(".roi-label") as FakeEl;
		expect(lbl.textContent).toContain("6.5mm × 6.5mm");
		expect(lbl.textContent).toContain("超出边界（导出补白底）");

		// 拖拽向左超出左界，且拖过头时被保交集夹取到 1 - 650
		box.dispatch("pointerdown", { pointerId: 1, button: 0, buttons: 1, clientX: 400, clientY: 200 });
		box.dispatch("pointermove", { pointerId: 1, button: 0, buttons: 1, clientX: 150, clientY: 160 });
		expect(share.state.roi).toEqual({ x: -75, y: -72, w: 650, h: 650, side: 650 });
		box.dispatch("pointermove", { pointerId: 1, button: 0, buttons: 1, clientX: -5000, clientY: -5000 });
		expect(share.state.roi).toEqual({ x: 1 - 650, y: 1 - 650, w: 650, h: 650, side: 650 });
		box.dispatch("pointerup", { pointerId: 1, button: 0, buttons: 0, clientX: -5000, clientY: -5000 });

		// exportCrop 发送真实负坐标与成对 w/h（使用 slide_id 端点）
		share.exportCrop();
		expect(calls.some((u) => u.includes(`/s/tok999/api/slides/${SLIDE_ID}/crop?x=-649&y=-649&w=650&h=650`))).toBe(true);

		// buildEditGeom 保留 rect 负坐标、arrow 仍非负
		expect(share.buildEditGeom({ type: "rect", x: -40, y: -32, w: 650, h: 650 })).toEqual({
			x: -40, y: -32, w: 650, h: 650,
		});
		expect(share.buildEditGeom({ type: "arrow", x1: -5, y1: -5, x2: 10, y2: 10 })).toEqual({
			x1: 0, y1: 0, x2: 10, y2: 10,
		});
	});

	it("Blocker 3 + Major 6 + Major 8：无旧别名导出文件名非空、镜像拖拽方向一致、各向异性 MPP 双轴 6.5mm 预设", async () => {
		const i18n = loadI18nDicts();
		const doc = fakeDoc();
		const container = fakeEl("osd-container", "div", doc);
		container.clientWidth = 1000;
		container.clientHeight = 700;
		container.getBoundingClientRect = () => ({ width: 1000, height: 700, left: 0, top: 0 });
		const overlays = new Map<unknown, unknown>();
		let flipped = false;
		const viewer = {
			container,
			canvas: fakeEl("osd-canvas", "div", doc),
			currentOverlays: [] as unknown[],
			addHandler() {},
			setMouseNavEnabled() {},
			open() {},
			getOverlayById: (el: unknown) => overlays.get(el) || null,
			addOverlay: (o: { element: FakeEl; location: unknown }) => {
				const wrapper = fakeEl("overlay-wrapper-" + o.element.id, "div", doc);
				wrapper.appendChild(o.element);
				overlays.set(o.element, o);
				viewer.currentOverlays.push(o);
			},
			updateOverlay: (el: unknown, loc: unknown) => overlays.set(el, { element: el, location: loc }),
			removeOverlay: (el: unknown) => overlays.delete(el),
			viewport: {
				getCenter: () => ({ x: 0.5, y: 0.5 }),
				viewportToImageCoordinates: () => ({ x: 550, y: 292.5 }),
				imageToViewportRectangle: (x: number, y: number, w: number, h: number) => ({ x, y, width: w, height: h }),
				viewerElementToImageCoordinates: (pt: { x: number; y: number }) => ({ x: pt.x, y: pt.y }),
				imageToViewerElementCoordinates: (pt: { x: number; y: number }) => ({ x: pt.x, y: pt.y }),
				getContainerSize: () => ({ x: 1000, y: 700 }),
				getFlip: () => flipped,
				toggleFlip: () => { flipped = !flipped; },
				setRotation() {},
				fitBounds() {},
				goHome() {},
			},
		};

		const postedBodies: Array<Record<string, unknown>> = [];
		const cropUrls: string[] = [];
		const fetchImpl = vi.fn((url: string, init?: { method?: string; body?: string }) => {
			const u = String(url);
			if (u.endsWith("/api/slides")) {
				return Promise.resolve({
					ok: true, status: 200,
					json: () => Promise.resolve([{
						slide_id: "sld_aniso_idonly",
						name: null, // 无旧别名（id-only）
						display_name: "窄长样本",
						original_filename: "aniso-strip.tif",
						width: 1100, height: 585,
						mpp_x: 10, mpp_y: 8.333333,
						mpp_source: "metadata",
						exists: true,
					}]),
				});
			}
			if (u.endsWith("/api/config")) {
				return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ roi_sizes: [6.5] }) });
			}
			if (u.endsWith("/api/rois")) {
				return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) });
			}
			if (u.endsWith("/api/roi") && init?.method === "POST") {
				postedBodies.push(JSON.parse(init.body || "{}"));
				return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true, index: 0 }) });
			}
			if (u.includes("/crop")) {
				cropUrls.push(u);
				return Promise.resolve({
					ok: true, status: 200,
					headers: { get: () => null },
					blob: () => Promise.resolve(new Blob(["png"])),
				});
			}
			return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
		}) as unknown as typeof fetch;

		const osd = Object.assign(() => viewer, {
			Point: class { constructor(public x: number, public y: number) {} },
			Placement: { TOP_LEFT: 1 },
			OverlayRotationMode: { BOUNDING_BOX: 2 },
		});
		const loc = { href: "http://local/s/tok_idonly", pathname: "/s/tok_idonly" };
		const w: Record<string, unknown> = {
			HP_I18N: i18n,
			HP_ViewerCore: { create: () => viewer },
			__SHARE_TOKEN__: "tok_idonly",
			OpenSeadragon: osd,
			URL: { createObjectURL: () => "blob:idonly", revokeObjectURL() {} },
			fetch: fetchImpl,
			location: loc,
			devicePixelRatio: 1,
			innerWidth: 1280,
			innerHeight: 900,
			addEventListener() {},
			removeEventListener() {},
			requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
			setTimeout: (fn: () => void) => fn(),
			clearTimeout() {},
		};
		new Function("window", geoSrc)(w);
		(globalThis as Record<string, unknown>).OpenSeadragon = osd;
		(globalThis as Record<string, unknown>).HP_ViewerCore = w.HP_ViewerCore;
		(globalThis as Record<string, unknown>).document = doc;
		(globalThis as Record<string, unknown>).window = w;
		(globalThis as Record<string, unknown>).fetch = fetchImpl;
		(globalThis as Record<string, unknown>).location = loc;
		(globalThis as Record<string, unknown>).URL = w.URL;

		new Function("window", "document", "fetch", "location", shareSrc)(w, doc, fetchImpl, loc);
		(doc.docListeners["DOMContentLoaded"] || []).forEach((cb) => cb());
		for (let i = 0; i < 16; i++) await Promise.resolve();

		const share = w.HP_SHARE as {
			state: { roi: { x: number; y: number; w: number; h: number; side: number } };
			toggleRoi: (mm: number) => void;
			exportCrop: () => void;
		};

		// 1) 各向异性 MPP（10 / 8.333333）下 6.5mm → w=650, h=780
		share.toggleRoi(6.5);
		expect(share.state.roi.w).toBe(650);
		expect(share.state.roi.h).toBe(780);
		const box = doc.created.filter((e) => e.id === "roi-box").pop() as FakeEl;
		expect(box.parentNode?.id).toBe("overlay-wrapper-roi-box");
		expect(box.parentNode?.style.zIndex).toBe("6");

		// 2) 水平镜像（flipped=true）下向右拖 24 CSS px → 图像 x 减少 24（视觉上向右移 24px）
		const startX = share.state.roi.x;
		flipped = true;
		box.dispatch("pointerdown", { pointerId: 2, button: 0, buttons: 1, clientX: 500, clientY: 300 });
		box.dispatch("pointermove", { pointerId: 2, button: 0, buttons: 1, clientX: 524, clientY: 300 });
		expect(share.state.roi.x).toBe(startX - 24);
		box.dispatch("pointerup", { pointerId: 2, button: 0, buttons: 0, clientX: 524, clientY: 300 });

		// 3) 保存传成对 w=650, h=780 且不传冲突 side_px
		doc.getElementById("roi-label").value = "访客";
		doc.getElementById("save-roi-btn").dispatch("click");
		for (let i = 0; i < 6; i++) await Promise.resolve();
		expect(postedBodies.length).toBe(1);
		expect(postedBodies[0].w).toBe(650);
		expect(postedBodies[0].h).toBe(780);
		expect(postedBodies[0].side_px).toBeUndefined();

		// 4) 无旧别名（name=null）切片点击导出不抛 null.replace，触发非空 PNG 下载文件名且传 w=650&h=780
		let clickedDownload = "";
		const origCreate = doc.createElement;
		doc.createElement = (tag = "div") => {
			const el = origCreate(tag);
			if (tag.toLowerCase() === "a") {
				el.click = () => { clickedDownload = String((el as Record<string, unknown>).download || ""); };
			}
			return el;
		};
		share.exportCrop();
		for (let i = 0; i < 12; i++) await Promise.resolve();
		expect(cropUrls.some((u) => u.includes("w=650&h=780"))).toBe(true);
		expect(clickedDownload).toMatch(/^aniso-strip_6\.5mm_x-?\d+_y-?\d+\.png$/);
	});

	it("Major 3：各向异性 MPP 预设刷新后从列表点击恢复草稿（含 size_mm=0 历史记录）并启用导出且显示真实物理尺寸", async () => {
		const i18n = loadI18nDicts();
		const doc = fakeDoc();
		const viewerEl = doc.getElementById("viewer");
		const overlays = new Map<unknown, { element: unknown; location: unknown }>();
		const viewer = {
			container: viewerEl,
			canvas: fakeEl("osd-canvas", "div", doc),
			currentOverlays: [] as Array<{ element: unknown; location: unknown }>,
			addHandler() {},
			removeHandler() {},
			open() {},
			setMouseNavEnabled() {},
			getOverlayById: (el: unknown) => overlays.get(el) || null,
			addOverlay: (o: { element: unknown; location: unknown }) => {
				overlays.set(o.element, o);
				viewer.currentOverlays.push(o);
			},
			updateOverlay: (el: unknown, loc: unknown) => overlays.set(el, { element: el, location: loc }),
			removeOverlay: (el: unknown) => overlays.delete(el),
			viewport: {
				getCenter: () => ({ x: 0.5, y: 0.5 }),
				viewportToImageCoordinates: () => ({ x: 550, y: 292.5 }),
				imageToViewportRectangle: (x: number, y: number, w: number, h: number) => ({ x, y, width: w, height: h }),
				viewerElementToImageCoordinates: (pt: { x: number; y: number }) => ({ x: pt.x, y: pt.y }),
				imageToViewerElementCoordinates: (pt: { x: number; y: number }) => ({ x: pt.x, y: pt.y }),
				getContainerSize: () => ({ x: 1000, y: 700 }),
				getFlip: () => false,
				toggleFlip() {},
				setRotation() {},
				fitBounds() {},
				goHome() {},
			},
		};

		const cropUrls: string[] = [];
		const savedRois = [
			{
				index: 0,
				annotation_id: "ann_aniso_legacy0",
				token: "tok_aniso_reload",
				slide: null,
				slide_id: "sld_aniso_reload",
				type: "rect",
				x: 225,
				y: -97,
				w: 650,
				h: 780,
				size_mm: 0, // 模拟此前被归零的各向异性 6.5mm 预设
				label: "各向异性旧记录",
				source: "me",
				ts: 1700000000,
			},
		];
		const fetchImpl = vi.fn((url: string) => {
			const u = String(url);
			if (u.endsWith("/api/slides")) {
				return Promise.resolve({
					ok: true, status: 200,
					json: () => Promise.resolve([{
						slide_id: "sld_aniso_reload",
						name: null,
						display_name: "各向异性样本",
						original_filename: "aniso-reload.tif",
						width: 1100, height: 585,
						mpp_x: 10, mpp_y: 8.333333,
						mpp_source: "metadata",
						exists: true,
					}]),
				});
			}
			if (u.endsWith("/api/config")) {
				return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ roi_sizes: [6.5] }) });
			}
			if (u.endsWith("/api/rois")) {
				return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(savedRois) });
			}
			if (u.includes("/crop")) {
				cropUrls.push(u);
				return Promise.resolve({
					ok: true, status: 200,
					headers: { get: () => null },
					blob: () => Promise.resolve(new Blob(["png"])),
				});
			}
			return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
		}) as unknown as typeof fetch;

		const osd = Object.assign(() => viewer, {
			Point: class { constructor(public x: number, public y: number) {} },
			Placement: { TOP_LEFT: 1 },
			OverlayRotationMode: { BOUNDING_BOX: 2 },
		});
		const loc = { href: "http://local/s/tok_aniso_reload", pathname: "/s/tok_aniso_reload" };
		const w: Record<string, unknown> = {
			HP_I18N: i18n,
			HP_ViewerCore: { create: () => viewer },
			__SHARE_TOKEN__: "tok_aniso_reload",
			OpenSeadragon: osd,
			URL: { createObjectURL: () => "blob:aniso", revokeObjectURL() {} },
			fetch: fetchImpl,
			location: loc,
			devicePixelRatio: 1,
			innerWidth: 1280,
			innerHeight: 900,
			addEventListener() {},
			removeEventListener() {},
			requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
			setTimeout: (fn: () => void) => fn(),
			clearTimeout() {},
		};
		new Function("window", geoSrc)(w);
		(globalThis as Record<string, unknown>).OpenSeadragon = osd;
		(globalThis as Record<string, unknown>).HP_ViewerCore = w.HP_ViewerCore;
		(globalThis as Record<string, unknown>).document = doc;
		(globalThis as Record<string, unknown>).window = w;
		(globalThis as Record<string, unknown>).fetch = fetchImpl;
		(globalThis as Record<string, unknown>).location = loc;
		(globalThis as Record<string, unknown>).URL = w.URL;

		new Function("window", "document", "fetch", "location", shareSrc)(w, doc, fetchImpl, loc);
		(doc.docListeners["DOMContentLoaded"] || []).forEach((cb) => cb());
		for (let i = 0; i < 16; i++) await Promise.resolve();

		const exportBtn = doc.getElementById("export-btn");
		const saveBtn = doc.getElementById("save-roi-btn");
		expect(exportBtn.disabled).toBe(true);

		// 列表文案显示真实物理尺寸 6.5mm（不是 0mm 也不是 "0 个点"）
		const panelList = doc.getElementById("roi-panel-list");
		const firstItem = panelList.children[0] as FakeEl;
		expect(firstItem).toBeTruthy();
		const sizeSpan = firstItem.querySelector(".rpi-size") as FakeEl;
		expect(sizeSpan.textContent).toContain("6.5mm");
		expect(sizeSpan.textContent).not.toContain("0mm");

		// 点击列表条目 → 自动按双轴 MPP 恢复草稿框（650×780）并启用导出按钮
		const infoEl = firstItem.querySelector(".ri-info") as FakeEl;
		infoEl.dispatch("click");

		const share = w.HP_SHARE as {
			state: { roiMode: number | null; roi: { x: number; y: number; w: number; h: number } };
			exportCrop: () => void;
		};
		expect(share.state.roiMode).toBe(6.5);
		expect(share.state.roi).toMatchObject({ x: 225, y: -97, w: 650, h: 780 });
		expect(exportBtn.disabled).toBe(false);
		expect(saveBtn.disabled).toBe(false);

		share.exportCrop();
		for (let i = 0; i < 12; i++) await Promise.resolve();
		expect(cropUrls.some((u) => u.includes("x=225&y=-97&w=650&h=780"))).toBe(true);
	});

	it("Major 回归：custom 分享点击 400×400 px (size_mm=0) 列表项恢复精确草稿框并启用导出且不误高亮预设（preset_only 下保存钮保持禁用）", async () => {
		const i18n = loadI18nDicts();
		const doc = fakeDoc();
		const viewerEl = doc.getElementById("viewer");
		const overlays = new Map<unknown, { element: unknown; location: unknown }>();
		const viewer = {
			container: viewerEl,
			canvas: fakeEl("osd-canvas", "div", doc),
			currentOverlays: [] as Array<{ element: unknown; location: unknown }>,
			addHandler() {},
			removeHandler() {},
			open() {},
			setMouseNavEnabled() {},
			getOverlayById: (el: unknown) => overlays.get(el) || null,
			addOverlay: (o: { element: unknown; location: unknown }) => {
				overlays.set(o.element, o);
				viewer.currentOverlays.push(o);
			},
			updateOverlay: (el: unknown, loc: unknown) => overlays.set(el, { element: el, location: loc }),
			removeOverlay: (el: unknown) => overlays.delete(el),
			viewport: {
				getCenter: () => ({ x: 0.5, y: 0.5 }),
				viewportToImageCoordinates: () => ({ x: 550, y: 292.5 }),
				imageToViewportRectangle: (x: number, y: number, w: number, h: number) => ({ x, y, width: w, height: h }),
				viewerElementToImageCoordinates: (pt: { x: number; y: number }) => ({ x: pt.x, y: pt.y }),
				imageToViewerElementCoordinates: (pt: { x: number; y: number }) => ({ x: pt.x, y: pt.y }),
				getContainerSize: () => ({ x: 1000, y: 700 }),
				getFlip: () => false,
				toggleFlip() {},
				setRotation() {},
				fitBounds() {},
				goHome() {},
			},
		};

		const cropUrls: string[] = [];
		const savedRois = [
			{
				index: 0,
				annotation_id: "ann_custom_400",
				token: "tok_custom_reopen",
				slide: "custom-slide.tif",
				slide_id: "sld_custom_reopen",
				type: "rect",
				x: 120,
				y: 80,
				w: 400,
				h: 400,
				side_px: 400,
				size_mm: 0,
				label: "自定义400方框",
				source: "me",
				ts: 1700000100,
			},
			{
				index: 1,
				annotation_id: "ann_custom_nonsq",
				token: "tok_custom_reopen",
				slide: "custom-slide.tif",
				slide_id: "sld_custom_reopen",
				type: "rect",
				x: 50,
				y: 60,
				w: 500,
				h: 300,
				size_mm: 0,
				label: "自定义非方形",
				source: "me",
				ts: 1700000200,
			},
		];
		const fetchImpl = vi.fn((url: string) => {
			const u = String(url);
			if (u.endsWith("/api/slides")) {
				return Promise.resolve({
					ok: true, status: 200,
					json: () => Promise.resolve([{
						slide_id: "sld_custom_reopen",
						name: "custom-slide.tif",
						display_name: "自定义样本",
						original_filename: "custom-slide.tif",
						width: 1100, height: 800,
						mpp_x: 10, mpp_y: 10,
						mpp_source: "metadata",
						exists: true,
					}]),
				});
			}
			if (u.endsWith("/api/config")) {
				return Promise.resolve({
					ok: true, status: 200,
					json: () => Promise.resolve({ roi_sizes: [6, 6.5], rect_policy: "custom" }),
				});
			}
			if (u.endsWith("/api/rois")) {
				return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(savedRois) });
			}
			if (u.includes("/crop")) {
				cropUrls.push(u);
				return Promise.resolve({
					ok: true, status: 200,
					headers: { get: () => null },
					blob: () => Promise.resolve(new Blob(["png"])),
				});
			}
			return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
		}) as unknown as typeof fetch;

		const osd = Object.assign(() => viewer, {
			Point: class { constructor(public x: number, public y: number) {} },
			Placement: { TOP_LEFT: 1 },
			OverlayRotationMode: { BOUNDING_BOX: 2 },
		});
		const loc = { href: "http://local/s/tok_custom_reopen", pathname: "/s/tok_custom_reopen" };
		const w: Record<string, unknown> = {
			HP_I18N: i18n,
			HP_ViewerCore: { create: () => viewer },
			__SHARE_TOKEN__: "tok_custom_reopen",
			OpenSeadragon: osd,
			URL: { createObjectURL: () => "blob:custom", revokeObjectURL() {} },
			fetch: fetchImpl,
			location: loc,
			devicePixelRatio: 1,
			innerWidth: 1280,
			innerHeight: 900,
			addEventListener() {},
			removeEventListener() {},
			requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
			setTimeout: (fn: () => void) => fn(),
			clearTimeout() {},
		};
		new Function("window", geoSrc)(w);
		(globalThis as Record<string, unknown>).OpenSeadragon = osd;
		(globalThis as Record<string, unknown>).HP_ViewerCore = w.HP_ViewerCore;
		(globalThis as Record<string, unknown>).document = doc;
		(globalThis as Record<string, unknown>).window = w;
		(globalThis as Record<string, unknown>).fetch = fetchImpl;
		(globalThis as Record<string, unknown>).location = loc;
		(globalThis as Record<string, unknown>).URL = w.URL;

		new Function("window", "document", "fetch", "location", shareSrc)(w, doc, fetchImpl, loc);
		(doc.docListeners["DOMContentLoaded"] || []).forEach((cb) => cb());
		for (let i = 0; i < 16; i++) await Promise.resolve();

		const exportBtn = doc.getElementById("export-btn");
		const saveBtn = doc.getElementById("save-roi-btn");
		const roi6Btn = doc.getElementById("roi-6");
		const roi65Btn = doc.getElementById("roi-6-5");
		expect(exportBtn.disabled).toBe(true);

		// 点击列表中 400×400 px, size_mm=0 的自定义方框 → 恢复精确草稿框并启用导出
		const panelList = doc.getElementById("roi-panel-list");
		const firstItem = panelList.children[0] as FakeEl;
		expect(firstItem).toBeTruthy();
		(firstItem.querySelector(".ri-info") as FakeEl).dispatch("click");

		const share = w.HP_SHARE as {
			state: {
				roiMode: number | null;
				roiDraftActive: boolean;
				rectPolicy: string;
				roi: { x: number; y: number; w: number; h: number };
			};
			exportCrop: () => void;
		};
		expect(share.state.rectPolicy).toBe("custom");
		expect(share.state.roiMode).toBeNull();
		expect(share.state.roiDraftActive).toBe(true);
		expect(share.state.roi).toMatchObject({ x: 120, y: 80, w: 400, h: 400 });
		expect(roi6Btn.classList.contains("active")).toBe(false);
		expect(roi65Btn.classList.contains("active")).toBe(false);
		expect(exportBtn.disabled).toBe(false);
		expect(saveBtn.disabled).toBe(false);

		const roiBox = doc.created.filter((e) => e.id === "roi-box").pop() as FakeEl;
		expect(roiBox).toBeTruthy();
		const boxLabel = roiBox.querySelector(".roi-label") as FakeEl;
		expect(boxLabel.textContent).toContain("4.00mm × 4.00mm");
		expect(boxLabel.textContent).not.toContain("null");

		// 导出传精确 x=120&y=80&w=400&h=400，且文件名不含 nullmm，导出后按钮保持可用
		let downloaded = "";
		const origCreate = doc.createElement;
		doc.createElement = (tag = "div") => {
			const el = origCreate(tag);
			if (tag.toLowerCase() === "a") {
				el.click = () => { downloaded = String((el as Record<string, unknown>).download || ""); };
			}
			return el;
		};
		share.exportCrop();
		for (let i = 0; i < 12; i++) await Promise.resolve();
		expect(cropUrls.some((u) => u.includes("x=120&y=80&w=400&h=400"))).toBe(true);
		expect(downloaded).toMatch(/^custom-slide_400x400px_x120_y80\.png$/);
		expect(exportBtn.disabled).toBe(false);

		// 同样支持点击非正方形自定义矩形（500×300）并在 preset_only 下禁保存但不禁导出
		share.state.rectPolicy = "preset_only";
		const secondItem = panelList.children[1] as FakeEl;
		(secondItem.querySelector(".ri-info") as FakeEl).dispatch("click");
		expect(share.state.roiMode).toBeNull();
		expect(share.state.roi).toMatchObject({ x: 50, y: 60, w: 500, h: 300 });
		expect(exportBtn.disabled).toBe(false);
		expect(saveBtn.disabled).toBe(true);
	});

	it("Minor 回归：662×795 px (10 / 8.333 MPP) 列表与草稿文案显示双轴实测物理尺寸而非名义 6.5mm，无标尺回退 px", async () => {
		const i18n = loadI18nDicts();
		const doc = fakeDoc();
		const viewerEl = doc.getElementById("viewer");
		const overlays = new Map<unknown, { element: unknown; location: unknown }>();
		const viewer = {
			container: viewerEl,
			canvas: fakeEl("osd-canvas", "div", doc),
			currentOverlays: [] as Array<{ element: unknown; location: unknown }>,
			addHandler() {},
			removeHandler() {},
			open() {},
			setMouseNavEnabled() {},
			getOverlayById: (el: unknown) => overlays.get(el) || null,
			addOverlay: (o: { element: unknown; location: unknown }) => {
				overlays.set(o.element, o);
				viewer.currentOverlays.push(o);
			},
			updateOverlay: (el: unknown, loc: unknown) => overlays.set(el, { element: el, location: loc }),
			removeOverlay: (el: unknown) => overlays.delete(el),
			viewport: {
				getCenter: () => ({ x: 0.5, y: 0.5 }),
				viewportToImageCoordinates: () => ({ x: 550, y: 292.5 }),
				imageToViewportRectangle: (x: number, y: number, w: number, h: number) => ({ x, y, width: w, height: h }),
				viewerElementToImageCoordinates: (pt: { x: number; y: number }) => ({ x: pt.x, y: pt.y }),
				imageToViewerElementCoordinates: (pt: { x: number; y: number }) => ({ x: pt.x, y: pt.y }),
				getContainerSize: () => ({ x: 1000, y: 700 }),
				getFlip: () => false,
				toggleFlip() {},
				setRotation() {},
				fitBounds() {},
				goHome() {},
			},
		};

		const cropUrls: string[] = [];
		const savedRois = [
			{
				index: 0,
				annotation_id: "ann_tol_662_795",
				token: "tok_aniso_tol",
				slide: "aniso-tol.tif",
				slide_id: "sld_aniso_tol",
				type: "rect",
				x: 100,
				y: -50,
				w: 662,
				h: 795,
				size_mm: 6.5,
				label: "容差内6.5预设",
				source: "me",
				ts: 1700000300,
			},
			{
				index: 1,
				annotation_id: "ann_noscale_400",
				token: "tok_aniso_tol",
				slide: "raster.bmp",
				slide_id: "sld_noscale",
				type: "rect",
				x: 10,
				y: 20,
				w: 400,
				h: 400,
				size_mm: 0,
				label: "无标尺方框",
				source: "me",
				ts: 1700000400,
			},
		];
		const fetchImpl = vi.fn((url: string) => {
			const u = String(url);
			if (u.endsWith("/api/slides")) {
				return Promise.resolve({
					ok: true, status: 200,
					json: () => Promise.resolve([
						{
							slide_id: "sld_aniso_tol",
							name: "aniso-tol.tif",
							display_name: "各向异性容差样本",
							original_filename: "aniso-tol.tif",
							width: 1100, height: 585,
							mpp_x: 10, mpp_y: 8.333,
							mpp_source: "metadata",
							exists: true,
						},
						{
							slide_id: "sld_noscale",
							name: "raster.bmp",
							display_name: "普通图片",
							original_filename: "raster.bmp",
							width: 1000, height: 800,
							mpp_x: null, mpp_y: null,
							mpp_source: "missing",
							exists: true,
						},
					]),
				});
			}
			if (u.endsWith("/api/config")) {
				return Promise.resolve({
					ok: true, status: 200,
					json: () => Promise.resolve({ roi_sizes: [6, 6.5], rect_policy: "preset_only" }),
				});
			}
			if (u.endsWith("/api/rois")) {
				return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(savedRois) });
			}
			if (u.includes("/crop")) {
				cropUrls.push(u);
				return Promise.resolve({
					ok: true, status: 200,
					headers: { get: () => null },
					blob: () => Promise.resolve(new Blob(["png"])),
				});
			}
			return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
		}) as unknown as typeof fetch;

		const osd = Object.assign(() => viewer, {
			Point: class { constructor(public x: number, public y: number) {} },
			Placement: { TOP_LEFT: 1 },
			OverlayRotationMode: { BOUNDING_BOX: 2 },
		});
		const loc = { href: "http://local/s/tok_aniso_tol", pathname: "/s/tok_aniso_tol" };
		const w: Record<string, unknown> = {
			HP_I18N: i18n,
			HP_ViewerCore: { create: () => viewer },
			__SHARE_TOKEN__: "tok_aniso_tol",
			OpenSeadragon: osd,
			URL: { createObjectURL: () => "blob:tol", revokeObjectURL() {} },
			fetch: fetchImpl,
			location: loc,
			devicePixelRatio: 1,
			innerWidth: 1280,
			innerHeight: 900,
			addEventListener() {},
			removeEventListener() {},
			requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
			setTimeout: (fn: () => void) => fn(),
			clearTimeout() {},
		};
		new Function("window", geoSrc)(w);
		(globalThis as Record<string, unknown>).OpenSeadragon = osd;
		(globalThis as Record<string, unknown>).HP_ViewerCore = w.HP_ViewerCore;
		(globalThis as Record<string, unknown>).document = doc;
		(globalThis as Record<string, unknown>).window = w;
		(globalThis as Record<string, unknown>).fetch = fetchImpl;
		(globalThis as Record<string, unknown>).location = loc;
		(globalThis as Record<string, unknown>).URL = w.URL;

		new Function("window", "document", "fetch", "location", shareSrc)(w, doc, fetchImpl, loc);
		(doc.docListeners["DOMContentLoaded"] || []).forEach((cb) => cb());
		for (let i = 0; i < 16; i++) await Promise.resolve();

		// 1) 662×795 px @ (10 / 8.333 MPP) 列表文案显示双轴实测 6.62×6.62mm，而非名义 6.5mm
		const panelList = doc.getElementById("roi-panel-list");
		const tolItem = panelList.children[0] as FakeEl;
		const tolSizeSpan = tolItem.querySelector(".rpi-size") as FakeEl;
		expect(tolSizeSpan.textContent).toContain("6.62×6.62mm");
		expect(tolSizeSpan.textContent).not.toContain("6.5mm");

		// 2) 无物理标尺条目回退展示 w×h px
		const noScaleItem = panelList.children[1] as FakeEl;
		const noScaleSizeSpan = noScaleItem.querySelector(".rpi-size") as FakeEl;
		expect(noScaleSizeSpan.textContent).toContain("400×400 px");

		// 3) 点击容差内条目仍正确识别 6.5mm 预设高亮并保留精确 662×795 像素尺寸与实测草稿标签
		(tolItem.querySelector(".ri-info") as FakeEl).dispatch("click");
		const share = w.HP_SHARE as {
			state: { roiMode: number | null; roi: { x: number; y: number; w: number; h: number } };
			exportCrop: () => void;
		};
		expect(share.state.roiMode).toBe(6.5);
		expect(doc.getElementById("roi-6-5").classList.contains("active")).toBe(true);
		expect(share.state.roi).toMatchObject({ x: 100, y: -50, w: 662, h: 795 });
		const roiBox = doc.created.filter((e) => e.id === "roi-box").pop() as FakeEl;
		expect((roiBox.querySelector(".roi-label") as FakeEl).textContent).toContain("6.62mm × 6.62mm");

		share.exportCrop();
		for (let i = 0; i < 12; i++) await Promise.resolve();
		expect(cropUrls.some((u) => u.includes("x=100&y=-50&w=662&h=795"))).toBe(true);
	});
});

describe("主站回归：旋转/镜像拖拽、锁比例拖柄与 390px 窄屏面板", () => {
	it("Major 4：180° 旋转（含镜像）默认缩放及全屏大框下，#anno-obj-toolbar 绝不遮挡可见四角手柄中心", async () => {
		const h = await bootNarrowMainApp();
		const doc = h.doc;
		const st = h.hooks.viewerState as unknown as {
			roi: { x: number; y: number; w: number; h: number };
			rotation: number;
			flipped: boolean;
		};
		const viewerEl = doc.getElementById("viewer");
		viewerEl.clientWidth = 1540;
		viewerEl.clientHeight = 980;
		(h.viewer.viewport as Record<string, unknown>).getContainerSize = () => ({ x: 1540, y: 980 });
		(h.viewer.viewport as Record<string, unknown>).setRotation = () => {};

		// 开启矩形工具与 6.5mm 草稿框以创建 #anno-obj-toolbar
		doc.getElementById("roi-rect-btn").dispatch("click");
		const preset = doc.getElementById("roi-preset-select");
		preset.value = "6.5";
		preset.dispatch("change");
		const toolbar = doc.created.filter((e) => e.id === "anno-obj-toolbar").pop() as FakeEl;
		expect(toolbar).toBeTruthy();
		toolbar.offsetWidth = 240;
		toolbar.offsetHeight = 46;

		function assertClearOfCorners(
			corners: Array<[number, number]>,
			barLeft: number,
			barTop: number,
			barW: number,
			barH: number,
			minMargin = 6,
		) {
			for (const [cx, cy] of corners) {
				const overlaps =
					barLeft < cx + minMargin &&
					barLeft + barW > cx - minMargin &&
					barTop < cy + minMargin &&
					barTop + barH > cy - minMargin;
				expect(overlaps, `toolbar (${barLeft},${barTop},${barW}x${barH}) overlaps corner (${cx},${cy})`).toBe(false);
			}
		}

		// 场景 A（1540×980 默认缩放 + 180° 旋转，上下撑满但左右有余）&
		// 场景 B（放大至四侧均放不下，必须落入框内避开四角/四边手柄）
		for (const flipped of [false, true]) {
			st.rotation = 180;
			st.flipped = flipped;
			(h.viewer.viewport as Record<string, unknown>).getFlip = () => flipped;

			// 场景 A：650×650 框投影到屏幕 x=356..1184, y=20..960（180° 旋转映射）
			st.roi = { x: 225, y: -32, w: 650, h: 650 };
			(h.viewer.viewport as Record<string, unknown>).imageToViewerElementCoordinates = (pt: { x: number; y: number }) => {
				// 180° 旋转：图像 (225,-32)→右下，(875,618)→左上 (356,20)
				const nx = (pt.x - 225) / 650;
				const ny = (pt.y - (-32)) / 650;
				const sxUnflipped = 1184 - nx * 828;
				const sy = 960 - ny * 940;
				return { x: sxUnflipped, y: sy };
			};
			(h.viewer.viewport as Record<string, unknown>).getRotation = () => 180;
			// 通过触发 rotate-btn（90°→180°）走真实 rotate() → updateRoiOverlay() → updateAnnoToolbarPos()
			st.rotation = 90;
			doc.getElementById("rotate-btn").dispatch("click");
			expect(st.rotation).toBe(180);
			const leftA = parseInt(toolbar.style.left || "0", 10);
			const topA = parseInt(toolbar.style.top || "0", 10);
			// 计算可见四角（imgToCanvas 在 flipped=true 时做 1540 - sx）
			const cornersA: Array<[number, number]> = [
				[flipped ? 1540 - 1184 : 356, 20],
				[flipped ? 1540 - 356 : 1184, 20],
				[flipped ? 1540 - 356 : 1184, 960],
				[flipped ? 1540 - 1184 : 356, 960],
			];
			assertClearOfCorners(cornersA, leftA, topA, 240, 46, 6);
			expect(leftA).toBeGreaterThanOrEqual(8);
			expect(leftA + 240).toBeLessThanOrEqual(1532);
			expect(topA).toBeGreaterThanOrEqual(8);
			expect(topA + 46).toBeLessThanOrEqual(972);

			// 场景 B：框充满整个视口（10..1530 × 10..970），四侧均放不下必须落入内部居中避让四角柄
			(h.viewer.viewport as Record<string, unknown>).imageToViewerElementCoordinates = (pt: { x: number; y: number }) => {
				const nx = (pt.x - 225) / 650;
				const ny = (pt.y - (-32)) / 650;
				return { x: 1530 - nx * 1520, y: 970 - ny * 960 };
			};
			st.rotation = 90;
			doc.getElementById("rotate-btn").dispatch("click");
			const leftB = parseInt(toolbar.style.left || "0", 10);
			const topB = parseInt(toolbar.style.top || "0", 10);
			const cornersB: Array<[number, number]> = [
				[10, 10], [1530, 10], [1530, 970], [10, 970],
			];
			assertClearOfCorners(cornersB, leftB, topB, 240, 46, 18);
		}
	});

	it("Major 6 + Minor 10 + Minor 11：旋转/镜像拖拽与叠加层级、锁比例拖柄缩放、390px 面板不溢出", async () => {
		const styleCss = readFileSync(resolve(here, "../../static/style.css"), "utf8");
		const shareCss = readFileSync(resolve(here, "../../static/share.css"), "utf8");
		// 1) CSS 保障 #overlay-wrapper-roi-box 层级 > .anno-canvas(5)，且 .roi-settings 允许换行限宽
		expect(styleCss).toMatch(/#overlay-wrapper-roi-box\s*\{[^}]*z-index:\s*6/);
		expect(shareCss).toMatch(/#overlay-wrapper-roi-box\s*\{[^}]*z-index:\s*6/);
		expect(styleCss).toMatch(/\.roi-settings\s*\{[^}]*flex-wrap:\s*wrap/);
		expect(styleCss).toMatch(/\.roi-settings\s*\{[^}]*max-width:\s*calc\(100vw - 16px\)/);

		// 2) 运行时验证：锁比例拖柄缩放 + 镜像拖拽/句柄方向 + 90°旋转拖拽 + 390px 窄屏定位
		const h = await bootNarrowMainApp();
		const doc = h.doc;
		const win = (globalThis as Record<string, unknown>).window as Record<string, unknown>;
		const st = h.hooks.viewerState as unknown as {
			roi: { x: number; y: number; w: number; h: number };
			roiLockRatio: boolean;
			rotation: number;
			flipped: boolean;
		};

		// 390px 窄屏打开矩形工具：#roi-settings 限制 maxWidth <= 374px，不溢出视口
		win.innerWidth = 390;
		const roiBtn = doc.getElementById("roi-rect-btn");
		roiBtn.getBoundingClientRect = () => ({ width: 40, height: 32, left: 340, top: 8, right: 380, bottom: 40 } as unknown as { width: number; height: number; left: number; top: number });
		const roiSettings = doc.getElementById("roi-settings");
		roiSettings.offsetWidth = 360;
		roiSettings.offsetHeight = 64;
		roiBtn.dispatch("click");
		expect(roiSettings.style.maxWidth).toBe("374px");
		const popLeft = parseInt(roiSettings.style.left || "0", 10);
		expect(popLeft).toBeGreaterThanOrEqual(8);
		expect(popLeft + roiSettings.offsetWidth).toBeLessThanOrEqual(382);

		// 通过预设创建 roiBox，再设为 700×700 开启锁比例拖右柄 +42px → 742×742
		const preset = doc.getElementById("roi-preset-select");
		preset.value = "6.5";
		preset.dispatch("change");
		st.roi = { x: 100, y: 100, w: 700, h: 700 };
		st.roiLockRatio = true;
		const box = doc.created.filter((e) => e.id === "roi-box").pop() as FakeEl;
		const rightHandle = box.children.find((c) => c.dataset.handle === "r") as FakeEl;
		expect(rightHandle).toBeTruthy();

		box.dispatch("pointerdown", {
			pointerId: 10, button: 0, buttons: 1, clientX: 800, clientY: 450, target: rightHandle,
		});
		box.dispatch("pointermove", {
			pointerId: 10, button: 0, buttons: 1, clientX: 842, clientY: 450, target: rightHandle,
		});
		expect(st.roi.w).toBe(742);
		expect(st.roi.h).toBe(742);
		box.dispatch("pointerup", { pointerId: 10, button: 0, buttons: 0, clientX: 842, clientY: 450 });

		// 镜像下平移（flipped=true, containerW=1000）：向右拖 24 CSS px → 图像 x -24（视觉向右移 24px）
		let flipped = true;
		(h.viewer.viewport as Record<string, unknown>).getFlip = () => flipped;
		(h.viewer.viewport as Record<string, unknown>).getContainerSize = () => ({ x: 1000, y: 700 });
		st.flipped = true;
		st.roiLockRatio = false;
		st.roi = { x: 200, y: 100, w: 300, h: 300 };
		box.dispatch("pointerdown", { pointerId: 11, button: 0, buttons: 1, clientX: 500, clientY: 250, target: box });
		box.dispatch("pointermove", { pointerId: 11, button: 0, buttons: 1, clientX: 524, clientY: 250, target: box });
		expect(st.roi.x).toBe(176);
		box.dispatch("pointerup", { pointerId: 11, button: 0, buttons: 0, clientX: 524, clientY: 250 });

		// 镜像下拖视觉左柄（roi-l，在图像空间对应右边 x+w=476）向左拖 50 CSS px → 右边扩大 50，w 变为 350，x 锚定 176
		const leftHandle = box.children.find((c) => c.dataset.handle === "l") as FakeEl;
		// 视觉左柄在 screen x = 1000 - (176 + 300) = 524，向左拖 50 → screen x = 474（unflipped x = 526）
		box.dispatch("pointerdown", { pointerId: 12, button: 0, buttons: 1, clientX: 524, clientY: 250, target: leftHandle });
		box.dispatch("pointermove", { pointerId: 12, button: 0, buttons: 1, clientX: 474, clientY: 250, target: leftHandle });
		expect(st.roi.x).toBe(176);
		expect(st.roi.w).toBe(350);
		box.dispatch("pointerup", { pointerId: 12, button: 0, buttons: 0, clientX: 474, clientY: 250 });

		// 90° 旋转下平移（viewerElementToImageCoordinates 模拟 90° 逆旋转：dx_screen → dy_img, dy_screen → -dx_img）
		flipped = false;
		st.flipped = false;
		st.rotation = 90;
		(h.viewer.viewport as Record<string, unknown>).viewerElementToImageCoordinates = (pt: { x: number; y: number }) => ({
			x: -pt.y, y: pt.x,
		});
		st.roi = { x: 200, y: 100, w: 300, h: 300 };
		box.dispatch("pointerdown", { pointerId: 13, button: 0, buttons: 1, clientX: 300, clientY: 200, target: box });
		box.dispatch("pointermove", { pointerId: 13, button: 0, buttons: 1, clientX: 330, clientY: 220, target: box });
		expect(st.roi.x).toBe(180);
		expect(st.roi.y).toBe(130);
		box.dispatch("pointerup", { pointerId: 13, button: 0, buttons: 0, clientX: 330, clientY: 220 });
	});
});

describe("双语词典 static/i18n.js 成对完整性", () => {
	it("zh 与 en 键集合完全一致且包含超框提示键", () => {
		const i18n = loadI18nDicts();
		const zhKeys = Object.keys(i18n.DICT.zh).sort();
		const enKeys = Object.keys(i18n.DICT.en).sort();
		expect(zhKeys).toEqual(enKeys);
		for (const k of ["roi.oob.hint", "roi.oob.short", "roi.input.invalid", "roi.out.of.range"]) {
			expect(i18n.DICT.zh[k]).toBeTruthy();
			expect(i18n.DICT.en[k]).toBeTruthy();
		}
	});
});
