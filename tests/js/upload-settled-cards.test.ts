import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (file: string) => readFileSync(resolve(import.meta.dirname, "../../static", file), "utf8");
const app = read("app.js");
function section(from: string, to: string) {
	const i = app.indexOf(from);
	const j = app.indexOf(to, i);
	if (i < 0 || j < 0) throw new Error(from);
	return app.slice(i, j);
}

// appendChild moves existing nodes, just as it does when the import drawer opens.
class Element {
	parentNode: Element | null = null;
	children: Element[] = [];
	style = {};
	hidden = false;
	disabled = false;
	className = "";
	classList = { add() {}, remove() {} };
	attributes: Record<string, string> = {};
	label = "";
	get textContent() { return this.label; }
	set textContent(value: string) { this.label = value; this.children = []; }
	setAttribute(name: string, value: string) { this.attributes[name] = value; }
	appendChild(node: Element) {
		node.parentNode?.removeChild(node);
		node.parentNode = this;
		this.children.push(node);
	}
	removeChild(node: Element) {
		this.children.splice(this.children.indexOf(node), 1);
		node.parentNode = null;
	}
	click() {}
	addEventListener(type: string, fn: () => void) { if (type === "click") this.click = fn; }
}

function job(id: string, state: string, local = "ready") {
	return {
		id, state: local, source: { name: id, size: 100 },
		intent: { channel: "workbench-inline", account: "user", state: "pending" },
		result: { outputBytes: 10, format: "fmt" },
		upload: { state, ingestionId: "previous", slideId: state === "published" ? "slide-1" : null },
	};
}

const key = "pt.upload.collapsed.v1";
async function panel(jobs: ReturnType<typeof job>[], store = new Map<string, string>()) {
	const w: any = { localStorage: {
		getItem: (k: string) => store.get(k),
		setItem: (k: string, v: string) => store.set(k, v),
		removeItem: (k: string) => store.delete(k),
	} };
	for (const name of ["cos-uploader", "inline-convert"]) {
		new Function("window", read("upload/" + name + ".js"))(w);
	}
	const list = new Element();
	const sidebar = new Element();
	const drawer = new Element();
	sidebar.appendChild(list);
	const open = vi.fn();
	const discard = vi.fn(async (_id: string) => {});
	const artifact = { size: 10, slice: vi.fn() };
	const startJob = vi.fn();
	const cancel = vi.fn();
	const upload = vi.fn(async () => ({ body: { slide_id: "slide-2" } }));
	const runner = {
		listJobs: async () => jobs,
		getJob: async (id: string) => jobs.find(j => j.id === id),
		artifactView: vi.fn(async () => artifact),
		discardJob: discard, startJob,
	};
	const toast = vi.fn();
	const deps = {
		runner, account: () => "user", locks: {}, onArtifact: upload, cancelArtifact: cancel,
		caps: { cosConfig: { max_size_bytes: 1000 }, inlineConvert: { viewableFormats: ["fmt"] } },
	};
	const ui = new Function("window", "document", "els", "openSlide", "deps", "toast",
		section("  var _EXTRA_I18N", "  // ---------- 全局状态") +
		section("  var PCT_IN_LABEL_KEYS", "  function uploadedTarget") +
		section("  var inlineRowEls", "  // Failed uploads open") +
		section("  var uploadListHome", "  function syncUploadBulkBar") +
		`
		var importDrawerState = {open: false};
		deps.ui = { row: inlineRowRender, buttons: inlineRowButtons, setStage: inlineRowSetStage,
			remove: inlineRowRemove, restored: restoreCollapsedRows, markError: inlineRowMarkError, toast };
		var inlineOrch = window.HP_INLINE_CONVERT.createOrchestrator(deps);
		return { orch: inlineOrch, rows: inlineRowEls, toggle: () => collapsedToggle,
			kinds: inlineButtonKinds, move: open => { importDrawerState.open = open; syncUploadRowLocation(); } };
		`)(w, { createElement: () => new Element() },
			{ uploadProgressList: list, importUploadHost: drawer }, open, deps, toast);
	await ui.orch.restore();
	const row = (id: string) => ui.rows[id].row._row as Element;
	const status = (id: string) => ui.rows[id].row._status.textContent as string;
	const buttons = (id: string) => ui.rows[id].btnHost.children as Element[];
	const labels = (id: string) => buttons(id).map(b => b.textContent);
	const click = (id: string, label: string) => {
		const button = buttons(id).find(b => b.textContent.startsWith(label));
		expect(button, id + " " + label).toBeDefined();
		button!.click();
	};
	return { ...ui, row, status, labels, click, list, sidebar, drawer, open, upload,
		discard, runner, artifact, startJob, cancel, store, toast };
}

