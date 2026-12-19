import type { AgentFile } from "@/api/generated/models/agentFile.zod"
import type { QueryClient } from "@/testing/component-harness"
import type { QueryObserverOptions } from "@tanstack/react-query"

import { json } from "@/testing/api-responses"
import { act, createTestHarness, QueryClientProvider, type Root } from "@/testing/component-harness"
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import { setTimeout as sleep } from "node:timers/promises"

const { AgentFilesCard } = await import("./agent-files-card")
const { LanguageProvider } = await import("@/lib/use-language")
const { t } = await import("i18next")

const FILES_URL = "/api/agents/agent-1/files"
const MAX_SIZE_BYTES = 10_485_760
const SPECIAL_FILE_NAME = "guides/what #1? 50%.md"
const SPECIAL_FILE_URL = `${FILES_URL}/guides%2Fwhat%20%231%3F%2050%25.md`
const FILE: AgentFile = {
	name: "faq.md",
	sizeBytes: 120,
	createdAt: "2026-10-01T10:00:00.000Z",
	embeddingStatus: "failed",
	embeddingError: "conversion-failed",
}

type PendingUpload = ReturnType<typeof Promise.withResolvers<Response>> & { file: File }
type FileOperation = { url: string; method: string; body: unknown }

let files: Array<AgentFile>
let allowedExtensions: Array<string>
let fileListRequests: number
let fileListFailures: Array<Response>
let fileListResponses: Array<Response | Promise<Response>>
let fileOperations: Array<FileOperation>
let fileOperationResponses: Array<Response | Promise<Response>>
let uploads: Array<PendingUpload>
let host: HTMLDivElement
let root: Root
let queryClient: InstanceType<typeof QueryClient>
let harness: ReturnType<typeof createTestHarness>

async function respond(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
	const method = init?.method ?? "GET"
	if (url === FILES_URL && method === "GET") {
		fileListRequests++
		const queued = fileListResponses.shift()
		if (queued) return queued
		const failure = fileListFailures.shift()
		if (failure) return failure
		return json({ files, maxSizeBytes: MAX_SIZE_BYTES, maxNameLength: 255, allowedExtensions })
	}
	if (url === FILES_URL && method === "POST") {
		if (!(init?.body instanceof FormData)) throw new Error("upload body must be FormData")
		const file = init.body.get("file")
		if (!(file instanceof File)) throw new Error("upload body must contain a file")
		const request = Object.assign(Promise.withResolvers<Response>(), { file })
		uploads.push(request)
		return request.promise
	}
	if (url.startsWith(`${FILES_URL}/`)) {
		fileOperations.push({
			url,
			method,
			body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
		})
		if (method === "GET") return fileOperationResponses.shift() ?? new Response("downloaded file")
		const response = fileOperationResponses.shift()
		if (!response) throw new Error(`unexpected request ${method} ${url}`)
		return response
	}
	throw new Error(`unexpected request ${method} ${url}`)
}

async function settle() {
	await act(async () => {
		await sleep(0)
	})
}

async function renderCard(canManage = false) {
	await act(async () =>
		root.render(
			<QueryClientProvider client={queryClient}>
				<LanguageProvider>
					<AgentFilesCard agentId="agent-1" canManage={canManage} />
				</LanguageProvider>
			</QueryClientProvider>,
		),
	)
	await settle()
}

async function selectFiles(selected: Array<File>): Promise<HTMLInputElement> {
	const input = host.querySelector<HTMLInputElement>("#agent-file-input")
	if (!input) throw new Error("file input not rendered")
	const transfer = new DataTransfer()
	for (const file of selected) transfer.items.add(file)
	input.files = transfer.files
	await act(async () => {
		input.dispatchEvent(new Event("change", { bubbles: true }))
	})
	return input
}

async function resolveUpload(index: number, response: Response) {
	const request = uploads[index]
	if (!request) throw new Error(`upload ${index} not requested`)
	await act(async () => request.resolve(response))
	await settle()
}

