import path from 'node:path';
import { acquireInstanceLock } from '../services/automation/instance-lock.ts';
import { WikiSearchIndexer } from '../services/search/indexer.ts';
import { RawStore } from '../services/raw/store.ts';
import { answerWikiRoots } from '../services/search/knowledge-retrieval.ts';
import { WikiStore } from '../services/wiki/store.ts';

const root = path.resolve(
  process.argv[2] || process.env.FMCG_DATA_DIR || path.join(import.meta.dirname, '..', 'workspace'),
);
const lock = await acquireInstanceLock(root, 0, 'production');
const raws = new RawStore(root);
const wiki = new WikiStore(root, raws);
const indexer = new WikiSearchIndexer(
  root,
  {
    provider: async () => null,
    authorize: async (page) => {
      await answerWikiRoots(wiki, raws, page);
    },
  },
  raws,
);
try {
  console.log(JSON.stringify(await indexer.rebuildAll()));
} finally {
  try {
    await indexer.close();
  } finally {
    lock.close();
  }
}
