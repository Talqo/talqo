import { DEFAULT_CONCURRENCY_LIMIT } from "./ai-provider.registry.ts"

type Priority = "interactive" | "background"
type Waiter = {
	previous?: Waiter
	next?: Waiter
	abort: () => void
	admit: () => void
}
type Queue = { first?: Waiter; last?: Waiter }

function remove(queue: Queue, waiter: Waiter) {
	if (waiter.previous) waiter.previous.next = waiter.next
	else queue.first = waiter.next
	if (waiter.next) waiter.next.previous = waiter.previous
	else queue.last = waiter.previous
	waiter.previous = undefined
	waiter.next = undefined
}

class ConnectionAdmission {
	private active = 0
	private operations = 0
	retired = false
	private limit = DEFAULT_CONCURRENCY_LIMIT
	private queues: Record<Priority, Queue> = { interactive: {}, background: {} }

	constructor(private onIdle: () => void) {}

	retain() {
		this.operations++
		return () => {
			this.operations--
			if (this.idle) this.onIdle()
		}
	}

	setLimit(limit: number) {
		this.limit = limit
		this.drain()
	}

	acquire(signal: AbortSignal, priority: Priority): Promise<() => void> {
		signal.throwIfAborted()
		return new Promise((resolve, reject) => {
			const queue = this.queues[priority]
			const waiter: Waiter = {
				abort: () => {
					remove(queue, waiter)
					signal.removeEventListener("abort", waiter.abort)
					reject(signal.reason)
				},
				admit: () => {
					signal.removeEventListener("abort", waiter.abort)
					this.active++
					let released = false
					resolve(() => {
						if (released) return
						released = true
						this.active--
						this.drain()
						if (this.idle) this.onIdle()
					})
				},
				previous: queue.last,
			}
			if (queue.last) queue.last.next = waiter
			else queue.first = waiter
			queue.last = waiter
			signal.addEventListener("abort", waiter.abort, { once: true })
			this.drain()
		})
	}

	get idle() {
		return this.operations === 0 && this.active === 0 && !this.queues.interactive.first && !this.queues.background.first
	}

	private drain() {
		while (this.limit === 0 || this.active < this.limit) {
			const queue = this.queues.interactive.first ? this.queues.interactive : this.queues.background
			const waiter = queue.first
			if (!waiter) return
			remove(queue, waiter)
			waiter.admit()
		}
	}
}

export function createAdmission() {
	const connections = new Map<string, ConnectionAdmission>()
	return {
		update(id: string, limit: number) {
			let connection = connections.get(id)
			if (!connection) {
				connection = new ConnectionAdmission(() => {
					const current = connections.get(id)
					if (current?.retired && current.idle) connections.delete(id)
				})
				connections.set(id, connection)
			}
			connection.setLimit(limit)
		},
		retain(id: string) {
			const connection = connections.get(id)
			if (!connection) throw new Error("Connection admission is not configured")
			return connection.retain()
		},
		async acquire(id: string, signal: AbortSignal, background = false) {
			const connection = connections.get(id)
			if (!connection) throw new Error("Connection admission is not configured")
			return connection.acquire(signal, background ? "background" : "interactive")
		},
		prune(configured: Set<string>) {
			for (const [id, connection] of connections) {
				connection.retired = !configured.has(id)
				if (connection.retired && connection.idle) connections.delete(id)
			}
		},
	}
}
