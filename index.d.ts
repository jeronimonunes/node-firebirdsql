/// <reference types="node" />

import { EventEmitter } from 'events';
import { Readable } from 'stream';

declare namespace Firebird {
  interface FirebirdError extends Error {
    gdscodes?: number[];
  }

  type CallbackError = FirebirdError | null | undefined;

  type Callback<T = void> = (err: CallbackError, result?: T) => void;

  interface AttachOptions {
    host?: string;
    port?: number;
    database?: string;
    filename?: string;
    user?: string;
    password?: string;
    role?: string | null;
    pageSize?: number;
  }

  type Isolation = ReadonlyArray<number>;

  const ISOLATION_READ_UNCOMMITTED: Isolation;
  const ISOLATION_READ_COMMITED: Isolation;
  const ISOLATION_REPEATABLE_READ: Isolation;
  const ISOLATION_SERIALIZABLE: Isolation;
  const ISOLATION_READ_COMMITED_READ_ONLY: Isolation;

  type QueryValue = string | number | boolean | Date | Buffer | Uint8Array | Readable | Record<string, any> | null;
  type QueryValues = QueryValue | ReadonlyArray<QueryValue> | undefined;

  type EscapableValue = string | number | boolean | Date | null | undefined;

  interface StatementOptions {
    asObject?: boolean;
    asStream?: boolean;
    on?(row: Row, index: number): void;
  }

  type RowArray = any[];
  interface RowObject {
    [column: string]: any;
  }
  type Row = RowArray | RowObject;

  type BlobReader = (
    callback: (err: CallbackError, name?: string | number, emitter?: BlobEmitter) => void
  ) => void;

  interface BlobEmitter extends EventEmitter {
    on(event: 'data', listener: (chunk: Buffer | undefined) => void): this;
    on(event: 'end', listener: () => void): this;
    on(event: 'error', listener: (error: FirebirdError) => void): this;
    on(event: string | symbol, listener: (...args: any[]) => void): this;
  }

  interface ParameterMetadata {
    type: number;
    nullable: boolean;
    subType: number;
    scale: number;
    length: number;
  }

  interface ColumnMetadata extends ParameterMetadata {
    alias: string;
    field: string;
    relation: string;
  }

  interface FetchResult<T extends Row = RowArray> {
    data: T[] | null;
    fetched: boolean;
  }

  type QueryResult<T extends Row = RowArray> = T[] | T | null | undefined;

  type QueryCallback<T extends Row = RowArray> = (
    err: CallbackError,
    result?: QueryResult<T>,
    meta?: ColumnMetadata[],
    isSelect?: boolean
  ) => void;

  type SequentialHandler<T extends Row = RowObject> = (row: T, index: number) => void;

  function escape(value: EscapableValue): string;
  function attach(options: AttachOptions, callback: Callback<Database>): void;
  function create(options: AttachOptions, callback: Callback<Database>): void;
  function attachOrCreate(options: AttachOptions, callback: Callback<Database>): void;
  function pool(max: number, options: AttachOptions, callback?: Callback<Pool>): Pool;

  interface Pool {
    readonly db: Database[];
    readonly pending: Array<Callback<Database>>;
    isReady: boolean;
    readonly isDestroyed: boolean;
    readonly closeError: FirebirdError | null;
    get(callback: Callback<Database>): this;
    check(): this;
    detach(): this;
    destroy(): this;
  }

  interface Database extends EventEmitter {
    readonly connection: Connection;

    escape(value: EscapableValue): string;
    detach(callback?: Callback<void>, force?: boolean): this;
    transaction(callback: Callback<Transaction>): this;
    transaction(isolation: Isolation, callback: Callback<Transaction>): this;
    startTransaction(callback: Callback<Transaction>): this;
    startTransaction(isolation: Isolation, callback: Callback<Transaction>): this;
    newStatement(query: string, callback: Callback<Statement>): this;

    execute(query: string, callback?: QueryCallback<RowArray>): this;
    execute<T extends Row = RowArray>(
      query: string,
      params: QueryValues,
      callback?: QueryCallback<T>,
      options?: StatementOptions
    ): this;

    query(query: string, callback?: QueryCallback<RowObject>): this;
    query(query: string, params: QueryValues, callback?: QueryCallback<RowObject>): this;

    sequentially<T extends Row = RowObject>(
      query: string,
      onRow: SequentialHandler<T>,
      done?: QueryCallback<T>,
      asArray?: boolean
    ): this;
    sequentially<T extends Row = RowObject>(
      query: string,
      params: QueryValues,
      onRow: SequentialHandler<T>,
      done?: QueryCallback<T>,
      asArray?: boolean
    ): this;

