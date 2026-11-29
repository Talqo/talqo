import { sameStringRecord } from "@talqo/shared"
import { useState } from "react"

import type { ProviderConnection } from "./types.ts"

const DEFAULT_REQUEST_LIMIT = 10
const EMPTY_CONNECTION: Pick<ProviderConnection, "name" | "providerId" | "authMode" | "settings"> = {
	name: "",
	providerId: "openai",
	authMode: "static",
	settings: {},
}

function connectionDraft(connection?: ProviderConnection) {
	const credentials: Record<string, string> = {}
	const fields = connection ?? EMPTY_CONNECTION
	return {
		name: fields.name,
		providerId: fields.providerId,
		authMode: fields.authMode,
		settings: fields.settings,
		credentials,
		limit: String(connection?.concurrencyLimit ?? DEFAULT_REQUEST_LIMIT),
	}
}

function canEditCredentials(
	connection: ProviderConnection | undefined,
	replaceRequired: boolean,
	replaceRequested: boolean,
) {
	return !connection?.hasCredentials || replaceRequired || replaceRequested
}

function connectionPayload(
	draft: ReturnType<typeof connectionDraft>,
	credentialsEditable: boolean,
	replacing: boolean,
) {
	return {
		name: draft.name,
		providerId: draft.providerId,
		authMode: draft.authMode,
		settings: draft.settings,
		concurrencyLimit: Number(draft.limit),
		...(draft.authMode === "static" && credentialsEditable && replacing ? { credentials: draft.credentials } : {}),
	}
}

export function useConnectionDraft(initialConnection?: ProviderConnection) {
	const [connection, setConnection] = useState(initialConnection)
	const [draft, setDraft] = useState(() => connectionDraft(initialConnection))
	const [confirmed, setConfirmed] = useState(false)
	const [replaceRequested, setReplaceRequested] = useState(false)
	const changedSettings = !!connection && !sameStringRecord(connection.settings, draft.settings)
	const replaceRequired = !connection?.hasCredentials || changedSettings || connection.authMode !== draft.authMode
	const replacing = Object.values(draft.credentials).some((value) => value.length > 0)
	const credentialsEditable = canEditCredentials(connection, replaceRequired, replaceRequested)

	return {
		connection,
		draft,
		setDraft,
		confirmed,
		setConfirmed,
		changedSettings,
		replaceRequired,
		replaceRequested,
		replacing,
		credentialsEditable,
		requestReplace: () => setReplaceRequested(true),
		reload(latest: ProviderConnection) {
			setConnection(latest)
			setDraft(connectionDraft(latest))
			setConfirmed(false)
			setReplaceRequested(false)
		},
		input: connectionPayload(draft, credentialsEditable, replacing),
	}
}

export type ConnectionDraft = ReturnType<typeof useConnectionDraft>
