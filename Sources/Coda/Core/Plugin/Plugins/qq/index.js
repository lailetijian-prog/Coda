// QQ Music (QQ 音乐) for Coda.
//
// Ported from Coda's Swift adapter (Sources/Coda/Core/API/QQMusic), whose
// protocol references are XIaodou0416/Beans-Music (MIT), GitHub-ZC/wp_MusicApi
// and yakult-green-tea/qq-music-api (MIT). Every ID (songmid, album mid,
// singer mid, dissid / -201 liked / radio / chart / cloudFile), request
// signature, QIMEI bootstrap, AES-GCM zzc/ag-1 transport, QR sign-in and
// playback vkey/CDN probe mirrors the Swift adapter so saved data carries over.

'use strict';

const SOURCE = 'qq';
const MUSICU = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
const SEARCH_BASE = 'https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp';
const LIKED_PLAYLIST_ID = -201;
const LIKED_COVER = 'https://y.gtimg.cn/mediastyle/global/img/cover_like.png';

const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 QQMusic/9.0.5';
const MUSICU_UA = 'Mozilla/5.0 (compatible; MSIE 9.0; Windows NT 6.1; WOW64; Trident/5.0)';
const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const MAC_CHROME_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FIREFOX_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:80.0) Gecko/20100101 Firefox/80.0';
const ANDROID_APP_UA = 'QQMusic 14090008(android 10)';

const QIMEI_RSA_DER_B64 = 'MIGJAoGBAMQjGDCi61/CgnFwZB552A/sUb2poi5LSrN9HyBaSuRNkozaJYefZqNCkFFmMxKhJ/r4oka9qvY5GEF+kNfJW1kIqmotD4UuSmdwKUpUisHC/o8fJS+4JvSshquaAOfOR9ACpW58S1HriJrMYMpq28n3LoH00xsd10ZIBSZFMKsdAgMBAAE=';
const WEB_GCM_KEY = new Uint8Array([189, 48, 95, 16, 208, 255, 116, 182, 239, 84, 218, 184, 53, 181, 225, 207]);
const WEB_RESP_MASK = [122, 63, 140, 29, 94, 155, 47, 10, 108, 77, 126, 139, 31, 58, 92, 157, 14, 43, 111, 74, 129];
const WEB_SIGN_MASK = [89, 39, 179, 150, 218, 82, 58, 252, 177, 52, 186, 123, 120, 64, 242, 133, 143, 161, 121, 179];

const TIERS = ['standard', 'higher', 'exhigh', 'lossless', 'hires', 'jyeffect', 'sky', 'jymaster'];
const TIER_NAMES = {
  standard: '标准', higher: '较高', exhigh: '极高', lossless: '无损', hires: 'Hi-Res',
  jyeffect: '高清臻音（臻品音质）', sky: '全景声（臻品全景声）', jymaster: '母带（臻品母带）',
};
const EXPIRED_CODES = new Set([1000, 4000, 104400, 104401]);
const RENEWAL_LEAD_MS = 6 * 60 * 60 * 1000;
const PLAYBACK_RENEWAL_INTERVAL_MS = 10 * 60 * 1000;
const RENEWAL_RETRY_DELAY_MS = 5 * 60 * 1000;

const COMMENT_EMOJIS = {
  e400846: '😘', e400874: '😴', e400825: '😃', e400847: '😙', e400835: '😍', e400873: '😳', e400836: '😎', e400867: '😭',
  e400832: '😊', e400837: '😏', e400875: '😫', e400831: '😉', e400855: '😡', e400823: '😄', e400862: '😨', e400844: '😖',
  e400841: '😓', e400830: '😈', e400828: '😆', e400833: '😋', e400822: '😀', e400843: '😕', e400829: '😇', e400824: '😂',
  e400834: '😌', e400877: '😷', e400132: '🍉', e400181: '🍺', e401067: '☕️', e400186: '🥧', e400343: '🐷', e400116: '🌹',
  e400126: '🍃', e400613: '💋', e401236: '❤️', e400622: '💔', e400637: '💣', e400643: '💩', e400773: '🔪', e400102: '🌛',
  e401328: '🌞', e400420: '👏', e400914: '🙌', e400408: '👍', e400414: '👎', e401121: '✋', e400396: '👋', e400384: '👉',
  e401115: '✊', e400402: '👌', e400905: '🙈', e400906: '🙉', e400907: '🙊', e400562: '👻', e400932: '🙏', e400644: '💪',
  e400611: '💉', e400185: '🎁', e400655: '💰', e400325: '🐥', e400612: '💊', e400198: '🎉', e401685: '⚡️', e400631: '💝',
  e400768: '🔥', e400432: '👑',
};

