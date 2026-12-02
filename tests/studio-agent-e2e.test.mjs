/**
 * End-to-end test of the Studio agent: a real HTTP model endpoint (an
 * OpenAI-compatible SSE server bound to 127.0.0.1) drives the real route, the
 * real protocol parser and the real SQLite storage. No mocks inside the app.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'nxs-agent-'));
process.env.STUDIO_DB_PATH = join(dir, 'studio.sqlite');
process.env.STUDIO_DEV_AUTH = '1';
process.env.STUDIO_LOCAL_EXEC = '1';
// Use the local deterministic OpenAI-compatible test server, never public keyless providers.
process.env.STUDIO_ALLOW_KEYLESS = '0';
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;

/* --------------------------- fake model server --------------------------- */
const PLAN = {
  title: 'Counter app',
  summary: 'A tiny counter built by the test model.',
  stack: 'static',
  features: ['increment', 'reset'],
  files: [{ path: 'index.html', purpose: 'markup' }, { path: 'app.js', purpose: 'logic' }, { path: 'style.css', purpose: 'styles' }],
  steps: ['plan', 'write', 'run'],
};

function sse(res, chunks) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  let i = 0;
  const tick = () => {
    if (i >= chunks.length) { res.write('data: [DONE]\n\n'); res.end(); return; }
    const piece = chunks[i++];
    // split into small frames so the client exercises real streaming
    const step = Math.ceil(piece.length / 3);
    for (let j = 0; j < piece.length; j += step) {
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: piece.slice(j, j + step) } }] }) + '\n\n');
    }
    setTimeout(tick, 5);
  };
  tick();
}

const captured = [];

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    let body = {};
    try { body = JSON.parse(raw || '{}'); } catch { /* ignore */ }
    captured.push(body);
    const last = body.messages?.at(-1)?.content || '';
    if (/produce a build plan/.test(last)) {
      sse(res, [`Here is the plan.\n<plan>${JSON.stringify(PLAN)}</plan>\n<message>خطة جاهزة: تطبيق عدّاد صغير.</message>`]);
    } else if (/npm tool with dependencies/.test(last)) {
      /* a build that declares dependencies — the route must really install them */
      sse(res, [
        `<plan>${JSON.stringify({ title: 'Node tool', summary: 's', stack: 'node', files: [{ path: 'package.json' }, { path: 'index.js' }] })}</plan>`,
        '<file path="package.json">{"name":"node-tool","version":"1.0.0","dependencies":{"left-pad":"1.3.0"}}</file>',
        '<file path="index.js">const pad = require("left-pad"); console.log(pad("x", 3));</file>',
        '<message>أداة جاهزة.</message>',
      ]);
    } else if (/Start this answer with one <plan>/.test(last)) {
      /* direct mode: the plan travels inside the first create answer */
      sse(res, [
        `<plan>${JSON.stringify({ title: 'Two files', summary: 's', stack: 'static', files: [{ path: 'index.html' }, { path: 'style.css' }] })}</plan>`,
        '<file path="index.html"><!doctype html><h1>direct</h1></file>',
      ]);
    } else if (/TASK: long-form writing/.test(last)) {
      if (process.env.FAKE_TEXT_CUT === '1') {
        /* one whole section lands, the next one is cut mid-sentence */
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        const NL = String.fromCharCode(10);
        const cutBody = '<file path="article.md"># مقال' + NL + NL + 'نص القسم الأول.</file>' + NL + '<file path="article.md" append>القسم الثاني بلا نهاية';
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: cutBody } }] }) + NL + NL);
        setTimeout(() => { try { res.destroy(); } catch { /* gone */ } }, 40);
        return;
      }
      if (/already|append/i.test(last)) {
        sse(res, ['<file path="article.md" append>## القسم الثاني\n\nنص القسم الثاني.</file>']);
      } else {
        sse(res, ['<file path="article.md"># مقال\n\nنص القسم الأول.</file>']);
      }
    } else if (/FILES TO WRITE IN THIS REQUEST/.test(last)) {
      // only hand back the files the prompt says are missing (the real contract)
      if (/- index\.html/.test(last)) {
        sse(res, [`<file path="index.html"><!doctype html><html><body><div id="n">0</div><button id="b">+1</button><script src="app.js"></script><link rel="stylesheet" href="style.css"></body></html></file>`]);
      } else {
        sse(res, ['<file path="app.js">let n=0;document.getElementById("b").onclick=()=>{n+=1;document.getElementById("n").textContent=n};</file>\n<file path="style.css">body{font-family:sans-serif}</file>\n<message>اكتمل المشروع.</message>']);
      }
    } else if (/CUT MID STREAM/.test(last)) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '<file path="half.html"><h1>kept</h1></file>\n<file path="never.html">' } }] })}\n\n`);
      setTimeout(() => { try { res.destroy(); } catch { /* gone */ } }, 40);
    } else if (/modify the existing project/.test(last)) {
      sse(res, ['<file path="style.css">body{font-family:system-ui;background:#0b0d12;color:#fff}</file>\n<message>تم تغيير الخلفية.</message>']);
    } else {
      sse(res, ['<message>ok</message>']);
    }
  });
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
process.env.STUDIO_AI_BASE_URL = `http://127.0.0.1:${port}/v1`;
process.env.STUDIO_AI_KEY = 'test-key';
process.env.STUDIO_AI_MODEL = 'fake-model';
process.env.STUDIO_SECRET = 'test-secret';

