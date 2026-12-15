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
		expect(share.state.roi).toEqual({ x: 175, y: -32, side: 650 });
		const box = doc.created.filter((e) => e.id === "roi-box").pop() as FakeEl;
		expect(box.classList.contains("roi-oob")).toBe(true);
		const lbl = box.querySelector(".roi-label") as FakeEl;
		expect(lbl.textContent).toContain("6.5mm × 6.5mm");
		expect(lbl.textContent).toContain("超出边界（导出补白底）");

		// 拖拽向左超出左界，且拖过头时被保交集夹取到 1 - 650
		box.dispatch("pointerdown", { pointerId: 1, button: 0, buttons: 1, clientX: 400, clientY: 200 });
		box.dispatch("pointermove", { pointerId: 1, button: 0, buttons: 1, clientX: 150, clientY: 160 });
		expect(share.state.roi).toEqual({ x: -75, y: -72, side: 650 });
		box.dispatch("pointermove", { pointerId: 1, button: 0, buttons: 1, clientX: -5000, clientY: -5000 });
		expect(share.state.roi).toEqual({ x: 1 - 650, y: 1 - 650, side: 650 });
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
