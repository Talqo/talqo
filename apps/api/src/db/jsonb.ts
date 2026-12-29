import { customType } from "drizzle-orm/pg-core"

// Drizzle 0.45 stringifies JSON before Bun encodes it again: drizzle-team/drizzle-orm#6600.
export const jsonb = customType<{ data: unknown }>({
	dataType: () => "jsonb",
	toDriver: (value) => Bun.sql.json(value),
})
