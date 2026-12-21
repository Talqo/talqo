import type { AnalysisRunEvent, AnalysisRunOutcome, WideEvent } from "@/http/wide-event.ts"
import type { EventEmitter } from "node:events"
import type { DestinationStream } from "pino"

import pino, { stdTimeFunctions } from "pino"

const MIN_CLIENT_ERROR_STATUS = 400
const MIN_SERVER_ERROR_STATUS = 500

type WideEventLog = {
	flush(): void
	write(event: WideEvent): void
	writeAnalysisRun(event: AnalysisRunEvent): void
}

function levelFor(status: number): "error" | "info" | "warn" {
	if (status >= MIN_SERVER_ERROR_STATUS) return "error"
	if (status >= MIN_CLIENT_ERROR_STATUS) return "warn"
	return "info"
}
function levelForAnalysisRun(outcome: AnalysisRunOutcome): "error" | "info" | "warn" {
	if (outcome === "failed") return "error"
	if (outcome === "incomplete" || outcome === "interrupted") return "warn"
	return "info"
}

export function createWideEventLog(
	destination: DestinationStream & Pick<EventEmitter, "on"> & { flushSync?: () => void },
): WideEventLog {
	const logger = pino(
		{
			base: { "service.name": "talqo-api" },
			formatters: { level: (label) => ({ level: label }) },
			messageKey: "event",
			timestamp: stdTimeFunctions.isoTime,
		},
		destination,
	)
	// The destination drops lines instead of buffering past its cap; the next written line reports how many.
	let dropped = 0
	destination.on("drop", () => {
		dropped += 1
	})

	function writeLine(
		level: "error" | "info" | "warn",
		event: WideEvent | AnalysisRunEvent,
		message: "analysis.run" | "http.request",
	) {
		const unreported = dropped
		const fields = unreported ? { ...event, "log.dropped": unreported } : event
		logger[level](fields, message)
		// The destination emits `drop` synchronously for this line only, so a change means the report itself was lost.
		if (dropped === unreported) dropped = 0
	}

	return {
		write(event) {
			writeLine(levelFor(event["http.response.status_code"]), event, "http.request")
		},
		writeAnalysisRun(event) {
			writeLine(levelForAnalysisRun(event["analysis.outcome"]), event, "analysis.run")
		},
		flush() {
			destination.flushSync?.()
		},
	}
}
