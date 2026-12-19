/// <reference types="node" />

import { EventEmitter } from 'events';
import { Readable } from 'stream';

/** Pure JavaScript, callback-based Firebird client. */
declare namespace Firebird {
  /** Error given to callbacks and to the `error` event. */
  interface FirebirdError extends Error {
    /** Firebird error codes, present only in errors sent by the server. */
    gdscodes?: number[];
  }

  /** First argument of every callback: an error, or `undefined` or `null` on success. */
  type CallbackError = FirebirdError | null | undefined;

  /** Node.js style callback. `result` is only present on success. */
  type Callback<T = void> = (err: CallbackError, result?: T) => void;

  /** Connection settings. */
  interface AttachOptions {
    /** Server address. Default: `127.0.0.1`. */
    host?: string;
    /** Server port. Default: `3050`. */
    port?: number;
    /** Path of the database file on the server, or its alias. */
    database?: string;
    /** Same as `database`, used when `database` is not given. */
    filename?: string;
    /** Default: `SYSDBA`. */
    user?: string;
    /** Default: `masterkey`. It is sent unencrypted. */
    password?: string;
    /** SQL role to assume. */
    role?: string | null;
    /** Page size in bytes, used only when creating a database. Default: `4096`. */
    pageSize?: number;
  }

  /** Transaction parameters, as given by the `ISOLATION_*` constants. */
  type Isolation = ReadonlyArray<number>;

  /**
   * Sees what other transactions have committed. When a row has an uncommitted change, reads its last
   * committed version. Firebird never exposes uncommitted data.
   */
  const ISOLATION_READ_UNCOMMITTED: Isolation;
  /**
   * Sees what other transactions have committed. When a row has an uncommitted change, waits for that
   * transaction to finish.
   */
  const ISOLATION_READ_COMMITED: Isolation;
  /** Sees the database as it was when the transaction started. This is the default. */
  const ISOLATION_REPEATABLE_READ: Isolation;
  /** Like `ISOLATION_REPEATABLE_READ`, also locking the tables it uses against changes by other transactions. */
  const ISOLATION_SERIALIZABLE: Isolation;
  /** Like `ISOLATION_READ_COMMITED`, without permission to write. */
  const ISOLATION_READ_COMMITED_READ_ONLY: Isolation;

  /**
   * Value for a `?` placeholder.
   *
   * BLOB columns accept strings (stored as UTF-8), buffers, byte arrays, readable streams and any other
   * object (stored as JSON). Date and time columns accept a `Date` or anything `new Date()` understands.
   * A `bigint` must fit in the column: 64 bits, or 128 bits for `INT128` columns.
   */
  type QueryValue = string | number | bigint | boolean | Date | Buffer | Uint8Array | Readable | Record<string, any> | null;
  /** One value for each placeholder. A single value does not need an array. */
  type QueryValues = QueryValue | ReadonlyArray<QueryValue> | undefined;

  /** Value that can be written into SQL text by `escape`. */
  type EscapableValue = string | number | bigint | boolean | Date | null | undefined;

  /** How the rows of a statement are delivered. */
  interface StatementOptions {
    /** Gives rows as objects, with column names in lower case, instead of arrays. */
    asObject?: boolean;
    /** Does not collect the rows: they are only given to `on` and to the `row` event. */
    asStream?: boolean;
    /** Called for each row. `index` starts at 0 and counts all rows of the execution. */
    on?(row: Row, index: number): void;
  }

  /** Row with its values in the order of the columns. */
  type RowArray = any[];
  /** Row with its values by column name, in lower case. */
  interface RowObject {
    [column: string]: any;
  }
  /**
   * Values are strings, numbers, dates or `null`, except:
   * - BLOB columns: a {@link BlobReader};
   * - `BIGINT` and `INT128` columns: a `bigint`, which `JSON.stringify` does not accept;
   * - text columns with charset `NONE` or `OCTETS`: a `Buffer`.
   */
  type Row = RowArray | RowObject;

  /**
   * Value of a BLOB column that is not null: a function that reads its content.
   *
   * The callback receives the column name (or its position, when rows are arrays) and the emitter of the
   * content. Add the listeners inside the callback, and keep the connection open until `end` or `error`.
   *
   * @example
   * rows[0].picture((err, name, emitter) => {
   *   if (err) throw err;
   *   const chunks = [];
   *   emitter.on('data', (chunk) => chunk && chunks.push(chunk));
   *   emitter.on('end', () => save(Buffer.concat(chunks)));
   *   emitter.on('error', (error) => console.error(error));
   * });
   */
  type BlobReader = (
    callback: (err: CallbackError, name?: string | number, emitter?: BlobEmitter) => void
  ) => void;

