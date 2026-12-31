type RegisterTool = (tool: {
	name: string
	description: string
	inputSchema: Record<string, unknown>
	execute(input: Record<string, unknown>): Promise<string>
}) => Promise<unknown>

export function registerFindProductTool(): void {
	const context = (document as { modelContext?: unknown }).modelContext
	if (
		typeof context !== "object" ||
		context === null ||
		!("registerTool" in context) ||
		typeof context.registerTool !== "function"
	)
		return
	const registerTool = (context as { registerTool: RegisterTool }).registerTool
	void Promise.resolve()
		.then(() =>
			registerTool.call(context, {
				name: "find_product",
				description: "Find a product in the demo shop catalog by name",
				inputSchema: {
					type: "object",
					properties: { query: { type: "string", description: "Product name to search for" } },
					required: ["query"],
					additionalProperties: false,
				},
				execute: async (input) => {
					const query = typeof input.query === "string" ? input.query : ""
					const products = [...document.querySelectorAll<HTMLElement>("#shop-page article[data-product]")]
						.filter((article) => article.dataset.product?.includes(query.toLowerCase()))
						.map((article) => ({
							name: article.querySelector("h2")?.textContent ?? "",
							available: !article.querySelector("button:disabled"),
						}))
					return JSON.stringify({ query, products })
				},
			}),
		)
		.catch(() => undefined)
}
