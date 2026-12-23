/**
 * 「保存图片 / 导出图片」支持已选中矩形与状态同步前端单测。
 *
 * 覆盖主工作台 static/app.js、分享页 static/share.js、模板与双语词典：
 *   1. 初始加载切片无选中态：#save-btn 置灰且含清晰 title 提示；
 *   2. 拖动拉框自动保存并自动高亮选中：#save-btn 保持点亮，就近工具条含「保存图片」快捷钮，
 *      调用 saveCrop() 导出该矩形（含越界矩形负坐标白边补齐场景）；
 *   3. 点击画布 / 标注列表已有矩形（含只读矩形）：#save-btn 点亮且导出参数与该矩形坐标一致；
 *   4. 切到多边形 / 取消选中 / 删除该矩形 / 切换切片：#save-btn 立即置灰并恢复禁用提示；
 *   5. 导出进行中按 Esc 撤稿或取消选中：finally 结束后 #save-btn 正确保持置灰（无竞态误亮）；
 *   6. 分享页画布直接点击已有矩形：#export-btn 点亮、就近工具条提供导出入口并可正常导出，
 *      切非矩形 / 取消选中 / 导出途中取消选中后正确置灰；
 *   7. 模板默认提示、缓存版本号 ?v=20261223a 与 i18n 中英成对校验。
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
const appShellSrc = readFileSync(resolve(here, "../../templates/_app_shell.html"), "utf8");
const indexHtmlSrc = readFileSync(resolve(here, "../../templates/index.html"), "utf8");
const shareHtmlSrc = readFileSync(resolve(here, "../../templates/share.html"), "utf8");

const SLIDE = "demo-rect.svs";
const SLIDE_ID = "sld_saveimg001";
const SLIDE_2 = "demo-other.svs";
const SLIDE_2_ID = "sld_saveimg002";
const SLIDE_W = 1000;
const SLIDE_H = 600;
const SLIDE_MPP = 10;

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
	closest: (sel?: string) => FakeEl | null;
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
				if (on) classes.add(n); else classes.delete(n);
				return on;
			},
		},
		setAttribute(k, v) {
			attrs.set(k, String(v));
			if (k === "title") el.title = String(v);
		},
		getAttribute: (k) => (attrs.has(k) ? attrs.get(k)! : null),
		addEventListener(type, cb) {
			(listeners[type] ||= []).push(cb);
		},
		removeEventListener(type, cb) {
			const arr = listeners[type];
			if (!arr) return;
			const idx = arr.indexOf(cb);
			if (idx >= 0) arr.splice(idx, 1);
		},
		dispatch(type, evt = {}) {
			const e = Object.assign({
				type,
				target: el,
				currentTarget: el,
				preventDefault() {},
				stopPropagation() {},
			}, evt);
			for (const cb of (listeners[type] || []).slice()) cb(e);
		},
		appendChild(c) {
			c.parentNode = el;
			children.push(c);
			return c;
		},
		insertBefore(c) {
			c.parentNode = el;
			children.push(c);
			return c;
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
		querySelector(sel) {
			const cls = sel.startsWith(".") ? sel.slice(1) : "";
			const walk = (node: FakeEl): FakeEl | null => {
				for (const ch of node.children) {
					if (cls && ch.classList.contains(cls)) return ch;
					const hit = walk(ch);
					if (hit) return hit;
				}
				return null;
			};
			return walk(el);
		},
		querySelectorAll(sel = "") {
			const cls = sel.startsWith(".") ? sel.slice(1) : "";
			const out: FakeEl[] = [];
			const walk = (node: FakeEl) => {
				for (const ch of node.children) {
					if (!cls || ch.classList.contains(cls)) out.push(ch);
					walk(ch);
				}
			};
			walk(el);
			return out;
		},
		closest() { return null; },
		focus() {},
		click() { el.dispatch("click"); },
		getContext: () => ({
			clearRect() {}, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fill() {},
			strokeRect() {}, fillRect() {}, fillText() {}, translate() {}, rotate() {},
			scale() {}, setTransform() {}, setLineDash() {}, arc() {}, closePath() {}, quadraticCurveTo() {},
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
	api.setLang("zh");
	return Object.assign(api, {
		DICT: w.__DICT as { zh: Record<string, string>; en: Record<string, string> },
	});
}

function makeViewer(doc: FakeDoc) {
	const container = doc.getElementById("viewer");
	const overlays = new Map<unknown, unknown>();
	const handlers: Record<string, Array<(e?: unknown) => void>> = {};
	const viewer = {
		container,
		currentOverlays: [] as unknown[],
		mouseNavEnabled: true,
		world: {
			getItemCount: () => 1,
			getItemAt: () => ({ getContentSize: () => ({ x: SLIDE_W, y: SLIDE_H }) }),
		},
		viewport: {
			viewerElementToImageCoordinates: (p: { x: number; y: number }) => ({ x: p.x, y: p.y }),
			imageToViewportRectangle: (x: number, y: number, w: number, h: number) => ({ x, y, w, h }),
			imageToViewerElementCoordinates: (x: number, y: number) => ({ x, y }),
			getCenter: () => ({ x: SLIDE_W / 2, y: SLIDE_H / 2 }),
			viewportToImageCoordinates: (p: { x: number; y: number }) => ({ x: p.x, y: p.y }),
			getContainerSize: () => ({ x: 1000, y: 700 }),
			getZoom: () => 1,
			getRotation: () => 0,
			getFlip: () => false,
			fitBounds() {},
			goHome() {},
			setRotation() {},
			toggleFlip() {},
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
		addHandler(type: string, cb: (e?: unknown) => void) {
			(handlers[type] ||= []).push(cb);
		},
		removeHandler(type: string, cb: (e?: unknown) => void) {
			const arr = handlers[type];
			if (!arr) return;
			const i = arr.indexOf(cb);
			if (i >= 0) arr.splice(i, 1);
		},
		open() {
			(handlers["open"] || []).slice().forEach((cb) => cb({}));
		},
		close() {},
		destroy() {},
		isAnimating: () => false,
	};
	return { viewer, overlays };
}

async function flush(n = 16) {
	for (let i = 0; i < n; i++) await Promise.resolve();
}

interface MainBootOpts {
	initialItems?: Array<Record<string, unknown>>;
	deferCrop?: boolean;
	deferSlide2Info?: boolean;
}

async function bootMainApp(opts: MainBootOpts = {}) {
	const doc = fakeDoc();
	const i18n = loadI18nDicts();
	const mv = makeViewer(doc);
	const cropUrls: string[] = [];
	const postBodies: Array<Record<string, unknown>> = [];
	const serverItems: Array<Record<string, unknown>> = (opts.initialItems || []).map((x) => ({ ...x }));
	let resolveDeferredCrop: (() => void) | null = null;
	let resolveDeferredSlide2Info: (() => void) | null = null;

	const fetchImpl = vi.fn((url: string, init?: RequestInit) => {
		const u = String(url);
		const method = (init?.method || "GET").toUpperCase();
		if (u.includes("/crop")) {
			cropUrls.push(u);
			if (opts.deferCrop) {
				return new Promise((resolve) => {
					resolveDeferredCrop = () => resolve({
						ok: true,
						status: 200,
						blob: () => Promise.resolve(new Blob(["png"])),
					});
				});
			}
			return Promise.resolve({
				ok: true,
				status: 200,
				blob: () => Promise.resolve(new Blob(["png"])),
			});
		}
		if (u.includes("/api/annotation/id/") && method === "DELETE") {
			const aid = decodeURIComponent(u.split("/api/annotation/id/")[1]!.split("?")[0]!);
			for (let i = serverItems.length - 1; i >= 0; i--) {
				if (String(serverItems[i]!.annotation_id) === aid) serverItems.splice(i, 1);
			}
			return Promise.resolve({
				ok: true, status: 200, clone() { return this; },
				json: () => Promise.resolve({ ok: true }),
			});
		}
		if (u.includes("/api/annotation") && method === "POST") {
			const parsed = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
			postBodies.push(parsed);
			const createdId = "anno-auto-" + (serverItems.length + 1);
			serverItems.push({
				annotation_id: createdId,
				token: "admin",
				index: serverItems.length,
				ts: 1700001000 + serverItems.length,
				slide: parsed.slide,
				slide_id: parsed.slide_id || SLIDE_ID,
				type: parsed.type || "rect",
				x: parsed.x,
				y: parsed.y,
				w: parsed.w,
				h: parsed.h,
				side_px: parsed.side_px,
				label: parsed.label || "管理员",
				note: parsed.note || "",
				can_edit: true,
				revision: 1,
			});
			return Promise.resolve({
				ok: true, status: 200, clone() { return this; },
				json: () => Promise.resolve({ annotation_id: createdId, revision: 1, index: serverItems.length - 1 }),
			});
		}
		if (u.includes(`/api/slides/${SLIDE_2_ID}/info`) || u.includes(`/api/slide/${SLIDE_2}/info`)) {
			const makeSlide2Resp = () => ({
				ok: true, status: 200, clone() { return this; },
				json: () => Promise.resolve({
					name: SLIDE_2, slide_id: SLIDE_2_ID, display_name: "", original_filename: SLIDE_2,
					width: 800, height: 800, mpp_x: SLIDE_MPP, mpp_y: SLIDE_MPP, mpp_source: "native",
				}),
			});
			if (opts.deferSlide2Info) {
				return new Promise((resolve) => {
					resolveDeferredSlide2Info = () => resolve(makeSlide2Resp());
				});
			}
			return Promise.resolve(makeSlide2Resp());
		}
		if (u.includes(`/api/slides/${SLIDE_ID}/info`) ||
			u.includes(`/api/slide/${SLIDE}/info`) ||
			u.includes(`/api/slides/${SLIDE}/info`)) {
			return Promise.resolve({
				ok: true, status: 200, clone() { return this; },
				json: () => Promise.resolve({
					name: SLIDE, slide_id: SLIDE_ID, display_name: "", original_filename: SLIDE,
					width: SLIDE_W, height: SLIDE_H, mpp_x: SLIDE_MPP, mpp_y: SLIDE_MPP, mpp_source: "native",
				}),
			});
		}
		if (u.includes("/api/annotations")) {
			const isSecondSlide = u.includes(SLIDE_2_ID) || u.includes(SLIDE_2);
			const items = isSecondSlide ? [] : serverItems.map((x) => ({ ...x }));
			return Promise.resolve({
				ok: true, status: 200, clone() { return this; },
				json: () => Promise.resolve({
					annotations: items.length ? [{ label: "管理员", count: items.length, items }] : [],
					by_slide: {},
				}),
			});
		}
		if (u.includes("/api/slides")) {
			return Promise.resolve({
				ok: true, status: 200, clone() { return this; },
				json: () => Promise.resolve([
					{
						name: SLIDE, slide_id: SLIDE_ID, display_name: "",
						width: SLIDE_W, height: SLIDE_H, mpp_x: SLIDE_MPP, mpp_y: SLIDE_MPP, mpp_source: "native",
					},
					{
						name: SLIDE_2, slide_id: SLIDE_2_ID, display_name: "",
						width: 800, height: 800, mpp_x: SLIDE_MPP, mpp_y: SLIDE_MPP, mpp_source: "native",
					},
				]),
			});
		}
		if (u.includes("/api/projects")) {
			return Promise.resolve({
				ok: true, status: 200, clone() { return this; },
				json: () => Promise.resolve([{ pid: "p1", name: "P1", slides: [SLIDE, SLIDE_2], slide_count: 2, roi_count: 0 }]),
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
			emit() {},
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
		openSlide: (ref: string) => void;
		viewerState: {
			slide: { width: number; height: number; name: string; id: string };
			roiMode: string | null;
			roiUnit: string;
			roi: { x: number; y: number; w: number; h: number };
		};
		syncSaveBtnState: () => void;
		getExportableRectTarget: (explicitItem?: Record<string, unknown>) => { source: string; rect: { x: number; y: number; w: number; h: number } } | null;
		saveCrop: (explicitItem?: Record<string, unknown>) => Promise<void> | undefined;
		selectEditItem: (it: Record<string, unknown>) => void;
		clearEditItem: () => void;
		jumpToAnno: (it: Record<string, unknown>) => Record<string, unknown> | null;
		deleteAnnoItem: (it: Record<string, unknown>) => void;
		discardRectDraft: () => boolean;
		exitRoi: () => void;
		enterNoSlideUiState: () => void;
	};

	hooks.openSlide(SLIDE_ID);
	await flush(20);
	mv.viewer.viewport = {
		viewerElementToImageCoordinates: (p: { x: number; y: number }) => ({ x: p.x, y: p.y }),
		imageToViewportRectangle: (x: number, y: number, w0: number, h0: number) => ({ x, y, w: w0, h: h0 }),
		imageToViewerElementCoordinates: (x: number, y: number) => ({ x, y }),
		getCenter: () => ({ x: SLIDE_W / 2, y: SLIDE_H / 2 }),
		viewportToImageCoordinates: (p: { x: number; y: number }) => ({ x: p.x, y: p.y }),
		getContainerSize: () => ({ x: 1000, y: 700 }),
		getZoom: () => 1,
		getRotation: () => 0,
		getFlip: () => false,
		fitBounds() {},
		goHome() {},
		setRotation() {},
		toggleFlip() {},
	};

	const findAnnoToolbar = () =>
		doc.created.find((el) => el.id === "anno-obj-toolbar") || null;

	return {
		doc,
		w,
		i18n,
		hooks,
		cropUrls,
		postBodies,
		serverItems,
		findAnnoToolbar,
		releaseCrop: () => { if (resolveDeferredCrop) resolveDeferredCrop(); },
		releaseSlide2Info: () => { if (resolveDeferredSlide2Info) resolveDeferredSlide2Info(); },
	};
}

interface ShareBootOpts {
	savedRois?: Array<Record<string, unknown>>;
	deferCrop?: boolean;
	extraSlides?: Array<Record<string, unknown>>;
}

async function bootShareApp(opts: ShareBootOpts = {}) {
	const i18n = loadI18nDicts();
	const doc = fakeDoc();
	const mv = makeViewer(doc);
	const cropUrls: string[] = [];
	const savedRois = (opts.savedRois || []).map((x) => ({ ...x }));
	let resolveDeferredCrop: (() => void) | null = null;
	let deferViewerOpen = false;
	let deferRoisFetch = false;
	const pendingOpenFns: Array<() => void> = [];
	const pendingRoisResolvers: Array<() => void> = [];
	const origOpen = mv.viewer.open;
	mv.viewer.open = () => {
		if (deferViewerOpen) {
			pendingOpenFns.push(() => origOpen());
			return;
		}
		origOpen();
	};

	const fetchImpl = vi.fn((url: string, init?: RequestInit) => {
		const u = String(url);
		const method = (init?.method || "GET").toUpperCase();
		if (u.endsWith("/api/slides")) {
			return Promise.resolve({
				ok: true, status: 200,
				json: () => Promise.resolve([
					{
						slide_id: SLIDE_ID,
						name: SLIDE,
						display_name: "分享切片A",
						original_filename: SLIDE,
						width: SLIDE_W,
						height: SLIDE_H,
						mpp_x: SLIDE_MPP,
						mpp_y: SLIDE_MPP,
						mpp_source: "metadata",
						exists: true,
					},
					...(opts.extraSlides || []),
				]),
			});
		}
		if (u.endsWith("/api/config")) {
			return Promise.resolve({
				ok: true, status: 200,
				json: () => Promise.resolve({ roi_sizes: [6, 6.5], rect_policy: "custom" }),
			});
		}
		if (u.includes("/api/roi/id/") && method === "DELETE") {
			const aid = decodeURIComponent(u.split("/api/roi/id/")[1]!.split("?")[0]!);
			for (let i = savedRois.length - 1; i >= 0; i--) {
				if (String(savedRois[i]!.annotation_id || "") === aid) savedRois.splice(i, 1);
			}
			return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) });
		}
		if (u.includes("/api/roi/") && method === "DELETE") {
			const idx = Number(u.split("/api/roi/")[1]!.split("?")[0]!);
			for (let i = savedRois.length - 1; i >= 0; i--) {
				if (Number(savedRois[i]!.index) === idx && savedRois[i]!.source === "me") savedRois.splice(i, 1);
			}
			return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) });
		}
		if (u.endsWith("/api/rois")) {
			const makeResp = () => ({
				ok: true, status: 200,
				json: () => Promise.resolve(savedRois.map((x) => ({ ...x }))),
			});
			if (deferRoisFetch) {
				return new Promise((resolve) => {
					pendingRoisResolvers.push(() => resolve(makeResp()));
				});
			}
			return Promise.resolve(makeResp());
		}
		if (u.includes("/crop")) {
			cropUrls.push(u);
			if (opts.deferCrop) {
				return new Promise((resolve) => {
					resolveDeferredCrop = () => resolve({
						ok: true, status: 200,
						headers: { get: () => null },
						blob: () => Promise.resolve(new Blob(["png"])),
					});
				});
			}
			return Promise.resolve({
				ok: true, status: 200,
				headers: { get: () => null },
				blob: () => Promise.resolve(new Blob(["png"])),
			});
		}
		return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
	}) as unknown as typeof fetch;

	const osd = Object.assign(() => mv.viewer, {
		Point: class { constructor(public x: number, public y: number) {} },
		Placement: { TOP_LEFT: 1 },
		OverlayRotationMode: { BOUNDING_BOX: 2 },
	});
	const loc = { href: "http://local/s/tok_saveimg", pathname: "/s/tok_saveimg" };
	const w: Record<string, unknown> = {
		HP_I18N: i18n,
		HP_ViewerCore: { create: () => mv.viewer },
		__SHARE_TOKEN__: "tok_saveimg",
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
	await flush(24);

	const share = w.HP_SHARE as {
		state: {
			slide: { id: string; name: string; width: number; height: number } | null;
			roiMode: number | null;
			roiDraftActive: boolean;
			roiPreviewSource: Record<string, unknown> | null;
			roi: { x: number; y: number; w: number; h: number };
		};
		exportCrop: (explicitItem?: Record<string, unknown>) => Promise<void> | undefined;
		syncExportBtnState: () => void;
		getExportableShareRectTarget: (explicitItem?: Record<string, unknown>) => { source: string; rect: { x: number; y: number; w: number; h: number } } | null;
		selectEditItem: (it: Record<string, unknown>) => void;
		clearEditItem: () => void;
		jumpToRoi: (r: Record<string, unknown>) => void;
		jumpAndEdit: (r: Record<string, unknown>) => void;
		openSlide: (ref: string) => void;
		rebuildRoi: (x: number, y: number, w: number, h: number, sizeMm?: number | null, previewSource?: Record<string, unknown> | null) => void;
		deleteRoi: (target: Record<string, unknown> | number) => void;
		toggleRoi: (sizeMm: number) => void;
		exitRoi: () => void;
	};

	const findAnnoToolbar = () =>
		doc.created.find((el) => el.id === "anno-obj-toolbar") || null;

	return {
		doc,
		w,
		i18n,
		share,
		cropUrls,
		findAnnoToolbar,
		setDeferViewerOpen: (v: boolean) => { deferViewerOpen = v; },
		setDeferRoisFetch: (v: boolean) => { deferRoisFetch = v; },
		flushLastViewerOpen: () => {
			const fn = pendingOpenFns.pop();
			pendingOpenFns.length = 0;
			if (fn) fn();
		},
		flushAllRoisFetches: () => {
			while (pendingRoisResolvers.length) {
				const fn = pendingRoisResolvers.shift();
				if (fn) fn();
			}
		},
		releaseCrop: () => { if (resolveDeferredCrop) resolveDeferredCrop(); },
	};
}

afterEach(() => {
	vi.restoreAllMocks();
	delete (globalThis as { window?: unknown }).window;
	delete (globalThis as { document?: unknown }).document;
	delete (globalThis as { fetch?: unknown }).fetch;
	delete (globalThis as { location?: unknown }).location;
	delete (globalThis as { OpenSeadragon?: unknown }).OpenSeadragon;
	delete (globalThis as { HP_ViewerCore?: unknown }).HP_ViewerCore;
	delete (globalThis as { URL?: unknown }).URL;
});

describe("主工作台「保存图片」（#save-btn）正式功能与状态同步", () => {
	it("1. 初始加载切片无选中态：#save-btn 置灰且含清晰禁用悬停提示", async () => {
		const h = await bootMainApp();
		const saveBtn = h.doc.getElementById("save-btn");
		expect(saveBtn.disabled).toBe(true);
		expect(saveBtn.title).toBe(h.i18n.DICT.zh["tb.save.img.disabled"]);
		expect(saveBtn.getAttribute("data-i18n-title")).toBe("tb.save.img.disabled");
		expect(h.hooks.getExportableRectTarget()).toBeNull();
	});

	it("2. 拖动拉框自动保存并自动高亮选中（含越界矩形）：#save-btn 保持点亮，浮条含保存图片钮且导出负坐标白边补齐", async () => {
		const h = await bootMainApp();
		const saveBtn = h.doc.getElementById("save-btn");
		const canvas = h.doc.getElementById("anno-canvas");

		// 激活矩形工具 → 尚未画出框时仍置灰
		h.doc.getElementById("roi-rect-btn").dispatch("click");
		expect(saveBtn.disabled).toBe(true);

		// 拖出一个部分越出左上边界的矩形 (-60, -40) -> (240, 160)，即 x=-60, y=-40, w=300, h=200
		canvas.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: -60, clientY: -40 });
		canvas.dispatch("pointermove", { button: 0, pointerId: 1, buttons: 1, clientX: 240, clientY: 160 });
		canvas.dispatch("pointerup", { button: 0, pointerId: 1, clientX: 240, clientY: 160 });
		await flush(24);

		// 自动保存后退出矩形工具并选中新标注：#save-btn 立即保持亮起
		expect(h.postBodies).toHaveLength(1);
		expect(h.hooks.viewerState.roiMode).toBeNull();
		expect(saveBtn.disabled).toBe(false);
		expect(saveBtn.title).toBe(h.i18n.DICT.zh["tb.save.img.selected"]);
		expect(h.hooks.getExportableRectTarget()).toEqual({
			source: "selected",
			rect: { x: -60, y: -40, w: 300, h: 200 },
		});

		// 就近标注工具条同步包含「保存图片」快捷按钮
		const bar = h.findAnnoToolbar()!;
		expect(bar).toBeTruthy();
		const saveImgQuickBtn = bar.children.find((b) => b.classList.contains("aot-save-img"))!;
		expect(saveImgQuickBtn).toBeTruthy();
		expect(saveImgQuickBtn.disabled).toBe(false);
		expect(saveImgQuickBtn.textContent).toBe(h.i18n.DICT.zh["tb.save.img"]);

		// 点击顶栏 #save-btn 与点击浮条快捷钮均可导出精确越界坐标
		saveBtn.dispatch("click");
		await flush(12);
		expect(h.cropUrls).toHaveLength(1);
		expect(h.cropUrls[0]).toContain("x=-60&y=-40&w=300&h=200");

		saveImgQuickBtn.dispatch("click");
		await flush(12);
		expect(h.cropUrls).toHaveLength(2);
		expect(h.cropUrls[1]).toContain("x=-60&y=-40&w=300&h=200");
	});

	it("3. 点击画布 / 标注列表已有矩形（含只读矩形）：#save-btn 点亮且导出参数与该矩形一致", async () => {
		const savedRect = {
			annotation_id: "anno-rect-1",
			token: "admin",
			index: 0,
			ts: 1700000100,
			slide: SLIDE,
			slide_id: SLIDE_ID,
			type: "rect",
			x: 120,
			y: 80,
			w: 240,
			h: 180,
			label: "病变区",
			can_edit: true,
			revision: 1,
		};
		const roRect = {
			annotation_id: "anno-rect-ro",
			token: "other",
			index: 1,
			ts: 1700000200,
			slide: SLIDE,
			slide_id: SLIDE_ID,
			type: "rect",
			x: 400,
			y: 200,
			w: 150,
			h: 150,
			label: "只读区",
			can_edit: false,
			revision: 1,
		};
		const h = await bootMainApp({ initialItems: [savedRect, roRect] });
		const saveBtn = h.doc.getElementById("save-btn");
		expect(saveBtn.disabled).toBe(true);

		// 列表跳转 jumpToAnno 选中矩形 → #save-btn 点亮
		h.hooks.jumpToAnno(savedRect);
		expect(saveBtn.disabled).toBe(false);
		expect(saveBtn.title).toBe(h.i18n.DICT.zh["tb.save.img.selected"]);
		saveBtn.dispatch("click");
		await flush(12);
		expect(h.cropUrls[0]).toContain("x=120&y=80&w=240&h=180");

		// 选中只读矩形（selectEditItem）→ 顶栏与只读浮条均允许保存图片
		h.hooks.selectEditItem(roRect);
		expect(saveBtn.disabled).toBe(false);
		const bar = h.findAnnoToolbar()!;
		expect(bar.children.some((b) => b.classList.contains("aot-readonly"))).toBe(true);
		expect(bar.children.some((b) => b.classList.contains("aot-save-img"))).toBe(true);
		saveBtn.dispatch("click");
		await flush(12);
		expect(h.cropUrls[1]).toContain("x=400&y=200&w=150&h=150");
	});

	it("4. 切到多边形 / 取消选中 / 删除该矩形 / 切换切片：#save-btn 立即置灰", async () => {
		const savedRect = {
			annotation_id: "anno-rect-del",
			token: "admin",
			index: 0,
			ts: 1700000300,
			slide: SLIDE,
			slide_id: SLIDE_ID,
			type: "rect",
			x: 100,
			y: 100,
			w: 200,
			h: 200,
			label: "矩形A",
			can_edit: true,
			revision: 1,
		};
		const savedPoly = {
			annotation_id: "anno-poly-1",
			token: "admin",
			index: 1,
			ts: 1700000400,
			slide: SLIDE,
			slide_id: SLIDE_ID,
			type: "polygon",
			points: [[50, 50], [150, 50], [150, 150], [50, 150]],
			label: "多边形B",
			can_edit: true,
			revision: 1,
		};
		const h = await bootMainApp({ initialItems: [savedRect, savedPoly] });
		const saveBtn = h.doc.getElementById("save-btn");

		// 选中矩形 → 亮
		h.hooks.selectEditItem(savedRect);
		expect(saveBtn.disabled).toBe(false);

		// 切到多边形 → 立即置灰且浮条无 aot-save-img
		h.hooks.selectEditItem(savedPoly);
		expect(saveBtn.disabled).toBe(true);
		expect(saveBtn.title).toBe(h.i18n.DICT.zh["tb.save.img.disabled"]);
		const polyBar = h.findAnnoToolbar()!;
		expect(polyBar.children.some((b) => b.classList.contains("aot-save-img"))).toBe(false);

		// 再选回矩形 → 取消选中 → 立即置灰
		h.hooks.selectEditItem(savedRect);
		expect(saveBtn.disabled).toBe(false);
		h.hooks.clearEditItem();
		expect(saveBtn.disabled).toBe(true);

		// 再选中矩形 → 删除该矩形 → 立即置灰
		h.hooks.selectEditItem(savedRect);
		expect(saveBtn.disabled).toBe(false);
		h.hooks.deleteAnnoItem(savedRect);
		await flush(16);
		expect(saveBtn.disabled).toBe(true);

		// 选中矩形后切换到另一切片 → 立即置灰不残留跨片选中态
		h.hooks.selectEditItem(savedRect);
		expect(saveBtn.disabled).toBe(false);
		h.hooks.openSlide(SLIDE_2_ID);
		await flush(20);
		expect(saveBtn.disabled).toBe(true);
	});

	it("5. 导出进行中按 Esc 撤稿或取消选中：finally 结束后 #save-btn 正确保持置灰（无误亮竞态）", async () => {
		const h = await bootMainApp({ deferCrop: true });
		const saveBtn = h.doc.getElementById("save-btn");

		// 场景 A：草稿态发起导出 → 导出途中按 Esc 撤稿 → finally 后仍保持置灰
		h.doc.getElementById("roi-rect-btn").dispatch("click");
		h.doc.getElementById("roi-w-input").value = "2";
		h.doc.getElementById("roi-h-input").value = "2";
		h.doc.getElementById("roi-w-input").dispatch("change");
		expect(saveBtn.disabled).toBe(false);
		expect(saveBtn.title).toBe(h.i18n.DICT.zh["tb.save.img.draft"]);

		const p1 = h.hooks.saveCrop();
		expect(saveBtn.disabled).toBe(true);
		expect(saveBtn.textContent).toBe(h.i18n.DICT.zh["export.busy"]);

		// 导出途中撤稿（仍在 rectToolActive，但 state.roi.w === 0）
		expect(h.hooks.discardRectDraft()).toBe(true);
		expect(h.hooks.viewerState.roiMode).toBe("rect");
		expect(h.hooks.viewerState.roi.w).toBe(0);

		h.releaseCrop();
		await p1;
		await flush(8);
		expect(saveBtn.textContent).toBe(h.i18n.DICT.zh["tb.save.img"]);
		expect(saveBtn.disabled).toBe(true);
		expect(saveBtn.title).toBe(h.i18n.DICT.zh["tb.save.img.disabled"]);

		// 场景 B：选中已有矩形发起导出 → 导出途中取消选中 → finally 后仍保持置灰
		h.hooks.exitRoi();
		const rectIt = {
			annotation_id: "anno-inflight",
			token: "admin",
			index: 0,
			ts: 1700000500,
			slide: SLIDE,
			slide_id: SLIDE_ID,
			type: "rect",
			x: 50,
			y: 50,
			w: 180,
			h: 120,
			label: "在途矩形",
			can_edit: true,
		};
		h.hooks.selectEditItem(rectIt);
		expect(saveBtn.disabled).toBe(false);

		const p2 = h.hooks.saveCrop();
		expect(saveBtn.disabled).toBe(true);
		const barDuring = h.findAnnoToolbar()!;
		const quickDuring = barDuring.children.find((b) => b.classList.contains("aot-save-img"))!;
		expect(quickDuring.disabled).toBe(true);

		h.hooks.clearEditItem();
		h.releaseCrop();
		await p2;
		await flush(8);
		expect(saveBtn.disabled).toBe(true);
		expect(saveBtn.title).toBe(h.i18n.DICT.zh["tb.save.img.disabled"]);
	});
});

describe("分享页「导出图片」（#export-btn）画布选中态与状态同步", () => {
	it("6. 画布直接点击已有矩形（含越界矩形）：#export-btn 点亮并可导出；切非矩形 / 取消选中 / 导出中取消选中正确置灰", async () => {
		const rectItem = {
			index: 0,
			annotation_id: "share-rect-1",
			token: "tok_saveimg",
			slide: SLIDE,
			slide_id: SLIDE_ID,
			type: "rect",
			x: -30,
			y: 40,
			w: 220,
			h: 160,
			size_mm: 0,
			label: "分享矩形",
			source: "me",
			ts: 1700000600,
		};
		const arrowItem = {
			index: 1,
			annotation_id: "share-arrow-1",
			token: "tok_saveimg",
			slide: SLIDE,
			slide_id: SLIDE_ID,
			type: "arrow",
			x1: 100,
			y1: 100,
			x2: 200,
			y2: 200,
			label: "箭头",
			source: "me",
			ts: 1700000700,
		};
		const h = await bootShareApp({ savedRois: [rectItem, arrowItem] });
		const exportBtn = h.doc.getElementById("export-btn");

		// 初始置灰且带禁用提示
		expect(exportBtn.disabled).toBe(true);
		expect(exportBtn.title).toBe(h.i18n.DICT.zh["share.export.disabled"]);

		// 画布点击已有矩形（selectEditItem，不走 rebuildRoi）→ #export-btn 点亮且浮条含导出钮
		h.share.selectEditItem(rectItem);
		expect(exportBtn.disabled).toBe(false);
		expect(exportBtn.title).toBe(h.i18n.DICT.zh["share.export.selected"]);
		const bar = h.findAnnoToolbar()!;
		expect(bar.children.some((b) => b.classList.contains("aot-save-img"))).toBe(true);

		exportBtn.dispatch("click");
		await flush(12);
		expect(h.cropUrls).toHaveLength(1);
		expect(h.cropUrls[0]).toContain("x=-30&y=40&w=220&h=160");

		// 切到箭头 → 置灰；取消选中 → 置灰
		h.share.selectEditItem(arrowItem);
		expect(exportBtn.disabled).toBe(true);
		expect(exportBtn.title).toBe(h.i18n.DICT.zh["share.export.disabled"]);

		h.share.selectEditItem(rectItem);
		expect(exportBtn.disabled).toBe(false);
		h.share.clearEditItem();
		expect(exportBtn.disabled).toBe(true);
	});

	it("6b. 分享页导出途中取消选中：finally 后 #export-btn 保持置灰", async () => {
		const rectItem = {
			index: 0,
			annotation_id: "share-rect-2",
			token: "tok_saveimg",
			slide: SLIDE,
			slide_id: SLIDE_ID,
			type: "rect",
			x: 80,
			y: 80,
			w: 200,
			h: 200,
			size_mm: 0,
			label: "在途分享矩形",
			source: "me",
			ts: 1700000800,
		};
		const h = await bootShareApp({ savedRois: [rectItem], deferCrop: true });
		const exportBtn = h.doc.getElementById("export-btn");

		h.share.selectEditItem(rectItem);
		expect(exportBtn.disabled).toBe(false);
		const p = h.share.exportCrop();
		expect(exportBtn.disabled).toBe(true);
		h.share.clearEditItem();
		h.releaseCrop();
		await p;
		await flush(8);
		expect(exportBtn.disabled).toBe(true);
		expect(exportBtn.textContent).toBe(h.i18n.DICT.zh["share.export"]);
		expect(exportBtn.title).toBe(h.i18n.DICT.zh["share.export.disabled"]);
	});
});

describe("7. 模板默认提示、缓存版本号与双语词典一致性", () => {
	it("模板携带默认禁用提示与最新 ?v=20261223a 缓存版本号，i18n 中英键完全成对", () => {
		expect(appShellSrc).toContain('id="save-btn"');
		expect(appShellSrc).toContain('data-i18n-title="tb.save.img.disabled"');
		expect(shareHtmlSrc).toContain('id="export-btn"');
		expect(shareHtmlSrc).toContain('data-i18n-title="share.export.disabled"');
		expect(indexHtmlSrc).toContain("/static/app.js?v=20261223a");
		expect(indexHtmlSrc).toContain("/static/i18n.js?v=20261223a");
		expect(shareHtmlSrc).toContain("/static/share.js?v=20261223a");
		expect(shareHtmlSrc).toContain("/static/i18n.js?v=20261223a");

		const i18n = loadI18nDicts();
		for (const k of [
			"tb.save.img.disabled",
			"tb.save.img.draft",
			"tb.save.img.selected",
			"share.export.disabled",
			"share.export.draft",
			"share.export.selected",
		]) {
			expect(i18n.DICT.zh[k]).toBeTruthy();
			expect(i18n.DICT.en[k]).toBeTruthy();
		}
		expect(Object.keys(i18n.DICT.zh).sort()).toEqual(Object.keys(i18n.DICT.en).sort());
	});
});

describe("8. P1 复核闭环：主工作台换片 / 清屏作废旧指针选择并校验导出目标归属当前切片", () => {
	it("8a. 在旧片矩形上按下指针，切到新片后再松手：不恢复旧片选中，不把旧坐标发往新切片 /crop", async () => {
		const oldRect = {
			annotation_id: "anno-old-slide-rect",
			token: "admin",
			index: 0,
			ts: 1700000901,
			slide: SLIDE,
			slide_id: SLIDE_ID,
			type: "rect",
			x: 80,
			y: 100,
			w: 200,
			h: 190,
			label: "旧片矩形",
			can_edit: true,
			revision: 1,
		};
		const h = await bootMainApp({ initialItems: [oldRect], deferSlide2Info: true });
		const saveBtn = h.doc.getElementById("save-btn");
		const viewerEl = h.doc.getElementById("viewer");

		// 发起切换到新切片（/info 在途），在旧片矩形内部按下指针
		h.hooks.openSlide(SLIDE_2_ID);
		viewerEl.dispatch("pointerdown", { button: 0, pointerId: 11, clientX: 150, clientY: 160 });

		// 新切片 /info 抵达，切换完成，再松手
		h.releaseSlide2Info();
		await flush(24);
		expect(h.hooks.viewerState.slide.id).toBe(SLIDE_2_ID);

		viewerEl.dispatch("pointerup", { button: 0, pointerId: 11, clientX: 150, clientY: 160 });
		await flush(8);

		// 旧片矩形不得被恢复选中，顶栏保持置灰，saveCrop 拒绝发出跨片裁剪请求
		expect(saveBtn.disabled).toBe(true);
		expect(h.hooks.getExportableRectTarget()).toBeNull();
		await h.hooks.saveCrop();
		expect(h.cropUrls).toHaveLength(0);

		// 即便外部强行把旧片矩形塞入 editItem，getExportableRectTarget / saveCrop 也校验归属并清理陈旧选中态
		h.hooks.selectEditItem(oldRect);
		expect(h.hooks.getExportableRectTarget()).toBeNull();
		expect(saveBtn.disabled).toBe(true);
		await h.hooks.saveCrop();
		await h.hooks.saveCrop(oldRect);
		expect(h.cropUrls).toHaveLength(0);
	});

	it("8b. 按下指针后触发清屏 enterNoSlideUiState 再松手：旧 pendingAnnoSelect 已作废", async () => {
		const rect1 = {
			annotation_id: "anno-close-slide-rect",
			token: "admin",
			index: 0,
			ts: 1700000902,
			slide: SLIDE,
			slide_id: SLIDE_ID,
			type: "rect",
			x: 80,
			y: 100,
			w: 200,
			h: 190,
			label: "旧片矩形2",
			can_edit: true,
			revision: 1,
		};
		const h = await bootMainApp({ initialItems: [rect1] });
		const saveBtn = h.doc.getElementById("save-btn");
		const viewerEl = h.doc.getElementById("viewer");

		viewerEl.dispatch("pointerdown", { button: 0, pointerId: 12, clientX: 150, clientY: 160 });
		h.hooks.enterNoSlideUiState();
		viewerEl.dispatch("pointerup", { button: 0, pointerId: 12, clientX: 150, clientY: 160 });
		await flush(8);

		expect(h.hooks.viewerState.slide).toBeNull();
		expect(saveBtn.disabled).toBe(true);
		expect(h.hooks.getExportableRectTarget()).toBeNull();
		await h.hooks.saveCrop();
		expect(h.cropUrls).toHaveLength(0);
	});
});

describe("9. P1 复核闭环：浮条「导出图片 / 保存图片」始终导出附着矩形，不被活动草稿劫持", () => {
	it("9a. 分享页选中已有矩形后再启用 6mm 草稿：点击浮条导出按钮精确裁剪该已有矩形，顶栏按钮仍导出草稿", async () => {
		const savedRect = {
			index: 0,
			annotation_id: "share-rect-attached",
			token: "tok_saveimg",
			slide: SLIDE,
			slide_id: SLIDE_ID,
			type: "rect",
			x: 80,
			y: 100,
			w: 200,
			h: 190,
			size_mm: 0,
			label: "已有矩形",
			source: "me",
			ts: 1700000910,
		};
		const h = await bootShareApp({ savedRois: [savedRect] });
		const exportBtn = h.doc.getElementById("export-btn");

		// 1) 画布点中已有矩形
		h.share.selectEditItem(savedRect);
		// 2) 再启用 6mm 草稿（600x600 px）
		h.share.toggleRoi(6);
		expect(h.share.state.roiMode).toBe(6);
		expect(h.share.state.roi.w).toBe(600);
		expect(h.share.state.roi.h).toBe(600);

		// 3) 点击已有矩形旁浮条里的「导出图片」→ 必须裁已有矩形 (80, 100, 200, 190)，而非 6mm 草稿
		const bar = h.findAnnoToolbar()!;
		const quickExportBtn = bar.children.find((b) => b.classList.contains("aot-save-img"))!;
		expect(quickExportBtn).toBeTruthy();
		quickExportBtn.dispatch("click");
		await flush(12);
		expect(h.cropUrls).toHaveLength(1);
		expect(h.cropUrls[0]).toContain("x=80&y=100&w=200&h=190");

		// 4) 顶栏 #export-btn 无显式入参，仍按规则优先导出当前活动 6mm 草稿
		exportBtn.dispatch("click");
		await flush(12);
		expect(h.cropUrls).toHaveLength(2);
		expect(h.cropUrls[1]).toContain("w=600&h=600");
	});

	it("9b. 主工作台对称保护：已有矩形浮条按钮与 saveCrop(explicitItem) 均导出显式矩形，不被活动草稿劫持", async () => {
		const savedRect = {
			annotation_id: "main-rect-attached",
			token: "admin",
			index: 0,
			ts: 1700000911,
			slide: SLIDE,
			slide_id: SLIDE_ID,
			type: "rect",
			x: 80,
			y: 100,
			w: 200,
			h: 190,
			label: "工作台已有矩形",
			can_edit: true,
			revision: 1,
		};
		const h = await bootMainApp({ initialItems: [savedRect] });
		const saveBtn = h.doc.getElementById("save-btn");

		// 选中已有矩形，抓取其浮条按钮引用
		h.hooks.selectEditItem(savedRect);
		const bar = h.findAnnoToolbar()!;
		const quickSaveBtn = bar.children.find((b) => b.classList.contains("aot-save-img"))!;
		expect(quickSaveBtn).toBeTruthy();

		// 同时开启一个活动矩形草稿（200x200 px）
		h.doc.getElementById("roi-rect-btn").dispatch("click");
		h.doc.getElementById("roi-w-input").value = "2";
		h.doc.getElementById("roi-h-input").value = "2";
		h.doc.getElementById("roi-w-input").dispatch("change");
		expect(h.hooks.getExportableRectTarget()?.source).toBe("draft");

		// 点击已有矩形浮条快捷钮（或显式调用 saveCrop(savedRect)）→ 裁的是 savedRect，不是草稿
		quickSaveBtn.dispatch("click");
		await flush(12);
		expect(h.cropUrls).toHaveLength(1);
		expect(h.cropUrls[0]).toContain("x=80&y=100&w=200&h=190");

		// 顶栏 #save-btn 仍优先导出活动草稿
		saveBtn.dispatch("click");
		await flush(12);
		expect(h.cropUrls).toHaveLength(2);
		expect(h.cropUrls[1]).toContain("w=200&h=200");
		expect(h.cropUrls[1]).not.toContain("x=80&y=100&w=200&h=190");
	});
});

describe("10. P2 复核闭环：分享页列表预览草稿生命周期与手机底栏 .ctx-on 同步", () => {
	it("10a. 列表点矩形后再点箭头，或删除该矩形：预览草稿自动退出且不残留；用户主动开启的独立草稿不受影响", async () => {
		const rectItem = {
			index: 0,
			annotation_id: "share-list-rect-1",
			token: "tok_saveimg",
			slide: SLIDE,
			slide_id: SLIDE_ID,
			type: "rect",
			x: 100,
			y: 120,
			w: 220,
			h: 180,
			size_mm: 0,
			label: "列表矩形",
			source: "me",
			ts: 1700000920,
		};
		const arrowItem = {
			index: 1,
			annotation_id: "share-list-arrow-1",
			token: "tok_saveimg",
			slide: SLIDE,
			slide_id: SLIDE_ID,
			type: "arrow",
			x1: 50,
			y1: 50,
			x2: 180,
			y2: 140,
			label: "列表箭头",
			source: "me",
			ts: 1700000921,
		};
		const h = await bootShareApp({ savedRois: [rectItem, arrowItem] });
		const exportBtn = h.doc.getElementById("export-btn");

		// 路径 1：列表先点矩形（触发预览草稿）→ 再点列表箭头 → 预览草稿自动退出，不可导出且底栏隐藏
		h.share.jumpToRoi(rectItem);
		expect(h.share.state.roiDraftActive).toBe(true);
		expect(h.share.state.roiPreviewSource).toBeTruthy();
		expect(exportBtn.disabled).toBe(false);
		expect(h.doc.body.classList.contains("ctx-on")).toBe(true);

		h.share.jumpToRoi(arrowItem);
		expect(h.share.state.roiDraftActive).toBe(false);
		expect(h.share.state.roiPreviewSource).toBeNull();
		expect(exportBtn.disabled).toBe(true);
		expect(h.share.getExportableShareRectTarget()).toBeNull();
		expect(h.doc.body.classList.contains("ctx-on")).toBe(false);

		// 路径 2：用户手动开启 6mm 独立草稿 → 点列表箭头 → 不影响用户主动开启的独立草稿
		h.share.toggleRoi(6);
		expect(h.share.state.roiMode).toBe(6);
		expect(h.share.state.roiPreviewSource).toBeNull();
		h.share.jumpToRoi(arrowItem);
		expect(h.share.state.roiMode).toBe(6);
		expect(h.share.state.roiDraftActive).toBe(true);
		expect(exportBtn.disabled).toBe(false);
		expect(h.doc.body.classList.contains("ctx-on")).toBe(true);
		h.share.exitRoi();

		// 路径 3：列表再点矩形（生成预览草稿）→ 删除该矩形 → 预览草稿自动退出，顶栏置灰且手机底栏同步隐藏
		h.share.jumpToRoi(rectItem);
		expect(h.share.state.roiDraftActive).toBe(true);
		expect(exportBtn.disabled).toBe(false);
		expect(h.doc.body.classList.contains("ctx-on")).toBe(true);

		h.share.deleteRoi(rectItem);
		await flush(20);
		expect(h.share.state.roiDraftActive).toBe(false);
		expect(h.share.state.roiPreviewSource).toBeNull();
		expect(exportBtn.disabled).toBe(true);
		expect(h.share.getExportableShareRectTarget()).toBeNull();
		expect(h.doc.body.classList.contains("ctx-on")).toBe(false);
	});

	it("10b. 画布直接选中矩形后删除该矩形：顶栏 #export-btn 置灰且手机底部操作条（body.ctx-on）同步隐藏", async () => {
		const rectItem = {
			index: 0,
			annotation_id: "share-canvas-rect-del",
			token: "tok_saveimg",
			slide: SLIDE,
			slide_id: SLIDE_ID,
			type: "rect",
			x: 90,
			y: 90,
			w: 200,
			h: 160,
			size_mm: 0,
			label: "画布选中待删矩形",
			source: "me",
			ts: 1700000930,
		};
		const h = await bootShareApp({ savedRois: [rectItem] });
		const exportBtn = h.doc.getElementById("export-btn");

		// 画布直接选中（不经 rebuildRoi）→ 顶栏点亮且手机底栏显示
		h.share.selectEditItem(rectItem);
		expect(h.share.state.roiDraftActive).toBe(false);
		expect(exportBtn.disabled).toBe(false);
		expect(h.doc.body.classList.contains("ctx-on")).toBe(true);

		// 删除该矩形 → 顶栏立即置灰，同时手机底部操作条同步隐藏
		h.share.deleteRoi(rectItem);
		await flush(20);
		expect(exportBtn.disabled).toBe(true);
		expect(h.share.getExportableShareRectTarget()).toBeNull();
		expect(h.doc.body.classList.contains("ctx-on")).toBe(false);
	});
});

describe("11. P1 终轮闭环：分享页快速切切片跳转作废与预览草稿来源切片校验", () => {
	it("11a. A 列表点 B 矩形 → B 未打开时切回 A → A 打开且列表尚未回包：不生成 B 草稿、不点亮 #export-btn、不向 A 发裁剪", async () => {
		const rectB = {
			index: 0,
			annotation_id: "share-slideB-rect-1",
			token: "tok_saveimg",
			slide: SLIDE_2,
			slide_id: SLIDE_2_ID,
			type: "rect",
			x: 80,
			y: 100,
			w: 200,
			h: 190,
			size_mm: 0,
			label: "切片B矩形",
			source: "me",
			ts: 1700000950,
		};
		const h = await bootShareApp({
			savedRois: [rectB],
			extraSlides: [{
				slide_id: SLIDE_2_ID,
				name: SLIDE_2,
				display_name: "分享切片B",
				original_filename: SLIDE_2,
				width: 800,
				height: 800,
				mpp_x: SLIDE_MPP,
				mpp_y: SLIDE_MPP,
				mpp_source: "metadata",
				exists: true,
			}],
		});
		const exportBtn = h.doc.getElementById("export-btn");
		expect(h.share.state.slide?.id).toBe(SLIDE_ID);
		expect(exportBtn.disabled).toBe(true);

		// 开启异步 viewer.open 与延迟 /api/rois，精确复现跨片竞态窗口
		h.setDeferViewerOpen(true);
		h.setDeferRoisFetch(true);

		// 场景 1：jumpToRoi 点 B 矩形 → B 尚未 open → 切回 A → A open（此时 /api/rois 仍未回包）
		h.share.jumpToRoi(rectB);
		h.share.openSlide(SLIDE_ID);
		h.flushLastViewerOpen();
		await flush(8);

		expect(h.share.state.slide?.id).toBe(SLIDE_ID);
		expect(h.share.state.roiDraftActive).toBe(false);
		expect(h.share.state.roiPreviewSource).toBeNull();
		expect(exportBtn.disabled).toBe(true);
		expect(h.doc.body.classList.contains("ctx-on")).toBe(false);
		expect(h.share.getExportableShareRectTarget()).toBeNull();
		exportBtn.dispatch("click");
		await h.share.exportCrop();
		expect(h.cropUrls).toHaveLength(0);

		// 场景 2：jumpAndEdit 同路径复现 → 同样不生成 B 草稿、不发裁剪请求
		h.share.jumpAndEdit(rectB);
		h.share.openSlide(SLIDE_ID);
		h.flushLastViewerOpen();
		await flush(8);

		expect(h.share.state.slide?.id).toBe(SLIDE_ID);
		expect(h.share.state.roiDraftActive).toBe(false);
		expect(h.share.state.roiPreviewSource).toBeNull();
		expect(exportBtn.disabled).toBe(true);
		expect(h.doc.body.classList.contains("ctx-on")).toBe(false);
		exportBtn.dispatch("click");
		await h.share.exportCrop();
		expect(h.cropUrls).toHaveLength(0);

		// 场景 3：兜底校验——即便列表预览草稿携带异片来源信息，目标解析与导出也立即清理并拒绝导出
		h.share.rebuildRoi(80, 100, 200, 190, null, rectB);
		expect(h.share.state.roiDraftActive).toBe(false);
		h.share.state.roiDraftActive = true;
		h.share.state.roi.x = 80;
		h.share.state.roi.y = 100;
		h.share.state.roi.w = 200;
		h.share.state.roi.h = 190;
		h.share.state.roiPreviewSource = {
			annotation_id: rectB.annotation_id,
			index: 0,
			token: rectB.token,
			source: "me",
			slide_id: SLIDE_2_ID,
			slide: SLIDE_2,
		};
		expect(h.share.getExportableShareRectTarget()).toBeNull();
		expect(h.share.state.roiDraftActive).toBe(false);
		expect(h.share.state.roiPreviewSource).toBeNull();
		expect(exportBtn.disabled).toBe(true);
		expect(h.doc.body.classList.contains("ctx-on")).toBe(false);
		await h.share.exportCrop();
		expect(h.cropUrls).toHaveLength(0);

		h.flushAllRoisFetches();
		await flush(8);
	});

	it("11b. 主工作台对称保护：切换到新切片后，对旧片矩形调用 jumpToAnno 拒绝选中并保持置灰", async () => {
		const oldRect = {
			annotation_id: "anno-jump-old-slide",
			token: "admin",
			index: 0,
			ts: 1700000960,
			slide: SLIDE,
			slide_id: SLIDE_ID,
			type: "rect",
			x: 80,
			y: 100,
			w: 200,
			h: 190,
			label: "旧片矩形",
			can_edit: true,
			revision: 1,
		};
		const h = await bootMainApp({ initialItems: [oldRect] });
		const saveBtn = h.doc.getElementById("save-btn");

		h.hooks.openSlide(SLIDE_2_ID);
		await flush(20);
		expect(h.hooks.viewerState.slide.id).toBe(SLIDE_2_ID);
		expect(h.hooks.jumpToAnno(oldRect)).toBeNull();
		expect(saveBtn.disabled).toBe(true);
		expect(h.hooks.getExportableRectTarget()).toBeNull();
		await h.hooks.saveCrop();
		expect(h.cropUrls).toHaveLength(0);
	});
});
