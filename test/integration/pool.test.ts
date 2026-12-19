import {setTimeout as wait} from 'node:timers/promises';
import Firebird from '../..';
import {attach, detach, newDatabaseOptions, promised, query, useDatabase} from '../support/database';

const context = useDatabase();
let pool: Firebird.Pool;

afterEach(() => {
    pool.destroy();
});

async function openPool(size: number) {
    pool = await promised((callback) => Firebird.pool(size, context.options, callback));
}

function getConnection() {
    return promised<Firebird.Database>((callback) => pool.get(callback));
}

async function getAttachmentId(db: Firebird.Database): Promise<number> {
    const [{ id }] = await query(db, 'SELECT CAST(CURRENT_CONNECTION AS INTEGER) AS ID FROM RDB$DATABASE');
    return id;
}

async function isAttachedOnServer(attachmentId: number): Promise<boolean> {
    const rows = await query(context.db, 'SELECT 1 FROM MON$ATTACHMENTS WHERE MON$ATTACHMENT_ID = ?', [attachmentId]);
    return rows.length > 0;
}

async function waitUntilDetachedFromServer(attachmentId: number) {
    while (await isAttachedOnServer(attachmentId)) await wait(20);
}

test('gives different connections and reuses the returned ones', async () => {
    await openPool(2);
    const [first, second] = [await getConnection(), await getConnection()];
    const firstId = await getAttachmentId(first);
    expect(await getAttachmentId(second)).not.toBe(firstId);

    first.detach();
    expect(await getAttachmentId(await getConnection())).toBe(firstId);
});

test('does not change the options, which can be used to attach', async () => {
    const optionsBefore = { ...context.options };
    await openPool(1);
    expect(context.options).toEqual(optionsBefore);
    const db = await attach(context.options);
    await detach(db);
    await expect(query(db, 'SELECT 1 FROM RDB$DATABASE')).rejects.toThrow();
});

test('a request waits until a connection is returned', async () => {
    await openPool(1);
    const inUse = await getConnection();
    const waiting = getConnection();
    expect(pool.pending).toHaveLength(1);

    inUse.detach();
    expect(await query(await waiting, 'SELECT 1 AS ID FROM RDB$DATABASE')).toEqual([{ id: 1 }]);
});

test('serves many more requests than connections', async () => {
    await openPool(3);
    const indexes = Array.from({ length: 60 }, (_, index) => index);
    const results = await Promise.all(indexes.map(async (index) => {
        const db = await getConnection();
        const [{ id }] = await query(db, 'SELECT CAST(? AS INTEGER) AS ID FROM RDB$DATABASE', [index]);
        db.detach();
        return id;
    }));
    expect(results).toEqual(indexes);
});

test('destroy closes the connections on the server and refuses requests', async () => {
    await openPool(2);
    const ids = [await getAttachmentId(await getConnection()), await getAttachmentId(await getConnection())];
    expect(await Promise.all(ids.map(isAttachedOnServer))).toEqual([true, true]);

    pool.destroy();
    await expect(getConnection()).rejects.toThrow();
    await Promise.all(ids.map(waitUntilDetachedFromServer));
});

test('detach with force closes the connection on the server', async () => {
    await openPool(1);
    const db = await getConnection();
    const id = await getAttachmentId(db);
    await promised<void>((callback) => db.detach(callback, true));
    await waitUntilDetachedFromServer(id);
});

test('reports a database that cannot be opened', async () => {
    const options = newDatabaseOptions();
    await expect(promised((callback) => {
        pool = Firebird.pool(2, options, callback);
    })).rejects.toThrow(/open/i);
    await expect(getConnection()).rejects.toThrow(/open/i);
});
