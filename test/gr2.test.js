'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const gr2 = require('../src/gr2');
const { startServer } = require('../src/server');
const mcp = require('../src/mcp');

const releaseSteps = ['run the full test suite', 'check the changelog entry', 'tag the release', 'verify the published package'];

function seeded() {
  const store = gr2.createStore();
  gr2.addEpisode(store, { goal: 'Ship the 1.2 release', steps: releaseSteps, outcome: 'success', tags: ['release'], at: '2026-01-05T10:00:00Z' });
  gr2.addEpisode(store, { goal: 'Ship the 1.3 release', steps: releaseSteps, outcome: 'success', tags: ['release'], at: '2026-01-19T10:00:00Z' });
  return store;
}

test('addEpisode stores the episode and extracts a cited lesson', () => {
  const store = gr2.createStore();
  const { episode, lessons } = gr2.addEpisode(store, { goal: 'Ship it', steps: ['build', 'test'], outcome: 'success' });
  assert.equal(episode.id, 'ep_0001');
  assert.equal(lessons.length, 1);
  assert.equal(lessons[0].kind, 'worked');
  assert.equal(lessons[0].episodeId, episode.id);
});

test('addEpisode requires a goal and defaults an unknown outcome to partial', () => {
  const store = gr2.createStore();
  assert.throws(() => gr2.addEpisode(store, { steps: [] }), /goal is required/);
  const { episode, lessons } = gr2.addEpisode(store, { goal: 'Try', outcome: 'great' });
  assert.equal(episode.outcome, 'partial');
  assert.equal(lessons[0].kind, 'check');
});

test('secrets are redacted before storage', () => {
  const store = gr2.createStore();
  const { episode } = gr2.addEpisode(store, {
    goal: 'Deploy with api_key=supersecretvalue',
    steps: ['export token: ghp_1234567890abcdef'],
    feedback: 'used Bearer abcdefgh12345678',
    outcome: 'success',
  });
  const blob = JSON.stringify(store);
  assert.ok(!blob.includes('supersecretvalue'));
  assert.ok(!blob.includes('ghp_1234567890abcdef'));
  assert.ok(!blob.includes('abcdefgh12345678'));
  assert.match(episode.goal, /\[redacted\]/);
});

test('failure and feedback each produce their own lesson kinds', () => {
  const store = gr2.createStore();
  const { lessons } = gr2.addEpisode(store, {
    goal: 'Hotfix', steps: ['tag the release'], outcome: 'failure', feedback: 'Tests were skipped.',
  });
  assert.deepEqual(lessons.map((l) => l.kind), ['avoid', 'feedback']);
});

test('transcript import parses Goal/Step/Outcome blocks', () => {
  const store = gr2.createStore();
  const episodes = gr2.importTranscript(store, [
    'Goal: Answer billing question', 'Step: search past tickets', 'Step: draft a reply',
    'Outcome: success', 'Tags: support, billing', '---',
    'Goal: Answer refund question', 'Step: search past tickets', 'Outcome: failure',
  ].join('\n'));
  assert.equal(episodes.length, 2);
  assert.deepEqual(episodes[0].tags, ['support', 'billing']);
  assert.equal(episodes[1].outcome, 'failure');
});

test('findPatterns needs two successes before a pattern is draft-ready', () => {
  const store = gr2.createStore();
  gr2.addEpisode(store, { goal: 'Ship release', steps: releaseSteps, outcome: 'success', tags: ['release'] });
  let patterns = gr2.findPatterns(store);
  assert.equal(patterns.filter((p) => p.draftReady).length, 0);
  gr2.addEpisode(store, { goal: 'Ship next release', steps: releaseSteps, outcome: 'success', tags: ['release'] });
  patterns = gr2.findPatterns(store);
  assert.ok(patterns.some((p) => p.draftReady && p.successes === 2));
});

test('a mostly-failing pattern is not draft-ready and drafting refuses it', () => {
  const store = gr2.createStore();
  for (let i = 0; i < 3; i += 1) {
    gr2.addEpisode(store, { goal: `Attempt ${i}`, steps: ['guess the fix', 'ship it'], outcome: i === 0 ? 'success' : 'failure', tags: ['bug'] });
  }
  const pattern = gr2.findPatterns(store).find((p) => p.steps.includes('guess the fix'));
  assert.equal(pattern.draftReady, false);
  assert.throws(() => gr2.draftSkill(store, pattern), /not draft-ready/);
});

