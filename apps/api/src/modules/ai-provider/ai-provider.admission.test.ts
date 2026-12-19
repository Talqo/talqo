import { describe, expect, it } from "bun:test"

import { createAdmission } from "./ai-provider.admission.ts"

describe("connection admission", () => {
	it("ignores repeated release and aborts of admitted waiters without losing queued work", async () => {
		const admission = createAdmission()
		admission.update("one", 1)
		const signal = AbortSignal.timeout(2000)
		const first = await admission.acquire("one", signal)
		const controller = new AbortController()
		const second = admission.acquire("one", controller.signal)
		first()
		const releaseSecond = await second
		let admitted = false
		const third = admission.acquire("one", signal).then((release) => {
			admitted = true
			return release
		})
		first()
		controller.abort()
		await Promise.resolve()
		expect(admitted).toBe(false)
		releaseSecond()
		const releaseThird = await third
		releaseThird()
	})
	it("removes retired pools when their last active provider call ends", async () => {
		const admission = createAdmission()
		admission.update("one", 1)
		const signal = AbortSignal.timeout(2000)
		const release = await admission.acquire("one", signal)
		admission.prune(new Set())
		release()
		await expect(admission.acquire("one", signal)).rejects.toThrow("not configured")
	})
	it("does not enqueue work that is already cancelled", async () => {
		const admission = createAdmission()
		admission.update("one", 1)
		const controller = new AbortController()
		controller.abort()
		await expect(admission.acquire("one", controller.signal)).rejects.toThrow()
		const release = await admission.acquire("one", AbortSignal.timeout(2000))
		release()
	})
	it("retains a removed connection during active operations but discards its idle pool afterward", async () => {
		const admission = createAdmission()
		admission.update("one", 1)
		const finish = admission.retain("one")
		const signal = new AbortController().signal
		admission.prune(new Set())
		const release = await admission.acquire("one", signal)
		release()
		const subsequent = await admission.acquire("one", signal)
		subsequent()
		finish()
		await expect(admission.acquire("one", signal)).rejects.toThrow("not configured")
	})
	it("shares capacity and admits interactive requests before FIFO background work", async () => {
		const admission = createAdmission()
		admission.update("one", 1)
		admission.update("two", 1)
		const signal = new AbortController().signal
		const release = await admission.acquire("one", signal)
		const order: Array<string> = []
		const background = (async () => {
			const releaseBackground = await admission.acquire("one", signal, true)
			order.push("background")
			releaseBackground()
		})()
		const interactive = (async () => {
			const releaseInteractive = await admission.acquire("one", signal)
			order.push("interactive")
			releaseInteractive()
		})()
		const independent = await admission.acquire("two", signal)
		expect(order).toEqual([])
		independent()
		release()
		await Promise.all([background, interactive])
		expect(order).toEqual(["interactive", "background"])
	})

	it("removes thousands of cancelled waiters without disturbing FIFO or contacting cancelled work", async () => {
		const admission = createAdmission()
		admission.update("one", 1)
		const release = await admission.acquire("one", new AbortController().signal)
		const controllers = Array.from({ length: 3000 }, () => new AbortController())
		const order: Array<number> = []
		const rejected: Array<number> = []
		const pending = controllers.map(async (controller, index) => {
			try {
				const releaseWaiter = await admission.acquire("one", controller.signal, true)
				order.push(index)
				releaseWaiter()
			} catch {
				rejected.push(index)
			}
		})
		for (let index = 0; index < controllers.length; index += 2) controllers[index]?.abort()
		release()
		await Promise.all(pending)
		expect(order).toEqual(Array.from({ length: 1500 }, (_, index) => index * 2 + 1))
		expect(rejected).toEqual(Array.from({ length: 1500 }, (_, index) => index * 2))
		expect(rejected.every((index) => controllers[index]?.signal.aborted)).toBe(true)
	})

	it("updates an existing pool without aborting active work and treats zero as unlimited", async () => {
		const admission = createAdmission()
		admission.update("one", 2)
		const signal = new AbortController().signal
		const first = await admission.acquire("one", signal)
		const second = await admission.acquire("one", signal)
		admission.update("one", 1)
		let admitted = false
		const third = admission.acquire("one", signal).then((done) => {
			admitted = true
			return done
		})
		first()
		await Promise.resolve()
		expect(admitted).toBe(false)
		admission.update("one", 0)
		const release = await third
		expect(admitted).toBe(true)
		second()
		release()
	})
})
