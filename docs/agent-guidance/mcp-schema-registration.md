# MCP input discovery and validation

The local stdio catalog builds permitted first-party action contracts with
`exactActionSchema`; SSE decorates the generated catalog with
`addFrameworkParamsToSchema`. Exact action branches retain their required fields,
nested alternatives, and rejection of unknown fields.

Multi-action object unions also expose their field definitions in root
`properties`. Some MCP clients discover callable parameters from that root;
a schema containing only `type: object` and `oneOf` can reach the provider yet
appear to the agent as `args: unknown`. Root properties are a discovery projection:
common fields are required, differing definitions use `anyOf`, and the original
action alternatives still enforce the complete contract. Never replace exact
branches with a permissive flattened object or accept guessed parameter aliases.

Invalid first-party inputs return JSON-RPC `-32602` before approval or execution.
The message identifies field issues and directs callers to
`p1_system action=view_action_input_schema`. Error data retains the issues and
unknown fields, adds required/allowed fields for a known action, and includes
`schemaLookup` with a valid discovery call. Recovery guidance never copies caller
values. Missing or unrecognized actions use tool-level discovery.

```mermaid
sequenceDiagram
    participant Agent
    participant MCP
    participant Runtime
    MCP->>Agent: Exact action union plus root field definitions
    Agent->>Runtime: Tool call
    Runtime->>Runtime: Validate generated action schema
    alt Invalid input
        Runtime-->>Agent: Field issues and schemaLookup guidance
        Agent->>Runtime: Inspect the action schema
        Runtime-->>Agent: Exact callable contract
    else Valid input
        Runtime->>Runtime: Continue authorization, approval and execution
    end
```

Regression checks exercise system reply discovery, valid recovery calls, missing
required fields, cross-action fields, and unchanged source contracts. Provider
declaration rendering is external to this helper: fresh-provider verification
after an authorized runtime update is needed to confirm how a specific client
renders the improved catalog.
