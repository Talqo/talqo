import { customType } from "drizzle-orm/pg-core"

export const embeddingVector = customType<{ data: string }>({ dataType: () => "vector" })
