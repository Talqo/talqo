import { type APIRequestContext, expect } from "@playwright/test"

import { ADMIN } from "./log-in"

export async function createInvitedMember(
	request: APIRequestContext,
	account: { username: string; password: string },
): Promise<void> {
	await expect(await request.post("/api/auth/login", { data: ADMIN })).toBeOK()
	const invitation = await request.post("/api/invitations")
	await expect(invitation).toBeOK()
	const body: unknown = await invitation.json()
	if (body === null || typeof body !== "object" || !("token" in body) || typeof body.token !== "string") {
		throw new Error("Invitation response is missing its token")
	}
	await expect(await request.post("/api/invitations/redeem", { data: { ...account, token: body.token } })).toBeOK()
}

export async function findInvitedUser(
	request: APIRequestContext,
	username: string,
): Promise<{ id: string; username: string } | undefined> {
	await expect(await request.post("/api/auth/login", { data: ADMIN })).toBeOK()
	const response = await request.get("/api/users")
	await expect(response).toBeOK()
	const { users } = (await response.json()) as { users: Array<{ id: string; username: string }> }
	return users.find((user) => user.username === username)
}