  /** Emits the content of a BLOB. Without an `error` listener, a failure to read it ends the process. */
  interface BlobEmitter extends EventEmitter {
    /** Part of the content. It is `undefined` when the BLOB is empty. */
    on(event: 'data', listener: (chunk: Buffer | undefined) => void): this;
    /** The content was fully read and its transaction has ended, so it is safe to detach. */
    on(event: 'end', listener: () => void): this;
    /** Reading failed. No other event follows. */
    on(event: 'error', listener: (error: FirebirdError) => void): this;
    on(event: string | symbol, listener: (...args: any[]) => void): this;
  }

  /** Description of a placeholder of a prepared statement. */
  interface ParameterMetadata {
    /** Firebird SQL type code, such as `448` for `VARCHAR`, `496` for `INTEGER` and `520` for `BLOB`. */
    type: number;
    /** Whether it accepts `NULL`. */
    nullable: boolean;
    /** Charset of text columns, or subtype of `BLOB`, `NUMERIC` and `DECIMAL` columns. */
    subType: number;
    /** Decimal places of `NUMERIC` and `DECIMAL` columns, as a negative number. */
    scale: number;
    /** Maximum size in bytes. */
    length: number;
  }

  /** Description of a column of a result. */
  interface ColumnMetadata extends ParameterMetadata {
    /** Name of the column in the result. */
    alias: string;
    /** Name of the column in its table or, in expressions, of the operation, such as `COUNT`. */
    field: string;
    /** Table of the column. Empty for expressions. */
    relation: string;
  }

  /** Rows given by one fetch. */
  interface FetchResult<T extends Row = RowArray> {
    /** `null` when the statement was executed with `asStream`. */
    data: T[] | null;
    /** Whether there are no more rows. */
    fetched: boolean;
  }

  /**
   * Result of a query:
   * - `SELECT`: an array of rows, or `null` when they are streamed;
   * - `INSERT ... RETURNING` and `EXECUTE PROCEDURE`: a single row;
   * - statements that return nothing: `undefined`.
   */
  type QueryResult<T extends Row = RowArray> = T[] | T | null | undefined;

  /**
   * Receives the result of a query.
   *
   * `meta` describes the columns, and `isSelect` tells an array of rows from a single row. Both are
   * `undefined` for statements that return nothing.
   */
  type QueryCallback<T extends Row = RowArray> = (
    err: CallbackError,
    result?: QueryResult<T>,
    meta?: ColumnMetadata[],
    isSelect?: boolean
  ) => void;

  /** Called for each row of `sequentially`. `index` starts at 0. */
  type SequentialHandler<T extends Row = RowObject> = (row: T, index: number) => void;

  /**
   * Writes a value as a SQL literal, with quotes when needed. Prefer query parameters whenever possible.
   *
   * @throws If the value is not of an accepted type.
   */
  function escape(value: EscapableValue): string;
  /** Connects to an existing database. */
  function attach(options: AttachOptions, callback: Callback<Database>): void;
  /** Creates a database and connects to it. **An existing database is overwritten.** */
  function create(options: AttachOptions, callback: Callback<Database>): void;
  /**
   * Connects to a database, creating it if it does not exist. It never overwrites an existing file: any other
   * failure to connect is given to the callback.
   */
  function attachOrCreate(options: AttachOptions, callback: Callback<Database>): void;
  /**
   * Opens `max` connections to be shared.
   *
   * The callback, if given, is called once all of them are open. If one fails, the pool is closed and the
   * error is given to the callback and to every `get`.
   */
  function pool(max: number, options: AttachOptions, callback?: Callback<Pool>): Pool;

  /** Set of connections opened by {@link pool}. */
  interface Pool {
    /** Open connections, both free and in use. */
    readonly db: Database[];
    /** Callbacks of `get` waiting for a free connection. */
    readonly pending: Array<Callback<Database>>;
    /** Whether all connections are open. */
    isReady: boolean;
    /** Whether the pool was closed, by `destroy` or because a connection failed to open. */
    readonly isDestroyed: boolean;
    /** Why the pool closed by itself, or `null`. */
    readonly closeError: FirebirdError | null;
    /** Gives a connection as soon as one is free. Return it to the pool with `db.detach()`. */
    get(callback: Callback<Database>): this;
    /** Gives a free connection to the next `get` waiting. The pool calls it when needed. */
    check(): this;
    /** Closes all connections, even those in use. Use `destroy` to also refuse new requests. */
    detach(): this;
    /** Closes the pool and all its connections. Waiting and later calls to `get` receive an error. */
    destroy(): this;
  }

