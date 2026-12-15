'use strict';
/*
 * GR-2 — a local-first learning loop for AI agents.
 *
 * Record task episodes, extract lessons, spot repeated successful
 * patterns, draft skills from the evidence, and promote a skill only
 * after it passes an evaluation gate. Everything is deterministic and
 * stored in one JSON file you own. No model, no network, no telemetry.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const STORE_VERSION = 1;
const OUTCOMES = ['success', 'partial', 'failure'];
const SKILL_STATUSES = ['draft', 'candidate', 'promoted', 'retired'];
const STOPWORDS = new Set(('the a an and or to of in on for with when then this that it is are was were be been ' +
  'i you he she we they my your our their me him her us them do does did done make made use using used ' +
  'from into at by as if so than too very can could should would will just also not no yes').split(' '));

/* ------------------------------------------------------------------ */
/* small helpers                                                       */
/* ------------------------------------------------------------------ */

function nowIso(at) {
  if (at) {
    const d = new Date(at);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date().toISOString();
}

function slugify(text, fallback = 'skill') {
  const slug = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return slug || fallback;
}

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .filter((t) => t.length > 2 && !STOPWORDS.has(t));
}

function unique(list) {
  return [...new Set(list)];
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

/** Remove anything that looks like a credential before it is stored. */
function redactSecrets(text) {
  let out = String(text == null ? '' : text);
  out = out.replace(/\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,})\b/g, '[redacted]');
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, '$1[redacted]');
  out = out.replace(/\b(api[_-]?key|password|passwd|secret|token)\s*[:=]\s*\S+/gi, '$1=[redacted]');
  return out;
}

function cleanText(text, max = 2000) {
  return redactSecrets(String(text == null ? '' : text).trim()).slice(0, max);
}

function cleanList(list, maxItems = 40, maxLen = 300) {
  if (!Array.isArray(list)) return [];
  return list.map((x) => cleanText(x, maxLen)).filter(Boolean).slice(0, maxItems);
}

/* ------------------------------------------------------------------ */
/* store                                                               */
/* ------------------------------------------------------------------ */

function createStore() {
  return {
    version: STORE_VERSION,
    createdAt: nowIso(),
    episodes: [],
    lessons: [],
    skills: [],
    profile: [],
    evaluations: [],
    counters: { episode: 0, lesson: 0, skill: 0, evaluation: 0 },
  };
}

function validateStore(store) {
  if (!store || typeof store !== 'object') throw new Error('store must be an object');
  for (const key of ['episodes', 'lessons', 'skills', 'profile', 'evaluations']) {
    if (!Array.isArray(store[key])) throw new Error(`store.${key} must be an array`);
  }
  if (!store.counters || typeof store.counters !== 'object') {
    store.counters = { episode: store.episodes.length, lesson: store.lessons.length, skill: store.skills.length, evaluation: store.evaluations.length };
  }
  return store;
}

function loadStore(file) {
  if (!fs.existsSync(file)) return createStore();
  const raw = fs.readFileSync(file, 'utf8');
  if (!raw.trim()) return createStore();
  return validateStore(JSON.parse(raw));
}

/** Atomic save: write a temp file in the same folder, then rename. */
function saveStore(file, store) {
  validateStore(store);
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
  return file;
}

function nextId(store, kind, prefix) {
  store.counters[kind] = (store.counters[kind] || 0) + 1;
  return `${prefix}_${String(store.counters[kind]).padStart(4, '0')}`;
}

/* ------------------------------------------------------------------ */
/* episodes and lessons                                                */
/* ------------------------------------------------------------------ */

function normalizeTags(tags) {
  return unique(cleanList(tags, 12, 40).map((t) => slugify(t, '')).filter(Boolean));
}

