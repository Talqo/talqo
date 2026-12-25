# Module Architecture

Talqo is a modular monolith: one API process (`apps/api`), one PostgreSQL database. Business capabilities live in modules under `apps/api/src/modules/<module>`, each owning its own tables and exposing behavior through a service. Structural rules belong in [the architecture guide](../architecture.md); this document maps the implemented modules.

Solid arrows show runtime service dependencies from services and workers. Dashed arrows show additional route-level service dependencies. Type-only imports, permission metadata, schema foreign keys, seeds, and tests are omitted.

## Module Dependency Graph

```mermaid
graph TD
    subgraph "Identity & Access"
        identity[identity]
        roles[roles]
    end

    subgraph "Configuration"
        agent[agent]
        knowledge_base[knowledge-base]
        embed[embed]
        ai_provider["ai-provider"]
        mcp[mcp]
    end

    subgraph "Runtime"
        conversation[conversation]
        analysis[analysis]
    end

    subgraph "Observability"
        usage[usage]
        stats[stats]
    end

    roles --> identity

    agent --> roles
    agent --> knowledge_base
    embed --> roles
    embed --> agent
    embed --> ai_provider
    knowledge_base --> ai_provider

    conversation --> embed
    conversation --> agent
    conversation --> ai_provider
    conversation --> mcp
    conversation --> usage
    conversation --> roles
    conversation --> knowledge_base

    analysis --> roles
    analysis --> conversation
    analysis --> ai_provider

    ai_provider --> usage

    stats --> conversation
    stats --> usage
    stats --> agent
    stats --> roles

    identity -.-> roles
    roles -.-> agent
    knowledge_base -.-> agent
```

`conversation` orchestrates chat replies. `analysis` orchestrates saved reports using conversation snapshots and provider operations. `knowledge-base` owns file and website source lifecycle, ingestion, retrieval, and calling the configured embedding provider. `ai-provider` captures consumption at the provider boundary through `usage`, which owns the unified ledger. `stats` owns no tables and composes operator statistics from other services.

## Modules

| Module | Owns (tables) | Responsibility |
|---|---|---|
| `identity` | `USER`, `SESSION` | Who a person is: login credentials and active sessions. No knowledge of roles. |
| `roles` | `ROLE`, `ROLE_PERMISSION`, `ROLE_AGENT_PERMISSION`, `USER_ROLE`, `INVITATION`, `INVITATION_ROLE`, `PERMISSION_GRANT` | Roles and their assignments, the single admin grant, and the invite flow — owns "who can do what." |
| `agent` | `AGENT`, `BLACKLIST_WORD` | Deployment-owned agent branding, persona, and content policy. |
| `embed` | `EMBED` | Embeddable surfaces: appearance, public embed token, and the agent each one serves. One agent serves many embeds. |
| `ai-provider` | `ai_provider_connections`, `ai_provider_settings`, `ai_provider_selections` | Deployment-wide provider connections, model selection, inference execution, admission, and automatic request-level usage capture. |
| `mcp` | `MCP_SERVER` | Per-agent tool-server integrations over Streamable HTTP or stdio, with encrypted credentials and tool resolution during chat. One agent serves many connections. |
| `knowledge-base` | `agent_file`, `agent_file_chunk`; original uploads on disk | Agent file and website source lifecycle, bounded public crawling, durable serial ingestion, Docling conversion/chunking for files and fetched HTML, per-agent pgvector storage, and chat retrieval. |
| `conversation` | `CONVERSATION`, `GENERATION_ATTEMPT`, `MESSAGE`, `CONVERSATION_DAILY_COUNTER` | Chat runtime; orchestrates a reply using agent config, knowledge retrieval, and the AI provider. Serves operators read-only transcripts by an operator-facing ID, never the visitor credential. |
| `analysis` | `analysis_report`, `analysis_submission`, `analysis_source`, `analysis_source_message`, `analysis_extraction`, `analysis_source_extraction`, `analysis_extracted_item`, `analysis_observation_need`, `analysis_extracted_evidence`, `analysis_embedding`, `analysis_item_embedding`, `analysis_report_item`, `analysis_report_item_source` | Saved reports, transcript snapshots, extraction and embedding reuse, findings, evidence, and durable report processing. |
| `usage` | `USAGE_RECORD` | Unified provider-request token ledger and agent-scoped aggregation for chat, analysis, knowledge-base work, and configuration tests. Configuration tests have no agent and stay outside agent-scoped statistics. Chat-limit enforcement remains in `conversation`. |
| `stats` | No tables. Reads from `conversation`, `usage`, `agent` | Operator statistics at `GET /api/stats`. |

This table maps implemented persistence ownership. The [conceptual ERD](../ERD.md) describes business entities rather than physical tables and also includes desired concepts that have no implemented module.
