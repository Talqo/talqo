// Postgres error codes (https://www.postgresql.org/docs/current/errcodes-appendix.html)
const UNIQUE_VIOLATION = "23505"
const FOREIGN_KEY_VIOLATION = "23503"
const RESTRICT_VIOLATION = "23001"
const DEADLOCK_DETECTED = "40P01"
export const MAX_CAUSE_DEPTH = 5

function pgErrorCode(value: unknown): unknown {
	return typeof value === "object" && value !== null && "code" in value ? value.code : undefined
}

function hasPgErrorCode(error: unknown, code: string): boolean {
	// drizzle-orm wraps the raw Postgres error in a DrizzleQueryError's `.cause`.
	let current: unknown = error
	for (let depth = 0; depth < MAX_CAUSE_DEPTH && current != null; depth += 1) {
		if (pgErrorCode(current) === code) return true
		current = current instanceof Error ? current.cause : undefined
	}
	return false
}

export function isUniqueViolation(error: unknown): boolean {
	return hasPgErrorCode(error, UNIQUE_VIOLATION)
}

export function isForeignKeyViolation(error: unknown): boolean {
	return hasPgErrorCode(error, FOREIGN_KEY_VIOLATION)
}

/**
 * ON DELETE RESTRICT blocking a delete. Postgres 18 reports 23001 here; older servers, which a
 * self-hosted DATABASE_URL may point at, report the plain 23503 an insert also raises.
 */
export function isRestrictViolation(error: unknown): boolean {
	return hasPgErrorCode(error, RESTRICT_VIOLATION) || hasPgErrorCode(error, FOREIGN_KEY_VIOLATION)
}

export function isDeadlockDetected(error: unknown): boolean {
	return hasPgErrorCode(error, DEADLOCK_DETECTED)
}

/**
 * Re-runs a statement that Postgres aborted as the victim of a deadlock.
 * Cascade deletes lock child rows in FK order while chat turns insert them,
 * so either side can be chosen as victim; after rollback the statement is
 * safe to run again. Other errors, and a third deadlock, propagate.
 */
const DEADLOCK_MAX_ATTEMPTS = 3

export async function retryOnDeadlock<T>(run: () => Promise<T>): Promise<T> {
	for (let attempt = 0; ; attempt += 1) {
		try {
			return await run()
		} catch (error) {
			if (attempt + 1 >= DEADLOCK_MAX_ATTEMPTS || !isDeadlockDetected(error)) throw error
		}
	}
}
