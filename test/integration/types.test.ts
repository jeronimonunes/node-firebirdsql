import Firebird from '../..';
import {query, useDatabase} from '../support/database';

const COLUMN_TYPES = {
    C_SMALLINT: 'SMALLINT',
    C_INTEGER: 'INTEGER',
    C_BIGINT: 'BIGINT',
    C_NUMERIC_4: 'NUMERIC(4, 2)',
    C_NUMERIC_9: 'NUMERIC(9, 2)',
    C_NUMERIC_18: 'NUMERIC(18, 4)',
    C_FLOAT: 'FLOAT',
    C_DOUBLE: 'DOUBLE PRECISION',
    C_DATE: 'DATE',
    C_TIME: 'TIME',
    C_TIMESTAMP: 'TIMESTAMP',
    C_CHAR: 'CHAR(5) CHARACTER SET UTF8',
    C_VARCHAR: 'VARCHAR(50) CHARACTER SET UTF8',
    C_WIN1252: 'VARCHAR(50) CHARACTER SET WIN1252',
    C_NONE: 'VARCHAR(50) CHARACTER SET NONE',
    C_OCTETS: 'VARCHAR(50) CHARACTER SET OCTETS',
    C_BLOB: 'BLOB',
};
type Column = keyof typeof COLUMN_TYPES;
const COLUMNS = Object.keys(COLUMN_TYPES) as Column[];

const context = useDatabase(
        `CREATE TABLE SAMPLE (ID INTEGER, ${COLUMNS.map((column) => `${column} ${COLUMN_TYPES[column]}`).join(', ')})`);

beforeEach(() => query(context.db, 'DELETE FROM SAMPLE'));

async function store(column: Column, value: Firebird.QueryValue) {
    await query(context.db, `INSERT INTO SAMPLE (ID, ${column}) VALUES (1, ?)`, [value]);
}

async function storeLiteral(column: Column, literal: string) {
    await query(context.db, `INSERT INTO SAMPLE (ID, ${column}) VALUES (1, ${literal})`);
}

async function readBack(column: Column) {
    const [{ stored }] = await query(context.db, `SELECT ${column} AS STORED FROM SAMPLE`);
    return stored;
}

/** The stored value converted to text by the server, to check it without the decoding of the library. */
async function readAsServerText(column: Column): Promise<string> {
    const [{ stored }] = await query(context.db,
            `SELECT CAST(${column} AS VARCHAR(50) CHARACTER SET UTF8) AS STORED FROM SAMPLE`);
    return stored;
}

describe('numbers', () => {
    test.each<[Column, number]>([
        ['C_SMALLINT', -32768],
        ['C_SMALLINT', 32767],
        ['C_INTEGER', -2147483648],
        ['C_INTEGER', 2147483647],
        ['C_INTEGER', 0],
        ['C_NUMERIC_4', -12.34],
        ['C_NUMERIC_9', 1234567.89],
        ['C_NUMERIC_9', 12],
        ['C_NUMERIC_18', -9876543210.1234],
        ['C_FLOAT', 1.5],
        ['C_DOUBLE', 0.1],
    ])('%s keeps %d', async (column, value) => {
        await store(column, value);
        expect(await readBack(column)).toBe(value);
    });

    test.each([-1.5e300, 2 ** 63, -(2 ** 63), 2 ** 62])('C_DOUBLE keeps the integer %d', async (value) => {
        await store('C_DOUBLE', value);
        expect(await readBack('C_DOUBLE')).toBe(value);
    });

    test('BIGINT refuses a number beyond 64 bits', async () => {
        await expect(store('C_BIGINT', 2 ** 70)).rejects.toThrow();
    });

    test.each([0, -1, 2147483648, -2147483649, 4294967296, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER])(
            'BIGINT keeps %d', async (value) => {
                await store('C_BIGINT', value);
                expect(await readAsServerText('C_BIGINT')).toBe(String(value));
                expect(await readBack('C_BIGINT')).toBe(BigInt(value));
            });

    test.each([9223372036854775807n, -9223372036854775808n, 1n, -4294967296n])('BIGINT keeps the bigint %s', async (value) => {
        await store('C_BIGINT', value);
        expect(await readAsServerText('C_BIGINT')).toBe(String(value));
        expect(await readBack('C_BIGINT')).toBe(value);
    });

    test.each<Column>(['C_INTEGER', 'C_NUMERIC_18', 'C_DOUBLE'])('%s accepts a bigint', async (column) => {
        await store(column, 12n);
        expect(await readBack(column)).toBe(12);
    });

    test('a bigint beyond 64 bits is refused', async () => {
        await expect(store('C_BIGINT', 2n ** 63n)).rejects.toThrow('Invalid parameter 1: bigint out of range');
    });

    test('NUMERIC with many decimal places gives the nearest number', async () => {
        const [row] = await query(context.db,
                `SELECT CAST('1.23456789012345678' AS NUMERIC(18, 17)) AS MANY, CAST('-90071992547409.93' AS NUMERIC(18, 2)) AS LARGE FROM RDB$DATABASE`);
        expect(row).toEqual({ many: 1.23456789012345678, large: -90071992547409.93 });
    });
});

