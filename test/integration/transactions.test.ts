import Firebird from '../..';
import {attach, commit, detach, promised, query, rollback, startTransaction, useDatabase} from '../support/database';

const context = useDatabase('CREATE TABLE ITEM (ID INTEGER NOT NULL PRIMARY KEY, AMOUNT INTEGER)');
let otherDb: Firebird.Database;

beforeAll(async () => {
    otherDb = await attach(context.options);
});
afterAll(() => detach(otherDb));
beforeEach(() => query(context.db, 'DELETE FROM ITEM'));

async function readIds(target: Firebird.Database | Firebird.Transaction): Promise<number[]> {
    const rows = await query(target, 'SELECT ID FROM ITEM ORDER BY ID');
    return rows.map((row: { id: number }) => row.id);
}

function insert(target: Firebird.Database | Firebird.Transaction, id: number) {
    return query(target, 'INSERT INTO ITEM (ID, AMOUNT) VALUES (?, 0)', [id]);
}

test('only a commit shows the changes to other connections', async () => {
    const transaction = await startTransaction(context.db);
    await insert(transaction, 1);
    expect(await readIds(transaction)).toEqual([1]);
    expect(await readIds(otherDb)).toEqual([]);
    await commit(transaction);
    expect(await readIds(otherDb)).toEqual([1]);
});

test('rollback discards the changes', async () => {
    const transaction = await startTransaction(context.db);
    await insert(transaction, 1);
    await rollback(transaction);
    expect(await readIds(otherDb)).toEqual([]);
});

test('an error in a query does not end the transaction', async () => {
    const transaction = await startTransaction(context.db);
    await insert(transaction, 1);
    await expect(insert(transaction, 1)).rejects.toThrow(/PRIMARY|UNIQUE/);
    await insert(transaction, 2);
    await commit(transaction);
    expect(await readIds(otherDb)).toEqual([1, 2]);
});

test('retaining keeps the transaction open', async () => {
    const transaction = await startTransaction(context.db);
    await insert(transaction, 1);
    await promised<void>((callback) => transaction.commitRetaining(callback));
    expect(await readIds(otherDb)).toEqual([1]);

    await insert(transaction, 2);
    await promised<void>((callback) => transaction.rollbackRetaining(callback));
    await insert(transaction, 3);
    await commit(transaction);
    expect(await readIds(otherDb)).toEqual([1, 3]);
});

test('transactions of the same connection are independent', async () => {
    const [kept, discarded] = [await startTransaction(context.db), await startTransaction(context.db)];
    await Promise.all([insert(kept, 1), insert(discarded, 2)]);
    await Promise.all([commit(kept), rollback(discarded)]);
    expect(await readIds(otherDb)).toEqual([1]);
});

describe('isolation', () => {
    test.each<[string, Firebird.Isolation, number[]]>([
        ['ISOLATION_REPEATABLE_READ', Firebird.ISOLATION_REPEATABLE_READ, []],
        ['ISOLATION_READ_COMMITED', Firebird.ISOLATION_READ_COMMITED, [1]],
        ['ISOLATION_READ_COMMITED_READ_ONLY', Firebird.ISOLATION_READ_COMMITED_READ_ONLY, [1]],
        ['ISOLATION_READ_UNCOMMITTED', Firebird.ISOLATION_READ_UNCOMMITTED, [1]],
    ])('%s after another connection commits a row', async (_name, isolation, expectedIds) => {
        const transaction = await startTransaction(context.db, isolation);
        try {
            expect(await readIds(transaction)).toEqual([]);
            await insert(otherDb, 1);
            expect(await readIds(transaction)).toEqual(expectedIds);
        } finally {
            await rollback(transaction);
        }
    });

    test('ISOLATION_READ_UNCOMMITTED neither sees nor waits for uncommitted changes', async () => {
        const writer = await startTransaction(otherDb);
        await insert(writer, 1);
        const reader = await startTransaction(context.db, Firebird.ISOLATION_READ_UNCOMMITTED);
        expect(await readIds(reader)).toEqual([]);
        await Promise.all([rollback(reader), rollback(writer)]);
    });

    test('ISOLATION_READ_COMMITED_READ_ONLY refuses to write', async () => {
        const transaction = await startTransaction(context.db, Firebird.ISOLATION_READ_COMMITED_READ_ONLY);
        await expect(insert(transaction, 1)).rejects.toThrow(/read-only transaction/);
        await rollback(transaction);
    });

    test('ISOLATION_SERIALIZABLE makes other writers wait', async () => {
        const reader = await startTransaction(context.db, Firebird.ISOLATION_SERIALIZABLE);
        await readIds(reader);
        const events: string[] = [];
        const writing = insert(otherDb, 1).then(() => events.push('written'));
        // Gives the server time to run the insertion, if it were allowed
        await query(context.db, 'SELECT COUNT(*) FROM RDB$FIELDS A, RDB$FIELDS B');
        events.push('reader finished');
        await commit(reader);
        await writing;
        expect(events).toEqual(['reader finished', 'written']);
    });

    test('a concurrent update of the same row is reported as a conflict', async () => {
        await insert(context.db, 1);
        const [first, second] = [await startTransaction(context.db), await startTransaction(otherDb)];
        await readIds(second);
        await query(first, 'UPDATE ITEM SET AMOUNT = 1');
        await commit(first);
        await expect(query(second, 'UPDATE ITEM SET AMOUNT = 2')).rejects.toThrow(/update conflicts/);
        await rollback(second);
        expect(await query(context.db, 'SELECT AMOUNT FROM ITEM')).toEqual([{ amount: 1 }]);
    });
});
