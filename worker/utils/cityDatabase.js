import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import maxmind from 'maxmind';

const database = fileURLToPath(new URL('../../.geo/dbip-city-lite.mmdb', import.meta.url));
let reader, pending, nextCheck = 0;

async function update(month) {
  const url = 'https://download.db-ip.com/free/dbip-city-lite-' + month + '.mmdb.gz';
  const response = await fetch(url, { signal: AbortSignal.timeout(180000) });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error('DB-IP download returned ' + response.status);
  }
  const temp = database + '.' + randomUUID();
  try {
    await pipeline(response.body, createGunzip(), createWriteStream(temp, {flags:'wx'}));
    const next = await maxmind.open(temp);
    if (!next.get('8.8.8.8')?.country?.iso_code) throw Error('Invalid city database');
    await rename(temp, database);
    return next;
  } finally {
    await rm(temp, {force:true});
  }
}

async function load() {
  const now = new Date();
  const month = now.toISOString().slice(0,7);
  await mkdir(dirname(database), {recursive:true});
  try {
    reader ??= await maxmind.open(database);
    if ((await stat(database)).mtime.toISOString().slice(0,7) === month) return reader;
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[geo] Local database needs replacement:',error.message);
  }
  try {
    reader = await update(month);
  } catch (error) {
    if (reader) throw error;
    const previous = new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-1,1));
    reader = await update(previous.toISOString().slice(0,7));
    nextCheck = Date.now()+86400000;
  }
  return reader;
}

// Single download per worker. Retain the last usable database during updates.
export function cityDatabase() {
  if (pending) return reader ? Promise.resolve(reader) : pending;
  if (Date.now()<nextCheck) return Promise.resolve(reader);
  nextCheck = Date.now()+86400000;
  pending = load().catch(error=>{
    nextCheck = Date.now()+3600000;
    console.warn('[geo] City lookup update failed:',error.message);
    return reader;
  }).finally(()=>{pending=null;});
  return reader ? Promise.resolve(reader) : pending;
}

