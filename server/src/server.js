'use strict';
/**
 * MyBatis Navigator Language Server
 *
 * 在 Java Mapper 接口方法 与 MyBatis XML 的 <select|insert|update|delete|sql id="...">
 * 之间提供双向「跳转到定义」。匹配键 = namespace(接口全限定名) + id(方法名)。
 *
 * v0.1 用轻量正则索引（非完整语法树），覆盖绝大多数常规写法；多行方法签名等边角不保证。
 */

const {
  createConnection,
  TextDocuments,
  ProposedFeatures,
  TextDocumentSyncKind,
} = require('vscode-languageserver/node');
const { TextDocument } = require('vscode-languageserver-textdocument');
const fs = require('fs');
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);

const STATEMENT_TAGS = ['select', 'insert', 'update', 'delete', 'sql'];
const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'target', 'build', 'dist', 'out',
  '.idea', '.gradle', '.mvn', '.venv', 'venv', '__pycache__', '.settings',
]);
const MAX_FILES = 60000; // 安全上限，避免超大仓爆内存

// ---- 索引 ----
// key=`${namespace}#${id}` -> { uri, line, character }
const xmlByKey = new Map();
// fqn -> { uri, simpleName, methods: Map(name -> {line,character}), declLine, declChar }
const javaByFqn = new Map();
// simpleName -> Set(fqn)
const simpleNameToFqn = new Map();
// 反向：uri -> 该文件贡献的 keys / fqn，便于增量重建
const xmlKeysByUri = new Map();
const fqnByUri = new Map();

function offsetToPos(text, offset) {
  let line = 0;
  let last = 0;
  for (let i = 0; i < offset; i++) {
    if (text.charCodeAt(i) === 10) { line++; last = i + 1; }
  }
  return { line, character: offset - last };
}

function addSimpleName(simpleName, fqn) {
  let set = simpleNameToFqn.get(simpleName);
  if (!set) { set = new Set(); simpleNameToFqn.set(simpleName, set); }
  set.add(fqn);
}

function removeUriFromIndex(uri) {
  const keys = xmlKeysByUri.get(uri);
  if (keys) {
    for (const k of keys) { xmlByKey.delete(k); }
    xmlKeysByUri.delete(uri);
  }
  const fqn = fqnByUri.get(uri);
  if (fqn) {
    const entry = javaByFqn.get(fqn);
    if (entry && entry.uri === uri) {
      javaByFqn.delete(fqn);
      const set = simpleNameToFqn.get(entry.simpleName);
      if (set) { set.delete(fqn); if (set.size === 0) { simpleNameToFqn.delete(entry.simpleName); } }
    }
    fqnByUri.delete(uri);
  }
}

function indexXml(uri, text) {
  if (!/<mapper\b/.test(text)) { return; }
  const nsMatch = text.match(/<mapper\b[^>]*\bnamespace\s*=\s*"([^"]+)"/);
  if (!nsMatch) { return; }
  const namespace = nsMatch[1].trim();
  const keys = [];
  const re = new RegExp(
    '<(' + STATEMENT_TAGS.join('|') + ')\\b[^>]*?\\bid\\s*=\\s*"([^"]+)"',
    'g'
  );
  let m;
  while ((m = re.exec(text)) !== null) {
    const id = m[2];
    // 定位 id 值在整段文本里的偏移
    const idAttrOffset = m.index + m[0].lastIndexOf('"' + id + '"') + 1;
    const pos = offsetToPos(text, idAttrOffset);
    const key = namespace + '#' + id;
    xmlByKey.set(key, { uri, line: pos.line, character: pos.character });
    keys.push(key);
  }
  xmlKeysByUri.set(uri, keys);
}

function indexJava(uri, text) {
  const pkgMatch = text.match(/\bpackage\s+([\w.]+)\s*;/);
  const pkg = pkgMatch ? pkgMatch[1] : '';
  const ifMatch = text.match(/\binterface\s+(\w+)/);
  if (!ifMatch) { return; }
  const simpleName = ifMatch[1];
  const fqn = pkg ? pkg + '.' + simpleName : simpleName;
  const declPos = offsetToPos(text, ifMatch.index + ifMatch[0].indexOf(simpleName));

  const methods = new Map();
  const lines = text.split('\n');
  const ifLine = declPos.line;
  for (let i = ifLine; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();
    if (!line || line.startsWith('//') || line.startsWith('*') || line.startsWith('/*') || line.startsWith('@')) {
      continue;
    }
    // 单行方法声明：以 ); 结尾、含一对括号、不是控制语句
    if (!/\)\s*;\s*$/.test(line)) { continue; }
    if (/\b(if|for|while|switch|return|new)\b/.test(line)) { continue; }
    const mm = /(\w+)\s*\(/.exec(raw);
    if (!mm) { continue; }
    const name = mm[1];
    if (name === 'interface' || name === 'class') { continue; }
    methods.set(name, { line: i, character: mm.index });
  }

  javaByFqn.set(fqn, {
    uri, simpleName, methods,
    declLine: declPos.line, declChar: declPos.character,
  });
  fqnByUri.set(uri, fqn);
  addSimpleName(simpleName, fqn);
}

function indexFile(filePath) {
  let text;
  try { text = fs.readFileSync(filePath, 'utf8'); } catch (e) { return; }
  const uri = pathToFileURL(filePath).toString();
  removeUriFromIndex(uri);
  if (filePath.endsWith('.java')) { indexJava(uri, text); }
  else if (filePath.endsWith('.xml')) { indexXml(uri, text); }
}

function walk(dir, count) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return count; }
  for (const ent of entries) {
    if (count.n >= MAX_FILES) { return count; }
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) { continue; }
      walk(full, count);
    } else if (ent.isFile()) {
      if (ent.name.endsWith('.java') || ent.name.endsWith('.xml')) {
        count.n++;
        indexFile(full);
      }
    }
  }
  return count;
}

