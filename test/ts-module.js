'use strict';
// Node 24 可直接 import .ts；Node 22 需要回退到内置类型擦除。
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { stripTypeScriptTypes } = require('node:module');

async function importTs(file) {
  try {
    return await import(pathToFileURL(file).href);
  } catch (err) {
    if (err.code !== 'ERR_UNKNOWN_FILE_EXTENSION') throw err;
    if (typeof stripTypeScriptTypes !== 'function') {
      throw new Error(`当前 Node 不支持加载 TypeScript：${file}；请使用 Node 22.14+`);
    }
    const source = fs.readFileSync(file, 'utf8');
    const js = stripTypeScriptTypes(source, { mode: 'strip' });
    const url = `data:text/javascript;base64,${Buffer.from(js).toString('base64')}`;
    return import(url);
  }
}

module.exports = { importTs };
