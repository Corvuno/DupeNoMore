'use strict';
/** A reader that only takes its time. */
process.on('message', () => setTimeout(() => process.connected && process.send({ result: true }), 60));
process.on('disconnect', () => process.exit());
