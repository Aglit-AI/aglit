# Agent example phrases

Chat composer hints use the selected agent’s explicitly configured `examplePhrases` in order. Legacy phrase tags have no presentation or selection effect. The first loaded configuration is authoritative; an explicit empty list does not inherit hints from another source. Opening a chat does not detect installed CLIs to manufacture examples.

The root agent ships with an empty example list. Root hydration no longer copies default tags or injects random local-development requests. Other agents retain their configured phrases. Existing stored root configurations may still contain old phrases: clear only that agent’s `examplePhrases` through the supported configuration workflow when migration is authorized. No live data is changed by this source update.

`p1_agent` testing combines explicit test prompts with every configured example phrase, without tag selection. The obsolete `filterTags` input is removed from both canonical test schema definitions; generated tool validation rejects it as an unknown property. Set `maxPrompts` to control execution count. Empty example lists require explicit test prompts.
