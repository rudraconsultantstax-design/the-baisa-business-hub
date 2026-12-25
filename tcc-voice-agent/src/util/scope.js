// Work that runs beside the real accounts: the example portal (services/example.js). While it runs, storage is another
// store (db/index.js), every voice engine, bill and message is a dry run (config/env.js), and no other service can be
// reached (util/http.js) except the practice AI.
import { AsyncLocalStorage } from 'node:async_hooks';
const scope = new AsyncLocalStorage();
export const beside = (store, fn) => scope.run(store, fn);
export const aside = () => scope.getStore() || null;
