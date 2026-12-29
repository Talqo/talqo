import { env } from "@/config/env.ts"
import { SQL } from "bun"
import { drizzle } from "drizzle-orm/bun-sql"

// Drizzle stringifies JSON parameters itself; prepared type inference would encode that text again as a JSON string.
export const sql = new SQL(env.DATABASE_URL, { prepare: false })
export const db = drizzle({ client: sql })
