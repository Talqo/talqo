# End-To-End Tests

- Each test owns its API and database. AI configuration and credential rate-limit budgets must not leak between tests.
- Never change seeded accounts. Create disposable accounts for tests that change passwords or roles.
- Resolve expected UI labels through `tests/i18n.ts` (`web`/`widget`); do not hardcode translated copy. The `language` fixture pins the dashboard to English.
- Root `bun run e2e` builds prerequisites. Direct runs from this app require current SDK, widget, and web builds; the custom UI fixture uses the built SDK.