    on(event: 'row', listener: (row: Row, index: number, isObjectMode: boolean | undefined) => void): this;
    on(event: 'result', listener: (rows: Row[] | null) => void): this;
    on(event: 'query', listener: (query: string) => void): this;
    on(event: 'attach', listener: (db?: Database) => void): this;
    on(event: 'detach', listener: (isPoolConnection: boolean) => void): this;
    on(event: 'reconnect', listener: () => void): this;
    on(event: 'error', listener: (error: FirebirdError) => void): this;
    on(event: 'transaction', listener: (isolation?: Isolation | null) => void): this;
    on(event: 'commit', listener: () => void): this;
    on(event: 'rollback', listener: () => void): this;
    on(event: string | symbol, listener: (...args: any[]) => void): this;
  }

  interface Transaction {
    readonly handle: number;
    readonly connection: Connection;
    readonly db: Database;

    newStatement(query: string, callback: Callback<Statement>): void;

    execute(query: string, callback?: QueryCallback<RowArray>): void;
    execute<T extends Row = RowArray>(
      query: string,
      params: QueryValues,
      callback?: QueryCallback<T>,
      options?: StatementOptions
    ): void;

    query(query: string, callback?: QueryCallback<RowObject>): void;
    query(query: string, params: QueryValues, callback?: QueryCallback<RowObject>): void;

    commit(callback?: Callback<void>): void;
    rollback(callback?: Callback<void>): void;
    commitRetaining(callback?: Callback<void>): void;
    rollbackRetaining(callback?: Callback<void>): void;
  }

  interface Statement {
    readonly connection: Connection;
    readonly handle: number;
    readonly query?: string;
    readonly plan?: string;
    readonly type?: number;
    readonly input: ParameterMetadata[];
    readonly output: ColumnMetadata[];
    custom?: StatementOptions;

    execute(transaction: Transaction, callback?: Callback<void>, options?: StatementOptions): void;
    execute(transaction: Transaction, params: QueryValues, callback?: Callback<void>, options?: StatementOptions): void;

    fetch(transaction: Transaction | undefined, callback: Callback<FetchResult<Row>>): void;
    fetch(transaction: Transaction | undefined, count: number, callback: Callback<FetchResult<Row>>): void;

    fetchAll(transaction: Transaction | undefined, callback: Callback<Row[] | null>): void;

    close(callback?: Callback<void>): void;
    drop(callback?: Callback<void>): void;
  }

  interface BlobId {
    low: number;
    high: number;
  }

  interface BlobHandle {
    handle: number;
    oid?: BlobId;
  }

  interface BlobSegment {
    handle: number;
    buffer?: Buffer;
  }

  class Connection {
    constructor(host: string, port: number, callback: Callback<void>, options: AttachOptions, db?: Database);

    readonly db?: Database;
    readonly options: AttachOptions & { isPool?: boolean };

    connect(database: string | undefined, callback: Callback<void>): void;
    attach(options: AttachOptions, callback: Callback<Database>, db?: Database): void;
    detach(callback?: Callback<void>, force?: boolean): void;
    createDatabase(options: AttachOptions, callback: Callback<Database>, keepExisting?: boolean): void;

    startTransaction(callback: Callback<Transaction>): void;
    startTransaction(isolation: Isolation, callback: Callback<Transaction>): void;

    commit(transaction: Transaction, callback?: Callback<void>): void;
    rollback(transaction: Transaction, callback?: Callback<void>): void;
    commitRetaining(transaction: Transaction, callback?: Callback<void>): void;
    rollbackRetaining(transaction: Transaction, callback?: Callback<void>): void;

    allocateStatement(callback: Callback<Statement>): void;
    dropStatement(statement: Statement, callback?: Callback<void>): void;
    closeStatement(statement: Statement, callback?: Callback<void>): void;

    prepareStatement(transaction: Transaction, statement: Statement, query: string, callback: Callback<Statement>): void;
    prepareStatement(
      transaction: Transaction,
      statement: Statement,
      query: string,
      plan: boolean,
      callback: Callback<Statement>
    ): void;

    executeStatement(transaction: Transaction, statement: Statement, callback?: Callback<void>): void;
    executeStatement(
      transaction: Transaction,
      statement: Statement,
      params: QueryValues,
      callback?: Callback<void>
    ): void;

    fetch(statement: Statement, transaction: Transaction | undefined, callback: Callback<FetchResult<Row>>): void;
    fetch(statement: Statement, transaction: Transaction | undefined, count: number, callback: Callback<FetchResult<Row>>): void;

    fetchAll(statement: Statement, transaction: Transaction | undefined, callback: Callback<Row[] | null>): void;

    openBlob(blob: BlobId, transaction: Transaction, callback: Callback<BlobHandle>): void;
    closeBlob(blob: BlobHandle, callback?: Callback<void>): void;
    getSegment(blob: BlobHandle, callback: Callback<BlobSegment>): void;
    createBlob2(transaction: Transaction, callback: Callback<BlobHandle>): void;
    batchSegments(blob: BlobHandle, buffer: Buffer, callback?: Callback<void>): void;

    disconnect(): void;
  }
}

export = Firebird;
