// Regression tests that need no Firebird server: node test/regressions.js

var assert = require('assert');
var Events = require('events');
var net = require('net');
var Readable = require('stream').Readable;
var globalsBeforeDriver = Object.getOwnPropertyNames(globalThis);
var fb = require('../lib');
var serialize = require('../lib/serialize.js');
var messages = require('../lib/messages.js');
var globalsAfterDriver = Object.getOwnPropertyNames(globalThis);

function attachWithoutServer() {
    var connection = Object.create(fb.Connection.prototype);
    connection._msg = new serialize.XdrWriter(32);
    connection._blr = new serialize.BlrWriter(32);
    var database;
    connection._queueEvent = function(callback) {
        database = callback.response;
    };
    connection.attach({ database: 'test.fdb' }, function() {});
    return database;
}

function readInt64(value) {
    var writer = new serialize.XdrWriter(8);
    writer.addInt64(value);
    return writer.getData().readBigInt64BE(0);
}

var OP_RESPONSE = 9, OP_FETCH_RESPONSE = 66, OP_OPEN_BLOB = 35, OP_GET_SEGMENT = 36,
    OP_CLOSE_BLOB = 39, OP_TRANSACTION = 29, OP_COMMIT = 30, OP_ROLLBACK = 31, OP_BATCH_SEGMENTS = 44;
var OP_CONNECT = 1, OP_ACCEPT = 3, OP_ATTACH = 19, OP_CREATE = 20, OP_DETACH = 21, OP_CREATE_BLOB2 = 57;
var SQL_BLOB = 520;
var ISC_LOGIN = 335544472, ISC_IO_ERROR = 335544344, ISC_IO_OPEN_ERROR = 335544734, ISC_SHUTDOWN = 335544528;
var DPB_OVERWRITE = 54;
var DROP_CONNECTION = {};

var ACCEPTED = packet([OP_ACCEPT, 10, 1, 3]);
var SUCCEEDED = packet([OP_RESPONSE, 1, 0, 0, 0, 0]);
var LOGIN_DENIED = packet([OP_RESPONSE, 0, 0, 0, 0, 1, ISC_LOGIN, 0]);

// respond(operation, connectionNumber, request) may return a packet or DROP_CONNECTION; the default is success
async function withFakeServer(respond, test) {
    var server = net.createServer();
    var state = { connections: 0, sockets: new Set() };
    server.on('connection', function(socket) {
        var connectionNumber = ++state.connections;
        state.sockets.add(socket);
        socket.on('close', function() { state.sockets.delete(socket); });
        socket.on('error', function() {});
        socket.on('data', function(data) {
            var operation = data.readInt32BE(0);
            var answer = respond(operation, connectionNumber, data) || (operation === OP_CONNECT ? ACCEPTED : SUCCEEDED);
            if (answer === DROP_CONNECTION) socket.destroy();
            else socket.write(answer);
        });
    });
    await new Promise(function(resolve) { server.listen(0, '127.0.0.1', resolve); });
    try {
        await test({ port: server.address().port, database: 'test.fdb' }, state);
    } finally {
        state.sockets.forEach(function(socket) { socket.destroy(); });
        await new Promise(function(resolve) { server.close(resolve); });
    }
}

async function optionsOfRefusedPort() {
    var refused;
    await withFakeServer(function() {}, function(options) { refused = options; });
    return refused;
}

function promised(start) {
    return new Promise(function(resolve, reject) {
        start(function(err, result) { err ? reject(err) : resolve(result); });
    });
}

function eventOf(emitter, name) {
    return new Promise(function(resolve) { emitter.once(name, resolve); });
}

function connectionWithFakeSocket() {
    var connection = Object.create(fb.Connection.prototype);
    connection._msg = new serialize.XdrWriter(32);
    connection._blr = new serialize.BlrWriter(32);
    connection._queue = [];
    connection._pending = [];
    connection._socket = new Events.EventEmitter();
    connection._socket.write = function() {};
    connection.db = new Events.EventEmitter();
    connection._bind_events();
    return connection;
}

function packet(ints) {
    var writer = new serialize.XdrWriter(32);
    ints.forEach(function(value) { writer.addInt(value); });
    return Buffer.from(writer.getData());
}