test('draftSkill creates a draft with evidence, triggers, and pitfalls', () => {
  const store = seeded();
  gr2.addEpisode(store, { goal: 'Ship a hotfix', steps: ['tag the release'], outcome: 'failure', tags: ['release'] });
  const pattern = gr2.findPatterns(store).find((p) => p.draftReady);
  const skill = gr2.draftSkill(store, pattern);
  assert.equal(skill.status, 'draft');
  assert.equal(skill.name, 'release');
  assert.ok(skill.evidence.length >= 2);
  assert.ok(skill.triggers.length >= 1);
  assert.ok(skill.pitfalls.some((p) => p.includes('hotfix')));
  const md = gr2.skillMarkdown(skill);
  assert.match(md, /^---\nname: release/);
  assert.match(md, /## Steps/);
});

test('drafting the same skill name twice is refused', () => {
  const store = seeded();
  const pattern = gr2.findPatterns(store).find((p) => p.draftReady);
  gr2.draftSkill(store, pattern);
  assert.throws(() => gr2.draftSkill(store, pattern), /already exists/);
});

test('evaluateSkill scores trigger and content checks and moves draft to candidate', () => {
  const store = seeded();
  const skill = gr2.draftSkill(store, gr2.findPatterns(store).find((p) => p.draftReady));
  const evaluation = gr2.evaluateSkill(store, skill.id, [
    { prompt: 'ship the release please', shouldTrigger: true, mustInclude: ['run the full test suite'] },
    { prompt: 'write a poem about the sea', shouldTrigger: false },
  ]);
  assert.equal(evaluation.score, 100);
  assert.equal(evaluation.passed, true);
  assert.equal(skill.status, 'candidate');
  assert.equal(skill.lastScore, 100);
});

test('a forbidden phrase in the skill fails the gate even at a high score', () => {
  const store = seeded();
  const skill = gr2.draftSkill(store, gr2.findPatterns(store).find((p) => p.draftReady));
  const evaluation = gr2.evaluateSkill(store, skill.id, [
    { prompt: 'ship the release', shouldTrigger: true, mustNotInclude: ['tag the release'] },
  ]);
  assert.equal(evaluation.passed, false);
  assert.equal(evaluation.hardFailures, 1);
  assert.throws(() => gr2.promoteSkill(store, skill.id), /did not pass/);
});

test('promotion requires a passing evaluation of the current version', () => {
  const store = seeded();
  const skill = gr2.draftSkill(store, gr2.findPatterns(store).find((p) => p.draftReady));
  assert.throws(() => gr2.promoteSkill(store, skill.id), /must pass an evaluation/);
  gr2.evaluateSkill(store, skill.id, [{ prompt: 'ship the release', shouldTrigger: true }]);
  const promoted = gr2.promoteSkill(store, skill.id);
  assert.equal(promoted.status, 'promoted');
});

test('improving a promoted skill bumps the version and requires re-evaluation', () => {
  const store = seeded();
  const skill = gr2.draftSkill(store, gr2.findPatterns(store).find((p) => p.draftReady));
  gr2.evaluateSkill(store, skill.id, [{ prompt: 'ship the release', shouldTrigger: true }]);
  gr2.promoteSkill(store, skill.id);
  const improved = gr2.improveSkill(store, skill.id, { addPitfall: 'Never tag before the changelog is written.' });
  assert.equal(improved.version, 2);
  assert.equal(improved.status, 'candidate');
  assert.throws(() => gr2.promoteSkill(store, skill.id), /current version/);
  gr2.evaluateSkill(store, skill.id, [{ prompt: 'ship the release', shouldTrigger: true, mustInclude: ['changelog is written'] }]);
  assert.equal(gr2.promoteSkill(store, skill.id).status, 'promoted');
});

test('learnPreference reinforces repeats and flags contradictions', () => {
  const store = gr2.createStore();
  gr2.learnPreference(store, { key: 'reply-style', value: 'short', confidence: 0.6 });
  const again = gr2.learnPreference(store, { key: 'reply-style', value: 'short' });
  assert.ok(again.preference.confidence > 0.6);
  assert.equal(again.preference.observations, 2);
  const clash = gr2.learnPreference(store, { key: 'reply-style', value: 'detailed' });
  assert.equal(clash.contradiction.existing, 'short');
  assert.equal(clash.contradiction.incoming, 'detailed');
});

test('profile confidence decays with age and the strongest value wins', () => {
  const store = gr2.createStore();
  gr2.learnPreference(store, { key: 'editor', value: 'vim', confidence: 0.9, at: '2026-01-01T00:00:00Z' });
  const fresh = gr2.effectiveProfile(store, '2026-01-02T00:00:00Z')[0];
  const stale = gr2.effectiveProfile(store, '2026-07-01T00:00:00Z')[0];
  assert.ok(fresh.effectiveConfidence > 0.85);
  assert.ok(stale.effectiveConfidence < 0.3);
});

test('searchMemory ranks the relevant episode first', () => {
  const store = seeded();
  gr2.addEpisode(store, { goal: 'Bake sourdough bread', steps: ['feed the starter', 'proof the dough'], outcome: 'success', tags: ['cooking'] });
  const results = gr2.searchMemory(store, 'release changelog tag');
  assert.ok(results.length >= 1);
  assert.match(results[0].title, /release/i);
  assert.equal(gr2.searchMemory(store, 'zzzzqqqq').length, 0);
});

test('nudges surface draft-ready patterns, drafts, and repeated failures', () => {
  const store = seeded();
  let kinds = gr2.nudges(store).map((n) => n.kind);
  assert.ok(kinds.includes('draft-skill'));
  const skill = gr2.draftSkill(store, gr2.findPatterns(store).find((p) => p.draftReady));
  kinds = gr2.nudges(store).map((n) => n.kind);
  assert.ok(kinds.includes('evaluate-skill'));
  assert.ok(skill.id);
  gr2.addEpisode(store, { goal: 'Deploy A', steps: ['push'], outcome: 'failure', tags: ['deploy'] });
  gr2.addEpisode(store, { goal: 'Deploy B', steps: ['push'], outcome: 'failure', tags: ['deploy'] });
  kinds = gr2.nudges(store).map((n) => n.kind);
  assert.ok(kinds.includes('repeated-failure'));
});

test('growthReport computes rates, trend, and level', () => {
  const store = gr2.demoStore();
  const report = gr2.growthReport(store);
  assert.equal(report.episodes, 5);
  assert.equal(report.outcomes.success, 4);
  assert.equal(report.successRate, 0.8);
  assert.ok(report.patternsReady >= 1);
  assert.ok(['seed', 'sprout', 'apprentice', 'practitioner', 'mentor'].includes(report.level));
  assert.match(gr2.reportMarkdown(store), /# Growth report/);
});

test('store save/load round-trips atomically', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gr2-'));
  const file = path.join(dir, 'nested', 'store.json');
  const store = seeded();
  gr2.saveStore(file, store);
  const loaded = gr2.loadStore(file);
  assert.equal(loaded.episodes.length, 2);
  assert.equal(fs.readdirSync(path.dirname(file)).filter((f) => f.includes('.tmp-')).length, 0);
  assert.equal(gr2.loadStore(path.join(dir, 'missing.json')).episodes.length, 0);
});

test('reviewLesson marks a lesson reviewed and rejects unknown ids', () => {
  const store = seeded();
  const lesson = store.lessons[0];
  assert.equal(gr2.reviewLesson(store, lesson.id).reviewed, true);
  assert.throws(() => gr2.reviewLesson(store, 'ls_9999'), /not found/);
});

test('retireSkill removes a skill from the active set', () => {
  const store = seeded();
  const skill = gr2.draftSkill(store, gr2.findPatterns(store).find((p) => p.draftReady));
  assert.equal(gr2.retireSkill(store, skill.name).status, 'retired');
  // A retired name can be drafted again.
  const pattern = gr2.findPatterns(store).find((p) => p.draftReady);
  assert.equal(gr2.draftSkill(store, pattern).status, 'draft');
});

test('triggerMatch separates matching and unrelated prompts', () => {
  const store = seeded();
  const skill = gr2.draftSkill(store, gr2.findPatterns(store).find((p) => p.draftReady));
  assert.ok(gr2.triggerMatch(skill, 'ship the release now') >= 0.34);
  assert.ok(gr2.triggerMatch(skill, 'water the garden plants') < 0.34);
});

test('HTTP studio serves state and accepts episodes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gr2-http-'));
  const file = path.join(dir, 'store.json');
  gr2.saveStore(file, gr2.demoStore());
  const server = await startServer({ file, port: 0 });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const home = await (await fetch(`${base}/`)).text();
    assert.match(home, /GR-2/);
    const state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.report.episodes, 5);
    const created = await fetch(`${base}/api/episodes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ goal: 'Ship the 1.4 release', steps: releaseSteps, outcome: 'success', tags: ['release'] }),
    });
    assert.equal(created.status, 201);
    const after = await (await fetch(`${base}/api/state`)).json();
    assert.equal(after.report.episodes, 6);
    const bad = await fetch(`${base}/api/episodes`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}),
    });
    assert.equal(bad.status, 400);
    const search = await (await fetch(`${base}/api/search?q=release`)).json();
    assert.ok(search.length >= 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('MCP tools list, record, and report over the store file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gr2-mcp-'));
  const file = path.join(dir, 'store.json');
  const init = mcp.handleMessage(file, { jsonrpc: '2.0', id: 1, method: 'initialize' });
  assert.equal(init.result.serverInfo.name, 'gr2');
  const list = mcp.handleMessage(file, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(list.result.tools.length, 6);
  const call = mcp.handleMessage(file, {
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'record_episode', arguments: { goal: 'Ship release', steps: releaseSteps, outcome: 'success', tags: ['release'] } },
  });
  assert.match(call.result.content[0].text, /ep_0001/);
  const report = mcp.callTool(file, 'growth_report');
  assert.equal(report.episodes, 1);
  assert.equal(mcp.handleMessage(file, { jsonrpc: '2.0', method: 'notifications/initialized' }), null);
});