describe('text', () => {
    test.each(['', `it's "quoted" \\ ok`, 'ação ü 漢字 😀', 'x'.repeat(50)])('UTF8 keeps %j', async (value) => {
        await store('C_VARCHAR', value);
        expect(await readBack('C_VARCHAR')).toBe(value);
    });

    test.each([['ab', 'ab   '], ['', '     '], ['ação😀', 'ação😀'], ['漢😀', '漢😀   '], [' a ', ' a   ']])(
            'CHAR(5) gives %j padded up to its size', async (value, padded) => {
                await store('C_CHAR', value);
                expect(await readBack('C_CHAR')).toBe(padded);
            });

    test('names in system tables are padded up to their size', async () => {
        const [{ name, size }] = await query(context.db,
                `SELECT RDB$RELATION_NAME AS NAME, CHAR_LENGTH(RDB$RELATION_NAME) AS SIZE FROM RDB$RELATIONS WHERE RDB$RELATION_NAME = 'SAMPLE'`);
        expect(name).toBe('SAMPLE'.padEnd(size));
    });

    test('the server converts to the charset of the column', async () => {
        await store('C_WIN1252', 'ação €');
        expect(await readBack('C_WIN1252')).toBe('ação €');
        expect(await query(context.db, 'SELECT OCTET_LENGTH(C_WIN1252) AS SIZE FROM SAMPLE')).toEqual([{ size: 6 }]);
    });

    test.each<[Column]>([['C_NONE'], ['C_OCTETS']])('%s gives the raw bytes', async (column) => {
        await storeLiteral(column, `x'00E7FF'`);
        expect(await readBack(column)).toEqual(Buffer.from([0x00, 0xe7, 0xff]));
    });
});

