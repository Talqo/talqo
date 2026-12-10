---
name: brainstorming
description: Use for uncertain features, consequential design decisions, or new projects. Resolve intent, compare approaches, and get approval on a short design for a small change or a builder-reviewed design for a project.
---

# Brainstorming

Find out what the user wants and why before choosing how to build it. For nontrivial design work, read the files, specs, plans, prior decisions, and relevant code before asking questions.

## Start the conversation

- For a detailed request, briefly reflect the goal, who it is for, and what the existing project tells you about the change. Surface any conflict or constraint that could change the request. Invite corrections.
- If the reason is missing, ask why first. Use one open question in the user's terms, without offering example answers.
- Once you know why, ask only about an unresolved decision whose answer changes what gets built or resolves a blocker. Ask one question at a time. When the choices are known, describe them in concrete terms, explain the tradeoffs, and recommend one.
- When a small change has a clear goal and one sensible approach, present the short design in the first substantive message and ask for approval. Approval covers the approach and the design shown.
- If the user asked to brainstorm, continue the discussion. If brainstorming was inferred, let them opt out.

## Develop the design

- Ask about concrete scenarios, including what success looks like and what would make the result unacceptable even if it worked technically. Look further into the project whenever evidence could resolve a question, and report findings that affect the design.
- Decide routine process details yourself, including where to write the design and how to present it. When the user delegates technical decisions, choose defaults that fit the project and identify them as your proposals.
- Play back the design in parts as they become clear. State the agreed intent and behavior, label choices you filled in, and invite corrections before moving to the next part.
- Put a text sketch next to a decision about a screen, layout, or flow when it helps. If the user needs to choose by comparing visuals, offer a preview when that choice comes up. If they accept, use the environment's preview tools for mockups, diagrams, or disposable prototypes. Keep requirements and tradeoffs in the conversation.
- Offer a focused, disposable spike when it would answer a feasibility question. Get approval for the probe, report what it taught you, and return to design. Treat keeping the spike as a new implementation decision.

Once the intent is clear, lay out the plausible approaches in their own message before documenting the design. Explain how each would actually work in the project, what it trades off, and which you recommend. Look for existing capabilities and patterns you can reuse. Ask for a choice when it belongs to the user. When they have delegated the choice, state your decision. If only one approach is viable, explain why. The first-message short design can cover both the choice and design when nothing material is open.

## Write the design

After settling the approach, say whether the work calls for a short design or a full design. Let the user correct the scope. Revisit it if new complexity appears. Split independent projects and agree on their order before designing them individually.

Record the intent, goals, exclusions, outcomes to avoid, constraints, approaches and tradeoffs, the chosen approach, agreed behavior, and decisions left to the builder.

- For a small change, cover the relevant points briefly and take the short design straight to the user. The approved conversation is sufficient unless the user or project requires a spec file.
- For a new project or a substantial architectural change, write a full design that someone familiar with the domain can work from. Include acceptance criteria, affected interfaces, data flow, compatibility, failure behavior, and verification where relevant. Follow the project’s architecture guide and keep module ownership and consumer contracts explicit where applicable.

Before either design is ready, resolve known blockers and decisions that would require further clarification or approval. Check access, configuration, paid-call authorization, dependencies, and feasibility. Use research or an approved spike where feasible.

If a necessary check cannot be completed, name the blocker, ask the user how to handle it, and record their decision and any remaining condition. Do not hide blockers in later steps or call a conditional design ready without qualification. Leave routine implementation choices to the builder. Do not require a coding plan or try to predict every discovery.

When creating a spec file, follow the user's or project's convention. The default in a software repository is `docs/specs/YYYY-MM-DD-<topic>-design.md`. Commit only with authorization.

## Builder check for a full design

Use [the builder check prompt](builder-check-prompt.md) before sharing a full written design for approval. When delegation is available and authorized, tell the user that an independent reviewer may surface one round of questions. Give a fresh reviewer the domain and document path and wait for the review. Otherwise, check the draft from the same perspective yourself.

Process the returned questions in this order:

1. If the conversation or project already answers a question, put the answer in the design.
2. Resolve blockers as above. Settle design questions you can answer and record your decisions.
3. Ask the user any remaining questions that change the build or resolve a blocker, in one message, most important first.

Update the design from the answers. Share the document with a short list of the decisions you made so the user can review those points. Ask them to approve the written design.
