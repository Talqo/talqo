import {
	getCancelTestChatGenerationUrl,
	getGetTestChatSessionUrl,
	getOpenTestChatSocketUrl,
} from "@/api/generated/test-chat/test-chat.ts"
import { type ChatTransport, createChatTransport } from "@talqo/sdk"

type FetchImplementation = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

/** The widget's WebSocket chat over the agent's test-chat routes; the session cookie authorizes, the credential names the chat. */
export function createTestChatTransport(agentId: string, fetch?: FetchImplementation): ChatTransport {
	const transport = createChatTransport({
		fetch,
		endpoints: {
			socket: () => getOpenTestChatSocketUrl(agentId),
			session: (input) => getGetTestChatSessionUrl(agentId, input.credential),
			cancel: (input) => getCancelTestChatGenerationUrl(agentId, input.credential),
		},
	})
	// No embed means no appearance to load; whether the agent can reply is learned from the first send.
	return { ...transport, loadConfiguration: async () => ({ title: "", appearance: {}, isAvailable: true }) }
}