function addEpisode(store, input = {}) {
  validateStore(store);
  const goal = cleanText(input.goal, 500);
  if (!goal) throw new Error('episode goal is required');
  const outcome = OUTCOMES.includes(input.outcome) ? input.outcome : 'partial';
  const episode = {
    id: nextId(store, 'episode', 'ep'),
    goal,
    steps: cleanList(input.steps, 60, 300),
    outcome,
    feedback: cleanText(input.feedback, 1000),
    tags: normalizeTags(input.tags),
    durationMs: Number.isFinite(input.durationMs) && input.durationMs >= 0 ? Math.round(input.durationMs) : null,
    at: nowIso(input.at),
  };
  store.episodes.push(episode);
  const lessons = extractLessons(store, episode);
  return { episode, lessons };
}

/**
 * Deterministic lesson extraction. A lesson always cites the episode it
 * came from, so nothing in the store is an unsupported claim.
 */
function extractLessons(store, episode) {
  const made = [];
  const push = (kind, text) => {
    const lesson = {
      id: nextId(store, 'lesson', 'ls'),
      episodeId: episode.id,
      kind,
      text: cleanText(text, 600),
      tags: [...episode.tags],
      reviewed: false,
      at: episode.at,
    };
    store.lessons.push(lesson);
    made.push(lesson);
  };

  if (episode.outcome === 'success' && episode.steps.length) {
    push('worked', `For "${episode.goal}", this sequence worked: ${episode.steps.join(' -> ')}.`);
  }
  if (episode.outcome === 'failure') {
    const last = episode.steps[episode.steps.length - 1];
    push('avoid', `For "${episode.goal}" the attempt failed${last ? ` after "${last}"` : ''}. Do not repeat it unchanged; change the approach or check the blocker first.`);
  }
  if (episode.outcome === 'partial') {
    push('check', `For "${episode.goal}" the result was only partial. Verify the missing part before calling it done.`);
  }
  if (episode.feedback) {
    push('feedback', `Feedback on "${episode.goal}": ${episode.feedback}`);
  }
  return made;
}

function reviewLesson(store, lessonId) {
  const lesson = store.lessons.find((l) => l.id === lessonId);
  if (!lesson) throw new Error(`lesson not found: ${lessonId}`);
  lesson.reviewed = true;
  return lesson;
}

/**
 * Import episodes from a simple transcript format:
 *   Goal: ...
 *   Step: ...
 *   Step: ...
 *   Outcome: success|partial|failure
 *   Feedback: ...
 *   Tags: a, b
 * Blocks are separated by a line containing only ---.
 */
function parseEpisodeTranscript(text) {
  const blocks = String(text || '').split(/^\s*---\s*$/m).map((b) => b.trim()).filter(Boolean);
  const episodes = [];
  for (const block of blocks) {
    const ep = { goal: '', steps: [], outcome: 'partial', feedback: '', tags: [] };
    for (const rawLine of block.split(/\r?\n/)) {
      const line = rawLine.trim();
      const m = line.match(/^(goal|step|outcome|feedback|tags)\s*:\s*(.*)$/i);
      if (!m) continue;
      const key = m[1].toLowerCase();
      const value = m[2].trim();
      if (key === 'goal') ep.goal = value;
      else if (key === 'step') { if (value) ep.steps.push(value); }
      else if (key === 'outcome') ep.outcome = OUTCOMES.includes(value.toLowerCase()) ? value.toLowerCase() : 'partial';
      else if (key === 'feedback') ep.feedback = value;
      else if (key === 'tags') ep.tags = value.split(',').map((t) => t.trim()).filter(Boolean);
    }
    if (ep.goal) episodes.push(ep);
  }
  return episodes;
}

function importTranscript(store, text) {
  return parseEpisodeTranscript(text).map((ep) => addEpisode(store, ep).episode);
}

/* ------------------------------------------------------------------ */
/* pattern mining                                                      */
/* ------------------------------------------------------------------ */