const { studioAgentStream } = await import('../api/_lib/studio/routes.js');
const { createProject, getProject, listMessages, listRevisions } = await import('../api/_lib/studio/projects.js');

/* ------------------------------ fake req/res ----------------------------- */
function fakeReq() {
  return { method: 'POST', headers: {}, body: {}, on() {}, once() {} };
}
function fakeRes() {
  const chunks = [];
  return {
    statusCode: 200,
    headersSent: false,
    headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    flushHeaders() { this.headersSent = true; },
    write(c) { chunks.push(String(c)); this.headersSent = true; return true; },
    end() { this.ended = true; },
    on() {},
    get text() { return chunks.join(''); },
  };
}

function events(text) {
  return text.split('\n\n')
    .map((frame) => {
      const e = /^event: (.*)$/m.exec(frame);
      const d = /^data: (.*)$/m.exec(frame);
      if (!e || !d) return null;
      try { return { event: e[1], data: JSON.parse(d[1]) }; } catch { return null; }
    })
    .filter(Boolean);
}

test('the agent plans, streams files, persists them and versions the result', async () => {
  const project = await createProject('dev', { name: 'Counter app' });

  /* 1) plan */
  const resPlan = fakeRes();
  await studioAgentStream(fakeReq(), resPlan, { projectId: project.id, mode: 'plan', message: 'build a counter' });
  const planEvents = events(resPlan.text);
  assert.ok(planEvents.some((e) => e.event === 'status'), 'a status frame opens the run');
  const planFrame = planEvents.find((e) => e.event === 'plan');
  assert.equal(planFrame.data.plan.title, 'Counter app');
  const donePlan = planEvents.find((e) => e.event === 'done');
  assert.deepEqual(donePlan.data.missing.sort(), ['app.js', 'index.html', 'style.css']);

  let stored = await getProject('dev', project.id);
  assert.equal(stored.plan.title, 'Counter app');
  assert.equal(stored.name, 'Counter app', 'an untitled project takes the plan title');

  /* 2) create — two rounds, exactly like the client drives it */
  const res1 = fakeRes();
  await studioAgentStream(fakeReq(), res1, { projectId: project.id, mode: 'create', message: 'build a counter' });
  const ev1 = events(res1.text);
  const fileFrames = ev1.filter((e) => e.event === 'file');
  assert.equal(fileFrames[0].data.path, 'index.html');
  assert.equal(fileFrames[0].data.saved, true, 'a finished file is reported as stored immediately');
  const done1 = ev1.find((e) => e.event === 'done');
  assert.ok(done1.data.savedDuringRun >= 1, 'write-through persisted during the stream');
  assert.equal(done1.data.pending, 2, 'the remaining files are queued for the next round');
  assert.match(fileFrames[0].data.content, /<button id="b">/, 'file content arrives complete');

  const res2 = fakeRes();
  await studioAgentStream(fakeReq(), res2, { projectId: project.id, mode: 'create', message: 'build a counter' });
  const ev2 = events(res2.text);
  assert.ok(ev2.filter((e) => e.event === 'file').length >= 2);
  const done2 = ev2.find((e) => e.event === 'done');
  assert.equal(done2.data.missing.length, 0, 'the plan is complete');

  stored = await getProject('dev', project.id);
  assert.deepEqual(Object.keys(stored.files).sort(), ['app.js', 'index.html', 'style.css']);
  assert.match(stored.files['app.js'], /onclick/);
  assert.equal(stored.stack, 'static');
  assert.equal(stored.entry, 'index.html');
  assert.equal(stored.status, 'ready');

  const messages = await listMessages('dev', project.id);
  assert.ok(messages.some((m) => m.role === 'user' && m.text === 'build a counter'));
  assert.ok(messages.some((m) => m.role === 'assistant' && m.kind === 'plan'));
  assert.ok(messages.some((m) => m.role === 'assistant' && m.kind === 'files'));

  const revisions = await listRevisions('dev', project.id);
  assert.ok(revisions.length >= 2, 'each build keeps a restore point');

  /* 3) edit an existing project */
  const resEdit = fakeRes();
  await studioAgentStream(fakeReq(), resEdit, { projectId: project.id, mode: 'edit', message: 'dark background please', selectedFile: 'style.css' });
  const edited = await getProject('dev', project.id);
  assert.match(edited.files['style.css'], /background:#0b0d12/);
  assert.match(edited.files['index.html'], /<button id="b">/, 'unchanged files are preserved');
  assert.match(events(resEdit.text).find((e) => e.event === 'done').data.message, /تم/);
});

test('a connection cut mid-answer keeps the files that already streamed', async () => {
  const project = await createProject('dev', { name: 'Cut test' });
  const res = fakeRes();
  await studioAgentStream(fakeReq(), res, { projectId: project.id, mode: 'create', message: 'CUT MID STREAM please' });
  const list = events(res.text);
  assert.ok(list.some((e) => e.event === 'file' && e.data.path === 'half.html'), 'the finished file streamed');
  assert.ok(list.some((e) => e.event === 'error'), 'the failure is reported, not hidden');

  const stored = await getProject('dev', project.id);
  assert.equal(stored.files['half.html'], '<h1>kept</h1>', 'the finished file survived the cut');
  assert.ok(!('never.html' in stored.files), 'an incomplete file is never stored as if it were complete');
});

test('a failing provider surfaces a typed error and writes no files', async () => {
  const project = await createProject('dev', { name: 'Broken' });
  const saved = process.env.STUDIO_AI_BASE_URL;
  process.env.STUDIO_AI_BASE_URL = 'http://127.0.0.1:1/v1';   // nothing listens here
  try {
    const res = fakeRes();
    await studioAgentStream(fakeReq(), res, { projectId: project.id, mode: 'plan', message: 'hi' });
    const list = events(res.text);
    const err = list.find((e) => e.event === 'error');
    assert.ok(err, 'an error frame is emitted');
    assert.match(String(err.data.detail), /gateway|network/i);
    const stored = await getProject('dev', project.id);
    assert.deepEqual(stored.files, {});
    const msgs = await listMessages('dev', project.id);
    assert.ok(msgs.some((m) => m.role === 'error'), 'the failure is recorded in the chat log');
  } finally {
    process.env.STUDIO_AI_BASE_URL = saved;
  }
});

test.after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

test('direct mode skips the plan request and still tracks what is missing', async () => {
  const project = await createProject('dev', { name: 'Direct app' });
  const res = fakeRes();
  await studioAgentStream(fakeReq(), res, { projectId: project.id, mode: 'create', message: 'a direct app', buildMode: 'direct' });
  const list = events(res.text);
  const done = list.find((e) => e.event === 'done');
  assert.equal(done.data.buildMode, 'direct');
  assert.ok(list.some((e) => e.event === 'plan'), 'the plan arrives with the first files');
  assert.equal(done.data.pending, 1, 'style.css is still missing, so the client keeps going');
  const stored = await getProject('dev', project.id);
  assert.ok(stored.plan && stored.plan.files.length === 2, 'the plan is stored from that answer');
});

test('a build that declares npm dependencies really installs them (once per dependency set)', async () => {
  const project = await createProject('dev', { name: 'Node tool' });
  const res = fakeRes();
  await studioAgentStream(fakeReq(), res, {
    projectId: project.id, mode: 'create', message: 'npm tool with dependencies', buildMode: 'direct',
  });
  const list = events(res.text);
  const done = list.find((e) => e.event === 'done');

  /* the install really ran: status frame, streamed logs, recorded result */
  assert.ok(list.some((e) => e.event === 'status' && e.data.step === 'install'), 'an install status frame is sent');
  const logs = list.filter((e) => e.event === 'log').map((e) => e.data.text).join('');
  assert.ok(/npm install/.test(logs), 'the install command is streamed to the client');
  assert.ok(/added \d+ package/.test(logs) || /up to date/.test(logs), 'npm really produced output');
  assert.equal(done.data.install?.ran, true);
  assert.equal(done.data.install?.exitCode, 0);

  /* the fingerprint is stored so the next identical build does not reinstall */
  const stored = await getProject('dev', project.id);
  assert.equal(stored.meta?.deps, 'left-pad@1.3.0', 'the installed dependency set is remembered');

  const again = fakeRes();
  await studioAgentStream(fakeReq(), again, {
    projectId: project.id, mode: 'continue', message: 'npm tool with dependencies', buildMode: 'direct',
  });
  const againDone = events(again.text).find((e) => e.event === 'done');
  assert.ok(!againDone.data.install, 'unchanged dependencies are not installed again');
  try { rmSync(join(process.cwd(), '.nexora', 'studio', 'work', String(project.id)), { recursive: true, force: true }); } catch { /* fine */ }
}, 120_000);

test('long-text mode appends the next section to the same file', async () => {
  const project = await createProject('dev', { name: 'Article' });
  const first = fakeRes();
  await studioAgentStream(fakeReq(), first, {
    projectId: project.id, mode: 'create', message: 'write an article', buildMode: 'text', textPath: 'article.md', part: 1, parts: 2,
  });
  const firstFiles = events(first.text).filter((e) => e.event === 'file');
  assert.equal(firstFiles.length, 1);
  assert.equal(firstFiles[0].data.append, false);

  const second = fakeRes();
  await studioAgentStream(fakeReq(), second, {
    projectId: project.id, mode: 'continue', message: 'write an article', buildMode: 'text', textPath: 'article.md', part: 2, parts: 2,
  });
  const secondFiles = events(second.text).filter((e) => e.event === 'file');
  assert.equal(secondFiles[0].data.append, true, 'the second section is an append');
  assert.equal(secondFiles[0].data.content.includes('نص القسم الثاني'), true);

  const stored = await getProject('dev', project.id);
  assert.equal(stored.files['article.md'], '# مقال\n\nنص القسم الأول.\n\n## القسم الثاني\n\nنص القسم الثاني.',
    'both sections live in one file, separated by a blank line');
});

test('an attached image reaches the provider in its own image format', async () => {
  const project = await createProject('dev', { name: 'From a screenshot' });
  captured.length = 0;
  const png = 'iVBORw0KGgoAAAANSUhEUg==';
  const res = fakeRes();
  await studioAgentStream(fakeReq(), res, {
    projectId: project.id,
    mode: 'create',
    message: 'copy this design',
    buildMode: 'direct',
    images: [{ mime: 'image/png', data: png }, { mime: 'image/svg+xml', data: png }, { mime: 'image/png', data: 'not base64!!' }],
  });
  /* round 7: when a create answer carries no <file> tag a corrective retry
     follows with a plain-text message — the image always rides the call whose
     last message is content parts, so target that one, not the last call */
  const call = captured.find((c) => Array.isArray(c.messages?.at(-1)?.content));
  assert.ok(call, 'the OpenAI-compatible call uses content parts');
  const last = call.messages[call.messages.length - 1];
  const imageParts = last.content.filter((p) => p.type === 'image_url');
  assert.equal(imageParts.length, 1, 'only the valid PNG survives sanitising');
  assert.equal(imageParts[0].image_url.url, `data:image/png;base64,${png}`);
  assert.ok(last.content.some((p) => p.type === 'text' && /attached 1 image/.test(p.text)), 'the prompt mentions the image');
});

test('an attached Drive document is read by the model as part of the prompt', async () => {
  const project = await createProject('dev', { name: 'From a brief' });
  captured.length = 0;
  const res = fakeRes();
  await studioAgentStream(fakeReq(), res, {
    projectId: project.id,
    mode: 'create',
    message: 'build the page described in the brief',
    buildMode: 'direct',
    docs: [
      { name: 'Brief', url: 'https://docs.google.com/document/d/1', text: 'Headline: أهلاً — lamp shop, tone warm.' },
      { name: 'Ignored binary', url: 'javascript:x', text: '' },
      { name: 'Second', text: 'Sections: hero, grid, footer.' },
    ],
  });

  const call = captured[captured.length - 1];
  const prompt = call.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
  assert.match(prompt, /Reference material/, 'the prompt carries a reference section');
  assert.match(prompt, /lamp shop, tone warm/, 'the document text reaches the model');
  assert.match(prompt, /Sections: hero, grid, footer/, 'a second document is included too');
  assert.ok(!prompt.includes('Ignored binary'), 'an empty document is not sent');

  const frames = events(res.text);
  assert.ok(frames.some((f) => f.event === 'status' && f.data.docs === 2), 'the run reports the attached documents');
});

test('a cut long-form run keeps the finished section and resumes by appending', async () => {
  const project = await createProject('dev', { name: 'Article' });
  process.env.FAKE_TEXT_CUT = '1';
  let res = fakeRes();
  try {
    await studioAgentStream(fakeReq(), res, {
      projectId: project.id, mode: 'create', buildMode: 'text', message: 'write a long article about lamps',
    });
  } finally {
    delete process.env.FAKE_TEXT_CUT;
  }

  /* the section that finished is on disk, the cut one is not half-written */
  let stored = await getProject('dev', project.id);
  assert.ok(stored.files['article.md'], 'the finished section was saved during the run');
  assert.match(stored.files['article.md'], /نص القسم الأول/);
  assert.ok(!stored.files['article.md'].includes('بلا نهاية'), 'an unfinished sentence is not written as content');

  /* resuming appends the next section to the same file */
  res = fakeRes();
  await studioAgentStream(fakeReq(), res, {
    projectId: project.id, mode: 'continue', buildMode: 'text', message: 'write a long article about lamps',
  });
  stored = await getProject('dev', project.id);
  assert.match(stored.files['article.md'], /نص القسم الأول[\s\S]*نص القسم الثاني/, 'the second section follows the first');
});