  /**
   * Connection to a database.
   *
   * If it is lost, running queries receive an error and the client keeps trying to reconnect until it
   * succeeds or `detach` is called. Queries made in the meantime fail.
   */
  interface Database extends EventEmitter {
    /** Current low-level connection. It is replaced after reconnecting. */
    readonly connection: Connection;

    /** Same as {@link Firebird.escape}. */
    escape(value: EscapableValue): string;
    /**
     * Closes the connection, or returns it to its pool, after the running commands finish.
     *
     * @param force Closes it right away, even if it belongs to a pool.
     */
    detach(callback?: Callback<void>, force?: boolean): this;
    /** Starts a transaction, with `ISOLATION_REPEATABLE_READ` unless another isolation is given. */
    transaction(callback: Callback<Transaction>): this;
    /** Starts a transaction with the given isolation. */
    transaction(isolation: Isolation, callback: Callback<Transaction>): this;
    /** Same as `transaction`. */
    startTransaction(callback: Callback<Transaction>): this;
    /** Same as `transaction`. */
    startTransaction(isolation: Isolation, callback: Callback<Transaction>): this;
    /** Prepares a statement, to be executed in any transaction of this connection. Release it with `drop`. */
    newStatement(query: string, callback: Callback<Statement>): this;

    /** Runs a query in its own transaction, giving rows as arrays. It is rolled back on error. */
    execute(query: string, callback?: QueryCallback<RowArray>): this;
    /** Runs a query with parameters in its own transaction, giving rows as arrays unless `options` says otherwise. */
    execute<T extends Row = RowArray>(
      query: string,
      params: QueryValues,
      callback?: QueryCallback<T>,
      options?: StatementOptions
    ): this;

    /** Runs a query in its own transaction, giving rows as objects. It is rolled back on error. */
    query(query: string, callback?: QueryCallback<RowObject>): this;
    /**
     * Runs a query with parameters in its own transaction, giving rows as objects. It is rolled back on error.
     *
     * @example
     * db.query('SELECT * FROM USERS WHERE ID = ?', [1], (err, rows) => console.log(err || rows));
     */
    query(query: string, params: QueryValues, callback?: QueryCallback<RowObject>): this;

    /**
     * Runs a query giving one row at a time, without keeping them all in memory.
     *
     * @param done Called after the last row, or on error.
     * @param asArray Gives rows as arrays instead of objects.
     */
    sequentially<T extends Row = RowObject>(
      query: string,
      onRow: SequentialHandler<T>,
      done?: QueryCallback<T>,
      asArray?: boolean
    ): this;
    /**
     * Runs a query with parameters giving one row at a time, without keeping them all in memory.
     *
     * @param done Called after the last row, or on error.
     * @param asArray Gives rows as arrays instead of objects.
     */
    sequentially<T extends Row = RowObject>(
      query: string,
      params: QueryValues,
      onRow: SequentialHandler<T>,
      done?: QueryCallback<T>,
      asArray?: boolean
    ): this;

    /** A row was received, from any query of this connection. */
    on(event: 'row', listener: (row: Row, index: number, isObjectMode: boolean | undefined) => void): this;
    /** A group of up to 200 rows was received. It is `null` when the rows are streamed. */
    on(event: 'result', listener: (rows: Row[] | null) => void): this;
    /** A query was prepared. */
    on(event: 'query', listener: (query: string) => void): this;
    /** The database was created, by `create` or `attachOrCreate`. It is not emitted by `attach`. */
    on(event: 'attach', listener: (db?: Database) => void): this;
    /** The connection was closed or, when `isPoolConnection` is true, returned to its pool. */
    on(event: 'detach', listener: (isPoolConnection: boolean) => void): this;
    /** The connection was lost and is working again. */
    on(event: 'reconnect', listener: () => void): this;
    /** The connection failed, or was used while closed. Errors of queries only go to their callbacks. */
    on(event: 'error', listener: (error: FirebirdError) => void): this;
    /** A transaction was requested. `isolation` is empty when the default is used. */
    on(event: 'transaction', listener: (isolation?: Isolation | null) => void): this;
    /** A commit was requested. */
    on(event: 'commit', listener: () => void): this;
    /** A rollback was requested. */
    on(event: 'rollback', listener: () => void): this;
    on(event: string | symbol, listener: (...args: any[]) => void): this;
  }

