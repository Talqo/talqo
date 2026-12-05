---
name: writing-tests
description: "Use whenever tests are involved: deciding what to test, choosing a layer, writing or reviewing tests, and debugging test doubles."
---

# Writing tests

Prefer fewer tests that catch important defects.

## Required reading

Read the matching reference before acting, not after:

- Read [testing strategy](references/testing-strategy.md) before deciding whether to test or what to test.
- Read [writing good tests](references/writing-good-tests.md) before writing or changing any test.
- Read [browser testing](references/browser-testing.md) before writing or changing a browser E2E test.

## Choose scope

- Name the observable contract, realistic defect, existing coverage, and distinct protection before adding a test. Reuse adequate coverage.
- Use the smallest scope that exposes the defect without mocking away the behavior under test. Unit tests protect logic, integration tests protect boundaries, and E2E tests protect critical user journeys.
- Select success, boundary, misuse, and environmental-failure cases by risk. Add broader coverage only for distinct integration or browser risks.

## Essential rules

- Assert observable outcomes, not private structure, mock existence, or incidental copy. Text assertions should protect required content, dynamic data, validation feedback, or accessible names.
- Derive expectations from requirements or independently checked examples, never production output or helpers.
- Keep tested logic and integrations real. Control external, slow, or nondeterministic dependencies at their boundaries. Assert mock arguments, counts, or ordering only for meaningful interaction contracts.
- Use small valid fixtures, isolated state, deterministic failure controls, and meaningful assertions. Browser tests use role/label locators and condition-based waits.
- Reuse established tools and helpers. Avoid speculative test infrastructure and duplicate scenarios across layers.
- Stop when the changed contract and important failure modes are protected. Remove redundancy introduced by the current work.

## Reproduction and test effectiveness

- Add feasible bug regression coverage, including in previously untested code. Run it against defective behavior and the fix when feasible, using an isolated checkout if implementation already exists.
- Confirm why the test fails. A setup error or unrelated assertion does not demonstrate that it catches the defect. If the test already passes on the unfixed version, check the trigger and assertion before claiming coverage.
- When starting with a failing test, make the smallest complete change that satisfies the contract. Rerun the focused test, then refactor with it passing. Keep existing implementation work and use a baseline revision or controlled fault to check a test written afterward.
- Report unavailable failure evidence. Do not claim an unobserved reproduction or demonstrated regression protection.

## Verify and report

Run focused checks, then broaden according to risk. Investigate unexpected failures and warnings without hiding pre-existing issues. Report checks actually run, results, and material verification gaps; do not claim an unobserved reproduction.
