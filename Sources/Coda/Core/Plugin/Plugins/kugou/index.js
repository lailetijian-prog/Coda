// KuGou Music (酷狗音乐) for Coda.
//
// Ported from Coda's Swift adapter (Sources/Coda/Core/API/Kugou), whose
// protocol references are XIaodou0416/Beans-Music (MIT) and
// MakcRe/KuGouMusicApi (MIT). Requests, signatures, AES/RSA envelopes,
// playback quality checks, CSCC play reporting, cloud drive uploads and every
// model mapping mirror the Swift adapter so saved songs, playlists, cloud
// tracks and accounts carry over seamlessly.

'use strict';

const SOURCE = 'kugou';
const GATEWAY = 'https://gateway.kugou.com';
const LOGIN_BASE = 'https://login-user.kugou.com';
const USER_SERVICE = 'https://userservice.kugou.com';

const UPSTREAM_APPID = '1005';
const UPSTREAM_CLIENTVER = '20489';
const UPSTREAM_SIGN_SALT = 'OIlwieks28dk2k092lksi2UIkp';

const APPID = '3116';
const CLIENTVER = '11440';
const QR_APPID = '1001';
const QR_SRC_APPID = '2919';
const ANDROID_SIGN_KEY = 'LnT6xpN3khm36zse0QzvmgTZ3waWdRSA';
const WEB_SIGN_KEY = 'NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt';
const PLAY_SALT = 'kgcloudv2';
const ANDROID_UA = 'Android15-1070-11440-46-0-DiscoveryDRADProtocol-wifi';
const BROWSER_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const RSA_PUBLIC_KEY = 'MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDECi0Np2UR87scwrvTr72L6oO01rBbbBPriSDFPxr3Z5syug0O24QyQO8bg27+0+4kBzTBTBOZ/WWU0WryL1JSXRTXLgFVxtzIY41Pe7lPOgsfTCn5kZcvKhYKJesKnnJDNr5/abvTGf+rHG3YRwsCHcQ08/q6ifSioBszvb3QiwIDAQAB';
const CSCC_VERSION = '10597';

const TIERS = ['standard', 'higher', 'exhigh', 'lossless', 'hires', 'jyeffect', 'sky', 'jymaster'];
const TIER_NAMES = {
  standard: '标准', higher: '较高', exhigh: '极高', lossless: '无损', hires: 'Hi-Res',
  jyeffect: '高清臻音', sky: '全景声（蝰蛇全景声）', jymaster: '母带（蝰蛇母带）',
};
const LOSSLESS_EXTS = ['flac', 'alac', 'wav', 'wave', 'pcm', 'lpcm', 'ape'];
const LOSSY_EXTS = ['mp3', 'mpeg', 'aac', 'm4a', 'mp4a', 'ogg', 'vorbis', 'opus'];
const AUDIO_EXTS = new Set(['mp3', 'flac', 'ape', 'wav', 'aac', 'm4a', 'ogg', 'wma', 'opus']);
const LIKED_NAMES = new Set(['我喜欢', '我的喜欢', '我喜欢的音乐', '喜欢的音乐']);

