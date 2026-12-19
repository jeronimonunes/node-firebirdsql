// Regression tests that need no Firebird server: node test/regressions.js

var assert = require('assert');
var Events = require('events');
var Readable = require('stream').Readable;
var fb = require('../lib');
var serialize = require('../lib/serialize.js');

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
var SQL_BLOB = 520;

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

function writeBlob(value, done) {
    var connection = connectionWithScriptedServer();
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
};

async function run() {
    var failures = 0;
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
