import { describe, expect, it, spyOn } from "bun:test"

import * as doclingClient from "./docling-client.ts"
import * as repository from "./knowledge-base.repository.ts"
import {
	BYTES_PER_MB,
	convertWebsite,
	failSource,
	InvalidFileError,
	InvalidWebsiteError,
	MAX_FILE_NAME_LENGTH,
	MAX_FILE_SIZE_BYTES,
	MAX_FILE_SIZE_MB,
	MAX_WEBSITE_URL_LENGTH,
	normalizeWebsiteUrl,
	resolveRenameTarget,
	uploadExtension,
	validateName,
	validateUpload,
	websiteIngestionError,
} from "./knowledge-base.service.ts"
import { IngestionError } from "./knowledge-base.worker.ts"
import * as crawler from "./website-crawler.ts"
import { WebsiteCrawlError } from "./website-crawler.ts"

describe("uploadExtension", () => {
	it("reports allowed extensions in lower case and everything else as other", () => {
		expect(uploadExtension("Guide.PDF")).toBe(".pdf")
		expect(uploadExtension("john-doe-contract.exe")).toBe("other")
		expect(uploadExtension("noext")).toBe("other")
	})
})

describe("validateUpload", () => {
	it("accepts an allowed type within the size limit", () => {
		expect(() => validateUpload({ name: "notes.md", size: 1 })).not.toThrow()
		expect(() => validateUpload({ name: "doc.PDF", size: MAX_FILE_SIZE_MB * BYTES_PER_MB })).not.toThrow()
	})

	it("rejects a disallowed extension", () => {
		expect(() => validateUpload({ name: "script.exe", size: 1 })).toThrow(InvalidFileError)
		expect(() => validateUpload({ name: "noext", size: 1 })).toThrow(InvalidFileError)
	})

	it("names the offending type and lists the allowed ones", () => {
		expect(() => validateUpload({ name: "script.exe", size: 1 })).toThrow(
			"File type .exe is not allowed; use DOCX, MD, PDF, TXT",
		)
		expect(() => validateUpload({ name: "script.EXE", size: 1 })).toThrow("File type .exe is not allowed")
		expect(() => validateUpload({ name: "noext", size: 1 })).toThrow("File type (none) is not allowed")
	})

	it("rejects a file above the size limit and names the limit", () => {
		expect(() => validateUpload({ name: "big.pdf", size: MAX_FILE_SIZE_BYTES + 1 })).toThrow(
			`File exceeds the ${MAX_FILE_SIZE_MB} MB size limit`,
		)
	})

	it("rejects a multibyte name that fits the character limit but exceeds 255 bytes", () => {
		const name = `${"é".repeat(252)}.md`
		expect(name.length).toBe(MAX_FILE_NAME_LENGTH)
		expect(() => validateUpload({ name, size: 1 })).toThrow(/255 byte limit/)
	})

	it("accepts a name at exactly 255 bytes", () => {
		expect(() => validateUpload({ name: `${"a".repeat(251)}.pdf`, size: 1 })).not.toThrow()
	})

	it("rejects empty and overlong names", () => {
		expect(() => validateUpload({ name: "", size: 1 })).toThrow(InvalidFileError)
		expect(() => validateUpload({ name: `${"a".repeat(MAX_FILE_NAME_LENGTH)}.pdf`, size: 1 })).toThrow(InvalidFileError)
	})
})

describe("validateName", () => {
	it("rejects traversal and separators that arrive URL-decoded", () => {
		for (const name of ["../x", "a/b", String.raw`a\b`, "..", "a\0b"]) {
			expect(() => validateName(name)).toThrow(InvalidFileError)
		}
	})

	it("accepts a plain file name", () => {
		expect(() => validateName("report.pdf")).not.toThrow()
	})
})

describe("website sources", () => {
	it("normalizes case, paths, default ports, and fragments", () => {
		expect(normalizeWebsiteUrl(" HTTPS://Example.COM:443/docs/../guide/#part ")).toBe("https://example.com/guide/")
	})

	it("rejects invalid schemes, credentials, and overlong addresses", () => {
		for (const input of [
			"",
			"ftp://example.com/file",
			"https://user:secret@example.com/",
			`https://example.com/${"a".repeat(MAX_WEBSITE_URL_LENGTH)}`,
		]) {
			expect(() => normalizeWebsiteUrl(input)).toThrow(InvalidWebsiteError)
		}
	})

	it("maps each safe crawler failure to an ingestion error", () => {
		for (const reason of ["website-blocked", "website-unreachable", "website-too-large"] as const) {
			const mapped = websiteIngestionError(new WebsiteCrawlError(reason))
			expect(mapped).toBeInstanceOf(IngestionError)
			expect(mapped.reason).toBe(reason)
		}
	})
})

function ingestionJob(kind: repository.SourceKind): repository.Job {
	return {
		id: crypto.randomUUID(),
		agentId: crypto.randomUUID(),
		name: kind === "website" ? "https://example.test/docs/" : "guide.md",
		kind,
		generation: 2,
	}
}

