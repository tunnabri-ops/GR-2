#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const gr2 = require('./gr2');
const { startServer } = require('./server');

const DEFAULT_FILE = process.env.GR2_FILE || path.join(process.cwd(), '.gr2', 'store.json');

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) flags[key] = true;
      else { flags[key] = next; i += 1; }
    } else positional.push(arg);
  }
  return { positional, flags };
}

function listFlag(value) {
  if (!value || value === true) return [];
  return String(value).split(';').map((s) => s.trim()).filter(Boolean);
}

function print(value, flags) {
  if (flags.json || typeof value !== 'string') console.log(JSON.stringify(value, null, 2));
  else console.log(value);
}

const HELP = `GR-2 — a local-first learning loop for AI agents

Usage: gr2 <command> [options]   (store: --file <path>, default .gr2/store.json)

  init                              create an empty store
  demo                              write demo data and print the growth report
  add --goal "..." --steps "a; b; c" --outcome success|partial|failure
      [--feedback "..."] [--tags "x,y"]     record an episode (lessons are extracted)
  import <transcript.md>            import Goal:/Step:/Outcome: blocks
  episodes                          list episodes
  lessons [--review <lesson-id>]    list lessons, or mark one reviewed
  patterns                          show repeated step patterns
  draft <pattern-id> [--name slug]  draft a skill from a pattern
  skills                            list skills
  show <skill-id|name>              print a skill as SKILL.md
  eval <skill> <scenarios.json>     evaluate a skill against scenarios
  promote <skill>                   promote after a passing evaluation
  improve <skill> [--step "..."] [--pitfall "..."] [--trigger "..."]
  retire <skill>                    retire a skill
  profile                           show learned preferences
  profile-add --key k --value v [--confidence 0.9]
  search <words...>                 recall search over episodes/lessons/skills
  nudges                            what needs attention
  report [--md]                     growth report
  serve [--port 4173]               local web studio (127.0.0.1 only)
  mcp                               MCP stdio server for agents
`;

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { positional, flags } = parseArgs(rest);
  const file = flags.file && flags.file !== true ? String(flags.file) : DEFAULT_FILE;

  if (!command || command === 'help' || command === '--help') {
    console.log(HELP);
    return;
  }
  if (command === 'serve') {
    const port = Number(flags.port) || 4173;
    const server = await startServer({ file, port });
    console.log(`GR-2 studio: http://127.0.0.1:${server.address().port} (store: ${file})`);
    return;
  }
  if (command === 'mcp') {
    require('./mcp').runMcp({ file });
    return;
  }

  const store = gr2.loadStore(file);
  const save = () => gr2.saveStore(file, store);

  switch (command) {
    case 'init':
      save();
      print(`Store ready: ${file}`, flags);
      break;
    case 'demo': {
      const demo = gr2.demoStore();
      gr2.saveStore(file, demo);
      print(gr2.reportMarkdown(demo), flags);
      break;
    }
    case 'add': {
      const { episode, lessons } = gr2.addEpisode(store, {
        goal: flags.goal,
        steps: listFlag(flags.steps),
        outcome: flags.outcome,
        feedback: flags.feedback,
        tags: flags.tags && flags.tags !== true ? String(flags.tags).split(',') : [],
      });
      save();
      print({ episode, lessons }, flags);
      break;
    }
    case 'import': {
      if (!positional[0]) throw new Error('usage: gr2 import <transcript.md>');
      const episodes = gr2.importTranscript(store, fs.readFileSync(positional[0], 'utf8'));
      save();
      print(`Imported ${episodes.length} episode(s).`, flags);
      break;
    }
    case 'episodes':
      print(store.episodes, flags);
      break;
    case 'lessons':
      if (flags.review) {
        print(gr2.reviewLesson(store, String(flags.review)), flags);
        save();
      } else print(store.lessons, flags);
      break;
    case 'patterns':
      print(gr2.findPatterns(store), flags);
      break;
    case 'draft': {
      const pattern = gr2.findPatterns(store).find((p) => p.id === positional[0]);
      if (!pattern) throw new Error(`pattern not found: ${positional[0]} (run "gr2 patterns" first)`);
      const skill = gr2.draftSkill(store, pattern, { name: flags.name, force: Boolean(flags.force) });
      save();
      print(gr2.skillMarkdown(skill), flags);
      break;
    }
    case 'skills':
      print(store.skills.map((s) => ({ id: s.id, name: s.name, status: s.status, version: s.version, support: s.support, lastScore: s.lastScore })), flags);
      break;
    case 'show': {
      const skill = store.skills.find((s) => s.id === positional[0] || s.name === positional[0]);
      if (!skill) throw new Error(`skill not found: ${positional[0]}`);
      print(gr2.skillMarkdown(skill), flags);
      break;
    }
    case 'eval': {
      if (!positional[0] || !positional[1]) throw new Error('usage: gr2 eval <skill> <scenarios.json>');
      const scenarios = JSON.parse(fs.readFileSync(positional[1], 'utf8'));
      const evaluation = gr2.evaluateSkill(store, positional[0], scenarios);
      save();
      print(evaluation, flags);
      if (!evaluation.passed) process.exitCode = 1;
      break;
    }
    case 'promote': {
      const skill = gr2.promoteSkill(store, positional[0]);
      save();
      print(`Promoted ${skill.name} (${skill.id}) at version ${skill.version}.`, flags);
      break;
    }
    case 'improve': {
      const skill = gr2.improveSkill(store, positional[0], {
        addStep: flags.step, addPitfall: flags.pitfall, addTrigger: flags.trigger, description: flags.description,
      });
      save();
      print(gr2.skillMarkdown(skill), flags);
      break;
    }
    case 'retire': {
      const skill = gr2.retireSkill(store, positional[0]);
      save();
      print(`Retired ${skill.name}.`, flags);
      break;
    }
    case 'profile':
      print(gr2.effectiveProfile(store), flags);
      break;
    case 'profile-add': {
      const result = gr2.learnPreference(store, {
        key: flags.key, value: flags.value,
        confidence: flags.confidence ? Number(flags.confidence) : undefined,
      });
      save();
      print(result, flags);
      break;
    }
    case 'search':
      print(gr2.searchMemory(store, positional.join(' ')), flags);
      break;
    case 'nudges':
      print(gr2.nudges(store), flags);
      break;
    case 'report':
      print(flags.md ? gr2.reportMarkdown(store) : gr2.growthReport(store), flags);
      break;
    default:
      console.error(`Unknown command: ${command}\n`);
      console.log(HELP);
      process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`gr2: ${err.message}`);
    process.exitCode = 1;
  });
}
