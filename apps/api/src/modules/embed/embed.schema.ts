import { agent } from "@/modules/agent/agent.schema.ts"
import { boolean, index, integer, pgEnum, pgTable, text, timestamp } from "drizzle-orm/pg-core"

export const embedPositionEnum = pgEnum("embed_position", ["bottom-right", "bottom-left"])
export const embedLauncherSizeEnum = pgEnum("embed_launcher_size", ["small", "medium", "large"])
export const embedThemeEnum = pgEnum("embed_theme", ["system", "light", "dark"])

/**
 * One column per setting rather than a jsonb blob: the set is closed (SRS 3.2.5), enums
 * plus NOT NULL make an invalid row unrepresentable, and changes show in the migration.
 * Light and dark are each a full five-color scheme; neither is ever derived from the other.
 */
export const embed = pgTable(
	"embed",
	{
		id: text("id").primaryKey(),
		// Restrict, not cascade: deleting the agent would break every embed already pasted.
		agentId: text("agent_id")
			.notNull()
			.references(() => agent.id, { onDelete: "restrict" }),
		name: text("name").notNull(),
		// A public identifier printed into every host page, not a bearer credential, so it is
		// stored in the clear: hashing adds nothing and loses the snippet after creation.
		embedToken: text("embed_token").notNull().unique(),
		accessVersion: integer("access_version").notNull().default(1),
		isDisabled: boolean("is_disabled").notNull().default(false),
		lightPrimaryColor: text("light_primary_color").notNull(),
		lightTextOnPrimaryColor: text("light_text_on_primary_color").notNull(),
		lightBackgroundColor: text("light_background_color").notNull(),
		lightSurfaceColor: text("light_surface_color").notNull(),
		lightTextColor: text("light_text_color").notNull(),
		darkPrimaryColor: text("dark_primary_color").notNull(),
		darkTextOnPrimaryColor: text("dark_text_on_primary_color").notNull(),
		darkBackgroundColor: text("dark_background_color").notNull(),
		darkSurfaceColor: text("dark_surface_color").notNull(),
		darkTextColor: text("dark_text_color").notNull(),
		position: embedPositionEnum("position").notNull().default("bottom-right"),
		launcherSize: embedLauncherSizeEnum("launcher_size").notNull().default("medium"),
		theme: embedThemeEnum("theme").notNull().default("system"),
		themeToggleEnabled: boolean("theme_toggle_enabled").notNull().default(false),
		// text, not an enum: `@talqo/shared` owns the set, and an enum costs a migration per language.
		language: text("language").notNull().default("en"),
		// Inline markup, at most 64 KB: it ships in the public config, so the launcher paints it without another request.
		iconSvg: text("icon_svg"),
		createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
	},
	(table) => [index("embed_agent_id_idx").on(table.agentId)],
)