function normalizeStep(step) {
  return String(step || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Find step sequences (length 2-3) that recur across episodes.
 * A pattern is only draft-worthy when it succeeded at least twice and
 * its success rate clears the bar, so one lucky run never becomes a skill.
 */
function findPatterns(store, options = {}) {
  validateStore(store);
  const minSupport = Math.max(2, options.minSupport || 2);
  const byKey = new Map();

  for (const ep of store.episodes) {
    const steps = ep.steps.map(normalizeStep).filter(Boolean);
    const seenInEpisode = new Set();
    for (let len = 2; len <= 3; len += 1) {
      for (let i = 0; i + len <= steps.length; i += 1) {
        const seq = steps.slice(i, i + len);
        const key = seq.join(' -> ');
        if (seenInEpisode.has(key)) continue;
        seenInEpisode.add(key);
        if (!byKey.has(key)) {
          byKey.set(key, { key, steps: seq, episodeIds: [], successes: 0, failures: 0, partials: 0, tags: new Set(), goals: [] });
        }
        const p = byKey.get(key);
        p.episodeIds.push(ep.id);
        p.goals.push(ep.goal);
        ep.tags.forEach((t) => p.tags.add(t));
        if (ep.outcome === 'success') p.successes += 1;
        else if (ep.outcome === 'failure') p.failures += 1;
        else p.partials += 1;
      }
    }
  }

  const patterns = [];
  for (const p of byKey.values()) {
    const support = p.episodeIds.length;
    if (support < minSupport) continue;
    const successRate = round2(p.successes / support);
    const id = `pat_${crypto.createHash('sha256').update(p.key).digest('hex').slice(0, 10)}`;
    patterns.push({
      id,
      steps: p.steps,
      support,
      successes: p.successes,
      failures: p.failures,
      partials: p.partials,
      successRate,
      episodeIds: p.episodeIds,
      goals: unique(p.goals).slice(0, 5),
      tags: [...p.tags].sort(),
      draftReady: p.successes >= 2 && successRate >= 0.6,
    });
  }
  // Prefer longer, better-supported, more successful patterns; drop a
  // shorter pattern fully contained in a kept longer one with same support.
  patterns.sort((a, b) => (b.successes - a.successes) || (b.steps.length - a.steps.length) || (b.support - a.support));
  const kept = [];
  for (const p of patterns) {
    const contained = kept.some((k) => k.support === p.support
      && p.steps.every((s) => k.steps.includes(s))
      && k.steps.length > p.steps.length);
    if (!contained) kept.push(p);
  }
  return kept;
}

/* ------------------------------------------------------------------ */
/* skills: draft, evaluate, improve, promote                           */
/* ------------------------------------------------------------------ */

function triggerPhrases(pattern) {
  const phrases = new Set();
  for (const goal of pattern.goals || []) {
    const words = tokenize(goal).slice(0, 6);
    if (words.length >= 2) phrases.add(words.join(' '));
  }
  for (const tag of pattern.tags || []) phrases.add(tag.replace(/-/g, ' '));
  return [...phrases].slice(0, 8);
}

function pitfallsFor(store, pattern) {
  const tags = new Set(pattern.tags || []);
  return store.episodes
    .filter((ep) => ep.outcome === 'failure' && ep.tags.some((t) => tags.has(t)))
    .map((ep) => `Avoid repeating the failed attempt at "${ep.goal}" (${ep.id}) unchanged.`)
    .slice(0, 5);
}

function draftSkill(store, pattern, options = {}) {
  validateStore(store);
  if (!pattern || !Array.isArray(pattern.steps) || pattern.steps.length < 2) {
    throw new Error('a pattern with at least two steps is required');
  }
  if (!pattern.draftReady && !options.force) {
    throw new Error('pattern is not draft-ready: it needs at least 2 successes and a success rate of 0.6 or more (pass force to override)');
  }
  const name = slugify(options.name || (pattern.tags && pattern.tags[0]) || pattern.steps[0], 'learned-skill');
  const existing = store.skills.find((s) => s.name === name && s.status !== 'retired');
  if (existing && !options.allowDuplicate) {
    throw new Error(`a skill named "${name}" already exists (${existing.id}); improve it instead of drafting a duplicate`);
  }
  const skill = {
    id: nextId(store, 'skill', 'sk'),
    name,
    description: cleanText(options.description
      || `Use when the task matches: ${triggerPhrases(pattern).join('; ') || pattern.steps.join(', ')}. Learned from ${pattern.successes} successful episode(s).`, 500),
    triggers: triggerPhrases(pattern),
    steps: pattern.steps.map((s) => cleanText(s, 300)),
    pitfalls: pitfallsFor(store, pattern),
    evidence: [...(pattern.episodeIds || [])],
    support: pattern.support || (pattern.episodeIds || []).length,
    successRate: pattern.successRate == null ? null : pattern.successRate,
    status: 'draft',
    version: 1,
    history: [{ version: 1, at: nowIso(options.at), note: `Drafted from pattern ${pattern.id || 'manual'} with ${pattern.successes || 0} success(es).` }],
    createdAt: nowIso(options.at),
    updatedAt: nowIso(options.at),
    lastEvaluatedAt: null,
    lastScore: null,
  };
  store.skills.push(skill);
  return skill;
}

function skillMarkdown(skill) {
  const lines = [
    '---',
    `name: ${skill.name}`,
    `description: ${skill.description}`,
    '---',
    '',
    `# ${skill.name}`,
    '',
    `Status: ${skill.status} · Version: ${skill.version} · Evidence: ${skill.evidence.join(', ') || 'none'}`,
    '',
    '## When to use',
    '',
    ...(skill.triggers.length ? skill.triggers.map((t) => `- ${t}`) : ['- (no trigger phrases recorded)']),
    '',
    '## Steps',
    '',
    ...skill.steps.map((s, i) => `${i + 1}. ${s}`),
    '',
    '## Pitfalls',
    '',
    ...(skill.pitfalls.length ? skill.pitfalls.map((p) => `- ${p}`) : ['- None recorded yet.']),
    '',
    '## Verify',
    '',
    '- Check the result against the original goal before reporting done.',
    '- Record the outcome as a new episode so this skill keeps improving.',
    '',
  ];
  return lines.join('\n');
}

function triggerMatch(skill, prompt) {
  const promptTokens = new Set(tokenize(prompt));
  if (!promptTokens.size) return 0;
  let best = 0;
  const candidates = [...skill.triggers, skill.description, skill.name.replace(/-/g, ' ')];
  for (const cand of candidates) {
    const tokens = unique(tokenize(cand));
    if (!tokens.length) continue;
    const hits = tokens.filter((t) => promptTokens.has(t)).length;
    best = Math.max(best, hits / tokens.length);
  }
  return round2(best);
}

/**
 * Evaluate a skill against scenarios:
 *   { prompt, shouldTrigger: true|false, mustInclude: [], mustNotInclude: [] }
 * mustInclude / mustNotInclude are checked against the skill document.
 * Score is the share of checks passed; any mustNotInclude hit fails the gate.
 */
function evaluateSkill(store, skillId, scenarios, options = {}) {
  validateStore(store);
  const skill = store.skills.find((s) => s.id === skillId || s.name === skillId);
  if (!skill) throw new Error(`skill not found: ${skillId}`);
  if (!Array.isArray(scenarios) || !scenarios.length) throw new Error('at least one scenario is required');
  const doc = skillMarkdown(skill).toLowerCase();
  const results = [];
  let checks = 0;
  let passed = 0;
  let hardFailures = 0;

  for (const sc of scenarios) {
    const prompt = cleanText(sc.prompt, 500);
    const match = triggerMatch(skill, prompt);
    const triggered = match >= 0.34;
    const should = sc.shouldTrigger !== false;
    const row = { prompt, match, triggered, shouldTrigger: should, ok: triggered === should, missing: [], forbidden: [] };
    checks += 1;
    if (row.ok) passed += 1;
    for (const needle of cleanList(sc.mustInclude, 20, 200)) {
      checks += 1;
      if (doc.includes(needle.toLowerCase())) passed += 1;
      else row.missing.push(needle);
    }
    for (const needle of cleanList(sc.mustNotInclude, 20, 200)) {
      checks += 1;
      if (!doc.includes(needle.toLowerCase())) passed += 1;
      else { row.forbidden.push(needle); hardFailures += 1; }
    }
    if (row.missing.length || row.forbidden.length) row.ok = false;
    results.push(row);
  }

  const score = checks ? Math.round((passed / checks) * 100) : 0;
  const evaluation = {
    id: nextId(store, 'evaluation', 'ev'),
    skillId: skill.id,
    skillVersion: skill.version,
    score,
    passed: score >= 80 && hardFailures === 0,
    hardFailures,
    checks,
    results,
    at: nowIso(options.at),
  };
  store.evaluations.push(evaluation);
  skill.lastEvaluatedAt = evaluation.at;
  skill.lastScore = score;
  if (skill.status === 'draft') skill.status = 'candidate';
  skill.updatedAt = evaluation.at;
  return evaluation;
}

function promoteSkill(store, skillId, options = {}) {
  validateStore(store);
  const skill = store.skills.find((s) => s.id === skillId || s.name === skillId);
  if (!skill) throw new Error(`skill not found: ${skillId}`);
  const latest = [...store.evaluations].reverse().find((e) => e.skillId === skill.id && e.skillVersion === skill.version);
  if (!latest) throw new Error('skill must pass an evaluation of its current version before promotion');
  if (!latest.passed) throw new Error(`latest evaluation scored ${latest.score}/100 and did not pass the gate`);
  if ((skill.support || 0) < 2 && !options.force) {
    throw new Error('skill needs evidence from at least 2 episodes before promotion');
  }
  skill.status = 'promoted';
  skill.updatedAt = nowIso(options.at);
  skill.history.push({ version: skill.version, at: skill.updatedAt, note: `Promoted after evaluation ${latest.id} (${latest.score}/100).` });
  return skill;
}

function improveSkill(store, skillId, change = {}) {
  validateStore(store);
  const skill = store.skills.find((s) => s.id === skillId || s.name === skillId);
  if (!skill) throw new Error(`skill not found: ${skillId}`);
  const notes = [];
  if (change.addStep) { skill.steps.push(cleanText(change.addStep, 300)); notes.push(`added step "${change.addStep}"`); }
  if (change.addPitfall) { skill.pitfalls.push(cleanText(change.addPitfall, 300)); notes.push('added a pitfall'); }
  if (change.addTrigger) { skill.triggers = unique([...skill.triggers, cleanText(change.addTrigger, 120)]); notes.push('added a trigger phrase'); }
  if (change.description) { skill.description = cleanText(change.description, 500); notes.push('rewrote the description'); }
  if (!notes.length) throw new Error('nothing to improve: pass addStep, addPitfall, addTrigger, or description');
  skill.version += 1;
  // A changed skill must re-earn promotion at its new version.
  if (skill.status === 'promoted') skill.status = 'candidate';
  skill.updatedAt = nowIso(change.at);
  skill.history.push({ version: skill.version, at: skill.updatedAt, note: `Improved: ${notes.join('; ')}.` });
  return skill;
}

function retireSkill(store, skillId) {
  const skill = store.skills.find((s) => s.id === skillId || s.name === skillId);
  if (!skill) throw new Error(`skill not found: ${skillId}`);
  skill.status = 'retired';
  skill.updatedAt = nowIso();
  return skill;
}

/* ------------------------------------------------------------------ */
/* profile: what the agent has learned about its user                  */
/* ------------------------------------------------------------------ */

function learnPreference(store, input = {}) {
  validateStore(store);
  const key = slugify(input.key, '');
  const value = cleanText(input.value, 300);
  if (!key || !value) throw new Error('preference key and value are required');
  const confidence = clamp(Number.isFinite(input.confidence) ? input.confidence : 0.7, 0.05, 1);
  const existing = store.profile.find((p) => p.key === key && p.value.toLowerCase() === value.toLowerCase());
  if (existing) {
    existing.confidence = round2(clamp(existing.confidence + (1 - existing.confidence) * 0.4, 0, 1));
    existing.observations += 1;
    existing.updatedAt = nowIso(input.at);
    return { preference: existing, contradiction: null };
  }
  const rival = store.profile.find((p) => p.key === key);
  const preference = {
    key,
    value,
    confidence: round2(confidence),
    observations: 1,
    source: cleanText(input.source || 'explicit', 80),
    learnedAt: nowIso(input.at),
    updatedAt: nowIso(input.at),
  };
  store.profile.push(preference);
  return { preference, contradiction: rival ? { key, existing: rival.value, incoming: value } : null };
}

/** Confidence decays with age; a fresh observation restores it. */
function effectiveConfidence(preference, at) {
  const ageDays = Math.max(0, (new Date(nowIso(at)).getTime() - new Date(preference.updatedAt).getTime()) / 86400000);
  const decay = Math.pow(0.5, ageDays / 90); // 90-day half-life
  return round2(clamp(preference.confidence * decay, 0, 1));
}

function effectiveProfile(store, at) {
  const byKey = new Map();
  for (const p of store.profile) {
    const eff = effectiveConfidence(p, at);
    const current = byKey.get(p.key);
    if (!current || eff > current.effectiveConfidence) {
      byKey.set(p.key, { key: p.key, value: p.value, confidence: p.confidence, effectiveConfidence: eff, observations: p.observations, updatedAt: p.updatedAt });
    }
  }
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/* ------------------------------------------------------------------ */
/* recall search (BM25 over episodes, lessons, skills)                 */
/* ------------------------------------------------------------------ */

function searchMemory(store, query, options = {}) {
  validateStore(store);
  const limit = clamp(options.limit || 10, 1, 50);
  const docs = [];
  for (const ep of store.episodes) {
    docs.push({ type: 'episode', id: ep.id, title: ep.goal, text: `${ep.goal} ${ep.steps.join(' ')} ${ep.feedback} ${ep.tags.join(' ')}` });
  }
  for (const ls of store.lessons) {
    docs.push({ type: 'lesson', id: ls.id, title: ls.text.slice(0, 90), text: `${ls.text} ${ls.tags.join(' ')}` });
  }
  for (const sk of store.skills) {
    docs.push({ type: 'skill', id: sk.id, title: sk.name, text: `${sk.name} ${sk.description} ${sk.triggers.join(' ')} ${sk.steps.join(' ')}` });
  }
  const queryTokens = unique(tokenize(query));
  if (!queryTokens.length || !docs.length) return [];
  const tokenized = docs.map((d) => tokenize(d.text));
  const avgLen = tokenized.reduce((a, t) => a + t.length, 0) / tokenized.length || 1;
  const df = new Map();
  for (const tokens of tokenized) {
    for (const t of unique(tokens)) df.set(t, (df.get(t) || 0) + 1);
  }
  const k1 = 1.4;
  const b = 0.75;
  const scored = docs.map((doc, i) => {
    const tokens = tokenized[i];
    const freq = new Map();
    for (const t of tokens) freq.set(t, (freq.get(t) || 0) + 1);
    let score = 0;
    for (const qt of queryTokens) {
      const f = freq.get(qt) || 0;
      if (!f) continue;
      const idf = Math.log(1 + (docs.length - (df.get(qt) || 0) + 0.5) / ((df.get(qt) || 0) + 0.5));
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (tokens.length / avgLen))));
    }
    return { type: doc.type, id: doc.id, title: doc.title, score: round2(score) };
  });
  return scored.filter((r) => r.score > 0).sort((a, b2) => b2.score - a.score).slice(0, limit);
}

