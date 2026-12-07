// Run with Node.js 24 and Docker: node scripts/measure-database-index.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { indexQueries, indexSetup } from '../public/database/index-data.js';

const image = 'postgres:17.12-bookworm';
const container = `codex-rdb-index-${randomUUID()}`;
const warmupCount = 7;
const roundCount = 3;
const samplesPerRound = 17;
const sampleCount = roundCount * samplesPerRound;
const explain = 'EXPLAIN (ANALYZE, TIMING OFF, SUMMARY ON, FORMAT JSON)';
const separator = '----end-of-index-sample----';
const fixture = new URL('../test/fixtures/database-index-demo.sql', import.meta.url);
const output = new URL('../public/database/index-benchmarks.js', import.meta.url);

function docker(args, input) {
  return spawnSync('docker', args, { input, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

function checkedDocker(args, input) {
  const result = docker(args, input);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`docker ${args[0]} failed: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  return result.stdout;
}

function psql(sql) {
  return checkedDocker([
    'exec', '-i', container, 'psql', '-X', '-qAt',
    '--username=postgres', '--dbname=postgres', '--set=ON_ERROR_STOP=1',
  ], sql);
}

async function waitForServer() {
  for (let attempt = 0; attempt < 120; attempt++) {
    // The bootstrap server in the official image only accepts Unix sockets.
    const result = docker(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']);
    if (result.status === 0) return;
    await delay(250);
  }
  const log = checkedDocker(['logs', '--tail=15', container]);
  throw new Error(`PostgreSQL did not start: ${log.trim()}`);
}

function measureRound(query, variant) {
  const count = warmupCount + samplesPerRound;
  const statement = `${explain}\n${query.sql}\n\\echo ${separator}\n`;
  // Each condition gets its own session and transient index over the same fixture.
  const response = psql(`
BEGIN;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL jit = off;
SET LOCAL max_parallel_workers_per_gather = 0;
${variant.ddl}
DO $verify$
BEGIN
  IF (SELECT count(*) FROM pg_index WHERE indrelid = 'loans'::regclass) <> ${variant.id === 'baseline' ? 1 : 2}
     OR NOT EXISTS (
       SELECT FROM pg_index WHERE indrelid = 'loans'::regclass AND indisprimary
     ) THEN
    RAISE EXCEPTION 'Unexpected index condition';
  END IF;
END;
$verify$;
${statement.repeat(count)}
ROLLBACK;
`);
  const blocks = response.trim().split(separator).map(block => block.trim()).filter(Boolean);
  const label = `${query.id}/${variant.id}`;
  assert.equal(blocks.length, count, `${label} plan count`);
  const timings = blocks.map(block => {
    const [result] = JSON.parse(block);
    assert.equal(result.Plan['Actual Rows'], variant.rows, `${label} returned rows`);
    assert.equal(result.Plan['Actual Loops'], 1, `${label} root plan loops`);
    const time = result['Execution Time'];
    assert.ok(Number.isFinite(time) && time > 0, `${label} execution time`);
    return time;
  });

  return timings.slice(warmupCount);
}

function measureQuery(query) {
  const samples = new Map(query.variants.map(({ id }) => [id, []]));
  for (let round = 0; round < roundCount; round++) {
    // Alternate the order to distribute timing drift across conditions.
    const variants = round % 2 === 0 ? query.variants : query.variants.toReversed();
    for (const variant of variants) samples.get(variant.id).push(...measureRound(query, variant));
  }

  return Object.fromEntries(query.variants.map(variant => {
    const sorted = samples.get(variant.id).sort((a, b) => a - b);
    const medianMs = sorted[(sampleCount - 1) / 2];
    const p95Ms = sorted[Math.ceil(sampleCount * 0.95) - 1];
    console.log(`${query.id}/${variant.id}: ${variant.rows} rows · ${sorted.length} samples · median ${medianMs} ms · p95 ${p95Ms} ms`);
    return [variant.id, { medianMs, p95Ms }];
  }));
}

const sql = await readFile(fixture, 'utf8');
let started = false;
let benchmark;
try {
  checkedDocker([
    'run', '--detach', '--network=none', '--name', container,
    '--env=POSTGRES_HOST_AUTH_METHOD=trust', image, '-c', 'autovacuum=off',
  ]);
  started = true;
  await waitForServer();

  const version = psql('SHOW server_version;').trim();
  const platform = checkedDocker(['image', 'inspect', '--format', '{{.Os}}/{{.Architecture}}', image]).trim();
  psql(sql);
  const rowCounts = psql('SELECT count(*), count(*) FILTER (WHERE returned_at IS NULL) FROM loans;').trim();
  assert.equal(rowCounts, `${indexSetup.rows}|1000`, 'fixture row counts');

  const results = Object.fromEntries(indexQueries.map(query => [query.id, measureQuery(query)]));
  benchmark = { version, image, platform, warmupCount, roundCount, sampleCount, results };
} finally {
  if (started) checkedDocker(['rm', '--force', '--volumes', container]);
}

await writeFile(output, `// Generated by node scripts/measure-database-index.mjs.\nexport const indexBenchmark = ${JSON.stringify(benchmark, null, 2)};\n`);