function toMidnight(date: Date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

describe('dates', () => {
    const DATES: Array<[string, Date]> = [
        ['2024-02-29 23:59:59.9990', new Date(2024, 1, 29, 23, 59, 59, 999)],
        // During daylight saving time
        ['2018-12-19 10:00:00.0000', new Date(2018, 11, 19, 10)],
        ['1969-07-20 20:17:40.1230', new Date(1969, 6, 20, 20, 17, 40, 123)],
        ['1930-05-06 07:08:09.0000', new Date(1930, 4, 6, 7, 8, 9)],
        // The offset from UTC was 3:06:28
        ['1900-01-02 03:04:05.0060', new Date(1900, 0, 2, 3, 4, 5, 6)],
    ];

    test.each(DATES)('stores the timestamp %s', async (text, date) => {
        await store('C_TIMESTAMP', date);
        expect(await readAsServerText('C_TIMESTAMP')).toBe(text);
    });

    test.each(DATES)('reads the timestamp %s', async (text, date) => {
        await storeLiteral('C_TIMESTAMP', `'${text}'`);
        expect(await readBack('C_TIMESTAMP')).toEqual(date);
    });

    test.each(DATES)('stores the date of %s', async (text, date) => {
        await store('C_DATE', date);
        expect(await readAsServerText('C_DATE')).toBe(text.slice(0, 10));
    });

    test.each(DATES)('reads the date of %s', async (text, date) => {
        await storeLiteral('C_DATE', `'${text.slice(0, 10)}'`);
        expect(await readBack('C_DATE')).toEqual(toMidnight(date));
    });

    test('keeps the time', async () => {
        await store('C_TIME', new Date(2024, 0, 1, 13, 14, 15, 167));
        expect(await readAsServerText('C_TIME')).toBe('13:14:15.1670');
        const time: Date = await readBack('C_TIME');
        expect([time.getHours(), time.getMinutes(), time.getSeconds(), time.getMilliseconds()]).toEqual([13, 14, 15, 167]);
    });

    test('an invalid date is refused', async () => {
        await expect(store('C_TIMESTAMP', new Date(NaN))).rejects.toThrow('Invalid parameter 1: invalid date');
    });
});

test.each(COLUMNS)('%s accepts and gives null', async (column) => {
    await store(column, null);
    expect(await readBack(column)).toBeNull();
    expect(await query(context.db, `SELECT ID FROM SAMPLE WHERE ${column} IS NULL`)).toEqual([{ id: 1 }]);
});

test('a null parameter between others does not displace them', async () => {
    await query(context.db, 'INSERT INTO SAMPLE (ID, C_INTEGER, C_VARCHAR, C_DOUBLE) VALUES (?, ?, ?, ?)', [1, null, 'text', 2.5]);
    expect(await query(context.db, 'SELECT ID, C_INTEGER, C_VARCHAR, C_DOUBLE FROM SAMPLE'))
            .toEqual([{ id: 1, c_integer: null, c_varchar: 'text', c_double: 2.5 }]);
});

test('escape writes literals that the server reads back as the same values', async () => {
    const text = `it's "quoted" \\ ação`;
    const moment = new Date(2024, 0, 31, 13, 14, 15);
    const [row] = await query(context.db,
            `SELECT CAST(${Firebird.escape(text)} AS VARCHAR(50)) AS TEXT, ${Firebird.escape(-1.5)} AS AMOUNT, ${Firebird.escape(1234567890123n)} AS BIG,
                    CAST(${Firebird.escape(moment)} AS TIMESTAMP) AS MOMENT, ${Firebird.escape(null)} AS NOTHING
             FROM RDB$DATABASE`);
    expect(row).toEqual({ text, amount: -1.5, big: 1234567890123n, moment, nothing: null });
});

const describeWithBooleans = firebirdVersion === '2.5' ? describe.skip : describe;

describeWithBooleans('BOOLEAN', () => {
    beforeAll(() => query(context.db, 'CREATE TABLE FLAG (ID INTEGER, ACTIVE BOOLEAN)'));
    beforeEach(() => query(context.db, 'DELETE FROM FLAG'));

    test('is read along with the columns after it', async () => {
        const rows = await query(context.db,
                'SELECT TRUE AS IS_ON, FALSE AS IS_OFF, CAST(NULL AS BOOLEAN) AS IS_NULL, 7 AS ID FROM RDB$DATABASE');
        expect(rows).toEqual([{ is_on: true, is_off: false, is_null: null, id: 7 }]);
    });

    test.each([[true, 'TRUE'], [false, 'FALSE'], [null, null]])('stores %s', async (value, serverText) => {
        await query(context.db, 'INSERT INTO FLAG (ID, ACTIVE) VALUES (1, ?)', [value]);
        expect(await query(context.db, 'SELECT CAST(ACTIVE AS VARCHAR(5) CHARACTER SET UTF8) AS STORED FROM FLAG'))
                .toEqual([{ stored: serverText }]);
    });
});

const describeWithInt128 = firebirdVersion === '2.5' ? describe.skip : describe;

describeWithInt128('INT128', () => {
    const LARGEST = 2n ** 127n - 1n;

    beforeAll(() => query(context.db, 'CREATE TABLE HUGE (ID INTEGER, AMOUNT INT128)'));
    beforeEach(() => query(context.db, 'DELETE FROM HUGE'));

    test.each([LARGEST, -LARGEST - 1n, 2n ** 64n, -(2n ** 64n) - 1n, 2n ** 63n, -1n, 0n])('keeps %s', async (value) => {
        await query(context.db, 'INSERT INTO HUGE (ID, AMOUNT) VALUES (1, ?)', [value]);
        expect(await query(context.db, 'SELECT AMOUNT, CAST(AMOUNT AS VARCHAR(50) CHARACTER SET UTF8) AS TEXT, ID FROM HUGE'))
                .toEqual([{ amount: value, text: String(value), id: 1 }]);
    });

    test('accepts numbers and null', async () => {
        for (const [id, value] of [[1, 42], [2, null]]) await query(context.db, 'INSERT INTO HUGE (ID, AMOUNT) VALUES (?, ?)', [id, value]);
        expect(await query(context.db, 'SELECT AMOUNT FROM HUGE ORDER BY ID')).toEqual([{ amount: 42n }, { amount: null }]);
    });

    test('refuses a bigint beyond 128 bits', async () => {
        await expect(query(context.db, 'INSERT INTO HUGE (AMOUNT) VALUES (?)', [LARGEST + 1n])).rejects.toThrow('bigint out of range');
    });

    test('is the type of the SUM of a BIGINT', async () => {
        await store('C_BIGINT', 2n ** 62n);
        await store('C_BIGINT', 2n ** 62n);
        expect(await query(context.db, 'SELECT SUM(C_BIGINT) AS TOTAL FROM SAMPLE')).toEqual([{ total: 2n ** 63n }]);
    });

    test('with decimal places is a number', async () => {
        expect(await query(context.db, `SELECT CAST('-123.45' AS NUMERIC(38, 2)) AS AMOUNT FROM RDB$DATABASE`)).toEqual([{ amount: -123.45 }]);
    });
});