function currentRefetchInterval(): number | false | undefined {
	const query = queryClient.getQueryCache().find({ queryKey: [FILES_URL] })
	if (!query) throw new Error("files query not registered")
	// React Query retains observer options here, but QueryOptions omits their type.
	const { refetchInterval } = query.options as QueryObserverOptions
	return typeof refetchInterval === "function" ? refetchInterval(query) : refetchInterval
}

function labelledButton(label: string): HTMLButtonElement | null {
	return host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
}

function dropzone(): HTMLButtonElement {
	const found = [...host.querySelectorAll("button")].find((candidate) =>
		candidate.textContent?.includes(t("agentFiles.dropzone")),
	)
	if (!found) throw new Error("dropzone not rendered")
	return found
}

function element<T extends Element>(selector: string): T {
	const found = document.querySelector<T>(selector)
	if (!found) throw new Error(`${selector} not rendered`)
	return found
}

function dialogButton(label: string, role: "dialog" | "alertdialog"): HTMLButtonElement {
	const dialog = element<HTMLElement>(`[role="${role}"]`)
	const found = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
		(candidate) => candidate.textContent?.trim() === label,
	)
	if (!found) throw new Error(`button ${label} not rendered`)
	return found
}

async function click(target: HTMLElement) {
	await act(async () => target.click())
	await settle()
}

async function replaceInputValue(input: HTMLInputElement, value: string) {
	await act(async () => {
		const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
		valueSetter?.call(input, value)
		input.dispatchEvent(new Event("input", { bubbles: true }))
	})
}

beforeEach(() => {
	files = []
	allowedExtensions = [".md"]
	fileListRequests = 0
	fileListFailures = []
	fileListResponses = []
	fileOperations = []
	fileOperationResponses = []
	uploads = []
	harness = createTestHarness({ fetch: respond as typeof fetch })
	;({ host, root, queryClient } = harness)
})

afterEach(async () => {
	await harness.dispose()
})

describe("AgentFilesCard for a read-only operator", () => {
	test("lists files with download only", async () => {
		files = [FILE]
		await renderCard()

		expect(host.textContent).toContain("faq.md")
		expect(host.textContent).toContain(t("agentFiles.status.failed"))
		expect(host.textContent).toContain(t("agentFiles.error.conversionFailed"))
		expect(labelledButton(t("agentFiles.download", { name: "faq.md" }))).not.toBeNull()
		expect(labelledButton(t("agentFiles.rename", { name: "faq.md" }))).toBeNull()
		expect(labelledButton(t("agentFiles.delete", { name: "faq.md" }))).toBeNull()
		expect(labelledButton(t("agentFiles.retry", { name: "faq.md" }))).toBeNull()
		expect(host.textContent).not.toContain(t("agentFiles.dropzone"))
	})

	test("says there are no files yet instead of showing an empty card", async () => {
		await renderCard()

		expect(host.textContent).toContain(t("agentFiles.emptyTitle"))
		expect(host.textContent).toContain(t("agentFiles.emptyDescriptionReader"))
	})

	test("shows one status line per file and the error detail only for failed files", async () => {
		files = [
			{ ...FILE, name: "ready.md", embeddingStatus: "ready", embeddingError: null },
			{ ...FILE, name: "pending.md", embeddingStatus: "pending", embeddingError: null },
			{ ...FILE, name: "processing.md", embeddingStatus: "processing", embeddingError: "provider-error" },
			{ ...FILE, name: "failed.md", embeddingStatus: "failed", embeddingError: null },
			{ ...FILE, name: "broken.md", embeddingStatus: "failed", embeddingError: "empty-document" },
		]
		await renderCard()

		const statusLines = [...host.querySelectorAll("li")].map((item) => item.querySelector("output")?.textContent)
		expect(statusLines).toEqual([
			t("agentFiles.status.ready"),
			t("agentFiles.status.pending"),
			t("agentFiles.status.processing"),
			t("agentFiles.status.failed"),
			`${t("agentFiles.status.failed")} · ${t("agentFiles.error.emptyDocument")}`,
		])
	})
})