  /** Transaction started by `db.transaction`. Finish it with `commit` or `rollback`. */
  interface Transaction {
    /** Identifier given by the server. */
    readonly handle: number;
    /** Connection it belongs to. */
    readonly connection: Connection;
    /** Database it belongs to. */
    readonly db: Database;

    /** Prepares a statement. Release it with `drop`. */
    newStatement(query: string, callback: Callback<Statement>): void;

    /** Runs a query, giving rows as arrays. An error does not roll the transaction back. */
    execute(query: string, callback?: QueryCallback<RowArray>): void;
    /** Runs a query with parameters, giving rows as arrays unless `options` says otherwise. */
    execute<T extends Row = RowArray>(
      query: string,
      params: QueryValues,
      callback?: QueryCallback<T>,
      options?: StatementOptions
    ): void;

    /** Runs a query, giving rows as objects. An error does not roll the transaction back. */
    query(query: string, callback?: QueryCallback<RowObject>): void;
    /** Runs a query with parameters, giving rows as objects. An error does not roll the transaction back. */
    query(query: string, params: QueryValues, callback?: QueryCallback<RowObject>): void;

    /** Saves the changes and ends the transaction. */
    commit(callback?: Callback<void>): void;
    /** Discards the changes and ends the transaction. */
    rollback(callback?: Callback<void>): void;
    /** Saves the changes and keeps the transaction open. */
    commitRetaining(callback?: Callback<void>): void;
    /** Discards the changes since the last commit and keeps the transaction open. */
    rollbackRetaining(callback?: Callback<void>): void;
  }

  /** Prepared statement, which can be executed several times. */
  interface Statement {
    /** Connection it belongs to. */
    readonly connection: Connection;
    /** Identifier given by the server. */
    readonly handle: number;
    /** SQL text. */
    readonly query?: string;
    /** Execution plan, when requested in `prepareStatement`. */
    readonly plan?: string;
    /** Firebird statement type code, such as `1` for `SELECT` and `2` for `INSERT`. */
    readonly type?: number;
    /** Placeholders of the query. */
    readonly input: ParameterMetadata[];
    /** Columns of the result. */
    readonly output: ColumnMetadata[];
    /** Options of the last execution. */
    custom?: StatementOptions;

    /** Runs the statement. It gives no rows: read them with `fetch` or `fetchAll`. */
    execute(transaction: Transaction, callback?: Callback<void>, options?: StatementOptions): void;
    /** Runs the statement with parameters. It gives no rows: read them with `fetch` or `fetchAll`. */
    execute(transaction: Transaction, params: QueryValues, callback?: Callback<void>, options?: StatementOptions): void;

    /** Reads the next rows, up to 200. */
    fetch(transaction: Transaction | undefined, callback: Callback<FetchResult<Row>>): void;
    /** Reads the next rows, up to `count`. */
    fetch(transaction: Transaction | undefined, count: number, callback: Callback<FetchResult<Row>>): void;

    /** Reads all remaining rows. Gives `null` when executed with `asStream`. */
    fetchAll(transaction: Transaction | undefined, callback: Callback<Row[] | null>): void;

    /** Closes the cursor, so the statement can be executed again. */
    close(callback?: Callback<void>): void;
    /** Releases the statement, which can no longer be used. */
    drop(callback?: Callback<void>): void;
  }

  /** Identifier of a stored BLOB: the two halves of a 64-bit number. */
  interface BlobId {
    /** Low 32 bits. */
    low: number;
    /** High 32 bits. */
    high: number;
  }

  /** Open BLOB. */
  interface BlobHandle {
    /** Identifier given by the server while it is open. */
    handle: number;
    /** Permanent identifier, given when the BLOB is created. */
    oid?: BlobId;
  }

  /** Response of `getSegment`. */
  interface BlobSegment {
    /** `2` once the BLOB was read to the end. */
    handle: number;
    /** Segments read, each one preceded by its size in 2 bytes (little-endian). */
    buffer?: Buffer;
  }

  /**
   * Low-level connection, which exchanges messages with the server.
   *
   * Prefer {@link attach} and the methods of {@link Database}, {@link Transaction} and {@link Statement}.
   */
  class Connection {
    /**
     * Opens the socket. The callback is called when it is open or fails; `connect` and then `attach` or
     * `createDatabase` must follow.
     */
    constructor(host: string, port: number, callback: Callback<void>, options: AttachOptions, db?: Database);

