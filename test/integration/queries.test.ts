import Firebird from '../..';
import {execute, promised, query, useDatabase} from '../support/database';

const ISC_UNIQUE_KEY_VIOLATION = 335544665;
const ISC_ARITHMETIC_EXCEPTION = 335544321;
const ISC_DSQL_ERROR = 335544569;

const MORE_THAN_TWO_FETCHES = 450;

function numbersUpTo(last: number) {
    return Array.from({ length: last }, (_, index) => index + 1);
}

const context = useDatabase(
        'CREATE TABLE ITEM (ID INTEGER NOT NULL PRIMARY KEY, NAME VARCHAR(50))',
        `CREATE PROCEDURE NUMBERS (LAST_N INTEGER) RETURNS (N INTEGER) AS
         BEGIN
             N = 1;
             WHILE (N <= LAST_N) DO BEGIN SUSPEND; N = N + 1; END
         END`,
        'CREATE PROCEDURE ADD_ONE (A INTEGER) RETURNS (RESULT INTEGER) AS BEGIN RESULT = A + 1; END',
        'CREATE PROCEDURE ADD_ITEM (ID INTEGER) AS BEGIN INSERT INTO ITEM (ID) VALUES (:ID); END',
);

beforeEach(() => query(context.db, 'DELETE FROM ITEM'));

async function countItems(): Promise<number> {
    return (await query(context.db, 'SELECT ID FROM ITEM')).length;
}

async function sequentially(sql: string, params: Firebird.QueryValues, asArray = false) {
    const received: Array<{ row: Firebird.Row, index: number }> = [];
    await promised<unknown>((callback) => context.db.sequentially<Firebird.Row>(
            sql, params, (row, index) => received.push({ row, index }), callback, asArray));
    return received;
}

describe('results', () => {
    test('query gives objects and execute gives arrays', async () => {
        const sql = `SELECT 1 AS ID, CAST('Peter' AS VARCHAR(50)) AS NAME FROM RDB$DATABASE`;
        expect(await query(context.db, sql)).toEqual([{ id: 1, name: 'Peter' }]);
        expect(await execute(context.db, sql)).toEqual([[1, 'Peter']]);
    });

    test('a query without rows gives an empty array', async () => {
        expect(await query(context.db, 'SELECT * FROM ITEM')).toEqual([]);
    });

    test('rows of several fetches come complete and in order', async () => {
        const rows = await query(context.db, 'SELECT N FROM NUMBERS(?)', [MORE_THAN_TWO_FETCHES]);
        expect(rows.map((row: { n: number }) => row.n)).toEqual(numbersUpTo(MORE_THAN_TWO_FETCHES));
    });

    test('rows larger than a network packet are decoded', async () => {
        const rows = await query(context.db,
                `SELECT N, CAST(RPAD('', 7000, 'ã') || N AS VARCHAR(7010) CHARACTER SET UTF8) AS TEXT FROM NUMBERS(300)`);
        expect(rows).toHaveLength(300);
        for (const { n, text } of rows) expect(text === 'ã'.repeat(7000) + n).toBe(true);
    });

    test('the callback receives the description of the columns', async () => {
        const [meta, isSelect] = await new Promise<[Firebird.ColumnMetadata[]?, boolean?]>((resolve, reject) =>
                context.db.query('SELECT ID, NAME AS OTHER FROM ITEM', (err, _rows, meta, isSelect) =>
                        err ? reject(err) : resolve([meta, isSelect])));
        expect(isSelect).toBe(true);
        expect(meta).toMatchObject([
            { alias: 'ID', field: 'ID', relation: 'ITEM' },
            { alias: 'OTHER', field: 'NAME', relation: 'ITEM', nullable: true },
        ]);
    });

    test('RETURNING gives a single row', async () => {
        const sql = 'INSERT INTO ITEM (ID, NAME) VALUES (?, ?) RETURNING ID, NAME';
        expect(await query(context.db, sql, [1, 'Peter'])).toEqual({ id: 1, name: 'Peter' });
        expect(await countItems()).toBe(1);
    });

    test('procedures give their output, if they have one', async () => {
        expect(await query(context.db, 'EXECUTE PROCEDURE ADD_ONE(?)', [41])).toEqual({ result: 42 });
        expect(await query(context.db, 'EXECUTE PROCEDURE ADD_ITEM(?)', [1])).toBeUndefined();
        expect(await countItems()).toBe(1);
    });
});