describe("website ingestion", () => {
	it("converts crawled HTML in order through Docling", async () => {
		const job = ingestionJob("website")
		const converted: Array<string> = []
		const crawl = spyOn(crawler, "crawlWebsite").mockImplementation(async (url) => {
			expect(url).toBe(job.name)
			return [
				{ url: `${job.name}index.html`, html: new TextEncoder().encode("<h1>Guide</h1>") },
				{ url: `${job.name}faq.html`, html: new TextEncoder().encode("<h1>Returns</h1>") },
			]
		})
		const chunk = spyOn(doclingClient, "chunkFile").mockImplementation(async (name, bytes) => {
			converted.push(new TextDecoder().decode(bytes))
			return [name]
		})
		try {
			const texts = await convertWebsite(job)
			expect(texts).toEqual(["website-page-1.html", "website-page-2.html"])
			expect(converted).toEqual(["<h1>Guide</h1>", "<h1>Returns</h1>"])
		} finally {
			crawl.mockRestore()
			chunk.mockRestore()
		}
	})

	it("starts a fresh conversion budget after the crawl finishes", async () => {
		const job = ingestionJob("website")
		const crawl = spyOn(crawler, "crawlWebsite").mockImplementation(async () => {
			await Bun.sleep(40)
			return [{ url: job.name, html: new TextEncoder().encode("<h1>Guide</h1>") }]
		})
		const chunk = spyOn(doclingClient, "chunkFile").mockImplementation(
			async (name, bytes, baseUrl, fetcher, signal) => {
				await Bun.sleep(30)
				if (signal?.aborted) throw signal.reason
				return [name]
			},
		)
		try {
			await expect(convertWebsite(job, 50)).resolves.toEqual(["website-page-1.html"])
		} finally {
			crawl.mockRestore()
			chunk.mockRestore()
		}
	})

	it("keeps safe failure reasons for crawler and conversion errors", async () => {
		const job = ingestionJob("website")
		const crawl = spyOn(crawler, "crawlWebsite").mockRejectedValue(new WebsiteCrawlError("website-blocked"))
		try {
			await expect(convertWebsite(job)).rejects.toMatchObject({ reason: "website-blocked" })
		} finally {
			crawl.mockRestore()
		}

		const content = spyOn(crawler, "crawlWebsite").mockResolvedValue([
			{ url: job.name, html: new TextEncoder().encode("<h1>Guide</h1>") },
		])
		const chunk = spyOn(doclingClient, "chunkFile").mockRejectedValue(new Error("Docling unavailable"))
		try {
			await expect(convertWebsite(job)).rejects.toMatchObject({ reason: "conversion-failed" })
		} finally {
			content.mockRestore()
			chunk.mockRestore()
		}
	})

	it("logs and persists only safe failure metadata", async () => {
		const website = ingestionJob("website")
		const file = ingestionJob("file")
		const failures: Array<{ job: repository.Job; reason: repository.FailureReason }> = []
		const log = spyOn(console, "error").mockImplementation(() => {})
		const save = spyOn(repository, "fail").mockImplementation(async (job, reason) => {
			failures.push({ job, reason })
		})

		try {
			await failSource(website, new IngestionError("website-blocked"))
			await failSource(file, new Error("Sensitive upstream response"))
			await failSource(file, new IngestionError("provider-error"))

			expect(failures.map(({ reason }) => reason)).toEqual(["website-blocked", "unknown", "provider-error"])
			expect(save).toHaveBeenCalledTimes(3)
			expect(save).toHaveBeenNthCalledWith(2, file, "unknown")
			expect(log.mock.calls[0]).toEqual([
				"agent-file.embedding.failed",
				{ agentId: website.agentId, jobId: website.id, kind: "website", reason: "website-blocked" },
			])
			expect(JSON.stringify(log.mock.calls)).not.toContain(website.name)
			expect(JSON.stringify(log.mock.calls)).not.toContain("Sensitive upstream response")
			expect(log.mock.calls[1]?.[1]).toMatchObject({
				file: "guide.md",
				kind: "file",
				reason: "unknown",
			})
			expect(log.mock.calls[2]?.[1]).toMatchObject({
				file: "guide.md",
				kind: "file",
				reason: "provider-error",
			})
		} finally {
			log.mockRestore()
			save.mockRestore()
		}
	})
})

describe("resolveRenameTarget", () => {
	it("does not duplicate the extension when already present", () => {
		expect(resolveRenameTarget("old.pdf", "new.pdf")).toBe("new.pdf")
	})

	it("trims and rejects an empty target", () => {
		expect(resolveRenameTarget("old.pdf", "  renamed  ")).toBe("renamed.pdf")
		expect(() => resolveRenameTarget("old.pdf", "   ")).toThrow("File name must not be empty")
	})

	it("validates the resulting name", () => {
		expect(() => resolveRenameTarget("old.pdf", "../x")).toThrow(InvalidFileError)
		expect(() => resolveRenameTarget("old.pdf", "a/b")).toThrow(InvalidFileError)
	})
})
