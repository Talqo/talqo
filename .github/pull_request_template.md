<!-- Bullets, not paragraphs. Only what the diff doesn't say. Delete empty sections. -->

## What

<!-- One bullet per change. Large PRs: where to start. -->

## Why

<!-- Problem, who it affects, why now. -->

## How to test

<!-- Steps for a human reviewer to repeat, zero effort: you provide fixtures/accounts; walk the changes, expected result. No CI commands. -->

## Demo

<!-- Any UI change requires both labeled before and after screenshots for static changes, or a video of the "How to test" flow (visible actions, readable pacing) for interactive or advanced features. Delete if no UI change. -->

## Risks

<!-- What could break. Delete if none. -->

## Checklist

- [ ] PR title, What, and Why are descriptive. <!-- following <type>(<scope>): <summary> where <scope> is optional -->
- [ ] Max one DB migration per PR.
- [ ] Docs updated.
- [ ] Tests included. <!-- bug reproduction, feature verification, critical E2E user path captured (if relevant) -->
- [ ] Ran the E2E tests at least once.
- [ ] Architecture-affecting changes follow the [architecture guide](../docs/architecture.md).
- [ ] **I have seen this code, I have run this code, and I take responsibility for this code.**
