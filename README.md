# GR-2

**An agent that grows with you.** GR-2 is a local-first learning loop for AI
agents: record task episodes, extract lessons, spot the step sequences that
keep succeeding, draft skills from that evidence, and promote a skill only
after it passes an evaluation gate. Everything is deterministic, stored in
one JSON file you own, and runs with zero dependencies — no model, no
network, no telemetry.

Inspired by [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent),
the self-improving agent with a built-in learning loop. GR-2 takes that one
idea — an agent that creates and improves its own skills from experience —
and makes it a small, inspectable toolkit any agent (or human) can run
locally. All code here is original.

## The loop

1. **Record** an episode: goal, steps, outcome, feedback, tags.
2. **Learn**: lessons are extracted automatically, each citing the episode
   it came from. Secrets are redacted before anything is stored.
3. **Notice**: step sequences (length 2–3) that recur across episodes are
   mined as patterns. A pattern is draft-ready only after **2 successes**
   and a success rate of at least **0.6** — one lucky run never becomes a
   skill, and a mostly-failing sequence is refused.
4. **Draft**: a draft-ready pattern becomes a `SKILL.md` with trigger
   phrases from the original goals, the proven steps, pitfalls from related
   failures, and links to the evidence episodes.
5. **Evaluate**: run the skill against scenarios (should it trigger? must it
   mention X? must it never mention Y?). The gate is a score of 80+ with
   zero forbidden-phrase hits.
6. **Promote**: only a passing evaluation of the current version can
   promote a skill. Improving a promoted skill bumps its version and sends
   it back to candidate until it passes again.
7. **Grow**: a profile of learned preferences (with confidence that decays
   over 90 days and contradictions flagged), BM25 recall search over
   episodes/lessons/skills, nudges for what needs attention, and a growth
   report with success-rate trend and level (seed → sprout → apprentice →
   practitioner → mentor).

## Quick start

Requires Node.js 18+. No install step, no dependencies.

```bash
git clone https://github.com/tunnabri-ops/GR-2.git
cd GR-2

node src/cli.js demo                 # seed demo data, print the growth report
node src/cli.js patterns             # what is ready to become a skill?
node src/cli.js draft <pattern-id>   # draft the SKILL.md
node src/cli.js eval release examples/scenarios.json
node src/cli.js promote release
node src/cli.js serve                # web studio on http://127.0.0.1:4173
```

The store lives in `.gr2/store.json` by default; override with `--file
<path>` or the `GR2_FILE` environment variable.

## CLI

```
gr2 init | demo
gr2 add --goal "..." --steps "a; b; c" --outcome success|partial|failure
        [--feedback "..."] [--tags "x,y"]
gr2 import <transcript.md>        Goal:/Step:/Outcome: blocks, --- separated
gr2 episodes | lessons [--review <id>] | patterns
gr2 draft <pattern-id> [--name slug]
gr2 skills | show <skill> | retire <skill>
gr2 eval <skill> <scenarios.json>  exit code 1 when the gate fails
gr2 promote <skill>
gr2 improve <skill> [--step "..."] [--pitfall "..."] [--trigger "..."]
gr2 profile | profile-add --key k --value v [--confidence 0.9]
gr2 search <words...> | nudges | report [--md]
gr2 serve [--port 4173]            local web studio (127.0.0.1 only)
gr2 mcp                            MCP stdio server for agents
```

## Web studio

`gr2 serve` opens a local dashboard: level and success-rate cards, nudges,
an episode form, draft-ready patterns with one-click drafting, the skill
registry, recall search, recent episodes, and the learned profile. It binds
to `127.0.0.1` only — the store can hold personal notes, so it is never
exposed on the network.

## MCP server

`gr2 mcp` speaks MCP over stdio (JSON-RPC, newline-delimited) with six
tools: `record_episode`, `search_memory`, `find_patterns`, `draft_skill`,
`growth_report`, and `nudges`. Point any MCP-capable agent at it and the
agent can record its own episodes and draft skills from its wins.

## Library

```js
const gr2 = require('./src/gr2');
const store = gr2.loadStore('.gr2/store.json');
gr2.addEpisode(store, {
  goal: 'Ship the 1.4 release',
  steps: ['run the full test suite', 'tag the release', 'verify the published package'],
  outcome: 'success',
  tags: ['release'],
});
const pattern = gr2.findPatterns(store).find((p) => p.draftReady);
const skill = gr2.draftSkill(store, pattern);
gr2.evaluateSkill(store, skill.id, [{ prompt: 'ship the release', shouldTrigger: true }]);
gr2.promoteSkill(store, skill.id);
gr2.saveStore('.gr2/store.json', store); // atomic write
```

## Honest limits

- GR-2 is **not an agent**. It does not call a model, browse, or run tasks.
  It is the memory-and-skills loop an agent (or you) writes episodes into.
- Lesson extraction and pattern mining are **deterministic rules**, not
  understanding. Steps must be recorded consistently for patterns to match;
  near-duplicate wording ("run tests" vs "run the tests") will not merge.
- Evaluation checks triggering and document content, not real-world task
  success. A promoted skill has passed your scenarios and has episode
  evidence — it is not a guarantee.
- The studio UI is API-tested; it has not been visually tested in a real
  browser.
- One JSON store file, single writer. Fine for a personal agent; not a
  multi-user database.

## Tests

```bash
node --test   # 24 tests, no dependencies
```

## License

MIT — see [LICENSE](LICENSE).
