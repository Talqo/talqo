import { env } from "@/config/env.ts"
import { SQL } from "bun"
import { drizzle } from "drizzle-orm/bun-sql"

export const sql = new SQL(env.DATABASE_URL)
export const db = drizzle({ client: sql })