/** @param {import('../../Coda/PluginSDK/coda').Coda} coda */
module.exports.activate = function (coda) {
  const fail = (code, message, details) => coda.sources.error(code, message, details);

  // ---------------------------------------------------------------------------
  // Value & string helpers

  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const str = (v) => {
    if (typeof v === 'string') return v;
    if (typeof v === 'number' && isFinite(v)) return String(v);
    return '';
  };
  const int = (v) => {
    if (typeof v === 'number' && isFinite(v)) return Math.trunc(v);
    if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return parseInt(v.trim(), 10);
    return 0;
  };
  const firstDef = function () {
    for (let i = 0; i < arguments.length; i++) {
      if (arguments[i] !== undefined && arguments[i] !== null) return arguments[i];
    }
    return undefined;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const randomHex = (n) => coda.codec.hex.encode(coda.crypto.randomBytes(Math.ceil(n / 2))).slice(0, n);
  const randomInt = (min, max) => {
    const b = coda.crypto.randomBytes(4);
    const u = ((b[0] << 24) >>> 0) + (b[1] << 16) + (b[2] << 8) + b[3];
    return min + (u % (max - min + 1));
  };
  const searchID = () => {
    let out = String(randomInt(1, 9));
    for (let i = 0; i < 17; i++) out += String(randomInt(0, 9));
    return out;
  };
  function formEncode(fields) {
    const enc = (s) => encodeURIComponent(String(s)).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    return Object.keys(fields).sort().map((k) => enc(k) + '=' + enc(fields[k] === undefined ? '' : fields[k])).join('&');
  }
  function queryString(params) {
    return Object.keys(params).map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(String(params[k]))).join('&');
  }

  function hash33(t) {
    let e = 0;
    for (let i = 0; i < t.length; i++) e += (e << 5) + t.charCodeAt(i);
    return 2147483647 & e;
  }
  function hash5381(t) {
    let e = 5381;
    for (let i = 0; i < t.length; i++) e += (e << 5) + t.charCodeAt(i);
    return 2147483647 & e;
  }

  function photoURL(mid, size) {
    if (!mid) return undefined;
    return 'https://y.gtimg.cn/music/photo_new/T002R' + (size || '300x300') + 'M000' + mid + '.jpg';
  }
  function singerPhotoURL(mid, size) {
    if (!mid) return undefined;
    return 'https://y.gtimg.cn/music/photo_new/T001R' + (size || '300x300') + 'M000' + mid + '.jpg';
  }
  function decodeJSONStringValue(v) {
    try { return JSON.parse('"' + v + '"'); } catch (_) { return v; }
  }
  function normalizedQQImageURL(raw) {
    if (typeof raw !== 'string') return undefined;
    let value = raw.trim();
    if (!value) return undefined;
    value = decodeJSONStringValue(value.replace(/\\\//g, '/'));
    if (value.startsWith('data:image')) return undefined;
    if (value.startsWith('http://')) value = 'https://' + value.slice(7);
    else if (value.startsWith('//')) value = 'https:' + value;
    else if (value.startsWith('/')) value = 'https://y.gtimg.cn' + value;
    else if (!value.startsWith('https://')) value = 'https://y.gtimg.cn/' + value.replace(/^\/+|\/+$/g, '');
    return /^https?:\/\/[^/?#\s]+/i.test(value) ? value : undefined;
  }
  function parseJSONText(text) {
    if (!text) return null;
    try {
      const parsed = JSON.parse(text);
      if (isObj(parsed)) return parsed;
    } catch (_) {}
    let s = text.trim();
    if (s.startsWith('while(1);')) s = s.slice(9);
    const start = s.indexOf('{'), end = s.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
      const parsed = JSON.parse(s.slice(start, end + 1));
      return isObj(parsed) ? parsed : null;
    } catch (_) { return null; }
  }
  function nestedArray(obj, path) {
    let cur = obj;
    for (const k of path) {
      if (!isObj(cur)) return [];
      cur = cur[k];
    }
    return Array.isArray(cur) ? cur : [];
  }

  // ---------------------------------------------------------------------------
  // Auth / Session state (mirrors QQMusicAuth.swift)

  let cookies = {};
  let renewalRetryAt = 0;
  let playbackRenewalAt = 0;
  let renewPromise = null;

  function hasUsableAccountID(raw) {
    const v = str(raw).trim();
    return !!v && v !== '0' && v !== 'o0';
  }
  function normalizedUIN(raw) {
    const v = str(raw).trim();
    if (!v) return '';
    return v.startsWith('o') ? v.slice(1) : v;
  }
  function accountIDFrom(c) {
    for (const key of ['str_musicid', 'qqmusic_uin', 'uin', 'wxuin', 'pt2gguin']) {
      if (hasUsableAccountID(c[key])) return str(c[key]).trim();
    }
    return '0';
  }
  function uinOf(c) { return normalizedUIN(accountIDFrom(c || cookies)); }
  function isLoggedIn(c) {
    const map = c || cookies;
    return Object.keys(map).length > 0 && hasUsableAccountID(accountIDFrom(map));
  }
  function isWeChatLogin(c) {
    const map = c || cookies;
    return hasUsableAccountID(map.wxuin) || !!str(map.wxopenid);
  }
  function playlistUinOf(c) {
    const map = c || cookies;
    if (isWeChatLogin(map) && !hasUsableAccountID(map.p_uin) && !hasUsableAccountID(map.pt2gguin)) {
      return normalizedUIN(map.wxuin || '0');
    }
    for (const key of ['uin', 'p_uin', 'pt2gguin']) {
      if (hasUsableAccountID(map[key])) return normalizedUIN(map[key]);
    }
    return '0';
  }
  function playlistIdentityCandidates(c) {
    const map = c || cookies;
    const raw = [map.p_uin, map.pt2gguin, map.uin, map.wxuin, playlistUinOf(map), '0'];
    const out = [];
    for (const v of raw) {
      if (!hasUsableAccountID(v) && v !== '0') continue;
      const n = normalizedUIN(v);
      if (!out.includes(n)) out.push(n);
    }
    return out;
  }
  function gtkOf(c) {
    const map = c || cookies;
    const key = map.qqmusic_key || map.qm_keyst || map.wxskey || map.p_skey || map.skey || '';
    return key ? hash5381(key) : 5381;
  }
  function loginKeyOf(c) {
    const map = c || cookies;
    return map.qm_keyst || map.qqmusic_key || map.music_key || map.wxskey || map.musickey || map.p_skey || '';
  }
  function makeCookieHeader(c, includeCompatUIN) {
    const map = c || cookies;
    const order = ['uin', 'wxuin', 'p_uin', 'wxopenid', 'qm_keyst', 'qqmusic_key', 'music_key', 'wxskey', 'wx_skey', 'musickey', 'p_skey', 'skey', 'pt4_token'];
    const pairs = [];
    for (const k of order) if (map[k]) pairs.push(k + '=' + map[k]);
    if (includeCompatUIN && !hasUsableAccountID(map.uin) && map.wxuin) pairs.unshift('uin=' + map.wxuin);
    return pairs.join('; ');
  }
  function collectionCredentialOf(c) {
    const map = c || cookies;
    let rawID = null;
    for (const k of ['str_musicid', 'qqmusic_uin', 'uin', 'wxuin', 'pt2gguin']) {
      const n = normalizedUIN(map[k]);
      if (n && n.length <= 19 && /^\d+$/.test(n) && /[1-9]/.test(n)) { rawID = n; break; }
    }
    let key = null;
    for (const k of ['musickey', 'qqmusic_key', 'qm_keyst', 'music_key', 'wxskey', 'wx_skey']) {
      if (map[k]) { key = map[k]; break; }
    }
    if (!rawID || !key) return null;
    const id = rawID.replace(/^0+/, '');
    const ltRaw = map.music_login_type || map.tmeLoginType;
    const loginType = ltRaw && /^\d+$/.test(ltRaw) ? parseInt(ltRaw, 10) : (isWeChatLogin(map) || map.login_type === '2' ? 1 : 2);
    const encryptedID = map.encryptUin || map.encrypt_uin || '';
    return {
      id: id, key: key, loginType: loginType, encryptedID: encryptedID,
      cookie: 'uin=' + id + '; qqmusic_uin=' + id + '; qm_keyst=' + key + '; qqmusic_key=' + key,
    };
  }
  function requireCollectionCred() {
    if (!isLoggedIn()) throw fail('auth-required', '需要登录');
    const cred = collectionCredentialOf();
    if (!cred) throw fail('auth-required', '缺少 QQ 音乐收藏凭证，请重新登录 QQ 音乐');
    return cred;
  }

  function isPlaceholderNickname(v) {
    const nick = str(v).replace(/\s+/g, '');
    return !nick || nick.startsWith('QQ音乐用户');
  }
  function usableNickname(v) {
    if (typeof v !== 'string') return null;
    const nick = v.trim();
    return nick && !isPlaceholderNickname(nick) ? nick : null;
  }
  function ptNickname(c) {
    const key = Object.keys(c).sort().find((k) => k.startsWith('ptnick'));
    if (!key || !c[key]) return null;
    let text = c[key];
    try { text = decodeURIComponent(text); } catch (_) {}
    if (text.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(text)) {
      try {
        const decoded = coda.codec.utf8.decode(coda.codec.hex.decode(text));
        if (!/[\x00-\x1f\x7f]/.test(decoded)) return usableNickname(decoded);
      } catch (_) {}
    }
    return usableNickname(text);
  }
  function fallbackNickname(c) {
    const pt = ptNickname(c);
    if (pt) return pt;
    const rawPT = new Set(Object.keys(c).filter((k) => k.startsWith('ptnick')).map((k) => c[k]));
    const nick = usableNickname(c.nick);
    if (nick && !rawPT.has(nick)) return nick;
    const clean = uinOf(c);
    return clean ? ('QQ音乐用户 ' + clean) : 'QQ音乐用户';
  }
  function avatarURLIn(info) {
    if (!isObj(info)) return null;
    for (const k of ['logo', 'headpic', 'headurl', 'avatar', 'avatarUrl', 'avatarurl', 'pic']) {
      let u = str(info[k]).trim();
      if (!u) continue;
      if (u.startsWith('//')) u = 'https:' + u;
      if (u.startsWith('http://')) u = 'https://' + u.slice(7);
      if (u.startsWith('https://')) return u;
    }
    return null;
  }
  function loginResponseToCredentials(data, defaultLoginType) {
    const id = [str(data.str_musicid), str(data.musicid)].find((v) => v && v !== '0');
    const key = str(data.musickey);
    if (!id || !key) throw fail('invalid-response', 'QQ Music credentials');
    const loginType = typeof data.loginType === 'number' ? data.loginType : defaultLoginType;
    const result = {
      uin: id, str_musicid: id, qqmusic_key: key, qm_keyst: key, musickey: key,
      music_login_type: String(loginType),
    };
    if (loginType === 1) result.wxuin = 'o' + id;
    for (const k of ['encryptUin', 'openid', 'unionid', 'refresh_token', 'refresh_key', 'musickeyCreateTime', 'keyExpiresIn', 'logo', 'nick']) {
      const v = str(data[k]);
      if (v) result[k] = v;
    }
    if (loginType === 1 && result.openid) result.wxopenid = result.openid;
    return { credentials: result, nickname: result.nick || 'QQ 音乐用户' };
  }

  // ---------------------------------------------------------------------------
  // Collection Transport: QIMEI bootstrap + Android musicu + Web AES-GCM zzc

  function loadDevice() {
    try {
      const saved = coda.storage.get('collectionDevice');
      if (isObj(saved) && saved.openID) return saved;
    } catch (_) {}
    const digits = [];
    for (let i = 0; i < 14; i++) digits.push(randomInt(0, 9));
    let sum = 0;
    for (let i = 0; i < 14; i++) {
      const v = i % 2 === 0 ? digits[i] : digits[i] * 2;
      sum += v > 9 ? v - 9 : v;
    }
    digits.push((10 - (sum % 10)) % 10);
    const dev = {
      openID: randomHex(32),
      androidID: randomHex(16),
      fingerprint: 'xiaomi/iarim/sagit:10/eomam.200122.001/' + randomInt(1000000, 9999999) + ':user/release-keys',
      imei: digits.join(''),
      kernel: 'Linux 5.4.0-54-generic-' + randomHex(8) + ' (android-build@google.com)',
    };
    try { coda.storage.set('collectionDevice', dev); } catch (_) {}
    return dev;
  }

  let device = loadDevice();
  let bootstrapPromise = null;

  function deviceGuid() {
    let saved = null;
    try { saved = coda.storage.get('guid'); } catch (_) {}
    if (typeof saved === 'string' && saved) return saved;
    const guid = String(randomInt(100000000, 999999999));
    try { coda.storage.set('guid', guid); } catch (_) {}
    return guid;
  }

  function deviceComm(dev) {
    const f = {
      ct: 11, cv: 14090008, v: 14090008, chid: '10003505', tmeAppID: 'qqmusic',
      QIMEI: dev.qimei || '', QIMEI36: dev.qimei36 || '', OpenUDID: dev.openID,
      udid: dev.openID, OpenUDID2: dev.openID, aid: dev.androidID, os_ver: '10',
      phonetype: 'MI 6', devicelevel: '29', newdevicelevel: '29', rom: dev.fingerprint,
    };
    if (dev.uid) f.uid = dev.uid;
    if (dev.sid) f.sid = dev.sid;
    return f;
  }

  function checkRPC(json, method) {
    const check = (val) => {
      if (typeof val !== 'number') throw fail('invalid-response', 'QQ Music ' + method);
      if (EXPIRED_CODES.has(val)) throw fail('auth-required', 'QQ 音乐登录已过期，请重新扫码登录');
      if (val !== 0) throw fail('server', 'QQ 音乐 ' + method + ' 失败（' + val + '）');
    };
    check(json.code);
    const block = json.req_0;
    if (!isObj(block)) throw fail('invalid-response', 'QQ Music ' + method);
    check(block.code);
    if (block.subcode !== undefined) check(block.subcode);
    if (!isObj(block.data)) throw fail('invalid-response', 'QQ Music ' + method);
    return block.data;
  }

  async function fetchQIMEI(dev, dateMs) {
    const ts = Math.floor(dateMs / 1000);
    const appKey = '0AND0HD6FE4HY80F';
    const key = randomHex(16);
    const nonce = randomHex(16);
    const extra = '{"appKey":"' + appKey + '"}';
    const d = new Date(dateMs);
    const month = d.toISOString().slice(0, 7);
    const beaconDate = month + '-01' + randomInt(100000, 999999) + '.' + randomInt(100000000, 999999999);
    const dated = new Set([1, 2, 13, 14, 17, 18, 21, 22, 25, 26, 29, 30, 33, 34, 37, 38]);
    let beacon = '';
    for (let i = 1; i <= 40; i++) {
      let val;
      if (i === 3) val = '0000000000000000';
      else if (i === 4) val = randomHex(16).replace(/0/g, '1');
      else if (dated.has(i)) val = beaconDate;
      else val = String(randomInt(0, 9999));
      beacon += 'k' + i + ':' + val + ';';
    }
    const uptime = new Date(dateMs - randomInt(0, 14400) * 1000).toISOString().replace('T', ' ').slice(0, 19);
    const reserved = JSON.stringify({
      harmony: '0', clone: '0', containe: '', oz: 'UhYmelwouA+V2nPWbOvLTgN2/m8jwGB+yUB5v9tysQg=',
      oo: 'Xecjt+9S1+f8Pz2VLSxgpw==', kelong: '0', uptimes: uptime, multiUser: '0',
      bod: 'Xiaomi', dv: 'sagit', firstLevel: '', manufact: 'Xiaomi', name: 'MI 6',
      host: 'se.infra', kernel: dev.kernel,
    });
    const payload = JSON.stringify({
      androidId: dev.androidID, platformId: 1, appKey: appKey, appVersion: '14.9.0.8',
      beaconIdSrc: beacon, brand: 'Xiaomi', channelId: '10003505', cid: '', imei: dev.imei,
      imsi: '', mac: '', model: 'MI 6', networkType: 'unknown', oaid: '',
      osVersion: 'Android 10,level 29', qimei: '', qimei36: '', sdkVersion: '1.2.13.6',
      targetSdkVersion: '33', audit: '', userId: '{}', packageId: 'com.tencent.qqmusic',
      deviceType: 'Phone', sdkName: '', reserved: reserved,
    });
    const wrappedKey = coda.crypto.rsa.encrypt(key, QIMEI_RSA_DER_B64, { padding: 'pkcs1', output: 'base64' });
    const params = coda.crypto.aes.encrypt(payload, key, { mode: 'cbc', iv: key, padding: true, output: 'base64' });
    const resp = await coda.net.fetch('https://api.tencentmusic.com/tme/trpc/proxy', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', method: 'GetQimei',
        service: 'trpc.tme_datasvr.qimeiproxy.QimeiProxy', appid: 'qimei_qq_android',
        sign: coda.crypto.md5('qimei_qq_androidpzAuCmaFAaFaHrdakPjLIEqKrGnSOOvH' + ts, 'hex'),
        'User-Agent': 'QQMusic', timestamp: String(ts),
      },
      body: JSON.stringify({
        app: 0, os: 1,
        qimeiParams: {
          key: wrappedKey, params: params, time: String(ts), nonce: nonce,
          sign: coda.crypto.md5(wrappedKey + params + String(ts * 1000) + nonce + 'ZdJqM15EeO2zWc08' + extra, 'hex'),
          extra: extra,
        },
      }),
      cookies: false, timeout: 20000,
    });
    const outer = parseJSONText(await resp.text());
    const inner = outer && (typeof outer.data === 'string' ? parseJSONText(outer.data) : outer.data);
    const data = isObj(inner) ? inner.data : null;
    const q16 = isObj(data) ? str(data.q16) : '', q36 = isObj(data) ? str(data.q36) : '';
    if (resp.status !== 200 || !q16 || !q36) {
      const dateHeader = resp.headers.get('date');
      const serverTime = dateHeader ? Date.parse(dateHeader) : NaN;
      if (isFinite(serverTime) && Math.abs(serverTime - dateMs) > 300000) {
        return fetchQIMEI(dev, serverTime);
      }
      throw fail('server', 'QQ 音乐设备验证失败');
    }
    dev.qimei = q16;
    dev.qimei36 = q36;
    dev.qimeiExpiry = Date.now() + 86400 * 1000;
  }

  async function collectionRPC(dev, module, method, param, cred, overrides) {
    const comm = deviceComm(dev);
    const headers = { 'Content-Type': 'application/json', 'User-Agent': ANDROID_APP_UA };
    if (cred) {
      comm.qq = cred.id;
      comm.authst = cred.key;
      comm.tmeLoginType = cred.loginType;
      headers.Cookie = cred.cookie;
    }
    if (overrides) Object.assign(comm, overrides);
    const resp = await coda.net.fetch(MUSICU, {
      method: 'POST', headers: headers,
      body: JSON.stringify({ comm: comm, req_0: { module: module, method: method, param: param } }),
      cookies: false, timeout: 25000,
    });
    if (resp.status < 200 || resp.status >= 300) throw fail('network', 'HTTP ' + resp.status);
    const json = parseJSONText(await resp.text());
    if (!json) throw fail('invalid-response', 'QQ Music ' + method);
    return checkRPC(json, method);
  }

  async function readyDevice() {
    if (bootstrapPromise) return bootstrapPromise;
    if (device.qimeiExpiry && device.qimeiExpiry > Date.now() && device.sid) return device;
    bootstrapPromise = (async () => {
      try {
        if (!device.qimeiExpiry || device.qimeiExpiry <= Date.now()) {
          await fetchQIMEI(device, Date.now());
        }
        const data = await collectionRPC(device, 'music.getSession.session', 'GetSession', { uid: device.uid || '', vkey: 0, caller: 0 });
        const info = isObj(data.session) ? data.session : null;
        const uid = info ? str(info.uid) : '', sid = info ? str(info.sid) : '';
        if (!uid || !sid) throw fail('invalid-response', 'QQ Music GetSession');
        device.uid = uid;
        device.sid = sid;
        try { coda.storage.set('collectionDevice', device); } catch (_) {}
        return device;
      } finally {
        bootstrapPromise = null;
      }
    })();
    return bootstrapPromise;
  }

  async function loginCall(method, params, comm, cred) {
    const dev = await readyDevice();
    return collectionRPC(dev, 'music.login.LoginServer', method, params, cred, comm);
  }

  async function renewCredential(force) {
    if (renewPromise) return renewPromise;
    renewPromise = (async () => {
      try {
        const saved = Object.assign({}, cookies);
        const cred = collectionCredentialOf(saved);
        if (!cred || (!saved.refresh_token && !saved.refresh_key)) return false;
        const now = Date.now();
        if (renewalRetryAt > now) return false;
        const created = Number(saved.musickeyCreateTime) || 0;
        const lifetime = Number(saved.keyExpiresIn) || 0;
        if (!force) {
          if (!created || !lifetime || (created + lifetime) * 1000 - RENEWAL_LEAD_MS > now) return false;
        }
        let data;
        try {
          data = await loginCall('Login', {
            openid: saved.openid || '', refresh_token: saved.refresh_token || '',
            str_musicid: cred.id, musickey: cred.key, unionid: saved.unionid || '',
            refresh_key: saved.refresh_key || '', loginMode: 2,
          }, {}, cred);
        } catch (_) {
          renewalRetryAt = Date.now() + RENEWAL_RETRY_DELAY_MS;
          return false;
        }
        let renewed;
        try { renewed = loginResponseToCredentials(data, cred.loginType); } catch (_) {
          renewalRetryAt = Date.now() + RENEWAL_RETRY_DELAY_MS;
          return false;
        }
        if (renewed.credentials.str_musicid !== cred.id) {
          renewalRetryAt = Date.now() + RENEWAL_RETRY_DELAY_MS;
          return false;
        }
        renewalRetryAt = 0;
        const next = Object.assign({}, saved, renewed.credentials);
        if (!renewed.credentials.musickeyCreateTime && next.keyExpiresIn) {
          next.musickeyCreateTime = String(Math.floor(Date.now() / 1000));
        }
        cookies = next;
        return true;
      } finally {
        renewPromise = null;
      }
    })();
    return renewPromise;
  }

  async function collectionOperation(module, method, params, cred) {
    const dev = await readyDevice();
    try {
      return await collectionRPC(dev, module, method, params, cred);
    } catch (e) {
      if (e && e.code === 'auth-required') {
        if (await renewCredential(true)) {
          const fresh = collectionCredentialOf();
          if (fresh && fresh.id === cred.id && fresh.key !== cred.key) {
            return collectionRPC(dev, module, method, params, fresh);
          }
        }
      }
      throw e;
    }
  }

  function webSignature(bodyBytes) {
    const digest = coda.crypto.sha1(bodyBytes, 'bytes');
    const hex = coda.codec.hex.encode(digest).toUpperCase();
    const prefix = [23, 14, 6, 36, 16, 7, 19].map((i) => hex[i]).join('');
    const suffix = [16, 1, 32, 12, 19, 27, 8, 5].map((i) => hex[i]).join('');
    const xored = new Uint8Array(digest.length);
    for (let i = 0; i < digest.length; i++) xored[i] = digest[i] ^ WEB_SIGN_MASK[i];
    const middle = coda.codec.base64.encode(xored).replace(/[/+=]/g, '');
    return ('zzc' + prefix + middle + suffix).toLowerCase();
  }

  async function webArtistCall(method, params, cred) {
    const extraNames = ['wxuin', 'wxopenid', 'p_uin', 'p_skey', 'skey', 'eas_sid', 'music_ignore_pskey', 'login_type'];
    const parts = [cred.cookie, 'tmeLoginType=' + cred.loginType];
    for (const k of extraNames) if (cookies[k]) parts.push(k + '=' + cookies[k]);
    const webCookie = parts.join('; ');
    const legacyToken = hash5381(cookies.skey || cred.key);
    const owner = cred.id.length < 14 ? int(cred.id) : cred.id;
    const bodyObj = {
      comm: {
        cv: 4747474, ct: 24, format: 'json', inCharset: 'utf-8', outCharset: 'utf-8',
        notice: 0, platform: 'yqq.json', needNewCode: 1, uin: owner,
        g_tk: legacyToken, g_tk_new_20200303: hash5381(cred.key),
      },
      req_0: { module: 'Concern.ConcernSystemServer', method: method, param: params },
    };
    const bodyBytes = coda.codec.utf8.encode(JSON.stringify(bodyObj));
    const nonce = coda.crypto.randomBytes(12);
    const sealed = coda.crypto.aes.encrypt(bodyBytes, WEB_GCM_KEY, { mode: 'gcm', iv: nonce, output: 'bytes' });
    const combined = coda.codec.concat(nonce, sealed);
    const url = 'https://u6.y.qq.com/cgi-bin/musics.fcg?' + queryString({
      _: String(Date.now()), encoding: 'ag-1', sign: webSignature(bodyBytes),
    });
    const resp = await coda.net.fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain', Accept: 'application/octet-stream',
        Origin: 'https://y.qq.com', Referer: 'https://y.qq.com/',
        'User-Agent': MAC_CHROME_UA, Cookie: webCookie,
      },
      body: coda.codec.base64.encode(combined),
      cookies: false, timeout: 15000,
    });
    if (resp.status < 200 || resp.status >= 300) throw fail('network', 'HTTP ' + resp.status);
    const rawBytes = await resp.bytes();
    const decoded = new Uint8Array(rawBytes.length);
    for (let i = 0; i < rawBytes.length; i++) decoded[i] = rawBytes[i] ^ WEB_RESP_MASK[i % WEB_RESP_MASK.length];
    const json = parseJSONText(coda.codec.utf8.decode(decoded));
    if (!json) throw fail('invalid-response', 'QQ Music ' + method);
    return checkRPC(json, method);
  }

  // ---------------------------------------------------------------------------
  // Base HTTP helpers (mirrors QQMusicAPI.get / musicu / postForm / operation)

  async function httpGet(url, referer, cookie) {
    const resp = await coda.net.fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': MOBILE_UA,
        Referer: referer || 'https://y.qq.com/',
        Cookie: cookie || 'uin=0; qqmusic_fromtag=66',
      },
      cookies: false, timeout: 20000,
    });
    if (resp.status !== 200) throw fail('network', 'HTTP ' + resp.status);
    const json = parseJSONText(await resp.text());
    if (!json) throw fail('invalid-response', 'QQ JSON decode error');
    return json;
  }

  async function musicu(payload, cookie, timeoutMs, ua) {
    const headers = {
      'Content-Type': 'application/json',
      'User-Agent': ua || MUSICU_UA,
      Referer: 'https://y.qq.com/',
    };
    if (cookie) headers.Cookie = cookie;
    const resp = await coda.net.fetch(MUSICU, {
      method: 'POST', headers: headers,
      body: JSON.stringify(payload), cookies: false, timeout: timeoutMs || 6000,
    });
    if (resp.status !== 200) throw fail('network', 'HTTP ' + resp.status);
    const json = parseJSONText(await resp.text());
    if (!json) throw fail('invalid-response', 'QQ musicu decode error');
    return json;
  }

  async function postForm(url, body, referer, cookie) {
    const resp = await coda.net.fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': MOBILE_UA,
        Referer: referer || 'https://y.qq.com/',
        Cookie: cookie || 'uin=0; qqmusic_fromtag=66',
      },
      body: Object.keys(body).map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(String(body[k]))).join('&'),
      cookies: false, timeout: 20000,
    });
    if (resp.status !== 200) throw fail('network', 'HTTP ' + resp.status);
    const json = parseJSONText(await resp.text());
    if (!json) throw fail('invalid-response', 'QQ form decode error');
    return json;
  }

  async function operation(module, method, param) {
    const json = await musicu({
      comm: { ct: 24, cv: 0, uin: int(uinOf()), g_tk: gtkOf(), platform: 'yqq' },
      req_1: { module: module, method: method, param: param },
    }, makeCookieHeader(cookies, true), 20000);
    const block = json.req_1;
    if (!isObj(block) || !isObj(block.data)) throw fail('invalid-response', 'Missing operation response');
    for (const v of [json.code, block.code, block.data.retCode]) {
      const code = int(v);
      if (v !== undefined && v !== null && code !== 0) throw fail('server', 'QQ 音乐操作失败（' + code + '），请检查登录状态后重试');
    }
    return block.data;
  }

  // ---------------------------------------------------------------------------
  // Model mapping (exact mirror of QQMusicAPI & QQPlatform+Songs)

  function unwrapQQSong(item) {
    if (!isObj(item)) return {};
    if (item.songmid !== undefined || item.mid !== undefined || item.songname !== undefined) return item;
    for (const k of ['songInfo', 'songinfo', 'track_info', 'trackInfo', 'data', 'song']) {
      if (isObj(item[k])) {
        const u = unwrapQQSong(item[k]);
        if (u.songmid !== undefined || u.mid !== undefined || u.songname !== undefined) return u;
      }
    }
    return item;
  }

  function mapSong(item) {
    if (!isObj(item)) return null;
    const mid = str(firstDef(item.songmid, item.mid));
    const sid = int(firstDef(item.songid, item.id));
    if (!mid && sid <= 0) return null;
    const singers = Array.isArray(item.singer) ? item.singer : (Array.isArray(item.songer) ? item.songer : []);
    const artistCredits = [];
    const artistNames = [];
    for (const s of singers) {
      if (!isObj(s)) continue;
      const name = str(s.name);
      if (!name) continue;
      artistNames.push(name);
      const smid = str(firstDef(s.mid, s.singermid));
      artistCredits.push(smid ? { id: smid, name: name } : { name: name });
    }
    const albumDict = isObj(item.album) ? item.album : {};
    const albumName = str(firstDef(albumDict.name, item.albumname, item.albumName));
    const albumMid = str(firstDef(albumDict.mid, item.albummid, item.albumMID));
    const interval = int(item.interval);
    const pay = isObj(item.pay) ? item.pay : {};
    const fee = int(firstDef(item.fee, pay.pay_play, pay.payplay));
    const file = isObj(item.file) ? item.file : {};
    const mediaMid = str(firstDef(file.media_mid, item.strMediaMid, item.media_mid));
    const data = {};
    if (mid) data.qqMid = mid;
    if (mediaMid) data.qqMediaMid = mediaMid;
    if (albumMid) data.qqAlbumMID = albumMid;
    if (sid > 0) data.qqSongId = sid;
    const out = {
      id: mid || String(sid),
      title: str(firstDef(item.songname, item.name)),
      artists: artistCredits.length ? artistCredits : artistNames.join(' / '),
      album: albumMid ? { id: albumMid, name: albumName } : albumName,
      durationMs: interval * 1000,
      fee: fee,
      data: data,
    };
    const cover = photoURL(albumMid);
    if (cover) out.coverUrl = cover;
    return out;
  }

  function mapDissPlaylist(item) {
    if (!isObj(item)) return null;
    const rawName = str(firstDef(item.dirName, item.diss_name, item.dissname, item.name, item.title, item.dissName));
    const dirid = int(firstDef(item.dirid, item.dirId));
    const dissid = int(firstDef(item.dissid, item.diss_id, item.dissId));
    const tid = int(item.tid);
    const trimmed = rawName.trim();
    if (dirid === 201 || (dirid === 0 && ['我喜欢', '我的喜欢', '喜欢的音乐'].includes(trimmed))) {
      return {
        id: String(LIKED_PLAYLIST_ID), title: '我的喜欢', coverUrl: LIKED_COVER,
        trackCount: int(firstDef(item.songNum, item.song_cnt, item.songnum, item.total_song_num)),
        isLiked: true, isOwned: true, isSubscribed: false, data: {},
      };
    }
    if (dissid === 0 && tid === 0 && dirid > 0) return null;
    const id = dissid > 0 ? dissid : (tid > 0 ? tid : (dirid > 0 ? dirid : int(item.id)));
    if (id <= 0 || !trimmed) return null;
    let cover;
    for (const k of ['diss_cover', 'dir_pic_url', 'logo', 'albumPicUrl', 'bigpicUrl', 'picUrl', 'picurl', 'pic_url', 'cover', 'cover_url', 'headurl', 'imgurl']) {
      cover = normalizedQQImageURL(item[k]);
      if (cover) break;
    }
    const count = int(firstDef(item.songNum, item.song_cnt, item.songnum, item.total_song_num, item.song_count));
    const data = {};
    if (dirid > 0) data.qqDirectoryID = dirid;
    const out = { id: String(id), title: trimmed, trackCount: count, data: data };
    if (cover) out.coverUrl = cover;
    return out;
  }

  function mapFeedPlaylist(row) {
    if (!isObj(row) || !isObj(row.basic)) return null;
    const basic = Object.assign({}, row.basic);
    if (isObj(basic.cover)) {
      for (const k of ['default_url', 'big_url', 'medium_url', 'small_url']) {
        if (str(basic.cover[k])) { basic.picurl = basic.cover[k]; break; }
      }
    }
    return mapDissPlaylist(basic);
  }

  function songFields(song) {
    const d = isObj(song && song.data) ? song.data : {};
    const mid = str(d.qqMid) || (song && song.id && !/^-?\d+$/.test(str(song.id)) ? str(song.id) : '');
    const mediaMid = str(d.qqMediaMid);
    const sid = int(firstDef(d.qqSongId, d.songId, /^\d+$/.test(str(song && song.id)) ? song.id : 0));
    return { mid: mid, mediaMid: mediaMid, songId: sid };
  }
  function normalizedAlbumMID(id) {
    const s = str(id);
    if (s.startsWith('qq-album-')) return s.slice(9).split('-')[0] || '';
    return s;
  }

  // ---------------------------------------------------------------------------
  // Search

  function clientSearchURL(keyword, limit, type, page) {
    return SEARCH_BASE + '?' + queryString({ format: 'json', w: keyword, n: String(limit), p: String(Math.max(page || 1, 1)), t: String(type) });
  }

  async function legacySearchSongs(keyword, limit, offset) {
    const pageSize = Math.max(limit || 30, 1);
    const page = Math.floor(Math.max(offset || 0, 0) / pageSize) + 1;
    const json = await httpGet(clientSearchURL(keyword, pageSize, 0, page), 'https://y.qq.com/portal/player.html');
    const list = isObj(json.data) && isObj(json.data.song) && Array.isArray(json.data.song.list) ? json.data.song.list : [];
    const out = [];
    for (const item of list) {
      if (typeof item.songid !== 'number' || typeof item.songmid !== 'string') continue;
      // Preserve Swift searchSongs parity: no qqAlbumMID / qqArtistReferences on legacy client_search_cp
      const singer = Array.isArray(item.singer) ? item.singer : [];
      const artists = singer.map((s) => str(s && s.name)).filter(Boolean).join(' / ');
      const albumMid = str(firstDef(item.albummid, item.albumMID));
      const pay = isObj(item.pay) ? item.pay : {};
      const fee = int(firstDef(item.fee, pay.pay_play, pay.payplay));
      const file = isObj(item.file) ? item.file : {};
      const mediaMid = str(firstDef(file.media_mid, item.strMediaMid, item.media_mid));
      const data = { qqMid: item.songmid, qqSongId: item.songid };
      if (mediaMid) data.qqMediaMid = mediaMid;
      const entry = {
        id: item.songmid, title: str(item.songname), artists: artists,
        album: str(firstDef(item.albumname, item.albumName)),
        durationMs: int(item.interval) * 1000, fee: fee, data: data,
      };
      const cover = photoURL(albumMid);
      if (cover) entry.coverUrl = cover;
      out.push(entry);
    }
    return out;
  }

  async function legacySearchArtists(keyword, limit) {
    try {
      const json = await musicu({
        comm: { ct: 19, cv: 1859, uin: '0', format: 'json' },
        req_1: {
          module: 'music.search.SearchCgiService', method: 'DoSearchForQQMusicDesktop',
          param: { query: keyword, num_per_page: limit, page_num: 1, search_type: 1, grp: 1 },
        },
      });
      const list = nestedArray(json, ['req_1', 'data', 'body', 'singer', 'list']);
      const out = [];
      for (const item of list) {
        const name = str(firstDef(item.singerName, item.name, item.title));
        if (!name) continue;
        const mid = str(firstDef(item.singerMID, item.mid));
        const entry = { id: mid || ('qq-' + int(firstDef(item.singerID, item.id)) + '-' + name), name: name };
        const cover = singerPhotoURL(mid);
        if (cover) entry.coverUrl = cover;
        out.push(entry);
      }
      if (out.length) return out;
    } catch (_) {}
    try {
      const json = await httpGet('https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?format=json&s_from=pc_header&type=1&key=' + encodeURIComponent(keyword));
      const list = isObj(json.data) && isObj(json.data.singer) && Array.isArray(json.data.singer.itemlist) ? json.data.singer.itemlist : [];
      const out = [];
      for (const item of list.slice(0, limit)) {
        const name = str(item.name);
        if (!name) continue;
        const mid = str(item.mid);
        const entry = { id: mid || ('qq-' + str(item.id) + '-' + name), name: name };
        const cover = normalizedQQImageURL(item.pic) || singerPhotoURL(mid);
        if (cover) entry.coverUrl = cover;
        out.push(entry);
      }
      if (out.length) return out;
    } catch (_) {}
    return [];
  }

  async function legacySearchAlbums(keyword, limit) {
    const parse = (items) => {
      const out = [];
      for (const item of items) {
        const name = str(firstDef(item.name, item.albumname, item.albumName));
        if (!name) continue;
        const mid = str(firstDef(item.mid, item.albummid, item.albumMID));
        const singers = Array.isArray(item.singer) ? item.singer : [];
        const artistName = singers.map((s) => str(s && s.name)).filter(Boolean).join(' / ') || str(item.singerName);
        const entry = { id: mid || ('qq-album-' + int(item.id) + '-' + name), title: name, artists: artistName };
        const cover = photoURL(mid);
        if (cover) entry.coverUrl = cover;
        if (typeof item.total === 'number') entry.trackCount = item.total;
        out.push(entry);
      }
      return out;
    };
    try {
      const json = await httpGet(clientSearchURL(keyword, limit, 8, 1), 'https://y.qq.com/portal/player.html');
      const list = isObj(json.data) && isObj(json.data.album) && Array.isArray(json.data.album.list) ? json.data.album.list : [];
      if (list.length) return parse(list);
    } catch (_) {}
    try {
      const json = await musicu({
        comm: { ct: 19, cv: 1859, uin: '0', format: 'json' },
        req_1: {
          module: 'music.search.SearchCgiService', method: 'DoSearchForQQMusicDesktop',
          param: { query: keyword, num_per_page: limit, page_num: 1, search_type: 2, grp: 1 },
        },
      });
      const list = nestedArray(json, ['req_1', 'data', 'body', 'album', 'list']);
      if (list.length) return parse(list);
    } catch (_) {}
    return [];
  }

  async function catalogSearch(keyword, kind, limit, offset) {
    const map = { songs: ['item_song', 0], artists: ['singer', 1], albums: ['item_album', 2], playlists: ['item_songlist', 3] };
    const [listKey, searchType] = map[kind];
    const pageSize = 20;
    let start = (offset || 0) % pageSize;
    let next = Math.floor((offset || 0) / pageSize) + 1;
    let items = [], total;
    const cred = collectionCredentialOf();
    while (items.length < limit) {
      const params = {
        search_id: searchID(), remoteplace: 'search.android.keyboard', query: keyword, search_type: searchType,
        num_per_page: pageSize, page_num: next, highlight: 0, nqc_flag: 0, page_id: 1, grp: 1,
      };
      let data;
      if (cred) {
        data = await collectionOperation('music.search.SearchCgiService', 'DoSearchForQQMusicLite', params, cred);
      } else {
        if (kind === 'songs') params.search_type = 7;
        const json = await musicu({
          comm: { ct: 11, cv: '1003006', v: '1003006', tmeAppID: 'qqmusiclight', nettype: 'NETWORK_WIFI', udid: '0', uid: '0' },
          req_0: { module: 'music.search.SearchCgiService', method: 'DoSearchForQQMusicLite', param: params },
        }, 'tmeLoginType=-1', 6000, 'okhttp/3.14.9');
        const block = json.req_0;
        if (json.code !== 0 || !isObj(block) || block.code !== 0 || !isObj(block.data)) {
          throw fail('invalid-response', 'QQ Music catalog search');
        }
        data = block.data;
      }
      if (!isObj(data.body) || !Array.isArray(data.body[listKey]) || !isObj(data.meta)) {
        throw fail('invalid-response', 'QQ Music catalog search');
      }
      const rows = data.body[listKey];
      total = int(data.meta.sum);
      items = items.concat(rows.slice(start));
      const nextPage = int(data.meta.nextpage);
      if (nextPage <= next || !rows.length) break;
      start = 0;
      next = nextPage;
    }
    const slice = items.slice(0, limit);
    let mapped;
    if (kind === 'songs') mapped = slice.map(mapSong).filter(Boolean);
    else if (kind === 'artists') {
      mapped = slice.map((r) => {
        const mid = str(r.singerMID), name = str(r.singerName);
        if (!mid || !name) return null;
        const e = { id: mid, name: name };
        const cover = normalizedQQImageURL(r.singerPic) || singerPhotoURL(mid);
        if (cover) e.coverUrl = cover;
        return e;
      }).filter(Boolean);
    } else if (kind === 'albums') {
      mapped = slice.map((r) => {
        const mid = str(r.albummid), name = str(r.name);
        if (!mid || !name) return null;
        const e = { id: mid, title: name, artists: str(r.singer) };
        const cover = normalizedQQImageURL(r.pic) || photoURL(mid);
        if (cover) e.coverUrl = cover;
        const cnt = int(r.song_num);
        if (cnt > 0 || r.song_num === 0) e.trackCount = cnt;
        return e;
      }).filter(Boolean);
    } else {
      mapped = slice.map(mapDissPlaylist).filter(Boolean);
    }
    const page = { items: mapped };
    if (total !== undefined) page.total = total;
    return page;
  }

  // ---------------------------------------------------------------------------
  // Playback: detail cache, vkey cache, CDN race & FLAC header probe

  const detailCache = new Map();
  const vkeyCache = new Map();
  const slowHosts = new Map();
  let rememberedHost = null, rememberedHostExpiry = 0;
  let loginValidityCache = null;

  const BR_SPEC = {
    AIM0: { prefix: 'AIM0', ext: 'mflac', encrypted: true,  sizeKey: 'size_master',   tier: 'jymaster' },
    AI00: { prefix: 'AI00', ext: 'flac',  encrypted: false, sizeKey: 'size_master',   tier: 'jymaster' },
    Q0M0: { prefix: 'Q0M0', ext: 'mflac', encrypted: true,  sizeKey: 'size_atmos_2',  tier: 'sky' },
    Q000: { prefix: 'Q000', ext: 'flac',  encrypted: false, sizeKey: 'size_atmos_2',  tier: 'sky' },
    Q0M1: { prefix: 'Q0M1', ext: 'mflac', encrypted: true,  sizeKey: 'size_atmos_51', tier: 'jyeffect' },
    Q001: { prefix: 'Q001', ext: 'flac',  encrypted: false, sizeKey: 'size_atmos_51', tier: 'jyeffect' },
    RS01: { prefix: 'RS01', ext: 'flac',  encrypted: false, sizeKey: 'size_hires',    tier: 'hires' },
    RSM1: { prefix: 'RS01', ext: 'mflac', encrypted: true,  sizeKey: 'size_hires',    tier: 'hires' },
    F000: { prefix: 'F000', ext: 'flac',  encrypted: false, sizeKey: 'size_flac',     tier: 'lossless' },
    F0M0: { prefix: 'F0M0', ext: 'mflac', encrypted: true,  sizeKey: 'size_flac',     tier: 'lossless' },
    M800: { prefix: 'M800', ext: 'mp3',   encrypted: false, sizeKey: 'size_320mp3',   tier: 'exhigh' },
    M500: { prefix: 'M500', ext: 'mp3',   encrypted: false, sizeKey: 'size_128mp3',   tier: 'standard' },
    C400: { prefix: 'C400', ext: 'm4a',   encrypted: false, sizeKey: 'size_96aac',    tier: 'standard' },
  };
  const SIZE_FIELD_BY_BR = {
    AIM0: 'size_master', AI00: 'size_master',
    Q0M0: 'size_atmos_2', Q000: 'size_atmos_2',
    Q0M1: 'size_atmos_51', Q001: 'size_atmos_51',
    RS01: 'size_hires', RSM1: 'size_hires',
    F000: 'size_flac', F0M0: 'size_flac',
    M800: 'size_320mp3', M500: 'size_128mp3', C400: 'size_96aac',
  };
  const QQ_BR_FOR_QUALITY = {
    standard: 'M500', higher: 'M800', exhigh: 'M800', lossless: 'F000',
    hires: 'RS01', jyeffect: 'Q0M1', sky: 'Q0M0', jymaster: 'AIM0',
  };

  function fallbackBRsForQuality(quality, loggedIn) {
    const q = quality || 'jymaster';
    const ladder = [];
    const push = (br) => {
      if (!br || ladder.includes(br)) return;
      if (BR_SPEC[br] && BR_SPEC[br].encrypted && !loggedIn) return;
      ladder.push(br);
    };
    if (q === 'jymaster') {
      push('AIM0'); push('AI00');
      push('RS01'); push('RSM1'); push('F000'); push('F0M0'); push('M800'); push('M500'); push('C400');
    } else if (q === 'sky') {
      push('Q0M0'); push('Q000'); push('Q0M1'); push('Q001');
      push('RS01'); push('RSM1'); push('F000'); push('F0M0'); push('M800'); push('M500'); push('C400');
    } else if (q === 'jyeffect') {
      push('Q0M1'); push('Q001');
      push('RS01'); push('RSM1'); push('F000'); push('F0M0'); push('M800'); push('M500'); push('C400');
    } else if (q === 'hires') {
      push('RS01'); push('RSM1'); push('F000'); push('F0M0'); push('M800'); push('M500'); push('C400');
    } else if (q === 'lossless') {
      push('F000'); push('F0M0'); push('M800'); push('M500'); push('C400');
    } else if (q === 'higher' || q === 'exhigh') {
      push('M800'); push('M500'); push('C400');
    } else {
      push('M500'); push('C400');
    }
    return ladder;
  }

  function qualityOfBR(br, verified, requestedQuality) {
    if (verified) return verified;
    const spec = BR_SPEC[br];
    if (!spec) return null;
    if (requestedQuality === 'sky' && (br === 'Q0M1' || br === 'Q001')) return 'sky';
    return spec.tier;
  }

  function qqCDNBases(sips) {
    const fallbacks = [
      'https://isure.stream.qqmusic.qq.com/',
      'https://dl.stream.qqmusic.qq.com/',
      'https://ws.stream.qqmusic.qq.com/',
      'https://streamoc.music.tc.qq.com/',
    ];
    const out = [], seen = new Set();
    for (const raw of (sips || []).concat(fallbacks)) {
      let base = str(raw).trim();
      if (!base) continue;
      if (!base.startsWith('http://') && !base.startsWith('https://')) base = 'https://' + base;
      if (base.startsWith('http://')) {
        try {
          const u = new URL(base);
          if (!/^[0-9.:]+$/.test(u.hostname)) base = 'https://' + base.slice(7);
        } catch (_) {}
      }
      if (!base.endsWith('/')) base += '/';
      const key = base.toLowerCase();
      if (!seen.has(key)) { seen.add(key); out.push(base); }
    }
    return out;
  }

  function parseFlacTier(bytes) {
    if (!bytes || bytes.length < 42) return null;
    if (bytes[0] !== 0x66 || bytes[1] !== 0x4c || bytes[2] !== 0x61 || bytes[3] !== 0x43) return null;
    let offset = 4;
    while (offset + 4 <= bytes.length) {
      const h = bytes[offset];
      const isLast = (h & 0x80) !== 0;
      const type = h & 0x7f;
      const len = (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3];
      offset += 4;
      if (type === 0 && len >= 18 && offset + 18 <= bytes.length) {
        const b10 = bytes[offset + 10], b11 = bytes[offset + 11], b12 = bytes[offset + 12], b13 = bytes[offset + 13];
        const sr = (b10 << 12) | (b11 << 4) | (b12 >> 4);
        const bd = (((b12 & 0x01) << 4) | (b13 >> 4)) + 1;
        return (sr > 48000 || bd > 16) ? 'hires' : 'lossless';
      }
      offset += len;
      if (isLast) break;
    }
    return null;
  }

  async function songDetail(songmid) {
    const uin = isLoggedIn() ? uinOf() : '0';
    const key = uin + '|' + songmid;
    const cached = detailCache.get(key);
    if (cached && cached.exp > Date.now()) return cached.val;
    try {
      const json = await musicu({
        comm: { ct: 24, cv: 0, uin: uin },
        songinfo: { module: 'music.pf_song_detail_svr', method: 'get_song_detail_yqq', param: { song_mid: songmid } },
      }, isLoggedIn() ? makeCookieHeader(cookies, true) : '');
      const track = isObj(json.songinfo) && isObj(json.songinfo.data) ? json.songinfo.data.track_info : null;
      const file = isObj(track) && isObj(track.file) ? track.file : null;
      if (!file) return null;
      const sizes = {};
      for (const f of ['size_hires', 'size_flac', 'size_320mp3', 'size_128mp3', 'size_96aac']) {
        const n = Number(file[f]);
        if (isFinite(n)) sizes[f] = n;
      }
      if (Array.isArray(file.size_new)) {
        const mapped = [['size_master', 0], ['size_atmos_2', 1], ['size_atmos_51', 2]];
        for (const [key, idx] of mapped) {
          const n = Number(file.size_new[idx]);
          if (isFinite(n)) sizes[key] = n;
        }
      }
      const val = {
        mediaMid: str(file.media_mid).trim() || null,
        duration: typeof track.interval === 'number' ? track.interval : null,
        fileSizes: sizes,
      };
      detailCache.set(key, { val: val, exp: Date.now() + 30 * 60 * 1000 });
      return val;
    } catch (_) {
      return null;
    }
  }

  function definitelyLacks(detail, br) {
    if (!detail || br === 'M500' || br === 'C400') return false;
    const field = SIZE_FIELD_BY_BR[br];
    if (!field) return false;
    const sz = detail.fileSizes[field];
    return sz !== undefined && sz <= 0;
  }

  function playbackError(kind, extra) {
    const map = {
      loginExpired: { weight: 5, definite: false, code: 'auth-required', msg: '登录已失效，请重新登录' },
      loginUnrecognized: { weight: 5, definite: false, code: 'auth-required', msg: '登录未被识别，请重新登录后再试' },
      needsMembership: { weight: 4, definite: true, code: 'membership-required', msg: '当前账号没有播放权限（需会员、购买专辑或无版权）' },
      needsLogin: { weight: 4, definite: true, code: 'auth-required', msg: '需要登录会员账号' },
      refused: { weight: 3, definite: true, code: 'no-stream', msg: '播放请求被拒绝（' + extra + '）' },
      fileMissing: { weight: 2, definite: true, code: 'no-stream', msg: '音频节点上没有这首歌的文件' },
      http: { weight: 1, definite: false, code: 'network', msg: '播放接口响应异常（HTTP ' + extra + '）' },
      invalidResponse: { weight: 1, definite: false, code: 'invalid-response', msg: '播放接口返回了无法识别的数据' },
    };
    return Object.assign({ kind: kind }, map[kind]);
  }
  function moreTelling(a, b) {
    if (!a) return b;
    if (!b) return a;
    return b.weight > a.weight ? b : a;
  }

  async function probeAudioURL(url) {
    try {
      const resp = await coda.net.fetch(url, {
        method: 'GET',
        headers: { Range: 'bytes=0-2047', 'User-Agent': FIREFOX_UA, Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com' },
        cookies: false, timeout: 6000,
      });
      if ([403, 404, 410, 451].includes(resp.status)) return { kind: 'forbidden' };
      if (resp.status !== 200 && resp.status !== 206) return { kind: 'indeterminate' };
      const ct = (resp.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/html') || ct.includes('application/json')) return { kind: 'forbidden' };
      const bytes = await resp.bytes();
      if (!bytes || !bytes.length) return { kind: 'indeterminate' };
      return { kind: 'playable', header: bytes.slice(0, 2048) };
    } catch (_) {
      return { kind: 'indeterminate' };
    }
  }

  function fileOfURL(address) {
    try {
      const p = new URL(address).pathname;
      return p.slice(p.lastIndexOf('/') + 1);
    } catch (_) { return address; }
  }

  function refusedFiles(outcomes, candidates) {
    const refusals = {}, hostCount = {};
    for (const c of candidates) hostCount[c.file] = (hostCount[c.file] || 0) + 1;
    for (const o of outcomes) if (o.kind === 'forbidden') refusals[o.candidate.file] = (refusals[o.candidate.file] || 0) + 1;
    const out = new Set();
    for (const f of Object.keys(refusals)) if (refusals[f] >= Math.min(2, hostCount[f] || 1)) out.add(f);
    return out;
  }

  async function raceProbes(candidates) {
    if (!candidates.length) return { winner: null, outcomes: [] };
    return new Promise((resolve) => {
      const outcomes = [];
      const answered = new Set();
      const files = new Set(candidates.map((c) => c.file));
      let settled = false, deadlineTimer = null;
      const done = (winner) => {
        if (settled) return;
        settled = true;
        if (deadlineTimer) clearTimeout(deadlineTimer);
        resolve({ winner: winner, outcomes: outcomes });
      };
      candidates.forEach((cand, idx) => {
        probeAudioURL(cand.address).then((probe) => {
          if (settled) return;
          answered.add(idx);
          if (probe.kind === 'playable') { done({ candidate: cand, probe: probe }); return; }
          outcomes.push({ candidate: cand, kind: probe.kind });
          if (answered.size === candidates.length) { done(null); return; }
          if (probe.kind === 'forbidden' && !deadlineTimer) {
            const ref = refusedFiles(outcomes, candidates);
            let allRefused = true;
            for (const f of files) if (!ref.has(f)) { allRefused = false; break; }
            if (allRefused) {
              deadlineTimer = setTimeout(() => {
                const now = Date.now();
                candidates.forEach((c, i) => {
                  if (!answered.has(i) && c.base) slowHosts.set(c.base, now + 10 * 60 * 1000);
                });
                done(null);
              }, 1000);
            }
          }
        });
      });
    });
  }

  async function vkeyResult(songmid, mediaMid, br) {
    const spec = BR_SPEC[br] || { prefix: br, ext: (br.startsWith('F') || br === 'RS01') ? 'flac' : (br.startsWith('C') ? 'm4a' : 'mp3'), encrypted: false };
    const loggedIn = isLoggedIn();
    const uin = loggedIn ? uinOf() : '0';
    const loginKey = loggedIn ? loginKeyOf() : '';
    const guid = deviceGuid();
    const prefix = spec.prefix;
    const ext = spec.ext;
    const pref = mediaMid || songmid;
    const filenames = [];
    for (const fn of [prefix + songmid + pref + '.' + ext, prefix + pref + '.' + ext, prefix + songmid + songmid + '.' + ext, prefix + songmid + '.' + ext]) {
      if (!filenames.includes(fn)) filenames.push(fn);
    }
    const comm = { uin: int(uin), format: 'json', ct: loginKey ? 19 : 24, cv: 0, g_tk: gtkOf() };
    if (loginKey) comm.authst = loginKey;
    if (spec.encrypted) comm.tmeAppID = 'qqmusic';
    const payload = {
      comm: comm,
      req: { module: 'CDN.SrfCdnDispatchServer', method: 'GetCdnDispatch', param: { guid: guid, calltype: 0, userip: '' } },
      req_0: spec.encrypted ? {
        module: 'music.vkey.GetEVkey', method: 'CgiGetEVkey',
        param: {
          filename: filenames, guid: guid,
          songmid: filenames.map(() => songmid), songtype: filenames.map(() => 1),
          uin: uin, loginflag: loggedIn ? 1 : 0, platform: '20',
        },
      } : {
        module: 'vkey.GetVkeyServer', method: 'CgiGetVkey',
        param: {
          filename: filenames, guid: guid,
          songmid: filenames.map(() => songmid), songtype: filenames.map(() => 0),
          uin: uin, loginflag: loggedIn ? 1 : 0, platform: '20',
        },
      },
    };
    const cookieHeader = loggedIn ? makeCookieHeader(cookies, true) : 'uin=0; qqmusic_fromtag=66';
    const resp = spec.encrypted
      ? await coda.net.fetch(MUSICU, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': FIREFOX_UA, Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com',
            Cookie: cookieHeader,
          },
          body: JSON.stringify(payload),
          cookies: false, timeout: 8000,
        })
      : await coda.net.fetch(MUSICU + '?format=json&data=' + encodeURIComponent(JSON.stringify(payload)), {
          method: 'GET',
          headers: {
            'User-Agent': FIREFOX_UA, Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com',
            Cookie: cookieHeader,
          },
          cookies: false, timeout: 8000,
        });
    if (resp.status !== 200) return { resource: null, refusal: playbackError('http', resp.status), loginIgnored: false };
    const json = parseJSONText(await resp.text());
    if (!json) return { resource: null, refusal: playbackError('invalidResponse'), loginIgnored: false };
    const req = isObj(json.req_0) ? json.req_0 : null;
    for (const c of [int(json.code), int(req && req.code)]) {
      if (c !== 0) {
        const exp = EXPIRED_CODES.has(c);
        return { resource: null, refusal: exp && loggedIn ? playbackError('loginExpired') : playbackError('refused', c), loginIgnored: exp && loggedIn };
      }
    }
    const reqData = req && isObj(req.data) ? req.data : null;
    const infos = reqData && Array.isArray(reqData.midurlinfo) ? reqData.midurlinfo : null;
    if (!infos) return { resource: null, refusal: playbackError('invalidResponse'), loginIgnored: false };
    const playable = infos.filter((i) => isObj(i) && str(i.purl));
    if (!playable.length) {
      const code = infos.map((i) => int(i && i.result)).find((c) => c !== 0) || 0;
      const echoed = reqData.uin !== undefined ? str(reqData.uin) : null;
      const ignored = loggedIn && !!loginKey && (echoed === '' || echoed === '0');
      const ref = ignored ? playbackError('loginUnrecognized') : ((code === 0 || code === 104003) ? playbackError(loggedIn ? 'needsMembership' : 'needsLogin') : playbackError('refused', code));
      return { resource: null, refusal: ref, loginIgnored: ignored };
    }

    const now = Date.now();
    for (const [k, exp] of slowHosts.entries()) if (exp <= now) slowHosts.delete(k);
    const allBases = qqCDNBases(Array.isArray(reqData.sip) ? reqData.sip : []);
    const activeBases = allBases.filter((b) => !slowHosts.has(b));
    const cdnBases = activeBases.length ? activeBases : allBases;

    const candidates = [];
    for (const info of playable) {
      const purl = str(info.purl);
      const ekey = str(info.ekey).trim();
      const title = str(firstDef(info.quality_name, info.qualityName, reqData.quality_name, reqData.qualityName)) || undefined;
      if (purl.startsWith('http')) {
        candidates.push({ base: null, address: purl, file: fileOfURL(purl), title: title, ekey: ekey });
        continue;
      }
      const suffix = purl.startsWith('/') ? purl.slice(1) : purl;
      for (const base of cdnBases) {
        const addr = base + suffix;
        candidates.push({ base: base, address: addr, file: fileOfURL(addr), title: title, ekey: ekey });
      }
    }
    if (!candidates.length) return { resource: null, refusal: playbackError('invalidResponse'), loginIgnored: false };

    const checksPlainFlac = !spec.encrypted && (br === 'RS01' || br === 'F000');
    const isEncryptedCandidate = (cand) => spec.encrypted || !!cand.ekey || /\.(mflac\d?|mgg\d?|mmp4)$/i.test(cand.file);
    const makeResource = (cand, probe) => {
      if (cand.base) { rememberedHost = cand.base; rememberedHostExpiry = Date.now() + 30 * 60 * 1000; }
      const enc = isEncryptedCandidate(cand);
      const vq = (!enc && checksPlainFlac) ? parseFlacTier(probe.header) : null;
      return {
        url: cand.address, title: cand.title, verified: true, verifiedQuality: vq,
        encryption: enc ? { scheme: 'qmc', key: cand.ekey || '' } : undefined,
      };
    };

    let remaining = candidates, outcomes = [];
    if (rememberedHost && rememberedHostExpiry > Date.now() && candidates.some((c) => c.base === rememberedHost)) {
      const first = candidates.filter((c) => c.base === rememberedHost);
      remaining = candidates.filter((c) => c.base !== rememberedHost);
      const race = await raceProbes(first);
      if (race.winner) return { resource: makeResource(race.winner.candidate, race.winner.probe), refusal: null, loginIgnored: false };
      rememberedHost = null;
      outcomes = outcomes.concat(race.outcomes);
    }
    const race = await raceProbes(remaining);
    if (race.winner) return { resource: makeResource(race.winner.candidate, race.winner.probe), refusal: null, loginIgnored: false };
    outcomes = outcomes.concat(race.outcomes);
    const ref = refusedFiles(outcomes, candidates);
    const fb = candidates.find((c) => !ref.has(c.file));
    if (!fb) return { resource: null, refusal: playbackError('fileMissing'), loginIgnored: false };
    const fbEnc = isEncryptedCandidate(fb);
    return {
      resource: {
        url: fb.address, title: fb.title, verified: false, verifiedQuality: null,
        encryption: fbEnc ? { scheme: 'qmc', key: fb.ekey || '' } : undefined,
      },
      refusal: null, loginIgnored: false,
    };
  }

  async function vkeyResource(songmid, mediaMid, br) {
    const key = uinOf() + '|' + loginKeyOf() + '|' + songmid + '|' + mediaMid + '|' + br;
    const hit = vkeyCache.get(key);
    if (hit && hit.exp > Date.now()) return hit.val;
    const answer = await vkeyResult(songmid, mediaMid, br);
    const ttl = answer.resource ? (answer.resource.verified ? 10 * 60 * 1000 : 0) : (answer.refusal && answer.refusal.definite ? 60 * 1000 : 0);
    if (ttl > 0) vkeyCache.set(key, { val: answer, exp: Date.now() + ttl });
    return answer;
  }

  async function playbackOnce(songmid, mediaMid, quality) {
    let detail = null, detailPromise = null;
    if (!mediaMid) detail = await songDetail(songmid);
    else detailPromise = songDetail(songmid);
    const resolvedMid = mediaMid || (detail && detail.mediaMid) || songmid;
    const reqQuality = quality || 'jymaster';
    let best = null, refusal = null, loginIgnored = false, lastError = null, failures = 0, firstTried = false;
    for (const br of fallbackBRsForQuality(reqQuality, isLoggedIn())) {
      if (firstTried && detailPromise) { detail = await detailPromise; detailPromise = null; }
      if (definitelyLacks(detail, br)) continue;
      firstTried = true;
      let answer;
      try { answer = await vkeyResource(songmid, resolvedMid, br); }
      catch (e) { lastError = e; failures++; if (failures >= 2) break; continue; }
      if (!answer.resource) {
        refusal = moreTelling(refusal, answer.refusal);
        loginIgnored = loginIgnored || answer.loginIgnored;
        continue;
      }
      const q = qualityOfBR(br, answer.resource.verifiedQuality, reqQuality);
      const cand = {
        url: answer.resource.url, br: br, quality: q, title: answer.resource.title,
        encryption: answer.resource.encryption,
      };
      const rank = TIERS.indexOf(q), bestRank = best ? TIERS.indexOf(best.quality) : -1;
      if (!best || rank > bestRank) best = cand;
      if (br === 'RS01' && !answer.resource.encryption && q !== 'hires') continue;
      if (br === 'F000' && !answer.resource.encryption && q !== 'lossless' && q !== 'hires') continue;
      return { result: best, refusal: null, loginIgnored: false };
    }
    if (!best && !refusal && lastError) throw lastError;
    return { result: best, refusal: best ? null : refusal, loginIgnored: loginIgnored };
  }

  async function sessionValidity(cred) {
    if (!cred) return 'invalid';
    try {
      const dev = await readyDevice();
      await collectionRPC(dev, 'music.individuation.ListenReportSvr', 'GetRank', { type: 1, uin: '', version: 'v2', token: '' }, cred);
      return 'valid';
    } catch (e) {
      if (e && e.code === 'auth-required') return 'invalid';
      return 'unknown';
    }
  }

  async function playback(songmid, mediaMid, quality) {
    const first = await playbackOnce(songmid, mediaMid, quality);
    if (first.result || !first.loginIgnored) return first;
    let reason = first.refusal;
    if (reason && reason.kind === 'loginUnrecognized') {
      const cred = collectionCredentialOf();
      let validity;
      if (loginValidityCache && loginValidityCache.key === (cred && cred.key) && loginValidityCache.exp > Date.now()) {
        validity = loginValidityCache.val;
      } else {
        validity = await sessionValidity(cred);
        if (validity !== 'unknown' && cred) loginValidityCache = { key: cred.key, val: validity, exp: Date.now() + 5 * 60 * 1000 };
      }
      if (validity === 'valid') return { result: null, refusal: playbackError('needsMembership') };
      if (validity === 'invalid') reason = playbackError('loginExpired');
      else return first;
    }
    if (Date.now() - playbackRenewalAt >= PLAYBACK_RENEWAL_INTERVAL_MS) {
      playbackRenewalAt = Date.now();
      if (await renewCredential(true)) return playbackOnce(songmid, mediaMid, quality);
    }
    return { result: null, refusal: reason };
  }

  // ---------------------------------------------------------------------------
  // Lyrics & Comments

  function decodeEntities(text) {
    return String(text || '')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  function isQQInstrumental(text) {
    const lines = String(text || '').split(/\r?\n/).filter((line) => line.trim().length > 0);
    return lines.length <= 10 && lines.some((line) => line.indexOf('没有填词的纯音乐') >= 0 || line.indexOf('纯音乐，请欣赏') >= 0);
  }

  function cleanTranslation(text) {
    if (!text) return undefined;
    const cleaned = String(text)
      .split(/\r?\n/)
      .filter((line) => line.replace(/\[[^\]]*\]/g, '').trim() !== '//')
      .join('\n');
    return /\[\d{1,3}:\d{2}/.test(cleaned) ? cleaned : undefined;
  }

  function decodeQQLyricPayload(val, base64Encoded) {
    if (typeof val !== 'string' || !val) return '';
    if (!base64Encoded) return decodeEntities(val);
    // QRC remains encrypted hex even when crypt=0.
    try {
      const decrypted = coda.decrypt.lyrics('qrc', val);
      if (typeof decrypted === 'string' && decrypted) return decrypted;
    } catch (_) {}
    try {
      const bytes = coda.codec.base64.decode(val);
      const text = coda.codec.utf8.decode(bytes);
      if (text) return decodeEntities(text);
    } catch (_) {}
    return '';
  }

  function readableTranslation(val) {
    if (typeof val !== 'string' || !val) return undefined;
    let decoded = val;
    try {
      const bytes = coda.codec.base64.decode(val);
      const t = coda.codec.utf8.decode(bytes);
      if (t) decoded = t;
    } catch (_) {}
    return cleanTranslation(decodeEntities(decoded));
  }

  async function qqPlayLyricInfo(songId, mid, requestsQRC) {
    const body = {
      comm: { ct: 11, cv: '1003006', uin: 0, tmeAppID: 'qqmusiclight' },
      req_0: {
        module: 'music.musichallSong.PlayLyricInfo',
        method: 'GetPlayLyricInfo',
        param: {
          songID: songId, songMID: mid, crypt: 1, ct: 19, cv: 2111,
          trans: 1, roma: 0, qrc: requestsQRC ? 1 : 0,
          qrc_t: 0, lrc_t: 0, trans_t: 0, type: 0,
        },
      },
    };
    const url = 'https://u.y.qq.com/cgi-bin/musicu.fcg?data=' + encodeURIComponent(JSON.stringify(body));
    const json = await httpGet(url, 'https://y.qq.com/');
    if (int(json.code) !== 0 || !isObj(json.req_0) || int(json.req_0.code) !== 0 || !isObj(json.req_0.data)) {
      throw fail('invalid-response', 'QQ 音乐歌词返回异常');
    }
    return json.req_0.data;
  }

  async function getLyrics(song) {
    const f = songFields(song);
    if (!f.mid) throw fail('not-found', 'QQ 音乐歌曲缺少 songmid');
    if (f.songId > 0) {
      for (const requestsQRC of [true, false]) {
        try {
          const payload = await qqPlayLyricInfo(f.songId, f.mid, requestsQRC);
          const text = decodeQQLyricPayload(payload.lyric, true);
          if (!text) continue;
          if (isQQInstrumental(text)) return { instrumental: true };
          const trans = cleanTranslation(decodeQQLyricPayload(payload.trans, true));
          const looksQRC = requestsQRC && (text.indexOf('<Lyric_1') >= 0 || /\[\d+,\d+\]/.test(text));
          if (looksQRC) {
            let fallbackLRC;
            try {
              const fallback = await qqPlayLyricInfo(f.songId, f.mid, false);
              const lrcText = decodeQQLyricPayload(fallback.lyric, true);
              if (/\[\d{1,3}:\d{2}/.test(lrcText)) fallbackLRC = lrcText;
            } catch (_) {}
            const out = { main: { format: 'qrc', encrypted: false, text: text } };
            if (fallbackLRC) out.lrc = fallbackLRC;
            if (trans) out.translation = trans;
            return out;
          }
          if (/\[\d{1,3}:\d{2}/.test(text)) {
            const out = { lrc: text };
            if (trans) out.translation = trans;
            return out;
          }
        } catch (_) {}
      }
    }
    const json = await httpGet(
      'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=' + encodeURIComponent(f.mid) + '&format=json&nobase64=1&g_tk=5381&platform=yqq',
      'https://c.y.qq.com/'
    );
    const original = decodeEntities(typeof json.lyric === 'string' ? json.lyric : '');
    if (isQQInstrumental(original)) return { instrumental: true };
    let trans = readableTranslation(json.trans);
    if (!trans) {
      try {
        const data = await operation('music.musichallSong.PlayLyricInfo', 'GetPlayLyricInfo', {
          songMID: f.mid, songName: '', singerName: '', albumName: '', interval: 0, crypt: 0,
          ct: 19, cv: 2111, lrc_t: 0, qrc: 0, qrc_t: 0, roma: 0, roma_t: 0, trans: 1, trans_t: 0, type: 0,
        });
        trans = readableTranslation(data.trans);
      } catch (_) {}
    }
    const out = { lrc: original };
    if (trans) out.translation = trans;
    return out;
  }

  function decodeCommentEmoji(raw) {
    return String(raw || '').replace(/\[em\](e\d+)\[\/em\]/g, (_, code) => COMMENT_EMOJIS[code] || '');
  }

  async function getComments(song, sort, offset, limit) {
    const f = songFields(song);
    const pagenum = Math.floor((offset || 0) / Math.max(1, limit || 25));
    const json = await postForm('https://c.y.qq.com/base/fcgi-bin/fcg_global_comment_h5.fcg?format=json&cid=205360772&reqtype=2', {
      biztype: 1, topid: f.songId, LoginUin: 0, cmd: 8,
      pagenum: Math.max(pagenum, 0), pagesize: Math.min(Math.max(limit || 25, 1), 25),
    });
    const hot = pagenum === 0 && isObj(json.hot_comment) && Array.isArray(json.hot_comment.commentlist) ? json.hot_comment.commentlist : [];
    const normal = isObj(json.comment) && Array.isArray(json.comment.commentlist) ? json.comment.commentlist : [];
    const total = isObj(json.comment) ? int(json.comment.commenttotal) : 0;
    const seen = new Set(), comments = [];
    for (const item of hot.concat(normal)) {
      const key = str(item.rootcommentid) + '_' + str(item.commentid);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const content = decodeCommentEmoji(str(item.rootcommentcontent)).replace(/\\n/g, '\n');
      if (!content) continue;
      let nick = str(item.nick) || str(item.rootcommentnick);
      if (nick.startsWith('@')) nick = nick.slice(1);
      const avatar = str(item.avatarurl);
      const t = Number(item.time) || 0;
      const user = { nickname: nick };
      if (avatar) user.avatarUrl = avatar;
      comments.push({
        id: key, content: content, time: t > 0 ? t * 1000 : Date.now(),
        likedCount: int(item.praisenum), user: user,
      });
    }
    return { comments: comments, hotComments: comments, total: total, hasMore: comments.length > 0 && (offset || 0) + comments.length < total };
  }

  // ---------------------------------------------------------------------------
  // Charts, Recommendations, Home, Browse & Explore

  function isNonSongTopList(id, name) {
    if (id === 201 || id === 75) return true;
    const low = name.toLowerCase();
    return low.includes('mv') || name.includes('有声') || name.includes('电台');
  }

  async function topLists() {
    const json = await httpGet('https://c.y.qq.com/v8/fcg-bin/fcg_myqq_toplist.fcg?format=json');
    const data = isObj(json.data) ? json.data : json;
    const list = Array.isArray(data.topList) ? data.topList : [];
    const out = [];
    for (const item of list) {
      if (typeof item.id !== 'number') continue;
      const name = str(firstDef(item.topTitle, item.title));
      if (isNonSongTopList(item.id, name)) continue;
      const entry = { id: String(item.id), title: name, type: 'chart' };
      const cover = normalizedQQImageURL(item.picUrl);
      if (cover) entry.coverUrl = cover;
      out.push(entry);
    }
    return out;
  }

  async function topListSongs(topid, limit) {
    const json = await httpGet('https://c.y.qq.com/v8/fcg-bin/fcg_v8_toplist_cp.fcg?format=json&page=detail&type=top&topid=' + topid + '&song_begin=0&song_num=' + (limit || 100));
    const list = Array.isArray(json.songlist) ? json.songlist : [];
    return list.map((item) => mapSong(isObj(item.data) ? item.data : item)).filter(Boolean);
  }

  function toplistMovement(raw) {
    const rank = int(raw.rank), type = int(raw.rankType);
    if (rank <= 0 || raw.rankType === undefined) return {};
    const val = str(raw.rankValue);
    if (type === 1 || type === 2) {
      if (!/^\d+$/.test(val)) return {};
      const delta = parseInt(val, 10);
      const prev = type === 1 ? rank + delta : rank - delta;
      return prev > 0 ? { previousRank: prev } : {};
    }
    if (type === 3) return { previousRank: rank };
    if (type === 4) return { previousRank: 0 };
    if (type === 6) {
      const ratio = Number(val.replace(/%/g, ''));
      return isFinite(ratio) ? { growthRatio: ratio } : {};
    }
    return {};
  }

  async function topListEntries(topid, limit) {
    const payload = await operation('musicToplist.ToplistInfoServer', 'GetDetail', { topid: topid, offset: 0, num: limit || 10 });
    const ranks = isObj(payload.data) && Array.isArray(payload.data.song) ? payload.data.song : [];
    const infos = Array.isArray(payload.songInfoList) ? payload.songInfoList : [];
    const byId = new Map();
    for (const raw of infos) {
      const s = mapSong(raw);
      if (s && s.data && s.data.qqSongId && !byId.has(s.data.qqSongId)) byId.set(s.data.qqSongId, s);
    }
    const out = [];
    for (const r of ranks) {
      const s = byId.get(int(r.songId));
      if (!s) continue;
      out.push(Object.assign({ song: s }, toplistMovement(r)));
    }
    return out;
  }

  async function discoveryPlaylists(limit) {
    const fields = { From: 0, Size: Math.min(60, limit || 30) };
    const cred = collectionCredentialOf();
    const data = cred
      ? await collectionOperation('music.playlist.PlaylistSquare', 'GetRecommendFeed', fields, cred)
      : await operation('music.playlist.PlaylistSquare', 'GetRecommendFeed', fields);
    return (Array.isArray(data.List) ? data.List : []).map((e) => mapFeedPlaylist(e && e.Playlist)).filter(Boolean);
  }

  async function hotPlaylists(limit) {
    const lim = Math.max(1, limit || 18);
    try {
      const resp = await coda.net.fetch('https://y.qq.com/', {
        method: 'GET', headers: { 'User-Agent': MOBILE_UA, Referer: 'https://y.qq.com/' }, cookies: false, timeout: 20000,
      });
      if (resp.status === 200) {
        const html = await resp.text();
        const re = /"imgurl"\s*:\s*"([^"]+)".*?"dissname"\s*:\s*"([^"]*)".*?"listennum"\s*:\s*([0-9]+).*?"dissid"\s*:\s*([0-9]+)/gs;
        const out = [], seen = new Set();
        let m;
        while ((m = re.exec(html)) !== null) {
          const id = int(m[4]);
          const name = decodeJSONStringValue(m[2]).trim();
          if (id <= 0 || !name || seen.has(id)) continue;
          seen.add(id);
          const entry = { id: String(id), title: name, trackCount: int(m[3]) };
          const cover = normalizedQQImageURL(decodeJSONStringValue(m[1]));
          if (cover) entry.coverUrl = cover;
          out.push(entry);
          if (out.length >= lim) break;
        }
        if (out.length) return out;
      }
    } catch (_) {}
    const json = await musicu({
      comm: { ct: 24, cv: 0 },
      req_1: { module: 'music.srfDissInfo.RecommendPlaylist', method: 'GetRecommendPlaylist', param: { uin: 0, lastDissid: 0, songtype: 1, scene: 0 } },
    });
    return nestedArray(json, ['req_1', 'data', 'v_playlist']).map((item) => {
      const id = int(firstDef(item.tid, item.id));
      if (id <= 0) return null;
      const entry = { id: String(id), title: str(item.title), trackCount: int(item.songnum) };
      const cover = normalizedQQImageURL(item.cover) || normalizedQQImageURL(item.pic_url);
      if (cover) entry.coverUrl = cover;
      return entry;
    }).filter(Boolean).slice(0, lim);
  }

  async function recommendedPlaylists(limit) {
    try {
      const feed = await discoveryPlaylists(limit || 30);
      if (feed.length) return feed;
    } catch (_) {}
    return hotPlaylists(limit || 30);
  }

  async function recommendSongsGuest(limit) {
    const lim = limit || 30;
    const per = Math.max(8, Math.floor((lim + 2) / 3));
    const songs = [], seen = new Set();
    for (const topid of [26, 27, 62]) {
      try {
        for (const s of await topListSongs(topid, per)) {
          if (!seen.has(s.id)) { seen.add(s.id); songs.push(s); }
        }
      } catch (_) {}
    }
    return songs.slice(0, lim);
  }

  async function guessYouLike(poolID) {
    const cred = requireCollectionCred();
    const params = poolID ? { id: 99, num: 5, ext: { scene_id: poolID } } : { id: 99, firstplay: 1, num: 15 };
    const data = await collectionOperation('music.radioProxy.MbTrackRadioSvr', 'get_radio_track', params, cred);
    if (!Array.isArray(data.tracks)) throw fail('invalid-response', 'QQ Music recommendations');
    return data.tracks.map((r) => mapSong(unwrapQQSong(r))).filter(Boolean);
  }

  async function newSongs() {
    const data = await operation('newsong.NewSongServer', 'get_new_song_info', { type: 5 });
    if (!Array.isArray(data.songlist)) throw fail('invalid-response', 'QQ Music new songs');
    return data.songlist.map((r) => mapSong(unwrapQQSong(r))).filter(Boolean);
  }

  async function radios() {
    const cred = requireCollectionCred();
    const data = await collectionOperation('pf.radiosvr', 'GetRadiolist', { uin: cred.id }, cred);
    const groups = Array.isArray(data.radio_list) ? data.radio_list : [];
    const seen = new Set(), out = [];
    for (const g of groups) {
      for (const row of (Array.isArray(g && g.list) ? g.list : [])) {
        const id = int(row && row.id), name = str(row && row.title);
        if (id <= 0 || !name || seen.has(id)) continue;
        seen.add(id);
        const entry = { id: String(id), title: name, type: 'radio', data: { isQQRadio: true } };
        const cover = normalizedQQImageURL(row.pic_url);
        if (cover) entry.coverUrl = cover;
        out.push(entry);
      }
    }
    return out;
  }

  async function radioSongs(id) {
    if (id === 99) return guessYouLike();
    const cred = requireCollectionCred();
    const data = await collectionOperation('pf.radiosvr', 'GetRadiosonglist', { id: id, firstplay: 0, num: 9 }, cred);
    if (!Array.isArray(data.track_list)) throw fail('invalid-response', 'QQ Music radio songs');
    return data.track_list.map((r) => mapSong(unwrapQQSong(r))).filter(Boolean);
  }

  // ---------------------------------------------------------------------------
  // Library, Catalog, Cloud & Writes

  async function libraryCredential() {
    const cred = collectionCredentialOf();
    if (!cred || cred.encryptedID) return cred;
    try {
      const json = await httpGet('https://c.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg?cid=205360838&ct=20&userid=0&reqfrom=1&reqtype=0&format=json', 'https://y.qq.com/', cred.cookie);
      const enc = isObj(json.data) && isObj(json.data.creator) ? str(json.data.creator.encrypt_uin) : '';
      if (int(json.code) === 0 && enc) return Object.assign({}, cred, { encryptedID: enc });
    } catch (_) {}
    return cred;
  }

  async function ownedPlaylistRows(cred) {
    const data = await collectionOperation('music.musicasset.PlaylistBaseRead', 'GetPlaylistByUin', { uin: cred.id }, cred);
    if (!Array.isArray(data.v_playlist)) throw fail('invalid-response', 'QQ Music created playlists');
    return data.v_playlist;
  }

  async function ownedSongs(tid, dirID, limit, cred) {
    const result = [], seen = new Set();
    let offset = 0;
    const lim = limit || 100000;
    while (result.length < lim) {
      const data = await collectionOperation('music.srfDissInfo.DissInfo', 'CgiGetDiss', {
        disstid: tid, dirid: dirID, tag: true, song_begin: offset, song_num: Math.min(lim - result.length, 100),
        userinfo: true, orderlist: true, enc_host_uin: cred.encryptedID,
      }, cred);
      if (!Array.isArray(data.songlist)) throw fail('invalid-response', 'QQ Music owned playlist songs');
      const page = data.songlist.map((r) => mapSong(unwrapQQSong(r))).filter((s) => s && !seen.has(s.id));
      for (const s of page) { seen.add(s.id); result.push(s); }
      offset += data.songlist.length;
      if (int(data.hasmore) !== 1) break;
      if (!page.length) throw fail('invalid-response', 'QQ Music repeated owned playlist page');
    }
    return result.slice(0, lim);
  }

  async function userPlaylists() {
    if (!isLoggedIn()) return [];
    const playlists = [], seen = new Set();
    const uid = uinOf();
    const append = (item, owned) => {
      const pl = mapDissPlaylist(item);
      if (!pl || seen.has(pl.id)) return;
      const text = pl.title + ' ' + str(item.hostname);
      if (text.toLowerCase().includes('qzone') || text.includes('空间') || text.includes('背景音乐')) return;
      seen.add(pl.id);
      pl.isOwned = owned;
      if (owned) pl.ownerId = uid;
      pl.isSubscribed = !owned;
      playlists.push(pl);
    };

    const cred = await libraryCredential();
    if (cred && cred.encryptedID) {
      (await ownedPlaylistRows(cred)).forEach((r) => append(r, true));
      let offset = 0;
      for (let i = 0; i < 100; i++) {
        const data = await collectionOperation('music.musicasset.PlaylistFavRead', 'CgiGetPlaylistFavInfo', { uin: cred.encryptedID, offset: offset, size: 100 }, cred);
        if (!Array.isArray(data.v_list)) throw fail('invalid-response', 'QQ Music favorite playlists');
        const prev = playlists.length;
        data.v_list.forEach((r) => append(r, false));
        offset += data.v_list.length;
        if (int(data.hasmore) !== 1) break;
        if (playlists.length === prev) break;
      }
    } else {
      if (cred) {
        try { (await ownedPlaylistRows(cred)).forEach((r) => append(r, true)); } catch (_) {}
      }
      const ck = makeCookieHeader(cookies, false) || makeCookieHeader(cookies, true);
      for (const lu of playlistIdentityCandidates().filter((v) => v && v !== '0')) {
        try {
          const created = await httpGet('https://c.y.qq.com/rsc/fcgi-bin/fcg_user_created_diss?hostUin=0&hostuin=' + lu + '&sin=0&size=200&g_tk=' + gtkOf() + '&loginUin=' + lu + '&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0', 'https://y.qq.com/portal/profile.html', ck);
          const list = (isObj(created.data) && Array.isArray(created.data.disslist) ? created.data.disslist : created.disslist) || [];
          if (list.length) { list.forEach((r) => append(r, true)); break; }
        } catch (_) {}
      }
      for (const lu of playlistIdentityCandidates().filter((v) => v && v !== '0')) {
        try {
          const col = await httpGet('https://c.y.qq.com/fav/fcgi-bin/fcg_get_profile_order_asset.fcg?ct=20&cid=205360956&userid=' + lu + '&reqtype=3&sin=0&ein=80&g_tk=' + gtkOf(), 'https://y.qq.com/portal/profile.html', ck);
          const list = (isObj(col.data) && Array.isArray(col.data.cdlist) ? col.data.cdlist : col.cdlist) || [];
          if (list.length) { list.forEach((r) => append(r, false)); break; }
        } catch (_) {}
      }
    }

    if (!seen.has(String(LIKED_PLAYLIST_ID))) {
      playlists.unshift({
        id: String(LIKED_PLAYLIST_ID), title: '我的喜欢', coverUrl: LIKED_COVER,
        trackCount: 0, isLiked: true, isOwned: true, isSubscribed: false, ownerId: uid, data: {},
      });
    }
    playlists.sort((a, b) => {
      const fa = a.title.includes('我喜欢') || a.title.includes('我的喜欢') || a.title.includes('喜欢的音乐');
      const fb = b.title.includes('我喜欢') || b.title.includes('我的喜欢') || b.title.includes('喜欢的音乐');
      if (fa !== fb) return fa ? -1 : 1;
      return a.title < b.title ? -1 : a.title > b.title ? 1 : 0;
    });
    return playlists;
  }

  async function playlistSongs(listID, ownedDirID) {
    if (listID === LIKED_PLAYLIST_ID) return favoriteSongs();
    if (ownedDirID && ownedDirID >= 1 && ownedDirID < 200) {
      const cred = await libraryCredential();
      if (cred && cred.encryptedID) return ownedSongs(listID, ownedDirID, 100000, cred);
    }
    const ck = isLoggedIn() ? makeCookieHeader(cookies, false) : '';
    const loginUins = isLoggedIn() ? playlistIdentityCandidates() : ['0'];
    const pageSize = 300;
    let first = [];
    for (const lu of loginUins) {
      try {
        const json = await httpGet('https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&new_format=1&disstid=' + listID + '&loginUin=' + lu + '&hostUin=0&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0', 'https://y.qq.com/n/yqq/playlist', ck);
        const list = Array.isArray(json.cdlist) && isObj(json.cdlist[0]) && Array.isArray(json.cdlist[0].songlist) ? json.cdlist[0].songlist : [];
        if (list.length) {
          first = list.slice(0, pageSize).map((item) => mapSong(isObj(item.track_info) ? item.track_info : item)).filter(Boolean);
          if (first.length) break;
        }
      } catch (_) {}
    }
    if (!first.length) {
      for (const lu of loginUins) {
        try {
          const json = await musicu({
            comm: { ct: 24, cv: 0, uin: int(lu), g_tk: gtkOf(), platform: 'yqq' },
            req_1: { module: 'music.playlist.PlayListDataServer', method: 'GetPlaylistDetail', param: { id: listID, uin: int(lu), song_begin: 0, song_num: pageSize } },
          }, ck);
          const list = nestedArray(json, ['req_1', 'data', 'songlist']);
          first = list.slice(0, pageSize).map((item) => mapSong(isObj(item.track_info) ? item.track_info : item)).filter(Boolean);
          if (first.length) break;
        } catch (_) {}
      }
    }
    if (first.length < pageSize) return first;
    const songs = first.slice(), seen = new Set(first.map((s) => s.id));
    let begin = first.length;
    const lu = loginUins[0] || '0';
    while (true) {
      try {
        const json = await httpGet('https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&new_format=1&disstid=' + listID + '&loginUin=' + lu + '&hostUin=0&song_begin=' + begin + '&song_num=' + pageSize + '&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0', 'https://y.qq.com/n/yqq/playlist', ck);
        const list = Array.isArray(json.cdlist) && isObj(json.cdlist[0]) && Array.isArray(json.cdlist[0].songlist) ? json.cdlist[0].songlist : [];
        if (!list.length) break;
        const fresh = list.map((item) => mapSong(isObj(item.track_info) ? item.track_info : item)).filter((s) => s && !seen.has(s.id));
        for (const s of fresh) { seen.add(s.id); songs.push(s); }
        if (list.length < pageSize || !fresh.length) break;
        begin += list.length;
      } catch (_) { break; }
    }
    return songs;
  }

  async function favoriteSongs() {
    if (!isLoggedIn()) return [];
    const cred = await libraryCredential();
    if (cred && cred.encryptedID) return ownedSongs(0, 201, 100000, cred);
    const ck = makeCookieHeader(cookies, true);
    try {
      const fav = await httpGet('https://c.y.qq.com/splcloud/fcgi-bin/fcg_musiclist_getmyfav.fcg?dirid=201&dirinfo=1&g_tk=' + gtkOf() + '&format=json&utf8=1', 'https://y.qq.com/n/yqq/playlist', ck);
      const mapVal = firstDef(fav.map, fav.mapid, fav.id, isObj(fav.data) ? firstDef(fav.data.map, fav.data.mapid, fav.data.id) : undefined);
      const mapid = isObj(mapVal) ? (int(mapVal['201']) || Object.values(mapVal).map(int).find((n) => n > 0) || 0) : int(mapVal);
      if (mapid > 0) return playlistSongs(mapid);
    } catch (_) {}
    return [];
  }

  async function resolvedSingerMID(mid, name) {
    if (mid && !mid.startsWith('qq-')) return mid;
    const cands = await legacySearchArtists(name, 20);
    const hit = cands.find((c) => c.name === name && !c.id.startsWith('qq-') && c.id);
    if (!hit) throw fail('not-found', '未取得歌手 MID，请重新搜索并打开歌手页面');
    return hit.id;
  }

  async function albumSongs(mid) {
    const cleanMid = normalizedAlbumMID(mid);
    const result = [], seen = new Set();
    let begin = 0;
    while (true) {
      const data = await operation('music.musichallAlbum.AlbumSongList', 'GetAlbumSongList', { albumMid: cleanMid, begin: begin, num: 100, order: 2 });
      const list = Array.isArray(data.songList) ? data.songList : (Array.isArray(data.songlist) ? data.songlist : null);
      if (!list) throw fail('invalid-response', 'Album song list');
      const fresh = list.map((r) => mapSong(isObj(r.songInfo) ? r.songInfo : r)).filter((s) => s && !seen.has(s.id));
      for (const s of fresh) { seen.add(s.id); result.push(s); }
      begin += list.length;
      if (list.length < 100 || !fresh.length) break;
    }
    return result;
  }

  function albumLeadArtist(credit, songs) {
    const credited = [];
    for (const s of songs) {
      if (Array.isArray(s.artists)) for (const a of s.artists) if (isObj(a) && a.id) credited.push(a);
    }
    const names = String(credit || '').split('/').map((s) => s.trim()).filter(Boolean);
    for (const n of names) {
      const hit = credited.find((a) => a.name.toLowerCase() === n.toLowerCase());
      if (hit) return { id: hit.id, name: hit.name, coverUrl: singerPhotoURL(hit.id) };
    }
    const counts = new Map();
    const leads = [];
    for (const s of songs) {
      const first = Array.isArray(s.artists) && isObj(s.artists[0]) && s.artists[0].id ? s.artists[0] : null;
      if (first) { leads.push(first); counts.set(first.id, (counts.get(first.id) || 0) + 1); }
    }
    let top = 0;
    for (const c of counts.values()) if (c > top) top = c;
    const hit = leads.find((a) => counts.get(a.id) === top);
    return hit ? { id: hit.id, name: hit.name, coverUrl: singerPhotoURL(hit.id) } : null;
  }

  // Collection write helpers with read-back confirmation
  function checkCollectionResult(data, key, failedKeys) {
    const k = key || 'result';
    if (typeof data[k] !== 'number') throw fail('invalid-response', 'QQ Music collection result');
    if (data[k] !== 0) throw fail('server', 'QQ 音乐收藏失败（' + data[k] + '）');
    for (const fk of (failedKeys || [])) {
      if (!Array.isArray(data[fk])) throw fail('invalid-response', 'QQ Music collection result');
      if (data[fk].length) throw fail('server', 'QQ 音乐拒绝修改该收藏');
    }
  }
  async function confirmCollection(target, stateFn) {
    for (const delay of [0, 250, 750]) {
      if (delay > 0) await sleep(delay);
      try { if ((await stateFn()) === target) return; }
      catch (e) { if (delay === 750) throw e; }
    }
    throw fail('server', 'QQ 音乐尚未确认收藏变更，请刷新后查看');
  }
  async function mutateCollection(target, stateFn, writeFn) {
    if ((await stateFn()) === target) return;
    try { await writeFn(); }
    catch (e) {
      if (e && (e.code === 'network' || e.code === 'invalid-response')) {
        await confirmCollection(target, stateFn);
        return;
      }
      throw e;
    }
    await confirmCollection(target, stateFn);
  }
  async function fanStatus(kind, method, id, fields, cred) {
    const data = await collectionOperation('music.musicasset.' + kind + 'FavRead', method, fields, cred);
    if (!isObj(data.m_fan) || typeof data.m_fan[id] !== 'boolean') throw fail('invalid-response', 'QQ Music ' + method + ' status');
    return data.m_fan[id];
  }
  async function ownedPlaylistDirectory(tid, cred) {
    const rows = (await ownedPlaylistRows(cred)).filter((r) => int(r.tid) === tid);
    const row = rows[0];
    const dirID = row ? int(row.dirId) : 0;
    if (rows.length !== 1 || dirID < 1 || dirID >= 200 || (row.dirType !== undefined && int(row.dirType) !== 0)) {
      throw fail('server', '只能修改当前 QQ 音乐账号的自建歌单');
    }
    return dirID;
  }

  // ---------------------------------------------------------------------------
  // QR Sign-in (QQ & WeChat channels)

  const qrSessions = new Map();

  function parsePTUI(text) {
    const open = text.indexOf('('), close = text.lastIndexOf(')');
    if (open < 0 || close <= open) return null;
    const inner = text.slice(open + 1, close);
    const re = /'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"/g;
    const parts = [];
    let m;
    while ((m = re.exec(inner)) !== null) {
      parts.push((m[1] !== undefined ? m[1] : m[2]).replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\\\/g, '\\'));
    }
    if (parts.length < 5) return null;
    const url = parts.slice(1).find((p) => p.startsWith('https://') || p.startsWith('http://')) || null;
    return { code: parts[0], url: url, nickname: parts[parts.length - 1] || '' };
  }

  function storeCookiePairs(target, setCookies) {
    for (const pair of (setCookies || [])) {
      const idx = pair.indexOf('=');
      if (idx > 0) target[pair.slice(0, idx)] = pair.slice(idx + 1);
    }
  }

  async function completeQQOAuth(session, redirectURL) {
    let current = redirectURL;
    for (let i = 0; i < 6; i++) {
      const u = new URL(current);
      if (u.protocol !== 'https:' || (u.hostname !== 'qq.com' && !u.hostname.endsWith('.qq.com'))) {
        throw fail('server', 'QQ 登录跳转地址无效，请重新扫码');
      }
      const resp = await coda.net.fetch(current, {
        method: 'GET',
        headers: { 'User-Agent': CHROME_UA, Referer: 'https://xui.ptlogin2.qq.com/' },
        redirect: 'manual', cookies: true, timeout: 20000,
      });
      storeCookiePairs(session.cookies, resp.headers.getSetCookie());
      if (resp.status >= 400) throw fail('server', 'QQ 扫码已确认，但登录会话建立失败，请重新扫码');
      const loc = resp.headers.get('location');
      if (resp.status < 300 || resp.status >= 400 || !loc) break;
      current = new URL(loc, current).href;
    }
    const graphList = coda.net.cookies.list('graph.qq.com');
    const graphKey = (graphList.find((c) => c.name === 'p_skey') || graphList.find((c) => c.name === 'skey') || {}).value || session.cookies.p_skey || session.cookies.skey || '';
    if (!graphKey) throw fail('server', 'QQ 扫码已确认，但未取得授权会话，请重新扫码');
    const fields = {
      response_type: 'code', client_id: '100497308',
      redirect_uri: 'https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=https://y.qq.com/',
      scope: 'all', state: 'state', switch: '', from_ptlogin: '1', src: '1', update_auth: '1',
      openapi: '80901010_1030', g_tk: String(hash5381(graphKey)), auth_time: String(Date.now()),
      ui: 'DFEC5395-9E69-4D3E-96A6-300BB770874D',
    };
    const authResp = await coda.net.fetch('https://graph.qq.com/oauth2.0/authorize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': CHROME_UA, Referer: 'https://graph.qq.com/' },
      body: formEncode(fields), redirect: 'manual', cookies: true, timeout: 20000,
    });
    storeCookiePairs(session.cookies, authResp.headers.getSetCookie());
    const loc = authResp.headers.get('location');
    if (authResp.status < 300 || authResp.status >= 400 || !loc) {
      throw fail('server', 'QQ 授权未返回凭证（HTTP ' + authResp.status + '），请重新扫码');
    }
    const code = new URL(loc, 'https://graph.qq.com/oauth2.0/authorize').searchParams.get('code');
    if (!code) throw fail('server', 'QQ 授权未返回凭证，请重新扫码');
    const loginResp = await coda.net.fetch(MUSICU, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': CHROME_UA, Referer: 'https://y.qq.com/' },
      body: JSON.stringify({
        comm: { g_tk: 5381, platform: 'yqq', ct: 24, cv: 0 },
        req: { module: 'QQConnectLogin.LoginServer', method: 'QQLogin', param: { code: code } },
      }),
      cookies: true, timeout: 20000,
    });
    if (loginResp.status < 200 || loginResp.status >= 300) throw fail('server', 'QQ 授权已完成，但 QQ 音乐登录失败，请重试');
    const json = parseJSONText(await loginResp.text());
    if (!json || (typeof json.code === 'number' && json.code !== 0)) throw fail('server', 'QQ 音乐拒绝登录，请重新扫码');
    const req = isObj(json.req) ? json.req : null;
    if (req && typeof req.code === 'number' && req.code !== 0) throw fail('server', 'QQ 音乐凭证换取失败（' + req.code + '），请重新扫码');
    storeCookiePairs(session.cookies, loginResp.headers.getSetCookie());
    if (req && isObj(req.data)) {
      const d = req.data;
      if (str(d.musickey)) {
        session.cookies.musickey = str(d.musickey);
        session.cookies.qm_keyst = str(d.musickey);
        session.cookies.qqmusic_key = str(d.musickey);
      }
      if (hasUsableAccountID(d.str_musicid)) {
        session.cookies.str_musicid = str(d.str_musicid);
        session.cookies.uin = str(d.str_musicid);
      } else if (str(d.musicid) && str(d.musicid) !== '0') {
        session.cookies.uin = str(d.musicid);
      }
      if (str(d.encryptUin)) session.cookies.encryptUin = str(d.encryptUin);
      if (typeof d.loginType === 'number' && d.loginType >= 1 && d.loginType <= 2) session.cookies.music_login_type = String(d.loginType);
      for (const k of ['openid', 'unionid', 'refresh_token', 'refresh_key', 'musickeyCreateTime', 'keyExpiresIn']) {
        if (str(d[k])) session.cookies[k] = str(d[k]);
      }
    }
    const hasKey = ['musickey', 'qqmusic_key', 'qm_keyst', 'music_key'].some((k) => !!session.cookies[k]);
    if (!hasUsableAccountID(accountIDFrom(session.cookies)) || !hasKey) {
      throw fail('server', 'QQ 已授权，但未取得 QQ 音乐登录凭证，请重新扫码');
    }
  }

  // Profile & Membership
  async function fetchProfileFor(creds) {
    const uid = uinOf(creds);
    if (!uid || uid === '0') throw fail('auth-required', 'QQ 登录信息无效');
    let nick = null, logo = null;
    const cred = collectionCredentialOf(creds);
    if (cred) {
      for (const target of [cred.encryptedID, cred.id]) {
        if (!target) continue;
        try {
          const dev = await readyDevice();
          const data = await collectionRPC(dev, 'music.UnifiedHomepage.UnifiedHomepageSrv', 'GetHomepageHeader', { uin: target, IsQueryTabDetail: 0 }, cred);
          const base = isObj(data.Info) && isObj(data.Info.BaseInfo) ? data.Info.BaseInfo : null;
          const n = usableNickname(base && base.Name);
          if (n) {
            nick = n;
            logo = avatarURLIn({ logo: str(base.BigAvatar) || str(base.Avatar) });
            break;
          }
        } catch (_) {}
      }
    }
    if (!nick || !logo) {
      try {
        const json = await musicu({
          comm: { ct: 24, cv: 0, uin: int(uid), format: 'json' },
          req_0: { module: 'music.UserInfo.userInfoServer', method: 'GetLoginUserInfo', param: {} },
        }, makeCookieHeader(creds, true), 20000, CHROME_UA);
        const rpc = json.req_0;
        const info = isObj(rpc) && rpc.code === 0 && isObj(rpc.data) && isObj(rpc.data.info) ? rpc.data.info : null;
        if (info) {
          nick = nick || usableNickname(info.nick) || usableNickname(info.nickname);
          logo = logo || avatarURLIn(info);
        }
      } catch (_) {}
    }
    if (!nick || !logo) {
      try {
        const json = await httpGet('https://c.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg?cid=205360838&userid=' + uid + '&reqfrom=1&g_tk=' + gtkOf(creds) + '&loginUin=' + uid + '&hostUin=0&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0', 'https://y.qq.com/', makeCookieHeader(creds, true));
        if (json.code === 0 && isObj(json.data) && isObj(json.data.creator)) {
          nick = nick || usableNickname(json.data.creator.nick) || usableNickname(json.data.creator.nickname);
          logo = logo || avatarURLIn(json.data.creator);
        }
      } catch (_) {}
    }
    if (!nick) nick = fallbackNickname(creds);
    if (!logo && !creds.logo && !isWeChatLogin(creds) && /^\d+$/.test(uid)) {
      logo = 'https://q.qlogo.cn/headimg_dl?dst_uin=' + uid + '&spec=640';
    }
    const out = { userId: uid, nickname: nick };
    if (logo || creds.logo) out.avatarUrl = logo || creds.logo;
    return out;
  }

  function parseQQMembership(json) {
    if (int(json.code) !== 0 || !isObj(json.req_0) || int(json.req_0.code) !== 0 || !isObj(json.req_0.data) || !isObj(json.req_0.data.identity)) {
      return { name: '会员状态未知' };
    }
    const id = json.req_0.data.identity;
    const now = Date.now();
    const expiryMs = (v) => {
      if (typeof v === 'number') return v > 1e11 ? v : v * 1000;
      if (typeof v !== 'string' || !v) return null;
      if (v.length !== 8 && /^\d+(\.\d+)?$/.test(v)) { const n = Number(v); return n > 1e11 ? n : n * 1000; }
      const m = /^(\d{4})-?(\d{2})-?(\d{2})(?: (\d{2}):(\d{2}):(\d{2}))?$/.exec(v);
      return m ? Date.UTC(int(m[1]), int(m[2]) - 1, int(m[3]), int(m[4] || 0) - 8, int(m[5] || 0), int(m[6] || 0)) : null;
    };
    const active = (flag, end) => {
      if (int(id[flag]) <= 0) return false;
      const exp = expiryMs(id[end]);
      return exp === null ? true : exp > now;
    };
    if (active('HugeVip', 'HugeVipEnd')) return { name: '超级会员', isMember: true };
    if (active('LMFlag', 'LMEnd') || active('svip', 'overdate')) return { name: '豪华绿钻', isMember: true };
    if (active('vip', 'overdate')) return { name: '绿钻', isMember: true };
    const hasFlags = ['HugeVip', 'LMFlag', 'svip', 'vip'].some((k) => id[k] !== undefined && id[k] !== null);
    return hasFlags ? { name: '非会员', isMember: false } : { name: '会员状态未知' };
  }

  // Personal FM state
  let fmPage = 1;

  // ---------------------------------------------------------------------------
  // Registration

  coda.sources.register({
    id: SOURCE,
    capabilities: {
      'auth@1': {
        qrChannels: [
          { id: 'qq', name: 'QQ', prompt: '请使用 QQ 扫描二维码并确认登录', singleDeviceHint: '单台设备可截屏后在 QQ 扫一扫中从相册识别' },
          { id: 'wechat', name: '微信', prompt: '请使用微信扫描二维码并确认登录', singleDeviceHint: '微信可能不支持从相册识别登录二维码，可能同时需要另一个设备用以登录' },
        ],
        async createQr(channel) {
          const ch = channel === 'wechat' ? 'wechat' : 'qq';
          if (ch === 'wechat') {
            const entry = 'https://open.weixin.qq.com/connect/qrconnect?' + queryString({
              appid: 'wx48db31d50e334801',
              redirect_uri: 'https://y.qq.com/portal/wx_redirect.html?login_type=2&surl=https://y.qq.com/',
              response_type: 'code', scope: 'snsapi_login', state: 'STATE',
              href: 'https://y.qq.com/mediastyle/music_v17/src/css/popup_wechat.css#wechat_redirect',
            });
            const page = await (await coda.net.fetch(entry, { headers: { 'User-Agent': CHROME_UA }, cookies: false, timeout: 16000 })).text();
            const m = /uuid=([A-Za-z0-9_-]+)"/.exec(page);
            if (!m) throw fail('invalid-response', '获取微信登录二维码失败');
            const uuid = m[1];
            const imgResp = await coda.net.fetch('https://open.weixin.qq.com/connect/qrcode/' + uuid, {
              headers: { 'User-Agent': CHROME_UA, Referer: entry }, cookies: false, timeout: 16000,
            });
            const key = 'wx:' + uuid;
            qrSessions.set(key, { channel: 'wechat', uuid: uuid, scanned: false });
            return { key: key, imageBase64: coda.codec.base64.encode(await imgResp.bytes()), prompt: '请使用微信扫描二维码并确认登录' };
          }
          coda.net.cookies.clear();
          const sess = { channel: 'qq', cookies: {}, qrsig: '' };
          try {
            const r = await coda.net.fetch('https://xui.ptlogin2.qq.com/cgi-bin/xlogin?appid=716027609&daid=383&style=33&login_text=%E7%99%BB%E5%BD%95&hide_title_bar=1&hide_border=1&target=self&s_url=https%3A%2F%2Fgraph.qq.com%2Foauth2.0%2Flogin_jump&pt_3rd_aid=100497308&theme=2&verify_theme=', {
              headers: { 'User-Agent': CHROME_UA }, cookies: true, timeout: 20000,
            });
            storeCookiePairs(sess.cookies, r.headers.getSetCookie());
          } catch (_) {}
          const qrResp = await coda.net.fetch('https://ssl.ptlogin2.qq.com/ptqrshow?' + queryString({
            appid: '716027609', e: '2', l: 'M', s: '3', d: '72', v: '4',
            t: Math.random().toFixed(6), daid: '383', pt_3rd_aid: '100497308',
          }), {
            headers: { 'User-Agent': CHROME_UA, Referer: 'https://xui.ptlogin2.qq.com/' }, cookies: true, timeout: 20000,
          });
          storeCookiePairs(sess.cookies, qrResp.headers.getSetCookie());
          const qrsig = sess.cookies.qrsig || (coda.net.cookies.get('qrsig', 'ptlogin2.qq.com') || {}).value || '';
          if (!qrsig) throw fail('server', '获取 QQ 二维码失败，请检查网络后重试');
          sess.qrsig = qrsig;
          const key = 'qq:' + coda.crypto.uuid();
          qrSessions.set(key, sess);
          return { key: key, imageBase64: coda.codec.base64.encode(await qrResp.bytes()), prompt: '请使用 QQ 扫描二维码并确认登录' };
        },
        async checkLogin(key) {
          const sess = qrSessions.get(String(key));
          if (!sess) return { status: 'expired' };
          if (sess.channel === 'wechat') {
            const params = { uuid: sess.uuid, _: String(Date.now()) };
            if (sess.scanned) params.last = '404';
            let text;
            try {
              const r = await coda.net.fetch('https://lp.open.weixin.qq.com/connect/l/qrconnect?' + queryString(params), {
                headers: { 'User-Agent': CHROME_UA, Referer: 'https://open.weixin.qq.com/' }, cookies: false, timeout: 16000,
              });
              text = await r.text();
            } catch (_) { return { status: 'waiting' }; }
            const m = /window\.wx_errcode\s*=\s*(\d+);\s*window\.wx_code\s*=\s*'([^']*)'/.exec(text);
            if (!m) return { status: 'error', message: '微信登录状态异常' };
            if (m[1] === '408') return { status: 'waiting' };
            if (m[1] === '404') { sess.scanned = true; return { status: 'scanned' }; }
            if (m[1] === '402') { qrSessions.delete(String(key)); return { status: 'expired' }; }
            if (m[1] === '403') { qrSessions.delete(String(key)); return { status: 'error', message: '微信已取消登录' }; }
            if (m[1] === '405' && m[2]) {
              const data = await loginCall('Login', { code: m[2], strAppid: 'wx48db31d50e334801' }, { tmeLoginType: 1 });
              const res = loginResponseToCredentials(data, 1);
              qrSessions.delete(String(key));
              return { status: 'confirmed', credentials: res.credentials, nickname: res.nickname };
            }
            return { status: 'error', message: '微信扫码失败（' + m[1] + '）' };
          }
          let pollCookie = 'qrsig=' + sess.qrsig;
          if (sess.cookies.pt_login_sig) pollCookie += '; pt_login_sig=' + sess.cookies.pt_login_sig;
          const resp = await coda.net.fetch('https://ssl.ptlogin2.qq.com/ptqrlogin?' + queryString({
            u1: 'https://graph.qq.com/oauth2.0/login_jump', ptqrtoken: String(hash33(sess.qrsig)),
            ptredirect: '0', h: '1', t: '1', g: '1', from_ui: '1', ptlang: '2052',
            action: '0-0-' + Date.now(), js_ver: '22080914', js_type: '1',
            login_sig: sess.cookies.pt_login_sig || '', pt_uistyle: '40',
            aid: '716027609', daid: '383', pt_3rd_aid: '100497308', o1vId: '49283d5cbb01a744d46314da4608d929',
          }), {
            headers: { 'User-Agent': CHROME_UA, Referer: 'https://xui.ptlogin2.qq.com/', Cookie: pollCookie },
            cookies: true, timeout: 20000,
          });
          storeCookiePairs(sess.cookies, resp.headers.getSetCookie());
          const parsed = parsePTUI(await resp.text());
          if (!parsed) return { status: 'error', message: 'QQ 登录接口异常，请重试' };
          if (parsed.code === '65' || parsed.code === '68') { qrSessions.delete(String(key)); return { status: 'expired' }; }
          if (parsed.code === '67') return { status: 'scanned' };
          if (parsed.code === '0') {
            if (!parsed.url) return { status: 'error', message: '登录成功但凭证获取失败' };
            try { await completeQQOAuth(sess, parsed.url); }
            catch (e) { return { status: 'error', message: (e && e.message) || 'QQ 登录失败' }; }
            qrSessions.delete(String(key));
            const nick = usableNickname(parsed.nickname) || fallbackNickname(sess.cookies);
            return { status: 'confirmed', credentials: sess.cookies, nickname: nick };
          }
          return { status: 'waiting' };
        },
        async cancelQr(key) { qrSessions.delete(String(key)); },
        async restoreSession(credentials) {
          cookies = isObj(credentials) ? Object.assign({}, credentials) : {};
          renewalRetryAt = 0;
          fmPage = 1;
        },
        async refreshSession(credentials) {
          if (isObj(credentials) && Object.keys(credentials).length) cookies = Object.assign({}, credentials);
          const cred = collectionCredentialOf();
          if (!cred || (!cookies.refresh_token && !cookies.refresh_key)) return null;
          const renewed = await renewCredential(false);
          const created = Number(cookies.musickeyCreateTime) || 0;
          const lifetime = Number(cookies.keyExpiresIn) || 0;
          const now = Date.now();
          let due = created && lifetime ? ((created + lifetime) * 1000 - RENEWAL_LEAD_MS) : (now + 3600000);
          if (renewalRetryAt > due) due = renewalRetryAt;
          const nextSec = Math.min(Math.max((due - now) / 1000, 60), 3600);
          return { credentials: renewed ? Object.assign({}, cookies) : undefined, nextCheckSeconds: nextSec };
        },
        async logout() {
          cookies = {};
          renewalRetryAt = 0;
          fmPage = 1;
        },
        async getProfile(credentials) {
          return fetchProfileFor(isObj(credentials) ? credentials : cookies);
        },
        async validate(credentials) {
          return sessionValidity(collectionCredentialOf(credentials));
        },
        async getMembership(credentials) {
          const c = isObj(credentials) ? credentials : cookies;
          const uid = uinOf(c);
          if (!uid || uid === '0') return { name: '会员状态未知' };
          const json = await musicu({
            comm: { ct: 24, cv: 0, uin: int(uid), format: 'json' },
            req_0: { module: 'VipLogin.VipLoginInter', method: 'vip_login_base', param: {} },
          }, makeCookieHeader(c, true), 20000, CHROME_UA);
          const out = parseQQMembership(json);
          if (!c.logo || isPlaceholderNickname(c.nick)) {
            try { out.profile = await fetchProfileFor(c); } catch (_) {}
          }
          return out;
        },
      },

      'search@1': {
        async searchSongs(keyword, limit, offset) {
          try { return await catalogSearch(keyword, 'songs', limit || 30, offset || 0); }
          catch (_) { return { items: await legacySearchSongs(keyword, limit || 30, offset || 0) }; }
        },
        async searchArtists(keyword, limit, offset) {
          try { return await catalogSearch(keyword, 'artists', limit || 30, offset || 0); }
          catch (_) {
            const all = await legacySearchArtists(keyword, (limit || 30) + (offset || 0));
            return { items: all.slice(offset || 0, (offset || 0) + (limit || 30)) };
          }
        },
        async searchAlbums(keyword, limit, offset) {
          try { return await catalogSearch(keyword, 'albums', limit || 30, offset || 0); }
          catch (_) {
            const all = await legacySearchAlbums(keyword, (limit || 30) + (offset || 0));
            return { items: all.slice(offset || 0, (offset || 0) + (limit || 30)) };
          }
        },
        async searchPlaylists(keyword, limit, offset) {
          return catalogSearch(keyword, 'playlists', limit || 30, offset || 0);
        },
        async suggestions(keyword, limit) {
          const kw = str(keyword).trim();
          if (!kw) {
            const data = await operation('music.musicsearch.HotkeyService', 'GetHotkeyForQQMusicMobile', {});
            return (Array.isArray(data.vec_hotkey) ? data.vec_hotkey : []).map((r) => str(r && r.query)).filter(Boolean).slice(0, limit || 10);
          }
          const data = await operation('music.smartboxCgi.SmartBoxCgi', 'GetSmartBoxResult', {
            search_id: searchID(), query: kw, num_per_page: 0, page_idx: 0,
          });
          const seen = new Set(), out = [];
          for (const r of (Array.isArray(data.items) ? data.items : [])) {
            if (r && r.type === 0 && typeof r.hint === 'string') {
              const t = r.hint.trim();
              if (t && !seen.has(t)) { seen.add(t); out.push(t); }
            }
          }
          return out.slice(0, limit || 10);
        },
      },

      'songs@1': {
        async getSongs(songs) { return Array.isArray(songs) ? songs : []; },
      },

      'playback.audio@1': {
        qualities: ['standard', 'exhigh', 'lossless', 'hires', 'jyeffect', 'sky', 'jymaster'],
        async getAudioSource(song, quality) {
          const f = songFields(song);
          if (!f.mid) throw fail('not-found', 'QQ 音乐歌曲缺少 songmid');
          const resolved = await playback(f.mid, f.mediaMid || null, quality || 'jymaster');
          if (resolved.result && resolved.result.url) {
            const out = {
              url: resolved.result.url,
              quality: resolved.result.quality || undefined,
              title: resolved.result.title || (resolved.result.quality ? TIER_NAMES[resolved.result.quality] : undefined),
            };
            if (resolved.result.encryption) out.encryption = resolved.result.encryption;
            return out;
          }
          if (resolved.refusal) throw fail(resolved.refusal.code, resolved.refusal.msg);
          throw fail('no-stream', '没有返回播放地址');
        },
        async qualityOptions(song) {
          const f = songFields(song);
          if (!f.mid) return [];
          const detail = await songDetail(f.mid);
          const ratesByTier = {};
          const tierSizeField = [
            ['standard', 'size_128mp3'], ['exhigh', 'size_320mp3'], ['lossless', 'size_flac'],
            ['hires', 'size_hires'], ['jyeffect', 'size_atmos_51'], ['sky', 'size_atmos_2'], ['jymaster', 'size_master'],
          ];
          if (detail && detail.duration > 0) {
            for (const [tier, field] of tierSizeField) {
              const bytes = detail.fileSizes[field];
              if (bytes > 0) ratesByTier[tier] = (bytes * 8) / detail.duration;
            }
          }
          const hasRates = Object.keys(ratesByTier).length > 0;
          const options = [];
          let refusal = null;
          const fmtTitle = (q, bps) => (TIER_NAMES[q] || q) + (bps > 0 ? (' · 约 ' + Math.round(bps / 1000) + ' kbps') : '');
          const isPremium = (q) => q === 'jyeffect' || q === 'sky' || q === 'jymaster';
          for (const cand of ['standard', 'exhigh', 'lossless', 'hires', 'jyeffect', 'sky', 'jymaster']) {
            const listed = ratesByTier[cand] !== undefined;
            if (hasRates && !listed) continue;
            if (!hasRates && isPremium(cand)) continue;
            const ans = await playback(f.mid, f.mediaMid || null, cand);
            const title = fmtTitle(cand, ratesByTier[cand]);
            if (!ans.result || !ans.result.quality) {
              refusal = moreTelling(refusal, ans.refusal);
              if (listed && ans.refusal && ans.refusal.definite) options.push({ quality: cand, title: title, restriction: ans.refusal.msg });
              continue;
            }
            const served = ans.result.quality;
            const servedTitle = fmtTitle(served, ratesByTier[served]);
            const servedSpec = BR_SPEC[ans.result.br];
            const tierMatches = served === cand || (servedSpec && servedSpec.tier === cand);
            if (!tierMatches) {
              if (listed && (TIERS.indexOf(served) < TIERS.indexOf(cand) || isPremium(cand))) {
                options.push({ quality: cand, title: title, restriction: '当前账号无此音质的播放权限，实际可播放' + servedTitle });
              } else if (!listed && !options.some((o) => o.quality === served)) {
                options.push({ quality: served, title: servedTitle });
              }
              continue;
            }
            options.push(served !== cand ? { quality: cand, title: title, actual: served } : { quality: cand, title: servedTitle });
          }
          if (!options.length && refusal && refusal.definite) throw fail(refusal.code, refusal.msg);
          return options;
        },
      },

      'lyrics@1': {
        async getLyrics(song) { return getLyrics(song); },
      },

      'library@1': {
        async getUserPlaylists() { return userPlaylists(); },
        async getLikedSongs() { return favoriteSongs(); },
        async getUserAlbums() {
          const cred = requireCollectionCred();
          const albums = [], seen = new Set();
          let offset = 0;
          for (let i = 0; i < 100; i++) {
            const json = await httpGet('https://c.y.qq.com/fav/fcgi-bin/fcg_get_profile_order_asset.fcg?ct=20&cid=205360956&userid=' + cred.id + '&reqtype=2&sin=' + offset + '&ein=' + (offset + 99) + '&format=json', 'https://y.qq.com/', cred.cookie);
            if (EXPIRED_CODES.has(int(json.code))) throw fail('auth-required', 'QQ 音乐登录已过期，请重新扫码登录');
            checkCollectionResult(json, 'code');
            const rows = isObj(json.data) && Array.isArray(json.data.albumlist) ? json.data.albumlist : null;
            if (!rows) throw fail('invalid-response', 'QQ Music favorite albums');
            const prev = albums.length;
            for (const r of rows) {
              const mid = str(firstDef(r.albummid, r.albumMid, r.mid));
              const name = str(firstDef(r.albumname, r.albumName, r.title, r.name));
              if (!mid || !name || seen.has(mid)) continue;
              seen.add(mid);
              const singers = Array.isArray(r.singers) ? r.singers : (Array.isArray(r.singer) ? r.singer : []);
              const artist = singers.map((s) => str(firstDef(s.name, s.singername))).filter(Boolean).join(' / ') || str(r.singername);
              const entry = { id: mid, title: name, artists: artist, coverUrl: photoURL(mid, '500x500') };
              const cnt = int(r.songnum);
              if (cnt > 0) entry.trackCount = cnt;
              albums.push(entry);
            }
            offset += rows.length;
            if (albums.length === prev || (int(json.data.has_more) !== 1 && offset >= int(json.data.totalalbum))) break;
          }
          return albums;
        },
        async getFollowedArtists() {
          const authCred = requireCollectionCred();
          const cred = (await libraryCredential()) || authCred;
          const out = [], seen = new Set();
          let offset = 0;
          for (let i = 0; i < 100; i++) {
            const data = await collectionOperation('music.concern.RelationList', 'GetFollowSingerList', { HostUin: cred.encryptedID, From: offset, Size: 100 }, cred);
            if (!Array.isArray(data.List)) throw fail('invalid-response', 'QQ Music followed singers');
            const prev = out.length;
            for (const item of data.List) {
              const mid = str(item.MID);
              if (!mid || seen.has(mid)) continue;
              seen.add(mid);
              const entry = { id: mid, name: str(item.Name) };
              const cover = singerPhotoURL(mid);
              if (cover) entry.coverUrl = cover;
              out.push(entry);
            }
            offset += data.List.length;
            if (out.length === prev || int(data.HasMore) !== 1) break;
          }
          return out;
        },
      },

      'catalog@1': {
        async getPlaylistDetail(pl) {
          const id = int(pl.id);
          const d = isObj(pl.data) ? pl.data : {};
          const isRadio = pl.type === 'radio' || d._kind === 'radio' || d.isQQRadio === true;
          const isChart = pl.type === 'chart' || d._kind === 'chart';
          let songs;
          if (isRadio) songs = await radioSongs(id);
          else if (isChart) songs = await topListSongs(id, 100);
          else songs = await playlistSongs(id, pl.ownerId === uinOf() ? int(d.qqDirectoryID) : 0);
          let isSubscribed = pl.isSubscribed;
          if (isLoggedIn() && !isChart && !isRadio && id > 0 && !pl.isOwned) {
            try { isSubscribed = await fanStatus('Playlist', 'IsPlaylistFan', String(id), { v_tid: [id] }, requireCollectionCred()); }
            catch (_) {}
          }
          const liked = id === LIKED_PLAYLIST_ID;
          return { playlist: pl, songs: songs, isLiked: liked, isOwned: liked || pl.isOwned, isSubscribed: isSubscribed };
        },
        async getAlbumDetail(album) {
          const songs = await albumSongs(album.id);
          const lead = albumLeadArtist(album.artist || album.artists, songs);
          const outAlbum = { id: str(album.id), title: str(album.title || album.name), coverUrl: album.coverUrl };
          if (lead) outAlbum.artists = [lead];
          return { album: outAlbum, songs: songs };
        },
        async getArtistDetail(artist) {
          const mid = await resolvedSingerMID(artist.id, artist.name);
          const [prof, songs] = await Promise.all([
            operation('music.musichallSinger.SingerInfoInter', 'GetSingerDetail', {
              singer_mids: [mid], pic: 1, group_singer: 1, wiki_singer: 1, ex_singer: 1,
            }).catch(() => null),
            (async () => {
              const out = [], seen = new Set();
              let begin = 0;
              while (out.length < 120) {
                const count = Math.min(100, 120 - out.length);
                const data = await operation('musichall.song_list_server', 'GetSingerSongList', { singerMid: mid, order: 1, begin: begin, num: count });
                if (!Array.isArray(data.songList)) throw fail('invalid-response', 'Singer song list');
                const fresh = data.songList.map((r) => mapSong(isObj(r.songInfo) ? r.songInfo : r)).filter((s) => s && !seen.has(s.id));
                for (const s of fresh) { seen.add(s.id); out.push(s); }
                begin += data.songList.length;
                if (data.songList.length < count || !fresh.length) break;
              }
              return out;
            })(),
          ]);
          const row = prof && Array.isArray(prof.singer_list) ? prof.singer_list[0] : null;
          const basic = isObj(row) && isObj(row.basic_info) && row.basic_info.singer_mid === mid ? row.basic_info : null;
          const pic = isObj(row) && isObj(row.pic) ? row.pic : null;
          const extra = isObj(row) && isObj(row.ex_info) ? row.ex_info : null;
          const outArtist = { id: str(artist.id), name: (basic && str(basic.name)) || artist.name };
          const cover = (pic && normalizedQQImageURL(pic.pic || pic.big_black)) || artist.coverUrl;
          if (cover) outArtist.coverUrl = cover;
          if (extra && str(extra.desc)) outArtist.description = str(extra.desc);
          return { artist: outArtist, songs: songs };
        },
        async getArtistAlbums(artist, limit, offset) {
          const mid = await resolvedSingerMID(artist.id, artist.name);
          const target = (offset || 0) + (limit || 30) + 1;
          const result = [], seen = new Set();
          let begin = 0;
          while (result.length < target) {
            const count = Math.min(80, target - result.length);
            const data = await operation('music.musichallAlbum.AlbumListServer', 'GetAlbumList', { singerMid: mid, order: 1, begin: begin, num: count });
            if (!Array.isArray(data.albumList)) throw fail('invalid-response', 'Singer album list');
            let added = 0;
            for (const raw of data.albumList) {
              const alb = isObj(raw.albumInfo) ? raw.albumInfo : raw;
              const id = str(firstDef(alb.albumMid, alb.albumMID, alb.mid));
              const title = str(firstDef(alb.albumName, alb.name));
              if (!id || !title || seen.has(id)) continue;
              seen.add(id);
              const entry = { id: id, title: title, artists: artist.name, coverUrl: photoURL(id) };
              const rawCnt = firstDef(alb.totalNum, alb.songnum, alb.songNum);
              if (rawCnt !== undefined) entry.trackCount = int(rawCnt);
              if (typeof alb.albumType === 'string' && alb.albumType) entry.releaseType = alb.albumType;
              result.push(entry);
              added++;
            }
            begin += data.albumList.length;
            if (data.albumList.length < count || added === 0) break;
          }
          const off = offset || 0, lim = limit || 30;
          return { items: result.slice(off, off + lim), hasMore: result.length > off + lim };
        },
        async getSimilarSongs(song, limit) {
          const f = songFields(song);
          if (f.songId <= 0) throw fail('not-found', 'QQ 音乐歌曲缺少数字 songId');
          const data = await collectionOperation('music.recommend.TrackRelationServer', 'GetSimilarSongs', { songid: f.songId }, requireCollectionCred());
          const groups = Array.isArray(data.vecSongNew) ? data.vecSongNew : [];
          const rows = [];
          for (const g of groups) for (const s of (Array.isArray(g && g.songs) ? g.songs : [])) if (isObj(s && s.track)) rows.push(s.track);
          return rows.map((r) => mapSong(unwrapQQSong(r))).filter(Boolean).slice(0, limit || 20);
        },
        async getSimilarArtists(artist) {
          const mid = await resolvedSingerMID(artist.id, artist.name);
          const data = await operation('music.SimilarSingerSvr', 'GetSimilarSingerList', { singerMid: mid, number: 10 });
          return (Array.isArray(data.singerlist) ? data.singerlist : []).map((r) => {
            const smid = str(r.singerMid), name = str(r.singerName);
            if (!smid || !name) return null;
            const e = { id: smid, name: name };
            const cover = normalizedQQImageURL(r.singerPic) || singerPhotoURL(smid);
            if (cover) e.coverUrl = cover;
            return e;
          }).filter(Boolean);
        },
      },

      'recommendations@1': {
        dailyTitle: '每日 30 首',
        async getDailySongs() {
          const data = await collectionOperation('music.srfDissInfo.aiDissInfo', 'uniform_get_Dissinfo', {
            dirid: 202, optype: 3, tag: 1, userinfo: 0, pic_dpi: 300,
          }, requireCollectionCred());
          if (!Array.isArray(data.songlist)) throw fail('invalid-response', 'QQ Music daily songs');
          return data.songlist.map((r) => mapSong(unwrapQQSong(r))).filter(Boolean);
        },
        async getRecommendedSongs() {
          return isLoggedIn() ? guessYouLike() : recommendSongsGuest(30);
        },
        async getPersonalFm() {
          if (fmPage > 100) return [];
          const data = await collectionOperation('music.recommend.TrackRelationServer', 'GetRadarSong', {
            Page: fmPage, ReqType: 0, FavSongs: [], EntranceSongs: [],
          }, requireCollectionCred());
          const rows = (Array.isArray(data.VecSongs) ? data.VecSongs : []).map((r) => r && r.Track).filter(isObj);
          fmPage = data.HasMore === true ? fmPage + 1 : 101;
          return rows.map((r) => mapSong(unwrapQQSong(r))).filter(Boolean);
        },
        async getRecommendedCollections(limit) {
          return recommendedPlaylists(limit || 30);
        },
      },

      'explore@1': {
        shelves: [{ id: 'recommended', title: '推荐歌单', tier: 'recommended' }],
        async getShelves() {
          const data = await operation('music.web_category_svr', 'get_hot_category', { qq: '' });
          const groups = Array.isArray(data.category) ? data.category : [];
          const seen = new Set();
          const shelves = [{ id: 'recommended', title: '推荐歌单', tier: 'recommended' }];
          for (const g of groups) {
            for (const item of (Array.isArray(g && g.items) ? g.items : [])) {
              const id = int(item && item.item_id), name = str(item && item.item_name);
              if (id <= 0 || !name || seen.has(id)) continue;
              seen.add(id);
              shelves.push({ id: String(id), title: name, tier: 'styles' });
            }
          }
          return shelves;
        },
        async getSectionItems(id, offset, limit) {
          if (id === 'recommended' || !/^\d+$/.test(String(id))) {
            return { items: await recommendedPlaylists(limit || 50), hasMore: false };
          }
          const page = Math.floor((offset || 0) / 50);
          const size = 25;
          const data = await operation('music.playlist.PlayListCategory', 'get_category_content', {
            caller: '0', category_id: int(id), page: page, size: size, use_page: 1,
          });
          if (int(data.retcode) !== 0 || !isObj(data.content) || !Array.isArray(data.content.v_item)) {
            throw fail('invalid-response', 'QQ Music category playlists');
          }
          const items = data.content.v_item.map(mapFeedPlaylist).filter(Boolean);
          return { items: items, hasMore: (page + 1) * size < int(data.content.total_cnt) };
        },
      },

      'mutations@1': {
        async likeSong(song, liked) {
          const cred = requireCollectionCred();
          const f = songFields(song);
          if (!f.mid) throw fail('not-found', 'QQ 音乐歌曲缺少 songmid');
          const detail = await collectionOperation('music.pf_song_detail_svr', 'get_song_detail_yqq', { song_type: 0, song_mid: f.mid }, cred);
          const track = isObj(detail.track_info) ? detail.track_info : null;
          const remoteID = track && track.mid === f.mid ? int(track.id) : 0;
          if (remoteID <= 0 || (f.songId > 0 && f.songId !== remoteID)) throw fail('server', 'QQ 音乐无法确认歌曲编号，请重新打开歌曲');
          await mutateCollection(!!liked,
            () => fanStatus('Song', 'IsSongFanByMid', f.mid, { v_songMid: [f.mid] }, cred),
            async () => {
              const data = await collectionOperation('music.musicasset.PlaylistDetailWrite', liked ? 'AddSonglist' : 'DelSonglist', {
                dirId: 201, v_songInfo: [{ songId: remoteID, songType: 0 }],
              }, cred);
              checkCollectionResult(data, 'retCode');
            });
        },
        async createPlaylist(name, isPrivate) {
          const cred = requireCollectionCred();
          const trimmed = str(name).trim();
          if (!trimmed || trimmed.length > 20 || /[\x00-\x1f\x7f]/.test(trimmed)) {
            throw fail('invalid-argument', 'QQ 音乐歌单名称须为 1 至 20 个字符，且不能包含换行或控制字符');
          }
          const params = { dirName: trimmed };
          if (isPrivate) params.dirShow = 2;
          const data = await collectionOperation('music.musicasset.PlaylistBaseWrite', 'AddPlaylist', params, cred);
          checkCollectionResult(data, 'retCode');
          const res = isObj(data.result) ? data.result : {};
          const tid = int(res.tid), dirID = int(res.dirId);
          if (tid <= 0 || dirID < 1 || dirID >= 200) throw fail('server', 'QQ 音乐尚未确认新歌单，请先刷新「我的歌单」');
          for (const delay of [0, 250, 750]) {
            if (delay > 0) await sleep(delay);
            const rows = await ownedPlaylistRows(cred).catch(() => []);
            const matches = rows.filter((r) => str(r.tid) === String(tid));
            const row = matches[0];
            if (matches.length === 1 && int(row.dirId) === dirID) {
              const pl = mapDissPlaylist(row);
              if (pl) { pl.isOwned = true; pl.isSubscribed = false; pl.ownerId = uinOf(); return pl; }
            }
          }
          throw fail('server', 'QQ 音乐尚未确认新歌单，请先刷新「我的歌单」');
        },
        async deletePlaylist(pl) {
          const cred = requireCollectionCred();
          const tid = int(pl.id);
          const dirID = await ownedPlaylistDirectory(tid, cred);
          const data = await collectionOperation('music.musicasset.PlaylistBaseWrite', 'DelPlaylist', { dirId: dirID }, cred);
          checkCollectionResult(data, 'retCode');
          await confirmCollection(true, async () => !(await ownedPlaylistRows(cred)).some((r) => int(r.tid) === tid || int(r.dirId) === dirID));
        },
        async renamePlaylist(pl, name) {
          const trimmed = str(name).trim();
          if (!trimmed || trimmed.length > 20 || /[\x00-\x1f\x7f]/.test(trimmed)) {
            throw fail('invalid-argument', 'QQ 音乐歌单名称须为 1 至 20 个字符，且不能包含换行或控制字符');
          }
          const cred = requireCollectionCred();
          const tid = int(pl.id);
          const dirID = await ownedPlaylistDirectory(tid, cred);
          const readMeta = async () => {
            const data = await collectionOperation('music.srfDissInfo.aiDissInfo', 'uniform_get_Dissinfo', {
              dirid: dirID, optype: 3, tag: 1, userinfo: 0, pic_dpi: 300,
            }, cred);
            const info = isObj(data.dirinfo) ? data.dirinfo : null;
            if (!info || int(info.dirid) !== dirID || typeof info.title !== 'string') throw fail('invalid-response', 'QQ Music playlist metadata');
            return {
              title: info.title, description: str(info.desc), cover: str(info.picurl),
              visibility: int(info.dir_show) || 1,
              tags: (Array.isArray(info.tag) ? info.tag : []).map((t) => int(t && t.id)).filter((n) => n > 0),
            };
          };
          const before = await readMeta();
          if (before.title === trimmed) return trimmed;
          const data = await collectionOperation('music.musicasset.PlaylistBaseWrite', 'EditPlaylist', {
            dirId: dirID, mask: 95, dirNewName: trimmed, dirNewDesc: before.description,
            dirNewPicUrl: before.cover, dirNewPicUrl2: '', dirNewtaglist: before.tags.join(','), dirShow: before.visibility,
          }, cred);
          checkCollectionResult(data, 'retCode');
          await confirmCollection(true, async () => (await readMeta()).title === trimmed);
          return trimmed;
        },
        async updatePlaylistTracks(pl, songs, adding) {
          const tid = int(pl.id);
          if (tid === LIKED_PLAYLIST_ID && !adding && songs.length === 1) {
            return this.likeSong(songs[0], false);
          }
          const cred = requireCollectionCred();
          const songIDs = songs.map((s) => songFields(s).songId).filter((n) => n > 0);
          if (!songIDs.length) throw fail('not-found', 'QQ 音乐歌曲缺少数字 songId');
          const dirID = await ownedPlaylistDirectory(tid, cred);
          const data = await collectionOperation('music.musicasset.PlaylistDetailWrite', adding ? 'AddSonglist' : 'DelSonglist', {
            dirId: dirID, v_songInfo: songIDs.map((id) => ({ songId: id, songType: 0 })),
          }, cred);
          checkCollectionResult(data, 'retCode');
        },
        async subscribePlaylist(pl, subscribed) {
          const cred = requireCollectionCred();
          const id = int(pl.id);
          await mutateCollection(!!subscribed,
            () => fanStatus('Playlist', 'IsPlaylistFan', String(id), { v_tid: [id] }, cred),
            async () => {
              const data = await collectionOperation('music.musicasset.PlaylistFavWrite', subscribed ? 'FavPlaylist' : 'CancelFavPlaylist', {
                uin: cred.id, v_playlistId: [id],
              }, cred);
              checkCollectionResult(data, 'result', ['v_failedPlaylistId']);
            });
        },
        async isAlbumSubscribed(album) {
          const cred = requireCollectionCred();
          const mid = normalizedAlbumMID(album.id);
          const owner = int(cred.id) <= 9007199254740991 ? int(cred.id) : cred.id;
          return fanStatus('Album', 'IsAlbumFan', mid, { uin: owner, v_albumMid: [mid] }, cred);
        },
        async subscribeAlbum(album, saved) {
          const cred = requireCollectionCred();
          const mid = normalizedAlbumMID(album.id);
          const owner = int(cred.id) <= 9007199254740991 ? int(cred.id) : cred.id;
          await mutateCollection(!!saved,
            () => fanStatus('Album', 'IsAlbumFan', mid, { uin: owner, v_albumMid: [mid] }, cred),
            async () => {
              const data = await collectionOperation('music.musicasset.AlbumFavWrite', saved ? 'FavAlbum' : 'CancelFavAlbum', {
                uin: cred.id, v_albumMid: [mid],
              }, cred);
              checkCollectionResult(data, 'result', ['v_failedAlbumId', 'v_failedAlbumMid']);
            });
        },
        async isArtistFollowed(artist) {
          const cred = requireCollectionCred();
          const mid = await resolvedSingerMID(artist.id, artist.name);
          const data = await webArtistCall('cgi_qry_concern_status', {
            vec_userinfo: [{ userid: mid, usertype: 1 }], opertype: 5, encrypt_singerid: 1,
          }, cred);
          if (!isObj(data.map_singer_status)) throw fail('invalid-response', 'QQ Music singer follow status');
          return !!data.map_singer_status[mid];
        },
        async followArtist(artist, followed) {
          const cred = requireCollectionCred();
          const mid = await resolvedSingerMID(artist.id, artist.name);
          const check = async () => {
            const data = await webArtistCall('cgi_qry_concern_status', {
              vec_userinfo: [{ userid: mid, usertype: 1 }], opertype: 5, encrypt_singerid: 1,
            }, cred);
            if (!isObj(data.map_singer_status)) throw fail('invalid-response', 'QQ Music singer follow status');
            return !!data.map_singer_status[mid];
          };
          await mutateCollection(!!followed, check, async () => {
            await webArtistCall('cgi_concern_user_v2', {
              opertype: followed ? 0 : 1, source: 0, userinfo: { userid: mid, usertype: 1 }, encrypt_singerid: 1,
            }, cred);
          });
        },
      },

      'coda.home@1': {
        modules: ['similar', 'newSongs', 'playlists', 'radios', 'albums', 'artists'],
        continuousMix: 'guessYouLike',
        blocks: [
          { slot: 'playlists', title: '推荐歌单', layout: 'playlists', optional: true },
          { slot: 'trending', title: '近期热播', layout: 'songs', optional: true },
          { slot: 'newSongs', title: '新歌速递', layout: 'songs', optional: true },
          { slot: 'radios', title: '电台', layout: 'playlists', requiresLogin: true, optional: true },
        ],
        async getHomeFeed() {
          const [playlists, songs, radioList, fresh] = await Promise.all([
            recommendedPlaylists(30).catch(() => null),
            (isLoggedIn() ? guessYouLike() : recommendSongsGuest(30)).catch(() => null),
            (isLoggedIn() ? radios() : Promise.resolve([])).catch(() => null),
            newSongs().catch(() => null),
          ]);
          if (!playlists && !songs) throw fail('network', 'QQ 音乐首页加载失败');
          const out = {};
          if (playlists) out.playlists = playlists;
          if (songs) out.trending = songs;
          if (radioList) out.radios = radioList;
          if (fresh) out.newSongs = fresh;
          return out;
        },
      },

      'coda.charts@1': {
        async getToplists() { return topLists(); },
        async getToplistPreview(chart) { return topListEntries(int(chart.id), 10); },
      },

      'coda.browse@1': {
        async getNewAlbums(limit, offset) {
          const data = await operation('newalbum.NewAlbumServer', 'get_new_album_info', {
            area: 1, sin: 0, start: offset || 0, num: Math.min(60, limit || 20),
          });
          return (Array.isArray(data.albums) ? data.albums : []).map((row) => {
            const mid = str(row.mid), name = str(row.name);
            if (!mid || !name) return null;
            const singers = (Array.isArray(row.singers) ? row.singers : []).map((s) => str(s && s.name)).filter(Boolean).join(' / ');
            const entry = { id: mid, title: name, artists: singers, coverUrl: photoURL(mid) };
            const cnt = isObj(row.ex) ? row.ex.track_nums : undefined;
            if (typeof cnt === 'number') entry.trackCount = cnt;
            return entry;
          }).filter(Boolean);
        },
        async getTopArtists(limit) {
          const data = await operation('music.musichallSinger.SingerList', 'GetSingerListIndex', {
            area: -100, sex: -100, genre: -100, index: -100, sin: 0, cur_page: 1,
          });
          return (Array.isArray(data.singerlist) ? data.singerlist : []).map((row) => {
            const id = str(row.singer_mid), name = str(row.singer_name);
            if (!id || !name) return null;
            const entry = { id: id, name: name };
            const cover = normalizedQQImageURL(row.singer_pic) || singerPhotoURL(id);
            if (cover) entry.coverUrl = cover;
            return entry;
          }).filter(Boolean).slice(0, limit || 30);
        },
      },

      'coda.comments@1': {
        async getComments(song, sort, offset, limit) { return getComments(song, sort, offset || 0, limit || 25); },
      },

      'coda.cloud@1': {
        listsUnmatchedFiles: true,
        async getCloudTracks() {
          const cred = requireCollectionCred();
          const items = [], seen = new Set();
          for (let page = 1; page <= 10; page++) {
            const data = await collectionOperation('music.WeiyunMusic.WeiyunMusicRead', 'GetMatchAudio', {
              uin: cred.id, file_id: '', page_no: page, page_size: 2000,
            }, cred);
            const rows = Array.isArray(data.info_list) ? data.info_list : [];
            const prev = items.length;
            rows.forEach((row, index) => {
              const fileID = str(row.file_id) || (page + ':' + index);
              if (seen.has(fileID)) return;
              seen.add(fileID);
              let name = str(row.filename);
              if (name) {
                try {
                  const dec = coda.codec.utf8.decode(coda.codec.base64.decode(name));
                  if (dec && !/[\x00-\x1f\x7f]/.test(dec)) name = dec;
                } catch (_) {}
              }
              const track = isObj(row.song_info) ? mapSong(row.song_info) : null;
              const playable = int(row.matched) !== 2 && !!(track && track.data && track.data.qqMid);
              if (playable) items.push({ song: track, fileSize: 0 });
              else items.push({ fileId: fileID, fileName: name || (track ? track.title : '') });
            });
            if (int(data.has_more) !== 1 || items.length === prev) break;
          }
          return { items: items, hasMore: false };
        },
      },

      'coda.stats@1': {
        periods: [
          { title: '日', value: 1 },
          { title: '周', value: 2 },
          { title: '月', value: 3 },
          { title: '年', value: 4 },
        ],
        async getPlayRanking(userId, week) {
          return this.getListeningRank(week ? 2 : 4);
        },
        async getListeningRank(period) {
          const data = await collectionOperation('music.individuation.ListenReportSvr', 'GetRank', {
            type: period, uin: '', version: 'v2', token: '',
          }, requireCollectionCred());
          const out = [];
          for (const row of (Array.isArray(data.rank) ? data.rank : [])) {
            const s = isObj(row.track) ? mapSong(row.track) : null;
            if (s && typeof row.listenCnt === 'number' && row.listenCnt >= 0) {
              out.push({ song: s, playCount: row.listenCnt });
            }
          }
          return out;
        },
      },
    },
  });
};
