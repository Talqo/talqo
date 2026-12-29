import { SQL } from "bun"
import { describe, expect, it } from "bun:test"

import {
	isDeadlockDetected,
	isForeignKeyViolation,
	isRestrictViolation,
	isUniqueViolation,
	MAX_CAUSE_DEPTH,
	retryOnDeadlock,
} from "./pg-error.ts"

/** drizzle-orm surfaces the Postgres code on `.cause`. */
function wrapped(code: string): Error {
	return new Error("Failed query", {
		cause: new SQL.PostgresError("driver", { code: "ERR_POSTGRES_SERVER_ERROR", errno: code }),
	})
}

function nested(depth: number, code: string): Error {
	let error: Error = new SQL.PostgresError("driver", { code: "ERR_POSTGRES_SERVER_ERROR", errno: code })
	for (let remaining = depth; remaining > 0; remaining -= 1) error = new Error("wrapper", { cause: error })
	return error
}

describe("pg error predicates", () => {
	// Postgres 18 reports a blocked delete as 23001; older servers report 23503.
	it("recognizes an ON DELETE RESTRICT on either server generation", () => {
		expect(isRestrictViolation(wrapped("23001"))).toBe(true)
		expect(isRestrictViolation(wrapped("23503"))).toBe(true)
		expect(isRestrictViolation(wrapped("23505"))).toBe(false)
	})

	it("distinguishes unique and foreign key violations", () => {
		expect(isUniqueViolation(wrapped("23505"))).toBe(true)
		expect(isUniqueViolation(wrapped("23503"))).toBe(false)
		expect(isForeignKeyViolation(wrapped("23503"))).toBe(true)
		expect(isForeignKeyViolation(wrapped("23505"))).toBe(false)
	})

	it("stops at the configured cause depth", () => {
		expect(isUniqueViolation(nested(MAX_CAUSE_DEPTH - 1, "23505"))).toBe(true)
		expect(isUniqueViolation(nested(MAX_CAUSE_DEPTH, "23505"))).toBe(false)
	})

	it("stops at a cause that is not an Error", () => {
		expect(isUniqueViolation(new Error("wrapper", { cause: 42 }))).toBe(false)
	})

	it("ignores errors that carry no Postgres code", () => {
		expect(isRestrictViolation("not an error")).toBe(false)
		expect(isRestrictViolation(null)).toBe(false)
		expect(isRestrictViolation(new Error("plain"))).toBe(false)
		expect(
			isRestrictViolation(new SQL.PostgresError("connection closed", { code: "ERR_POSTGRES_CONNECTION_CLOSED" })),
		).toBe(false)
	})

	it("recognizes a deadlock abort", () => {
		expect(isDeadlockDetected(wrapped("40P01"))).toBe(true)
		expect(isDeadlockDetected(wrapped("23505"))).toBe(false)
		expect(isDeadlockDetected(null)).toBe(false)
	})

	it("retries a deadlocked statement and then returns its result", async () => {
		let attempts = 0
		const result = await retryOnDeadlock(async () => {
			attempts += 1
			if (attempts < 3) throw wrapped("40P01")
			return "deleted"
		})
		expect(result).toBe("deleted")
		expect(attempts).toBe(3)
	})

	it("propagates non-deadlock errors without retrying", async () => {
		let attempts = 0
		await expect(
			retryOnDeadlock(async () => {
				attempts += 1
				throw wrapped("23505")
			}),
		).rejects.toThrow("Failed query")
		expect(attempts).toBe(1)
	})

	it("gives up after the third deadlock", async () => {
		let attempts = 0
		await expect(
			retryOnDeadlock(async () => {
				attempts += 1
				throw wrapped("40P01")
			}),
		).rejects.toThrow("Failed query")
		expect(attempts).toBe(3)
	})
})