function sendSplitAt(connection, data, position) {
    connection._socket.emit('data', Buffer.from(data.slice(0, position)));
    connection._socket.emit('data', Buffer.from(data.slice(position)));
}

// Answers each request synchronously and records its opcode
function connectionWithScriptedServer(respond) {
    var connection = Object.create(fb.Connection.prototype);
    connection._msg = new serialize.XdrWriter(32);
    connection._blr = new serialize.BlrWriter(32);
    connection._pending = [];
    connection.db = new Events.EventEmitter();
    connection.operations = [];
    connection.written = [];
    connection._queueEvent = function(callback) {
        var data = Buffer.from(connection._msg.getData());
        var operation = data.readInt32BE(0);
        connection.operations.push(operation);
        if (operation === OP_BATCH_SEGMENTS) {
            var length = data.readUInt16LE(16);
            connection.written.push(data.slice(18, 18 + length));
        }
        if (!callback) return;
        var result = respond && respond(operation);
        if (result instanceof Error) callback(result);
        else callback(undefined, Object.assign(callback.response || {}, { handle: 1, oid: { low: 1, high: 0 } }, result));
    };
    return connection;
}

function connectionWithAsyncServer() {
    var connection = connectionWithScriptedServer();
    var respond = connection._queueEvent;
    connection._queueEvent = function(callback) {
        respond.call(connection, callback && function(err, result) {
            setImmediate(callback, err, Object.assign(callback.response || {}, result));
        });
    };
    return connection;
}

// Delivers chunks even while paused
function eagerStream(chunks, failure) {
    var remaining = chunks.slice();
    return new Readable({
        read: function() {
            if (remaining.length) this.push(remaining.shift());
            else if (failure) this.destroy(failure);
            else this.push(null);
        }
    });
}

function writeBlob(value, done, connection) {
    connection = connection || connectionWithScriptedServer();
    var statement = { handle: 1, input: [{ type: SQL_BLOB }] };
    connection.executeStatement({ handle: 1 }, statement, [value], function(err) {
        done(err, Buffer.concat(connection.written).toString('utf8'));
    });
}

function blobReaderFrom(connection) {
    var fetched;
    var source = connectionWithFakeSocket();
    var callback = function(err, result) { fetched = result.data[0].picture; };
    callback.statement = {
        connection: connection,
        custom: { asObject: true },
        output: [{ type: SQL_BLOB, alias: 'PICTURE', decode: function(data) { return data.readQuad(); } }]
    };
    source._queue.push(callback);
    source._socket.emit('data', packet([OP_FETCH_RESPONSE, 0, 1, 0, 7, OP_FETCH_RESPONSE, 100, 0]));
    return fetched;
}

function poolWithoutConnections() {
    var attach = fb.attach;
    fb.attach = function() {};
    try {
        return fb.pool(1, {});
    } finally {
        fb.attach = attach;
    }
}

function segment(text) {
    var writer = new serialize.BlrWriter(32);
    writer.addBuffer(Buffer.from(text));
    return Buffer.from(writer.buffer.slice(0, writer.pos));
}

