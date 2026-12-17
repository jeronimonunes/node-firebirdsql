// Regression tests that need no Firebird server: node test/regressions.js

var assert = require('assert');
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

var tests = {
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

var failures = 0;
Object.keys(tests).forEach(function(name) {
    try {
        tests[name]();
        console.log('ok - ' + name);
    } catch (err) {
        failures++;
        console.log('not ok - ' + name + '\n' + err.stack);
    }
});
process.exitCode = failures ? 1 : 0;
