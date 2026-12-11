# Conceptual entity relationship diagram

This diagram shows business concepts and relationships, not database tables. Join tables and processing/storage details are omitted; implementation schemas define the physical model.

```mermaid
erDiagram
    USER
    SESSION
    ROLE
    PERMISSION
    INVITATION
    AUDIT_LOG

    AGENT
    EMBED
    BLACKLIST_WORD

    MCP_SERVER
    AI_CONFIGURATION
    AI_PROVIDER_CONNECTION

    CONVERSATION
    MESSAGE
    ANALYSIS_REPORT
    ANALYSIS_REPORT_ITEM

    AGENT_FILE
    USAGE_RECORD

    USER ||--o{ SESSION : authenticates
    USER }o--o{ ROLE : holds
    ROLE }o--o{ PERMISSION : grants
    ROLE }o--o{ AGENT : "has scoped permissions for"
    USER ||--o{ INVITATION : sends
    INVITATION }o--o{ ROLE : offers
    USER }o--o{ PERMISSION : "granted directly"
    USER ||--o{ AUDIT_LOG : performs

    AGENT ||--o{ EMBED : serves
    AGENT ||--o{ BLACKLIST_WORD : defines
    AGENT ||--o{ MCP_SERVER : configures
    AGENT }o--|| AI_CONFIGURATION : uses
    AI_CONFIGURATION o|--o{ AI_PROVIDER_CONNECTION : "selects models from"
    AGENT ||--o{ AGENT_FILE : owns

    AGENT ||--o{ CONVERSATION : receives
    EMBED o|--o{ CONVERSATION : originated
    CONVERSATION ||--o{ MESSAGE : includes
    AGENT o|--o{ USAGE_RECORD : attributes
    CONVERSATION o|--o{ USAGE_RECORD : attributes
    AGENT ||--o{ ANALYSIS_REPORT : owns
    USER o|--o{ ANALYSIS_REPORT : creates
    ANALYSIS_REPORT }o--o{ CONVERSATION : analyzes
    ANALYSIS_REPORT ||--o{ ANALYSIS_REPORT_ITEM : contains
    ANALYSIS_REPORT_ITEM }o--|{ CONVERSATION : cites
    ANALYSIS_REPORT o|--o{ USAGE_RECORD : attributes
```
