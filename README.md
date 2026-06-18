# MyBatis Navigator for Zed

A [Zed](https://zed.dev) extension that brings IntelliJ **MyBatisX**-style navigation between
Java **Mapper interface methods** and their **MyBatis XML statements**
(`<select>` / `<insert>` / `<update>` / `<delete>` / `<sql>`).

Zed extensions cannot add editor navigation directly, so this ships a small **language server**
that answers *Go to Definition* by matching `namespace` (the Mapper interface's fully-qualified
name) + statement `id` (the method name). The Rust extension is just a thin wrapper that runs it.

## Features (v0.1)

- **Mapper method → XML**: *Go to Definition* on a method in a `XxxMapper` interface jumps to the
  matching `<select id="...">` in the XML.
- **XML → Mapper method**: *Go to Definition* on a statement `id` jumps back to the interface method.
- **Call site → XML**: *Go to Definition* on `fooMapper.page(...)` jumps to the XML, using the
  `variableName → TypeName` convention (`fooMapper` → `FooMapper`).
- **XML `namespace` → interface**: jumps to the interface declaration.

## Requirements

- **Node.js** on your `PATH` (the language server runs on Node; the extension finds it via `node`).
- The **Java** and **XML** language extensions installed in Zed (this LSP attaches to both).

## Install

### From source (dev extension)

1. Clone this repo.
2. In Zed: `Cmd-Shift-P` → **`zed: install dev extension`** → pick this folder.
   Zed compiles the Rust wrapper (needs `rustup` + a `wasm32-wasip*` target).
3. Open a Maven/Gradle project that has MyBatis mappers, trust the worktree, and use
   **Go to Definition** (`F12`, or `Cmd`-click) on a mapper method or XML `id`.

## How it works

```
fooMapper.page(q)            <select id="page" ...>
      │  Go to Definition          ▲
      ▼                            │  Go to Definition
WorkCheckMapper.page()  ◀──────────┘
   namespace = cn...WorkCheckMapper        id = page
```

The bundled server (`server/dist/server.js`) scans the workspace for `*.java` interfaces and
`*.xml` mappers, builds an index keyed by `namespace#id`, and serves `textDocument/definition`.
It re-indexes a file on open/save. Definition results are merged with the Java LSP's, so you may
see both the interface method and the XML statement — pick the one you want.

## Limitations (v0.1)

- Indexing is regex-based (not a full parser). Single-line method declarations are matched;
  unusual multi-line signatures may be missed.
- Call-site resolution relies on the `xxxMapper`/`XxxMapper` naming convention (no type inference).
- No hover / completion / diagnostics yet (see roadmap).

## Roadmap

- Hover preview of the SQL from the XML statement.
- Diagnostics: duplicate `id`, interface method with no XML statement, XML `id` with no method.
- Completion of `id`s; tree-sitter-based indexing for robustness.

## Development

```bash
cd server
npm install
npm run check     # syntax check
npm test          # integration tests (spawns the LSP, asserts both-way jumps)
npm run build     # bundle to server/dist/server.js (esbuild, self-contained)
```

The Rust wrapper:

```bash
cargo build --release --target wasm32-wasip2
```

## License

MIT — see [LICENSE](LICENSE).
