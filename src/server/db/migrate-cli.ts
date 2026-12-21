import { loadConfig } from '../config.js';
import { createPgDb } from './db.js';
import { migrate } from './migrate.js';

const cfg = loadConfig();
if (!cfg.DATABASE_URL) {
  console.error('DATABASE_URL не задан');
  process.exit(1);
}
const db = createPgDb(cfg.DATABASE_URL);
migrate(db)
  .then((a) => console.log(`[migrate] done, applied: ${a.length}`))
  .catch((e) => {
    console.error('[migrate] failed', e);
    process.exitCode = 1;
  })
  .finally(() => db.close());
