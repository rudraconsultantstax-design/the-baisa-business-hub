// The deployment files must carry every documented setting to the app: a setting that is in
// .env.example (with or without a # in front) but not handed to the container is silently ignored on that kind of install.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const documented = [...read('.env.example').matchAll(/^#?([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]);

test('.env.example names each setting once', () => {
  assert.ok(documented.length > 40);
  assert.deepEqual(documented.filter((v, i) => documented.indexOf(v) !== i), []);
});

test('a copy of .env.example does not nail an installation to the models of one version', () => {
  const lines = read('.env.example').split('\n');
  for (const name of ['BOLNA_LLM_MODEL', 'BOLNA_TRANSCRIBER_MODEL', 'BOLNA_VOICE_MODEL']) assert.ok(lines.some((l) => l.startsWith(`#${name}=`)) && !lines.some((l) => l.startsWith(`${name}=`)), name);
  assert.doesNotMatch(read('docker-compose.yml'), /image: tcc-voice-agent:/, 'the image is built here, whatever the version');
});

test('the Hostinger/Traefik file hands every documented setting to the app', () => {
  const yml = read('deploy/hostinger-traefik.yml');
  const env = yml.slice(yml.indexOf('    environment:'), yml.indexOf('    command:'));
  const named = new Set([...env.matchAll(/^ {6}([A-Z][A-Z0-9_]+):/gm)].map((m) => m[1]));
  // Not app settings on this install: the proxy's host name, the database password (it is used to
  // build DATABASE_URL), the listen address inside the container, and the local-experiments switch.
  const notForTheApp = ['SITE_HOST', 'POSTGRES_PASSWORD', 'HOST', 'ALLOW_INSECURE_DEV'];
  assert.deepEqual(documented.filter((v) => !named.has(v) && !notForTheApp.includes(v)), []);
  assert.match(env, /TRUST_PROXY: "1"/, 'one proxy (Traefik) is in front');
  assert.doesNotMatch(env, /ALLOW_INSECURE_DEV/);
});

test('docker-compose.yml loads .env into the app and sits behind one proxy', () => {
  const yml = read('docker-compose.yml');
  assert.match(yml, /env_file:/);
  assert.match(yml, /TRUST_PROXY: "1"/);
});
