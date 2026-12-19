import {randomBytes} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {Readable} from 'node:stream';
import Firebird from '../..';
import {commit, query, readBlob, rollback, startTransaction, useDatabase} from '../support/database';

const IMAGE_PATH = path.resolve(__dirname, '../image.png');

const context = useDatabase(
        'CREATE TABLE DOCUMENT (ID INTEGER, CONTENT BLOB, OTHER BLOB, TEXT BLOB SUB_TYPE TEXT CHARACTER SET UTF8)',
);

beforeEach(() => query(context.db, 'DELETE FROM DOCUMENT'));

async function store(content: Firebird.QueryValue, id = 1) {
    await query(context.db, 'INSERT INTO DOCUMENT (ID, CONTENT) VALUES (?, ?)', [id, content]);
}

async function readContent(id = 1) {
    const [{ content }] = await query(context.db, 'SELECT CONTENT FROM DOCUMENT WHERE ID = ?', [id]);
    return readBlob(content);
}

async function countDocuments(): Promise<number> {
    return (await query(context.db, 'SELECT ID FROM DOCUMENT')).length;
}

// toEqual would print the whole buffers on failure
function expectSameBytes(actual: Buffer, expected: Buffer) {
    expect(actual.length).toBe(expected.length);
    expect(actual.equals(expected)).toBe(true);
}

test.each([1, 1023, 1024, 1025, 65_535, 65_536, 1_000_000])('keeps a buffer of %d bytes', async (size) => {
    const content = randomBytes(size);
    await store(content);
    expectSameBytes(await readContent(), content);
    const [{ size: serverSize }] = await query(context.db, 'SELECT OCTET_LENGTH(CONTENT) AS SIZE FROM DOCUMENT');
    expect(Number(serverSize)).toBe(size);
});

test('stores a file stream', async () => {
    await store(createReadStream(IMAGE_PATH));
    expectSameBytes(await readContent(), await readFile(IMAGE_PATH));
});

test('stores a stream with chunks of several sizes', async () => {
    const chunks = [1, 70_000, 3, 1024, 200_000].map((size) => randomBytes(size));
    await store(Readable.from(chunks));
    expectSameBytes(await readContent(), Buffer.concat(chunks));
});

test('stores strings as UTF-8, objects as JSON and byte arrays as they are', async () => {
    await store('ação 😀', 1);
    await store({ name: 'ação', tags: [1, 2] }, 2);
    await store(new Uint8Array([0, 255, 7]), 3);
    expect((await readContent(1)).toString()).toBe('ação 😀');
    expect(JSON.parse((await readContent(2)).toString())).toEqual({ name: 'ação', tags: [1, 2] });
    await store(12345678901234567890n, 4);
    expect((await readContent(4)).toString()).toBe('12345678901234567890');
    expect(await readContent(3)).toEqual(Buffer.from([0, 255, 7]));
});

test('the server understands the text of a text blob', async () => {
    await query(context.db, 'INSERT INTO DOCUMENT (ID, TEXT) VALUES (1, ?)', ['ação']);
    expect(await query(context.db, `SELECT ID FROM DOCUMENT WHERE TEXT = 'ação' AND CHAR_LENGTH(TEXT) = 4`)).toEqual([{ id: 1 }]);
});

test('tells an empty blob from null', async () => {
    await store(Buffer.alloc(0), 1);
    await store(null, 2);
    expect(await readContent(1)).toHaveLength(0);
    expect(await query(context.db, 'SELECT CONTENT FROM DOCUMENT WHERE ID = 2')).toEqual([{ content: null }]);
});

test('stores several blobs in the same statement', async () => {
    const [content, other] = [randomBytes(100_000), randomBytes(50_000)];
    await query(context.db, 'INSERT INTO DOCUMENT (ID, CONTENT, OTHER) VALUES (?, ?, ?)', [1, Readable.from([content]), other]);
    const [row] = await query(context.db, 'SELECT CONTENT, OTHER FROM DOCUMENT');
    const [storedContent, storedOther] = await Promise.all([readBlob(row.content), readBlob(row.other)]);
    expectSameBytes(storedContent, content);
    expectSameBytes(storedOther, other);
});

test('blobs written and read at the same time are not mixed', async () => {
    const contents = Array.from({ length: 20 }, (_, index) => randomBytes(5_000 * (index + 1)));
    await Promise.all(contents.map((content, id) => store(id % 2 ? content : Readable.from([content]), id)));
    const stored = await Promise.all(contents.map((_, id) => readContent(id)));
    stored.forEach((content, id) => expectSameBytes(content, contents[id]));
});

test('reading blobs leaves no transaction open', async () => {
    await store(randomBytes(3_000));
    for (let i = 0; i < 10; i++) await readContent();
    const otherTransactions = await query(context.db,
            `SELECT MON$TRANSACTION_ID FROM MON$TRANSACTIONS
             WHERE MON$ATTACHMENT_ID = CURRENT_CONNECTION AND MON$TRANSACTION_ID <> CURRENT_TRANSACTION`);
    expect(otherTransactions).toEqual([]);
});

describe('a failing stream', () => {
    test('that does not open is reported and stores nothing', async () => {
        await expect(store(createReadStream(path.join(__dirname, 'missing.png')))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await countDocuments()).toBe(0);
    });

    test('that breaks midway is reported and does not affect the next query', async () => {
        async function* breakMidway() {
            yield randomBytes(100_000);
            throw new Error('broken stream');
        }
        await expect(store(Readable.from(breakMidway()))).rejects.toThrow('broken stream');
        expect(await countDocuments()).toBe(0);

        const content = randomBytes(10_000);
        await store(content);
        expectSameBytes(await readContent(), content);
    });

    test('that was already read is reported', async () => {
        const stream = Readable.from([Buffer.from('content')]);
        await stream.toArray();
        await expect(store(stream)).rejects.toThrow('The stream was already read or closed');
    });
});

test('blobs follow the transaction that writes them', async () => {
    const content = randomBytes(10_000);
    const discarded = await startTransaction(context.db);
    await query(discarded, 'INSERT INTO DOCUMENT (ID, CONTENT) VALUES (1, ?)', [content]);
    await rollback(discarded);
    expect(await countDocuments()).toBe(0);

    const kept = await startTransaction(context.db);
    await query(kept, 'INSERT INTO DOCUMENT (ID, CONTENT) VALUES (1, ?)', [content]);
    await commit(kept);
    expectSameBytes(await readContent(), content);
});
