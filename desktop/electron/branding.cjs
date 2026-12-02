const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash} = require('node:crypto');
const defaults = Object.freeze({name:'DeepSeek Cowork', light:'', dark:'', revision:0});
const sha256 = buffer => createHash('sha256').update(buffer).digest('hex');
async function read(file, max) {
  const handle = await fs.open(file, 'r');
  try {
    if ((await handle.stat()).size > max) throw Error('size');
    const data = await handle.readFile();
    if (data.length > max) throw Error('size');
    return data;
  } finally {await handle.close();}
}
async function candidate(file, connection) {
  try {
    const manifest = JSON.parse(await read(file, 8192));
    const {platform_id,platform_url,revision,images,display_name} = manifest;
    if (manifest.schema_version !== 1 || platform_id !== connection.platform_id || platform_url !== connection.platform_url ||
        !Number.isSafeInteger(revision) || revision < 1 || typeof display_name !== 'string' || [...display_name].length > 40 ||
        /[\x00-\x1f]/.test(display_name) || !images || typeof images !== 'object' || Array.isArray(images)) throw Error('manifest');
    const urls = {};
    for (const [slot,hash] of Object.entries(images)) {
      if (!['light','dark','backed','favicon'].includes(slot) || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw Error('asset');
      const png = await read(path.join(path.dirname(file),'enterprise-brand',hash+'.png'), 128*1024);
      const size = slot === 'favicon' ? 32 : 128;
      if (sha256(png) !== hash || png.subarray(0,8).toString('hex') !== '89504e470d0a1a0a' ||
          png.toString('ascii',12,16) !== 'IHDR' || png.readUInt32BE(16)!==size || png.readUInt32BE(20)!==size) throw Error('digest');
      urls[slot] = 'data:image/png;base64,' + png.toString('base64');
    }
    return {name:display_name || defaults.name, revision, light:urls.light || '', dark:urls.dark || urls.backed || urls.light || ''};
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('branding.local_invalid',path.basename(file),error.code || error.name);
    return defaults;
  }
}
async function readBrand(install, dataDir) {
  try {
    const conn = JSON.parse(await read(path.join(install,'enterprise_connection.json'),65536));
    const keys = ['schema_version','config_version','platform_id','platform_name','platform_url','distribution_channel'];
    if (!conn || typeof conn !== 'object' || Object.keys(conn).length !== keys.length || !keys.every(k=>Object.hasOwn(conn,k)) ||
        conn.schema_version !== 1 || conn.distribution_channel !== 'enterprise' ||
        !Number.isSafeInteger(conn.config_version) || conn.config_version < 1 ||
        typeof conn.platform_id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(conn.platform_id) ||
        typeof conn.platform_name !== 'string' || !conn.platform_name.trim() || [...conn.platform_name.trim()].length > 80 ||
        /[\x00-\x1f]/.test(conn.platform_name) || typeof conn.platform_url !== 'string' ||
        /[\\\s?#]/.test(conn.platform_url) || conn.platform_url.split('/').some(part=>part==='.' || part==='..')) throw Error('connection');
    const url = new URL(conn.platform_url);
    if (!['http:','https:'].includes(url.protocol) || !url.hostname || url.username || url.password) throw Error('connection');
    conn.platform_url=conn.platform_url.replace(/\/+$/,'');
    const key=sha256(Buffer.from(conn.platform_id+'\n'+conn.platform_url));
    const [seed,cache]=await Promise.all([candidate(path.join(install,'enterprise_brand.json'),conn),
      candidate(path.join(dataDir,'enterprise-branding',key,'manifest.json'),conn)]);
    return cache.revision >= seed.revision ? cache : seed;
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('branding.connection_invalid', error.code || error.name);
    return defaults;
  }
}
module.exports={defaults,readBrand};