describe("AgentFilesCard for a managing operator", () => {
	test("polls only while at least one file is pending or processing", async () => {
		const ready: AgentFile = { ...FILE, name: "ready.md", embeddingStatus: "ready", embeddingError: null }
		files = [ready, { ...FILE, name: "pending.md", embeddingStatus: "pending", embeddingError: null }]
		await renderCard(true)
		expect(currentRefetchInterval()).toBe(3000)

		files = [ready, { ...FILE, name: "processing.md", embeddingStatus: "processing", embeddingError: null }]
		await act(() => queryClient.refetchQueries({ queryKey: [FILES_URL] }))
		expect(currentRefetchInterval()).toBe(3000)

		files = [ready, FILE]
		await act(() => queryClient.refetchQueries({ queryKey: [FILES_URL] }))
		expect(currentRefetchInterval()).toBe(false)

		files = [ready, { ...ready, name: "also-ready.md" }]
		await act(() => queryClient.refetchQueries({ queryKey: [FILES_URL] }))
		expect(currentRefetchInterval()).toBe(false)
	})

	test("describes the accepted formats and size limit from the loaded settings", async () => {
		allowedExtensions = [".md", ".pdf"]
		await renderCard(true)

		expect(element<HTMLElement>('[data-slot="card-description"]').textContent).toBe(
			t("agentFiles.cardDescription", { maxSizeMB: 10, formats: "MD, PDF" }),
		)
		expect(element<HTMLInputElement>("#agent-file-input").accept).toBe(".md,.pdf")
	})

	test("shows a loading placeholder without settings or the dropzone hint until the list arrives", async () => {
		const pendingList = Promise.withResolvers<Response>()
		fileListResponses = [pendingList.promise]
		await renderCard(true)

		expect(host.textContent).toContain(t("agentFiles.loading"))
		expect(host.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(9)
		expect(host.textContent).not.toContain(t("agentFiles.dropzoneHint"))
		expect(host.querySelector('[data-slot="card-description"]')).toBeNull()

		await act(async () =>
			pendingList.resolve(
				json({ files: [], maxSizeBytes: MAX_SIZE_BYTES, maxNameLength: 255, allowedExtensions: [".md"] }),
			),
		)
		await settle()

		expect(host.textContent).toContain(t("agentFiles.dropzoneHint"))
	})

	test("hides the dropzone hint once files are listed", async () => {
		files = [{ ...FILE, embeddingStatus: "ready", embeddingError: null }]
		await renderCard(true)

		expect(host.textContent).not.toContain(t("agentFiles.dropzoneHint"))
	})

	test("shows the uploading state and disables both upload controls while an upload is pending", async () => {
		await renderCard(true)
		const zone = dropzone()
		const input = await selectFiles([new File(["one"], "one.md")])

		expect(host.textContent).toContain(t("agentFiles.uploading"))
		expect(host.textContent).not.toContain(t("agentFiles.dropzone"))
		expect(input.disabled).toBe(true)
		expect(zone.disabled).toBe(true)

		files = [{ ...FILE, name: "one.md", embeddingStatus: "ready", embeddingError: null }]
		await resolveUpload(
			0,
			json({ file: { ...FILE, name: "one.md", embeddingStatus: "ready", embeddingError: null } }, 201),
		)

		expect(zone.textContent).toContain(t("agentFiles.dropzone"))
		expect(zone.disabled).toBe(false)
		expect(input.disabled).toBe(false)
	})

	test("cancels the dragover default and ignores a selection without files", async () => {
		await renderCard(true)
		const dragOver = new Event("dragover", { bubbles: true, cancelable: true })

		await act(async () => dropzone().dispatchEvent(dragOver))
		expect(dragOver.defaultPrevented).toBe(true)

		await selectFiles([])

		expect(uploads).toHaveLength(0)
		expect(fileListRequests).toBe(1)
	})

	test("uploads a max-size file sequentially, stops after failure, and refreshes earlier successes", async () => {
		await renderCard(true)
		expect(host.textContent).toContain(t("agentFiles.dropzoneHint"))
		const atLimit = new File([new Uint8Array(MAX_SIZE_BYTES)], "one.md")
		const failing = new File(["two"], "two.md")
		const skipped = new File(["three"], "three.md")
		const input = await selectFiles([atLimit, failing, skipped])

		expect(uploads.map(({ file }) => file.name)).toEqual(["one.md"])
		expect(uploads[0]?.file.size).toBe(MAX_SIZE_BYTES)

		const uploaded: AgentFile = {
			name: "one.md",
			sizeBytes: MAX_SIZE_BYTES,
			createdAt: FILE.createdAt,
			embeddingStatus: "ready",
			embeddingError: null,
		}
		files = [uploaded]
		await resolveUpload(0, json({ file: uploaded }, 201))
		expect(uploads.map(({ file }) => file.name)).toEqual(["one.md", "two.md"])

		await resolveUpload(1, json({}, 500))
		expect(uploads.map(({ file }) => file.name)).toEqual(["one.md", "two.md"])
		expect(fileListRequests).toBe(2)
		expect(host.textContent).toContain("one.md")
		expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("agentFiles.uploadFailed"))
		expect(input.value).toBe("")
		expect(input.files?.length).toBe(0)
	})

	test("rejects a mixed valid and oversize selection without uploading or keeping the selection", async () => {
		await renderCard(true)
		const input = await selectFiles([
			new File(["valid"], "valid.md"),
			new File([new Uint8Array(MAX_SIZE_BYTES + 1)], "large.md"),
		])

		expect(uploads).toHaveLength(0)
		expect(fileListRequests).toBe(1)
		expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("agentFiles.tooLarge", { maxSizeMB: 10 }))
		expect(input.value).toBe("")
		expect(input.files?.length).toBe(0)

		await selectFiles([new File(["valid"], "valid.md")])
		expect(host.querySelector('[role="alert"]')).toBeNull()
		expect(uploads).toHaveLength(1)
		await resolveUpload(0, json({ file: { ...FILE, name: "valid.md", embeddingStatus: "ready" } }, 201))
		await settle()
	})

	test("downloads a special file name under its original name and releases the object URL", async () => {
		files = [{ ...FILE, name: SPECIAL_FILE_NAME }]
		const downloaded: Array<{ name: string; url: string }> = []
		const createObjectURL = spyOn(URL, "createObjectURL").mockReturnValue("blob:agent-file")
		const revokeObjectURL = spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
		spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
			downloaded.push({ name: this.download, url: this.href })
		})
		await renderCard(true)
		const download = element<HTMLButtonElement>(
			`button[aria-label="${t("agentFiles.download", { name: SPECIAL_FILE_NAME })}"]`,
		)

		await click(download)

		expect(fileOperations).toEqual([{ url: SPECIAL_FILE_URL, method: "GET", body: undefined }])
		expect(downloaded).toEqual([{ name: SPECIAL_FILE_NAME, url: "blob:agent-file" }])
		const blob = createObjectURL.mock.calls[0]?.[0]
		if (!(blob instanceof Blob)) throw new Error("download did not create a blob URL")
		expect(await blob.text()).toBe("downloaded file")
		expect(revokeObjectURL).toHaveBeenCalledWith("blob:agent-file")
		expect(download.disabled).toBe(false)
	})

	test("keeps a failed rename open, then refreshes after retrying the trimmed name", async () => {
		const original = { ...FILE, name: SPECIAL_FILE_NAME }
		const renamed = { ...FILE, name: "renamed.md" }
		files = [original]
		fileOperationResponses = [json({}, 500)]
		await renderCard(true)
		await click(
			element<HTMLButtonElement>(`button[aria-label="${t("agentFiles.rename", { name: SPECIAL_FILE_NAME })}"]`),
		)
		const input = element<HTMLInputElement>("#rename-file-name")
		expect(input.value).toBe("guides/what #1? 50%")
		expect(element<HTMLElement>('[role="dialog"]').textContent).toContain(
			t("agentFiles.renameExtensionKept", { extension: ".md" }),
		)
		await replaceInputValue(input, "   ")
		await settle()
		expect(dialogButton(t("agentFiles.renameSave"), "dialog").disabled).toBe(true)
		await replaceInputValue(input, "  renamed  ")

		await click(dialogButton(t("agentFiles.renameSave"), "dialog"))

		expect(element<HTMLElement>('[role="dialog"] [role="alert"]').textContent).toBe(t("agentFiles.renameFailed"))
		expect(input.value).toBe("  renamed  ")
		expect(fileListRequests).toBe(1)
		const request: FileOperation = { url: SPECIAL_FILE_URL, method: "PATCH", body: { name: "renamed" } }
		expect(fileOperations).toEqual([request])

		files = [renamed]
		const pendingRename = Promise.withResolvers<Response>()
		fileOperationResponses = [pendingRename.promise]
		await click(dialogButton(t("agentFiles.renameSave"), "dialog"))

		expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull()
		expect(dialogButton(t("agentFiles.renaming"), "dialog").disabled).toBe(true)
		await act(async () => pendingRename.resolve(json({ file: renamed })))
		await settle()

		expect(document.querySelector('[role="dialog"]')).toBeNull()
		expect(fileOperations).toEqual([request, request])
		expect(fileListRequests).toBe(2)
		expect(host.textContent).toContain("renamed.md")
		expect(host.textContent).not.toContain(SPECIAL_FILE_NAME)
	})

	test("keeps a failed deletion open, then refreshes after confirmation succeeds", async () => {
		files = [{ ...FILE, name: SPECIAL_FILE_NAME }]
		fileOperationResponses = [json({}, 500)]
		await renderCard(true)
		await click(
			element<HTMLButtonElement>(`button[aria-label="${t("agentFiles.delete", { name: SPECIAL_FILE_NAME })}"]`),
		)
		expect(element<HTMLElement>('[role="alertdialog"]').textContent).toContain(SPECIAL_FILE_NAME)

		await click(dialogButton(t("agentFiles.deleteConfirm"), "alertdialog"))

		expect(element<HTMLElement>('[role="alertdialog"] [role="alert"]').textContent).toBe(t("agentFiles.deleteFailed"))
		expect(fileListRequests).toBe(1)
		const request: FileOperation = { url: SPECIAL_FILE_URL, method: "DELETE", body: undefined }
		expect(fileOperations).toEqual([request])

		files = []
		const pendingDelete = Promise.withResolvers<Response>()
		fileOperationResponses = [pendingDelete.promise]
		await click(dialogButton(t("agentFiles.deleteConfirm"), "alertdialog"))

		expect(document.querySelector('[role="alertdialog"] [role="alert"]')).toBeNull()
		expect(element<HTMLElement>('[role="alertdialog"]').textContent).toContain(t("agentFiles.deleting"))
		await act(async () => pendingDelete.resolve(new Response(null, { status: 204 })))
		await settle()

		expect(document.querySelector('[role="alertdialog"]')).toBeNull()
		expect(fileOperations).toEqual([request, request])
		expect(fileListRequests).toBe(2)
		expect(host.textContent).not.toContain(SPECIAL_FILE_NAME)
	})

	test("retains an actionable retry failure, then refreshes after an encoded retry succeeds", async () => {
		files = [{ ...FILE, name: SPECIAL_FILE_NAME }]
		fileOperationResponses = [
			json({ code: "internal-server-error", type: "https://docs.talqo.chat/problems#internal-server-error" }, 500),
			new Response(null, { status: 204 }),
		]
		await renderCard(true)
		const retryLabel = t("agentFiles.retry", { name: SPECIAL_FILE_NAME })
		const request: FileOperation = { url: `${SPECIAL_FILE_URL}/retry`, method: "POST", body: undefined }

		await click(element<HTMLButtonElement>(`button[aria-label="${retryLabel}"]`))

		expect(element<HTMLElement>('[role="alert"]').textContent).toBe(t("problems.internal-server-error"))
		expect(fileOperations).toEqual([request])
		expect(fileListRequests).toBe(1)
		const retry = labelledButton(retryLabel)
		if (!retry) throw new Error("retry button not rendered")
		expect(retry.disabled).toBe(false)

		const pendingRetry = Promise.withResolvers<Response>()
		fileOperationResponses[1] = pendingRetry.promise
		files = [{ ...FILE, name: SPECIAL_FILE_NAME, embeddingStatus: "pending", embeddingError: null }]
		await click(retry)
		expect(retry.disabled).toBe(true)
		expect(host.querySelector('[role="alert"]')).toBeNull()
		await act(async () => pendingRetry.resolve(new Response(null, { status: 204 })))
		await settle()
		await settle()

		expect(host.querySelector('[role="alert"]')).toBeNull()
		expect(fileOperations).toEqual([request, request])
		expect(fileListRequests).toBe(2)
		expect(host.textContent).toContain(t("agentFiles.status.pending"))
		expect(labelledButton(retryLabel)).toBeNull()
	})

	test("uploads files dropped onto the dropzone", async () => {
		await renderCard(true)
		const zone = dropzone()
		const transfer = new DataTransfer()
		transfer.items.add(new File(["dropped"], "dropped.md"))
		const drop = new Event("drop", { bubbles: true, cancelable: true })
		Object.defineProperty(drop, "dataTransfer", { value: transfer })

		await act(async () => zone.dispatchEvent(drop))

		expect(drop.defaultPrevented).toBe(true)
		expect(uploads.map(({ file }) => file.name)).toEqual(["dropped.md"])
		await resolveUpload(0, json({ file: { ...FILE, name: "dropped.md", embeddingStatus: "ready" } }, 201))
	})

	test("opens the hidden file picker from the dropzone", async () => {
		await renderCard(true)
		const input = element<HTMLInputElement>("#agent-file-input")
		const clickInput = spyOn(input, "click")
		const zone = dropzone()

		await click(zone)
		expect(clickInput).toHaveBeenCalledTimes(1)
	})

	test("disables download while pending and reports a failed download", async () => {
		files = [{ ...FILE, name: "report.pdf" }]
		const pendingDownload = Promise.withResolvers<Response>()
		fileOperationResponses = [pendingDownload.promise]
		await renderCard(true)
		const label = t("agentFiles.download", { name: "report.pdf" })
		const download = labelledButton(label)
		if (!download) throw new Error("download button not rendered")

		await click(download)
		expect(download.disabled).toBe(true)

		await act(async () => pendingDownload.resolve(json({}, 500)))
		await settle()
		await settle()

		expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("agentFiles.downloadFailed"))
		expect(download.disabled).toBe(false)
	})

	test("clears the previous download error when another download starts", async () => {
		files = [FILE]
		fileOperationResponses = [json({}, 500)]
		await renderCard(true)
		const download = element<HTMLButtonElement>(`button[aria-label="${t("agentFiles.download", { name: FILE.name })}"]`)

		await click(download)
		expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("agentFiles.downloadFailed"))

		const pendingDownload = Promise.withResolvers<Response>()
		fileOperationResponses = [pendingDownload.promise]
		await click(download)
		expect(host.querySelector('[role="alert"]')).toBeNull()

		await act(async () => pendingDownload.resolve(json({}, 500)))
		await settle()
		expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("agentFiles.downloadFailed"))
	})

	test("retries a failed file list without losing the upload controls", async () => {
		fileListFailures = [json({}, 500)]
		await renderCard(true)
		expect(host.querySelector('[role="alert"]')).not.toBeNull()
		const beforeRetry = fileListRequests

		await click(element<HTMLButtonElement>('[role="alert"] button'))

		expect(fileListRequests).toBe(beforeRetry + 1)
		expect(host.querySelector('[role="alert"]')).toBeNull()
		expect(host.textContent).toContain(t("agentFiles.dropzone"))
	})

	test("closes the rename and delete dialogs without changing files", async () => {
		files = [FILE]
		await renderCard(true)

		await click(element<HTMLButtonElement>(`button[aria-label="${t("agentFiles.rename", { name: FILE.name })}"]`))
		expect(element<HTMLElement>('[role="dialog"]')).not.toBeNull()
		await click(dialogButton(t("common.cancel"), "dialog"))
		expect(document.querySelector('[role="dialog"]')).toBeNull()

		await click(element<HTMLButtonElement>(`button[aria-label="${t("agentFiles.delete", { name: FILE.name })}"]`))
		expect(element<HTMLElement>('[role="alertdialog"]')).not.toBeNull()
		await click(dialogButton(t("common.cancel"), "alertdialog"))
		expect(document.querySelector('[role="alertdialog"]')).toBeNull()
		expect(fileOperations).toEqual([])
	})

	test("does not submit a whitespace-only rename", async () => {
		files = [FILE]
		await renderCard(true)
		await click(element<HTMLButtonElement>(`button[aria-label="${t("agentFiles.rename", { name: FILE.name })}"]`))
		const input = element<HTMLInputElement>("#rename-file-name")
		await replaceInputValue(input, "   ")

		const submit = new Event("submit", { bubbles: true, cancelable: true })
		await act(async () => input.closest("form")?.dispatchEvent(submit))
		await settle()

		expect(submit.defaultPrevented).toBe(true)
		expect(fileOperations).toEqual([])
		expect(element<HTMLElement>('[role="dialog"]')).not.toBeNull()
	})

	test("keeps the rename dialog open while the rename is pending", async () => {
		files = [FILE]
		const pending = Promise.withResolvers<Response>()
		fileOperationResponses = [pending.promise]
		await renderCard(true)
		await click(element<HTMLButtonElement>(`button[aria-label="${t("agentFiles.rename", { name: FILE.name })}"]`))
		await click(dialogButton(t("agentFiles.renameSave"), "dialog"))
		expect(fileOperations).toHaveLength(1)

		await click(dialogButton(t("common.close"), "dialog"))

		expect(element<HTMLElement>('[role="dialog"]')).not.toBeNull()
		await act(async () => pending.resolve(json({ file: { ...FILE, name: "faq" } })))
		await settle()
		await settle()
	})

	test("closes the rename dialog with its close button and clears the failed attempt on reopen", async () => {
		files = [{ ...FILE, embeddingStatus: "ready", embeddingError: null }]
		fileOperationResponses = [json({}, 500)]
		await renderCard(true)
		const openRename = () =>
			click(element<HTMLButtonElement>(`button[aria-label="${t("agentFiles.rename", { name: FILE.name })}"]`))

		await openRename()
		expect(element<HTMLElement>('[role="dialog"]').textContent).toContain(t("agentFiles.renameTitle"))
		expect(element<HTMLElement>('[role="dialog"]').textContent).toContain(t("agentFiles.renameDescription"))
		expect(element<HTMLElement>('[role="dialog"]').textContent).toContain(t("agentFiles.renameLabel"))

		await click(dialogButton(t("agentFiles.renameSave"), "dialog"))
		expect(element<HTMLElement>('[role="dialog"] [role="alert"]').textContent).toBe(t("agentFiles.renameFailed"))

		await click(dialogButton(t("common.close"), "dialog"))
		expect(document.querySelector('[role="dialog"]')).toBeNull()

		await openRename()
		expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull()
	})

	test("labels the retry action and falls back to a generic message for a non-problem failure", async () => {
		files = [FILE]
		fileOperationResponses = [new Response("upstream unavailable", { status: 500 })]
		await renderCard(true)
		const retry = element<HTMLButtonElement>(`button[aria-label="${t("agentFiles.retry", { name: FILE.name })}"]`)
		expect(retry.textContent).toContain(t("agentFiles.retryAction"))

		await click(retry)

		expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("agentFiles.retryFailed"))
	})

	test("explains each file action in a tooltip", async () => {
		files = [{ ...FILE, embeddingStatus: "ready", embeddingError: null }]
		await renderCard(true)
		const tooltips = [
			{ label: t("agentFiles.download", { name: FILE.name }), text: t("agentFiles.downloadAction") },
			{ label: t("agentFiles.rename", { name: FILE.name }), text: t("agentFiles.renameAction") },
			{ label: t("agentFiles.delete", { name: FILE.name }), text: t("agentFiles.deleteAction") },
		]

		for (const { label, text } of tooltips) {
			await act(async () => element<HTMLButtonElement>(`button[aria-label="${label}"]`).focus())
			await settle()
			expect(document.querySelector('[data-slot="tooltip-content"]')?.textContent).toBe(text)
		}
	})
})
