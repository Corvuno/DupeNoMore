'use strict';
/** A reader that dies on files called bomb, hangs on files called hang, dies once on files called once, and has no room for files called busy the first time. */
const fs = require('fs');
process.prependListener('message', m => {
  const { job, args } = m;
  if (job === 'code') return;
  if (/busy/.test(args.file) && !fs.existsSync(args.file + '.tried')) { fs.writeFileSync(args.file + '.tried', ''); m.job = 'no such job'; }
  if (/bomb/.test(args.file)) process.abort();
  if (/once/.test(args.file) && !fs.existsSync(args.file + '.tried')) { fs.writeFileSync(args.file + '.tried', ''); process.abort(); }
  if (/hang/.test(args.file)) for (;;);
});
require('../../src/core/readWorker');
