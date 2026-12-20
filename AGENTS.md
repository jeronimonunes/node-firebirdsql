# AGENTS.md

This file provides guidance to AI coding agents when working with code in this repository.

Pure JavaScript, callback-based Firebird client (fork of `node-firebird`). No runtime dependencies, no build step, no linter.

## Tests

- `npm test` runs `test/regressions.js`, which needs no Firebird server. Tests are entries of the `tests` object; there is no framework or name filter. They either fake a `Connection` with `Object.create(fb.Connection.prototype)` or, for connection handling, use `withFakeServer`, a local TCP server that answers by opcode.
- `npm run test:integration` runs `test/integration` (TypeScript, Jest) against Firebird 2.5 in a container started by Testcontainers, so Docker must be running. To run one file or test: `npm run test:integration -- blobs -t "empty blob"`.
- `npm run test:integration:firebird-5` runs the same tests on Firebird 5, which the library does not fully support: failures there are expected.
- `npm run typecheck` checks the integration tests, and through them `index.d.ts`. Jest does not check types: SWC only transpiles, because ts-jest does not support TypeScript 7.

In the integration tests, each file creates its own database with `useDatabase`. Known bugs of the library are marked with `test.failing`, or with `test.skip` when they end the process or block the connection; enable the test when fixing the bug. `TcpProxy` breaks connections without touching the server. Jest runs them in a sandbox with its own globals, so `instanceof Object` is false for anything that inherits from Node.js classes, such as `Database`.

The client only speaks wire protocol version 10 and sends the password in plain form, so Firebird 3+ servers need legacy authentication enabled and wire encryption not required.

## Architecture

- `lib/index.js`: protocol constants, public API and all protocol logic.
- `lib/serialize.js`: binary readers/writers. `Xdr*` is the big-endian, 4-byte-aligned packet format; `Blr*` is the little-endian format for parameter blocks and message descriptions, embedded in packets with `addBlr`.
- `lib/messages.js`: turns server error codes into text by looking them up in the binary `lib/firebird.msg`.
- `index.d.ts`: handwritten types; update it together with the public API.

### Layers

`Database` / `Transaction` / `Statement` are thin wrappers that delegate to `Connection`, which builds the packets. `Database.execute/query/sequentially` each open their own transaction, then commit, or roll back on error. `Transaction.execute` runs the full cycle: allocate, prepare, execute, fetch all, drop. `query` versus `execute` (objects versus arrays) and row streaming are only differences in the `custom` options (`asObject`, `asStream`, `on`) stored on the statement and read while decoding.

### Request/response cycle

- A `Connection` method resets and fills the shared `_msg` and `_blr` buffers, then calls `_queueEvent(callback)`, which writes to the socket. Filling and queueing must happen in the same synchronous block, because any other request reuses the buffers.
- Responses carry no request id: they are matched to callbacks by order in `_queue`. Every packet sent needs exactly one entry, even with an undefined callback.
- Context for decoding is attached to the callback function itself: `callback.response` is the object to populate with the returned handle (`Database`, `Transaction`, `Statement`), and `callback.statement` gives the columns for a fetch.
- `decodeResponse` has no length framing. A packet split across socket chunks makes a read throw; the `data` handler catches it, keeps the bytes and decodes the whole packet again on the next chunk. Consequently a genuine decoding bug shows up as a query that never returns, and decoding must have no side effects: rows are handed to the `row` event and `custom.on` by `deliverRows`, after the whole response is decoded.
- `doCallback` is for decoded responses: it looks for an error status in them. Pass `Error` objects with `doError`, since `doCallback` would deliver them as results.
- `_pending` is separate from `_queue`: it only exists so that `detach()` can wait for outstanding work. Only some operations push to it, but every response shifts it.

### Data types

Column decoding uses the `SQLVar*` classes, chosen in `describe()` from the prepare response. Parameter encoding uses the `SQLParam*` classes, chosen in `executeStatement` mostly from the JavaScript value's type, with the column type deciding for nulls, dates and blobs. Each class pairs `calcBlr` (type description) with `decode`/`encode`, and both must agree on the wire size. Every value is followed by a null-indicator int.

Blob columns are returned as functions that, when called, open a separate transaction and stream the content through an `EventEmitter`. The transaction ends before `end` is emitted, so that listeners can detach safely.

### Connection lifecycle

- Closing the socket fails every callback left in `_queue`. If the database was attached (`dbhandle` is set) and `_isDetach` is not, `_reconnect` creates new `Connection` objects until one attaches, moves the same `Database` to it and emits `reconnect`. Until then `db.connection` is the closed one, and detaching it stops the attempts.
- Emit database errors with `_emitError`: `Pool.check` removes the default `error` listener, and an unhandled `error` event ends the process.
- `exports.pool` opens all its connections up front and sets `options.isPool`, which makes `db.detach()` release the connection (emitting `detach` with `true`) instead of closing it. `Pool.check` removes all listeners from a `Database` before handing it out.
- The connection charset is always UTF-8, and Firebird 2.5 is the minimum supported server.

## Conventions

The code is ES5 style (`var`, prototypes, callbacks). It must also work when bundled into a single file, where it may run in strict mode (hence `'use strict'` in every file of `lib`) and Node.js no longer hides its deprecation warnings. `lib/firebird.msg` is opened through `__dirname` and applications copy it next to their bundle, so keep its location and the way it is opened.
