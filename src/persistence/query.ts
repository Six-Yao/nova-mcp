import type { Pool, QueryResult, QueryResultRow } from 'pg';

export type Relation = `nova.${string}`;

/** A trusted SQL fragment used where the builder cannot express `now()` etc. */
export class SqlExpression {
  constructor(readonly text: string) {}
}

export function sql(text: string): SqlExpression {
  return new SqlExpression(text);
}

/** A value accepted in an INSERT/UPDATE column map. */
export type SqlValue<T> = T | SqlExpression | null | undefined;

/**
 * Column maps are checked against the row interface, so a typo or a bad value
 * type is a compile error instead of a PostgreSQL error at runtime. Keys stay
 * optional because INSERT may rely on defaults and UPDATE sets a subset.
 */
export type ColumnValues<Row> = { [K in keyof Row]?: SqlValue<Row[K]> };

export interface SelectOptions {
  /** Simple column names; each is quoted by the builder. Defaults to `*`. */
  columns?: string[];
  /** Trusted SQL projection expressions, used verbatim (e.g. `t.*`, `u.id as uid`). */
  projection?: string[];
  /** Alias for the base table, e.g. `s` in `nova.agent_sessions s`. */
  alias?: string;
  /** Trusted join clauses appended after the base table. */
  joins?: string[];
  orderBy?: Array<{ column: string; direction?: 'asc' | 'desc' }>;
  limit?: number;
  forUpdate?: boolean;
  skipLocked?: boolean;
}

/** Anything with `query`: a pool for normal work, a client inside a transaction. */
export type Queryable = Pick<Pool, 'query'>;

const TABLE_PATTERN = /^nova\.[a-z_][a-z0-9_]*$/;
const COLUMN_PATTERN = /^[a-z_][a-z0-9_]*$/;

function tableRef(table: Relation): string {
  if (!TABLE_PATTERN.test(table)) throw new Error(`Unsafe table name: ${table}`);
  return table;
}

function columnRef(column: string): string {
  if (!COLUMN_PATTERN.test(column)) throw new Error(`Unsafe column name: ${column}`);
  return `"${column}"`;
}

function parameter(value: unknown, params: unknown[]): string {
  if (value instanceof SqlExpression) return value.text;
  params.push(value);
  return `$${params.length}`;
}

function selectText(table: Relation, where: string, options: SelectOptions): string {
  if (options.skipLocked && !options.forUpdate) {
    throw new Error('skipLocked requires forUpdate');
  }
  if (options.projection?.length && options.columns?.length) {
    throw new Error('SelectOptions accepts either columns or projection, not both');
  }
  const columns = options.projection?.length
    ? options.projection.join(', ')
    : options.columns?.length
      ? options.columns.map(columnRef).join(', ')
      : '*';
  const alias = options.alias ? ` ${options.alias}` : '';
  const joins = options.joins?.length ? ` ${options.joins.join(' ')}` : '';
  const orderBy = options.orderBy
    ?.map(({ column, direction = 'asc' }) => `${columnRef(column)} ${direction}`)
    .join(', ');
  const limit =
    options.limit === undefined ? '' : ` limit ${Math.max(0, Math.trunc(options.limit))}`;
  const lock = options.forUpdate ? ` for update${options.skipLocked ? ' skip locked' : ''}` : '';
  return `select ${columns} from ${tableRef(table)}${alias}${joins}${
    where ? ` where ${where}` : ''
  }${orderBy ? ` order by ${orderBy}` : ''}${limit}${lock}`;
}

function insertText(
  table: Relation,
  values: Record<string, unknown>,
): { text: string; params: unknown[] } {
  const entries = Object.entries(values);
  if (entries.length === 0) throw new Error(`Refusing to insert an empty row into ${table}`);
  const params: unknown[] = [];
  const columns = entries.map(([column]) => columnRef(column)).join(', ');
  const placeholders = entries.map(([, value]) => parameter(value, params)).join(', ');
  return {
    text: `insert into ${tableRef(table)} (${columns}) values (${placeholders}) returning *`,
    params,
  };
}

function updateText(
  table: Relation,
  values: Record<string, unknown>,
  where: string,
  whereParams: unknown[],
): { text: string; params: unknown[] } {
  if (!where.trim()) throw new Error(`Refusing to update ${table} without a where clause`);
  const entries = Object.entries(values);
  if (entries.length === 0) throw new Error(`Refusing to update ${table} with no values`);
  const params = [...whereParams];
  const assignments = entries.map(
    ([column, value]) => `${columnRef(column)} = ${parameter(value, params)}`,
  );
  return {
    text: `update ${tableRef(table)} set ${assignments.join(', ')} where ${where} returning *`,
    params,
  };
}

/**
 * Base of every database statement. It owns execution and result shaping;
 * subclasses only build the SQL text and parameter list.
 *
 * The hierarchy is deliberately small:
 *   SqlStatement          execution + row/count/affected helpers
 *   SelectStatement       select columns, optional order/limit/lock
 *   SelectOneStatement    select with limit 1
 *   InsertStatement       insert ... returning *
 *   UpdateStatement       update ... returning *
 *   DeleteStatement       delete, returns affected count
 *   CountStatement        select count(*)
 *
 * Nova-specific statements live under `statements/`; this module is
 * domain-agnostic. `Store` only orchestrates transactions and passes values.
 * Future views or permission-aware wrappers belong here as another builder
 * layer, not as ad-hoc SQL in Store.
 */
export class SqlStatement<Row extends QueryResultRow = QueryResultRow> {
  constructor(
    protected readonly db: Queryable,
    readonly text: string,
    readonly params: unknown[] = [],
  ) {}

