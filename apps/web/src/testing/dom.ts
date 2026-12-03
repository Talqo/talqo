import { act, settle } from "./component-harness"

export function findButton(label: string, scope: ParentNode = document): HTMLButtonElement {
	const found = [...scope.querySelectorAll("button")].find(
		(candidate) => candidate.textContent?.trim() === label || candidate.getAttribute("aria-label") === label,
	)
	if (!found) throw new Error(`button ${label} not rendered`)
	return found
}

export function findElement<T extends Element>(selector: string, scope: ParentNode = document): T {
	const element = scope.querySelector<T>(selector)
	if (!element) throw new Error(`${selector} not rendered`)
	return element
}

export function findCombobox(label: string, scope: ParentNode = document): HTMLElement {
	const element = scope.querySelector<HTMLElement>(`[role=combobox][aria-label="${label}"]`)
	if (!element) throw new Error(`${label} combobox not rendered`)
	return element
}

export async function click(target: HTMLElement): Promise<void> {
	await act(async () => target.click())
	await settle()
	await settle()
}

export async function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
	const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
	await act(async () => {
		Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(input, value)
		input.dispatchEvent(new Event("input", { bubbles: true }))
	})
}
