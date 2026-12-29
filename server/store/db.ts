import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

/** Each entry upgrades the database by one version. Never edit an entry that has been released; add a new one. */
export const migrations = [
  `
  create table runs(
    num integer primary key, id text not null unique, agent text not null, version text, conversation_id text, name text not null,
    status text not null, start_us integer not null, end_us integer, input text, output text, error text,
    source text not null default 'live', prompt_version text, tags text not null default '[]',
    tokens_in integer, tokens_out integer, cost real,
    step_count integer not null default 0, error_count integer not null default 0,
    updated_us integer not null, placeholder integer not null default 0
  );
  create index runs_start on runs(start_us desc);
  create index runs_agent on runs(agent, start_us desc);
  create index runs_conversation on runs(conversation_id, start_us);
  create table steps(
    id text not null, run_id text not null, parent_id text, name text not null, type text not null,
    status text not null, start_us integer not null, end_us integer, input text, output text, error text,
    model text, provider text, tokens_in integer, tokens_out integer, cost real,
    attributes text not null default '{}', truncated integer not null default 0,
    primary key(run_id, id)
  );
  create table prices(model text primary key, input_per_million real not null, output_per_million real not null);
  -- search.rowid is runs.num
  create virtual table search using fts5(run_id unindexed, body);
  `,
  'create table settings(name text primary key, value text not null)',
  // Steps get a fixed number, so their text can be searched. step_search.rowid is steps.num, and it keeps no copy of the text.
  `
  create table numbered(
    num integer primary key, id text not null, run_id text not null, parent_id text, name text not null, type text not null,
    status text not null, start_us integer not null, end_us integer, input text, output text, error text,
    model text, provider text, tokens_in integer, tokens_out integer, cost real,
    attributes text not null default '{}', truncated integer not null default 0,
    unique(run_id, id)
  );
  insert into numbered(id, run_id, parent_id, name, type, status, start_us, end_us, input, output, error, model, provider, tokens_in,
    tokens_out, cost, attributes, truncated)
  select id, run_id, parent_id, name, type, status, start_us, end_us, input, output, error, model, provider, tokens_in,
    tokens_out, cost, attributes, truncated from steps;
  drop table steps;
  alter table numbered rename to steps;
  create virtual table step_search using fts5(body, content='', contentless_delete=1);
  insert into step_search(rowid, body)
  select num, replace(replace(replace(coalesce(input, '') || ' ' || coalesce(output, ''), '\\n', ' '), '\\r', ' '), '\\t', ' ') || ' ' || coalesce(error, '')
  from steps where coalesce(input, output, error) is not null;
  `,
]

export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('begin immediate')
  try {
    const result = work()
    db.exec('commit')
    return result
  } catch (error) {
    db.exec('rollback')
    throw error
  }
}

export function backupTo(db: DatabaseSync, path: string): void {
  db.prepare('vacuum into ?').run(path)
}

/** A backup is never overwritten, for example after it was restored and upgraded again. */
function unusedName(path: string): string {
  for (let n = 1; ; n++) {
    const name = n === 1 ? path : `${path}-${n}`
    if (!existsSync(name)) return name
  }
}

export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path)
  try {
    const version = (db.prepare('pragma user_version').get() as { user_version: number }).user_version
    if (version > migrations.length) {
      throw new Error('This data was made by a newer version of Backstep. Update Backstep to open it.')
    }
    db.exec('pragma journal_mode = wal; pragma synchronous = normal; pragma busy_timeout = 5000')

    const isEmpty = (db.prepare('select count(*) as n from sqlite_schema').get() as { n: number }).n === 0
    if (version < migrations.length && !isEmpty) backupTo(db, unusedName(`${path}.backup-${version}`))

    for (let v = version; v < migrations.length; v++) {
      transaction(db, () => {
        db.exec(migrations[v]!)
        db.exec(`pragma user_version = ${v + 1}`)
      })
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
