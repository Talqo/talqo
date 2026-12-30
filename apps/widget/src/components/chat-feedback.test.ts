import type { ChatError, ChatErrorCode, ChatMessage } from "@talqo/sdk"

import { describe, expect, test } from "bun:test"

import { errorText, outcomeText } from "./chat-feedback"

const translate = (key: string) => `t:${key}`

describe("errorText", () => {
	const cases = [
		["invalid-request", "errorInvalidRequest"],
		["malformed-json", "errorMalformedJson"],
		["chat-client-address-unavailable", "errorClientAddressUnavailable"],
		["chat-conversation-too-long", "errorConversationTooLong"],
		["chat-daily-allowance-exceeded", "errorDailyAllowance"],
		["chat-concurrency-limit", "errorConcurrencyLimit"],
		["chat-session-busy", "errorSessionBusy"],
		["chat-request-conflict", "errorRequestConflict"],
		["chat-session-unauthorized", "errorSessionUnauthorized"],
		["chat-context-limit", "errorContextLimit"],
		["chat-input-incompatible", "errorInputIncompatible"],
		["payload-too-large", "errorPayloadTooLarge"],
		["provider-error", "errorProvider"],
		["internal-server-error", "errorInternalServer"],
		["embed-not-found", "errorEmbedNotFound"],
		["embed-disabled", "errorEmbedDisabled"],
		["request-failed", "errorRequestFailed"],
		["invalid-response", "errorInvalidResponse"],
		["transport-error", "errorTransport"],
		["storage-unavailable", "errorStorageUnavailable"],
		["cancel-failed", "errorCancelFailed"],
		["reset-failed", "errorResetFailed"],
		["chat-unavailable", "chatUnavailable"],
	] as const satisfies ReadonlyArray<readonly [ChatErrorCode, string]>

	test.each(cases)("maps %s to its own message key", (code, key) => {
		expect(errorText({ code } satisfies ChatError, translate)).toBe(`t:${key}`)
	})
})

describe("outcomeText", () => {
	const cases = [
		["failed", "outcomeFailed"],
		["cancelled", "outcomeCancelled"],
		["blocked", "outcomeBlocked"],
		["interrupted", "outcomeInterrupted"],
	] as const satisfies ReadonlyArray<readonly [ChatMessage["outcome"], string]>

	test.each(cases)("labels the %s outcome", (outcome, key) => {
		expect(outcomeText(outcome, translate)).toBe(`t:${key}`)
	})

	test.each(["pending", "streaming", "completed"] as const)("has no label for the %s outcome", (outcome) => {
		expect(outcomeText(outcome, translate)).toBeUndefined()
	})
})