describe('sequentially', () => {
    test('gives each row once, with its index', async () => {
        expect(await sequentially('SELECT N FROM NUMBERS(?)', [MORE_THAN_TWO_FETCHES]))
                .toEqual(numbersUpTo(MORE_THAN_TWO_FETCHES).map((n, index) => ({ row: { n }, index })));
    });

    test('gives arrays when asked', async () => {
        expect(await sequentially('SELECT N FROM NUMBERS(?)', [2], true))
                .toEqual([{ row: [1], index: 0 }, { row: [2], index: 1 }]);
    });

    test('gives the row of a RETURNING clause', async () => {
        expect(await sequentially('INSERT INTO ITEM (ID) VALUES (?) RETURNING ID', [1]))
                .toEqual([{ row: { id: 1 }, index: 0 }]);
    });

    test('reports an error', async () => {
        await expect(sequentially('SELECT 1 / (N - 1) FROM NUMBERS(?)', [2]))
                .rejects.toMatchObject({ gdscodes: expect.arrayContaining([ISC_ARITHMETIC_EXCEPTION]) });
    });
});

test('sequentially gives the rows received before an error', async () => {
    const received: number[] = [];
    await expect(promised((callback) => context.db.sequentially<{ n: number }>('SELECT N, 1 / (N - 300) AS X FROM NUMBERS(400)',
            (row) => received.push(row.n), callback)))
            .rejects.toMatchObject({ gdscodes: expect.arrayContaining([ISC_ARITHMETIC_EXCEPTION]) });
    expect(received).toEqual(numbersUpTo(299));
});

describe('errors reach the callback and leave the connection usable', () => {
    afterEach(async () => {
        expect(await query(context.db, 'SELECT 1 AS ID FROM RDB$DATABASE')).toEqual([{ id: 1 }]);
    });

    test('invalid SQL', async () => {
        await expect(query(context.db, 'SELEC 1')).rejects.toMatchObject({
            gdscodes: expect.arrayContaining([ISC_DSQL_ERROR]),
            message: expect.stringMatching(/Token unknown/),
        });
    });

    test('duplicate key', async () => {
        await query(context.db, 'INSERT INTO ITEM (ID) VALUES (1)');
        await expect(query(context.db, 'INSERT INTO ITEM (ID) VALUES (?)', [1]))
                .rejects.toMatchObject({ gdscodes: expect.arrayContaining([ISC_UNIQUE_KEY_VIOLATION]) });
        expect(await countItems()).toBe(1);
    });

    test('failure in the middle of the rows', async () => {
        await expect(query(context.db, 'SELECT 1 / (N - 300) FROM NUMBERS(400)'))
                .rejects.toMatchObject({ gdscodes: expect.arrayContaining([ISC_ARITHMETIC_EXCEPTION]) });
    });

    test('wrong number of parameters', async () => {
        await expect(query(context.db, 'INSERT INTO ITEM (ID, NAME) VALUES (?, ?)', [1]))
                .rejects.toThrow('Expected parameters: 2');
        expect(await countItems()).toBe(0);
    });

    test('text longer than the column', async () => {
        await expect(query(context.db, 'INSERT INTO ITEM (ID, NAME) VALUES (?, ?)', [1, 'x'.repeat(51)]))
                .rejects.toMatchObject({ gdscodes: expect.arrayContaining([ISC_ARITHMETIC_EXCEPTION]) });
        expect(await countItems()).toBe(0);
    });
});

test('queries made at the same time get their own answers', async () => {
    const expected = numbersUpTo(100).map((n) => [{ id: n, name: `name ${n}` }]);
    const answers = await Promise.all(numbersUpTo(100).map((n) => query(context.db,
            'SELECT CAST(? AS INTEGER) AS ID, CAST(? AS VARCHAR(50)) AS NAME FROM RDB$DATABASE', [n, `name ${n}`])));
    expect(answers).toEqual(expected);
});

test('each of the queries made at the same time gets its own error', async () => {
    const outcomes = await Promise.allSettled(numbersUpTo(100).map((n) => query(context.db,
            'SELECT CAST(10 / CAST(? AS INTEGER) AS INTEGER) AS X, CAST(? AS INTEGER) AS ID FROM RDB$DATABASE', [n % 2, n])));
    outcomes.forEach((outcome, index) => {
        const n = index + 1;
        if (n % 2) expect(outcome).toEqual({ status: 'fulfilled', value: [{ x: 10, id: n }] });
        else expect(outcome).toMatchObject({ reason: { gdscodes: expect.arrayContaining([ISC_ARITHMETIC_EXCEPTION]) } });
    });
});

test('queries leave no statement open on the server', async () => {
    for (const n of numbersUpTo(20)) await query(context.db, 'INSERT INTO ITEM (ID) VALUES (?)', [n]);
    expect(await countItems()).toBe(20);
    const open = await query(context.db, `SELECT MON$STATEMENT_ID FROM MON$STATEMENTS WHERE MON$SQL_TEXT STARTING WITH 'INSERT INTO ITEM'`);
    expect(open).toEqual([]);
});
