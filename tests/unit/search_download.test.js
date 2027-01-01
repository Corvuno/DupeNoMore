'use strict';
/** The download of the search model: its address sends the app on to another one, in every way the web has for that. */
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');

let dir, server, at, asked;
const NAMES = ['vision_model.onnx', 'text_model.onnx', 'vocab.json', 'merges.txt'];
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnm-dl-')); asked = [];
  server = http.createServer((req, res) => {
    asked.push([req.url, req.headers.authorization]);
    const name = req.url.split('/').pop();
    if (req.url.startsWith('/first/')) { res.writeHead([301, 302, 307, 308][NAMES.indexOf(name)], { Location: '/then/' + name }); return res.end(); }
    if (req.url.startsWith('/broken/')) { res.writeHead(200, { 'Content-Length': 100 }); res.write('half'); return setTimeout(() => res.destroy(), 20); }
    if (req.url.startsWith('/then/')) return res.end('all of ' + name);
    res.writeHead(404); res.end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  at = `http://127.0.0.1:${server.address().port}`;
});
afterEach(async () => { await new Promise(r => { server.close(r); server.closeAllConnections(); }); fs.rmSync(dir, { recursive: true, force: true }); jest.resetModules(); });

const search = () => {
  jest.resetModules();
  jest.doMock('onnxruntime-node', () => ({}), { virtual: true });
  jest.doMock('../../src/core/config', () => ({ ...jest.requireActual('../../src/core/config'), getDataDir: () => dir }));
  return require('../../src/core/clipSearch');
};
const from = way => name => `${at}/${way}/${name}`;

test('follows every kind of redirect, also to an address without a host', async () => {
  const s = search();
  await s.ensureModel(null, 'secret', from('first'));
  expect(NAMES.map(n => fs.readFileSync(path.join(s.modelDir(), n), 'utf8'))).toEqual(NAMES.map(n => 'all of ' + n));
  expect(s.isAvailable()).toBe(true);
  expect(asked[0][1]).toBe('Bearer secret');
  expect(asked.some(([url]) => url.includes('secret'))).toBe(false);
});

test.each([['broken', /./], ['gone', /HTTP 404/]])('a download that is %s leaves nothing behind and says so', async (way, why) => {
  const s = search();
  await expect(s.ensureModel(null, '', from(way))).rejects.toThrow(why);
  expect(fs.readdirSync(s.modelDir())).toEqual([]);
  expect(s.isAvailable()).toBe(false);
});
