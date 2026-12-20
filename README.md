# @jeronimonunes/firebirdsql

Pure JavaScript, asynchronous [Firebird](https://firebirdsql.org) client for Node.js, with no runtime dependencies.

This is a fork of [petersirka/firebirdsql](https://github.com/petersirka/firebirdsql), which itself derives from [hgourvest/node-firebird](https://github.com/hgourvest/node-firebird).

## Why this fork

The code this fork starts from dates from October 2014. It has bugs that break it on current Node.js versions or silently corrupt data, and it ships no TypeScript types. This fork fixes those problems and keeps the same API, except for the [type of `BIGINT` values](#bigint-values).

### Fixes

| Problem in the original | In this fork |
| --- | --- |
| Integer parameters outside the 32-bit range were cut to their low 32 bits, so wrong `BIGINT` values reached the database without any error. | All 64 bits are sent. |
| All `Database` objects shared one set of event listeners: an event from one connection reached the listeners of the others, and every attach left an `error` listener behind for good. | Each `Database` has its own listeners. |
| Looking up the text of a server error called `buffer.toString(null, ...)`, which current Node.js versions reject, so a failed query threw instead of passing the error to the callback. | The message is decoded as UTF-8 and reaches the callback. |
| Reading a response with no content, such as an empty blob, threw an exception. | It is treated as empty. |
| `Firebird.escape()` wrote dates with the previous month (January became `00`). | The calendar month is written. |
| Strings and plain objects passed as blob parameters threw an exception. | Strings are stored as UTF-8 text and objects as JSON. |
| When a response arrived split across network packets, the `row` event and the `sequentially` callback could repeat for the same rows. | Each row is delivered once. |
| Each blob read left a transaction open until the connection closed. | The transaction is committed before `end`, or rolled back on error. |
| `Firebird.escape()` doubled backslashes, which Firebird stores literally. | Backslashes are kept as they are. |
| The `index` given to the `row` event and the `sequentially` callback restarted at 0 every 200 rows. | It counts all rows of the query. |
| `pool.destroy()` right after a `db.detach()` threw an uncaught exception. | It closes the pool; pending and later `pool.get()` calls receive an error. |
| When the server could not be reached, `attach`, `create`, `attachOrCreate` and `pool` ended the process with an uncaught exception. | The error reaches the callback. |
| After a lost connection, running queries never finished or received the answer to another request, and a failed reconnection ended the process. | Running queries receive an error, and the client keeps trying to reconnect. |
| `attachOrCreate` reacted to any failure to attach, such as a database in shutdown, by creating the database again, **overwriting** the existing one. | It only creates a database that does not exist. |
| Errors while running a statement, such as a duplicate key, reached the callback as a **successful result**, and the transaction was committed instead of rolled back. | They are given as errors. |
| A wrong number of parameters, or a value that cannot be sent, ended the process with an uncaught exception. Invalid dates were stored as another date. | The error reaches the callback, and nothing is sent. |
| A stream that failed while being stored in a blob, such as a file that does not exist, ended the process. One already read or closed early left the query without an answer. | The error reaches the callback. |
| Requests made at the same time could overwrite each other before being sent. | Each request is sent as it was made. |
| A date with time before 1970 as a parameter ended the process. | It is stored. |
| When a `SELECT` failed after giving some rows, the query never finished and the connection became unusable. | The error reaches the callback. |
| With several requests at the same time, the error of one could be delivered to another, leaving the first without an answer. | Each request receives its own error. |
| Numbers beyond 64 bits without decimal places were cut to the largest 64-bit integer, even in `DOUBLE PRECISION` columns. | They are sent as `DOUBLE PRECISION`. |
| `CHAR` values came with up to 4 times more trailing spaces than the size of the column. | They are padded only up to its size. |
| `NUMERIC` values with 16 or more decimal places came as `NaN`. | They come as numbers. |
| `pageSize` was ignored when creating a database. | It is used. |
| `pool` changed the options object it received, so a connection attached later with it could not be closed. | The object is not changed. |
| In projects tested with Jest, a failure to connect reached the callback as a successful result. | It is given as an error. |
| `INSERT ... RETURNING` without a callback, or in `sequentially`, ended the process. | It works, and `sequentially` gives the row. |
| A server error missing from the message catalog, common with servers newer than Firebird 2.5, could end the process with an uncaught exception. | The error reaches the callback, described by its code. |
| Error messages came out wrong when a value in them contained text such as `$&` or `@2`. | Values appear as they are. |
| Loading the library in strict mode, as in some bundles, threw an exception. | It loads in strict mode, and creates no global variables. |

### Additions

- TypeScript types ([index.d.ts](index.d.ts)).
- `BIGINT` values as native `bigint`, and support for `INT128`.
- Support for [bundlers](#bundling), with no extra files to copy.
- Regression tests that need no Firebird server, and integration tests that run against real servers in Docker.

## Installation

```bash
npm install @jeronimonunes/firebirdsql
```

```js
const Firebird = require('@jeronimonunes/firebirdsql');
```

The unscoped `firebirdsql` package on npm is the original, without these fixes.

### Bundling

The library can be bundled into a single file for Node.js, for example with `esbuild --bundle --platform=node`.

Up to 0.4.0, the error messages were in `lib/firebird.msg`, which had to be copied next to the bundle. That file no longer exists: when updating, remove the copy from your build.

## Server requirements

| Firebird | Status |
| --- | --- |
| 2.5 | Works. The integration tests run against it. |
| 3 and 4 | Not tested. |
| 5 | Works partially. See the [known limitations](#known-limitations). |

- Firebird 3 and later must have legacy authentication enabled and must not require wire encryption. The client speaks wire protocol version 10, which sends the password and all data unencrypted, so use it only on a trusted network.
- The connection charset is always UTF-8; the server converts from the database charset.

## Connecting

```js
const options = {
    host: '127.0.0.1',         // default
    port: 3050,                // default
    database: 'database.fdb',  // path or alias on the server
    user: 'SYSDBA',            // default
    password: 'masterkey',     // default
    role: null,                // optional
    pageSize: 4096             // default, used only when creating a database
};

Firebird.attach(options, function(err, db) {
    if (err)
        throw err;

    db.query('SELECT * FROM USERS', function(err, rows) {
        db.detach();

        if (err)
            throw err;

        console.log(rows);
    });
});
```

- `Firebird.attach(options, callback)` connects to an existing database.
- `Firebird.create(options, callback)` creates a database, **overwriting** an existing one. Do not use it on an existing database in Firebird 2.5: see the [known limitations](#known-limitations).
- `Firebird.attachOrCreate(options, callback)` creates the database if it does not exist. It never overwrites an existing file; any other failure to attach is returned as an error.

If an established connection is lost, running queries receive an error and the client tries to reconnect, every second after the first failure, until it succeeds (emitting `reconnect`) or `db.detach()` is called. Queries made in the meantime fail with `Connection is closed.`; they are not retried.

### Pooling

```js
const pool = Firebird.pool(5, options); // opens 5 connections

pool.get(function(err, db) {
    if (err)
        throw err;

    db.query('SELECT * FROM USERS', function(err, rows) {
        db.detach(); // returns the connection to the pool
    });
});
```

Call `pool.destroy()` to close all connections on shutdown.

If any of the initial connections fails, the pool closes and every `pool.get()` receives that error. Create a new pool to try again.

## Queries

`db` and `transaction` both provide:

- `query(sql, [params], callback)`: rows as objects, with column names in lower case.
- `execute(sql, [params], callback)`: rows as arrays.

On `db`, each call runs in its own transaction, committed on success and rolled back on error.

```js
db.query('SELECT * FROM USERS WHERE ALIAS = ?', ['Peter'], function(err, rows) {
    console.log(rows);
});

// INSERT ... RETURNING gives a single object, not an array
db.query('INSERT INTO USERS (ID, ALIAS) VALUES (?, ?) RETURNING ID', [1, 'Peter'], function(err, row) {
    console.log(row.id);
});
```

### Large results

`sequentially` calls a function for each row instead of collecting them all in memory:

```js
db.sequentially('SELECT * FROM BIGTABLE', function(row, index) {
    console.log(index, row);
}, function(err) {
    db.detach();
});
```

### Transactions

```js
db.transaction(Firebird.ISOLATION_READ_COMMITED, function(err, transaction) {
    if (err)
        throw err;

    transaction.query('INSERT INTO USERS (ID, ALIAS) VALUES (?, ?)', [2, 'Janko'], function(err) {
        if (err) {
            transaction.rollback();
            return;
        }

        transaction.commit(function(err) {
            db.detach();
        });
    });
});
```

Isolation levels (the constants keep the original spelling):

- `ISOLATION_READ_UNCOMMITTED`
- `ISOLATION_READ_COMMITED`
- `ISOLATION_REPEATABLE_READ` (default)
- `ISOLATION_SERIALIZABLE`
- `ISOLATION_READ_COMMITED_READ_ONLY`

### Blobs

Write a blob by passing a `Buffer`, a string (stored as UTF-8), a readable stream or a plain object (stored as JSON) as the parameter:

```js
db.query('INSERT INTO USERS (ID, PICTURE) VALUES (?, ?)', [3, fs.createReadStream('image.jpg')], function(err) {
    db.detach();
});
```

A blob column is returned as a function that streams the content, or `null`. Keep the connection open until `end`:

```js
db.query('SELECT PICTURE FROM USERS WHERE ID = ?', [3], function(err, rows) {
    if (err)
        throw err;

    rows[0].picture(function(err, name, emitter) {
        if (err)
            throw err;

        const chunks = [];
        emitter.on('data', function(chunk) {
            if (chunk) // undefined for an empty blob
                chunks.push(chunk);
        });
        emitter.on('end', function() {
            const picture = Buffer.concat(chunks);
            db.detach();
        });
    });
});
```

### Returned types

- `BIGINT` and `INT128` columns are `bigint`, even when the value is small. `NUMERIC` and `DECIMAL` columns with decimal places are numbers.
- Text columns with charset `NONE` or `OCTETS` are `Buffer` objects; other text columns are strings.

#### BIGINT values

The original library, and this one up to 0.3.0, returned `Long` objects. When updating:

- Replace `value.toNumber()` with `Number(value)`, and any use of `low_` and `high_` with the value itself. `toString()` still works.
- Do not mix it with numbers in calculations: use `value + 1n` or `Number(value) + 1`.
- `JSON.stringify` throws an error for `bigint`. To write it as text, as `Long` was, use a replacer:

```js
JSON.stringify(rows, function(key, value) {
    return typeof value === 'bigint' ? value.toString() : value;
});
```

In an application, this can be done once for every call, including those of other libraries:

```js
BigInt.prototype.toJSON = function() {
    return this.toString();
};
```

## Events

| Event | Arguments |
| --- | --- |
| `row` | `row, index, isObject` |
| `result` | `rows` |
| `query` | `sql` |
| `transaction` | `isolation` |
| `commit`, `rollback`, `reconnect` | none |
| `detach` | `isPoolConnection` |
| `error` | `err` |

```js
db.on('error', function(err) {
    console.error(err);
});
```

## Known limitations

On any version:

- `NUMERIC` and `DECIMAL` columns with decimal places are JavaScript numbers, so values with more than about 15 digits lose precision. To get the exact value, convert it to text in the query: `CAST(PRICE AS VARCHAR(30))`.

On Firebird 2.5:

- `Firebird.create` on a database that already exists makes the server stop answering **all** connections (seen on 2.5.9 SuperServer). `Firebird.attachOrCreate` is not affected.

On Firebird 5:

- `INSERT ... RETURNING` and `EXECUTE PROCEDURE` with output fail with `Cursor is not open`.
- Values cannot be stored in `BOOLEAN` columns through parameters, not even `null`. Reading them works.
- Errors added after Firebird 2.5 have no text, only their code and values: `Unknown Firebird error 335545072 (("ID" = 1))`.
- Queries that return `DECFLOAT` or types with time zone end the process with an uncaught exception. This includes `CURRENT_TIMESTAMP`; use `LOCALTIMESTAMP` instead.

## Development

```bash
npm test                            # no server needed
npm run test:integration            # Firebird 2.5 in a container; needs Docker
npm run test:integration:firebird-5 # Firebird 5; several tests fail
npm run typecheck                   # types of index.d.ts, as used by the integration tests
```

## Credits

- Henri Gourvest, <https://github.com/hgourvest>
- Popa Marius Adrian, <https://github.com/mariuz>
- Peter Širka, <https://github.com/petersirka>
- Fork maintained by Jerônimo Nunes Rocha, <https://github.com/jeronimonunes>

Licensed under the [Mozilla Public License 2.0](LICENSE).
