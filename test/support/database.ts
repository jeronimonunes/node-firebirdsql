import {randomUUID} from 'node:crypto';
import Firebird from '../..';
import {FIREBIRD_PASSWORD, FIREBIRD_USER, getFirebirdServer} from './firebird-server';

// Not a union, whose overloads TypeScript would not resolve
type Queryable = Pick<Firebird.Transaction, 'query' | 'execute'>;

/** Turns a callback style call into a promise. */
export function promised<T>(start: (callback: Firebird.Callback<T>) => void): Promise<T> {
    return new Promise((resolve, reject) => start((err, result) => err ? reject(err) : resolve(result as T)));
}

export function newDatabaseOptions(): Firebird.AttachOptions & { database: string } {
    const { host, port } = getFirebirdServer();
    return { host, port, user: FIREBIRD_USER, password: FIREBIRD_PASSWORD, database: `/tmp/${randomUUID()}.fdb` };
}

export function attach(options: Firebird.AttachOptions) {
    return promised<Firebird.Database>((callback) => Firebird.attach(options, callback));
}

export function create(options: Firebird.AttachOptions) {
    return promised<Firebird.Database>((callback) => Firebird.create(options, callback));
}

export function attachOrCreate(options: Firebird.AttachOptions) {
    return promised<Firebird.Database>((callback) => Firebird.attachOrCreate(options, callback));
}

export function detach(db: Firebird.Database) {
    return promised<void>((callback) => db.detach(callback));
}

/** Rows as objects, or a single object for `RETURNING`. */
export function query(target: Queryable, sql: string, params: Firebird.QueryValues = []): Promise<any> {
    return promised((callback) => target.query(sql, params, callback));
}

/** Rows as arrays, or a single array for `RETURNING`. */
export function execute(target: Queryable, sql: string, params: Firebird.QueryValues = []): Promise<any> {
    return promised((callback) => target.execute(sql, params, callback));
}

export function startTransaction(db: Firebird.Database, isolation = Firebird.ISOLATION_REPEATABLE_READ) {
    return promised<Firebird.Transaction>((callback) => db.transaction(isolation, callback));
}

export function commit(transaction: Firebird.Transaction) {
    return promised<void>((callback) => transaction.commit(callback));
}

export function rollback(transaction: Firebird.Transaction) {
    return promised<void>((callback) => transaction.rollback(callback));
}

export function readBlob(reader: Firebird.BlobReader): Promise<Buffer> {
    return new Promise((resolve, reject) => reader((err, _name, emitter) => {
        if (err) return reject(err);
        const chunks: Buffer[] = [];
        emitter!.on('data', (chunk) => chunk && chunks.push(chunk));
        emitter!.on('end', () => resolve(Buffer.concat(chunks)));
        emitter!.on('error', reject);
    }));
}

export interface TestDatabase {
    db: Firebird.Database;
    options: Firebird.AttachOptions;
}

/** Gives the test file a database of its own, created with the given statements. */
export function useDatabase(...schema: string[]): TestDatabase {
    const context = {} as TestDatabase;
    beforeAll(async () => {
        context.options = newDatabaseOptions();
        context.db = await create(context.options);
        for (const statement of schema) await query(context.db, statement);
    });
    afterAll(() => detach(context.db));
    return context;
}
