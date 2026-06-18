'use strict';
/* 集成测试：起真 LSP 服务，走 stdio JSON-RPC，验证三种跳转。 */
const cp = require('child_process');
const path = require('path');
const fs = require('fs');
const { pathToFileURL, fileURLToPath } = require('url');

const fixtures = path.join(__dirname, 'fixtures');
const serverPath = process.argv[2] || path.join(__dirname, '..', 'dist', 'server.js');

const JAVA_MAPPER = path.join(fixtures, 'src/com/example/mapper/FooMapper.java');
const XML = path.join(fixtures, 'resources/mapper/FooMapper.xml');
const SERVICE = path.join(fixtures, 'src/com/example/service/FooService.java');

function findPos(file, needle, occurrence = 1) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    let idx = lines[i].indexOf(needle);
    while (idx !== -1) {
      count++;
      if (count === occurrence) { return { line: i, character: idx }; }
      idx = lines[i].indexOf(needle, idx + 1);
    }
  }
  throw new Error(`"${needle}" not found in ${file}`);
}

function lineText(file, line) {
  return (fs.readFileSync(file, 'utf8').split('\n')[line] || '');
}

const child = cp.spawn('node', [serverPath, '--stdio'], { stdio: ['pipe', 'pipe', 'inherit'] });
let buf = Buffer.alloc(0);
const pending = new Map();
let nextId = 1;

child.stdout.on('data', (d) => {
  buf = Buffer.concat([buf, d]);
  for (;;) {
    const headerEnd = buf.indexOf('\r\n\r\n');
    if (headerEnd === -1) { break; }
    const header = buf.slice(0, headerEnd).toString();
    const m = /Content-Length: (\d+)/i.exec(header);
    if (!m) { buf = buf.slice(headerEnd + 4); continue; }
    const len = parseInt(m[1], 10);
    const start = headerEnd + 4;
    if (buf.length < start + len) { break; }
    const body = buf.slice(start, start + len).toString();
    buf = buf.slice(start + len);
    let msg;
    try { msg = JSON.parse(body); } catch (e) { continue; }
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});

function send(obj) {
  const s = JSON.stringify(obj);
  child.stdin.write(`Content-Length: ${Buffer.byteLength(s)}\r\n\r\n${s}`);
}
function request(method, params) {
  const id = nextId++;
  return new Promise((res) => { pending.set(id, res); send({ jsonrpc: '2.0', id, method, params }); });
}
function notify(method, params) { send({ jsonrpc: '2.0', method, params }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function definition(file, pos) {
  const resp = await request('textDocument/definition', {
    textDocument: { uri: pathToFileURL(file).toString() },
    position: pos,
  });
  return resp.result;
}

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name}  ${detail || ''}`); }
}

function asArray(r) { return !r ? [] : (Array.isArray(r) ? r : [r]); }

async function main() {
  const rootUri = pathToFileURL(fixtures).toString();
  await request('initialize', {
    processId: process.pid, rootUri,
    workspaceFolders: [{ uri: rootUri, name: 'fixtures' }],
    capabilities: {},
  });
  notify('initialized', {});
  await sleep(400);

  // 1) Java 接口方法声明 -> XML <select id>
  {
    const pos = findPos(JAVA_MAPPER, 'page');
    const locs = asArray(await definition(JAVA_MAPPER, pos));
    const hit = locs.find((l) => l.uri.endsWith('FooMapper.xml'));
    check('Java 方法声明 page → XML', !!hit && /id="page"/.test(lineText(XML, hit.range.start.line)),
      JSON.stringify(locs));
  }

  // 2) XML <select id="page"> -> Java 接口方法
  {
    const pos = findPos(XML, 'page'); // 第一个 page 就在 id="page"
    const locs = asArray(await definition(XML, pos));
    const hit = locs.find((l) => l.uri.endsWith('FooMapper.java'));
    check('XML id=page → Java 方法', !!hit && /\bpage\s*\(/.test(lineText(JAVA_MAPPER, hit.range.start.line)),
      JSON.stringify(locs));
  }

  // 3) 调用处 fooMapper.page(...) -> XML（变量名→类型名 启发式）
  {
    const pos = findPos(SERVICE, 'page'); // fooMapper.page 里的 page
    const locs = asArray(await definition(SERVICE, pos));
    const hit = locs.find((l) => l.uri.endsWith('FooMapper.xml'));
    check('调用处 fooMapper.page → XML', !!hit && /id="page"/.test(lineText(XML, hit.range.start.line)),
      JSON.stringify(locs));
  }

  // 4) XML namespace 上 -> 接口声明
  {
    const pos = findPos(XML, 'FooMapper', 1); // namespace="...FooMapper"
    const locs = asArray(await definition(XML, pos));
    const hit = locs.find((l) => l.uri.endsWith('FooMapper.java'));
    check('XML namespace → 接口声明', !!hit && /interface\s+FooMapper/.test(lineText(JAVA_MAPPER, hit.range.start.line)),
      JSON.stringify(locs));
  }

  child.kill();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); child.kill(); process.exit(1); });
