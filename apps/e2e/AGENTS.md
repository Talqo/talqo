# End-To-End Tests

- One database per worker (worker-scoped `applicationServer`); the test-scoped `application` fixture restores a seeded snapshot and restarts the API before each test, so AI configuration and credential rate-limit budgets must not leak between tests.
- Never change seeded accounts. Create disposable accounts for tests that change passwords or roles.
- Use `adminPage` for ordinary admin journeys and `widgetChat` for an initialized chat. Keep login, account switching, script startup, and storage-failure setup explicit in the tests that exercise them.
- The shared `page` fixture navigates at `commit` and tolerates Firefox's aborted-navigation reports. Assert the landed URL or content after every goto; do not wait for document `load`.
- Resolve expected UI labels through `tests/i18n.ts` (`web`/`widget`); do not hardcode translated copy. The `language` fixture pins the dashboard to English.
- Root `bun run e2e` builds prerequisites. Direct runs from this app require current SDK, widget, and web builds; the custom UI fixture uses the built SDK.