describe("上传队列终态卡片", () => {
	it("恢复后各自停放，仅已发布且有 ID 可打开，仅就绪的取消/失败可重传", async () => {
		const noId = job("legacy", "published");
		noId.upload.slideId = null;
		const p = await panel([job("a", "published"), job("b", "cancelled"), job("c", "failed", "exported"),
			job("d", "failed", "failed"), job("e", "cancelled", "planned"), noId]);
		expect(p.orch.list().every((e: any) => e.parked)).toBe(true);
		expect(["a", "b", "c"].map(p.status)).toEqual(["上传成功", "已取消上传", "上传失败"]);
		for (const id of ["b", "c"]) expect(p.labels(id)).toContain("重新上传");
		for (const id of ["a", "d", "e", "legacy"]) {
			expect(p.labels(id)).not.toContain("重新上传");
			p.orch.act(id, "reupload");
		}
		expect(p.labels("legacy")).not.toContain("打开切片");
		p.click("a", "打开切片");
		expect(p.open).toHaveBeenCalledWith("slide-1");
		expect(p.upload).not.toHaveBeenCalled();
		expect(p.startJob).not.toHaveBeenCalled();
		expect(p.toggle()).toBeNull();
		for (const state of ["sniffing", "converting", "convert_queued", "uploading", "upload_queued", "account_mismatch"])
			expect(p.kinds({ state })).not.toContain("collapse");
		for (const state of ["rejected", "convert_failed", "upload_failed", "cancelled", "done"])
			expect(p.kinds({ state })).toContain("collapse");
	});

	it.each(["failed", "cancelled"])("%s 收起后刷新、移动抽屉、展开和重传", async state => {
		const jobs = [job("x", state, state === "failed" ? "exported" : "ready")];
		const p = await panel(jobs);
		p.click("x", "收起记录");
		expect(p.row("x").parentNode?.hidden).toBe(true);
		expect(p.toggle().textContent).toBe("已收起 1 条本地记录 · 展开");
		expect(p.discard).not.toHaveBeenCalled();
		expect(p.cancel).not.toHaveBeenCalled();
		expect(p.upload).not.toHaveBeenCalled();
		expect(JSON.parse(p.store.get(key))).toEqual(["x"]);
		const q = await panel(jobs, p.store);
		expect(q.row("x").parentNode?.hidden).toBe(true);
		q.move(true);
		expect(q.list.parentNode).toBe(q.drawer);
		q.toggle().click();
		expect(q.row("x").parentNode?.hidden).toBe(false);
		q.toggle().click();
		expect(q.row("x").parentNode?.hidden).toBe(true);
		q.move(false);
		expect(q.list.parentNode).toBe(q.sidebar);
		q.toggle().click();
		q.click("x", "重新上传");
		expect(q.row("x").parentNode).toBe(q.list);
		expect(q.toggle()).toBeNull();
		expect(q.store.has(key)).toBe(false);
		await vi.waitFor(() => expect(q.status("x")).toBe("上传成功"));
		expect(q.runner.artifactView).toHaveBeenCalledWith("x");
		expect(q.upload).toHaveBeenCalledWith(q.orch.get("x"), q.artifact);
		expect(q.startJob).not.toHaveBeenCalled();
		q.click("x", "打开切片");
		expect(q.open).toHaveBeenCalledWith("slide-2");
	});

	it.each(["published", "cancelled", "failed"])("%s 删除失败可见，重试成功清理卡片和收起标记", async state => {
		const store = new Map([[key, JSON.stringify(["x", "gone"])]]);
		const p = await panel([job("x", state)], store);
		expect(JSON.parse(store.get(key)!)).toEqual(["x"]);
		p.toggle().click();
		if (state === "published") {
			p.click("x", "打开切片");
			expect(p.open).toHaveBeenCalledWith("slide-1");
		}
		p.discard.mockRejectedValueOnce({ error: { code: "upload_active", lockHeld: true } });
		p.click("x", "删除本地产物");
		await vi.waitFor(() => expect(p.toast).toHaveBeenCalledWith("upload.inline.discard.busy", {}, "error"));
		expect(p.discard).toHaveBeenCalledTimes(1);
		expect(p.store.has(key)).toBe(true);
		p.click("x", "删除本地产物");
		await vi.waitFor(() => expect(p.orch.get("x")).toBeNull());
		expect(p.discard).toHaveBeenLastCalledWith("x");
		expect(p.list.children).toHaveLength(0);
		expect(p.store.has(key)).toBe(false);
		expect(p.cancel).not.toHaveBeenCalled();
	});

	it("只保留有效终态的标记，移回单条不改变其余记录", async () => {
		const store = new Map([[key, JSON.stringify(["active", "gone", "a", "b"])]]);
		const p = await panel([job("active", "uploading"), job("a", "published"), job("b", "failed")], store);
		expect(p.row("active").parentNode).toBe(p.list);
		expect(p.toggle().textContent).toBe("已收起 2 条本地记录 · 展开");
		p.toggle().click();
		p.click("b", "移回列表");
		expect(p.row("b").parentNode).toBe(p.list);
		expect(p.toggle().textContent).toBe("已收起 1 条本地记录 · 收起");
		expect(JSON.parse(store.get(key)!)).toEqual(["a"]);
		expect(p.upload).not.toHaveBeenCalled();
		expect(p.cancel).not.toHaveBeenCalled();
		expect(p.discard).not.toHaveBeenCalled();
	});

	it("当次取消后立即重传，旧回执不得覆盖新结果", async () => {
		const p = await panel([job("x", "uploading")]);
		let late!: (result: { body: { slide_id: string } }) => void;
		p.upload.mockImplementationOnce(() => new Promise<{ body: { slide_id: string } }>(resolve => { late = resolve; }));
		p.click("x", "继续上传");
		await vi.waitFor(() => expect(p.upload).toHaveBeenCalledTimes(1));
		const entry = p.orch.get("x");
		Object.assign(entry, { uploadJobId: "old", resumeServerJobId: "old", errorIngestionId: "old",
			error: { code: "old" }, serverParts: [1], idemNonce: "old" });
		p.orch.cancel(entry);
		p.click("x", "重新上传");
		expect(entry).toMatchObject({ state: "upload_queued", parked: false, cancelled: false,
			uploadState: null, error: null, uploadJobId: null, errorIngestionId: null,
			resumeServerJobId: null, serverParts: null, idemNonce: null, _freshUpload: true });
		await vi.waitFor(() => expect(entry.slideId).toBe("slide-2"));
		late({ body: { slide_id: "old" } });
		await new Promise(resolve => setTimeout(resolve, 0));
		expect(entry.slideId).toBe("slide-2");
		expect(p.startJob).not.toHaveBeenCalled();
	});

	it("当次上传终态失败用原产物再传", async () => {
		const p = await panel([job("x", "uploading")]);
		p.upload.mockRejectedValueOnce({ terminal: true, data: { fail_code: "unknown" } });
		p.click("x", "继续上传");
		await vi.waitFor(() => expect(p.status("x")).toBe("上传失败"));
		p.click("x", "重新上传");
		await vi.waitFor(() => expect(p.status("x")).toBe("上传成功"));
		expect(p.upload).toHaveBeenCalledTimes(2);
		expect(p.startJob).not.toHaveBeenCalled();
	});
});