    /** Attached database. */
    readonly db?: Database;
    /** Settings used to reconnect. `isPool` makes `detach` return the connection to its pool. */
    readonly options: AttachOptions & { isPool?: boolean };

    /** Agrees on the protocol with the server. */
    connect(database: string | undefined, callback: Callback<void>): void;
    /**
     * Attaches to a database.
     *
     * @param db Existing object to attach again, when reconnecting.
     */
    attach(options: AttachOptions, callback: Callback<Database>, db?: Database): void;
    /**
     * Detaches from the database, or returns the connection to its pool. The socket is closed by `disconnect`.
     *
     * @param force Detaches even if the connection belongs to a pool.
     */
    detach(callback?: Callback<void>, force?: boolean): void;
    /**
     * Creates a database and attaches to it.
     *
     * @param keepExisting Fails if the file exists, instead of overwriting it.
     */
    createDatabase(options: AttachOptions, callback: Callback<Database>, keepExisting?: boolean): void;

    /** Starts a transaction with `ISOLATION_REPEATABLE_READ`. */
    startTransaction(callback: Callback<Transaction>): void;
    /** Starts a transaction with the given isolation. */
    startTransaction(isolation: Isolation, callback: Callback<Transaction>): void;

    /** See {@link Transaction.commit}. */
    commit(transaction: Transaction, callback?: Callback<void>): void;
    /** See {@link Transaction.rollback}. */
    rollback(transaction: Transaction, callback?: Callback<void>): void;
    /** See {@link Transaction.commitRetaining}. */
    commitRetaining(transaction: Transaction, callback?: Callback<void>): void;
    /** See {@link Transaction.rollbackRetaining}. */
    rollbackRetaining(transaction: Transaction, callback?: Callback<void>): void;

    /** Creates an empty statement, to be filled by `prepareStatement`. */
    allocateStatement(callback: Callback<Statement>): void;
    /** See {@link Statement.drop}. */
    dropStatement(statement: Statement, callback?: Callback<void>): void;
    /** See {@link Statement.close}. */
    closeStatement(statement: Statement, callback?: Callback<void>): void;

    /** Prepares a query in an allocated statement. */
    prepareStatement(transaction: Transaction, statement: Statement, query: string, callback: Callback<Statement>): void;
    /**
     * Prepares a query in an allocated statement.
     *
     * @param plan Also asks for the execution plan.
     */
    prepareStatement(
      transaction: Transaction,
      statement: Statement,
      query: string,
      plan: boolean,
      callback: Callback<Statement>
    ): void;

    /** See {@link Statement.execute}. The options are read from `statement.custom`. */
    executeStatement(transaction: Transaction, statement: Statement, callback?: Callback<void>): void;
    /** See {@link Statement.execute}. The options are read from `statement.custom`. */
    executeStatement(
      transaction: Transaction,
      statement: Statement,
      params: QueryValues,
      callback?: Callback<void>
    ): void;

    /** Reads the next rows, up to 200. */
    fetch(statement: Statement, transaction: Transaction | undefined, callback: Callback<FetchResult<Row>>): void;
    /** Reads the next rows, up to `count`. */
    fetch(statement: Statement, transaction: Transaction | undefined, count: number, callback: Callback<FetchResult<Row>>): void;

    /** See {@link Statement.fetchAll}. */
    fetchAll(statement: Statement, transaction: Transaction | undefined, callback: Callback<Row[] | null>): void;

    /** Opens a stored BLOB for reading. */
    openBlob(blob: BlobId, transaction: Transaction, callback: Callback<BlobHandle>): void;
    /** Closes a BLOB. One being written is only complete after this. */
    closeBlob(blob: BlobHandle, callback?: Callback<void>): void;
    /** Reads the next part of a BLOB, up to 1024 bytes. */
    getSegment(blob: BlobHandle, callback: Callback<BlobSegment>): void;
    /** Creates a BLOB, to be filled by `batchSegments` and stored by using its `oid` in a query. */
    createBlob2(transaction: Transaction, callback: Callback<BlobHandle>): void;
    /** Writes a part of a BLOB. */
    batchSegments(blob: BlobHandle, buffer: Buffer, callback?: Callback<void>): void;

    /** Closes the socket. */
    disconnect(): void;
  }
}

export = Firebird;
