/**
 * Prisma runs a migration file containing several statements as one implicit
 * transaction, and PostgreSQL refuses CREATE/DROP INDEX CONCURRENTLY inside a
 * transaction. A file that mixes CONCURRENTLY with any other statement fails
 * on every fresh database (main's CI hit exactly this).
 *
 * This is a static check of the SQL files (no database in unit tests). The
 * behavioral proof is the CI job that runs `prisma migrate deploy` on an
 * empty PostgreSQL service against the unmodified migration files.
 */
import { readdirSync, readFileSync } from 'fs';
import path from 'path';

const MIGRATIONS_DIR = path.resolve(__dirname, '../../prisma/migrations');

/** Remove comments and split into non-empty statements. */
export function splitStatements(sql: string): string[] {
  const withoutLineComments = sql.replace(/--[^\n]*/g, '');
  const withoutBlockComments = withoutLineComments.replace(/\/\*[\s\S]*?\*\//g, '');
  return withoutBlockComments
    .split(';')
    .map(s => s.trim())
    .filter(Boolean);
}

describe('migration transaction safety', () => {
  it('splitStatements ignores comments that mention CONCURRENTLY', () => {
    const sql = `-- CREATE INDEX CONCURRENTLY is mentioned here\nCREATE INDEX "a" ON "t" ("c");\n/* CONCURRENTLY */`;
    expect(splitStatements(sql)).toEqual(['CREATE INDEX "a" ON "t" ("c")']);
  });

  it('flags a file that mixes CONCURRENTLY with another statement', () => {
    const bad = `CREATE INDEX CONCURRENTLY "a" ON "t" ("c");\nCREATE INDEX CONCURRENTLY "b" ON "t" ("d");`;
    const stmts = splitStatements(bad);
    expect(stmts.length > 1 && stmts.some(s => /\bCONCURRENTLY\b/i.test(s))).toBe(true);
  });

  it('no migration file mixes CREATE/DROP INDEX CONCURRENTLY with other statements', () => {
    const offenders: string[] = [];
    for (const dir of readdirSync(MIGRATIONS_DIR, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      const sql = readFileSync(path.join(MIGRATIONS_DIR, dir.name, 'migration.sql'), 'utf8');
      const stmts = splitStatements(sql);
      const concurrent = stmts.filter(s => /^(CREATE|DROP)\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY\b/i.test(s));
      if (concurrent.length > 0 && stmts.length > 1) offenders.push(dir.name);
    }
    expect(offenders).toEqual([]);
  });
});
