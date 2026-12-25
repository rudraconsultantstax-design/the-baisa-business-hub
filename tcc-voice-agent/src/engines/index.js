import * as bolna from './bolna.js';
import * as elevenlabs from './elevenlabs.js';
import { cfg } from '../config/env.js';

export const ENGINES = { bolna, elevenlabs };
export const engineKeys = () => Object.keys(ENGINES);
export function getEngine(name) {
  const e = ENGINES[name || cfg.defaultEngine];
  if (!e) throw new Error(`unknown engine "${name}" (valid: ${engineKeys().join(', ')})`);
  return e;
}
export const engineStatus = () => Object.fromEntries(Object.entries(ENGINES).map(([k, e]) => [k, e.isDry() ? 'dry-run' : 'live']));
