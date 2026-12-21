/**
 * The site reads the root .env (production values) only with
 * FLIZY_ALLOW_PROD_ENV=1, so a local next dev or next build cannot pick it up
 * by accident. Proven in a child process outside node --test, against a
 * throwaway folder whose parent holds a fake .env with a marker value.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const SUPABASE_TS = pathToFileURL(path.join(__dirname, '..', 'web', 'lib', 'supabase.ts')).href;

let root;
let webDir;

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'flizy-rootenv-'));
  webDir = path.join(root, 'web');
  fs.mkdirSync(webDir);
  // Fake values only: the marker proves which files were read.
  fs.writeFileSync(path.join(root, '.env'), 'FLIZY_ROOT_ENV_MARKER=from-root\n');
  fs.writeFileSync(path.join(webDir, '.env.local'), 'FLIZY_LOCAL_ENV_MARKER=from-local\n');
});

after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function loadSite(extraEnv) {
  const code = `await import(${JSON.stringify(SUPABASE_TS)}); console.log(JSON.stringify({ root: process.env.FLIZY_ROOT_ENV_MARKER || null, local: process.env.FLIZY_LOCAL_ENV_MARKER || null }));`;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: webDir,
    // A clean environment: no NODE_TEST_CONTEXT, so this is the dev and build path.
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...extraEnv },
    encoding: 'utf8',
  });
  assert.equal(out.status, 0, out.stderr);
  return JSON.parse(out.stdout.trim().split('\n').pop());
}

describe('site env loading outside tests', () => {
  it('does not read the root .env without the flag, and still reads web/.env.local', () => {
    assert.deepEqual(loadSite({}), { root: null, local: 'from-local' });
  });

  it('reads the root .env only with FLIZY_ALLOW_PROD_ENV=1', () => {
    assert.deepEqual(loadSite({ FLIZY_ALLOW_PROD_ENV: '1' }), { root: 'from-root', local: 'from-local' });
  });

  it('no other value of the flag turns it on', () => {
    for (const v of ['0', 'true', 'yes']) {
      assert.equal(loadSite({ FLIZY_ALLOW_PROD_ENV: v }).root, null, v);
    }
  });
});
