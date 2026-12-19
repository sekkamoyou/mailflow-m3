// Compose interpolation and build contexts, without contacting a daemon or a registry.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const web = join(root, 'frontend-material');
const vite = {
  VITE_BUILD_SHA: 'abc1234',
  VITE_FRONTEND_SOURCE_URL: 'https://example.invalid/tree/abc1234/frontend-material',
  VITE_BACKEND_SOURCE_URL: 'https://example.invalid/tree/def1234/backend',
};

function config(file, env) {
  const result = execFileSync('docker', ['compose', '--env-file', '.env.example', '-f', file, 'config', '--format', 'json'], {
    cwd: root, stdio: 'pipe', env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
  });
  return JSON.parse(result).services;
}

test('Caddy and standalone nginx build the same M3 web sources with independent SHA values', () => {
  const { frontend, backend } = config('docker-compose.yml', { ...vite, BACKEND_SHA: 'def1234' });
  const nginx = config('frontend-material/compose.material.yml', vite)['frontend-material'];
  for (const [service, target] of [[frontend, 'caddy-runtime'], [nginx, 'nginx-runtime']]) {
    assert.equal(realpathSync(service.build.context), realpathSync(web));
    assert.equal(service.build.target, target);
    const dockerfile = readFileSync(join(web, service.build.dockerfile), 'utf8');
    assert.ok(dockerfile.includes(' AS ' + target));
    for (const [key, value] of Object.entries(vite)) assert.equal(service.build.args[key], value);
  }
  assert.equal(backend.build.args.BUILD_SHA, 'def1234');
  assert.match(frontend.healthcheck.test.join(' '), /127\.0\.0\.1:2080\/healthz/);
  assert.equal(nginx.ports[0].host_ip, '127.0.0.1');
});

test('GHCR needs both M3 tags even when a legacy version is set', () => {
  const file = 'docker-compose.ghcr.yml';
  const pair = { M3_FRONTEND_TAG: 'v1.2.3-m3', M3_BACKEND_TAG: 'backend-def1234' };
  for (const key of Object.keys(pair)) {
    assert.throws(() => config(file, { ...pair, [key]: '', MAILFLOW_VERSION: 'latest' }), new RegExp(key));
  }
  const { frontend, backend } = config(file, pair);
  assert.equal(frontend.image, 'ghcr.io/sekkamoyou/mailflow-m3-frontend:v1.2.3-m3');
  assert.equal(backend.image, 'ghcr.io/sekkamoyou/mailflow-m3-backend:backend-def1234');
});
