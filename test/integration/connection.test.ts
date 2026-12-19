import Firebird from '../..';
import {attach, attachOrCreate, create, detach, newDatabaseOptions, query} from '../support/database';
import {runServerTool} from '../support/firebird-server';

const ISC_LOGIN_ERROR = firebirdVersion === '2.5' ? 335544472 : 335545106;
const ISC_IO_OPEN_ERROR = 335544734;
const ISC_SHUTDOWN = 335544528;

async function createDatabaseWithOneRow() {
    const options = newDatabaseOptions();
    const db = await create(options);
    await query(db, 'CREATE TABLE ITEM (ID INTEGER)');
    await query(db, 'INSERT INTO ITEM (ID) VALUES (7)');
    await detach(db);
    return options;
}

async function readItems(options: Firebird.AttachOptions) {
    const db = await attach(options);
    try {
        return await query(db, 'SELECT ID FROM ITEM');
    } finally {
        await detach(db);
    }
}

// Known bug: the size is sent with its bytes in the wrong order, so the server uses its default
test.failing('creates a database with the given page size', async () => {
    const db = await create({ ...newDatabaseOptions(), pageSize: 16384 });
    const [{ page_size }] = await query(db, 'SELECT MON$PAGE_SIZE AS PAGE_SIZE FROM MON$DATABASE');
    await detach(db);
    expect(page_size).toBe(16384);
});

test('attaches to an existing database', async () => {
    expect(await readItems(await createDatabaseWithOneRow())).toEqual([{ id: 7 }]);
});

test('reports a database that does not exist', async () => {
    await expect(attach(newDatabaseOptions()))
            .rejects.toMatchObject({ gdscodes: expect.arrayContaining([ISC_IO_OPEN_ERROR]) });
});

test('reports a wrong password', async () => {
    const options = await createDatabaseWithOneRow();
    await expect(attach({ ...options, password: 'wrong' }))
            .rejects.toMatchObject({ gdscodes: expect.arrayContaining([ISC_LOGIN_ERROR]) });
});

// Firebird 2.5 stops answering every connection when asked to overwrite a database
const testExceptOn2_5 = firebirdVersion === '2.5' ? test.skip : test;

testExceptOn2_5('create overwrites an existing database', async () => {
    const options = await createDatabaseWithOneRow();
    await detach(await create(options));
    await expect(readItems(options)).rejects.toThrow(/Table unknown/i);
});

test('attachOrCreate creates a database that does not exist', async () => {
    const options = newDatabaseOptions();
    await detach(await attachOrCreate(options));
    await detach(await attach(options));
});

test('attachOrCreate keeps the data of an existing database', async () => {
    const options = await createDatabaseWithOneRow();
    await detach(await attachOrCreate(options));
    expect(await readItems(options)).toEqual([{ id: 7 }]);
});

test('attachOrCreate does not overwrite a database that is shut down', async () => {
    const options = await createDatabaseWithOneRow();
    const address = `127.0.0.1:${options.database}`;
    await runServerTool('gfix', ['-shut', 'full', '-force', '0', address]);

    await expect(attachOrCreate(options)).rejects.toMatchObject({ gdscodes: expect.arrayContaining([ISC_SHUTDOWN]) });

    await runServerTool('gfix', ['-online', address]);
    expect(await readItems(options)).toEqual([{ id: 7 }]);
});

test('detach waits for the running queries', async () => {
    const db = await attach(await createDatabaseWithOneRow());
    const running = query(db, 'SELECT ID FROM ITEM');
    const detached = detach(db);
    expect(await running).toEqual([{ id: 7 }]);
    await detached;
    await expect(query(db, 'SELECT ID FROM ITEM')).rejects.toThrow();
});

test('connections do not share events', async () => {
    const options = await createDatabaseWithOneRow();
    const [first, second] = await Promise.all([attach(options), attach(options)]);
    const queriesOfFirst: string[] = [];
    first.on('query', (sql) => queriesOfFirst.push(sql));

    await query(second, 'SELECT 2 FROM RDB$DATABASE');
    await query(first, 'SELECT 1 FROM RDB$DATABASE');

    await Promise.all([detach(first), detach(second)]);
    expect(queriesOfFirst).toEqual(['SELECT 1 FROM RDB$DATABASE']);
});
