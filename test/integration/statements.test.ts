import Firebird from '../..';
import {commit, promised, query, startTransaction, useDatabase} from '../support/database';

const SQL_VARCHAR = 448;
const SQL_INTEGER = 496;

const context = useDatabase('CREATE TABLE ITEM (ID INTEGER NOT NULL PRIMARY KEY, NAME VARCHAR(50))');
let transaction: Firebird.Transaction;
let statement: Firebird.Statement;

beforeEach(async () => {
    await query(context.db, 'DELETE FROM ITEM');
    for (const id of [1, 2, 3, 4, 5]) await query(context.db, 'INSERT INTO ITEM (ID, NAME) VALUES (?, ?)', [id, `name ${id}`]);
    transaction = await startTransaction(context.db);
});

afterEach(async () => {
    await promised<void>((callback) => statement.drop(callback));
    await commit(transaction);
});

async function prepare(sql: string) {
    statement = await promised((callback) => context.db.newStatement(sql, callback));
}

function run(params: Firebird.QueryValues, options?: Firebird.StatementOptions) {
    return promised<void>((callback) => statement.execute(transaction, params, callback, options));
}

test('describes parameters and columns', async () => {
    await prepare('SELECT ID, NAME FROM ITEM WHERE ID = ?');
    expect(statement.input).toMatchObject([{ type: SQL_INTEGER }]);
    expect(statement.output).toMatchObject([
        { type: SQL_INTEGER, alias: 'ID', relation: 'ITEM' },
        { type: SQL_VARCHAR, alias: 'NAME', relation: 'ITEM' },
    ]);
});

test('is executed several times with different parameters', async () => {
    await prepare('SELECT NAME FROM ITEM WHERE ID = ?');
    for (const id of [1, 3, 5]) {
        await run([id]);
        expect(await promised((callback) => statement.fetchAll(transaction, callback))).toEqual([[`name ${id}`]]);
        await promised<void>((callback) => statement.close(callback));
    }
});

test('fetch gives the rows in parts', async () => {
    await prepare('SELECT ID FROM ITEM ORDER BY ID');
    await run([], { asObject: true });
    const rows: Firebird.Row[] = [];
    for (let isFinished = false; !isFinished;) {
        const part = await promised<Firebird.FetchResult<Firebird.Row>>((callback) => statement.fetch(transaction, 2, callback));
        expect(part.data!.length).toBeLessThanOrEqual(2);
        rows.push(...part.data!);
        isFinished = part.fetched;
    }
    expect(rows).toEqual([1, 2, 3, 4, 5].map((id) => ({ id })));
});

test('inserts rows repeatedly', async () => {
    await prepare('INSERT INTO ITEM (ID, NAME) VALUES (?, ?)');
    for (const id of [6, 7, 8]) await run([id, `name ${id}`]);
    expect(await query(transaction, 'SELECT ID, NAME FROM ITEM WHERE ID > 5 ORDER BY ID'))
            .toEqual([6, 7, 8].map((id) => ({ id, name: `name ${id}` })));
});

test('gives the execution plan when asked', async () => {
    const { connection } = context.db;
    statement = await promised((callback) => connection.allocateStatement(callback));
    await promised<Firebird.Statement>((callback) =>
            connection.prepareStatement(transaction, statement, 'SELECT NAME FROM ITEM WHERE ID = 1', true, callback));
    expect(statement.plan).toMatch(/PLAN \(ITEM INDEX/);
});
