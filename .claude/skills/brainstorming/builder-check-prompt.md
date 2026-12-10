# Builder check

Give a fresh reviewer this prompt once a full written design exists. Fill in the domain and the document path.

```text
You are a builder familiar with [DOMAIN]. Read the design at [DOCUMENT_PATH]
and assess whether you could implement it without another clarification or
approval round.

Report only known blockers and unresolved questions that could prevent or
materially change the build. Check access, configuration, paid-call authorization,
dependencies, feasibility, and user decisions. Explain what needs resolution
and why, most consequential first.

Skip wording and routine implementation choices. Do not skip blockers assigned
to the builder or deferred to later steps. If a necessary check cannot be
completed, require an explicit user decision and a stated condition.
Do not demand a coding plan or try to predict every discovery.
Keep the review read-only.

If no known blockers or consequential questions remain, say "Nothing important left."
```