/* ------------------------------------------------------------------ */
/* nudges and growth report                                            */
/* ------------------------------------------------------------------ */

function nudges(store, options = {}) {
  validateStore(store);
  const at = nowIso(options.at);
  const out = [];
  const patterns = findPatterns(store);
  const draftedNames = new Set(store.skills.filter((s) => s.status !== 'retired').map((s) => s.name));
  for (const p of patterns.filter((x) => x.draftReady)) {
    const suggested = slugify((p.tags && p.tags[0]) || p.steps[0], 'learned-skill');
    if (!draftedNames.has(suggested)) {
      out.push({ kind: 'draft-skill', message: `Pattern "${p.steps.join(' -> ')}" succeeded ${p.successes} times. Draft it as a skill before the detail fades.`, patternId: p.id });
    }
  }
  for (const skill of store.skills) {
    if (skill.status === 'draft') out.push({ kind: 'evaluate-skill', message: `Skill "${skill.name}" is still a draft. Run an evaluation to move it to candidate.`, skillId: skill.id });
    if (skill.status === 'candidate' && skill.lastScore != null && skill.lastScore < 80) {
      out.push({ kind: 'improve-skill', message: `Skill "${skill.name}" scored ${skill.lastScore}/100. Improve it and evaluate again.`, skillId: skill.id });
    }
    if (skill.status === 'promoted' && skill.lastEvaluatedAt) {
      const ageDays = (new Date(at).getTime() - new Date(skill.lastEvaluatedAt).getTime()) / 86400000;
      if (ageDays > 30) out.push({ kind: 'recheck-skill', message: `Promoted skill "${skill.name}" has not been evaluated in ${Math.floor(ageDays)} days. Re-check it.`, skillId: skill.id });
    }
  }
  const failureTags = new Map();
  for (const ep of store.episodes.filter((e) => e.outcome === 'failure')) {
    for (const t of ep.tags) failureTags.set(t, (failureTags.get(t) || 0) + 1);
  }
  for (const [tag, count] of failureTags) {
    if (count >= 2) out.push({ kind: 'repeated-failure', message: `${count} failures are tagged "${tag}". Review those lessons before the next attempt.` });
  }
  const unreviewed = store.lessons.filter((l) => !l.reviewed).length;
  if (unreviewed >= 5) out.push({ kind: 'review-lessons', message: `${unreviewed} lessons are unreviewed. A short review keeps the memory trustworthy.` });
  for (const p of effectiveProfile(store, at)) {
    if (p.effectiveConfidence < 0.35) out.push({ kind: 'stale-preference', message: `Preference "${p.key}: ${p.value}" has faded to ${p.effectiveConfidence} confidence. Confirm it still holds.` });
  }
  return out;
}