  async execute(): Promise<QueryResult<Row>> {
    return this.db.query<Row>(this.text, this.params);
  }

  async rows(): Promise<Row[]> {
    return (await this.execute()).rows;
  }

  async row(): Promise<Row | null> {
    return (await this.execute()).rows[0] ?? null;
  }

  async affected(): Promise<number> {
    return (await this.execute()).rowCount ?? 0;
  }

  async required(message: string): Promise<Row> {
    const row = await this.row();
    if (!row) throw new Error(message);
    return row;
  }
}

/** A select with optional columns, ordering, limit, and row locking. */
export class SelectStatement<
  Row extends QueryResultRow = QueryResultRow,
> extends SqlStatement<Row> {
  constructor(
    db: Queryable,
    table: Relation,
    where = '',
    params: unknown[] = [],
    options: SelectOptions = {},
  ) {
    super(db, selectText(table, where, options), params);
  }
}

/** A select that consumes at most one row. */
export class SelectOneStatement<
  Row extends QueryResultRow = QueryResultRow,
> extends SelectStatement<Row> {
  constructor(
    db: Queryable,
    table: Relation,
    where = '',
    params: unknown[] = [],
    options: SelectOptions = {},
  ) {
    super(db, table, where, params, { ...options, limit: 1 });
  }
}

/** An insert that returns the inserted row. */
export class InsertStatement<Row extends QueryResultRow> extends SqlStatement<Row> {
  private readonly table: Relation;

  constructor(db: Queryable, table: Relation, values: ColumnValues<Row>) {
    const compiled = insertText(table, values);
    super(db, compiled.text, compiled.params);
    this.table = table;
  }

  inserted(): Promise<Row> {
    return this.required(`Insert into ${this.table} returned no row`);
  }
}

/** An update that returns every touched row. */
export class UpdateStatement<Row extends QueryResultRow> extends SqlStatement<Row> {
  constructor(
    db: Queryable,
    table: Relation,
    values: ColumnValues<Row>,
    where: string,
    whereParams: unknown[] = [],
  ) {
    const compiled = updateText(table, values, where, whereParams);
    super(db, compiled.text, compiled.params);
  }
}

/** A delete without `returning`; callers inspect the affected row count. */
export class DeleteStatement extends SqlStatement {
  constructor(db: Queryable, table: Relation, where: string, params: unknown[] = []) {
    if (!where.trim()) {
      throw new Error(`Refusing to delete from ${table} without a where clause`);
    }
    super(db, `delete from ${tableRef(table)} where ${where}`, params);
  }
}

/** A scalar count over one relation. */
export class CountStatement extends SqlStatement<{ count: string }> {
  constructor(
    db: Queryable,
    table: Relation,
    where = '',
    params: unknown[] = [],
    distinctColumn?: string,
  ) {
    const target = distinctColumn ? `distinct ${columnRef(distinctColumn)}` : '*';
    super(
      db,
      `select count(${target})::text as count from ${tableRef(table)}${
        where ? ` where ${where}` : ''
      }`,
      params,
    );
  }

  async value(): Promise<number> {
    const row = await this.row();
    return Number(row?.count ?? 0);
  }
}

/**
 * The only db-bound surface statements need. It removes `db` and the
 * `new XStatement` boilerplate from every query definition, so a statement
 * reads as table + predicate + values.
 */
export interface QueryBuilder {
  select<Row extends QueryResultRow = QueryResultRow>(
    table: Relation,
    where?: string,
    params?: unknown[],
    options?: SelectOptions,
  ): SelectStatement<Row>;
  selectOne<Row extends QueryResultRow = QueryResultRow>(
    table: Relation,
    where?: string,
    params?: unknown[],
    options?: SelectOptions,
  ): SelectOneStatement<Row>;
  insert<Row extends QueryResultRow>(
    table: Relation,
    values: ColumnValues<Row>,
  ): InsertStatement<Row>;
  update<Row extends QueryResultRow>(
    table: Relation,
    values: ColumnValues<Row>,
    where: string,
    params?: unknown[],
  ): UpdateStatement<Row>;
  remove(table: Relation, where: string, params?: unknown[]): DeleteStatement;
  count(
    table: Relation,
    where?: string,
    params?: unknown[],
    distinctColumn?: string,
  ): CountStatement;
  raw<Row extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[],
  ): SqlStatement<Row>;
}

export function createQueryBuilder(db: Queryable): QueryBuilder {
  return {
    select<Row extends QueryResultRow = QueryResultRow>(
      table: Relation,
      where = '',
      params: unknown[] = [],
      options: SelectOptions = {},
    ) {
      return new SelectStatement<Row>(db, table, where, params, options);
    },
    selectOne<Row extends QueryResultRow = QueryResultRow>(
      table: Relation,
      where = '',
      params: unknown[] = [],
      options: SelectOptions = {},
    ) {
      return new SelectOneStatement<Row>(db, table, where, params, options);
    },
    insert<Row extends QueryResultRow>(table: Relation, values: ColumnValues<Row>) {
      return new InsertStatement<Row>(db, table, values);
    },
    update<Row extends QueryResultRow>(
      table: Relation,
      values: ColumnValues<Row>,
      where: string,
      params: unknown[] = [],
    ) {
      return new UpdateStatement<Row>(db, table, values, where, params);
    },
    remove(table: Relation, where: string, params: unknown[] = []) {
      return new DeleteStatement(db, table, where, params);
    },
    count(
      table: Relation,
      where = '',
      params: unknown[] = [],
      distinctColumn?: string,
    ) {
      return new CountStatement(db, table, where, params, distinctColumn);
    },
    raw<Row extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []) {
      return new SqlStatement<Row>(db, text, params);
    },
  };
}
