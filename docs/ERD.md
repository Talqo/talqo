# Conceptual Entity Relationship Diagram

This diagram models the desired entities and relationships. Implementation schemas remain authoritative for columns and types.

```mermaid
erDiagram
    USER
    SESSION
    ROLE
    ROLE_PERMISSION
    ROLE_AGENT_PERMISSION
    USER_ROLE
    INVITATION
    INVITATION_ROLE
    PERMISSION_GRANT
    AUDIT_LOG

    AGENT
    EMBED
    BLACKLIST_WORD

    MCP_SERVER
    AI_PROVIDER_CONNECTION
    AI_PROVIDER_SELECTION

    CONVERSATION
    GENERATION_ATTEMPT
    MESSAGE
    CONVERSATION_DAILY_COUNTER
    ANALYSIS_REPORT
    ANALYSIS_SOURCE
    ANALYSIS_REPORT_ITEM
    ANALYSIS_USAGE_RECORD

    AGENT_FILE
    AGENT_FILE_CHUNK
    USAGE_RECORD

    USER ||--o{ SESSION : authenticates
    USER ||--o{ USER_ROLE : has
    ROLE ||--o{ USER_ROLE : "assigned through"
    ROLE ||--o{ ROLE_PERMISSION : includes
    ROLE ||--o{ ROLE_AGENT_PERMISSION : grants
    AGENT ||--o{ ROLE_AGENT_PERMISSION : restricts
    USER ||--o{ INVITATION : sends
    INVITATION ||--o{ INVITATION_ROLE : includes
    ROLE ||--o{ INVITATION_ROLE : "selected through"
    USER ||--o{ PERMISSION_GRANT : holds
    USER |o--o{ PERMISSION_GRANT : "grants (granted_by)"
    USER ||--o{ AUDIT_LOG : performs

    AGENT ||--o{ EMBED : serves
    AGENT ||--o{ BLACKLIST_WORD : defines
    AGENT ||--o{ MCP_SERVER : configures
    AI_PROVIDER_CONNECTION ||--o{ AI_PROVIDER_SELECTION : "selected through"
    AGENT ||--o{ AGENT_FILE : owns
    AGENT_FILE ||--o{ AGENT_FILE_CHUNK : contains

    AGENT ||--o{ CONVERSATION : receives
    AGENT ||--o{ CONVERSATION_DAILY_COUNTER : limits
    EMBED o|--o{ CONVERSATION : originated
    CONVERSATION ||--o{ GENERATION_ATTEMPT : accepts
    CONVERSATION ||--o{ MESSAGE : includes
    GENERATION_ATTEMPT ||--|{ MESSAGE : produces
    GENERATION_ATTEMPT ||--o| USAGE_RECORD : records
    AGENT ||--o{ USAGE_RECORD : attributes
    CONVERSATION ||--o{ USAGE_RECORD : attributes
    AGENT ||--o{ ANALYSIS_REPORT : owns
    USER o|--o{ ANALYSIS_REPORT : creates
    ANALYSIS_REPORT ||--o{ ANALYSIS_SOURCE : snapshots
    CONVERSATION ||--o{ ANALYSIS_SOURCE : supplies
    ANALYSIS_REPORT ||--o{ ANALYSIS_REPORT_ITEM : contains
    ANALYSIS_REPORT ||--o{ ANALYSIS_USAGE_RECORD : records
    AGENT ||--o{ ANALYSIS_USAGE_RECORD : attributes
```