function successRate(episodes) {
  if (!episodes.length) return null;
  return round2(episodes.filter((e) => e.outcome === 'success').length / episodes.length);
}

function growthReport(store, options = {}) {
  validateStore(store);
  const episodes = [...store.episodes].sort((a, b) => a.at.localeCompare(b.at));
  const half = Math.floor(episodes.length / 2);
  const firstHalf = half ? episodes.slice(0, half) : [];
  const secondHalf = half ? episodes.slice(half) : episodes;
  const skillsByStatus = {};
  for (const status of SKILL_STATUSES) skillsByStatus[status] = store.skills.filter((s) => s.status === status).length;
  const tagCounts = new Map();
  for (const ep of episodes) for (const t of ep.tags) tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
  const points = episodes.length * 2
    + store.lessons.filter((l) => l.reviewed).length * 3
    + skillsByStatus.candidate * 10
    + skillsByStatus.promoted * 25
    + store.profile.length * 4;
  const level = points >= 200 ? 'mentor' : points >= 100 ? 'practitioner' : points >= 40 ? 'apprentice' : points >= 10 ? 'sprout' : 'seed';
  return {
    generatedAt: nowIso(options.at),
    episodes: episodes.length,
    outcomes: {
      success: episodes.filter((e) => e.outcome === 'success').length,
      partial: episodes.filter((e) => e.outcome === 'partial').length,
      failure: episodes.filter((e) => e.outcome === 'failure').length,
    },
    successRate: successRate(episodes),
    trend: { firstHalf: successRate(firstHalf), secondHalf: successRate(secondHalf) },
    lessons: store.lessons.length,
    lessonsReviewed: store.lessons.filter((l) => l.reviewed).length,
    skills: store.skills.length,
    skillsByStatus,
    evaluations: store.evaluations.length,
    profileFacts: effectiveProfile(store, options.at).length,
    topTags: [...tagCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([tag, count]) => ({ tag, count })),
    patternsReady: findPatterns(store).filter((p) => p.draftReady).length,
    points,
    level,
  };
}

