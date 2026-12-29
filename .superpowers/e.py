def edit(p, pairs):
    s=open(p,encoding='utf8').read()
    for a,b in pairs:
        assert s.count(a)==1,(p,a,s.count(a)); s=s.replace(a,b)
    open(p,'w',encoding='utf8',newline='\n').write(s)
edit('server/store/db.ts',[("  from steps where coalesce(input, output, error) is not null;\n  `,\n","""  from steps where coalesce(input, output, error) is not null;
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
""")])
edit('server/store/transfer.ts',[
("    : ['start_us < ?', before as number]","    : [`${OLD_RUNS}`, before as number]"),
("export function deleteRuns(","/** Runs of an experiment are kept with it, however old they are. */\nexport const OLD_RUNS = 'start_us < ? and id not in (select run_id from experiment_items)'\n\nexport function deleteRuns("),
("    db.prepare(`delete from steps where","    for (const table of ['results', 'ratings']) db.prepare(`delete from ${table} where run_id in (select id from runs where ${condition})`).run(value)\n    db.prepare(`delete from steps where"),
])
edit('server/store/transfer.ts',[("[`${OLD_RUNS}`,","[OLD_RUNS,")])
edit('server/store/settings.ts',[("from runs where start_us < ?'","from runs where ${OLD_RUNS}`"),("(db.prepare('select count(*) as n from runs","(db.prepare(`select count(*) as n from runs"),("import { deleteRuns }","import { deleteRuns, OLD_RUNS }")])
