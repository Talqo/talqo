# Builder check

Give a fresh reviewer this prompt once a full written design exists. Fill in the domain and the document path.

```text
You are a builder familiar with [DOMAIN]. Read the design at [DOCUMENT_PATH]
and assess whether you could plan the work without asking its author for context.

Return only the questions you would need answered because a wrong assumption
would materially change the plan. For each, explain what the answer would change.
Put the most consequential question first.

Skip wording, reversible implementation choices, and decisions the design
explicitly leaves to the builder. Keep the review read-only.

If you can plan the work as written, say "Nothing important left."
```
