// ipaddr.js owns parsing and CIDR math; the remainder is deployment-specific policy.
import { env } from "@/config/env.ts"
import { ApiError, PROBLEM_CODES } from "@/http/problem.ts"
import { HTTP_STATUS } from "@/http/status.ts"
import ipaddr from "ipaddr.js"
import { createHmac } from "node:crypto"

type ClientNetworkContext = {
	env?: unknown
	req: { header(name: string): string | undefined }
}

export function requestClientNetwork(context: ClientNetworkContext): string | null {
	const bindings = context.env
	const peer =
		bindings !== null && typeof bindings === "object" && "peerAddress" in bindings ? bindings.peerAddress : undefined
	const normalized = resolveClientNetwork(
		typeof peer === "string" ? peer : undefined,
		context.req.header("x-forwarded-for"),
		env.TALQO_TRUSTED_PROXY_CIDRS,
		env.TALQO_RATE_LIMIT_IPV6_PREFIX_LENGTH,
	)
	if (typeof peer === "string" && !normalized)
		throw new ApiError(PROBLEM_CODES.INVALID_REQUEST, HTTP_STATUS.BAD_REQUEST)
	return normalized
}

function parseAddress(value: string): ipaddr.IPv4 | ipaddr.IPv6 {
	const address = ipaddr.parse(value.trim())
	return address instanceof ipaddr.IPv6 && address.isIPv4MappedAddress() ? address.toIPv4Address() : address
}

function trusted(address: ipaddr.IPv4 | ipaddr.IPv6, cidrs: ReadonlyArray<string>): boolean {
	return cidrs.some((cidr) => {
		const [range, prefix] = ipaddr.parseCIDR(cidr)
		return address.kind() === range.kind() && address.match(range, prefix)
	})
}

function network(address: ipaddr.IPv4 | ipaddr.IPv6, ipv6Prefix: number): string {
	if (address.kind() === "ipv4") return `${address.toString()}/32`
	return `${ipaddr.IPv6.networkAddressFromCIDR(`${address.toString()}/${ipv6Prefix}`).toString()}/${ipv6Prefix}`
}

function forwardedAddress(
	address: ipaddr.IPv4 | ipaddr.IPv6,
	forwardedFor: string,
	trustedProxyCidrs: ReadonlyArray<string>,
): ipaddr.IPv4 | ipaddr.IPv6 | null {
	const chain = forwardedFor.split(",").map(parseAddress)
	for (let index = chain.length - 1; index >= 0; index -= 1) {
		if (!trusted(address, trustedProxyCidrs)) break
		const next = chain[index]
		if (!next) return null
		address = next
	}
	return address
}

export function resolveClientNetwork(
	peerAddress: string | undefined,
	forwardedFor: string | undefined,
	trustedProxyCidrs: ReadonlyArray<string>,
	ipv6Prefix: number,
): string | null {
	if (!peerAddress) return null
	try {
		let address = parseAddress(peerAddress)
		if (forwardedFor && trusted(address, trustedProxyCidrs)) {
			const forwarded = forwardedAddress(address, forwardedFor, trustedProxyCidrs)
			if (!forwarded) return null
			address = forwarded
		}
		return network(address, ipv6Prefix)
	} catch {
		return null
	}
}

export function hashClientNetwork(normalizedNetwork: string, appSecret: string): string {
	const key = createHmac("sha256", Buffer.from(appSecret, "base64url")).update("talqo:chat-network:v1").digest()
	return createHmac("sha256", key).update(normalizedNetwork).digest("base64url")
}
