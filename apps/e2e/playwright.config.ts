import { defineConfig, devices } from "@playwright/test"
import os from "node:os"
import path from "node:path"

const isCI = Boolean(process.env.CI)
const CI_RETRIES = 2
// Capped by postgres-test's 200 connections at 10 per API process.
const MAX_E2E_WORKERS = 16
const CORES_PER_WORKER = 2
const ROOT = path.resolve(import.meta.dirname, "../..")
const postgresContainer = process.env.E2E_POSTGRES_CONTAINER ?? `talqo-e2e-${crypto.randomUUID()}`
process.env.E2E_POSTGRES_CONTAINER = postgresContainer
const workers = Math.max(1, Math.min(MAX_E2E_WORKERS, Math.floor(os.availableParallelism() / CORES_PER_WORKER)))

export default defineConfig({
	// Per-test snapshot restore and API restart under parallel load exceed the 5s default.
	expect: { timeout: 15_000 },
	failOnFlakyTests: isCI,
	forbidOnly: isCI,
	fullyParallel: true,
	outputDir: "test-results",
	projects: [
		{
			name: "chromium",
			use: { ...devices["Desktop Chrome"], launchOptions: { args: ["--enable-features=WebMCPv2"] } },
		},
		// WebMCP needs Chromium; the spec registers via document.modelContext, absent elsewhere.
		{ name: "firefox", testIgnore: /webmcp\.spec\.ts/, use: { ...devices["Desktop Firefox"] } },
		{ name: "webkit", testIgnore: /webmcp\.spec\.ts/, use: { ...devices["Desktop Safari"] } },
	],
	reporter: isCI ? [["line"], ["html", { open: "never" }]] : "list",
	retries: isCI ? CI_RETRIES : 0,
	testDir: "./tests",
	timeout: 90_000,
	use: { screenshot: "only-on-failure", trace: "retain-on-failure" },
	workers,
	webServer: {
		name: "PostgreSQL",
		command: `exec docker compose --project-name ${postgresContainer} --profile test run --rm --interactive=false --name ${postgresContainer} --service-ports --no-deps postgres-test`,
		cwd: ROOT,
		wait: { stderr: /listening on IPv4[\s\S]*database system is ready to accept connections/ },
		gracefulShutdown: { signal: "SIGINT", timeout: 10_000 },
	},
})
