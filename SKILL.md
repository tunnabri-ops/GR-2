---
name: gr2-learning-loop
description: Use after finishing any task, and when starting a task that resembles past work. Records episodes into GR-2, recalls lessons, and drafts skills from repeated wins so the agent improves across sessions.
---

# GR-2 learning loop

GR-2 is a local-first store of task episodes, lessons, and skills. Use it
through the CLI (`node src/cli.js ...`) or the MCP server (`gr2 mcp`, tools:
`record_episode`, `search_memory`, `find_patterns`, `draft_skill`,
`growth_report`, `nudges`).

## Before a task

1. Run `search` with the task's key words. Read matching lessons and skills.
2. If a promoted skill matches, follow its steps and pitfalls.
3. Check `nudges` for repeated failures in this area.

## After a task

1. Record the episode honestly: goal, the steps actually taken (consistent
   wording — patterns only match when steps are phrased the same way),
   outcome (`success` / `partial` / `failure`), feedback, and tags.
2. Never paste secrets into an episode; GR-2 redacts common credential
   shapes, but do not rely on that.
3. If the user stated a preference, record it with `profile-add`.

## Growing skills

1. Run `patterns`. A pattern is draft-ready only after 2 successes and a
   success rate of at least 0.6 — do not force-draft weaker patterns.
2. `draft <pattern-id>` creates the SKILL.md. Review its steps and pitfalls.
3. Write scenarios (prompts that should and should not trigger, phrases the
   skill must and must never contain) and run `eval`.
4. `promote` only after a passing evaluation. Improving a skill bumps its
   version and requires a fresh evaluation before re-promotion.
