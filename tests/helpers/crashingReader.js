'use strict';
/** A reader that dies on files called bomb, hangs on files called hang, and dies once on files called once. */
const fs = require('fs');
process.prependListener('message', ({ job, args }) => {
  if (job === 'code') return;
  if (/bomb/.test(args.file)) process.abort();
  if (/once/.test(args.file) && !fs.existsSync(args.file + '.tried')) { fs.writeFileSync(args.file + '.tried', ''); process.abort(); }
  if (/hang/.test(args.file)) for (;;);
});
require('../../src/core/readWorker');
