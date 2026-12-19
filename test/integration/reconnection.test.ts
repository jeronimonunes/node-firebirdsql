import {setTimeout as wait} from 'node:timers/promises';
import Firebird from '../..';
import {attach, commit, detach, query, rollback, startTransaction, useDatabase} from '../support/database';
import {getFirebirdServer} from '../support/firebird-server';
import {TcpProxy} from '../support/tcp-proxy';

const LONGER_THAN_RECONNECT_DELAY_MS = 1500;

const direct = useDatabase('CREATE TABLE ITEM (ID INTEGER)', 'CREATE TABLE LOCKED_ITEM (ID INTEGER)');
let proxy: TcpProxy;
let db: Firebird.Database;

beforeEach(async () => {
    await query(direct.db, 'DELETE FROM ITEM');
    proxy = new TcpProxy(getFirebirdServer());
    db = await attach({ ...direct.options, ...await proxy.start() });
    db.on('error', () => {});
});

afterEach(async () => {
    await detach(db).catch(() => {});
    await proxy.stop();
});

// Not events.once, which fails on the 'error' event that the lost connection emits
function waitForReconnection() {
    return new Promise<void>((resolve) => db.once('reconnect', resolve));
}

async function waitForRefusedConnections(count: number) {
    while (proxy.refusedConnectionCount < count) await wait(20);
}

test('fails the running query and works again after reconnecting', async () => {
    await query(direct.db, 'INSERT INTO LOCKED_ITEM (ID) VALUES (1)');
    const locker = await startTransaction(direct.db);
    await query(locker, 'UPDATE LOCKED_ITEM SET ID = 2');

    const reconnected = waitForReconnection();
    const waitingForLock = expect(query(db, 'UPDATE LOCKED_ITEM SET ID = 3')).rejects.toThrow();
    proxy.dropConnections();
    await waitingForLock;
    await rollback(locker);

    await reconnected;
    expect(await query(db, 'SELECT 1 AS ID FROM RDB$DATABASE')).toEqual([{ id: 1 }]);
});

test('keeps trying while the server refuses connections', async () => {
    const reconnected = waitForReconnection();
    proxy.refuseConnections();
    proxy.dropConnections();
    await waitForRefusedConnections(2);
    await expect(query(db, 'SELECT 1 FROM RDB$DATABASE')).rejects.toThrow('Connection is closed');

    proxy.acceptConnections();
    await reconnected;
    expect(await query(db, 'SELECT 1 AS ID FROM RDB$DATABASE')).toEqual([{ id: 1 }]);
});

test('detach stops the attempts to reconnect', async () => {
    proxy.refuseConnections();
    proxy.dropConnections();
    await waitForRefusedConnections(1);
    await detach(db).catch(() => {});
    const refusedBeforeWaiting = proxy.refusedConnectionCount;

    await wait(LONGER_THAN_RECONNECT_DELAY_MS);
    expect(proxy.refusedConnectionCount).toBe(refusedBeforeWaiting);
});

test('the server discards a transaction interrupted by the loss of the connection', async () => {
    const reconnected = waitForReconnection();
    const interrupted = await startTransaction(db);
    await query(interrupted, 'INSERT INTO ITEM (ID) VALUES (1)');
    proxy.dropConnections();
    await reconnected;

    const next = await startTransaction(db);
    await query(next, 'INSERT INTO ITEM (ID) VALUES (2)');
    await commit(next);
    expect(await query(direct.db, 'SELECT ID FROM ITEM')).toEqual([{ id: 2 }]);
});