function reportMarkdown(store, options = {}) {
  const r = growthReport(store, options);
  const lines = [
    '# Growth report',
    '',
    `Generated: ${r.generatedAt}`,
    '',
    `- Level: **${r.level}** (${r.points} points)`,
    `- Episodes: ${r.episodes} (success ${r.outcomes.success}, partial ${r.outcomes.partial}, failure ${r.outcomes.failure})`,
    `- Success rate: ${r.successRate == null ? 'n/a' : r.successRate} (first half ${r.trend.firstHalf == null ? 'n/a' : r.trend.firstHalf}, second half ${r.trend.secondHalf == null ? 'n/a' : r.trend.secondHalf})`,
    `- Lessons: ${r.lessons} (${r.lessonsReviewed} reviewed)`,
    `- Skills: ${r.skills} (draft ${r.skillsByStatus.draft}, candidate ${r.skillsByStatus.candidate}, promoted ${r.skillsByStatus.promoted}, retired ${r.skillsByStatus.retired})`,
    `- Evaluations: ${r.evaluations}`,
    `- Profile facts: ${r.profileFacts}`,
    `- Patterns ready to draft: ${r.patternsReady}`,
    '',
    '## Top tags',
    '',
    ...(r.topTags.length ? r.topTags.map((t) => `- ${t.tag}: ${t.count}`) : ['- none yet']),
    '',
    '## Nudges',
    '',
    ...(nudges(store, options).map((n) => `- ${n.message}`).length
      ? nudges(store, options).map((n) => `- ${n.message}`)
      : ['- Nothing needs attention.']),
    '',
  ];
  return lines.join('\n');
}

