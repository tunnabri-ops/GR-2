# Changelog

## 1.0.0 — 2026-12-15

- Episode recording with automatic, evidence-cited lesson extraction and
  secret redaction before storage.
- Transcript import (`Goal:` / `Step:` / `Outcome:` blocks).
- Pattern mining over recurring step sequences; draft-ready only after
  2 successes and a success rate of at least 0.6.
- Skill drafting to SKILL.md with triggers, steps, pitfalls, and evidence.
- Scenario evaluation gate (80+ score, zero forbidden phrases) and
  promotion that requires a passing evaluation of the current version.
- Skill improvement with version bumps and re-evaluation.
- Learned profile with confidence decay and contradiction flags.
- BM25 recall search, nudges, and a growth report with level.
- CLI, local web studio (127.0.0.1 only), and an MCP stdio server (6 tools).
- 24 automated tests, zero dependencies.