/** @param {import('../../Coda/PluginSDK/coda').Coda} coda */
module.exports.activate = function (coda) {
  const fail = (code, message, details) => coda.sources.error(code, message, details);

  // ---------------------------------------------------------------------------
  // Value & string helpers (mirrors KugouMusicAPI.swift)

  const str = (v) => {
    if (typeof v === 'string') return v.trim();
    if (typeof v === 'number' && isFinite(v)) return String(v);
    if (typeof v === 'boolean') return v ? '1' : '0';
    return '';
  };
  const int = (v) => {
    if (typeof v === 'number' && isFinite(v)) return Math.trunc(v);
    if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return parseInt(v.trim(), 10);
    if (typeof v === 'boolean') return v ? 1 : 0;
    return 0;
  };
  const num = (v) => {
    if (typeof v === 'number' && isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '' && isFinite(Number(v))) return Number(v);
    if (typeof v === 'boolean') return v ? 1 : 0;
    return 0;
  };
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const digitsOnly = (s) => str(s).replace(/\D+/g, '');
  const isIntegerStr = (s) => /^-?\d+$/.test(str(s));
  const firstDef = function () {
    for (let i = 0; i < arguments.length; i++) {
      if (arguments[i] !== undefined && arguments[i] !== null) return arguments[i];
    }
    return undefined;
  };
  const normalizeURL = (v) => {
    const s = str(v);
    if (!s) return '';
    if (s.startsWith('//')) return 'https:' + s;
    if (s.startsWith('http://')) return 'https://' + s.slice(7);
    return s;
  };
  const rawCover = (v) => {
    const s = str(v);
    return s && /^https?:\/\/[^/?#\s]+/i.test(s) ? s : undefined;
  };
  const validCover = (v) => {
    const s = normalizeURL(v);
    return s && /^https?:\/\/[^/?#\s]+/i.test(s) ? s : undefined;
  };
  const htmlDecode = (v) =>
    String(v || '')
      .replace(/&#34;/g, '"')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&nbsp;/g, ' ');
  const clean = (v) =>
    htmlDecode(String(v || '').replace(/<[^>]+>/g, ''))
      .replace(/\.(mp3|flac|m4a|aac|ogg|wav)$/i, '')
      .replace(/\s+/g, ' ')
      .trim();

  function keyOrder(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  function sortedJSON(value) {
    if (Array.isArray(value)) return '[' + value.map(sortedJSON).join(',') + ']';
    if (isObj(value)) {
      return '{' + Object.keys(value).sort(keyOrder).map((k) => JSON.stringify(k) + ':' + sortedJSON(value[k])).join(',') + '}';
    }
    return JSON.stringify(value);
  }

  function queryEncode(value) {
    return encodeURIComponent(String(value)).replace(/%(24|2B|2C|3B|3A|40|2F|3F)/g, (m) => decodeURIComponent(m));
  }
  function queryString(params, encodePlus) {
    return Object.keys(params).sort().map((k) => {
      let val = encodeURIComponent(String(params[k]));
      if (!encodePlus) val = val.replace(/%(24|2B|2C|3B|3A|40|2F|3F)/g, (m) => decodeURIComponent(m));
      else val = val.replace(/%(24|2C|3B|3A|40|2F|3F)/g, (m) => decodeURIComponent(m));
      return queryEncode(k) + '=' + val;
    }).join('&');
  }

  function randomChars(alphabet, length) {
    const bytes = coda.crypto.randomBytes(length);
    let out = '';
    for (let i = 0; i < length; i++) out += alphabet[bytes[i] % alphabet.length];
    return out;
  }
  const randomLower = (n) => randomChars('1234567890abcdefghijklmnopqrstuvwxyz', n);
  const randomUpper = (n) => randomChars('1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ', n);

  function calculateMid(seed) {
    const hex = coda.crypto.md5(seed, 'hex');
    const prefix = hex.slice(0, 15);
    const val = parseInt(prefix, 16);
    return isFinite(val) ? String(val) : hex;
  }
  const DEFAULT_MID = calculateMid('coda-kugou');

  // ---------------------------------------------------------------------------
  // Deep JSON extractors (exact mirror of KugouMusicAPI.deep*)

  function deepValue(obj, names) {
    const wanted = new Set(names.map((n) => n.toLowerCase()));
    function walk(val) {
      if (isObj(val)) {
        for (const key of Object.keys(val)) {
          if (wanted.has(key.toLowerCase())) return val[key];
        }
        for (const key of Object.keys(val)) {
          const found = walk(val[key]);
          if (found !== undefined) return found;
        }
      } else if (Array.isArray(val)) {
        for (const child of val) {
          const found = walk(child);
          if (found !== undefined) return found;
        }
      }
      return undefined;
    }
    return walk(obj);
  }
  function deepString(obj, names) {
    const v = deepValue(obj, names);
    if (Array.isArray(v)) return v.length ? str(v[0]) : '';
    return str(v);
  }
  function deepInt(obj, names) {
    return int(deepValue(obj, names));
  }
  function deepArrays(obj, names) {
    const wanted = new Set(names.map((n) => n.toLowerCase()));
    let best = [];
    function walk(val) {
      if (Array.isArray(val) && val.every((e) => isObj(e))) {
        if (val.length > best.length) best = val;
      } else if (isObj(val)) {
        for (const key of Object.keys(val)) {
          if (wanted.has(key.toLowerCase())) walk(val[key]);
        }
        if (best.length === 0) {
          for (const key of Object.keys(val)) walk(val[key]);
        }
      } else if (Array.isArray(val)) {
        for (const child of val) walk(child);
      }
    }
    walk(obj);
    return best;
  }

  function javascriptJSON(name, html, openCh, closeCh) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escOpen = openCh.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('\\b' + esc + '\\s*=\\s*' + escOpen);
    const m = re.exec(html);
    if (!m) return null;
    const openIdx = m.index + m[0].length - 1;
    let depth = 0, inString = false, escaped = false, endIdx = -1;
    for (let i = openIdx; i < html.length; i++) {
      const ch = html[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') {
        inString = true;
      } else if (ch === openCh) {
        depth++;
      } else if (ch === closeCh) {
        depth--;
        if (depth === 0) { endIdx = i + 1; break; }
      }
    }
    if (endIdx < 0) return null;
    try { return JSON.parse(html.slice(openIdx, endIdx)); } catch (_) { return null; }
  }

  // ---------------------------------------------------------------------------
  // Session & Device state

  let auth = {};
  let cachedUserPlaylists = [];
  let cachedLikedListId = null;

  function loadStoredDevice() {
    try {
      const saved = coda.storage.get('device');
      if (isObj(saved)) return saved;
    } catch (_) {}
    return {};
  }
  function saveStoredDevice(dev) {
    try { coda.storage.set('device', dev); } catch (_) {}
  }

  let device = loadStoredDevice();

  function ensureDevice() {
    let changed = false;
    if (!device.KUGOU_API_GUID) {
      device.KUGOU_API_GUID = auth.KUGOU_API_GUID || coda.crypto.uuid();
      changed = true;
    }
    if (!device.KUGOU_API_MID) {
      device.KUGOU_API_MID = auth.KUGOU_API_MID || auth.mid || calculateMid(device.KUGOU_API_GUID);
      changed = true;
    }
    if (!device.KUGOU_API_MAC) {
      device.KUGOU_API_MAC = auth.KUGOU_API_MAC || randomUpper(12);
      changed = true;
    }
    if (!device.KUGOU_API_DEV) {
      device.KUGOU_API_DEV = auth.KUGOU_API_DEV || randomUpper(16);
      changed = true;
    }
    if (changed) saveStoredDevice(device);
    return device;
  }

  function currentUserId(creds) {
    const c = creds || auth;
    return digitsOnly(c.userid || c.user_id || '');
  }
  function currentToken(creds) {
    const c = creds || auth;
    return str(c.token || '');
  }
  function isSignedIn(creds) {
    return !!(currentUserId(creds) && currentToken(creds));
  }
  function currentMid(creds) {
    const c = creds || auth;
    return str(c.KUGOU_API_MID || c.mid || device.KUGOU_API_MID) || DEFAULT_MID;
  }
  function currentDfid(creds) {
    const c = creds || auth;
    return str(c.dfid || c.DFID || device.dfid) || '-';
  }
  function currentGuid(creds) {
    const c = creds || auth;
    return str(c.KUGOU_API_GUID || device.KUGOU_API_GUID);
  }
  function currentVipType(creds) {
    const c = creds || auth;
    return int(c.vipType || c.vip_type || 0);
  }
  function cookieHeader(creds) {
    const c = creds || auth;
    const uid = currentUserId(c);
    const tok = currentToken(c);
    const mid = currentMid(c);
    const dfid = currentDfid(c);
    const vip = currentVipType(c);
    const items = [['userid', uid], ['token', tok], ['KUGOU_API_MID', mid], ['dfid', dfid]];
    if (vip > 0) {
      items.push(['vipType', String(vip)], ['viptype', String(vip)]);
    }
    return items.filter((p) => p[1]).map((p) => p[0] + '=' + p[1]).join('; ');
  }

  function requireLogin() {
    if (!isSignedIn()) throw fail('auth-required', '请先登录酷狗音乐');
    return {
      uid: currentUserId(),
      token: currentToken(),
      mid: currentMid(),
      dfid: currentDfid(),
      guid: currentGuid(),
      cookie: cookieHeader(),
    };
  }

  // ---------------------------------------------------------------------------
  // Signatures & Crypto

  function signWithSalt(salt, params, data) {
    const body = Object.keys(params).sort().map((k) => k + '=' + (params[k] === undefined ? '' : params[k])).join('');
    return coda.crypto.md5(salt + body + (data || '') + salt, 'hex');
  }
  const androidSignature = (params, data) => signWithSalt(ANDROID_SIGN_KEY, params, data || '');
  const upstreamSignature = (params, data) => signWithSalt(UPSTREAM_SIGN_SALT, params, data || '');
  const webSignature = (params) => signWithSalt(WEB_SIGN_KEY, params, '');
  const searchSignature = (params) => {
    const filtered = {};
    for (const k of Object.keys(params)) if (k !== 'signature') filtered[k] = params[k];
    return signWithSalt('y9tjae~n)k)vn[8', filtered, '');
  };
  const upstreamParamsKey = (value) => coda.crypto.md5(UPSTREAM_APPID + UPSTREAM_SIGN_SALT + UPSTREAM_CLIENTVER + String(value), 'hex');

  function aesCBCEncrypt(dataBytes, password) {
    const digest = coda.crypto.md5(password, 'hex');
    return coda.crypto.aes.encrypt(dataBytes, digest.slice(0, 16), { mode: 'cbc', iv: digest.slice(16, 32), padding: true, output: 'bytes' });
  }
  function aesCBCDecrypt(dataBytes, password) {
    const digest = coda.crypto.md5(password, 'hex');
    return coda.crypto.aes.decrypt(dataBytes, digest.slice(0, 16), { mode: 'cbc', iv: digest.slice(16, 32), padding: true, output: 'bytes' });
  }
  function rsaEncryptPKCS1(dataBytes, output) {
    return coda.crypto.rsa.encrypt(dataBytes, RSA_PUBLIC_KEY, { padding: 'pkcs1', output: output || 'hex' });
  }
  function rsaEncryptRawRightZeroPadded(dataBytes) {
    const bytes = typeof dataBytes === 'string' ? coda.codec.utf8.encode(dataBytes) : new Uint8Array(dataBytes);
    if (bytes.length > 128) throw fail('crypto', 'RSA raw input too large');
    const padded = new Uint8Array(128);
    padded.set(bytes, 0);
    return coda.crypto.rsa.encrypt(padded, RSA_PUBLIC_KEY, { padding: 'none', output: 'hex' }).toUpperCase();
  }
  function followEnvelope(obj, tempKey) {
    const data = coda.codec.utf8.encode(sortedJSON(obj));
    const keyHex = coda.crypto.md5(tempKey, 'hex');
    const encrypted = coda.crypto.aes.encrypt(data, keyHex, { mode: 'cbc', iv: keyHex.slice(16), padding: true, output: 'hex' });
    return { params: encrypted, key: tempKey };
  }

  // ---------------------------------------------------------------------------
  // Network helpers

  async function rawRequest(path, opts) {
    const o = opts || {};
    const base = o.baseURL || GATEWAY;
    const params = o.params || {};
    const qs = Object.keys(params).length ? '?' + queryString(params, o.encodePlus) : '';
    const url = base + path + qs;
    const headers = Object.assign({}, o.headers || {});
    const init = {
      method: o.method || 'GET',
      headers: headers,
      cookies: false,
      timeout: o.timeout || 18000,
    };
    if (o.body !== undefined && o.body !== null) init.body = o.body;
    const resp = await coda.net.fetch(url, init);
    if (resp.status < 200 || resp.status >= 300) throw fail('network', 'HTTP ' + resp.status);
    const bytes = await resp.bytes();
    let json = {};
    try {
      const text = coda.codec.utf8.decode(bytes);
      const parsed = JSON.parse(text);
      if (isObj(parsed)) json = parsed;
    } catch (_) {}
    return { json: json, bytes: bytes, status: resp.status };
  }

  function baseParams() {
    const p = {
      dfid: currentDfid(),
      mid: currentMid(),
      uuid: '-',
      appid: APPID,
      clientver: CLIENTVER,
      clienttime: String(Math.floor(Date.now() / 1000)),
    };
    if (isSignedIn()) {
      p.token = currentToken();
      p.userid = currentUserId();
    }
    return p;
  }

  function upstreamBaseParams(anonymous) {
    const p = {
      dfid: currentDfid(),
      mid: currentMid(),
      uuid: '-',
      appid: UPSTREAM_APPID,
      clientver: UPSTREAM_CLIENTVER,
      clienttime: String(Math.floor(Date.now() / 1000)),
    };
    if (!anonymous && isSignedIn()) {
      p.token = currentToken();
      p.userid = currentUserId();
    }
    return p;
  }

  function upstreamHeaders(extra, anonymous) {
    const h = {
      'User-Agent': ANDROID_UA,
      'kg-rc': '1',
      'kg-thash': '5d816a0',
      'kg-rec': '1',
      'kg-rf': 'B9EDA08A64250DEFFBCADDEE00F8F25F',
      dfid: currentDfid(),
      mid: currentMid(),
    };
    const ck = cookieHeader();
    if (!anonymous && ck) h.Cookie = ck;
    if (extra) Object.assign(h, extra);
    return h;
  }

  async function gatewayRequest(path, opts) {
    const o = opts || {};
    const final = Object.assign(baseParams(), o.params || {});
    const bodyText = o.data !== undefined ? JSON.stringify(o.data) : (typeof o.dataRaw === 'string' ? o.dataRaw : '');
    final.signature = o.signType === 'web' ? webSignature(final) : androidSignature(final, bodyText);
    const h = {
      'User-Agent': ANDROID_UA,
      'kg-rc': '1',
      'kg-thash': '5d816a0',
      'kg-rec': '1',
      'kg-rf': 'B9EDA08A64250DEFFBCADDEE00F8F25F',
      dfid: currentDfid(),
      mid: currentMid(),
      clienttime: final.clienttime || '',
    };
    const ck = cookieHeader();
    if (ck) h.Cookie = ck;
    if (o.headers) Object.assign(h, o.headers);
    const body = o.dataRaw !== undefined ? o.dataRaw : (o.data !== undefined ? bodyText : null);
    return rawRequest(path, { baseURL: o.baseURL || GATEWAY, method: o.method || 'GET', params: final, body: body, headers: h });
  }

  async function upstreamRequest(path, opts) {
    const o = opts || {};
    const anonymous = !!o.anonymous;
    const final = Object.assign(upstreamBaseParams(anonymous), o.params || {});
    const bodyText = o.data !== undefined ? JSON.stringify(o.data) : '';
    final.signature = upstreamSignature(final, bodyText);
    const h = upstreamHeaders(o.headers, anonymous);
    if (o.data !== undefined && !h['Content-Type']) h['Content-Type'] = 'application/json';
    return rawRequest(path, { baseURL: GATEWAY, method: o.method || 'GET', params: final, body: o.data !== undefined ? bodyText : null, headers: h });
  }

  async function playlistRequest(path, opts) {
    const o = opts || {};
    const id = requireLogin();
    const bodyRaw = o.dataRaw !== undefined ? o.dataRaw : (o.data !== undefined ? JSON.stringify(o.data) : '');
    const bodyStr = typeof bodyRaw === 'string' ? bodyRaw : coda.codec.utf8.decode(bodyRaw);
    const final = Object.assign({
      appid: APPID, clientver: CLIENTVER, uuid: '-',
      clienttime: String(Math.floor(Date.now() / 1000)),
      mid: id.mid, dfid: id.dfid, userid: id.uid, token: id.token,
    }, o.params || {});
    final.signature = androidSignature(final, bodyStr);
    const h = Object.assign({
      'User-Agent': ANDROID_UA,
      'x-router': 'cloudlist.service.kugou.com',
      'kg-rc': '1', 'kg-thash': '5d816a0', 'kg-rec': '1',
      'kg-rf': 'B9EDA08A64250DEFFBCADDEE00F8F25F',
      dfid: id.dfid, mid: id.mid, clienttime: final.clienttime || '',
      'Content-Type': 'application/json',
      Cookie: 'userid=' + id.uid + '; token=' + id.token + '; KUGOU_API_MID=' + id.mid + '; dfid=' + id.dfid,
    }, o.headers || {});
    return rawRequest(path, { baseURL: o.baseURL || GATEWAY, method: 'POST', params: final, body: bodyRaw, headers: h });
  }

  async function libraryRequest(path, opts) {
    const o = opts || {};
    const id = requireLogin();
    const bodyStr = o.data !== undefined ? sortedJSON(o.data) : '';
    const final = Object.assign({
      appid: APPID, clientver: CLIENTVER, uuid: '-',
      clienttime: String(Math.floor(Date.now() / 1000)),
      mid: id.mid, dfid: id.dfid, userid: id.uid, token: id.token,
    }, o.params || {});
    final.signature = androidSignature(final, bodyStr);
    const h = Object.assign({
      'User-Agent': ANDROID_UA, 'Content-Type': 'application/json',
      mid: final.mid, dfid: final.dfid, clienttime: final.clienttime,
    }, o.headers || {});
    const resp = await rawRequest(path, { baseURL: o.baseURL || GATEWAY, method: o.method || 'POST', params: final, body: o.data !== undefined ? bodyStr : null, headers: h });
    validateLibraryResponse(resp.json, o.requiresData !== false);
    return resp.json;
  }

  async function getJSON(url, ua, extraHeaders) {
    const h = Object.assign({ 'User-Agent': ua || BROWSER_UA }, extraHeaders || {});
    const resp = await coda.net.fetch(url, { method: 'GET', headers: h, cookies: false, timeout: 18000 });
    if (resp.status !== 200) throw fail('network', 'HTTP ' + resp.status);
    const json = await resp.json();
    if (!isObj(json)) throw fail('invalid-response', 'Invalid JSON');
    return json;
  }

  async function getString(url, ua) {
    const resp = await coda.net.fetch(url, {
      method: 'GET',
      headers: { 'User-Agent': ua || BROWSER_UA, Referer: 'https://www.kugou.com/' },
      cookies: false,
      timeout: 18000,
    });
    if (resp.status !== 200) throw fail('network', 'HTTP ' + resp.status);
    return await resp.text();
  }

  function validatePlaylistMutation(json) {
    const code = int(firstDef(json.error_code, json.errcode, json.code));
    if (int(json.status) !== 1 || (code !== 0 && code !== 200)) {
      const msg = str(firstDef(json.error_msg, json.err_msg, json.msg, json.message));
      throw fail('server', msg || '酷狗歌单操作失败（' + code + '）');
    }
  }
  function validateLibraryResponse(json, requiresData) {
    if (int(json.status) !== 1 || int(json.error_code || 0) !== 0 || (requiresData && !isObj(json.data))) {
      throw fail('server', '酷狗账号数据读取失败（' + int(json.error_code) + '），请刷新或重新登录');
    }
  }
  function validateCloudChange(json, action) {
    if (int(json.status) !== 1 || int(json.error_code || 0) !== 0) {
      const msg = str(firstDef(json.error_msg, json.msg));
      throw fail('server', '酷狗云盘' + action + '失败（' + int(json.error_code) + '）' + (msg ? '：' + msg : ''));
    }
  }

  async function registerDevice() {
    const id = requireLogin();
    const guid = id.guid || id.mid;
    const dataMap = {
      availableRamSize: 4983533568, availableRomSize: 48114719, availableSDSize: 48114717,
      basebandVer: '', batteryLevel: 100, batteryStatus: 3, brand: 'Redmi',
      buildSerial: 'unknown', device: 'marble', imei: guid, imsi: '', manufacturer: 'Xiaomi',
      uuid: guid, accelerometer: false, gyroscope: false,
    };
    const aes = randomLower(6);
    const encrypted = aesCBCEncrypt(coda.codec.utf8.encode(JSON.stringify(dataMap)), aes);
    const pJson = JSON.stringify({ aes: aes, uid: int(id.uid), token: id.token });
    const rsa = rsaEncryptPKCS1(coda.codec.utf8.encode(pJson), 'hex');
    const resp = await playlistRequest('/risk/v2/r_register_dev', {
      baseURL: USER_SERVICE,
      params: { part: '1', platid: '1', p: rsa },
      dataRaw: coda.codec.base64.encode(encrypted),
      headers: { 'x-router': 'userservice.kugou.com', 'Content-Type': 'application/json' },
    });
    let json = resp.json;
    if (!json || !Object.keys(json).length) {
      try {
        const dec = aesCBCDecrypt(resp.bytes, aes);
        json = JSON.parse(coda.codec.utf8.decode(dec));
      } catch (_) {}
    }
    const dfid = deepString(json || {}, ['dfid']);
    if (!dfid) throw fail('server', '酷狗设备注册失败');
    device.dfid = dfid;
    auth.dfid = dfid;
    saveStoredDevice(device);
  }

  async function preparePlaylistDevice() {
    requireLogin();
    ensureDevice();
    const dfid = currentDfid();
    if (!dfid || dfid === '-') await registerDevice();
    if (!currentDfid() || currentDfid() === '-') throw fail('server', '酷狗设备注册失败，请稍后重试');
  }

  async function encryptedCloudRequest(path, bodyObj) {
    await preparePlaylistDevice();
    const id = requireLogin();
    const password = randomLower(6);
    const encrypted = aesCBCEncrypt(coda.codec.utf8.encode(JSON.stringify(bodyObj)), password);
    const credJson = JSON.stringify({ aes: password, uid: int(id.uid), token: id.token });
    const rsa = rsaEncryptPKCS1(coda.codec.utf8.encode(credJson), 'hex').toUpperCase();
    const ts = String(Math.floor(Date.now() / 1000));
    const resp = await playlistRequest(path, {
      params: {
        clienttime: ts,
        key: coda.crypto.md5(APPID + ANDROID_SIGN_KEY + CLIENTVER + ts, 'hex'),
        last_area: 'gztx',
        last_time: ts,
        p: rsa,
      },
      dataRaw: coda.codec.base64.encode(encrypted),
      headers: { 'x-router': 'cloudlist.service.kugou.com', 'Content-Type': 'application/json' },
    });
    try {
      const dec = aesCBCDecrypt(resp.bytes, password);
      const parsed = JSON.parse(coda.codec.utf8.decode(dec));
      if (isObj(parsed)) return parsed;
    } catch (_) {}
    return resp.json;
  }

  async function cloudServiceRequest(path, payload, uidValue) {
    const id = requireLogin();
    const password = randomLower(6);
    const body = aesCBCEncrypt(coda.codec.utf8.encode(JSON.stringify(payload)), password);
    const envelope = rsaEncryptPKCS1(coda.codec.utf8.encode(JSON.stringify({ aes: password, uid: uidValue, token: id.token })), 'hex').toUpperCase();
    const ts = String(Math.floor(Date.now() / 1000));
    const resp = await rawRequest(path, {
      baseURL: 'https://mcloudservice.kugou.com',
      method: 'POST',
      params: {
        clienttime: ts,
        mid: id.mid,
        key: coda.crypto.md5(APPID + ANDROID_SIGN_KEY + CLIENTVER + ts, 'hex'),
        clientver: CLIENTVER,
        appid: APPID,
        p: envelope,
      },
      body: body,
      headers: { 'User-Agent': ANDROID_UA, 'Content-Type': 'application/octet-stream' },
    });
    try {
      const dec = aesCBCDecrypt(resp.bytes, password);
      const parsed = JSON.parse(coda.codec.utf8.decode(dec));
      if (isObj(parsed)) return parsed;
    } catch (_) {}
    return resp.json;
  }

  // ---------------------------------------------------------------------------
  // Model mapping (exact mirror of KugouMusicAPI & KugouPlatform+Songs)

  function extractQualityHashes(raw, trans) {
    const pairs = [
      ['standard', str(firstDef(raw['128hash'], raw.hash, raw.Hash, raw.file_hash, raw.FileHash, trans.ogg_128_hash))],
      ['exhigh', str(firstDef(raw['320hash'], raw.HQFileHash, raw.HQHash, trans.ogg_320_hash))],
      ['lossless', str(firstDef(raw.sqhash, raw.SQFileHash, raw.flac_hash, raw.SQHash, trans.sqhash))],
      ['hires', str(firstDef(raw.hrhash, raw.high_hash, raw.ResFileHash, raw.HiResHash, trans.high_hash))],
    ];
    const out = {};
    for (const [k, v] of pairs) if (v) out[k] = v;
    return out;
  }

  const VIP_EXPLICIT_KEYS = new Set([
    'fee', 'feetype', 'fee_type', 'pay_type', 'paytype', 'paytype320',
    'pay_type_320', 'pay_type_sq', 'media_pay_type', 'needpay', 'need_pay',
  ]);
  const VIP_BOOL_KEYS = new Set([
    'vip', 'isvip', 'is_vip', 'onlyvipplayable', 'only_vip_playable',
    'viprequired', 'vip_required', 'needvip', 'need_vip',
  ]);

  function kugouVIPFee(raw) {
    let explicit = 0, privilege = 0, flag = false;
    function walk(val) {
      if (isObj(val)) {
        for (const key of Object.keys(val)) {
          const child = val[key];
          const lower = key.toLowerCase();
          const norm = lower.replace(/[_-]/g, '');
          if (VIP_EXPLICIT_KEYS.has(lower) || VIP_EXPLICIT_KEYS.has(norm)) explicit = Math.max(explicit, int(child));
          if (lower === 'privilege' || lower === 'media_privilege' || lower === '320privilege' || lower === 'sqprivilege') {
            privilege = Math.max(privilege, int(child));
          }
          if (VIP_BOOL_KEYS.has(lower) || VIP_BOOL_KEYS.has(norm)) {
            if (child === true || int(child) > 0) flag = true;
            const t = str(child).toLowerCase();
            if (t === 'true' || t.includes('vip') || t.includes('会员')) flag = true;
          }
          walk(child);
        }
      } else if (Array.isArray(val)) {
        for (const item of val) walk(item);
      }
    }
    walk(raw);
    if (explicit > 0) return explicit;
    if (privilege >= 9) return 1;
    if (flag) return 1;
    return 0;
  }

  function songArtistCredits(artistText) {
    return String(artistText || '')
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((name) => ({ id: name, name: name }));
  }

  function buildSong(fields) {
    const hash = fields.hash || '';
    const albumAudioId = fields.albumAudioId || '';
    const id = hash ? hash.toLowerCase() : albumAudioId;
    if (!fields.title || !id) return null;
    const artistText = fields.artists || '';
    const artistList = songArtistCredits(artistText);
    const albumName = fields.album || '';
    const albumId = fields.albumId || '';
    const albumRefId = albumId && albumId !== '0' ? albumId : 'name:' + artistText + ':' + albumName;
    const data = {};
    if (hash) data.kugouHash = hash;
    if (albumAudioId) data.kugouAlbumAudioId = albumAudioId;
    if (fields.mixSongID) data.kugouMixSongID = fields.mixSongID;
    if (albumId) data.kugouAlbumId = albumId;
    if (fields.qualityHashes && Object.keys(fields.qualityHashes).length) data.kugouQualityHashes = fields.qualityHashes;
    if (fields.cloud) data.kugouCloud = fields.cloud;
    const out = {
      id: fields.cloud ? (fields.cloud.ownerID + ':' + fields.cloud.fileID + ':' + id) : id,
      title: fields.title,
      artists: artistList.length ? artistList : artistText,
      album: albumName ? { id: albumRefId, name: albumName } : '',
      durationMs: Math.round((fields.durationSec || 0) * 1000),
      fee: fields.fee || 0,
      data: data,
    };
    if (fields.coverUrl) out.coverUrl = fields.coverUrl;
    if (fields.cloud) out.kind = 'cloud';
    return out;
  }

  function mapTrack(raw) {
    if (!isObj(raw)) return null;
    const trans = isObj(raw.trans_param) ? raw.trans_param : (isObj(raw.transParam) ? raw.transParam : {});
    const qh = extractQualityHashes(raw, trans);
    const hash = str(firstDef(raw.hash, raw.Hash, raw.file_hash, raw.FileHash, raw.audio_hash, qh.exhigh, qh.standard, qh.lossless));
    const albumAudioId = str(firstDef(raw.album_audio_id, raw.albumAudioId, raw.audio_id, raw.audioid, raw.mixsongid, raw.songid, raw.id));
    const explicitMixID = str(firstDef(raw.MixSongID, raw.mixsongid, raw.mix_song_id));
    const inferredMixID = raw.AlbumAudioID === undefined ? str(firstDef(raw.album_audio_id, raw.albumAudioId)) : '';
    const mixSongID = explicitMixID || inferredMixID;
    let title = clean(str(firstDef(raw.songname, raw.song_name, raw.name, raw.title)));
    let artist = clean(str(firstDef(raw.singername, raw.singer_name, raw.author_name, raw.singer, raw.artist)));
    const filename = clean(str(firstDef(raw.filename, raw.FileName)));
    if (filename) {
      const parts = filename.split(' - ');
      if (parts.length >= 2) {
        if (!artist) artist = clean(parts[0]);
        if (!title || title === filename) title = clean(parts.slice(1).join(' - '));
      } else if (!title) {
        title = filename;
      }
    }
    if (!title || (!hash && !albumAudioId)) return null;
    const album = str(firstDef(raw.album_name, raw.albumname, raw.album, isObj(raw.albuminfo) ? raw.albuminfo.name : undefined));
    const coverRaw = str(firstDef(raw.pic, raw.img, raw.image, raw.cover, raw.album_sizable_cover, raw.sizable_cover, trans.union_cover))
      .replace(/\{size\}/g, '300');
    const durRaw = num(firstDef(raw.timelength, raw.time_length, raw.timelen, raw.duration, raw.interval));
    const seconds = durRaw > 1000 ? durRaw / 1000.0 : durRaw;
    const finalArtist = artist || clean(str(firstDef(raw.h5_author_name, raw.authors)));
    const albumId = str(firstDef(raw.album_id, raw.albumid, raw.AlbumID, raw.albumId));
    return buildSong({
      hash: hash,
      albumAudioId: albumAudioId,
      mixSongID: mixSongID || undefined,
      albumId: albumId,
      qualityHashes: qh,
      title: title,
      artists: finalArtist,
      album: album,
      coverUrl: validCover(coverRaw),
      durationSec: seconds,
      fee: kugouVIPFee(raw),
    });
  }

  function mapCompleteTrack(raw) {
    if (!isObj(raw)) return null;
    const n = Object.assign({}, raw);
    if (n.singername === undefined && Array.isArray(raw.authors)) {
      const names = raw.authors.map((a) => isObj(a) ? str(firstDef(a.author_name, a.name)) : '').filter(Boolean);
      if (names.length) n.singername = names.join(' / ');
    }
    n.songname = firstDef(raw.SongName, raw.OriSongName, raw.songname, raw.FileName);
    n.filename = firstDef(raw.FileName, raw.SongName, raw.filename);
    n.singername = firstDef(raw.SingerName, raw.singername, n.singername);
    n.album_name = firstDef(raw.AlbumName, raw.album_name);
    n.hash = firstDef(raw.FileHash, raw.Hash, raw.hash);
    n.album_audio_id = firstDef(raw.AlbumAudioID, raw.MixSongID, raw.album_audio_id, raw.albumAudioId);
    n.mixsongid = firstDef(raw.MixSongID, raw.mixsongid, raw.mix_song_id);
    n.audio_id = firstDef(raw.audio_id, raw.Audioid, raw.audioid, raw.encrypt_id);
    n.album_id = firstDef(raw.AlbumID, raw.album_id);
    n.duration = firstDef(raw.Duration, raw.duration, raw.timeLen, raw.timelength);
    n.album_sizable_cover = firstDef(raw.Image, raw.ImageUrl, raw.AlbumImg, raw.album_sizable_cover);
    n.pay_type = firstDef(raw.PayType, raw.Privilege, raw.pay_type);
    n.feetype = firstDef(raw.FeeType, raw.feetype);
    n.privilege = firstDef(raw.Privilege, raw.privilege);
    n.pay_type_320 = firstDef(raw.PayType320, raw.pay_type_320);
    n.pay_type_sq = firstDef(raw.PayTypeSQ, raw.pay_type_sq);
    return mapTrack(n);
  }

  function mapCloudPlaylistTrack(raw) {
    if (!isObj(raw)) return null;
    const n = Object.assign({}, raw);
    const firstText = function () {
      for (let i = 0; i < arguments.length; i++) {
        const t = clean(str(arguments[i]));
        if (t) return t;
      }
      return undefined;
    };
    n.filename = firstText(raw.filename, raw.FileName, raw.name);
    n.songname = firstText(raw.songname, raw.song_name, raw.SongName, raw.OriSongName);
    const singers = Array.isArray(raw.singerinfo) ? raw.singerinfo : (Array.isArray(raw.authors) ? raw.authors : []);
    const artistNames = singers.map((s) => isObj(s) ? firstText(s.name, s.author_name, s.singername) : '').filter(Boolean);
    n.singername = firstText(raw.singername, raw.SingerName, raw.singer_name, raw.author_name, raw.artist, artistNames.join(' / '));
    const albumInfo = isObj(raw.albuminfo) ? raw.albuminfo : {};
    n.album_name = firstText(raw.album_name, raw.AlbumName, raw.albumname, albumInfo.name, raw.album);
    return mapCompleteTrack(n);
  }

  function mapAlbumTrack(raw, albumID) {
    if (!isObj(raw) || !isObj(raw.base) || str(raw.base.album_id) !== String(albumID) || !isObj(raw.audio_info)) return null;
    const base = raw.base;
    const audio = raw.audio_info;
    const album = isObj(raw.album_info) ? raw.album_info : {};
    const flat = Object.assign({}, raw, {
      hash: firstDef(audio.hash_128, audio.hash),
      '320hash': audio.hash_320,
      sqhash: audio.hash_flac,
      hrhash: audio.hash_high,
      songname: base.audio_name,
      singername: base.author_name,
      album_audio_id: base.album_audio_id,
      album_id: albumID,
      album_name: album.album_name,
      pic: album.cover,
      duration: audio.duration,
    });
    return mapTrack(flat);
  }

  function mapAccountSong(raw) {
    if (!isObj(raw)) return null;
    const n = Object.assign({}, raw);
    if (raw.listen_count !== undefined && raw.songname === undefined) {
      const name = str(raw.name), artist = str(raw.singername);
      const prefix = artist + ' - ';
      if (artist && name.startsWith(prefix)) n.songname = name.slice(prefix.length);
    }
    if (isObj(raw.albuminfo)) {
      n.album_name = raw.albuminfo.name;
      n.album_id = raw.albuminfo.id;
    }
    const s = mapTrack(n);
    if (!s) return null;
    const rawDur = firstDef(raw.duration, raw.timelen);
    if (rawDur !== undefined) s.durationMs = Math.round(num(rawDur));
    return s;
  }

  function mapCloudSong(raw, ownerID) {
    if (!isObj(raw)) return null;
    const row = Object.assign({}, raw);
    const album = isObj(raw.album_info) ? raw.album_info : {};
    row.album_name = album.album_name;
    row.album_id = album.album_id;
    row.sizable_cover = album.sizable_cover;
    row.hash = firstDef(raw.hash, raw.hash_std);
    const origName = str(firstDef(raw.name, raw.audio_name));
    const dot = origName.lastIndexOf('.');
    const ext = dot > 0 ? origName.slice(dot + 1).toLowerCase() : '';
    row.name = AUDIO_EXTS.has(ext) ? origName.slice(0, dot) : origName;
    if (Array.isArray(raw.authors) && raw.authors.length) {
      row.singername = raw.authors.map((a) => isObj(a) ? str(a.author_name) : '').filter(Boolean).join(' / ');
    }
    const base = mapAccountSong(row);
    if (!base) return null;
    const hash = str(base.data && base.data.kugouHash);
    const cloud = {
      ownerID: String(ownerID),
      fileID: str(raw.kv_id),
      audioID: str(raw.audio_id),
      name: origName,
      byteCount: int(raw.size),
    };
    return buildSong({
      hash: hash,
      albumAudioId: str(base.data && base.data.kugouAlbumAudioId),
      albumId: str(base.data && base.data.kugouAlbumId),
      title: base.title,
      artists: Array.isArray(base.artists) ? base.artists.map((a) => a.name).join(' / ') : str(base.artists),
      album: isObj(base.album) ? base.album.name : str(base.album),
      coverUrl: base.coverUrl,
      durationSec: (base.durationMs || 0) / 1000,
      fee: 0,
      cloud: cloud,
    });
  }

  function mapPlaylist(raw, accountUserID) {
    if (!isObj(raw)) return null;
    const id = int(firstDef(raw.listid, raw.id, raw.global_collection_id, raw.specialid));
    if (id <= 0) return null;
    const name = str(firstDef(raw.name, raw.listname, raw.list_name, raw.specialname, raw.title)) || '酷狗歌单';
    const coverRaw = str(firstDef(raw.pic, raw.img, raw.cover, raw.sizable_cover, raw.list_pic)).replace(/\{size\}/g, '240');
    const count = int(firstDef(raw.count, raw.song_count, raw.total, raw.file_count, raw.songcount));
    const data = {};
    const gcid = str(firstDef(raw.global_collection_id, raw.collection_id)) || str(raw.gid);
    if (gcid) data.kugouGlobalCollectionID = gcid;
    const createUid = str(firstDef(raw.list_create_userid, raw.create_userid, raw.userid));
    if (createUid) data.kugouCreateUserID = createUid;
    const createLid = str(firstDef(raw.list_create_listid, raw.create_listid));
    if (createLid) data.kugouCreateListID = createLid;
    const createGid = str(firstDef(raw.list_create_gid, raw.create_gid));
    if (createGid) data.kugouCreateGID = createGid;
    if (raw.intro !== undefined) data.kugouIntro = str(raw.intro);
    if (typeof raw.tags === 'string') data.kugouTags = raw.tags;
    else if (Array.isArray(raw.tags)) {
      data.kugouTags = raw.tags.map((t) => isObj(t) ? str(t.tag_name) : str(t)).join(',');
    }
    if (raw.sort !== undefined) data.kugouSort = int(raw.sort);

    const out = {
      id: String(id),
      title: name,
      trackCount: count,
      data: data,
    };
    const c = rawCover(coverRaw);
    if (c) out.coverUrl = c;
    if (accountUserID) {
      out.ownerId = String(accountUserID);
      out.isSubscribed = int(raw.type) === 1;
      out.isOwned = !out.isSubscribed;
      if (out.isOwned && LIKED_NAMES.has(name)) out.isLiked = true;
    }
    return out;
  }

  function songIdentityKey(s) {
    return SOURCE + '-' + s.id;
  }
  function uniqueSongs(songs, limit) {
    const seen = new Set();
    const out = [];
    for (const s of songs) {
      if (!s || seen.has(s.id)) continue;
      seen.add(s.id);
      out.push(s);
      if (limit && out.length >= limit) break;
    }
    return out;
  }

  // Extract Kugou fields from either plugin-format or legacy-format Song/Playlist
  function songFields(song) {
    const d = isObj(song && song.data) ? song.data : {};
    const hash = str(d.kugouHash);
    const albumAudioId = str(d.kugouAlbumAudioId);
    const mixSongID = str(d.kugouMixSongID);
    const albumId = str(d.kugouAlbumId);
    const qualityHashes = isObj(d.kugouQualityHashes) ? d.kugouQualityHashes : {};
    const cloud = isObj(d.kugouCloud) ? d.kugouCloud : null;
    const artistsStr = Array.isArray(song && song.artists)
      ? song.artists.map((a) => typeof a === 'string' ? a : str(a && a.name)).filter(Boolean).join(' / ')
      : str(song && song.artists);
    return {
      hash: hash || (song && song.id && !cloud ? str(song.id) : ''),
      albumAudioId: albumAudioId,
      mixSongID: mixSongID,
      albumId: albumId,
      qualityHashes: qualityHashes,
      cloud: cloud,
      title: str(song && (song.title || song.name)),
      artists: artistsStr,
      durationSec: num(song && song.durationMs) / 1000,
    };
  }
  function playlistFields(pl) {
    const d = isObj(pl && pl.data) ? pl.data : {};
    return {
      id: int(pl && pl.id),
      title: str(pl && (pl.title || pl.name)),
      coverUrl: str(pl && pl.coverUrl),
      trackCount: int(pl && pl.trackCount),
      ownerId: str(pl && pl.ownerId),
      isOwned: !!(pl && pl.isOwned),
      isSubscribed: !!(pl && pl.isSubscribed),
      isChart: (pl && pl.type === 'chart') || d._kind === 'chart',
      globalCollectionID: str(d.kugouGlobalCollectionID),
      createUserID: str(d.kugouCreateUserID),
      createListID: str(d.kugouCreateListID),
      createGID: str(d.kugouCreateGID),
      intro: str(d.kugouIntro),
      tags: str(d.kugouTags),
      sort: int(d.kugouSort),
    };
  }

  // ---------------------------------------------------------------------------
  // Search

  async function upstreamSearchSongs(keyword, limit) {
    const pageSize = Math.min(Math.max(limit, 1), 30);
    const pageCount = Math.max(1, Math.min(40, Math.ceil(Math.max(limit, 1) / 15) + 2));
    const result = [];
    const seen = new Set();
    for (let page = 1; page <= pageCount; page++) {
      const resp = await upstreamRequest('/v2/search/song', {
        params: {
          privilegefilter: '0', area_code: '1', dopicfull: '1', iscorrection: '1',
          keyword: keyword, nocollect: '0', page: String(page), pagesize: String(pageSize),
          platform: 'AndroidFilter',
        },
        headers: { 'x-router': 'complexsearch.kugou.com' },
      });
      const rows = deepArrays(resp.json, ['lists', 'info', 'songs', 'song', 'list', 'data']);
      const batch = rows.map(mapCompleteTrack).filter(Boolean);
      if (!batch.length) break;
      const before = result.length;
      for (const s of batch) {
        if (seen.has(s.id)) continue;
        seen.add(s.id);
        result.push(s);
        if (result.length >= limit) return result.slice(0, limit);
      }
      if (result.length === before) break;
    }
    return result;
  }

  async function searchSongsCompletePage(keyword, page, pageSize) {
    ensureDevice();
    const clientTime = String(Math.floor(Date.now() / 1000));
    const signed = isSignedIn();
    const mid = currentMid();
    const params = {
      ab_tag: '1', ability: '57343', albumhide: '1', apiver: '22', appid: '1000', area_code: '1',
      clienttime: clientTime, clientver: '20549', com_user_type: '0', cursor: String(Math.max(page, 1)),
      dfid: currentDfid(), is_gpay: '0', iscorrection: '1', keyword: keyword, mid: mid,
      mode_ability: '0', nocollect: '0', osversion: '16.0', platform: 'IOSFilter', recver: '2',
      req_ai: '1', search_ability: '31', search_source: '手动输入', sec_aggre: '1',
      sec_aggre_bitmap: '22', style_type: '3', tag: 'em',
      token: signed ? currentToken() : '', userid: signed ? currentUserId() : '0',
      uuid: currentGuid() || mid,
    };
    params.signature = searchSignature(params);
    const url = 'https://gateway.kugou.com/complexsearch/v3/search/mixed?' + queryString(params);
    const json = await getJSON(url, 'IPhone-20549-Search#183534257/723988397/625045823/284854956-SearchGeneralInfoWithKeyWordV8', {
      'KG-RF': 'D4407D2505656C0FDC1621BA6FA3FEB5',
      'KG-FAKE': '359933394', 'KG-FAKE-TYPE': '29,1', 'KG-RC': '1',
      'UNI-UserAgent': 'iOS16.0-Phone-1009-0-WiFi', Accept: '*/*', 'Accept-Language': 'zh-Hans-CN;q=1',
    });
    const groups = isObj(json.data) && Array.isArray(json.data.lists) ? json.data.lists : [];
    const songGroup = groups.find((g) => {
      const t = str(g && g.type).toLowerCase();
      return t === 'song' || t === 'songs';
    });
    const rows = songGroup && Array.isArray(songGroup.lists) ? songGroup.lists : [];
    return rows.slice(0, Math.min(Math.max(pageSize, 1), 100)).map(mapCompleteTrack).filter(Boolean);
  }

  async function searchSongsComplete(keyword, limit) {
    const result = [];
    const seen = new Set();
    const pageSize = Math.min(Math.max(limit, 1), 50);
    const pages = Math.max(1, Math.min(30, Math.ceil(Math.min(Math.max(limit, 1), 300) / 15) + 2));
    for (let page = 1; page <= pages; page++) {
      const songs = await searchSongsCompletePage(keyword, page, pageSize);
      if (!songs.length) break;
      const before = result.length;
      for (const s of songs) {
        if (seen.has(s.id)) continue;
        seen.add(s.id);
        result.push(s);
        if (result.length >= limit) return result;
      }
      if (result.length === before) break;
    }
    return result;
  }

  async function searchSongs(keyword, limit) {
    const lim = limit || 30;
    try {
      const up = await upstreamSearchSongs(keyword, lim);
      if (up.length) return up;
    } catch (_) {}
    try {
      const comp = await searchSongsComplete(keyword, lim);
      if (comp.length) return comp;
    } catch (_) {}
    const url = 'https://songsearch.kugou.com/song_search_v2?' + queryString({
      keyword: keyword, page: '1', pagesize: String(Math.min(Math.max(lim, 1), 100)),
    });
    const json = await getJSON(url, BROWSER_UA);
    return deepArrays(json, ['info', 'songs', 'song', 'list', 'data']).map(mapTrack).filter(Boolean);
  }

  async function upstreamSearchArtists(keyword, limit) {
    const pageSize = Math.min(Math.max(limit, 1), 30);
    const pageCount = Math.max(1, Math.min(10, Math.ceil(Math.max(limit, 1) / pageSize)));
    const result = [];
    const seen = new Set();
    for (let page = 1; page <= pageCount; page++) {
      const resp = await upstreamRequest('/v1/search/author', {
        params: {
          albumhide: '0', iscorrection: '1', keyword: keyword, nocollect: '0',
          page: String(page), pagesize: String(pageSize), platform: 'AndroidFilter',
        },
        headers: { 'x-router': 'complexsearch.kugou.com' },
      });
      const rows = deepArrays(resp.json, ['lists', 'info', 'authors', 'artists', 'author', 'list', 'data']);
      if (!rows.length) break;
      for (const item of rows) {
        const id = str(firstDef(item.AuthorId, item.author_id, item.authorid, item.singerid, item.singer_id, item.id));
        const name = clean(str(firstDef(item.AuthorName, item.author_name, item.authorname, item.singername, item.name)));
        if (!id || !name || seen.has(id)) continue;
        seen.add(id);
        const cover = validCover(str(firstDef(item.Avatar, item.avatar, item.pic, item.imgurl, item.img_url, item.author_pic)).replace(/\{size\}/g, '400'));
        const entry = { id: id, name: name };
        if (cover) entry.coverUrl = cover;
        result.push(entry);
        if (result.length >= limit) return result;
      }
      if (rows.length < pageSize) break;
    }
    return result;
  }

  async function searchArtists(keyword, limit) {
    const lim = limit || 40;
    try {
      const up = await upstreamSearchArtists(keyword, lim);
      if (up.length) return up;
    } catch (_) {}
    const songs = await searchSongs(keyword, lim);
    const result = [];
    const seen = new Set();
    for (const s of songs) {
      const names = Array.isArray(s.artists) ? s.artists.map((a) => a.name) : str(s.artists).split('/').map((x) => x.trim());
      for (const name of names) {
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const entry = { id: name, name: name };
        if (s.coverUrl) entry.coverUrl = s.coverUrl;
        result.push(entry);
      }
    }
    return result;
  }

  async function searchAlbums(keyword, limit) {
    const songs = await searchSongs(keyword, limit || 40);
    const result = [];
    const seen = new Set();
    for (const s of songs) {
      const albumName = isObj(s.album) ? s.album.name : str(s.album);
      if (!albumName) continue;
      const artistStr = Array.isArray(s.artists) ? s.artists.map((a) => a.name).join(' / ') : str(s.artists);
      const rawAlbId = str(s.data && s.data.kugouAlbumId);
      const key = isIntegerStr(rawAlbId) ? String(parseInt(rawAlbId, 10)) : (albumName + '|' + artistStr);
      if (seen.has(key)) continue;
      seen.add(key);
      const entry = { id: key, title: albumName, artists: artistStr };
      if (s.coverUrl) entry.coverUrl = s.coverUrl;
      result.push(entry);
    }
    return result;
  }

  async function searchPlaylists(keyword, page, limit) {
    const resp = await upstreamRequest('/v1/search/special', {
      params: {
        albumhide: '0', iscorrection: '1', keyword: keyword, nocollect: '0',
        page: String(Math.max(page || 1, 1)), pagesize: String(Math.min(Math.max(limit || 30, 1), 30)),
        platform: 'AndroidFilter',
      },
      headers: { 'x-router': 'complexsearch.kugou.com' },
    });
    const seen = new Set();
    const out = [];
    for (const row of deepArrays(resp.json, ['lists', 'list', 'info'])) {
      const pl = mapPlaylist(row);
      if (!pl || seen.has(pl.id)) continue;
      seen.add(pl.id);
      delete pl.ownerId;
      out.push(pl);
    }
    return out;
  }

  async function hotWords(limit) {
    const clientTime = String(Math.floor(Date.now() / 1000));
    const params = Object.assign(upstreamBaseParams(true), { clienttime: clientTime, navid: '1', plat: '2' });
    params.signature = upstreamSignature(params, '');
    const resp = await rawRequest('/api/v3/search/hot_tab', {
      baseURL: 'https://msearch.kugou.com',
      method: 'GET',
      params: params,
      headers: upstreamHeaders({ clienttime: clientTime }, true),
    });
    const lists = isObj(resp.json.data) && Array.isArray(resp.json.data.list) ? resp.json.data.list : null;
    const keywords = lists && lists[0] && Array.isArray(lists[0].keywords) ? lists[0].keywords : null;
    if (!keywords) throw fail('invalid-response', '酷狗热搜数据格式异常');
    const seen = new Set();
    const out = [];
    for (const item of keywords) {
      const w = clean(str(item && item.keyword));
      if (w && !seen.has(w)) {
        seen.add(w);
        out.push(w);
        if (out.length >= (limit || 10)) break;
      }
    }
    return out;
  }

  async function searchSuggestions(keyword, limit) {
    const kw = str(keyword);
    if (!kw) return hotWords(limit || 10);
    const resp = await upstreamRequest('/v2/getSearchTip', {
      params: {
        keyword: kw, AlbumTipCount: '0', CorrectTipCount: '10',
        MVTipCount: '0', MusicTipCount: '10', radiotip: '1',
      },
      headers: { 'x-router': 'searchtip.kugou.com' },
      anonymous: true,
    });
    const seen = new Set(), result = [];
    function walk(val, depth) {
      if (depth >= 6) return;
      if (isObj(val)) {
        const text = clean(str(firstDef(val.HintInfo, val.hintinfo)));
        if (text) {
          if (text !== kw && !seen.has(text)) { seen.add(text); result.push(text); }
          return;
        }
        for (const k of Object.keys(val).sort()) walk(val[k], depth + 1);
      } else if (Array.isArray(val)) {
        for (const item of val) walk(item, depth + 1);
      }
    }
    walk(resp.json, 0);
    return result.slice(0, limit || 8);
  }

  // ---------------------------------------------------------------------------
  // Charts, Browse, Home & Explore

  async function officialWebTopLists(limit) {
    const html = await getString('https://www.kugou.com/yy/html/rank.html', BROWSER_UA);
    const re = /<a title="([^"]+)"[^>]*href="https:\/\/www\.kugou\.com\/yy\/rank\/home\/1-(\d+)\.html\?from=rank"[\s\S]*?background-image:url\(([^)]+)\)/g;
    const seen = new Set(), out = [];
    let m;
    while ((m = re.exec(html)) !== null) {
      const id = int(m[2]);
      if (id <= 0 || seen.has(id)) continue;
      seen.add(id);
      const cover = validCover(m[3].trim());
      const entry = { id: String(id), title: clean(htmlDecode(m[1])), type: 'chart' };
      if (cover) entry.coverUrl = cover;
      out.push(entry);
      if (out.length >= limit) break;
    }
    return out;
  }

  async function topLists(limit) {
    const lim = limit || 10;
    try {
      const resp = await upstreamRequest('/ocean/v6/rank/list', { params: { plat: '2', withsong: '1', parentid: '0' } });
      const rows = deepArrays(resp.json, ['rank', 'list', 'ranklist', 'data', 'info']);
      const seen = new Set(), out = [];
      for (const item of rows) {
        const id = int(firstDef(item.rankid, item.rank_id, item.id));
        const name = clean(str(firstDef(item.rankname, item.rank_name, item.name, item.title)));
        if (id <= 0 || !name || seen.has(id)) continue;
        seen.add(id);
        const cover = validCover(str(firstDef(item.imgurl, item.img_url, item.img_9, item.album_img_9, item.cover)).replace(/\{size\}/g, '400'));
        const entry = { id: String(id), title: name, type: 'chart' };
        if (cover) entry.coverUrl = cover;
        out.push(entry);
        if (out.length >= lim) break;
      }
      if (out.length) return out;
    } catch (_) {}
    try {
      const web = await officialWebTopLists(lim);
      if (web.length) return web;
    } catch (_) {}
    const json = await getJSON('https://m.kugou.com/rank/list?json=true', BROWSER_UA);
    const list = isObj(json.rank) && Array.isArray(json.rank.list) ? json.rank.list : null;
    if (!list) throw fail('invalid-response', '酷狗排行榜数据格式异常');
    const out = [];
    for (const item of list.slice(0, lim)) {
      const id = int(firstDef(item.rankid, item.id));
      const name = str(firstDef(item.rankname, item.name));
      if (id <= 0 || !name) continue;
      const cover = validCover(str(firstDef(item.album_img_9, item.img_9, item.imgurl)).replace(/\{size\}/g, '400'));
      const entry = { id: String(id), title: name, type: 'chart' };
      if (cover) entry.coverUrl = cover;
      out.push(entry);
    }
    return out;
  }

  async function upstreamRankSongs(rankID, limit) {
    const target = Math.max(limit || 100, 1);
    const pageSize = Math.min(Math.max(target, 1), 100);
    const pageCount = Math.max(1, Math.min(50, Math.ceil(target / 30) + 2));
    const songs = [], seen = new Set();
    for (let page = 1; page <= pageCount; page++) {
      let resp;
      try {
        resp = await upstreamRequest('/openapi/kmr/v2/rank/audio', {
          method: 'POST',
          data: {
            show_portrait_mv: 1, show_type_total: 1, filter_original_remarks: 1,
            area_code: 1, pagesize: pageSize, rank_cid: 0, type: 1, page: page, rank_id: rankID,
          },
          headers: { 'kg-tid': '369' },
        });
      } catch (e) {
        if (songs.length) break;
        throw e;
      }
      const batch = deepArrays(resp.json, ['songs', 'songlist', 'list', 'info', 'data', 'audio']).map(mapCompleteTrack).filter(Boolean);
      if (!batch.length) break;
      const before = songs.length;
      for (const s of batch) {
        if (seen.has(s.id)) continue;
        seen.add(s.id);
        songs.push(s);
        if (songs.length >= target) return songs.slice(0, target);
      }
      if (songs.length === before) break;
    }
    return songs.slice(0, target);
  }

  async function officialWebRankSongs(rankID, limit) {
    const html = await getString('https://www.kugou.com/yy/rank/home/1-' + rankID + '.html?from=rank', BROWSER_UA);
    const rows = javascriptJSON('global.features', html, '[', ']');
    if (!Array.isArray(rows)) throw fail('invalid-response', '酷狗官网排行榜歌曲格式异常');
    return rows.slice(0, limit).map(mapCompleteTrack).filter(Boolean);
  }

  async function mobileRankSongs(rankID, limit) {
    const target = Math.max(limit || 100, 1);
    const pageSize = Math.min(Math.max(target, 1), 100);
    const pageCount = Math.max(1, Math.min(50, Math.ceil(target / 20) + 2));
    const songs = [], seen = new Set();
    for (let page = 1; page <= pageCount; page++) {
      const url = 'https://m.kugou.com/rank/info?' + queryString({
        rankid: String(rankID), page: String(page), pagesize: String(pageSize), json: 'true',
      });
      let json;
      try { json = await getJSON(url, BROWSER_UA); } catch (e) { if (songs.length) break; throw e; }
      const rows = isObj(json.songs) && Array.isArray(json.songs.list) ? json.songs.list : [];
      const batch = rows.map(mapCompleteTrack).filter(Boolean);
      if (!batch.length) break;
      const before = songs.length;
      for (const s of batch) {
        if (seen.has(s.id)) continue;
        seen.add(s.id);
        songs.push(s);
        if (songs.length >= target) return songs.slice(0, target);
      }
      if (songs.length === before) break;
    }
    return songs.slice(0, target);
  }

  function rankSongContentKey(s) {
    const f = songFields(s);
    if (f.hash) return 'hash:' + f.hash.toLowerCase();
    if (f.albumAudioId) return 'audio:' + f.albumAudioId;
    return 'meta:' + f.title.toLowerCase() + '|' + f.artists.toLowerCase() + '|' + (isObj(s.album) ? s.album.name : str(s.album)).toLowerCase() + '|' + Math.trunc(f.durationSec);
  }
  function mergeRankSongs(primary, fallback, limit) {
    const out = [], seenId = new Set(), seenContent = new Set();
    for (const s of primary.concat(fallback)) {
      const key = rankSongContentKey(s);
      if (seenId.has(s.id)) continue;
      seenId.add(s.id);
      if (key && seenContent.has(key)) continue;
      if (key) seenContent.add(key);
      out.push(s);
      if (out.length >= limit) break;
    }
    return out;
  }
  function mergeRankCovers(primary, fallback) {
    const byHash = new Map(), byAudio = new Map(), byTitle = new Map();
    for (const s of fallback) {
      if (!s.coverUrl) continue;
      const f = songFields(s);
      if (f.hash) byHash.set(f.hash.toLowerCase(), s.coverUrl);
      if (f.albumAudioId) byAudio.set(f.albumAudioId, s.coverUrl);
      byTitle.set((f.title + '|' + f.artists).toLowerCase(), s.coverUrl);
    }
    return primary.map((s) => {
      if (s.coverUrl) return s;
      const f = songFields(s);
      const cover = (f.hash && byHash.get(f.hash.toLowerCase())) || (f.albumAudioId && byAudio.get(f.albumAudioId)) || byTitle.get((f.title + '|' + f.artists).toLowerCase());
      return cover ? Object.assign({}, s, { coverUrl: cover }) : s;
    });
  }

  async function rankSongs(rankID, limit) {
    const target = Math.max(limit || 100, 1);
    let merged = [];
    try { merged = await upstreamRankSongs(rankID, target); } catch (_) {}
    if (merged.length < target) {
      try {
        const web = await officialWebRankSongs(rankID, target);
        if (web.length) merged = mergeRankSongs(merged, web, target);
      } catch (_) {}
    }
    if (merged.length < target) {
      try {
        const mob = await mobileRankSongs(rankID, target);
        if (mob.length) merged = mergeRankSongs(merged, mob, target);
      } catch (_) {}
    }
    if (!merged.length) throw fail('invalid-response', '酷狗排行榜歌曲为空');
    if (merged.some((s) => !s.coverUrl)) {
      try {
        const mob = await mobileRankSongs(rankID, target);
        if (mob.length) merged = mergeRankCovers(merged, mob);
      } catch (_) {}
    }
    return merged.slice(0, target);
  }

  async function officialWebPlaylists(limit, pageUrl) {
    const html = await getString(pageUrl || 'https://www.kugou.com/yy/html/special.html', BROWSER_UA);
    const re = /<li class="s_(\d+)"[\s\S]*?<a[^>]+title="([^"]+)" href="https:\/\/www\.kugou\.com\/songlist\/(gcid_[^/]+)\/"[\s\S]*?_src="([^"]+)"/g;
    const seen = new Set(), out = [];
    let m;
    while ((m = re.exec(html)) !== null) {
      const id = int(m[1]);
      if (id <= 0 || seen.has(id)) continue;
      seen.add(id);
      const cover = validCover(m[4].replace(/\{size\}/g, '400'));
      const entry = {
        id: String(id),
        title: clean(htmlDecode(m[2])),
        trackCount: 0,
        data: { kugouGlobalCollectionID: m[3] },
      };
      if (cover) entry.coverUrl = cover;
      out.push(entry);
      if (out.length >= limit) break;
    }
    return out;
  }

  async function recommendPlaylists(limit) {
    const lim = limit || 30;
    try {
      const clientTime = Math.floor(Date.now() / 1000);
      const resp = await upstreamRequest('/v2/special_recommend', {
        method: 'POST',
        data: {
          appid: UPSTREAM_APPID, mid: currentMid(), clientver: UPSTREAM_CLIENTVER,
          platform: 'android', clienttime: clientTime, userid: int(currentUserId()),
          module_id: 1, page: 1, pagesize: Math.min(Math.max(lim, 1), 30),
          key: upstreamParamsKey(clientTime),
          special_recommend: {
            withtag: 1, withsong: 1, sort: 1, ugc: 1, is_selected: 0,
            withrecommend: 1, area_code: 1, categoryid: 0,
          },
          req_multi: 1, retrun_min: 5, return_special_falg: 1,
        },
        headers: { 'x-router': 'specialrec.service.kugou.com' },
      });
      const rows = deepArrays(resp.json, ['special_recommend', 'playlists', 'playlist', 'list', 'info', 'data']);
      const seen = new Set(), out = [];
      for (const item of rows) {
        const pl = mapPlaylist(item);
        if (!pl || seen.has(pl.id)) continue;
        seen.add(pl.id);
        out.push(pl);
        if (out.length >= lim) break;
      }
      if (out.length) return out;
    } catch (_) {}
    try {
      const web = await officialWebPlaylists(lim);
      if (web.length) return web;
    } catch (_) {}
    const json = await getJSON('https://m.kugou.com/plist/index?json=true&page=1', BROWSER_UA);
    const rows = isObj(json.plist) && isObj(json.plist.list) && Array.isArray(json.plist.list.info) ? json.plist.list.info : [];
    const out = [];
    for (const item of rows.slice(0, lim)) {
      const id = int(firstDef(item.specialid, item.id));
      const name = str(firstDef(item.specialname, item.name, item.title));
      if (id <= 0 || !name) continue;
      const cover = validCover(str(firstDef(item.imgurl, item.pic, item.cover)).replace(/\{size\}/g, '400'));
      const entry = { id: String(id), title: name, trackCount: int(firstDef(item.songcount, item.song_count)) };
      if (cover) entry.coverUrl = cover;
      out.push(entry);
    }
    return out;
  }

  async function cardSongs(cardId, limit) {
    const clientTime = Date.now();
    const fakem = '60f7ebf1f812edbac3c63a7310001701760f';
    const resp = await upstreamRequest('/singlecardrec.service/v1/single_card_recommend', {
      method: 'POST',
      params: { card_id: String(cardId), fakem: fakem, area_code: '1', platform: 'ios' },
      data: {
        appid: int(UPSTREAM_APPID) || 1005, clientver: int(UPSTREAM_CLIENTVER) || 20489,
        platform: 'android', clienttime: clientTime, userid: int(currentUserId()),
        key: upstreamParamsKey(clientTime), fakem: fakem, area_code: 1, mid: currentMid(),
        uuid: '-', client_playlist: [], u_info: 'a0c35cd40af564444b5584c2754dedec',
      },
    });
    const rows = isObj(resp.json.data) && Array.isArray(resp.json.data.song_list) ? resp.json.data.song_list : null;
    if (!rows) throw fail('invalid-response', '酷狗推荐卡片数据格式异常');
    return uniqueSongs(rows.map(mapCompleteTrack).filter(Boolean), limit || 30);
  }

  async function newSongs(limit) {
    const resp = await upstreamRequest('/musicadservice/container/v1/newsong_publish', {
      method: 'POST',
      data: { rank_id: 21608, userid: int(currentUserId()), page: 1, pagesize: Math.min(Math.max(limit || 30, 1), 30), tags: [] },
    });
    if (!Array.isArray(resp.json.data)) throw fail('invalid-response', '酷狗新歌速递数据格式异常');
    return uniqueSongs(resp.json.data.map(mapCompleteTrack).filter(Boolean), limit || 30);
  }

  async function everydayRecommend(limit) {
    ensureDevice();
    const resp = await upstreamRequest('/everyday_song_recommend', {
      method: 'POST',
      params: { platform: 'ios' },
      headers: { 'x-router': 'everydayrec.service.kugou.com' },
    });
    const rows = deepArrays(resp.json, ['songs', 'songlist', 'list', 'data', 'recommend', 'recommend_list']);
    return rows.map(mapCompleteTrack).filter(Boolean).slice(0, Math.max(limit || 30, 1));
  }

  async function personalFM(limit) {
    if (!isSignedIn()) return [];
    ensureDevice();
    const target = Math.max(limit || 12, 1);
    const songs = [], seen = new Set();
    let lastHash = null, lastSongID = null;
    const batchCount = Math.max(1, Math.min(8, Math.ceil(target / 3) + 1));
    for (let i = 0; i < batchCount; i++) {
      const clientTime = Date.now();
      const data = {
        appid: UPSTREAM_APPID, clienttime: clientTime, mid: currentMid(), action: 'play',
        recommend_source_locked: 0, song_pool_id: 0, callerid: 0, m_type: 1, platform: 'ios',
        area_code: 1, remain_songcnt: 0, clientver: UPSTREAM_CLIENTVER,
        is_overplay: lastHash === null ? 0 : 1, mode: 'normal',
        fakem: 'ca981cfc583a4c37f28d2d49000013c16a0a', key: upstreamParamsKey(clientTime),
      };
      const uid = currentUserId(), tok = currentToken(), vip = currentVipType();
      if (uid) { data.userid = int(uid); data.kguid = int(uid); }
      if (tok) data.token = tok;
      if (vip > 0) data.vip_type = vip;
      if (lastHash) data.hash = lastHash;
      if (lastSongID) data.songid = lastSongID;
      if (lastHash && lastSongID && songs.length) {
        data.playtime = Math.max(0, Math.trunc((songs[songs.length - 1].durationMs || 0) / 1000));
      }
      const resp = await upstreamRequest('/v2/personal_recommend', {
        method: 'POST', data: data, headers: { 'x-router': 'persnfm.service.kugou.com' },
      });
      const rows = deepArrays(resp.json, ['songs', 'song', 'songlist', 'list', 'data', 'recommend', 'recommend_list', 'recommend_song', 'personal_fm', 'result']);
      const batch = rows.map(mapCompleteTrack).filter(Boolean);
      if (!batch.length) break;
      for (const s of batch) {
        if (seen.has(s.id)) continue;
        seen.add(s.id);
        songs.push(s);
        if (songs.length >= target) return songs.slice(0, target);
      }
      const last = songFields(batch[batch.length - 1]);
      lastHash = last.hash || null;
      lastSongID = last.albumAudioId || null;
      if (!lastHash && !lastSongID) break;
    }
    if (!songs.length) {
      try {
        const fb = await everydayRecommend(target);
        if (fb.length) return fb.slice(0, target);
      } catch (_) {}
    }
    return songs;
  }

  function parseShanghaiDateMS(text) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2}))?$/.exec(str(text));
    if (!m) return undefined;
    const ms = Date.UTC(int(m[1]), int(m[2]) - 1, int(m[3]), int(m[4] || 0) - 8, int(m[5] || 0), int(m[6] || 0));
    return isFinite(ms) ? ms : undefined;
  }

  async function newAlbums(limit, offset) {
    if (offset > 0) return [];
    const resp = await upstreamRequest('/musicadservice/v1/mobile_newalbum_sp', {
      method: 'POST', data: { apiver: 20, page: 1, pagesize: 30, withpriv: 1 }, anonymous: true,
    });
    if (!isObj(resp.json.data)) throw fail('invalid-response', '酷狗新碟数据格式异常');
    const groups = ['chn', 'eur', 'jpn', 'kor'].map((k) => resp.json.data[k]).filter(Array.isArray);
    const maxLen = groups.reduce((acc, g) => Math.max(acc, g.length), 0);
    const result = [], seen = new Set();
    for (let idx = 0; idx < maxLen; idx++) {
      for (const group of groups) {
        if (idx >= group.length) continue;
        const item = group[idx];
        const id = str(item && item.albumid);
        const name = clean(str(item && item.albumname));
        if (int(id) <= 0 || !name || seen.has(id)) continue;
        seen.add(id);
        const cover = validCover(str(item.imgurl).replace(/\{size\}/g, '400'));
        const count = int(item.songcount);
        const dateMs = parseShanghaiDateMS(item.publishtime);
        const entry = { id: id, title: name, artists: clean(str(item.singername)) };
        if (cover) entry.coverUrl = cover;
        if (count > 0) entry.trackCount = count;
        if (dateMs !== undefined) entry.releaseDate = dateMs;
        result.push(entry);
      }
    }
    return result.slice(0, Math.max(limit || 20, 1));
  }

  async function hotSingers(limit) {
    const lim = Math.min(Math.max(limit || 30, 1), 100);
    const resp = await upstreamRequest('/ocean/v6/singer/list', {
      params: {
        musician: '0', sextype: '0', showtype: '2', type: '0',
        hotsize: String(lim), sort: '1', filtrate: '0', pagesize: '30', page: '1',
      },
      anonymous: true,
    });
    const groups = isObj(resp.json.data) && Array.isArray(resp.json.data.info) ? resp.json.data.info : null;
    const hot = groups && groups[0] && Array.isArray(groups[0].singer) ? groups[0].singer : null;
    if (!hot) throw fail('invalid-response', '酷狗歌手列表数据格式异常');
    const seen = new Set(), out = [];
    for (const item of hot) {
      const id = str(item && item.singerid);
      const name = clean(str(item && item.singername));
      if (int(id) <= 0 || !name || seen.has(id)) continue;
      seen.add(id);
      const cover = validCover(str(item.imgurl).replace(/\{size\}/g, '400'));
      const entry = { id: id, name: name };
      if (cover) entry.coverUrl = cover;
      out.push(entry);
      if (out.length >= lim) break;
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Catalog: Playlists, Albums, Artists

  function collectionTrackID(pf) {
    if (pf.createGID && pf.createGID.startsWith('collection_')) return pf.createGID;
    if (!pf.ownerId && pf.globalCollectionID && pf.globalCollectionID.startsWith('collection_')) return pf.globalCollectionID;
    return null;
  }

  async function collectionSource(pl) {
    const pf = playlistFields(pl);
    if (pf.createUserID && pf.createListID) return pl;
    let globalID = pf.globalCollectionID;
    if (!globalID || globalID.startsWith('gcid_')) {
      const html = await getString('https://www.kugou.com/yy/special/single/' + pf.id + '.html', BROWSER_UA);
      const info = javascriptJSON('specialInfo', html, '{', '}');
      globalID = isObj(info) ? str(info.global_collection_id) : '';
    }
    if (!globalID || globalID.startsWith('gcid_')) throw fail('server', '未能获取酷狗歌单收藏信息，请刷新后重试');
    const resp = await upstreamRequest('/v3/get_list_info', {
      method: 'POST',
      data: { data: [{ global_collection_id: globalID }], userid: int(currentUserId()), token: currentToken() },
      headers: { 'x-router': 'pubsongs.kugou.com' },
    });
    validatePlaylistMutation(resp.json);
    const rows = deepArrays(resp.json, ['info', 'list', 'data']);
    const raw = rows.find((r) => str(r.global_collection_id) === globalID) || rows[0];
    if (!raw) throw fail('server', '酷狗歌单收藏信息为空');
    const createUid = str(firstDef(raw.list_create_userid, raw.create_userid, raw.userid));
    const createLid = str(firstDef(raw.list_create_listid, raw.create_listid, raw.listid));
    const createGid = str(firstDef(raw.list_create_gid, raw.create_gid));
    if (!createUid || !createLid) throw fail('server', '酷狗未返回歌单创建者信息');
    const data = Object.assign({}, pl.data || {}, {
      kugouGlobalCollectionID: globalID,
      kugouCreateUserID: createUid,
      kugouCreateListID: createLid,
      kugouCreateGID: createGid,
    });
    return Object.assign({}, pl, { data: data });
  }

  function matchingCollection(sourcePl, lists, ownerID) {
    if (!ownerID) return null;
    const sf = playlistFields(sourcePl);
    return lists.find((saved) => {
      const f = playlistFields(saved);
      if (f.ownerId !== ownerID || !f.isSubscribed) return false;
      const g = sf.globalCollectionID;
      const sameGlobal = !!(g && !g.startsWith('gcid_') && (f.globalCollectionID === g || f.createGID === g));
      const sameCreator = !!(sf.createUserID && sf.createListID && f.createUserID === sf.createUserID && f.createListID === sf.createListID);
      return sameGlobal || sameCreator;
    }) || null;
  }

  async function publicPlaylistSongs(globalID) {
    const pageSize = 200, maxSongs = 10000;
    const rows = [];
    while (rows.length < maxSongs) {
      const resp = await upstreamRequest('/pubsongs/v2/get_other_list_file_nofilt', {
        params: {
          global_collection_id: globalID, begin_idx: String(rows.length), pagesize: String(pageSize),
          area_code: '1', plat: '1', type: '1', mode: '1', personal_switch: '1',
          extend_fields: 'abtags,hot_cmt,popularization',
        },
      });
      validatePlaylistMutation(resp.json);
      const data = resp.json.data;
      if (!isObj(data) || !Array.isArray(data.songs)) throw fail('invalid-response', '酷狗公开歌单歌曲格式异常');
      const total = int(data.count);
      if (!data.songs.length) {
        if (total > rows.length) throw fail('invalid-response', '酷狗歌单歌曲未完整返回，请重试');
        break;
      }
      for (const r of data.songs) rows.push(r);
      if (total > 0 ? rows.length >= total : data.songs.length < pageSize) break;
    }
    return rows.slice(0, maxSongs).map(mapCloudPlaylistTrack).filter(Boolean);
  }

  async function officialWebPlaylistSongs(listID) {
    const html = await getString('https://www.kugou.com/yy/special/single/' + listID + '.html', BROWSER_UA);
    const rows = javascriptJSON('data', html, '[', ']');
    if (!Array.isArray(rows)) throw fail('invalid-response', '酷狗官网歌单歌曲格式异常');
    return rows.map(mapCompleteTrack).filter(Boolean);
  }

  async function cloudPlaylistRows(listID) {
    if (!isSignedIn()) return [];
    const id = requireLogin();
    const pid = String(listID);
    let all = [];
    const pageSize = 200, maxSongs = 10000;
    for (let page = 1; page <= maxSongs / pageSize; page++) {
      const body = {
        listid: pid, page: page, pagesize: pageSize, area_code: 1, show_relate_goods: 0,
        allplatform: 1, show_cover: 1, type: 0, userid: int(id.uid), token: id.token,
      };
      const resp = await playlistRequest('/v4/get_list_all_file', {
        params: { listid: pid, page: String(page), pagesize: '200' }, data: body,
      });
      validatePlaylistMutation(resp.json);
      const pageTracks = deepArrays(resp.json, ['songs', 'songlist', 'list', 'info', 'files', 'data']);
      all = all.concat(pageTracks);
      if (all.length >= maxSongs || pageTracks.length < pageSize) break;
    }
    if (all.length > maxSongs) all = all.slice(0, maxSongs);
    all.sort((a, b) => int(firstDef(a.fsort, a.sort, a.position)) - int(firstDef(b.fsort, b.sort, b.position)));
    return all;
  }

  async function playlistSongs(pl) {
    const pf = playlistFields(pl);
    if (pf.isChart) return rankSongs(pf.id, 100);
    if (pf.ownerId && pf.ownerId === currentUserId()) {
      if (pf.isSubscribed) {
        const cid = collectionTrackID(pf);
        if (!cid) throw fail('server', '酷狗收藏歌单缺少原歌单编号，请刷新歌单列表');
        return publicPlaylistSongs(cid);
      }
      return (await cloudPlaylistRows(pf.id)).map(mapCloudPlaylistTrack).filter(Boolean);
    }
    try {
      const src = await collectionSource(pl);
      const cid = collectionTrackID(playlistFields(src));
      if (cid) return await publicPlaylistSongs(cid);
    } catch (_) {}
    if (pf.id >= 1000) {
      try {
        const web = await officialWebPlaylistSongs(pf.id);
        if (web.length) return web;
      } catch (_) {}
    }
    return (await cloudPlaylistRows(pf.id)).map(mapCloudPlaylistTrack).filter(Boolean);
  }

  async function albumSongs(album) {
    let albumID = isIntegerStr(album.id) ? parseInt(album.id, 10) : null;
    if (!albumID || albumID <= 0) {
      const artistName = str(album.artist || album.artists);
      const albumTitle = str(album.title || album.name);
      const candidates = await searchSongs((artistName + ' ' + albumTitle).trim(), 100);
      const ids = new Set();
      for (const c of candidates) {
        const cAlb = (isObj(c.album) ? c.album.name : str(c.album)).trim().toLowerCase();
        const cArt = (Array.isArray(c.artists) ? c.artists.map((a) => a.name).join(' / ') : str(c.artists)).trim().toLowerCase();
        if (cAlb === albumTitle.trim().toLowerCase() && cArt && cArt === artistName.trim().toLowerCase()) {
          const aid = str(c.data && c.data.kugouAlbumId);
          if (isIntegerStr(aid) && parseInt(aid, 10) > 0) ids.add(parseInt(aid, 10));
        }
      }
      if (ids.size !== 1) throw fail('not-found', '无法确定此专辑的唯一编号，请重新搜索专辑');
      albumID = Array.from(ids)[0];
    }
    const result = [], seen = new Set();
    for (let page = 1; page <= 100; page++) {
      const resp = await upstreamRequest('/v1/album_audio/lite', {
        method: 'POST',
        data: { album_id: albumID, is_buy: '', page: page, pagesize: 30 },
        headers: { 'x-router': 'openapi.kugou.com', 'kg-tid': '255' },
      });
      if (int(resp.json.status) !== 1 || !isObj(resp.json.data) || !Array.isArray(resp.json.data.songs)) {
        throw fail('invalid-response', '专辑曲目加载失败');
      }
      const rows = resp.json.data.songs;
      let added = 0;
      for (const row of rows) {
        const s = mapAlbumTrack(row, String(albumID));
        if (!s || seen.has(s.id)) continue;
        seen.add(s.id);
        result.push(s);
        added++;
      }
      const total = int(resp.json.data.total);
      if (rows.length < 30 || (total > 0 && result.length >= total)) return result;
      if (added === 0) throw fail('invalid-response', '专辑分页没有返回新的曲目');
    }
    throw fail('invalid-response', '专辑曲目超出分页范围');
  }

  async function artistSongs(authorID, page, limit) {
    const target = Math.min(Math.max(limit || 100, 1), 100);
    const pg = Math.max(page || 1, 1);
    const songs = [], seen = new Set();
    const push = (list) => {
      for (const s of list) {
        if (!s || seen.has(s.id)) continue;
        seen.add(s.id);
        songs.push(s);
      }
    };
    try {
      const resp = await upstreamRequest('/openapi/kmr/v2/audio_group/author', {
        params: {
          author_id: String(authorID), area_code: 'all', sort: '1', page: String(pg), pagesize: String(target),
          replace_api_version: '1', mvdata_need: '1', show_audio_honor: '1', show_audio_tag: '1', replace_need: '1',
        },
        headers: { 'kg-tid': '36' },
      });
      push(deepArrays(resp.json, ['songs', 'songlist', 'list', 'info', 'audio', 'data']).map(mapCompleteTrack).filter(Boolean));
    } catch (_) {}
    if (songs.length < target) {
      try {
        const url = 'https://mobilecdn.kugou.com/api/v3/singer/song?' + queryString({
          format: 'json', singerid: String(authorID), page: String(pg), pagesize: String(target),
          sorttype: '2', sort: '1', with_res_tag: '1', identity: '3', plat: '0', area_code: '1', version: '9108',
        });
        const json = await getJSON(url, BROWSER_UA);
        push(deepArrays(json, ['info', 'songs', 'songlist', 'list', 'data']).map(mapCompleteTrack).filter(Boolean));
      } catch (_) {}
    }
    if (songs.length < target) {
      try {
        const clientTime = Math.floor(Date.now() / 1000);
        const bodyObj = {
          appid: UPSTREAM_APPID, clientver: UPSTREAM_CLIENTVER, mid: currentMid(),
          clienttime: clientTime, key: upstreamParamsKey(clientTime), author_id: String(authorID),
          pagesize: target, page: pg, sort: 1, area_code: 'all',
        };
        if (currentUserId()) { bodyObj.userid = int(currentUserId()); bodyObj.kguid = int(currentUserId()); }
        if (currentToken()) bodyObj.token = currentToken();
        const bodyStr = JSON.stringify(bodyObj);
        const params = Object.assign(upstreamBaseParams(false), { clienttime: String(clientTime) });
        params.signature = upstreamSignature(params, bodyStr);
        const resp = await rawRequest('/kmr/v1/audio_group/author', {
          baseURL: 'https://openapi.kugou.com',
          method: 'POST',
          params: params,
          body: bodyStr,
          headers: upstreamHeaders({
            'x-router': 'openapi.kugou.com', 'kg-tid': '220',
            clienttime: String(clientTime), 'Content-Type': 'application/json',
          }, false),
        });
        push(deepArrays(resp.json, ['songs', 'songlist', 'list', 'info', 'audio', 'data']).map(mapCompleteTrack).filter(Boolean));
      } catch (_) {}
    }
    return songs.slice(0, target);
  }

  // ---------------------------------------------------------------------------
  // Playback, Quality Probing & Error Classification

  function playbackErrorFrom(json, signedIn) {
    const data = isObj(json.data) ? json.data : json;
    const pickNum = (keys) => {
      for (const src of [json, data]) {
        for (const k of keys) {
          if (src[k] !== undefined && src[k] !== null && str(src[k]) !== '') return int(src[k]);
        }
      }
      return 0;
    };
    const code = pickNum(['error_code', 'errcode']);
    if (code === 20018) return { kind: signedIn ? 'loginExpired' : 'needsLogin', permission: !signedIn, code: 'auth-required', message: signedIn ? '登录已失效，请重新登录' : '需要登录会员账号' };
    if (code === 20028) return { kind: 'verification', permission: false, code: 'verification-required', message: '账号触发了平台安全验证，请稍后再试' };
    const gatesRaw = Array.isArray(data.fail_process) ? data.fail_process : (Array.isArray(json.fail_process) ? json.fail_process : []);
    const gates = gatesRaw.map((g) => str(g).toLowerCase());
    if (gates.some((g) => g.includes('vip') || g.includes('pkg'))) {
      return { kind: signedIn ? 'needsMembership' : 'needsLogin', permission: true, code: signedIn ? 'membership-required' : 'auth-required', message: signedIn ? '当前账号没有播放权限，需要会员' : '需要登录会员账号' };
    }
    if (gates.some((g) => g.includes('buy'))) {
      return { kind: 'needsPurchase', permission: true, code: 'membership-required', message: '需要购买单曲或专辑' };
    }
    const status = pickNum(['status']);
    if (status === 2) return { kind: signedIn ? 'needsMembership' : 'needsLogin', permission: true, code: signedIn ? 'membership-required' : 'auth-required', message: signedIn ? '当前账号没有播放权限，需要会员' : '需要登录会员账号' };
    if (status === 3) return { kind: 'noRights', permission: true, code: 'region-blocked', message: '暂无版权' };
    return { kind: 'refused', permission: false, code: 'no-stream', message: code === 0 ? '没有返回播放地址' : '播放请求被拒绝（' + code + '）' };
  }

  function hasAliasedQualityHashes(hashes) {
    if (!isObj(hashes)) return false;
    const vals = Object.values(hashes).filter(Boolean);
    if (vals.length <= 1) return false;
    return new Set(vals.map((v) => String(v).toUpperCase())).size < vals.length;
  }

  function metadataQualities(f) {
    const hashes = f.qualityHashes || {};
    const out = [], seen = new Set();
    for (const q of ['standard', 'exhigh', 'lossless', 'hires']) {
      const h = str(hashes[q] || (q === 'standard' ? f.hash : '')).toUpperCase();
      if (h && !seen.has(h)) { seen.add(h); out.push(q); }
    }
    return out;
  }

  function qualityHashCandidates(primary, qualityHashes, requested) {
    const q = requested || 'hires';
    let order;
    if (q === 'hires' || q === 'sky' || q === 'jymaster') order = ['hires', 'lossless', 'exhigh', 'standard'];
    else if (q === 'lossless') order = ['lossless', 'exhigh', 'standard'];
    else if (q === 'exhigh' || q === 'higher') order = ['exhigh', 'standard'];
    else order = ['standard'];
    const seen = new Set(), out = [];
    const add = (v) => {
      const h = str(v).toUpperCase();
      if (h && !seen.has(h)) { seen.add(h); out.push(h); }
    };
    for (const k of order) add(qualityHashes && qualityHashes[k]);
    add(primary);
    for (const k of ['hires', 'lossless', 'exhigh', 'standard']) add(qualityHashes && qualityHashes[k]);
    return out;
  }

  function playbackParameters(hash, albumAudioId, albumId, quality, creds, timestamp, clientAppID) {
    const userID = currentUserId(creds);
    const token = currentToken(creds);
    const mid = currentMid(creds);
    const fileHash = String(hash).toLowerCase();
    const concept = clientAppID ? clientAppID === '3116' : !!(userID && token);
    const playbackAppID = concept ? '3116' : '1005';
    const keySalt = concept ? '185672dd44712f60bb1736df5a377e82' : '57ae12eb6890223e355ccfcb74edf70d';
    let wireQuality = '128';
    if (quality === 'higher' || quality === 'exhigh') wireQuality = '320';
    else if (quality === 'lossless') wireQuality = 'flac';
    else if (quality === 'hires') wireQuality = 'high';
    else if (quality === 'sky') wireQuality = 'viper_atmos';
    else if (quality === 'jymaster') wireQuality = 'viper_clear';

    const params = {
      mid: mid, dfid: currentDfid(creds), uuid: '-', clienttime: String(timestamp),
    };
    if (userID && token) { params.userid = userID; params.token = token; }
    params.appid = playbackAppID;
    params.album_id = albumId || '0';
    params.area_code = '1';
    params.hash = fileHash;
    params.ssa_flag = 'is_fromtrack';
    params.version = '11430';
    params.quality = wireQuality;
    params.IsFreePart = '0';
    params.behavior = 'play';
    params.pid = concept ? '411' : '2';
    params.pidversion = '3001';
    params.cmd = '26';
    params.page_id = concept ? '967177915' : '151369488';
    params.ppage_id = concept ? '356753938,823673182,967485191' : '463467626,350369493,788954147';
    params.cdnBackup = '1';
    params.module = '';
    params.clientver = '11430';
    params.key = coda.crypto.md5(fileHash + keySalt + playbackAppID + mid + (userID || '0'), 'hex');
    params.album_audio_id = isIntegerStr(albumAudioId) ? String(parseInt(albumAudioId, 10)) : '0';

    const salt = concept ? ANDROID_SIGN_KEY : UPSTREAM_SIGN_SALT;
    params.signature = signWithSalt(salt, params, '');
    return params;
  }

  function extractPlaybackURL(json) {
    const file = isObj(json.data) ? json.data : json;
    for (const key of ['play_url', 'url', 'src', 'play_backup_url', 'backup_url']) {
      const val = file[key];
      const list = Array.isArray(val) ? val : [val];
      for (const item of list) {
        const s = str(item);
        if (/^https?:\/\/[^/?#\s]+/i.test(s)) return s;
      }
    }
    return '';
  }

  function bitrateBPS(rate) {
    if (!rate || !isFinite(rate) || rate <= 0) return null;
    return rate < 10000 ? rate * 1000 : rate;
  }
  function lossyTier(bps, fallback) {
    if (bps !== null) {
      if (bps >= 256000) return 'exhigh';
      if (bps >= 160000) return 'higher';
      return 'standard';
    }
    return fallback || null;
  }
  function losslessTier(sampleRate, bitDepth) {
    if ((sampleRate && sampleRate > 48000) || (bitDepth && bitDepth > 16)) return 'hires';
    return 'lossless';
  }
  function parseFlacHeader(bytes) {
    if (!bytes || bytes.length < 42) return null;
    if (bytes[0] !== 0x66 || bytes[1] !== 0x4c || bytes[2] !== 0x61 || bytes[3] !== 0x43) return null;
    let offset = 4;
    while (offset + 4 <= bytes.length) {
      const header = bytes[offset];
      const isLast = (header & 0x80) !== 0;
      const type = header & 0x7f;
      const len = (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3];
      offset += 4;
      if (type === 0 && len >= 18 && offset + 18 <= bytes.length) {
        const b10 = bytes[offset + 10], b11 = bytes[offset + 11], b12 = bytes[offset + 12], b13 = bytes[offset + 13];
        const sampleRate = (b10 << 12) | (b11 << 4) | (b12 >> 4);
        const channels = ((b12 >> 1) & 0x07) + 1;
        const bitDepth = (((b12 & 0x01) << 4) | (b13 >> 4)) + 1;
        return { tier: losslessTier(sampleRate, bitDepth), channels: channels, sampleRate: sampleRate, bitDepth: bitDepth };
      }
      offset += len;
      if (isLast) break;
    }
    return null;
  }

  async function remoteProbe(url) {
    try {
      const resp = await coda.net.fetch(url, {
        method: 'GET',
        headers: { Range: 'bytes=0-4095', 'User-Agent': ANDROID_UA },
        cookies: false,
        timeout: 6000,
      });
      if (resp.status !== 200 && resp.status !== 206) return null;
      const bytes = await resp.bytes();
      return parseFlacHeader(bytes);
    } catch (_) {
      return null;
    }
  }

  function playbackQualityIn(json) {
    const file = isObj(json.data) ? json.data : json;
    const format = str(firstDef(file.extName, file.extname, file.format, file.audio_format, file.type)).toLowerCase();
    const bps = bitrateBPS(num(firstDef(file.bitRate, file.bitrate, file.bit_rate)));
    const sr = num(firstDef(file.sampleRate, file.sample_rate, file.samplerate));
    const bd = int(firstDef(file.bitDepth, file.bit_depth, file.bitdepth));
    const reported = str(firstDef(file.quality, file.audio_quality)).toLowerCase();
    if (LOSSLESS_EXTS.includes(format)) return losslessTier(sr, bd);
    if (LOSSY_EXTS.includes(format) || (bps !== null && bps <= 320000)) {
      const fb = (reported === '128' || reported === 'standard') ? 'standard' : (reported === '320' || reported === 'exhigh') ? 'exhigh' : null;
      return lossyTier(bps, fb);
    }
    if (reported === '128' || reported === 'standard') return 'standard';
    if (reported === '320' || reported === 'exhigh') return 'exhigh';
    if (reported === 'flac' || reported === 'lossless' || reported === 'sq') return 'lossless';
    return null;
  }

  function extendedTier(requested, isBackup, probed, channels) {
    if (isBackup) return null;
    if (requested === 'sky') return (channels || 0) > 2 ? 'sky' : null;
    if (requested === 'jymaster') return probed === 'hires' && (channels || 2) <= 2 ? 'jymaster' : null;
    return null;
  }

  function tierRank(q) {
    const idx = TIERS.indexOf(q);
    return idx >= 0 ? idx : -1;
  }
  function isExtended(q) {
    return q === 'sky' || q === 'jymaster';
  }
  function formatTierTitle(q, bps, byteCount, durSec) {
    const name = TIER_NAMES[q] || q;
    let rate = bps;
    if (!rate && byteCount > 0 && durSec > 0) rate = (byteCount * 8) / durSec;
    if (rate && isFinite(rate) && rate > 0) return name + ' · ' + Math.round(rate / 1000) + ' kbps';
    return name;
  }

  async function upstreamSongURLOnce(hash, albumAudioId, albumId, requestedQuality) {
    ensureDevice();
    const signed = isSignedIn();
    const profiles = signed ? ['3116', '1005'] : ['1005'];
    let fallback = null, refusal = null;
    for (const profile of profiles) {
      const params = playbackParameters(hash, albumAudioId, albumId, requestedQuality, auth, Math.floor(Date.now() / 1000), profile);
      let resp;
      try {
        resp = await rawRequest('/v5/url', {
          baseURL: GATEWAY, method: 'GET', params: params,
          headers: {
            'x-router': 'trackercdn.kugou.com', 'User-Agent': ANDROID_UA,
            mid: params.mid || '-', dfid: params.dfid || '-', clienttime: params.clienttime || '',
            'kg-rc': '1', 'kg-thash': '5d816a0',
          },
        });
      } catch (e) {
        if (!refusal) refusal = e;
        continue;
      }
      const rawUrl = extractPlaybackURL(resp.json);
      if (!rawUrl) {
        if (!refusal || !refusal.kind) refusal = playbackErrorFrom(resp.json, signed);
        continue;
      }
      const file = isObj(resp.json.data) ? resp.json.data : resp.json;
      const direct = bitrateBPS(num(firstDef(file.bitRate, file.bitrate, file.bit_rate)));
      const reported = playbackQualityIn(resp.json);
      let served;
      if (isExtended(requestedQuality)) {
        const probe = await remoteProbe(rawUrl);
        served = extendedTier(requestedQuality, int(file.is_hash_backup) === 1, probe && probe.tier, probe && probe.channels) || (probe && probe.tier) || reported;
      } else if (reported === 'lossless' || reported === 'hires' || (!reported && (requestedQuality === 'lossless' || requestedQuality === 'hires'))) {
        const probe = await remoteProbe(rawUrl);
        served = (probe && probe.tier) || reported;
      } else {
        served = reported;
      }
      const size = num(firstDef(file.fileSize, file.filesize, file.file_size));
      const dur = num(firstDef(file.timeLength, file.timelength, file.time_length));
      const title = served ? formatTierTitle(served, direct, size, dur) : undefined;
      const cand = { url: rawUrl, quality: served, title: title, bitrate: direct ? Math.round(direct) : undefined, size: size > 0 ? Math.round(size) : undefined };
      if (tierRank(served) >= tierRank(requestedQuality)) return { result: cand, refusal: null };
      if (!fallback || tierRank(served) > tierRank(fallback.quality)) fallback = cand;
    }
    return { result: fallback, refusal: refusal };
  }

  async function songURLOnce(hash, albumAudioId, albumId, vipType) {
    const h = String(hash).toUpperCase();
    const uid = currentUserId() || '0';
    const mid = currentMid();
    const params = {
      cmd: '26', hash: h, behavior: 'play', appid: APPID, pid: '2', mid: mid,
      userid: uid, version: CLIENTVER, vipType: String(vipType),
      token: currentToken() || '0',
      key: coda.crypto.md5(h + PLAY_SALT + APPID + mid + uid, 'hex'),
    };
    if (albumAudioId) params.album_audio_id = albumAudioId;
    if (albumId) params.album_id = albumId;
    const resp = await coda.net.fetch('https://trackercdn.kugou.com/i/v2/?' + queryString(params), {
      method: 'GET',
      headers: { 'User-Agent': ANDROID_UA, Cookie: cookieHeader() },
      cookies: false,
      timeout: 18000,
    });
    if (resp.status !== 200) return null;
    let text = (await resp.text()).replace(/<!--KG_TAG_RES_START-->/g, '').replace(/<!--KG_TAG_RES_END-->/g, '').trim();
    let json;
    try { json = JSON.parse(text); } catch (_) { return null; }
    const url = extractPlaybackURL(json);
    if (!url) return null;
    let q = playbackQualityIn(json);
    if (q === 'lossless' || q === 'hires') {
      const probe = await remoteProbe(url);
      if (probe && probe.tier) q = probe.tier;
    }
    return { url: url, quality: q };
  }

  async function songURLWebOnce(hash, albumAudioId, albumId) {
    const params = {
      r: 'play/getdata', hash: String(hash).toUpperCase(), appid: '1014', platid: '4',
      mid: currentMid(), dfid: currentDfid(), userid: currentUserId() || '0', token: currentToken(),
    };
    if (albumId) params.album_id = albumId;
    if (albumAudioId) params.album_audio_id = albumAudioId;
    const resp = await coda.net.fetch('https://wwwapi.kugou.com/yy/index.php?' + queryString(params), {
      method: 'GET',
      headers: { 'User-Agent': BROWSER_UA, Referer: 'https://www.kugou.com/', Cookie: cookieHeader() },
      cookies: false,
      timeout: 18000,
    });
    if (resp.status !== 200) return null;
    let json;
    try { json = await resp.json(); } catch (_) { return null; }
    const url = extractPlaybackURL(json);
    if (!url) return null;
    let q = playbackQualityIn(json);
    if (q === 'lossless' || q === 'hires') {
      const probe = await remoteProbe(url);
      if (probe && probe.tier) q = probe.tier;
    }
    return { url: url, quality: q };
  }

  async function resolveSongURL(hashes, albumAudioId, albumId, quality, state) {
    const vip = currentVipType();
    const vipTypes = vip > 0 ? [vip, 0] : [0];
    let best = null;
    const consider = (cand) => {
      if (!best || tierRank(cand.quality) > tierRank(best.quality)) best = cand;
      return tierRank(cand.quality) >= tierRank(quality);
    };
    for (const hash of hashes) {
      const latest = await upstreamSongURLOnce(hash, albumAudioId, albumId, quality);
      if (latest.result && latest.result.url) {
        if (consider(latest.result)) return best;
      } else if (latest.refusal) {
        state.refusal = latest.refusal;
      }
      if (isExtended(quality)) continue;
      for (const vt of vipTypes) {
        try {
          const r = await songURLOnce(hash, albumAudioId, albumId, vt);
          if (r && r.url && consider(r)) return best;
        } catch (_) {}
      }
      try {
        const w = await songURLWebOnce(hash, albumAudioId, albumId);
        if (w && w.url && consider(w)) return best;
      } catch (_) {}
    }
    return best;
  }

  async function resolveSongURLWithFallback(hashes, albumAudioId, albumId, quality, state) {
    const reqRank = tierRank(quality);
    const cands = (isExtended(quality) ? [quality] : []).concat(
      ['hires', 'lossless', 'exhigh', 'standard'].filter((q) => tierRank(q) <= reqRank)
    );
    let best = null;
    for (const cand of cands) {
      const r = await resolveSongURL(hashes, albumAudioId, albumId, cand, state);
      if (!r) continue;
      if (!best || tierRank(r.quality) > tierRank(best.quality)) best = r;
      if (tierRank(r.quality) >= tierRank(cand)) return best;
    }
    return best;
  }

  function playbackArtistsMatch(expected, actual) {
    const names = (v) => new Set(String(v || '').split(/[/、;；]/).map((s) => s.trim().toLowerCase()).filter(Boolean));
    const exp = names(expected);
    if (!exp.size) return true;
    const act = names(actual);
    if (exp.size !== act.size) return false;
    for (const n of exp) if (!act.has(n)) return false;
    return true;
  }

  async function completePlaybackMetadata(song) {
    const f = songFields(song);
    const kw = [f.title, f.artists].filter(Boolean).join(' ');
    if (!kw) return null;
    const cands = await searchSongs(kw, 8);
    return cands.find((c) => {
      const cf = songFields(c);
      if (f.albumAudioId && cf.albumAudioId && f.albumAudioId === cf.albumAudioId) return true;
      return cf.title === f.title && playbackArtistsMatch(f.artists, cf.artists) && (f.durationSec <= 0 || Math.abs(cf.durationSec - f.durationSec) < 12);
    }) || null;
  }

  async function resolvePlayback(song, quality) {
    const f = songFields(song);
    if (f.cloud) {
      const id = requireLogin();
      if (f.cloud.ownerID !== id.uid || !f.hash) throw fail('not-found', '云盘歌曲缺少标识');
      const lower = f.hash.toLowerCase();
      const json = await libraryRequest('/bsstrackercdngz/v2/query_musicclound_url', {
        method: 'GET',
        params: {
          hash: lower, ssa_flag: 'is_fromtrack', version: '20102', ssl: '1', pid: '20026',
          album_audio_id: f.albumAudioId || '0', audio_id: str(f.cloud.audioID), kv_id: '2',
          key: coda.crypto.md5('musicclound' + lower + '20026ebd1ac3134c880bda6a2194537843caa0162e2e7', 'hex'),
          bucket: 'musicclound', name: str(f.cloud.name), with_res_tag: '0',
        },
      });
      const address = str(firstDef(json.data.url, json.data.backup_url));
      if (!/^https?:\/\/[^/?#\s]+/i.test(address)) throw fail('no-stream', '云盘歌曲暂无播放地址');
      return { result: { url: address }, refusal: null };
    }

    const reqQ = quality || 'hires';
    let primary = f.hash, qh = f.qualityHashes, albumAudioId = f.albumAudioId, albumId = f.albumId;
    if (!qualityHashCandidates(primary, qh, reqQ).length || (reqQ !== 'standard' && !isExtended(reqQ) && (hasAliasedQualityHashes(qh) || !qh[reqQ]))) {
      try {
        const comp = await completePlaybackMetadata(song);
        if (comp) {
          const cf = songFields(comp);
          primary = cf.hash || primary;
          qh = Object.keys(cf.qualityHashes).length ? cf.qualityHashes : qh;
          albumAudioId = cf.albumAudioId || albumAudioId;
          albumId = cf.albumId || albumId;
        }
      } catch (_) {}
    }
    const hashes = qualityHashCandidates(primary, qh, reqQ);
    if (!hashes.length) return { result: null, refusal: { code: 'not-found', message: '歌曲缺少文件标识，请重新搜索后播放', permission: false } };
    const state = { refusal: null };
    let r = await resolveSongURLWithFallback(hashes, albumAudioId, albumId, reqQ, state);
    if (r) return { result: r, refusal: null };
    try {
      const comp = await completePlaybackMetadata(song);
      if (comp) {
        const cf = songFields(comp);
        const refreshed = qualityHashCandidates(cf.hash, cf.qualityHashes, reqQ);
        if (refreshed.join(',') !== hashes.join(',') || cf.albumAudioId !== albumAudioId) {
          r = await resolveSongURLWithFallback(refreshed, cf.albumAudioId, cf.albumId, reqQ, state);
          if (r) return { result: r, refusal: null };
        }
      }
    } catch (_) {}
    return { result: null, refusal: state.refusal };
  }

  // ---------------------------------------------------------------------------
  // Lyrics & Comments

  async function fetchLyricByHash(hash, durationSec, albumAudioId, keyword) {
    if (!hash && !keyword && !albumAudioId) return null;
    const durationMS = String(Math.round((durationSec || 0) * 1000));
    const queries = [
      {
        path: '/search',
        ua: BROWSER_UA,
        client: 'pc',
        params: hash
          ? { ver: '1', man: 'yes', client: 'pc', hash: String(hash).toUpperCase(), duration: durationMS }
          : { ver: '1', man: 'yes', client: 'pc', keyword: keyword || '', duration: durationMS },
      },
      {
        path: '/v1/search',
        ua: ANDROID_UA,
        client: 'android',
        params: {
          ver: '1', man: 'no', client: 'android', appid: UPSTREAM_APPID, clientver: UPSTREAM_CLIENTVER,
          hash: String(hash || '').toUpperCase(), album_audio_id: albumAudioId || '0',
          keyword: keyword || '', duration: durationMS, lrctxt: '1',
        },
      },
    ];
    for (const q of queries) {
      const url = 'https://lyrics.kugou.com' + q.path + '?' + queryString(q.params);
      let json;
      try { json = await getJSON(url, q.ua); } catch (_) { continue; }
      const cands = Array.isArray(json.candidates) ? json.candidates : (isObj(json.data) && Array.isArray(json.data.candidates) ? json.data.candidates : []);
      for (const c of cands.slice(0, 5)) {
        if (!c || c.id === undefined || c.accesskey === undefined) continue;
        // Kugou flags instrumentals on the candidate; their lyric files are often unrelated prose.
        if (c.language === '纯音乐') return { instrumental: true };
        try {
          const krcURL = 'https://lyrics.kugou.com/download?' + queryString({
            ver: '1', client: 'pc', id: String(c.id), accesskey: String(c.accesskey), fmt: 'krc', charset: 'utf8',
          });
          const res = await getJSON(krcURL, BROWSER_UA);
          if (typeof res.content === 'string' && res.content) {
            const plain = coda.decrypt.lyrics('krc', res.content);
            if (typeof plain === 'string' && /\[\d+,\d+\]/.test(plain)) {
              return { main: { format: 'krc', encrypted: false, text: plain } };
            }
          }
        } catch (_) {}
        try {
          const lrcURL = 'https://lyrics.kugou.com/download?' + queryString({
            ver: '1', client: q.client, id: String(c.id), accesskey: String(c.accesskey), fmt: 'lrc', charset: 'utf8',
          });
          const res = await getJSON(lrcURL, q.ua);
          if (typeof res.content !== 'string' || !res.content) continue;
          const decoded = coda.codec.utf8.decode(coda.codec.base64.decode(res.content));
          if (decoded.trim()) return { lrc: decoded };
        } catch (_) {}
      }
    }
    return null;
  }

  async function getLyrics(song) {
    const f = songFields(song);
    const hashes = qualityHashCandidates(f.hash, f.qualityHashes, 'standard');
    for (const h of hashes) {
      const result = await fetchLyricByHash(h, f.durationSec, f.albumAudioId, '');
      if (result) return result;
    }
    const result = await fetchLyricByHash('', f.durationSec, f.albumAudioId, (f.title + ' ' + f.artists).trim());
    return result || { lrc: '' };
  }

  async function commentAudioID(hash) {
    if (!hash) return '';
    const url = 'https://wwwapi.kugou.com/yy/index.php?' + queryString({
      r: 'play/getdata', hash: hash.toUpperCase(), appid: '1014', platid: '4',
    });
    const json = await getJSON(url, BROWSER_UA);
    return deepString(json, ['album_audio_id', 'audio_id', 'mixsongid', 'songid', 'id']);
  }

  async function legacyCommentJSON(childrenID, page, limit) {
    const url = 'http://m.comment.service.kugou.com/index.php?' + queryString({
      r: 'commentsv2/getCommentWithLike', childrenid: childrenID,
      code: 'fc4be23b4e972707f36b8a828a93ba8a', extdata: '0',
      p: String(Math.max(page, 1)), pagesize: String(Math.min(Math.max(limit, 1), 30)),
    });
    return getJSON(url, BROWSER_UA);
  }

  function parseComments(json) {
    const rows = deepArrays(json, ['commentlist', 'comments', 'list', 'comment', 'hot_comment', 'hot_comments']);
    const seen = new Set(), comments = [];
    for (const raw of rows) {
      const rawID = str(firstDef(raw.commentid, raw.comment_id, raw.id, raw.cid));
      const content = clean(str(firstDef(raw.content, raw.comment_content, raw.commentContent, raw.text)));
      if (!content) continue;
      const key = rawID || content;
      if (seen.has(key)) continue;
      seen.add(key);
      const nick = clean(str(firstDef(raw.nick, raw.nickname, raw.username, raw.user_name, raw.author))) || '酷狗用户';
      const avatar = str(firstDef(raw.avatarurl, raw.avatar_url, raw.avatar, raw.user_pic, raw.headurl));
      const ts = num(firstDef(raw.addtime, raw.add_time, raw.time, raw.timestamp, raw.created_at));
      const ms = ts > 10000000000 ? ts : ts * 1000;
      const user = { nickname: nick };
      if (avatar) user.avatarUrl = avatar;
      comments.push({
        id: key,
        content: content,
        time: ms > 0 ? ms : Date.now(),
        likedCount: int(firstDef(raw.praisenum, raw.like_count, raw.liked_count, raw.likes)),
        user: user,
      });
    }
    const total = deepInt(json, ['total', 'commenttotal', 'comment_total', 'count']);
    return { comments: comments, total: total };
  }

  async function getComments(song, sort, offset, limit) {
    const f = songFields(song);
    let commentID = f.albumAudioId;
    if (!commentID || !isIntegerStr(commentID)) {
      commentID = (await commentAudioID(f.hash).catch(() => '')) || commentID;
    }
    if (!commentID) throw fail('not-found', '酷狗评论缺少歌曲 ID');
    const page = Math.floor(offset / Math.max(1, limit)) + 1;
    const params = {
      mixsongid: commentID, need_show_image: '1', p: String(Math.max(page, 1)),
      pagesize: String(Math.min(Math.max(limit, 1), 30)), show_classify: '1',
      show_hotword_list: '1', extdata: '0', code: 'fc4be23b4e972707f36b8a828a93ba8a',
    };
    let json;
    try {
      json = (await gatewayRequest('/mcomment/v1/cmtlist', { method: 'POST', params: params, headers: { 'x-router': 'mcomment.service.kugou.com' } })).json;
    } catch (_) {
      try {
        json = (await gatewayRequest('/mcomment/v1/cmtlist', { method: 'GET', params: params, headers: { 'x-router': 'mcomment.service.kugou.com' } })).json;
      } catch (_) {
        try {
          json = (await gatewayRequest('/m.comment.service/v1/cmtlist', { method: 'GET', params: params, headers: { 'x-router': 'm.comment.service.kugou.com' } })).json;
        } catch (_) {
          json = await legacyCommentJSON(commentID, page, limit);
        }
      }
    }
    let parsed = parseComments(json);
    if (!parsed.comments.length) {
      try {
        const leg = await legacyCommentJSON(commentID, page, limit);
        parsed = parseComments(leg);
      } catch (_) {}
    }
    return {
      comments: parsed.comments,
      hotComments: parsed.comments,
      total: parsed.total,
      hasMore: parsed.comments.length > 0 && offset + parsed.comments.length < parsed.total,
    };
  }

  // ---------------------------------------------------------------------------
  // Library, Stats, Cloud & Writes

  async function userPlaylists() {
    if (!isSignedIn()) return [];
    const uid = currentUserId(), tok = currentToken();
    const resp = await gatewayRequest('/v7/get_all_list', {
      method: 'POST',
      params: { total_ver: '979', type: '2', page: '1', pagesize: '200', userid: uid, token: tok },
      data: { total_ver: 979, type: 2, page: 1, pagesize: 200, userid: int(uid), token: tok },
      headers: { 'x-router': 'cloudlist.service.kugou.com' },
    });
    const code = deepInt(resp.json, ['error_code', 'errcode', 'code']);
    const status = deepInt(resp.json, ['status']);
    if ((code !== 0 && code !== 200) || status === 0) throw fail('auth-required', '酷狗歌单读取失败，请检查登录凭证后重试');
    const rows = deepArrays(resp.json, ['lists', 'list', 'info', 'data', 'listinfo', 'collection_list', 'playlist']);
    const seen = new Set(), out = [];
    for (const item of rows) {
      const pl = mapPlaylist(item, uid);
      if (!pl || seen.has(pl.id)) continue;
      seen.add(pl.id);
      out.push(pl);
    }
    cachedUserPlaylists = out;
    const liked = out.find((p) => p.isOwned && p.isLiked);
    if (liked) cachedLikedListId = int(liked.id);
    return out;
  }

  async function likedListID() {
    if (cachedLikedListId) return cachedLikedListId;
    const lists = await userPlaylists();
    const liked = lists.find((p) => p.isOwned && p.isLiked);
    if (!liked) throw fail('not-found', '未找到酷狗「我喜欢」歌单，请刷新音乐库后重试');
    return int(liked.id);
  }

  function playlistSongResource(song) {
    const f = songFields(song);
    if (!f.hash) throw fail('not-found', '歌曲缺少 hash');
    return {
      number: 1,
      name: f.artists ? (f.artists + ' - ' + f.title) : f.title,
      hash: f.hash, size: 0, sort: 0, timelen: 0, bitrate: 0,
      album_id: int(f.albumId), mixsongid: int(f.albumAudioId),
    };
  }

  async function addSongs(listID, songs) {
    await preparePlaylistDevice();
    if (!songs.length) return;
    const id = requireLogin();
    const resources = songs.map(playlistSongResource);
    const resp = await playlistRequest('/v6/add_song', {
      params: { last_time: String(Math.floor(Date.now() / 1000)), last_area: 'gztx' },
      data: {
        userid: int(id.uid), token: id.token, listid: listID,
        list_ver: 0, type: 0, slow_upload: 1, scene: 'false;null', data: resources,
      },
    });
    validatePlaylistMutation(resp.json);
  }

  async function deleteSongs(listID, songs) {
    await preparePlaylistDevice();
    if (!songs.length) return;
    const rows = await cloudPlaylistRows(listID);
    const fileIDs = songs.map((song) => {
      const f = songFields(song);
      const hash = f.hash.toLowerCase();
      const mixIDs = new Set([f.mixSongID, f.albumAudioId].filter((v) => v && v !== '0'));
      const row = rows.find((r) => {
        const rowMix = [r.mixsongid, r.album_audio_id, r.MixSongID].map(str).filter((v) => v && v !== '0');
        if (rowMix.some((m) => mixIDs.has(m))) return true;
        const rowHash = str(firstDef(r.hash, r.FileHash, r.Hash)).toLowerCase();
        return !!(hash && rowHash === hash);
      });
      const fid = int(firstDef(row && row.fileid, row && row.file_id, row && row.FileId));
      if (fid <= 0) throw fail('not-found', '未在歌单中找到这首歌，请刷新后重试');
      return fid;
    });
    const id = requireLogin();
    const resp = await playlistRequest('/v4/delete_songs', {
      params: {},
      data: {
        listid: listID, userid: int(id.uid), token: id.token, type: 0, list_ver: 0,
        data: fileIDs.map((fid) => ({ fileid: fid })),
      },
    });
    validatePlaylistMutation(resp.json);
  }

  async function createPlaylist(name, isPrivate, sourcePl) {
    await preparePlaylistDevice();
    const id = requireLogin();
    const sf = sourcePl ? playlistFields(sourcePl) : null;
    const body = {
      userid: int(id.uid), token: id.token, total_ver: 0,
      name: name, type: sf ? 1 : 0, source: 1,
      is_pri: sf ? 0 : (isPrivate ? 1 : 0), from_shupinmv: 0,
      list_create_userid: (sf && sf.createUserID) || id.uid,
      list_create_listid: (sf && sf.createListID) || '0',
      list_create_gid: (sf && sf.createGID) || '',
    };
    const resp = await playlistRequest('/v5/add_list', {
      params: { last_time: String(Math.floor(Date.now() / 1000)), last_area: 'gztx' },
      data: body,
    });
    validatePlaylistMutation(resp.json);
    const data = isObj(resp.json.data) ? resp.json.data : resp.json;
    const info = isObj(data.info) ? data.info : (Array.isArray(data.info) && isObj(data.info[0]) ? data.info[0] : data);
    const newId = int(firstDef(info.listid, info.id));
    if (newId <= 0) throw fail('server', '酷狗未返回新歌单编号，请刷新歌单列表');
    const out = {
      id: String(newId),
      title: name,
      trackCount: sf ? sf.trackCount : 0,
      ownerId: id.uid,
      isOwned: !sf,
      isSubscribed: !!sf,
      data: {
        kugouCreateUserID: (sf && sf.createUserID) || id.uid,
        kugouCreateListID: (sf && sf.createListID) || String(newId),
      },
    };
    if (sf && sf.coverUrl) out.coverUrl = sf.coverUrl;
    if (sf && sf.globalCollectionID) out.data.kugouGlobalCollectionID = sf.globalCollectionID;
    if (sf && sf.createGID) out.data.kugouCreateGID = sf.createGID;
    return out;
  }

  async function unsubscribePlaylist(listID) {
    const json = await encryptedCloudRequest('/v2/delete_list', { listid: listID, total_ver: 0, type: 1 });
    validatePlaylistMutation(json);
  }

  async function renamePlaylist(pl, name) {
    const trimmed = str(name);
    if (!trimmed || trimmed.length > 50) throw fail('invalid-argument', '歌单名称需为 1–50 个字');
    const pf = playlistFields(pl);
    const json = await encryptedCloudRequest('/v1/modify_list', {
      total_ver: 0, listid: pf.id, type: 0, sort: pf.sort || 0,
      tags: pf.tags || '', intro: pf.intro || '', name: trimmed,
    });
    validatePlaylistMutation(json);
    return trimmed;
  }

  async function followedSingers() {
    const id = requireLogin();
    const clientTime = Math.floor(Date.now() / 1000);
    const encrypted = rsaEncryptRawRightZeroPadded(sortedJSON({ clienttime: clientTime, token: id.token }));
    const json = await libraryRequest('/v4/follow_list', {
      params: { plat: '1', clienttime: String(clientTime) },
      data: {
        merge: 2, need_iden_type: 1, ext_params: 'k_pic,jumptype,singerid,score',
        userid: id.uid, type: 0, id_type: 0, p: encrypted,
      },
      requiresData: false,
      headers: { 'x-router': 'relationuser.kugou.com' },
    });
    const seen = new Set(), out = [];
    for (const row of deepArrays(json, ['lists', 'list', 'info'])) {
      const sid = str(firstDef(row.singerid, row.singer_id, row.userid));
      const name = clean(str(firstDef(row.nickname, row.singername, row.name)));
      if (!sid || sid === '0' || !name || seen.has(sid)) continue;
      seen.add(sid);
      const cover = validCover(str(firstDef(row.k_pic, row.pic, row.avatar)).replace(/\{size\}/g, '240'));
      const entry = { id: sid, name: name };
      if (cover) entry.coverUrl = cover;
      out.push(entry);
    }
    return out;
  }

  async function followArtist(artist, follow) {
    const id = requireLogin();
    let singerID = isIntegerStr(artist.id) ? parseInt(artist.id, 10) : 0;
    if (singerID <= 0) {
      const cands = await searchArtists(artist.name, 20);
      const match = cands.find((c) => c.name.toLowerCase() === str(artist.name).toLowerCase() && isIntegerStr(c.id));
      if (!match) throw fail('not-found', '未能确定酷狗歌手编号，请从搜索结果打开歌手页');
      singerID = parseInt(match.id, 10);
    }
    const env = followEnvelope({ singerid: singerID, token: id.token }, randomLower(16));
    const clientTime = Math.floor(Date.now() / 1000);
    const rsa = rsaEncryptPKCS1(coda.codec.utf8.encode(sortedJSON({ clienttime: clientTime, key: env.key })), 'hex');
    await libraryRequest('/followservice/v3/' + (follow ? 'follow_singer' : 'unfollow_singer'), {
      params: { clienttime: String(clientTime) },
      data: { plat: 0, userid: int(id.uid), singerid: singerID, source: 7, p: rsa, params: env.params },
      requiresData: false,
    });
  }

  async function recentSongPlays(limit) {
    const id = requireLogin();
    const target = Math.min(Math.max(limit || 500, 1), 500);
    const entries = [], seenSongs = new Set(), cursors = new Set();
    let cursor = null;
    for (let i = 0; i < 20; i++) {
      const body = { userid: int(id.uid), token: id.token, source_classify: 'app', to_subdivide_sr: 1 };
      if (cursor) body.bp = cursor;
      const json = await libraryRequest('/playhistory/v1/get_songs', { data: body });
      const rows = Array.isArray(json.data.songs) ? json.data.songs : null;
      if (!rows) throw fail('invalid-response', '酷狗历史记录格式无法识别');
      for (const row of rows) {
        if (!isObj(row.info)) continue;
        const info = Object.assign({}, row.info);
        if (info.mixsongid === undefined) info.mixsongid = row.mxid;
        const song = mapAccountSong(info);
        const hash = song && song.data && song.data.kugouHash ? song.data.kugouHash.toLowerCase() : '';
        if (!song || !hash || seenSongs.has(hash)) continue;
        const t = num(row.ot);
        if (t <= 0) continue;
        seenSongs.add(hash);
        entries.push({ song: song, playedAt: t > 10000000000 ? t : t * 1000 });
      }
      if (entries.length >= target || int(json.data.has_more) !== 1) break;
      const next = str(json.data.bp);
      if (!rows.length || !next || cursors.has(next)) break;
      cursors.add(next);
      cursor = next;
    }
    entries.sort((a, b) => b.playedAt - a.playedAt);
    return entries.slice(0, target);
  }

  async function listeningRanking(week) {
    const id = requireLogin();
    const ts = Math.floor(Date.now() / 1000);
    const encrypted = rsaEncryptRawRightZeroPadded(sortedJSON({ clienttime: ts, token: id.token }));
    const json = await libraryRequest('/v2/get_list', {
      baseURL: 'https://listenservice.kugou.com',
      params: { clienttime: String(ts), plat: '0' },
      data: {
        t_userid: id.uid, userid: id.uid, list_type: week ? 0 : 1,
        area_code: 1, cover: 2, p: encrypted,
      },
    });
    const rows = Array.isArray(json.data.lists) ? json.data.lists : null;
    if (!rows) throw fail('invalid-response', '酷狗听歌排行格式无法识别');
    const seen = new Set(), out = [];
    for (const row of rows) {
      const song = mapAccountSong(row);
      const hash = song && song.data && song.data.kugouHash ? song.data.kugouHash.toLowerCase() : '';
      if (!song || !hash || seen.has(hash)) continue;
      seen.add(hash);
      out.push({ song: song, playCount: Math.max(0, int(row.listen_count)) });
    }
    return out;
  }

  async function getCloudTracks() {
    const id = requireLogin();
    const items = [], seen = new Set();
    let used, maxSize;
    for (let page = 1; page <= 100; page++) {
      const decoded = await cloudServiceRequest('/v1/get_list', { page: page, pagesize: 100, getkmr: 1 }, int(id.uid));
      validateLibraryResponse(decoded, true);
      const data = decoded.data;
      if (str(data.used_size)) used = int(data.used_size);
      if (str(data.max_size)) maxSize = int(data.max_size);
      let rows;
      if (Array.isArray(data.list)) rows = data.list;
      else if (int(data.list_count) === 0) rows = [];
      else throw fail('invalid-response', '酷狗云盘列表格式无法识别');
      const prev = items.length;
      for (const row of rows) {
        const song = mapCloudSong(row, id.uid);
        const hash = song && song.data && song.data.kugouHash ? song.data.kugouHash.toLowerCase() : '';
        if (!song || !hash || seen.has(hash)) continue;
        seen.add(hash);
        const cloud = song.data.kugouCloud;
        items.push({ song: song, cloudId: cloud.fileID, fileSize: cloud.byteCount || 0 });
      }
      if (rows.length < 100 || page * 100 >= int(data.list_count)) break;
      if (items.length === prev) throw fail('invalid-response', '酷狗云盘分页未继续，请重试');
      if (page === 100) throw fail('server', '云盘歌曲过多，暂无法完整载入');
    }
    const out = { items: items, hasMore: false };
    if (used !== undefined) out.size = used;
    if (maxSize !== undefined) out.maxSize = maxSize;
    return out;
  }

  async function uploadCloudFile(handle) {
    const id = requireLogin();
    const info = await coda.files.describe(handle);
    const filename = str(info.md5).toLowerCase();
    const ext = (str(info.extension) || 'mp3').toLowerCase().replace(/^\./, '');
    const bucket = 'musicclound';

    // Optional catalog match by MD5
    let match = null;
    try {
      const ts = Math.floor(Date.now() / 1000);
      const matchResp = await rawRequest('/v2/album_audio/audio', {
        baseURL: GATEWAY, method: 'POST', params: {},
        body: JSON.stringify({
          appid: APPID, clienttime: ts, clientver: CLIENTVER,
          data: [{ hash: filename }], dfid: id.dfid,
          key: coda.crypto.md5(APPID + ANDROID_SIGN_KEY + CLIENTVER + ts, 'hex'),
          mid: id.mid, show_privilege: 0, show_author_alias: 0, show_rel_album_audio_info: 0, show_remarks: 0,
        }),
        headers: { 'User-Agent': ANDROID_UA, 'x-router': 'kmr.service.kugou.com', 'Content-Type': 'application/json' },
      });
      if (int(matchResp.json.status) === 1 && Array.isArray(matchResp.json.data) && matchResp.json.data.length) {
        const first = Array.isArray(matchResp.json.data[0]) ? matchResp.json.data[0][0] : matchResp.json.data[0];
        if (isObj(first)) {
          const ai = isObj(first.audio_info) ? first.audio_info : {};
          const aaid = int(first.album_audio_id), aid = int(firstDef(ai.audio_id, first.audio_id));
          const hs = str(firstDef(ai.hash, first.hash)).toLowerCase();
          if (aaid > 0 || aid > 0 || hs) {
            match = {
              albumAudioID: aaid, audioID: aid, hashStd: hs,
              authorName: str(first.author_name),
              audioName: str(firstDef(first.ori_audio_name, first.audio_name, first.songname)),
            };
          }
        }
      }
    } catch (_) {}

    const common = {
      userid: id.uid, token: id.token, version: CLIENTVER,
      dfid: id.dfid, mid: id.mid, uuid: id.guid || '-', appid: APPID, clientver: CLIENTVER,
    };
    const signed = (extra) => {
      const p = Object.assign({}, common, extra, { clienttime: String(Math.floor(Date.now() / 1000)) });
      p.signature = androidSignature(p, '');
      return p;
    };
    const uploadHeaders = (extra) => Object.assign({
      'User-Agent': 'Android15-1070-' + CLIENTVER + '-201-0-wifi',
      'KG-RC': '1', 'KG-Rec': '1',
      'KG-THash': coda.codec.hex.encode(coda.crypto.randomBytes(4)).slice(0, 7),
    }, extra || {});
    const stageData = (resp, stage) => {
      if (int(resp.json.status) !== 1 || !isObj(resp.json.data)) {
        throw fail('server', '酷狗云盘上传失败：' + stage + '（' + int(resp.json.error_code) + '）');
      }
      return resp.json.data;
    };

    const authResp = await rawRequest('/bsstrackercdngz/v1/upload/auth', {
      baseURL: GATEWAY, method: 'GET',
      params: signed({
        bucket: bucket, filename: filename, method: 'POST', loginType: '1',
        buVerifyCode: coda.crypto.md5(APPID + bucket + '8ae10344e9738dcb', 'hex'), extranet: '1',
      }),
      headers: uploadHeaders(),
    });
    const authorization = str(stageData(authResp, '获取上传授权').authorization);
    if (!authorization) throw fail('server', '酷狗云盘上传失败：获取上传授权');

    const initResp = await rawRequest('/v2/multipart/initiate/music', {
      baseURL: 'http://bssulbig.kugou.com', method: 'POST',
      params: signed({ bucket: bucket, filename: filename, ssl: '1', extendname: ext, authorization: authorization }),
      headers: uploadHeaders({ Authorization: authorization }),
    });
    const initData = stageData(initResp, '初始化上传');
    let storedHash = str(initData['x-bss-filename']) || filename;
    const uploadID = str(initData.upload_id);
    if (uploadID) {
      const host = str(initData.external_host);
      if (!host) throw fail('server', '酷狗云盘上传失败：缺少上传地址');
      const base = host.toLowerCase().startsWith('http') ? host : ('http://' + host);
      const chunkSize = 1048576;
      const totalSize = int(info.size);
      if (totalSize <= 0) throw fail('invalid-argument', '酷狗云盘上传失败：文件为空');
      let part = 0;
      for (let off = 0; off < totalSize; off += chunkSize) {
        part++;
        const len = Math.min(chunkSize, totalSize - off);
        const p = signed({
          bucket: bucket, authorization: authorization, filename: filename,
          partnumber: String(part), upload_id: uploadID, body_empty: '1',
        });
        const resp = await coda.net.upload(base + '/v3/multipart/upload?' + queryString(p), {
          file: handle, method: 'POST', offset: off, length: len, cookies: false,
          headers: uploadHeaders({ Authorization: authorization, 'Content-Type': 'application/octet-stream' }),
        });
        const json = await resp.json().catch(() => ({}));
        if (resp.status < 200 || resp.status >= 300 || int(json.status) !== 1) {
          throw fail('server', '酷狗云盘上传失败：第 ' + part + ' 个分片（' + int(json.error_code) + '）');
        }
      }
      const compResp = await rawRequest('/v3/multipart/complete', {
        baseURL: base, method: 'POST',
        params: signed({
          bucket: bucket, authorization: authorization, filename: filename,
          partnumber: String(part), upload_id: uploadID, md5: filename, if_id3: '1',
        }),
        headers: uploadHeaders({ Authorization: authorization }),
      });
      const completed = stageData(compResp, '完成上传');
      if (str(completed['x-bss-filename'])) storedHash = str(completed['x-bss-filename']);
    }

    const author = (match && match.authorName) || str(info.artist) || '';
    const title = (match && match.audioName) || str(info.title) || str(info.name).replace(/\.[^.]+$/, '');
    const entry = {
      name: (author ? (author + ' - ') : '') + title + '.' + ext,
      ext: ext, author_name: author, hash: storedHash,
      hash_std: (match && match.hashStd) || filename,
      audio_id: match ? match.audioID : 0, bitrate: 4,
      album_audio_id: match ? match.albumAudioID : 0,
      size: int(info.size), timelen: int(info.durationMs),
    };
    const addJson = await cloudServiceRequest('/v1/add_files', { data: [entry], list_ver: 0 }, id.uid);
    validateCloudChange(addJson, '上传');
  }

  async function deleteCloudTrack(song, cloudId) {
    const id = requireLogin();
    const f = songFields(song);
    const fid = str(cloudId || (f.cloud && f.cloud.fileID));
    if (!fid || (f.cloud && f.cloud.ownerID && f.cloud.ownerID !== id.uid)) {
      throw fail('not-found', '未找到可删除的云盘歌曲');
    }
    const row = {
      kv_id: isIntegerStr(fid) ? parseInt(fid, 10) : fid,
      album_audio_id: int(f.albumAudioId),
    };
    const json = await cloudServiceRequest('/v1/del_files', { data: [row] }, id.uid);
    validateCloudChange(json, '删除');
  }

  // ---------------------------------------------------------------------------
  // CSCC Playback Reporting + History Upload (mirrors KugouPlaybackLogClient)

  let csccCipher = null;
  let csccStartedAt = 0;

  async function csccRequest(path, query, body, kind, dev) {
    const qs = queryString(query, true);
    const headers = {};
    if (body) headers['Content-Type'] = 'application/octet-stream';
    if (path !== '/v3/qrydid') {
      headers['KG-Rec'] = '1';
      headers['User-Agent'] = 'Android' + dev.system + '-1070-' + CSCC_VERSION + '-18-0-Cscc' + kind + '-wifi';
    }
    const resp = await coda.net.fetch('http://d.kugou.com' + path + '?' + qs, {
      method: body ? 'POST' : 'GET',
      headers: headers,
      body: body || undefined,
      cookies: false,
      timeout: 15000,
    });
    if (resp.status !== 200) throw fail('network', 'CSCC HTTP ' + resp.status);
    const json = await resp.json().catch(() => ({}));
    const errCode = int(firstDef(json.errcode, json.error_code));
    const status = json.status !== undefined ? int(json.status) : null;
    const ack = status === 1 || status === 200 || firstDef(json.errcode, json.error_code) !== undefined && errCode === 0;
    if (!ack || status === 0 || errCode !== 0) throw fail('server', 'CSCC rejected ' + errCode);
    return json;
  }

  async function csccContext(uuid, mid, dev) {
    if (csccCipher && csccCipher.expires > Date.now()) return csccCipher;
    const nowSec = String(Math.floor(Date.now() / 1000));
    const bodyStr = sortedJSON({ machine: dev.model, mid: mid, uuid: uuid, wh: [dev.width, dev.height] });
    const bodyBytes = coda.codec.utf8.encode(bodyStr);
    const sign = coda.crypto.md5(coda.codec.concat('_t' + nowSec + 'appidand02pbKC7zn{4U*ydo2M1Rir', bodyBytes), 'hex');
    const devResp = await csccRequest('/v3/qrydid', { appid: 'and02', _t: nowSec, sign: sign }, bodyBytes, 'Gen', dev);
    const deviceID = isObj(devResp.data) ? str(devResp.data.deviceid) : '';
    if (!deviceID) throw fail('invalid-response', 'CSCC missing deviceid');
    const field2 = coda.crypto.uuid().replace(/-/g, '').toLowerCase();
    const text = uuid + '\t' + field2 + '\t' + Date.now() + '\t' + deviceID;
    const envelope = rsaEncryptPKCS1(coda.codec.utf8.encode(text), 'base64');
    const ts = String(Math.floor(Date.now() / 1000));
    const genSign = coda.crypto.md5('_t' + ts + 'appid3116s' + envelope + ANDROID_SIGN_KEY, 'hex');
    const reply = await csccRequest('/v2/gen', { s: envelope, appid: '3116', _t: ts, sign: genSign }, null, 'Gen', dev);
    const encBytes = coda.codec.base64.decode(str(reply.data));
    const plain = coda.crypto.aes.decrypt(encBytes, field2, { mode: 'cbc', iv: uuid.slice(0, 16), padding: true, output: 'utf8' });
    const obj = JSON.parse(plain);
    if (!obj || !str(obj.cookie) || !str(obj.serverstr)) throw fail('invalid-response', 'CSCC bad gen payload');
    csccCipher = {
      cookie: str(obj.cookie), clienttime: str(obj.clienttime), serverstr: str(obj.serverstr),
      field2: field2, expires: Date.now() + 30 * 60 * 1000,
    };
    return csccCipher;
  }

  async function reportPlayback(event) {
    if (!isSignedIn()) return;
    ensureDevice();
    const f = songFields(event.song);
    const songID = f.mixSongID || f.albumAudioId;
    if (!isIntegerStr(songID) || int(songID) <= 0) return;
    const uuid = currentGuid().replace(/-/g, '');
    const mid = currentMid();
    const uid = currentUserId();
    if (uuid.length !== 32 || !mid || int(uid) <= 0) return;
    const dev = { model: coda.device.platform === 'macos' ? 'Mac' : 'iPhone', system: '15', width: 1080, height: 2400 };
    const isStart = event.type === 'start';
    if (isStart) csccStartedAt = Date.now();
    const durationMS = isStart ? 0 : Math.max(0, Math.round((event.position || 0) * 1000));
    try {
      const ctx = await csccContext(uuid, mid, dev);
      const nowMs = Date.now();
      const nowSec = Math.floor(nowMs / 1000);
      const nonce = coda.crypto.uuid();
      const fields = isStart
        ? ['type_id=20431', 'action=play', 'spt=0', 'sty=手动', 'mixsongid=' + songID, 'source=46', 'ivar1=1', 'fo=Coda']
        : ['type_id=4', 'action=play', 'duration=' + durationMS, 'svar3=0', 'svar2=0', 'fo=Coda', 'sty=手动',
           'state=' + (event.completed ? '完整播放' : '中断播放'), 'mixsongid=' + songID, 'source=46',
           'ivar3=0', 'type=1', 'fs=1.0', 'ivar1=1'];
      fields.push(
        'mid=' + mid, 'uuid=' + uuid, 'ss1=1', 'ss2=1', 'sys=' + dev.system, 'mod=' + dev.model,
        'channelid=18', 'ip=0.0.0.0', 'net=1', 'ver=' + CSCC_VERSION, 'gitversion=7aa8a76',
        'time=' + nowMs, 'userid=' + uid, 'ss3=' + coda.crypto.md5(nonce, 'hex')
      );
      const eventBytes = coda.codec.utf8.encode(fields.join('&'));
      const line1 = ['4', '1', uuid, '0', '3116', CSCC_VERSION, '18', dev.system, dev.model, uuid, mid, '0', '0'.repeat(36)].join('\t');
      const line2 = [String(eventBytes.length), '10048', '0', String(nowSec), '1', uid, '0', '0'].join('\t');
      const plain = coda.codec.concat(coda.codec.utf8.encode(line1 + '\r\n' + line2 + '\r\n'), coda.codec.zlib.deflate(eventBytes, 'zlib'));
      const aesKey = coda.crypto.md5(uuid + ctx.clienttime + ctx.field2 + ctx.serverstr, 'hex');
      const encrypted = coda.crypto.aes.encrypt(coda.codec.zlib.deflate(plain, 'zlib'), aesKey, {
        mode: 'cbc', iv: uuid.slice(0, 16), padding: true, output: 'bytes',
      });
      const query = { cookie: ctx.cookie, length: String(plain.length), appid: '3116', _t: String(nowSec) };
      const signed = Object.keys(query).sort().map((k) => k + query[k]).join('') + ANDROID_SIGN_KEY;
      query.sign = coda.crypto.md5(coda.codec.concat(signed, encrypted), 'hex');
      await csccRequest('/v2/post', query, encrypted, 'Post', dev);
    } catch (_) {
      csccCipher = null;
    }
    if (!isStart && (event.completed || durationMS >= 5000)) {
      try {
        await libraryRequest('/playhistory/v1/upload_songs', {
          params: { plat: '3' },
          data: {
            userid: int(uid), token: currentToken(),
            songs: [{ mxid: int(songID), op: 1, ot: Math.floor((csccStartedAt || Date.now()) / 1000), pc: 1 }],
          },
          requiresData: false,
        });
      } catch (_) {}
    }
  }

  // ---------------------------------------------------------------------------
  // Auth: QR, Validate, Membership

  function parseMembership(json) {
    if (int(json.status) !== 1 || !isObj(json.data) || json.data.vip_type === undefined) return { name: '会员状态未知' };
    const type = int(json.data.vip_type);
    if (type === 0) return { name: '非会员', isMember: false };
    const expRaw = firstDef(json.data.expire_time, json.data.vip_end_time);
    if (expRaw !== undefined) {
      const expMs = typeof expRaw === 'number' ? (expRaw > 1e11 ? expRaw : expRaw * 1000) : parseShanghaiDateMS(expRaw);
      if (expMs !== undefined && expMs <= Date.now()) return { name: '非会员', isMember: false };
    }
    const vipName = str(json.data.vip_name);
    if (vipName === '超级VIP' || type === 6) return { name: '超级VIP', isMember: true };
    if (vipName === '豪华VIP' || type === 11) return { name: '豪华VIP', isMember: true };
    return { name: 'VIP会员', isMember: true };
  }

  // ---------------------------------------------------------------------------
  // Registration

  coda.sources.register({
    id: SOURCE,
    capabilities: {
      'auth@1': {
        async createQr() {
          ensureDevice();
          const qrcodeText = 'https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=' + APPID + '&';
          const resp = await gatewayRequest('/v2/qrcode', {
            baseURL: LOGIN_BASE,
            signType: 'web',
            params: { appid: QR_APPID, type: '1', plat: '4', qrcode_txt: qrcodeText, srcappid: QR_SRC_APPID },
            headers: { 'User-Agent': BROWSER_UA, 'x-router': 'login-user.kugou.com' },
          });
          const key = deepString(resp.json, ['qrcode', 'key']);
          if (!key) throw fail('server', '酷狗二维码生成失败');
          return {
            key: key,
            url: 'https://h5.kugou.com/apps/loginQRCode/html/index.html?qrcode=' + encodeURIComponent(key),
            prompt: '请使用酷狗音乐 App 扫码并确认登录',
          };
        },
        async checkLogin(key) {
          const resp = await gatewayRequest('/v2/get_userinfo_qrcode', {
            baseURL: LOGIN_BASE,
            signType: 'web',
            params: { plat: '4', appid: APPID, srcappid: QR_SRC_APPID, qrcode: String(key) },
            headers: { 'User-Agent': BROWSER_UA, 'x-router': 'login-user.kugou.com' },
          });
          const payload = isObj(resp.json.data) ? resp.json.data : null;
          const status = payload && payload.status !== undefined ? int(payload.status) : 1;
          const token = deepString(resp.json, ['token', 'user_token', 'access_token', 'key']);
          const userId = digitsOnly(deepString(resp.json, ['userid', 'user_id', 'uid', 'kugooid', 'kugouid']));
          if (!token || !userId) {
            if (status === 0 && payload && payload.status !== undefined) return { status: 'expired' };
            if (status === 2 || status === 3 || status === 4) return { status: 'scanned' };
            return { status: 'waiting' };
          }
          const nick = deepString(resp.json, ['nickname', 'nick', 'username', 'user_name', 'uname']) || ('酷狗音乐用户 ' + userId);
          const avatar = deepString(resp.json, ['avatar', 'pic', 'img', 'headpic', 'user_pic', 'userpic']);
          const vip = deepInt(resp.json, ['vip_type', 'vipType', 'viptype', 'isvip', 'is_vip', 'vip']);
          ensureDevice();
          const creds = Object.assign({}, device, auth, {
            userid: userId, token: token, nickname: nick, avatar: avatar, vipType: String(vip),
          });
          return { status: 'confirmed', credentials: creds, nickname: nick };
        },
        async restoreSession(credentials) {
          auth = isObj(credentials) ? Object.assign({}, credentials) : {};
          if (auth.dfid && auth.dfid !== '-') device.dfid = auth.dfid;
          cachedUserPlaylists = [];
          cachedLikedListId = null;
          csccCipher = null;
        },
        async logout() {
          auth = {};
          cachedUserPlaylists = [];
          cachedLikedListId = null;
          csccCipher = null;
        },
        async getProfile(credentials) {
          const c = isObj(credentials) ? credentials : auth;
          const uid = currentUserId(c);
          if (!uid || !currentToken(c)) throw fail('auth-required', '酷狗登录信息无效');
          let nick = str(c.nickname);
          try { nick = decodeURIComponent(nick); } catch (_) {}
          const out = { userId: uid, nickname: nick, vipType: currentVipType(c) };
          if (str(c.avatar)) out.avatarUrl = str(c.avatar);
          return out;
        },
        async validate(credentials) {
          const uid = currentUserId(credentials), tok = currentToken(credentials);
          if (!uid || !tok) return 'invalid';
          const mid = currentMid(credentials), dfid = currentDfid(credentials);
          const params = {
            appid: APPID, clientver: CLIENTVER, clienttime: String(Math.floor(Date.now() / 1000)),
            mid: mid, dfid: dfid, uuid: '-', userid: uid, token: tok, module_id: '51',
          };
          params.signature = androidSignature(params, '');
          const resp = await rawRequest('/v1/user_verify', {
            baseURL: GATEWAY, method: 'GET', params: params,
            headers: { 'User-Agent': ANDROID_UA, mid: mid, dfid: dfid, 'x-router': 'trackercdngz.kugou.com' },
          });
          if (int(resp.json.status) !== 1 || !isObj(resp.json.data) || resp.json.data.valid === undefined) return 'unknown';
          const flag = int(resp.json.data.valid);
          return flag === 1 ? 'valid' : (flag === 0 ? 'invalid' : 'unknown');
        },
        async getMembership(credentials) {
          const uid = currentUserId(credentials), tok = currentToken(credentials);
          const mid = currentMid(credentials), dfid = currentDfid(credentials);
          const params = {
            appid: APPID, clientver: CLIENTVER, clienttime: String(Math.floor(Date.now() / 1000)),
            mid: mid, dfid: dfid, uuid: '-', busi_type: 'concept', product_type: 'svip',
            opt_product_types: 'dvip,qvip', userid: uid, token: tok,
          };
          params.signature = androidSignature(params, '');
          const resp = await rawRequest('/v1/get_union_vip', {
            baseURL: 'https://kugouvip.kugou.com', method: 'GET', params: params,
            headers: { 'User-Agent': ANDROID_UA, mid: mid, dfid: dfid },
          });
          return parseMembership(resp.json);
        },
      },

      'search@1': {
        async searchSongs(keyword, limit, offset) {
          const items = await searchSongs(keyword, (limit || 30) + (offset || 0));
          return { items: items.slice(offset || 0, (offset || 0) + (limit || 30)) };
        },
        async searchArtists(keyword, limit, offset) {
          const items = await searchArtists(keyword, (limit || 30) + (offset || 0));
          return { items: items.slice(offset || 0, (offset || 0) + (limit || 30)) };
        },
        async searchAlbums(keyword, limit, offset) {
          const items = await searchAlbums(keyword, (limit || 30) + (offset || 0));
          return { items: items.slice(offset || 0, (offset || 0) + (limit || 30)) };
        },
        async searchPlaylists(keyword, limit, offset) {
          const pageSize = Math.min(Math.max(limit || 30, 1), 30);
          const page = Math.floor((offset || 0) / pageSize) + 1;
          return { items: await searchPlaylists(keyword, page, pageSize) };
        },
        async suggestions(keyword, limit) {
          return searchSuggestions(keyword, limit || 10);
        },
      },

      'songs@1': {
        async getSongs(songs) {
          return Array.isArray(songs) ? songs : [];
        },
      },

      'playback.audio@1': {
        qualities: ['standard', 'exhigh', 'lossless', 'hires', 'sky', 'jymaster'],
        async getAudioSource(song, quality) {
          const resolved = await resolvePlayback(song, quality);
          if (resolved.result && resolved.result.url) return resolved.result;
          if (resolved.refusal) throw fail(resolved.refusal.code || 'no-stream', resolved.refusal.message || '没有返回播放地址');
          throw fail('no-stream', '没有返回播放地址');
        },
        async qualityOptions(song) {
          const f = songFields(song);
          if (f.cloud) return [];
          let target = song;
          try {
            const comp = await completePlaybackMetadata(song);
            if (comp) target = comp;
          } catch (_) {}
          const tf = songFields(target);
          const options = [];
          for (const cand of metadataQualities(tf)) {
            const resolved = await resolvePlayback(target, cand);
            const perm = resolved.refusal && resolved.refusal.permission ? resolved.refusal : null;
            if (!resolved.result || !resolved.result.quality) {
              if (perm) options.push({ quality: cand, title: TIER_NAMES[cand], restriction: perm.message });
              continue;
            }
            const served = resolved.result.quality;
            const servedTitle = resolved.result.title || TIER_NAMES[served];
            if (tierRank(served) < tierRank(cand)) {
              options.push(perm
                ? { quality: cand, title: TIER_NAMES[cand], restriction: '当前账号无此音质的播放权限，实际可播放' + servedTitle }
                : { quality: cand, title: TIER_NAMES[cand], actual: served });
            } else if (!options.some((o) => o.quality === served)) {
              options.push({ quality: served, title: servedTitle });
            }
          }
          const hashes = qualityHashCandidates(tf.hash, tf.qualityHashes, 'hires');
          if (hashes.length) {
            for (const ext of ['sky', 'jymaster']) {
              const state = { refusal: null };
              const r = await resolveSongURL(hashes, tf.albumAudioId, tf.albumId, ext, state);
              if (r && r.quality === ext) options.push({ quality: ext, title: r.title || TIER_NAMES[ext] });
            }
          }
          return options;
        },
      },

      'reports@1': {
        async reportPlayback(event) {
          await reportPlayback(event);
        },
      },

      'lyrics@1': {
        async getLyrics(song) {
          return getLyrics(song);
        },
      },

      'library@1': {
        followsArtistsByName: true,
        recentPlaysLimit: 500,
        async getUserPlaylists() {
          return userPlaylists();
        },
        async getFollowedArtists() {
          return followedSingers();
        },
        async getRecentSongs(limit) {
          return recentSongPlays(limit);
        },
      },

      'catalog@1': {
        async getPlaylistDetail(pl) {
          let item = pl;
          const pf = playlistFields(pl);
          let isSubscribed = pf.isSubscribed;
          if (!pf.isChart && pf.ownerId !== currentUserId() && cachedUserPlaylists.some((p) => p.isSubscribed)) {
            try {
              item = await collectionSource(pl);
              isSubscribed = !!matchingCollection(item, cachedUserPlaylists, currentUserId());
            } catch (_) {}
          }
          const songs = await playlistSongs(item);
          return {
            playlist: item,
            songs: songs,
            isLiked: pf.isOwned && LIKED_NAMES.has(pf.title),
            isOwned: pf.isOwned,
            isSubscribed: isSubscribed,
          };
        },
        async getAlbumDetail(album) {
          const songs = await albumSongs(album);
          const artistName = str(album.artist || album.artists);
          return {
            album: {
              id: str(album.id),
              title: str(album.title || album.name),
              coverUrl: album.coverUrl,
              artists: artistName ? [{ id: artistName, name: artistName }] : [],
            },
            songs: songs,
          };
        },
        async getArtistDetail(artist) {
          let item = Object.assign({}, artist);
          if (!isIntegerStr(item.id) || !item.coverUrl) {
            const cands = await searchArtists(item.name, 40);
            const resolved = cands.find((c) => (c.id === item.id || c.name.toLowerCase() === str(item.name).toLowerCase()) && isIntegerStr(c.id) && c.coverUrl);
            if (resolved) item = resolved;
          }
          const searched = async () => (await searchSongs(item.name, 100)).filter((s) =>
            songArtistCredits(Array.isArray(s.artists) ? s.artists.map((a) => a.name).join(' / ') : s.artists)
              .some((a) => a.name.toLowerCase() === str(item.name).toLowerCase())
          );
          let songs = isIntegerStr(item.id) ? await artistSongs(item.id, 1, 100) : await searched();
          if (!songs.length) songs = await searched();
          return { artist: item, songs: songs };
        },
        async getArtistAlbums(artist, limit, offset) {
          const fetched = (await searchAlbums(artist.name, (offset || 0) + (limit || 30)))
            .filter((a) => str(a.artists).toLowerCase().includes(str(artist.name).toLowerCase()));
          const off = offset || 0, lim = limit || 30;
          return { items: fetched.slice(off, off + lim), hasMore: fetched.length > off + lim };
        },
      },

      'recommendations@1': {
        async getDailySongs() {
          return everydayRecommend(30);
        },
        async getRecommendedSongs() {
          return everydayRecommend(30);
        },
        async getPersonalFm() {
          return personalFM(12);
        },
        async getRecommendedCollections(limit) {
          return recommendPlaylists(limit || 30);
        },
      },

      'explore@1': {
        shelves: [
          { id: '5', title: '推荐歌单', tier: 'recommended' },
          { id: '6', title: '热门歌单', tier: 'popular' },
          { id: '7', title: '最新', tier: 'curated' },
          { id: '3', title: '热藏', tier: 'curated' },
          { id: '8', title: '飙升', tier: 'curated' },
        ],
        async getSectionItems(id) {
          const sort = ['5', '6', '7', '3', '8'].includes(String(id)) ? String(id) : '5';
          const items = await officialWebPlaylists(40, 'https://www.kugou.com/yy/special/index/1-' + sort + '-0.html');
          return { items: items, hasMore: false };
        },
      },

      'mutations@1': {
        async likeSong(song, liked) {
          const lid = await likedListID();
          if (liked) await addSongs(lid, [song]);
          else await deleteSongs(lid, [song]);
        },
        async createPlaylist(name, isPrivate) {
          return createPlaylist(name, !!isPrivate, null);
        },
        async deletePlaylist(pl) {
          const pf = playlistFields(pl);
          await unsubscribePlaylist(pf.id);
        },
        async renamePlaylist(pl, name) {
          return renamePlaylist(pl, name);
        },
        async updatePlaylistTracks(pl, songs, adding) {
          const pf = playlistFields(pl);
          if (adding) await addSongs(pf.id, songs);
          else await deleteSongs(pf.id, songs);
        },
        async subscribePlaylist(pl, subscribed) {
          if (subscribed) {
            const src = await collectionSource(pl);
            const lists = await userPlaylists();
            if (!matchingCollection(src, lists, currentUserId())) {
              await createPlaylist(pl.title || pl.name, false, src);
            }
          } else {
            const pf = playlistFields(pl);
            let targetId = pf.id;
            if (pf.ownerId !== currentUserId()) {
              const lists = await userPlaylists();
              const src = await collectionSource(pl);
              const match = matchingCollection(src, lists, currentUserId());
              if (!match) throw fail('not-found', '未找到已收藏的酷狗歌单，请刷新歌单列表');
              targetId = int(match.id);
            }
            await unsubscribePlaylist(targetId);
          }
        },
        async followArtist(artist, followed) {
          await followArtist(artist, !!followed);
        },
      },

      'coda.home@1': {
        modules: ['trending', 'forYou', 'newSongs', 'hiddenGems', 'playlists', 'albums', 'artists'],
        blocks: [
          { slot: 'playlists', title: '推荐歌单', layout: 'playlists', optional: true },
          { slot: 'trending', title: '近期热播', layout: 'songs', optional: true },
          { slot: 'forYou', title: '专属好歌', layout: 'songs', optional: true },
          { slot: 'newSongs', title: '新歌速递', layout: 'songs', optional: true },
          { slot: 'hiddenGems', title: '小众宝藏', layout: 'songs', optional: true },
        ],
        async getHomeFeed() {
          const [playlists, trending, forYou, hiddenGems, fresh] = await Promise.all([
            recommendPlaylists(30).catch(() => null),
            cardSongs(3, 30).catch(() => null),
            cardSongs(1, 30).catch(() => null),
            cardSongs(4, 30).catch(() => null),
            newSongs(30).catch(() => null),
          ]);
          const out = {};
          if (playlists && playlists.length) out.playlists = playlists;
          if (trending && trending.length) out.trending = trending;
          if (forYou && forYou.length) out.forYou = forYou;
          if (fresh && fresh.length) out.newSongs = fresh;
          if (hiddenGems && hiddenGems.length) out.hiddenGems = hiddenGems;
          if (!Object.keys(out).length) throw fail('network', '酷狗首页加载失败');
          return out;
        },
      },

      'coda.charts@1': {
        async getToplists() {
          return topLists(10);
        },
      },

      'coda.browse@1': {
        async getNewAlbums(limit, offset) {
          return newAlbums(limit || 20, offset || 0);
        },
        async getTopArtists(limit) {
          return hotSingers(limit || 30);
        },
      },

      'coda.comments@1': {
        async getComments(song, sort, offset, limit) {
          return getComments(song, sort, offset || 0, limit || 30);
        },
      },

      'coda.cloud@1': {
        async getCloudTracks() {
          return getCloudTracks();
        },
        async uploadCloudFile(handle) {
          await uploadCloudFile(String(handle));
        },
        async deleteCloudTrack(song, cloudId) {
          await deleteCloudTrack(song, cloudId);
        },
      },

      'coda.stats@1': {
        async getPlayRanking(userId, week) {
          return listeningRanking(!!week);
        },
      },
    },
  });
};
