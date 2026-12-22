// Minimal in-memory stand-in for the supabase-js query builder (tests only).
// Supports the subset used by the conversation code: select/insert/update/delete,
// eq/in/is/or/order/range/limit/single/maybeSingle and `col->>key` JSON paths.
// It does NOT emulate RLS: isolation tests therefore prove the code filters by user_id itself.
import { randomUUID } from 'node:crypto';

export type Row = Record<string, any>;

function getValue(row: Row, col: string): any {
  if (col.includes('->>')) {
    const [base, key] = col.split('->>');
    return row[base]?.[key];
  }
  return row[col];
}

function cmp(a: any, b: any): number {
  if (a === b) return 0;
  if (a === undefined || a === null) return -1;
  if (b === undefined || b === null) return 1;
  return a < b ? -1 : 1;
}

class Query implements PromiseLike<{ data: any; error: any }> {
  private preds: Array<(r: Row) => boolean> = [];
  private orders: Array<{ col: string; asc: boolean }> = [];
  private mode: 'select' | 'insert' | 'update' | 'delete' = 'select';
  private payload: any;
  private returning = false;
  private rangeSpec: [number, number] | null = null;
  private limitN: number | null = null;
  private singleMode: 'one' | 'maybe' | null = null;

  constructor(private db: FakeDb, private table: string) {}

  private cols: string[] | null = null;
  select(cols?: string) {
    this.returning = true;
    if (cols && cols.trim() !== '*') this.cols = cols.split(',').map((c) => c.trim());
    return this;
  }
  insert(p: any) { this.mode = 'insert'; this.payload = p; return this; }
  update(p: any) { this.mode = 'update'; this.payload = p; return this; }
  delete() { this.mode = 'delete'; return this; }
  eq(col: string, v: any) { this.preds.push((r) => getValue(r, col) === v); return this; }
  in(col: string, vs: any[]) { this.preds.push((r) => vs.includes(getValue(r, col))); return this; }
  is(col: string, v: null) { this.preds.push((r) => (getValue(r, col) ?? null) === v); return this; }
  or(expr: string) {
    const parts = expr.split(',').map((p) => {
      const [col, op, ...rest] = p.split('.');
      const val = rest.join('.');
      return (r: Row) => {
        const x = getValue(r, col);
        if (op === 'is' && val === 'null') return x === null || x === undefined;
        if (op === 'gt') return x !== null && x !== undefined && x > val;
        throw new Error(`fake or(): unsupported ${p}`);
      };
    });
    this.preds.push((r) => parts.some((f) => f(r)));
    return this;
  }
  order(col: string, opts?: { ascending?: boolean }) { this.orders.push({ col, asc: opts?.ascending !== false }); return this; }
  range(a: number, b: number) { this.rangeSpec = [a, b]; return this; }
  limit(n: number) { this.limitN = n; return this; }
  maybeSingle() { this.singleMode = 'maybe'; return this; }
  // supabase-js single() is only used after insert/update in our code
  singleRow() { this.singleMode = 'one'; return this; }

  then<R1 = any, R2 = never>(
    ok?: ((v: { data: any; error: any }) => R1 | PromiseLike<R1>) | null,
    ko?: ((e: any) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    return this.run().then(ok, ko);
  }

  private async run(): Promise<{ data: any; error: any }> {
    const rows = (this.db.tables[this.table] ??= []);
    const fail = this.db.failures[`${this.table}:${this.mode}`];
    if (fail) return { data: null, error: { message: fail } };
    const delay = this.db.delays[`${this.table}:${this.mode}`];
    if (delay) await new Promise((r) => setTimeout(r, delay));

    let out: Row[];
    if (this.mode === 'insert') {
      const list = Array.isArray(this.payload) ? this.payload : [this.payload];
      const now = new Date().toISOString();
      out = list.map((p: Row) => ({ id: randomUUID(), created_at: now, updated_at: now, ...p }));
      rows.push(...out);
    } else {
      const matched = rows.filter((r) => this.preds.every((p) => p(r)));
      if (this.mode === 'update') {
        matched.forEach((r) => Object.assign(r, this.payload));
        out = matched;
      } else if (this.mode === 'delete') {
        this.db.tables[this.table] = rows.filter((r) => !matched.includes(r));
        out = matched;
      } else {
        out = matched;
      }
    }

    if (this.orders.length) {
      out = [...out].sort((a, b) => {
        for (const o of this.orders) {
          const c = cmp(getValue(a, o.col), getValue(b, o.col));
          if (c !== 0) return o.asc ? c : -c;
        }
        return 0;
      });
    }
    if (this.rangeSpec) out = out.slice(this.rangeSpec[0], this.rangeSpec[1] + 1);
    if (this.limitN !== null) out = out.slice(0, this.limitN);

    const shape = (r: Row) =>
      this.cols ? Object.fromEntries(this.cols.map((c) => [c, r[c] ?? null])) : { ...r };
    if (this.mode !== 'select' && !this.returning) return { data: null, error: null };
    if (this.singleMode === 'maybe') return { data: out[0] ? shape(out[0]) : null, error: null };
    if (this.singleMode === 'one') {
      return out.length === 1 ? { data: shape(out[0]), error: null } : { data: null, error: { message: 'no single row' } };
    }
    return { data: out.map(shape), error: null };
  }
}

// supabase-js exposes `.single()`; alias it without clashing with the private field name.
(Query.prototype as any).single = function single(this: Query) { return (this as any).singleRow(); };

export class FakeDb {
  tables: Record<string, Row[]> = {};
  /** `${table}:${mode}` -> artificial latency in ms */
  delays: Record<string, number> = {};
  /** `${table}:${mode}` -> error message to return */
  failures: Record<string, string> = {};
  from(table: string) { return new Query(this, table); }
  reset() { this.tables = {}; this.delays = {}; this.failures = {}; }
}
