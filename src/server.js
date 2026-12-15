'use strict';
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const gr2 = require('./gr2');

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1024 * 1024) { reject(new Error('request body too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try { return resolve(JSON.parse(raw)); } catch { return reject(new Error('invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

/**
 * Local studio server. Binds to 127.0.0.1 only: the store can hold
 * personal notes, so it is never exposed on the network by default.
 */
function createServer({ file }) {
  const indexHtml = path.join(__dirname, '..', 'public', 'index.html');
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const store = gr2.loadStore(file);
      const save = () => gr2.saveStore(file, store);

      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        const html = fs.readFileSync(indexHtml, 'utf8');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/state') {
        sendJson(res, 200, {
          report: gr2.growthReport(store),
          episodes: store.episodes.slice(-50).reverse(),
          lessons: store.lessons.slice(-50).reverse(),
          skills: store.skills,
          patterns: gr2.findPatterns(store),
          profile: gr2.effectiveProfile(store),
          nudges: gr2.nudges(store),
        });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/search') {
        sendJson(res, 200, gr2.searchMemory(store, url.searchParams.get('q') || ''));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/report.md') {
        res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' });
        res.end(gr2.reportMarkdown(store));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/episodes') {
        const body = await readBody(req);
        const result = gr2.addEpisode(store, body);
        save();
        sendJson(res, 201, result);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/draft') {
        const body = await readBody(req);
        const pattern = gr2.findPatterns(store).find((p) => p.id === body.patternId);
        if (!pattern) { sendJson(res, 404, { error: 'pattern not found' }); return; }
        const skill = gr2.draftSkill(store, pattern, { name: body.name });
        save();
        sendJson(res, 201, { skill, markdown: gr2.skillMarkdown(skill) });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/evaluate') {
        const body = await readBody(req);
        const evaluation = gr2.evaluateSkill(store, body.skillId, body.scenarios);
        save();
        sendJson(res, 200, evaluation);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/promote') {
        const body = await readBody(req);
        const skill = gr2.promoteSkill(store, body.skillId);
        save();
        sendJson(res, 200, skill);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/profile') {
        const body = await readBody(req);
        const result = gr2.learnPreference(store, body);
        save();
        sendJson(res, 201, result);
        return;
      }
      sendJson(res, 404, { error: 'not found' });
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
  });
}

function startServer({ file, port = 4173 } = {}) {
  const server = createServer({ file });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

module.exports = { createServer, startServer };
