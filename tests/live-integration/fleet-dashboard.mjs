import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dashboard = JSON.parse(readFileSync(
  new URL('../../grafana/dashboards/04-fleet-operations-dashboard.json', import.meta.url), 'utf8',
));
const [{ expr }] = dashboard.panels.flatMap(panel => panel.targets ?? [])
  .filter(target => target.legendFormat === 'Fleet Utilization %');

function series(metric, value, job = 'itms-nextjs-cluster') {
  return { series: `${metric}{job="${job}"}`, values: `${value} ${value}` };
}

const tests = [
  { operational: 6, onTrip: 3, expected: 50 },
  { operational: 1, onTrip: 1, expected: 100 },
  { operational: 2, onTrip: 0, expected: 0 },
  { operational: 0, onTrip: 0, expected: null },
  { operational: 6, onTrip: 3, timestamp: -60, expected: null },
  { operational: 6, onTrip: 3, up: 0, expected: null },
].map(({ operational, onTrip, expected, timestamp = 0, up = 1 }) => ({
  interval: '1s',
  input_series: [
    series('itms_buses_operational', operational),
    series('itms_buses_on_trip', onTrip),
    series('itms_fleet_sample_timestamp_seconds', timestamp),
    series('up', up),
    series('itms_buses_operational', 50, 'itms-websocket'),
    series('itms_buses_on_trip', 50, 'itms-websocket'),
  ],
  promql_expr_test: [{
    expr,
    eval_time: '1s',
    exp_samples: expected === null ? [] : [{ labels: '{}', value: expected }],
  }],
}));

const workspace = mkdtempSync(join(tmpdir(), 'itms-promtool-'));
const fixture = join(workspace, 'fleet.yml');
try {
  writeFileSync(fixture, JSON.stringify({ tests }));
  const result = spawnSync('docker', [
    'run', '--rm', '--mount', `type=bind,source=${fixture},target=/fleet.yml,readonly`,
    '--entrypoint', '/bin/promtool', 'prom/prometheus:v2.54.0', 'test', 'rules', '/fleet.yml',
  ], { stdio: 'inherit' });
  if (result.error) throw result.error;
  assert.equal(result.status, 0);
} finally {
  unlinkSync(fixture);
  rmdirSync(workspace);
}