/* ------------------------------------------------------------------ */
/* demo data                                                           */
/* ------------------------------------------------------------------ */

function demoStore() {
  const store = createStore();
  const releaseSteps = ['run the full test suite', 'check the changelog entry', 'tag the release', 'verify the published package'];
  addEpisode(store, { goal: 'Ship the 1.2 release', steps: releaseSteps, outcome: 'success', tags: ['release'], at: '2026-01-05T10:00:00Z' });
  addEpisode(store, { goal: 'Ship the 1.3 release', steps: releaseSteps, outcome: 'success', feedback: 'Tagging before verifying the package saved a re-release.', tags: ['release'], at: '2026-01-19T10:00:00Z' });
  addEpisode(store, { goal: 'Ship a hotfix release', steps: ['tag the release', 'verify the published package'], outcome: 'failure', feedback: 'Skipped the tests and shipped a broken build.', tags: ['release'], at: '2026-01-26T10:00:00Z' });
  addEpisode(store, { goal: 'Answer a support question about billing', steps: ['search past tickets', 'draft a reply', 'link the help article'], outcome: 'success', tags: ['support'], at: '2026-02-02T10:00:00Z' });
  addEpisode(store, { goal: 'Answer a support question about refunds', steps: ['search past tickets', 'draft a reply', 'link the help article'], outcome: 'success', tags: ['support'], at: '2026-02-03T10:00:00Z' });
  learnPreference(store, { key: 'reply-style', value: 'short and direct', confidence: 0.9, at: '2026-02-03T11:00:00Z' });
  learnPreference(store, { key: 'timezone', value: 'Asia/Dhaka', confidence: 0.95, at: '2026-02-03T11:00:00Z' });
  return store;
}

module.exports = {
  STORE_VERSION,
  OUTCOMES,
  SKILL_STATUSES,
  createStore,
  validateStore,
  loadStore,
  saveStore,
  redactSecrets,
  slugify,
  tokenize,
  addEpisode,
  extractLessons,
  reviewLesson,
  parseEpisodeTranscript,
  importTranscript,
  findPatterns,
  draftSkill,
  skillMarkdown,
  triggerMatch,
  evaluateSkill,
  promoteSkill,
  improveSkill,
  retireSkill,
  learnPreference,
  effectiveConfidence,
  effectiveProfile,
  searchMemory,
  nudges,
  growthReport,
  reportMarkdown,
  demoStore,
};
