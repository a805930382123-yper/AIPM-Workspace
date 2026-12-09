import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs/promises';
import http from 'node:http';
import { mock } from 'node:test';
// Keep current-week projections and statistics stable across calendar dates.
mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 6, 12) });

// Count Node filesystem API calls, including unsuccessful probes, separately from writes.
let reads = 0;
for (const name of ['readFile', 'readdir', 'stat', 'lstat', 'opendir', 'open']) {
  const original = fs[name];
  fs[name] = function (...args) {
    if (name !== 'open' || args[1] === undefined || String(args[1]).startsWith('r')) reads++;
    return original.apply(this, args);
  };
}
syncBuiltinESMExports();
const listen = http.Server.prototype.listen;
http.Server.prototype.listen = function (...args) {
  this.once('listening', () => process.send({ port: this.address().port, reads }));
  return listen.apply(this, args);
};
process.on('message', () => process.send({ reads }));