var tests = {
    'escape writes the calendar month': function() {
        assert.strictEqual(fb.escape(new Date(2026, 0, 15, 1, 2, 3)), "'2026-01-15 01:02:03'");
        assert.strictEqual(fb.escape(new Date(2026, 11, 31)), "'2026-12-31 00:00:00'");
    },
    'escape keeps backslashes': function() {
        assert.strictEqual(fb.escape("C:\\it's"), "'C:\\it''s'");
    },
    'row index continues across fetches and restarts on each execution': function() {
        var connection = connectionWithFakeSocket();
        var indexes = [];
        var statement = {
            connection: connection,
            handle: 1,
            input: [],
            custom: { asStream: true, on: function(row, index) { indexes.push(index); } },
            output: [{ type: 496, alias: 'ID', decode: function(reader) { return reader.readInt(); } }]
        };
        function execute() {
            connection.executeStatement({ handle: 1 }, statement, undefined, function() {});
            connection._socket.emit('data', packet([OP_RESPONSE, 0, 0, 0, 0, 0]));
        }
        function fetchTwoRows() {
            var callback = function() {};
            callback.statement = statement;
            connection._queue.push(callback);
            connection._socket.emit('data', packet([OP_FETCH_RESPONSE, 0, 1, 10, OP_FETCH_RESPONSE, 0, 1, 20, OP_FETCH_RESPONSE, 0, 0]));
        }
        execute();
        fetchTwoRows();
        fetchTwoRows();
        execute();
        fetchTwoRows();
        assert.deepStrictEqual(indexes, [0, 1, 2, 3, 0, 1]);
    },
    'a destroyed pool ignores releases and fails requests': async function() {
        var Pool = poolWithoutConnections().constructor;
        var pool = new Pool();
        var waiting = new Promise(function(resolve) { pool.get(resolve); });
        pool.destroy();
        pool.check();
        assert.strictEqual((await waiting).message, 'Pool is destroyed.');
        var late = await new Promise(function(resolve) { pool.get(resolve); });
        assert.strictEqual(late.message, 'Pool is destroyed.');
        pool.destroy();
    },
    'a refused connection is reported to the callback': async function() {
        var options = await optionsOfRefusedPort();
        for (var method of ['attach', 'create', 'attachOrCreate'])
            await assert.rejects(promised(function(callback) { fb[method](options, callback); }), { code: 'ECONNREFUSED' }, method);
    },
    'a pool that cannot connect reports the error to everyone waiting': async function() {
        var options = await optionsOfRefusedPort();
        var pool;
        var opened = promised(function(callback) { pool = fb.pool(2, options, callback); });
        var waiting = promised(function(callback) { pool.get(callback); });
        await Promise.all([assert.rejects(opened, { code: 'ECONNREFUSED' }), assert.rejects(waiting, { code: 'ECONNREFUSED' })]);
        await assert.rejects(promised(function(callback) { pool.get(callback); }), { code: 'ECONNREFUSED' });
    },
    'a denied login closes the connection and does not reconnect': async function() {
        for (var method of ['attach', 'create', 'attachOrCreate']) {
            await withFakeServer(function(operation) {
                if (operation === OP_ATTACH || operation === OP_CREATE) return LOGIN_DENIED;
            }, async function(options, server) {
                await assert.rejects(promised(function(callback) { fb[method](options, callback); }), /user name and password/);
                for (var socket of server.sockets) await eventOf(socket, 'close');
                await new Promise(setImmediate);
                assert.strictEqual(server.connections, 1, method);
            });
        }
    },
    'attachOrCreate creates only what cannot be opened, never overwriting': async function() {
        async function createRequestsAfter(method, attachError) {
            var requests = [];
            await withFakeServer(function(operation, connectionNumber, request) {
                if (operation === OP_ATTACH) return attachError;
                if (operation === OP_CREATE) requests.push(request);
            }, async function(options) {
                var failure;
                var db = await promised(function(callback) { fb[method](options, callback); }).catch(function(err) { failure = err; });
                assert.strictEqual(Boolean(failure), requests.length === 0);
                if (db) await promised(function(callback) { db.detach(callback); });
            });
            return requests;
        }
        var shutdown = packet([OP_RESPONSE, 0, 0, 0, 0, 1, ISC_SHUTDOWN, 0]);
        var unopenable = packet([OP_RESPONSE, 0, 0, 0, 0, 1, ISC_IO_ERROR, 1, ISC_IO_OPEN_ERROR, 0]);
        var overwrite = Buffer.from([DPB_OVERWRITE, 1, 1]), keep = Buffer.from([DPB_OVERWRITE, 1, 0]);

        assert.deepStrictEqual(await createRequestsAfter('attachOrCreate', shutdown), []);
        var created = await createRequestsAfter('attachOrCreate', unopenable);
        assert.strictEqual(created.length, 1);
        assert.ok(created[0].includes(keep) && !created[0].includes(overwrite));
        assert.ok((await createRequestsAfter('create'))[0].includes(overwrite));
    },
    'a lost connection fails the running query and reconnects, retrying when refused': async function() {
        await withFakeServer(function(operation, connectionNumber) {
            if (operation === OP_TRANSACTION && connectionNumber === 1) return DROP_CONNECTION;
            if (operation === OP_ATTACH && connectionNumber === 2) return LOGIN_DENIED;
        }, async function(options, server) {
            var db = await promised(function(callback) { fb.attach(options, callback); });
            db.removeAllListeners('error');
            var reconnected = eventOf(db, 'reconnect');
            await assert.rejects(promised(function(callback) { db.query('SELECT 1', callback); }));
            await assert.rejects(promised(function(callback) { db.query('SELECT 1', callback); }), /Connection is closed/);
            await reconnected;
            assert.strictEqual(server.connections, 3);
            await promised(function(callback) { db.startTransaction(callback); });
            await promised(function(callback) { db.detach(callback); });
        });
    },
    'detaching a lost connection stops reconnecting': async function() {
        await withFakeServer(function(operation) {
            if (operation === OP_TRANSACTION) return DROP_CONNECTION;
        }, async function(options, server) {
            var db = await promised(function(callback) { fb.attach(options, callback); });
            await assert.rejects(promised(function(callback) { db.query('SELECT 1', callback); }));
            await promised(function(callback) { db.detach(callback); });
            await new Promise(setImmediate);
            assert.strictEqual(server.connections, 1);
        });
    },
    'a detach waiting for a query finishes when the connection is lost': async function() {
        await withFakeServer(function(operation) {
            if (operation === OP_TRANSACTION) return DROP_CONNECTION;
        }, async function(options) {
            var db = await promised(function(callback) { fb.attach(options, callback); });
            var query = promised(function(callback) { db.query('SELECT 1', callback); });
            var detached = promised(function(callback) { db.detach(callback); });
            await assert.rejects(query);
            await detached;
        });
    },
    'invalid parameters are reported to the callback before anything is sent': function() {
        var SQL_LONG = 496, SQL_TIMESTAMP = 510;
        var circular = {};
        circular.self = circular;
        [
            [[SQL_LONG], [], /Expected parameters: 1/],
            [[SQL_LONG], [1, 2], /Expected parameters: 1/],
            [[SQL_LONG], undefined, /Expected parameters: 1/],
            [[SQL_LONG], [undefined], /Invalid parameter 1: undefined/],
            [[SQL_LONG], [{ a: 1 }], /Invalid parameter 1: unsupported type/],
            [[SQL_TIMESTAMP], ['not a date'], /Invalid parameter 1: invalid date/],
            [[SQL_BLOB, SQL_LONG], ['text', undefined], /Invalid parameter 2/],
            [[SQL_BLOB], [circular], /Invalid parameter 1/],
            [[SQL_BLOB], [function() {}], /Invalid parameter 1/]
        ].forEach(function(sample) {
            var connection = connectionWithScriptedServer();
            var statement = { handle: 1, input: sample[0].map(function(type) { return { type: type }; }) };
            var errors = [];
            connection.executeStatement({ handle: 1 }, statement, sample[1], function(err) { errors.push(err); });
            assert.strictEqual(errors.length, 1);
            assert.match(errors[0].message, sample[2]);
            assert.deepStrictEqual(connection.operations, []);
            assert.deepStrictEqual(connection._pending, []);
        });
    },
    'a bigint is accepted as a parameter': function() {
        var connection = connectionWithScriptedServer();
        var value = 1234567890123n, sent;
        connection._queueEvent = function() { sent = Buffer.from(connection._msg.getData()); };
        connection.executeStatement({ handle: 1 }, { handle: 1, input: [{ type: 580 }] }, [value], function() {});
        assert.strictEqual(sent.readBigInt64BE(sent.length - 12), 1234567890123n);
    },
    'an error running or fetching a statement is given as an error': async function() {
        var connection = connectionWithScriptedServer();
        var transaction = await promised(function(callback) { connection.startTransaction(callback); });
        for (var failing of ['execute', 'fetchAll']) {
            var statement = { type: 1, output: [], drop: function() {} };
            statement.execute = function(tx, params, callback) { callback(failing === 'execute' ? new Error('failure') : undefined); };
            statement.fetchAll = function(tx, callback) { callback(new Error('failure')); };
            transaction.newStatement = function(query, callback) { callback(undefined, statement); };
            await assert.rejects(promised(function(callback) { transaction.execute('Q', callback); }), /failure/);
        }
    },
    'rows streamed from a RETURNING clause give no result': async function() {
        var connection = connectionWithScriptedServer();
        var transaction = await promised(function(callback) { connection.startTransaction(callback); });
        var STATEMENT_WITH_SINGLE_ROW = 8;
        var statement = { type: STATEMENT_WITH_SINGLE_ROW, output: [{}], drop: function() {} };
        statement.execute = function(tx, params, callback) { callback(); };
        statement.fetch = function(tx, count, callback) { callback(undefined, { data: null, fetched: true }); };
        transaction.newStatement = function(query, callback) { callback(undefined, statement); };
        assert.strictEqual(await promised(function(callback) { transaction.execute('Q', callback); }), null);
        transaction.execute('Q');
    },
    'a failed blob creation is reported to the query': function() {
        var connection = connectionWithScriptedServer(function(operation) {
            if (operation === OP_CREATE_BLOB2) return new Error('blob failure');
        });
        var errors = [];
        var statement = { handle: 1, input: [{ type: SQL_BLOB }, { type: SQL_BLOB }] };
        connection.executeStatement({ handle: 1 }, statement, ['a', 'b'], function(err) { errors.push(err.message); });
        assert.deepStrictEqual(errors, ['blob failure']);
    },
    'rows are delivered once wherever the response is split': function() {
        var data = packet([OP_FETCH_RESPONSE, 0, 1, 10, OP_FETCH_RESPONSE, 0, 1, 20, OP_FETCH_RESPONSE, 100, 0]);
        for (var position = 1; position < data.length; position++) {
            var connection = connectionWithFakeSocket();
            var events = [], streamed = [], results = 0, calls = 0;
            connection.db.on('row', function(row, index) { events.push([row[0], index]); });
            connection.db.on('result', function() { results++; });
            var callback = function() { calls++; };
            callback.statement = {
                connection: connection,
                deliveredRowCount: 0,
                custom: { asStream: true, on: function(row, index) { streamed.push([row[0], index]); } },
                output: [{ type: 496, alias: 'ID', decode: function(reader) { return reader.readInt(); } }]
            };
            connection._queue.push(callback);
            sendSplitAt(connection, data, position);
            assert.deepStrictEqual(events, [[10, 0], [20, 1]]);
            assert.deepStrictEqual(streamed, [[10, 0], [20, 1]]);
            assert.strictEqual(results, 1);
            assert.strictEqual(calls, 1);
        }
    },
    'an error after some rows is given wherever the response is split': async function() {
        var data = packet([OP_FETCH_RESPONSE, 0, 1, 10, OP_RESPONSE, 0, 0, 0, 0, 1, 335544321, 0, OP_FETCH_RESPONSE, 100, 0]);
        for (var position = 1; position < data.length; position++) {
            var connection = connectionWithFakeSocket();
            var delivered = [];
            var fetchRows = function(done) {
                done.statement = {
                    deliveredRowCount: 0,
                    custom: { on: function(row) { delivered.push(row[0]); } },
                    output: [{ type: 496, alias: 'ID', decode: function(reader) { return reader.readInt(); } }]
                };
                connection._queue.push(done);
            };
            var failed = promised(fetchRows), next = promised(fetchRows);
            sendSplitAt(connection, data, position);
            await assert.rejects(failed, function(err) { return err.gdscodes[0] === 335544321; });
            assert.deepStrictEqual((await next).data, []);
            assert.deepStrictEqual(delivered, [10]);
        }
    },
    'error status is not repeated when the response is split': function() {
        var data = packet([OP_RESPONSE, 0, 0, 0, 0, 1, 335544569, 1, 335544436, 0]);
        for (var position = 1; position < data.length; position++) {
            var connection = connectionWithFakeSocket();
            var callback = function() {};
            callback.response = {};
            connection._queue.push(callback);
            sendSplitAt(connection, data, position);
            assert.strictEqual(callback.response.status.length, 2);
        }
    },
    'blob parameters accept strings, objects, buffers and byte arrays': function() {
        var longText = 'é'.repeat(3000);
        [['text', 'text'], [longText, longText], [{ a: 1 }, '{"a":1}'], [Buffer.from('buf'), 'buf'], [new Uint8Array([104, 105]), 'hi']]
            .forEach(function(sample) {
                var written;
                writeBlob(sample[0], function(err, text) { written = text; });
                assert.strictEqual(written, sample[1]);
            });
    },
    'blob parameters accept streams': function() {
        return new Promise(function(resolve, reject) {
            writeBlob(Readable.from([Buffer.from('one '), Buffer.from('two')]), function(err, text) {
                try {
                    assert.strictEqual(text, 'one two');
                    resolve();
                } catch (e) {
                    reject(e);
                }
            });
        });
    },
    'blob parameters accept streams of strings': async function() {
        var written = await new Promise(function(resolve, reject) {
            writeBlob(Readable.from(['olá ', 'mundo']), function(err, text) { err ? reject(err) : resolve(text); });
        });
        assert.strictEqual(written, 'olá mundo');
    },
    'a stream that fails is reported to the callback': async function() {
        function failingAfterOneChunk() {
            var chunks = 0;
            return new Readable({ read: function() { chunks++ ? this.destroy(new Error('disk failure')) : this.push('chunk'); } });
        }
        function closedEarly() {
            var stream = new Readable({ read: function() {} });
            setImmediate(function() { stream.destroy(); });
            return stream;
        }
        async function alreadyRead() {
            var stream = Readable.from(['x']);
            for await (var chunk of stream) assert.ok(chunk);
            return stream;
        }
        var samples = [
            [failingAfterOneChunk(), /disk failure/],
            [closedEarly(), /closed before its end/],
            [await alreadyRead(), /already read or closed/],
            [Readable.from([{ a: 1 }]), /Received an instance of Object/]
        ];
        for (var sample of samples) {
            await assert.rejects(promised(function(callback) { writeBlob(sample[0], callback); }), sample[1]);
        }
    },
    'chunks of a stream are written in order': async function() {
        var chunks = ['a', 'b', 'c', 'd', 'e'].map(function(letter) { return Buffer.alloc(9000, letter); });
        var written = await promised(function(callback) { writeBlob(eagerStream(chunks), callback, connectionWithAsyncServer()); });
        assert.ok(written === Buffer.concat(chunks).toString());
    },
    'a blob is closed once even if its stream fails while writing': async function() {
        for (var count = 1; count <= 5; count++) {
            var connection = connectionWithAsyncServer();
            var chunks = new Array(count).fill(Buffer.alloc(9000));
            await assert.rejects(promised(function(callback) {
                writeBlob(eagerStream(chunks, new Error('disk failure')), callback, connection);
            }), /disk failure/);
            assert.strictEqual(connection.operations.filter(function(operation) { return operation === OP_CLOSE_BLOB; }).length, 1);
        }
    },
    'a request waiting in the socket is not changed by the next one': function() {
        var connection = connectionWithFakeSocket();
        var waiting = [];
        connection._socket.write = function(data) { waiting.push(data); };
        connection.closeBlob({ handle: 7 });
        connection.closeBlob({ handle: 9 });
        assert.deepStrictEqual(waiting.map(function(data) { return data.readInt32BE(4); }), [7, 9]);
    },
    'a failed stream is only reported after every blob is closed': async function() {
        var connection = connectionWithAsyncServer();
        var endless = new Readable({ read: function() { this.push(Buffer.alloc(5000)); } });
        var stalled = new Readable({ read: function() {} });
        var failing = new Readable({ read: function() {} });
        setTimeout(function() { failing.destroy(new Error('disk failure')); }, 20);
        var statement = { handle: 1, input: [{ type: SQL_BLOB }, { type: SQL_BLOB }, { type: SQL_BLOB }] };
        await assert.rejects(promised(function(callback) {
            connection.executeStatement({ handle: 1 }, statement, [endless, stalled, failing], callback);
        }), /disk failure/);
        var operations = connection.operations;
        assert.strictEqual(operations.filter(function(operation) { return operation === OP_CLOSE_BLOB; }).length, 3);
        var operationCount = operations.length;
        await new Promise(function(resolve) { setTimeout(resolve, 20); });
        assert.strictEqual(operations.length, operationCount);
        assert.ok(endless.destroyed && stalled.destroyed);
    },
    'a stream that fails before the query reaches it is reported to the callback': async function() {
        var connection = connectionWithScriptedServer();
        var transaction = await promised(function(callback) { connection.startTransaction(callback); });
        var stream = new Readable({ read: function() {} });
        transaction.newStatement = function(query, callback) {
            stream.once('close', function() {
                callback(undefined, {
                    handle: 1, output: [], drop: function() {},
                    execute: function(tx, params, executed) {
                        connection.executeStatement(tx, { handle: 1, input: [{ type: SQL_BLOB }] }, params, executed);
                    }
                });
            });
            stream.destroy(Object.assign(new Error('no such file'), { code: 'ENOENT' }));
        };
        await assert.rejects(promised(function(callback) { transaction.query('Q', [stream], callback); }), { code: 'ENOENT' });
        assert.deepStrictEqual(connection._pending.filter(function(name) { return name === 'executeStatement'; }), []);
    },
    'reading a blob commits its transaction before end': function() {
        var connection = connectionWithScriptedServer(function(operation) {
            if (operation === OP_GET_SEGMENT) return { handle: 2, buffer: segment('hello') };
        });
        var operationsAtEnd, content = '';
        blobReaderFrom(connection)(function(err, name, emitter) {
            emitter.on('data', function(chunk) { content += chunk; });
            emitter.on('end', function() { operationsAtEnd = connection.operations.slice(); });
        });
        assert.strictEqual(content, 'hello');
        assert.deepStrictEqual(operationsAtEnd, [OP_TRANSACTION, OP_OPEN_BLOB, OP_GET_SEGMENT, OP_CLOSE_BLOB, OP_COMMIT]);
    },
    'a failed blob read rolls back its transaction': function() {
        [OP_OPEN_BLOB, OP_GET_SEGMENT].forEach(function(failing) {
            var connection = connectionWithScriptedServer(function(operation) {
                if (operation === failing) return new Error('blob failure');
            });
            var received;
            blobReaderFrom(connection)(function(err, name, emitter) {
                received = err;
                emitter.on('error', function(e) { received = e; });
            });
            assert.strictEqual(received.message, 'blob failure');
            assert.strictEqual(connection.operations.pop(), OP_ROLLBACK);
        });
    },
    'each Database has its own listeners': function() {
        var first = attachWithoutServer();
        var second = attachWithoutServer();
        var received = [];
        first.on('custom', function() { received.push('first'); });
        second.emit('custom');
        assert.deepStrictEqual(received, []);
        assert.strictEqual(first.listenerCount('error'), 1);
        assert.strictEqual(second.listenerCount('error'), 1);
    },
    'attaching many times does not accumulate listeners': function() {
        for (var i = 0; i < 20; i++) attachWithoutServer();
        assert.strictEqual(attachWithoutServer().listenerCount('error'), 1);
    },
    'addInt64 keeps the high 32 bits': function() {
        assert.strictEqual(readInt64(1234567890123), 1234567890123n);
        assert.strictEqual(readInt64(-1234567890123), -1234567890123n);
        assert.strictEqual(readInt64(Number.MAX_SAFE_INTEGER), BigInt(Number.MAX_SAFE_INTEGER));
        assert.strictEqual(readInt64(42), 42n);
    },
    'error messages include their parameters literally': function() {
        assert.strictEqual(messages.lookupMessages([{ gdscode: ISC_IO_ERROR, params: ['open', '$&.fdb'] }]),
            'I/O error during "open" operation for file "$&.fdb"');
    },
    'a parameter that looks like a placeholder is not replaced': function() {
        assert.strictEqual(messages.lookupMessages([{ gdscode: ISC_IO_ERROR, params: ['a@2b', 'say "@1"'] }]),
            'I/O error during "a@2b" operation for file "say "@1""');
    },
    'a placeholder without a parameter is kept': function() {
        assert.strictEqual(messages.lookupMessages([{ gdscode: ISC_IO_ERROR, params: ['open'] }]),
            'I/O error during "open" operation for file "@2"');
    },
    'an error missing from the catalog is described by its code': function() {
        var unknown = 335544320 + 9000;
        assert.strictEqual(messages.lookupMessages([{ gdscode: ISC_LOGIN }, { gdscode: unknown, params: ['x', 1] }]),
            messages.lookupMessages([{ gdscode: ISC_LOGIN }]) + ', Unknown Firebird error ' + unknown + ' (x, 1)');
    },
    'loading the driver creates no globals': function() {
        assert.deepStrictEqual(globalsAfterDriver, globalsBeforeDriver);
    },
};

async function run() {
    var failures = 0;
    // Kept if a test never finishes, which ends the process silently
    process.exitCode = 1;
    for (var name of Object.keys(tests)) {
        try {
            await tests[name]();
            console.log('ok - ' + name);
        } catch (err) {
            failures++;
            console.log('not ok - ' + name + '\n' + err.stack);
        }
    }
    process.exitCode = failures ? 1 : 0;
}

run();
