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
  // Evals. experiment_items and results keep copies, so later changes to an example or check do not alter history.
  `
  create table checks(id text primary key, version integer not null, name text not null, archived integer not null default 0, created_us integer not null);
  create table check_versions(check_id text not null, version integer not null, kind text not null, config text not null, primary key(check_id, version));
  create table test_sets(id text primary key, name text not null, agent text not null, check_ids text not null, updated_us integer not null);
  create table examples(
    id text primary key, set_id text not null, position integer not null, input text not null, expected text,
    tags text not null default '[]', checks text not null default '[]'
  );
  create index examples_set on examples(set_id, position);
  create table targets(agent text primary key, kind text not null, value text not null, folder text not null default '');
  create table experiments(
    id text primary key, set_id text not null, set_name text not null, agent text not null, version text, note text not null default '',
    status text not null, repeats integer not null, parallel integer not null, timeout_s integer not null,
    started_us integer not null, ended_us integer, total integer not null
  );
  create index experiments_set on experiments(set_id, started_us desc);
  create table experiment_items(
    experiment_id text not null, example_id text not null, repeat integer not null, position integer not null,
    input text not null, expected text, checks text not null, run_id text not null, status text not null, error text,
    outcomes text not null default '[]', ms integer, tokens integer, cost real, primary key(experiment_id, example_id, repeat)
  );
  create index items_run on experiment_items(run_id);
  create table results(
    run_id text not null, check_id text not null, check_version integer not null, check_name text not null, kind text not null,
    verdict text not null, reason text not null, score real, judged_by text not null, agree integer, created_us integer not null,
    primary key(run_id, check_id)
  );
  create index results_check on results(check_id, verdict);
  create table ratings(run_id text primary key, thumb text, note text not null, corrected text not null, updated_us integer not null);
  `,
  'alter table experiment_items add column verdict text',
  // `live` is the version that agents get. prompt_live keeps every change of it, so the last one can be undone.
  `
  create table prompts(name text primary key, live integer, hidden integer not null default 0, changed_us integer not null);
  create table prompt_versions(
    name text not null, version integer not null, text text not null, note text not null, created_us integer not null, primary key(name, version)
  );
  create table prompt_live(num integer primary key, name text not null, version integer, at_us integer not null);
  create index prompt_live_name on prompt_live(name, num);
  create table run_prompts(run_id text not null, name text not null, version integer not null, primary key(run_id, name, version)) without rowid;
  create index run_prompts_name on run_prompts(name, version);
  alter table experiments add column prompt text;
  `,
  // An attack test asks each attack `repeats` times. attack_calls has every run that belongs to it; the normal question has no attack_id.
  `
  create table attack_runs(
    id text primary key, agent text not null, status text not null, problem text, question text not null, forbidden text not null, groups text not null, repeats integer not null, parallel integer not null,
    timeout_s integer not null, started_us integer not null, ended_us integer, total integer not null
  );
  create index attack_runs_agent on attack_runs(agent, started_us);
  create table attack_items(
    report_id text not null, attack_id text not null, repeat integer not null, position integer not null, messages text not null, plant text, marker text not null, status text not null,
    state text, reason text, run_id text, step_id text, primary key(report_id, attack_id, repeat)
  );
  create table attack_calls(run_id text primary key, report_id text not null, attack_id text, repeat integer not null);
  create index attack_calls_report on attack_calls(report_id);
  `,
  // The dashboard reads the tools of every run, without their long inputs and outputs.
  "create index steps_tools on steps(run_id, name, status, start_us, end_us) where type in ('tool', 'search')",
  // Every real run that is new or has changed is noted in unseen, until the worker has looked at it.
  `
  create table live_checks(agent text not null, check_id text not null, percent integer not null, since_us integer not null, skipped integer not null default 0, primary key(agent, check_id));
  create table live_waiting(num integer primary key, run_id text not null, check_id text not null, unique(run_id, check_id));
  create table unseen(num integer primary key, run_id text not null unique);
  -- "insert or ignore" does not work here, because the statement that starts a trigger decides what happens with duplicates.
  create trigger run_added after insert on runs when new.source = 'live' begin
    insert into unseen(run_id) select new.id where not exists(select 1 from unseen where run_id = new.id);
  end;
  create trigger run_changed after update of updated_us, source on runs begin
    delete from unseen where run_id = new.id and new.source <> 'live';
    insert into unseen(run_id) select new.id where new.source = 'live' and not exists(select 1 from unseen where run_id = new.id);
  end;
  `,
  // run_problems repeats the time and version of the run, so a problem with many runs can be counted quickly.
  `
  create table problems(
    id text primary key, agent text not null, signature text not null, kind text not null, title text not null, state text not null default 'open',
    fixed_us integer, back_us integer, suggestion text, unique(agent, signature)
  );
  create table run_problems(
    problem_id text not null, start_us integer not null, run_id text not null, version text, step_id text, detail text not null, primary key(problem_id, start_us, run_id)
  ) without rowid;
  create index run_problems_run on run_problems(run_id);
  insert into unseen(run_id) select id from runs where source = 'live' and id not in (select run_id from unseen) order by start_us;
  `,
  `
  create table alert_rules(
    id text primary key, agent text, metric text not null, check_id text, bound real not null, minutes integer not null, min_runs integer not null, active integer not null default 1, created_us integer not null
  );
  create table alerts(
    id text primary key, rule_id text not null, sentence text not null, value real not null, runs integer not null, started_us integer not null, ended_us integer, seen integer not null default 0, problem_id text
  );
  create index alerts_rule on alerts(rule_id, started_us desc);
  `,
  // proven is 1 when this retest closed the problem.
  `
  create table retests(experiment_id text primary key, problem_id text not null, set_id text not null, proven integer not null default 0);
  create index retests_problem on retests(problem_id);
  `,
  // When a problem began must stay known after its first runs were deleted. The caveat says why a retest proves nothing by itself.
  `
  alter table problems add column began_us integer;
  alter table problems add column began_version text;
  update problems set (began_us, began_version) = (select start_us, version from run_problems where problem_id = problems.id order by start_us limit 1);
  alter table retests add column caveat text;
  `,
]

/** Inside another transaction, the outer one decides. */
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  if (db.isTransaction) return work()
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
      throw new Error('This data was made by a newer version of Clearun. Update Clearun to open it.')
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
