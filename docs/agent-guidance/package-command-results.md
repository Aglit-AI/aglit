# Package command results

Package CD advances a stage when its configured package command exits zero.
A started command that fails stops its build as `build-failed`, or its deploy or
workflow as `attention` (shown as Blocked). The same rule applies to every
package and stage, including verification. Provider, version and readiness
checks belong inside the package's `pnpm run` commands.

Pre-command capacity admission can wait without invoking a command. Progression
settings, source identity, package serialization and native descendant custody
remain enforced; an unconfirmed native closure keeps the occurrence held.
Exit codes and signals stay private and do not expand the public report schema.