function reindexWorkspace(roots) {
  xmlByKey.clear(); javaByFqn.clear(); simpleNameToFqn.clear();
  xmlKeysByUri.clear(); fqnByUri.clear();
  const count = { n: 0 };
  for (const root of roots) { walk(root, count); }
  connection.console.log(
    `[mybatis-navigator] indexed ${count.n} files; ` +
    `${javaByFqn.size} interfaces, ${xmlByKey.size} statements`
  );
}

// ---- 文本辅助 ----
function wordAt(lineText, character) {
  const isWord = (c) => /[A-Za-z0-9_$]/.test(c);
  if (character > lineText.length) { character = lineText.length; }
  let start = character;
  let end = character;
  while (start > 0 && isWord(lineText[start - 1])) { start--; }
  while (end < lineText.length && isWord(lineText[end])) { end++; }
  if (start === end) { return null; }
  return { word: lineText.slice(start, end), start, end };
}

function receiverBefore(lineText, wordStart) {
  // 形如 receiver.method —— 取 word 前一个 '.' 之前的标识符
  let i = wordStart - 1;
  if (i < 0 || lineText[i] !== '.') { return null; }
  i--;
  let end = i + 1;
  while (i >= 0 && /[A-Za-z0-9_$]/.test(lineText[i])) { i--; }
  const recv = lineText.slice(i + 1, end);
  return recv || null;
}

function capitalize(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

function loc(entry) {
  return {
    uri: entry.uri,
    range: {
      start: { line: entry.line, character: entry.character },
      end: { line: entry.line, character: entry.character },
    },
  };
}

function currentNamespace(text) {
  const m = text.match(/<mapper\b[^>]*\bnamespace\s*=\s*"([^"]+)"/);
  return m ? m[1].trim() : null;
}

function currentJavaFqn(text) {
  const pkgMatch = text.match(/\bpackage\s+([\w.]+)\s*;/);
  const pkg = pkgMatch ? pkgMatch[1] : '';
  const ifMatch = text.match(/\binterface\s+(\w+)/);
  if (!ifMatch) { return null; }
  return pkg ? pkg + '.' + ifMatch[1] : ifMatch[1];
}

// ---- LSP ----
connection.onInitialize((params) => {
  const roots = [];
  if (params.workspaceFolders) {
    for (const f of params.workspaceFolders) { roots.push(fileURLToPath(f.uri)); }
  } else if (params.rootUri) {
    roots.push(fileURLToPath(params.rootUri));
  } else if (params.rootPath) {
    roots.push(params.rootPath);
  }
  global.__roots = roots;
  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      definitionProvider: true,
    },
  };
});

connection.onInitialized(() => {
  reindexWorkspace(global.__roots || []);
});

documents.onDidSave((e) => {
  const fp = fileURLToPath(e.document.uri);
  indexFile(fp);
});
documents.onDidOpen((e) => {
  const fp = fileURLToPath(e.document.uri);
  indexFile(fp);
});

connection.onDefinition((params) => {
  const doc = documents.get(params.textDocument.uri);
  // 用打开的缓冲内容优先，否则读磁盘
  let text;
  if (doc) { text = doc.getText(); }
  else {
    try { text = fs.readFileSync(fileURLToPath(params.textDocument.uri), 'utf8'); }
    catch (e) { return null; }
  }
  const lines = text.split('\n');
  const lineText = lines[params.position.line] || '';
  const w = wordAt(lineText, params.position.character);
  if (!w) { return null; }
  const word = w.word;
  const uri = params.textDocument.uri;
  const isXml = uri.endsWith('.xml');
  const results = [];
  const seen = new Set();
  const push = (l) => {
    const k = l.uri + ':' + l.range.start.line + ':' + l.range.start.character;
    if (!seen.has(k)) { seen.add(k); results.push(l); }
  };

  if (isXml) {
    const ns = currentNamespace(text);
    if (!ns) { return null; }
    const entry = javaByFqn.get(ns);
    if (!entry) { return null; }
    // 光标在 namespace 属性值里 -> 跳接口声明
    const inNamespace = /\bnamespace\s*=\s*"[^"]*$/.test(lineText.slice(0, w.start));
    if (inNamespace) {
      push(loc({ uri: entry.uri, line: entry.declLine, character: entry.declChar }));
      return results;
    }
    // 否则当作 statement id -> 接口方法（找不到同名方法则跳接口声明）
    const mpos = entry.methods.get(word);
    if (mpos) { push(loc({ uri: entry.uri, line: mpos.line, character: mpos.character })); }
    else { push(loc({ uri: entry.uri, line: entry.declLine, character: entry.declChar })); }
    return results.length ? results : null;
  }

  // Java 侧
  const candidates = [];
  const selfFqn = currentJavaFqn(text);
  if (selfFqn) { candidates.push(selfFqn); }
  const recv = receiverBefore(lineText, w.start);
  if (recv) {
    const typeName = capitalize(recv);
    const set = simpleNameToFqn.get(typeName);
    if (set) { for (const f of set) { candidates.push(f); } }
  }
  // 候选 FQN 命中 xml
  for (const fqn of candidates) {
    const xml = xmlByKey.get(fqn + '#' + word);
    if (xml) { push(loc(xml)); }
  }
  // 兜底：任意 namespace 下存在 id==word 的 statement（避免漏，多结果由用户选）
  if (results.length === 0) {
    for (const [key, val] of xmlByKey) {
      if (key.endsWith('#' + word)) { push(loc(val)); }
    }
  }
  return results.length ? results : null;
});

documents.listen(connection);
connection.listen();
