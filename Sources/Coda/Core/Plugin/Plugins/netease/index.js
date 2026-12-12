// NetEase Cloud Music (网易云音乐) for Coda.
//
// Ported from Coda's former Swift adapter (Sources/Coda/Core/API/Netease):
// weapi / eapi request encryption, QR sign-in, library, catalog, home and
// explore, recommendations, playback with quality checks, YRC lyrics,
// comments, play-history logs (NCBL wire format after
// NeteaseCloudMusicApiEnhanced/api-enhanced, MIT) and the cloud-drive upload
// flow (after MeloX, GPL-3.0-only).
//
// Song ids are NetEase's own positive numeric ids, kept as numeric strings,
// so songs, playlists and accounts saved by the Swift adapter carry on.
// Credentials are the cookies the Swift adapter kept: `MUSIC_U` and `__csrf`
// (new sign-ins add `userid`).

'use strict';

const SOURCE = 'netease';
const MUSIC = 'https://music.163.com';
const INTERFACE = 'https://interface.music.163.com';
const CLIENT_LOG = 'https://clientlog3.music.163.com';

const WEB_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
const API_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const EAPI_UA = 'NeteaseMusic 9.0.90/5038 (iPhone; iOS 16.2; zh_CN)';
const LYRIC_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
const LOG_VERSION = '3.1.35';
const LOG_UA = 'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/' + LOG_VERSION;

// weapi: two rounds of AES-128-CBC. The secret key is normally RSA-encrypted
// per request; a fixed key ships with its RSA ciphertext precomputed (the
// protocol value the Swift adapter used).
const WEAPI_PRESET_KEY = '0CoJUm6Qyw8W8jud';
const WEAPI_IV = '0102030405060708';
const WEAPI_SECRET_KEY = 'kumone2026abcDEF';
const WEAPI_ENC_SEC_KEY =
  '38cef2efdbcc1cfd6a44d81620dae5d23091f50ef27e01a1b1bb7e998e0fde2d' +
  '7ab6002a9e79a3c195f661cbde80e21e6245997b11b54d28407115822f95d447' +
  '7cc06b5a77de46fab6568410abf1229abef81b4c8588f386149010d190bb0b04' +
  'f064be330bd877a4d4b99514febbdb4335b10744b13d9f7ee24d314d6e62cdc9';
const EAPI_KEY = 'e82ckenh8dichen8';
const EAPI_SEPARATOR = '-36cd479b6b5-';

/** The mobile profile playback asks with first; the desktop one may answer -460. */
const IOS_PROFILE = { os: 'ios', appver: '9.0.90', osver: '16.2', channel: 'distribution' };
const CLOUD_BUCKET = 'jd-musicrep-privatecloud-audio-public';

const TIERS = ['standard', 'higher', 'exhigh', 'lossless', 'hires', 'jyeffect', 'sky', 'jymaster'];
const BASIC_TIERS = ['hires', 'lossless', 'exhigh', 'higher', 'standard'];
const PREMIUM_TIERS = ['jymaster', 'jyeffect', 'sky'];
const TIER_FIELDS = [['standard', 'l'], ['higher', 'm'], ['exhigh', 'h'], ['lossless', 'sq'], ['hires', 'hr'],
  ['jyeffect', 'je'], ['sky', 'sk'], ['jymaster', 'jm']];
const TIER_NAMES = {
  standard: '标准', higher: '较高', exhigh: '极高', lossless: '无损', hires: 'Hi-Res',
  jyeffect: '高清臻音', sky: '全景声（沉浸环绕声）', jymaster: '母带（超清母带）',
};

const STYLES = ['华语', '流行', '摇滚', '民谣', '电子', '轻音乐', '说唱', '爵士', '古典',
  '影视原声', 'ACG', '古风', '怀旧', '治愈', '放松', '伤感', '快乐', '学习', '工作', '运动', '驾车', '夜晚'];

const NEED_LOGIN = '需要登录';
const DECODING = '数据加载失败，请稍后重试';

/** @param {import('../../Coda/PluginSDK/coda').Coda} coda */
module.exports.activate = function (coda) {
  const fail = (code, message, details) => coda.sources.error(code, message, details);

  // ---------------------------------------------------------------------------
  // Values

  const str = (v) => (typeof v === 'string' ? v : typeof v === 'number' && isFinite(v) ? String(v) : '');
  const int = (v) => {
    if (typeof v === 'number' && isFinite(v)) return Math.trunc(v);
    if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return parseInt(v, 10);
    return null;
  };
  /** A positive numeric id of up to 20 digits. */
  const idString = (v) => {
    if (typeof v === 'number' && !Number.isInteger(v)) return null;
    const text = str(v);
    return /^[1-9]\d{0,19}$/.test(text) ? text : null;
  };
  const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const list = (v) => (Array.isArray(v) ? v : []);
  /** The first http(s) address with a host (`PlaylistCoverSource.firstValid`). */
  function firstValid(candidates) {
    for (const candidate of candidates) {
      const text = str(candidate).trim();
      if (/^https?:\/\/[^/?#\s]+/i.test(text)) return text;
    }
    return undefined;
  }
  /** The first value of `keys` that is a string, even an empty one (Swift's `??` of `try? decode(String)`). */
  function firstString(object, keys) {
    for (const key of keys) if (typeof object[key] === 'string') return object[key];
    return undefined;
  }

  /** Key order of Foundation's `.sortedKeys` (case-insensitive), as the adapter wrote these bodies. */
  function keyOrder(a, b) {
    const x = a.toLowerCase(), y = b.toLowerCase();
    if (x !== y) return x < y ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
  }
  /** JSON with sorted keys. */
  function sortedJSON(value) {
    if (Array.isArray(value)) return '[' + value.map(sortedJSON).join(',') + ']';
    if (value && typeof value === 'object') {
      return '{' + Object.keys(value).sort(keyOrder).map((k) => JSON.stringify(k) + ':' + sortedJSON(value[k])).join(',') + '}';
    }
    return JSON.stringify(value);
  }

  // ---------------------------------------------------------------------------
  // Mapping (mirrors the Swift models: Track, PlaylistSummary, AlbumSummary, ArtistSummary)

  function credits(rows) {
    const out = [];
    for (const row of list(rows)) {
      if (!isObject(row)) continue;
      const name = str(row.name);
      const id = idString(row.id);
      out.push(id ? { id: id, name: name } : { name: name });
    }
    return out;
  }

  function song(t) {
    if (!isObject(t)) return null;
    const id = idString(t.id);
    if (!id) return null;
    const artists = credits(Array.isArray(t.ar) ? t.ar : t.artists);
    const al = isObject(t.al) ? t.al : isObject(t.album) ? t.album : null;
    const out = {
      id: id,
      title: str(t.name),
      artists: artists,
      durationMs: Math.max(0, int(t.dt) != null ? int(t.dt) : int(t.duration) || 0),
      fee: int(t.fee) || 0,
    };
    if (al) {
      const albumID = idString(al.id);
      out.album = albumID ? { id: albumID, name: str(al.name) } : str(al.name);
      const coverUrl = str(al.picUrl);
      if (coverUrl) out.coverUrl = coverUrl;
    } else {
      out.album = '';
    }
    return out;
  }
  const songs = (rows) => list(rows).map(song).filter(Boolean);

  function playlist(p) {
    if (!isObject(p)) return null;
    const id = idString(p.id);
    if (!id) return null;
    const firstTrack = list(p.tracks)[0];
    const out = {
      id: id,
      title: str(p.name),
      trackCount: int(p.trackCount) || 0,
    };
    const coverUrl = firstValid([p.coverImgUrl, p.picUrl, isObject(firstTrack) && isObject(firstTrack.al) ? firstTrack.al.picUrl : null]);
    if (coverUrl) out.coverUrl = coverUrl;
    const playCount = int(p.playCount != null ? p.playCount : p.playcount);
    if (playCount != null && playCount > 0) out.playCount = playCount;
    const copywriter = typeof p.copywriter === 'string' && p.copywriter.trim() ? p.copywriter.trim() : null;
    if (copywriter) out.copywriter = copywriter;
    const owner = isObject(p.creator) ? idString(p.creator.userId) : null;
    if (owner) out.ownerId = owner;
    const creatorName = isObject(p.creator) && typeof p.creator.nickname === 'string' && p.creator.nickname.trim() ? p.creator.nickname.trim() : null;
    if (creatorName) out.creatorName = creatorName;
    if (int(p.specialType) === 5) out.isLiked = true;
    if (typeof p.subscribed === 'boolean') out.isSubscribed = p.subscribed;
    return out;
  }
  const playlists = (rows) => list(rows).map(playlist).filter(Boolean);

  function album(a) {
    if (!isObject(a)) return null;
    const id = idString(a.id);
    if (!id) return null;
    // AlbumSummary names the album's own artist first, else every credit.
    const artists = isObject(a.artist) && typeof a.artist.name === 'string' ? credits([a.artist]) : credits(a.artists);
    const out = { id: id, title: str(a.name), artists: artists };
    const coverUrl = firstString(a, ['picUrl', 'cover']);
    if (coverUrl) out.coverUrl = coverUrl;
    if (int(a.size) != null) out.trackCount = int(a.size);
    if (typeof a.subType === 'string') out.releaseType = a.subType;
    if (int(a.publishTime) != null) out.releaseDate = int(a.publishTime);
    return out;
  }
  const albums = (rows) => list(rows).map(album).filter(Boolean);

  function artist(a) {
    if (!isObject(a)) return null;
    const id = idString(a.id);
    if (!id) return null;
    const out = { id: id, name: str(a.name) };
    const coverUrl = firstString(a, ['picUrl', 'cover', 'avatar', 'img1v1Url']);
    if (coverUrl) out.coverUrl = coverUrl;
    if (typeof a.briefDesc === 'string' && a.briefDesc) out.description = a.briefDesc;
    return out;
  }
  const artists = (rows) => list(rows).map(artist).filter(Boolean);

  function comment(c) {
    if (!isObject(c) || int(c.commentId) == null) return null;
    const user = isObject(c.user) ? c.user : {};
    const out = {
      id: String(int(c.commentId)),
      content: str(c.content),
      time: typeof c.time === 'number' ? c.time : 0,
      likedCount: int(c.likedCount) || 0,
      liked: c.liked === true,
      user: { id: int(user.userId) || 0, nickname: isObject(c.user) ? str(user.nickname) : '网易云用户' },
    };
    if (typeof user.avatarUrl === 'string') out.user.avatarUrl = user.avatarUrl;
    const reply = list(c.beReplied)[0];
    if (isObject(reply)) {
      out.replyTo = { nickname: isObject(reply.user) ? str(reply.user.nickname) : '', content: str(reply.content) };
    }
    return out;
  }
  const comments = (rows) => list(rows).map(comment).filter(Boolean);

  /** A NetEase song id from a song this plugin or the old adapter gave Coda. */
  function songID(item) {
    const id = idString(item && item.id) || idString(item && item.songId);
    if (!id) throw fail('not-found', '歌曲信息已失效，请重新加载歌单或搜索');
    return id;
  }
  function itemID(item, label) {
    const id = idString(item && item.id);
    if (!id) throw fail('not-found', (label || '内容') + '信息无效，请重新打开页面');
    return id;
  }

  // ---------------------------------------------------------------------------
  // Request encryption

  function weapiForm(text) {
    const first = coda.crypto.aes.encrypt(text, WEAPI_PRESET_KEY, { mode: 'cbc', iv: WEAPI_IV, output: 'base64' });
    const second = coda.crypto.aes.encrypt(first, WEAPI_SECRET_KEY, { mode: 'cbc', iv: WEAPI_IV, output: 'base64' });
    return { params: second, encSecKey: WEAPI_ENC_SEC_KEY };
  }

  function eapiForm(apiPath, text) {
    const digest = coda.crypto.md5('nobody' + apiPath + 'use' + text + 'md5forencrypt');
    const data = apiPath + EAPI_SEPARATOR + text + EAPI_SEPARATOR + digest;
    return { params: coda.crypto.aes.encrypt(data, EAPI_KEY, { mode: 'ecb', output: 'hex' }).toUpperCase() };
  }

  /** Percent-encodes everything but RFC 3986 unreserved characters. */
  function encodeValue(value) {
    return encodeURIComponent(value).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  }
  const formBody = (fields) => Object.keys(fields).map((k) => k + '=' + encodeValue(fields[k])).join('&');
  const cookieHeader = (cookies) => Object.keys(cookies).map((k) => k + '=' + cookies[k]).join('; ');

  // ---------------------------------------------------------------------------
  // Cookies and session

  const AUTH_COOKIES = ['MUSIC_U', '__csrf'];
  /** Cookies the service set (NMTID…), kept across launches. Never the login. */
  let jar = coda.storage.get('cookies', {});
  if (!isObject(jar)) jar = {};
  /** The signed-in account's cookies: { MUSIC_U, __csrf }, its binding and cached account. */
  let session = null;
  let revision = 0;
  const pendingQR = new Map();

  function deviceID() {
    let id = coda.storage.get('deviceId');
    if (typeof id !== 'string' || !/^[0-9A-F]{52}$/.test(id)) {
      id = coda.codec.hex.encode(coda.crypto.randomBytes(26)).toUpperCase();
      coda.storage.set('deviceId', id);
    }
    return id;
  }
  const device = deviceID();

  /** Login cookies from saved credentials (account fields such as `userid` are not cookies). */
  function loginCookies(credentials) {
    const out = {};
    for (const key of Object.keys(credentials || {})) {
      if (['userid', 'nickname', 'avatar'].indexOf(key) >= 0) continue;
      const value = credentials[key];
      if (typeof value === 'string' && value && !/[;\r\n]/.test(value)) out[key] = value;
    }
    return out;
  }
  const validCredentials = (c) => !!c && typeof c.MUSIC_U === 'string' && c.MUSIC_U.length > 0;
  const fingerprint = (token) => coda.crypto.sha256(token);

  function mainCookies() {
    const cookies = Object.assign({}, jar);
    if (session) for (const key of AUTH_COOKIES) if (session.cookies[key]) cookies[key] = session.cookies[key];
    return cookies;
  }

  function parseSetCookies(response) {
    const pairs = [];
    let raw = [];
    try { raw = response.headers.getSetCookie(); } catch (_) { raw = []; }
    for (const line of raw) {
      const index = line.indexOf('=');
      if (index <= 0) continue;
      const name = line.slice(0, index).trim();
      const value = line.slice(index + 1).split(';')[0].trim();
      if (!name || !value || value === '""') continue;
      pairs.push([name, value]);
    }
    return pairs;
  }

  function saveRenewed() {
    if (!session) return;
    try {
      coda.secrets.set('session', JSON.stringify({ binding: session.binding, cookies: session.cookies }));
    } catch (_) { /* keychain unavailable: the renewed token lives for this launch */ }
  }

  /** Cookies a main-session reply set: the jar, and a renewed login for the same account. */
  function absorbMain(pairs, used, renewal) {
    let changed = false;
    for (const [name, value] of pairs) {
      if (AUTH_COOKIES.indexOf(name) >= 0) {
        if (!renewal || !session || !used || used !== session) continue;
        if (session.cookies[name] !== value) { session.cookies[name] = value; changed = true; }
        continue;
      }
      if (jar[name] !== value) { jar[name] = value; coda.storage.set('cookies', jar); }
    }
    if (changed) saveRenewed();
  }

  function requireSession() {
    if (!session) throw fail('auth-required', NEED_LOGIN);
    return session;
  }

  // ---------------------------------------------------------------------------
  // Transport

  /**
   * One request context: the cookies it sends and where the reply's cookies go.
   * `main` is the shared jar plus the signed-in account; `isolated(cookies)`
   * is a client of its own (QR sign-in, checking saved credentials, logout).
   */
  function mainContext() {
    const used = session;
    return { cookies: mainCookies(), absorb: (pairs, renewal) => absorbMain(pairs, used, renewal), session: used };
  }
  function isolated(cookies, store) {
    return { cookies: Object.assign({}, cookies), absorb: (pairs) => { if (store) for (const [k, v] of pairs) store[k] = v; }, session: null };
  }

  async function post(url, init, context, renewal) {
    let response;
    try {
      response = await coda.net.fetch(url, init);
    } catch (error) {
      throw fail('network', (error && error.message) || '网络错误');
    }
    if (context && context.absorb) context.absorb(parseSetCookies(response), renewal);
    if (!response.ok) throw fail('network', '网络错误 (' + response.status + ')', { status: response.status });
    return response;
  }

  async function body(response) {
    let text;
    try { text = await response.text(); } catch (_) { throw fail('invalid-response', DECODING); }
    if (!text) return { json: null, text: '' };
    try { return { json: JSON.parse(text), text: text }; } catch (_) { throw fail('invalid-response', DECODING); }
  }

  /** `NeteaseClient.decoded`: a `code` other than 200 is an error; 301 needs a login. */
  function check(json) {
    if (!isObject(json)) throw fail('invalid-response', DECODING);
    const code = int(json.code);
    if (code != null && code !== 200) {
      if (code === 301) throw fail('auth-required', NEED_LOGIN, { code: code });
      const message = str(json.message) || str(json.msg);
      throw fail('rejected', message || '接口错误 (' + code + ')', { code: code });
    }
    return json;
  }

  /**
   * `/eapi/...` on interface.music.163.com, desktop profile. Options:
   * `context`, `overrides` (header and Cookie), `raw` (no code check),
   * `text` (also return the body text), `absorb` (false: ignore Set-Cookie).
   */
  async function eapi(path, payload, options) {
    options = options || {};
    const context = options.context || mainContext();
    const cookies = context.cookies;
    const now = Date.now();
    const header = {
      os: 'pc', appver: '3.1.17.204416', osver: 'Microsoft-Windows-10-Professional-build-19045-64bit',
      deviceId: device, versioncode: '140', mobilename: '', buildver: String(Math.floor(now / 1000)),
      resolution: '1920x1080', channel: 'netease',
      requestId: now + '_' + String(Math.floor(Math.random() * 10000)).padStart(4, '0'),
      __csrf: cookies.__csrf || '',
    };
    if (cookies.MUSIC_U) header.MUSIC_U = cookies.MUSIC_U;
    if (cookies.NMTID) header.NMTID = cookies.NMTID;
    Object.assign(header, options.overrides || {});
    const text = JSON.stringify(Object.assign({}, payload || {}, { header: header, e_r: false }));
    const response = await post(INTERFACE + '/eapi' + path, {
      method: 'POST', userAgent: EAPI_UA, cookies: false, timeout: options.timeout || 15000,
      headers: {
        Referer: 'https://music.163.com', 'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: cookieHeader(Object.assign({}, cookies, header)),
      },
      body: formBody(eapiForm('/api' + path, text)),
    }, options.absorb === false ? null : context, path === '/login/token/refresh');
    const result = await body(response);
    if (options.text) return result;
    return options.raw ? result.json : check(result.json);
  }

  /** `/weapi/...` on music.163.com (comments, NOS tokens). */
  async function weapi(path, payload, options) {
    options = options || {};
    const context = options.context || mainContext();
    const cookies = context.cookies;
    const csrf = cookies.__csrf || '';
    const data = Object.assign({}, payload || {}, { csrf_token: csrf });
    let url = MUSIC + '/weapi' + path;
    if (csrf) url += (url.indexOf('?') >= 0 ? '&' : '?') + 'csrf_token=' + csrf;
    const sent = Object.assign({}, cookies);
    if (sent.os == null) sent.os = 'pc';
    if (sent.appver == null) sent.appver = '3.1.17';
    const response = await post(url, {
      method: 'POST', userAgent: WEB_UA, cookies: false, timeout: 15000,
      headers: { Referer: 'https://music.163.com', 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookieHeader(sent) },
      body: formBody(weapiForm(JSON.stringify(data))),
    }, context, false);
    const result = await body(response);
    if (options.text) return result;
    return options.raw ? result.json : check(result.json);
  }

  /** A plain web form to `/api/...`, for endpoints that reject eapi with -460. */
  async function webForm(path, form, overrides) {
    const context = mainContext();
    const response = await post(MUSIC + '/api' + path, {
      method: 'POST', userAgent: API_UA, cookies: false, timeout: 15000,
      headers: {
        Referer: 'https://music.163.com/', 'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: cookieHeader(Object.assign({}, context.cookies, overrides || {})),
      },
      body: formBody(form),
    }, context, false);
    return check((await body(response)).json);
  }

  /** The lyric transport profile (MeloX's, GPL-3.0-only): iOS header, sorted JSON. */
  async function lyricsEAPI(path, payload) {
    const context = mainContext();
    const cookies = context.cookies;
    const now = Date.now();
    const header = {
      os: 'ios', appver: '9.0.90', osver: '18.0', buildver: String(Math.floor(now / 1000)),
      channel: 'distribution', requestId: now + '_0000', __csrf: cookies.__csrf || '',
    };
    if (cookies.MUSIC_U) header.MUSIC_U = cookies.MUSIC_U;
    const text = sortedJSON(Object.assign({}, payload, { header: header, e_r: false }));
    const response = await post(INTERFACE + '/eapi' + path, {
      method: 'POST', userAgent: LYRIC_UA, cookies: false, timeout: 20000,
      headers: {
        Referer: 'https://music.163.com', 'Content-Type': 'application/x-www-form-urlencoded', Accept: '*/*',
        Cookie: cookieHeader(cookies),
      },
      body: formBody(eapiForm('/api' + path, text)),
    }, context, false);
    return check((await body(response)).json);
  }

  // ---------------------------------------------------------------------------
  // Account

  async function account(context) {
    const json = await eapi('/nuser/account/get', {}, { context: context });
    return isObject(json.profile) && int(json.profile.userId) != null ? json.profile : null;
  }

  function profileOf(p) {
    const out = { userId: String(int(p.userId)), nickname: str(p.nickname) };
    if (typeof p.avatarUrl === 'string' && p.avatarUrl) out.avatarUrl = p.avatarUrl;
    out.vipType = int(p.vipType) || 0;
    return out;
  }

  /** The signed-in account's user id, read once per session. */
  async function currentUID() {
    const current = requireSession();
    if (current.uid) return current.uid;
    if (current.credentials.userid && idString(current.credentials.userid)) {
      current.uid = current.credentials.userid;
      return current.uid;
    }
    const profile = await account();
    if (!profile) throw fail('auth-required', NEED_LOGIN);
    if (session === current) current.uid = String(int(profile.userId));
    return String(int(profile.userId));
  }

  function expiry(value) {
    if (typeof value === 'number' && isFinite(value)) return value > 100000000000 ? value : value * 1000;
    if (typeof value !== 'string') return null;
    if (value.length !== 8 && /^\d+(\.\d+)?$/.test(value)) return expiry(Number(value));
    let m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2}))?$/.exec(value);
    if (!m) m = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
    if (!m) return null;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) - 8 * 3600 * 1000;
  }

  /** `MusicMembership.netease`. */
  function membershipName(json) {
    if (!isObject(json) || int(json.code) !== 200 || !isObject(json.data)) return '会员状态未知';
    let recognized = false;
    for (const [key, name] of [['redplus', '黑胶SVIP'], ['associator', '黑胶VIP'], ['musicPackage', '音乐包']]) {
      const product = json.data[key];
      if (!isObject(product)) continue;
      const end = expiry(product.expireTime);
      if (end == null) continue;
      recognized = true;
      if (end > Date.now()) return name;
    }
    return recognized ? '非会员' : '会员状态未知';
  }

  /** Renews the login cookie at most once per calendar day (`prepareSession`). */
  function renewDaily() {
    const today = new Date();
    const day = today.getFullYear() * 10000 + (today.getMonth() + 1) * 100 + today.getDate();
    if (coda.storage.get('lastRefresh', 0) >= day) return;
    coda.storage.set('lastRefresh', day);
    eapi('/login/token/refresh', {}, { raw: true }).catch(() => {});
  }

  // ---------------------------------------------------------------------------
  // Catalog helpers

  /** Song details by id, in the order asked, in chunks. */
  async function songDetails(ids) {
    const unique = Array.from(new Set(ids.filter((id) => idString(id))));
    const found = new Map();
    for (let index = 0; index < unique.length; index += 500) {
      const chunk = unique.slice(index, index + 500);
      const c = '[' + chunk.map((id) => '{"id":' + id + '}').join(',') + ']';
      const json = await eapi('/v3/song/detail', { c: c });
      for (const row of list(json.songs)) {
        const mapped = song(row);
        if (mapped && !found.has(mapped.id)) found.set(mapped.id, mapped);
      }
    }
    return found;
  }

  async function playlistPage(id, n) {
    const json = await eapi('/v6/playlist/detail', { id: Number(id), n: n, s: n === 100000 ? 8 : 0 });
    if (!isObject(json.playlist)) throw fail('invalid-response', DECODING);
    return json.playlist;
  }

  /** Every song of a playlist in membership order, filling in the ones the page left out. */
  async function playlistSongs(detail) {
    const known = new Map();
    for (const mapped of songs(detail.tracks)) if (!known.has(mapped.id)) known.set(mapped.id, mapped);
    let ids = list(detail.trackIds).map((ref) => isObject(ref) ? idString(ref.id) : null).filter(Boolean);
    if (!ids.length) return Array.from(known.values());
    const missing = ids.filter((id) => !known.has(id));
    if (missing.length) {
      const more = await songDetails(missing);
      for (const [id, value] of more) known.set(id, value);
    }
    return ids.map((id) => known.get(id)).filter(Boolean);
  }

  function firstTrackCover(detail) {
    const firstID = isObject(list(detail.trackIds)[0]) ? idString(list(detail.trackIds)[0].id) : null;
    const tracks = list(detail.tracks);
    const first = firstID ? tracks.find((t) => isObject(t) && idString(t.id) === firstID) : tracks[0];
    return isObject(first) && isObject(first.al) ? first.al.picUrl : null;
  }

  /** `NeteaseAPI.playlistCover`. */
  async function playlistCover(id) {
    const detail = await playlistPage(id, 1);
    const own = firstValid([detail.coverImgUrl, firstTrackCover(detail)]);
    if (own) return own;
    const first = list(detail.trackIds)[0];
    const firstID = isObject(first) ? idString(first.id) : null;
    if (!firstID) return null;
    const found = await songDetails([firstID]);
    const hit = found.get(firstID);
    return firstValid([hit && hit.coverUrl]) || null;
  }

  async function searchPage(keyword, type, limit, offset) {
    const json = await eapi('/cloudsearch/pc', { s: str(keyword), type: type, limit: limit, offset: offset, total: true });
    return isObject(json.result) ? json.result : {};
  }

  /** Every page of a saved list; a page that repeats what is known ends it. */
  async function sublist(path) {
    const items = [];
    const seen = new Set();
    let next = 0;
    for (let page = 0; page < 40; page++) {
      const json = await eapi(path, { limit: 500, offset: next, total: true });
      const rows = list(json.data);
      const fresh = rows.filter((row) => isObject(row) && int(row.id) != null && !seen.has(int(row.id)) && seen.add(int(row.id)));
      for (const row of fresh) items.push(row);
      next += rows.length;
      const more = typeof json.hasMore === 'boolean' ? json.hasMore : next < (int(json.count) || 0);
      if (!fresh.length || !more) break;
    }
    return items;
  }

  /** `RadarPlaylist(brief:)`: the radar name and its seed-song line, split at the last `|`. */
  function radarLabel(id, name, coverUrl) {
    name = str(name).trim();
    let title, subtitle = null;
    const separator = name.lastIndexOf('|');
    if (separator >= 0) {
      const label = name.slice(separator + 1).trim();
      const intro = name.slice(0, separator).trim();
      const introIsLabel = intro.indexOf('雷达') >= 0 || /歌单$/.test(intro);
      const labelIsLabel = label.indexOf('雷达') >= 0 || /歌单$/.test(label);
      if (introIsLabel && !labelIsLabel) { title = intro; subtitle = label || null; }
      else if (labelIsLabel) { title = label || '雷达歌单'; subtitle = intro || null; }
      else title = name;
    } else {
      title = name || '雷达歌单';
    }
    return { id: id, title: title, subtitle: subtitle, coverUrl: typeof coverUrl === 'string' ? coverUrl : null };
  }

  async function radarPlaylists() {
    const json = await eapi('/pc/customize/block/page', { newStyle: true });
    const blocks = isObject(json.data) ? list(json.data.blocks).filter((b) => isObject(b) && b.code === 'CUSTOMIZE_PLAYLIST_MGC') : [];
    if (!blocks.length || !blocks.every((b) => Array.isArray(b.creatives))) throw fail('invalid-response', DECODING);
    const seen = new Set();
    const source = [];
    for (const creative of blocks.flatMap((b) => b.creatives)) {
      if (!isObject(creative)) continue;
      const resource = list(creative.resources).find((r) => isObject(r) && (r.resourceType === 'playlist' || r.resourceType === 'list') &&
        r.valid !== false && (int(r.resourceId) || 0) > 0);
      if (!resource) continue;
      const id = String(int(resource.resourceId));
      if (seen.has(id)) continue;
      seen.add(id);
      const ui = isObject(creative.uiElement) ? creative.uiElement : {};
      const image = isObject(list(ui.images)[0]) ? list(ui.images)[0].imageUrl : null;
      source.push(radarLabel(id, isObject(ui.mainTitle) ? ui.mainTitle.title : '', image));
    }
    return Promise.all(source.map(async (entry) => {
      let brief;
      try { brief = await playlistPage(entry.id, 1); } catch (_) { brief = null; }
      if (!brief || idString(brief.id) !== entry.id) return entry;
      const hasName = str(brief.name).trim().length > 0;
      const label = hasName ? radarLabel(entry.id, brief.name, brief.coverImgUrl) : entry;
      const intro = entry.subtitle != null ? entry.subtitle : entry.title === label.title ? null : entry.title;
      let cover = firstValid([brief.coverImgUrl, entry.coverUrl]);
      if (!cover) {
        try { cover = await radarFirstSongCover(brief); } catch (_) { cover = null; }
      }
      return { id: entry.id, title: label.title, subtitle: intro != null ? intro : label.subtitle, coverUrl: cover || null };
    })).then((items) => items.map((item) => {
      const out = { id: item.id, title: item.title, subscribable: false };
      if (item.subtitle) out.subtitle = item.subtitle;
      if (item.coverUrl) out.coverUrl = item.coverUrl;
      return out;
    }));
  }

  async function radarFirstSongCover(brief) {
    const firstRef = list(brief.trackIds)[0];
    const firstID = (isObject(firstRef) && idString(firstRef.id)) || (isObject(list(brief.tracks)[0]) && idString(brief.tracks[0].id));
    if (!firstID) return null;
    const inline = list(brief.tracks).find((t) => isObject(t) && idString(t.id) === firstID);
    if (inline && isObject(inline.al) && str(inline.al.picUrl).trim()) return inline.al.picUrl;
    const found = await songDetails([firstID]);
    const hit = found.get(firstID);
    return hit && hit.coverUrl && hit.coverUrl.trim() ? hit.coverUrl : null;
  }

  /** `NeteaseAPI.decodeHomeDiscovery`: only the playlist, trending and regional modules. */
  function homeDiscovery(root) {
    if (!isObject(root) || !isObject(root.data) || !Array.isArray(root.data.blocks)) throw fail('invalid-response', DECODING);
    check(root);
    const title = (ui, key) => (isObject(ui) && isObject(ui[key]) && typeof ui[key].title === 'string' ? ui[key].title : null);
    const result = {};
    const kinds = {};
    for (const block of root.data.blocks) {
      if (!isObject(block)) continue;
      const ui = block.uiElement;
      const creatives = list(block.creatives);
      const creativeUI = isObject(creatives[0]) ? creatives[0].uiElement : null;
      const label = (title(ui, 'subTitle') || title(ui, 'mainTitle') || title(creativeUI, 'mainTitle') || '').replace(/\s/g, '');
      const code = str(block.blockCode).toUpperCase();
      let slot;
      if (code === 'HOMEPAGE_BLOCK_PLAYLIST_RCMD' || label === '推荐歌单') slot = 'playlists';
      else if (label.indexOf('最近的热门歌曲') >= 0 || label.indexOf('分地区热门') >= 0) slot = 'regional';
      else if (label.indexOf('近期云村热播') >= 0 || label.indexOf('近期热播') >= 0 || code === 'HOMEPAGE_BLOCK_STYLE_RCMD') slot = 'trending';
      else continue;
      if (slot !== 'regional' && result[slot]) continue;
      let lists = [];
      let tracks = [];
      const listIDs = new Set();
      const songIDs = new Set();
      for (const creative of creatives) {
        for (const resource of list(isObject(creative) ? creative.resources : null)) {
          if (!isObject(resource) || resource.valid === false) continue;
          const type = str(resource.resourceType).toLowerCase();
          const id = int(resource.resourceId) || 0;
          const resourceUI = resource.uiElement;
          const ext = isObject(resource.resourceExtInfo) ? resource.resourceExtInfo : {};
          if ((type === 'list' || type === 'playlist') && id > 0) {
            const name = title(resourceUI, 'mainTitle') || '';
            const image = isObject(resourceUI) && isObject(resourceUI.image) ? resourceUI.image.imageUrl : null;
            const mapped = playlist({
              id: id,
              name: name,
              picUrl: image,
              copywriter: title(resourceUI, 'subTitle'),
              playCount: ext.playCount,
            });
            if (mapped && name && !listIDs.has(mapped.id)) { listIDs.add(mapped.id); lists.push(mapped); }
          } else if (type === 'song') {
            const object = isObject(ext.songData) ? ext.songData : isObject(ext.song) ? ext.song : null;
            const mapped = song(object);
            if (!mapped || !mapped.title || songIDs.has(mapped.id)) continue;
            songIDs.add(mapped.id);
            tracks.push(mapped);
          }
        }
      }
      if (lists.length) {
        if (kinds[slot] === 'playlists') {
          const seen = new Set(result[slot].map((p) => p.id));
          lists = result[slot].concat(lists.filter((p) => !seen.has(p.id)));
        }
        result[slot] = lists;
        kinds[slot] = 'playlists';
      } else if (tracks.length) {
        if (kinds[slot] === 'songs') {
          const seen = new Set(result[slot].map((s) => s.id));
          tracks = result[slot].concat(tracks.filter((s) => !seen.has(s.id)));
        }
        if (kinds[slot] !== 'playlists') { result[slot] = tracks; kinds[slot] = 'songs'; }
      }
    }
    return result;
  }

  // ---------------------------------------------------------------------------
  // Playback

  const rank = (tier) => TIERS.indexOf(tier);
  /** `DownloadSourceSearch.rank`: the premium mixes share one rank. */
  const fidelity = (tier) => Math.min(TIERS.indexOf(tier), 5);
  const bitrateBPS = (v) => (typeof v === 'number' && isFinite(v) && v > 0 ? (v < 1000 ? v * 1000 : v) : null);
  function lossyTier(bitrate) {
    if (bitrate == null) return null;
    if (bitrate <= 128000) return 'standard';
    if (bitrate <= 192000) return 'higher';
    return 'exhigh';
  }
  const isLossless = (codec) => ['flac', 'alac', 'wav', 'wave', 'pcm', 'lpcm', 'ape'].indexOf(str(codec).toLowerCase()) >= 0;
  const isLossy = (codec) => ['aac', 'mp4a', 'he-aac', 'mp3', 'mpeg', 'opus', 'vorbis', 'ogg'].indexOf(str(codec).toLowerCase()) >= 0;

  /** `SongURLData.resolvedAudioQuality`. */
  function resolvedTier(stream) {
    const level = stream.level;
    if (typeof level === 'string' && TIERS.indexOf(level) >= 0) return level;
    if (typeof level === 'string' && level) return null;
    if (['flac', 'alac', 'wav', 'ape'].indexOf(str(stream.type).toLowerCase()) >= 0) return 'lossless';
    const br = int(stream.br) || 0;
    if (br <= 0) return null;
    if (br <= 128000) return 'standard';
    if (br <= 192000) return 'higher';
    if (br <= 320000) return 'exhigh';
    return null;
  }

  function unifiedTitle(tier, reportedBitrate, byteCount, durationSeconds) {
    const name = TIER_NAMES[tier] || tier;
    let bitrate = typeof reportedBitrate === 'number' && reportedBitrate > 0 ? reportedBitrate : null;
    let estimated = false;
    if (bitrate == null && byteCount > 0 && durationSeconds > 0) { bitrate = byteCount * 8 / durationSeconds; estimated = true; }
    if (!bitrate || !isFinite(bitrate)) return name;
    let text = (bitrate / 1000).toFixed(1);
    if (/\.0$/.test(text)) text = text.slice(0, -2);
    return name + ' · ' + (estimated ? '约' : '') + text + ' kbps';
  }

  /** `NeteaseRefusal.describe`. */
  function refusal(code, fee) {
    if (fee === 1) return 'VIP 专属，当前账号没有播放权限';
    if (fee === 4) return '付费专辑，需要购买';
    if (code === 404 || code === -110 || code === -105) return '无版权或已下架';
    if (code === 301) return '需要登录';
    if (code != null && code !== 200) return '播放请求被拒绝（' + code + '）';
    return '没有返回播放地址';
  }

  const secure = (address) => str(address).replace(/^http:\/\//, 'https://');

  /** The tier a stream's first bytes show (`AudioQualityCheck.remoteProbe`). */
  async function remoteTier(address, bitrate) {
    try {
      const response = await coda.net.fetch(secure(address), { headers: { Range: 'bytes=0-41' }, cookies: false, timeout: 5000 });
      if (response.status < 200 || response.status > 299) return null;
      const bytes = (await response.bytes()).subarray(0, 42);
      if (bytes.length === 42 && bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43 &&
          (bytes[4] & 0x7f) === 0 && bytes[5] === 0 && bytes[6] === 0 && bytes[7] === 34) {
        const sampleRate = (bytes[18] << 12) | (bytes[19] << 4) | (bytes[20] >> 4);
        const bitDepth = (((bytes[20] & 1) << 4) | (bytes[21] >> 4)) + 1;
        if (sampleRate > 0) return sampleRate > 48000 || bitDepth > 16 ? 'hires' : 'lossless';
        return null;
      }
      const type = str(response.headers.get('content-type')).split(';')[0].trim().toLowerCase();
      const mp3 = type === 'audio/mpeg' && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
      const adts = type === 'audio/aac' && bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0;
      return mp3 || adts ? lossyTier(bitrate) || 'standard' : null;
    } catch (_) {
      return null;
    }
  }

  /** `NeteaseAPI.songURL`: one tier; a CD-class file named Hi-Res is checked. */
  async function songURL(id, level) {
    const payload = { ids: '[' + id + ']', level: level, encodeType: 'flac' };
    if (level === 'sky') payload.immerseType = 'c51';
    let json;
    try {
      json = await eapi('/song/enhance/player/url/v1', payload, { overrides: IOS_PROFILE });
    } catch (error) {
      if (!(error && error.details && error.details.code === -460)) throw error;
      json = await eapi('/song/enhance/player/url/v1', payload);
    }
    const out = [];
    for (const raw of list(json.data)) {
      if (!isObject(raw) || int(raw.id) == null) continue;
      const stream = Object.assign({}, raw, { reportedLevel: raw.level });
      const reported = resolvedTier(stream);
      if (stream.url && !stream.freeTrialInfo && (reported === 'lossless' || reported === 'hires')) {
        const bitrate = bitrateBPS(int(stream.br) || 0);
        const codec = str(stream.type);
        const verified = isLossy(codec) ? lossyTier(bitrate) || 'standard' : await remoteTier(stream.url, bitrate);
        if (verified) stream.level = verified;
        else if (reported === 'hires') stream.level = isLossless(codec) ? 'lossless' : null;
      }
      out.push(stream);
    }
    return out;
  }

  /** `NeteaseAPI.preferredSongURL`: the asked tier, then lower ones only while they can improve the answer. */
  async function preferredSongURL(id, quality) {
    const selected = Math.max(0, rank(quality));
    const asked = TIERS.indexOf(quality) >= 0 ? quality : 'standard';
    const candidates = [asked].concat(BASIC_TIERS.filter((tier) => rank(tier) < selected));
    let best = null, refused = null, bestRank = -1, lastError = null;
    for (const candidate of candidates) {
      if (best && !best.freeTrialInfo && bestRank >= rank(candidate)) break;
      try {
        const result = (await songURL(id, candidate)).find((s) => String(int(s.id)) === id);
        if (result && !result.url) refused = refused || result;
        const code = int(result && result.code);
        if (!result || (code != null && code !== 200) || !/^https?:\/\/[^/?#\s]+/i.test(str(result.url))) continue;
        if (result.freeTrialInfo) { if (!best) best = result; continue; }
        const actual = resolvedTier(result);
        const r = actual ? rank(actual) : -1;
        if (!best || best.freeTrialInfo || r > bestRank) { best = result; bestRank = r; }
      } catch (error) {
        lastError = error;
      }
    }
    if (best) return best;
    if (refused) return refused;
    if (lastError) throw lastError;
    return null;
  }

  /** `NeteaseAPI.songQualityDetail`: every tier the song lists with real bytes. */
  async function listedTiers(id) {
    function options(detail) {
      if (!isObject(detail)) return [];
      const duration = (typeof detail.dt === 'number' ? detail.dt : 0) / 1000;
      const out = [];
      for (const [tier, field] of TIER_FIELDS) {
        const resource = detail[field];
        if (!isObject(resource)) continue;
        const br = int(resource.br) || 0;
        const size = typeof resource.size === 'number' ? resource.size : 0;
        if (br <= 0 && size <= 0) continue;
        out.push({ quality: tier, title: unifiedTitle(tier, br > 0 ? br : null, size, duration) });
      }
      return out;
    }
    try {
      const json = await eapi('/song/music/detail/get', { songId: Number(id) });
      const found = options(json.data);
      if (found.length) return found;
    } catch (_) { /* the basic detail answers */ }
    const json = await eapi('/v3/song/detail', { c: '[{"id":' + id + '}]' });
    return options(list(json.songs)[0]);
  }

  /** `NeteaseAPI.checkedOption`: one listed tier as the account's playback answer shows it. */
  function checkedOption(option, data) {
    if (!data) return option;
    const code = int(data.code);
    if ((code != null && code !== 200) || !str(data.url)) return Object.assign({}, option, { restriction: refusal(code, int(data.fee) || 0) });
    if (data.freeTrialInfo) return Object.assign({}, option, { restriction: '仅提供试听片段，当前账号没有完整播放权限' });
    const tier = resolvedTier(data);
    if (!tier) return option;
    const bitrate = bitrateBPS(int(data.br) || 0);
    const title = unifiedTitle(tier, bitrate, int(data.size) || 0, (int(data.time) || 0) / 1000);
    const reported = TIERS.indexOf(data.reportedLevel) >= 0 ? data.reportedLevel : null;
    if (reported && (fidelity(reported) < fidelity(option.quality) ||
        (PREMIUM_TIERS.indexOf(option.quality) >= 0 && reported !== option.quality))) {
      return Object.assign({}, option, { restriction: '当前账号无此音质的播放权限，实际可播放' + title });
    }
    if (fidelity(tier) < fidelity(option.quality)) return Object.assign({}, option, { actual: tier });
    // The average bitrate caps the tier (`AudioQualityOption.checked`).
    if (bitrate != null && !(fidelity(option.quality) >= fidelity('lossless') && bitrate >= 360000)) {
      const ceiling = lossyTier(bitrate);
      if (ceiling && fidelity(ceiling) < fidelity(option.quality)) return Object.assign({}, option, { actual: ceiling });
    }
    return option;
  }

  // ---------------------------------------------------------------------------
  // Play-history logs (NCBL)

  function le16(value) { return new Uint8Array([value & 255, (value >>> 8) & 255]); }
  function le32(value) { return new Uint8Array([value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255]); }
  const read32 = (bytes, offset) => (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
  const concat = (parts) => coda.codec.concat.apply(null, parts);

  function chacha20(data, key, nonce, counter) {
    const output = new Uint8Array(data.length);
    const state = new Uint32Array(16);
    const work = new Uint32Array(16);
    const rotate = (v, n) => ((v << n) | (v >>> (32 - n))) >>> 0;
    function quarter(s, a, b, c, d) {
      s[a] = s[a] + s[b]; s[d] = rotate(s[d] ^ s[a], 16);
      s[c] = s[c] + s[d]; s[b] = rotate(s[b] ^ s[c], 12);
      s[a] = s[a] + s[b]; s[d] = rotate(s[d] ^ s[a], 8);
      s[c] = s[c] + s[d]; s[b] = rotate(s[b] ^ s[c], 7);
    }
    for (let offset = 0; offset < data.length; offset += 64) {
      state[0] = 0x61707865; state[1] = 0x3320646e; state[2] = 0x79622d32; state[3] = 0x6b206574;
      for (let i = 0; i < 8; i++) state[4 + i] = read32(key, i * 4);
      state[12] = (counter + offset / 64) >>> 0;
      state[13] = read32(nonce, 0); state[14] = read32(nonce, 4); state[15] = read32(nonce, 8);
      work.set(state);
      for (let round = 0; round < 10; round++) {
        quarter(work, 0, 4, 8, 12); quarter(work, 1, 5, 9, 13); quarter(work, 2, 6, 10, 14); quarter(work, 3, 7, 11, 15);
        quarter(work, 0, 5, 10, 15); quarter(work, 1, 6, 11, 12); quarter(work, 2, 7, 8, 13); quarter(work, 3, 4, 9, 14);
      }
      const end = Math.min(64, data.length - offset);
      for (let i = 0; i < end; i++) {
        const word = (work[i >> 2] + state[i >> 2]) >>> 0;
        output[offset + i] = data[offset + i] ^ ((word >>> ((i & 3) * 8)) & 255);
      }
    }
    return output;
  }

  /** The session key under NCBL's fixed 256-bit modulus, exponent 65537 (`NeteasePlaybackLog.rsaWrap`). */
  const NCBL_MODULUS = BigInt('0xfd90bd466ff9bc8a3fec2fbcf263b90d5c564879fa5d7aab89b31c1d5cb4139d');
  function rsaWrap(key) {
    let base = BigInt('0x' + coda.codec.hex.encode(key)) % NCBL_MODULUS;
    let exponent = 65537n;
    let result = 1n;
    while (exponent > 0n) {
      if (exponent & 1n) result = (result * base) % NCBL_MODULUS;
      base = (base * base) % NCBL_MODULUS;
      exponent >>= 1n;
    }
    return coda.codec.hex.decode(result.toString(16).padStart(64, '0'));
  }

  /** A Zstandard frame of raw blocks (`NeteasePlaybackLog.zstdFrame`). */
  function zstdFrame(data) {
    const parts = [new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0xa0]), le32(data.length)];
    let offset = 0;
    do {
      const count = Math.min(128 * 1024, data.length - offset);
      const last = offset + count === data.length;
      const block = (count << 3) | (last ? 1 : 0);
      parts.push(new Uint8Array([block & 255, (block >>> 8) & 255, (block >>> 16) & 255]));
      parts.push(data.subarray(offset, offset + count));
      offset += count;
      if (last) break;
    } while (offset < data.length);
    return concat(parts);
  }

  function ncblPacket(metadata, record) {
    const key = coda.crypto.randomBytes(32);
    if (key[0] >= 0xa3) key[0] = 0xa2;
    const identifier = coda.crypto.randomBytes(16);
    identifier[6] = (identifier[6] & 0x0f) | 0x40;
    identifier[8] = (identifier[8] & 0x3f) | 0x80;
    const base = read32(coda.crypto.randomBytes(4), 0) & 0xffff;
    const wrapped = rsaWrap(key);
    const counter = read32(identifier, 12) >>> 2;
    const nonce = identifier.subarray(0, 12);
    const encryptedMetadata = chacha20(metadata, wrapped, nonce, counter);
    const compressed = zstdFrame(record);
    const frames = [];
    let count = 0;
    for (let offset = 0; offset < compressed.length; offset += 0x8000) {
      const cipher = chacha20(compressed.subarray(offset, Math.min(offset + 0x8000, compressed.length)), key, nonce, counter);
      frames.push(le16(cipher.length), le32(base + count), cipher);
      count += 1;
    }
    const frameBytes = concat(frames);
    return concat([
      coda.codec.utf8.encode('NCBL'), le32(3), le16(74 + metadata.length), identifier, wrapped,
      le32(base), le32(base + count - 1), le32(frameBytes.length), le16(0x4343), le16(encryptedMetadata.length),
      encryptedMetadata, frameBytes,
    ]);
  }

  /** `NeteasePlaybackLog.upload` + `NeteaseClient.uploadPlaybackLog`. */
  async function uploadPlaybackLog(entry, event, seconds, completed) {
    const cookies = mainCookies();
    if (!cookies.MUSIC_U) throw fail('auth-required', NEED_LOGIN);
    const now = Date.now();
    const metadata = {
      'JSESSIONID-WYYY': cookies['JSESSIONID-WYYY'] || '', MUSIC_U: cookies.MUSIC_U, __csrf: cookies.__csrf || '',
      NMTID: cookies.NMTID || '', WEVNSM: '1.0.0',
      WNMCID: cookies.WNMCID || device.slice(0, 6).toLowerCase() + '.' + now + '.01.0',
      _iuqxldmzr_: '33', _ntes_nnid: cookies._ntes_nnid || ',', _ntes_nuid: cookies._ntes_nuid || '',
      appver: LOG_VERSION + '.205293', channel: 'netease', clientSign: cookies.clientSign || '', deviceId: device,
      mode: '', ntes_kaola_ad: '1', os: 'pc', osver: 'Microsoft-Windows-10-Professional-build-19045-64bit',
    };
    const fields = {
      mode: 'circulation', download: 0, alg: '', status: 'front', id: entry.id, type: 'song', is_listentogether: 0,
      source: 'list', is_heart: 0, resource_ratio: '', resource_time: Math.max(0, entry.duration), musiceffect_id: '',
      app_mode: event === '_plv' ? 2 : 1, vipType: cookies.vipType || '', fee: entry.fee, file: 4, rightSource: 0,
      sourceId: entry.sourceId, sourcetype: 'track', libra_abt: '', channel: 'netease', curStartChannel: '',
    };
    if (entry.quality) fields.bitrate_level = entry.quality;
    if (entry.bitrate > 0) fields.bitrate = entry.bitrate;
    if (event === '_pld') {
      const elapsed = entry.duration > 0 ? Math.min(Math.max(0, seconds), entry.duration) : Math.max(0, seconds);
      fields.time = elapsed;
      fields.realtime = elapsed;
      fields.end = completed ? 'playend' : 'interrupt';
    }
    const record = coda.codec.utf8.encode(Math.floor(now / 1000) + '\u0001' + event + '\u0001' + sortedJSON(fields));
    const packet = ncblPacket(coda.codec.utf8.encode(sortedJSON(metadata)), record);
    const filename = 'op_' + (10000 + Math.floor(Math.random() * 90000)) + '_0_' + (1 + Math.floor(Math.random() * 4294967294));
    const boundary = coda.crypto.uuid().replace(/-/g, '').toLowerCase();
    const payload = concat([
      coda.codec.utf8.encode('--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="' + filename +
        '"\r\nContent-Type: multipart/form-data\r\n\r\n'),
      packet,
      coda.codec.utf8.encode('\r\n--' + boundary + '--\r\n'),
    ]);
    const headerCookies = Object.assign({}, metadata, { __remember_me: 'true' });
    const init = {
      method: 'POST', userAgent: LOG_UA, cookies: false, timeout: 15000, body: payload,
      headers: {
        'Content-Type': 'multipart/form-data; boundary=' + boundary, Referer: 'https://music.163.com/di',
        'Accept-Language': 'zh-CN,zh;q=0.8',
        Cookie: Object.keys(headerCookies).sort().map((k) => k + '=' + headerCookies[k]).join('; '),
      },
    };
    let response;
    try {
      response = await coda.net.fetch(CLIENT_LOG + '/api/clientlog/encrypt/upload?multiupload=true', init);
    } catch (_) {
      // Some networks reject the clientlog host before TLS; the desktop
      // client also uploads to music.163.com. A received rejection is final.
      response = await coda.net.fetch(MUSIC + '/api/clientlog/encrypt/upload?multiupload=true', init);
    }
    if (!response.ok) throw fail('network', '网络错误 (' + response.status + ')');
    const json = (await body(response)).json;
    const files = isObject(json) && isObject(json.data) ? list(json.data.successfiles) : [];
    if (files.indexOf(filename) < 0) throw fail('rejected', '播放记录日志未被服务器接收');
  }

  /** Reports in order, each bound to the login that started the song. */
  let reportQueue = Promise.resolve();
  let playing = null;
  function enqueueReport(entry, event, seconds, completed) {
    const binding = entry.binding;
    reportQueue = reportQueue.then(() => {
      if (!session || session.binding !== binding) return;
      return uploadPlaybackLog(entry, event, seconds, completed).catch((error) => {
        coda.log.warn('playback report failed', entry.id, error && error.message);
      });
    });
    return reportQueue;
  }

  // ---------------------------------------------------------------------------
  // Cloud drive upload

  /** A numeric or hex id from the raw reply, kept verbatim (it can exceed 2^53). */
  function rawField(text, name) {
    const m = new RegExp('"' + name + '"\\s*:\\s*("?)([0-9A-Za-z_-]+)\\1').exec(text || '');
    return m ? m[2] : null;
  }

  async function cloudUpload(handle) {
    const owner = requireSession();
    const binding = owner.binding;
    const checkSession = () => { if (!session || session.binding !== binding) throw fail('cancelled', '登录已变更，上传已取消'); };
    const file = await coda.files.describe(handle);
    if (!file || !file.isAudio || !(file.size > 0)) throw fail('invalid-argument', '请选择有效的音频文件');
    const name = str(file.name);
    const dot = name.lastIndexOf('.');
    const fallback = dot > 0 ? name.slice(0, dot) : name;
    const normalized = fallback.replace(/\s/g, '').replace(/\./g, '_');
    const info = {
      filename: name, ext: str(file.extension).toLowerCase(), stem: normalized || 'music', size: file.size,
      md5: str(file.md5).toLowerCase(), title: file.title || fallback, artist: file.artist || '未知歌手',
      album: file.album || '未知专辑',
    };
    const stages = {
      '/cloud/upload/check': '上传预检查', '/nos/token/alloc': '获取上传凭证',
      '/upload/cloud/info/v2': '提交歌曲信息', '/cloud/pub/v2': '发布云盘歌曲',
    };
    async function request(path, payload, web) {
      checkSession();
      let result = web ? await weapi(path, payload, { text: true }) : await eapi(path, payload, { text: true });
      // Some accounts get an empty weapi token reply; only that falls back to eapi.
      if (web && !result.text) { checkSession(); result = await eapi(path, payload, { text: true }); }
      checkSession();
      if (!isObject(result.json)) throw fail('invalid-response', stages[path] + '：服务器响应格式不兼容');
      check(result.json);
      return result;
    }
    function incompatible(path) { return fail('invalid-response', stages[path] + '：服务器响应格式不兼容'); }

    const checked = await request('/cloud/upload/check', {
      bitrate: '999000', ext: '', length: info.size, md5: info.md5, songId: '0', version: 1,
    });
    const flag = checked.json.needUpload;
    let needUpload;
    if (typeof flag === 'boolean') needUpload = flag;
    else if (typeof flag === 'number') needUpload = flag !== 0;
    else if (typeof flag === 'string' && ['true', 'false', '1', '0'].indexOf(flag.toLowerCase()) >= 0) needUpload = ['true', '1'].indexOf(flag.toLowerCase()) >= 0;
    else throw incompatible('/cloud/upload/check');
    const checkSongID = rawField(checked.text, 'songId');
    if (!checkSongID) throw incompatible('/cloud/upload/check');

    const tokenPayload = { bucket: '', ext: info.ext, filename: info.stem, local: false, nos_product: 3, type: 'audio', md5: info.md5 };
    const metadata = await request('/nos/token/alloc', tokenPayload);
    const resourceID = rawField(metadata.text, 'resourceId');
    if (!isObject(metadata.json.result) || !resourceID) throw incompatible('/nos/token/alloc');

    if (needUpload) {
      // NOS needs a token of its own; the metadata resourceId is kept for registration.
      const token = await request('/nos/token/alloc', Object.assign({}, tokenPayload, { bucket: CLOUD_BUCKET }), true);
      const nos = token.json.result;
      if (!isObject(nos) || typeof nos.objectKey !== 'string' || typeof nos.token !== 'string') throw incompatible('/nos/token/alloc');
      checkSession();
      const lbs = await coda.net.fetch('https://wanproxy.127.net/lbs?version=1.0&bucketname=' + encodeURIComponent(CLOUD_BUCKET),
        { cookies: false, timeout: 15000 });
      if (!lbs.ok) throw fail('network', '网络错误 (' + lbs.status + ')');
      let hosts = null;
      try { hosts = await lbs.json(); } catch (_) { hosts = null; }
      const host = isObject(hosts) ? str(list(hosts.upload)[0]) : '';
      const match = /^https?:\/\/([^/:?#]+)(:\d+)?/i.exec(host);
      const hostname = match ? match[1].toLowerCase() : '';
      if (!(hostname === '127.net' || /\.127\.net$/.test(hostname) || /\.netease\.com$/.test(hostname))) {
        throw fail('rejected', '无法获取云盘上传服务器');
      }
      const objectKey = Array.from(nos.objectKey).map((c) => (/^[A-Za-z0-9\-._~!$&'()*+,;=:@]$/.test(c) ? c : encodeURIComponent(c))).join('');
      const url = 'https://' + hostname + (match[2] || '') + '/' + CLOUD_BUCKET + '/' + objectKey + '?offset=0&complete=true&version=1.0';
      checkSession();
      const receipt = await coda.net.upload(url, {
        file: handle, method: 'POST', cookies: false, timeout: 600000,
        headers: { 'x-nos-token': nos.token, 'Content-MD5': info.md5, 'Content-Type': 'application/octet-stream', 'Content-Length': String(info.size) },
      });
      checkSession();
      if (!receipt.ok) throw fail('network', '网络错误 (' + receipt.status + ')');
      let ack = null;
      try { ack = await receipt.json(); } catch (_) { ack = null; }
      if (isObject(ack) && typeof ack.errCode === 'number' && ack.errCode !== 0) throw fail('rejected', '云盘文件传输失败');
    }

    const registered = await request('/upload/cloud/info/v2', {
      md5: info.md5, songid: checkSongID, filename: info.filename, song: info.title, artist: info.artist,
      album: info.album, bitrate: '999000', resourceId: resourceID,
    });
    const cloudSongID = rawField(registered.text, 'songId');
    if (!cloudSongID || cloudSongID === '0') throw incompatible('/upload/cloud/info/v2');
    await request('/cloud/pub/v2', { songid: cloudSongID });
  }

  // ---------------------------------------------------------------------------
  // Capabilities

  coda.sources.register({
    id: SOURCE,
    capabilities: {
      'auth@1': {
        async createQr() {
          for (const [key, value] of pendingQR) if (value.expiresAt <= Date.now()) pendingQR.delete(key);
          const cookies = {};
          const json = await eapi('/login/qrcode/unikey', { type: 3 }, { context: isolated({}, cookies) });
          const key = str(json.unikey);
          if (!key) throw fail('invalid-response', DECODING);
          pendingQR.set(key, { cookies: cookies, expiresAt: Date.now() + 10 * 60 * 1000 });
          return { key: key, url: 'https://music.163.com/login?codekey=' + key, prompt: '使用网易云音乐 App 扫码登录' };
        },
        /** 800 expired · 801 waiting · 802 scanned · 803 confirmed (the login's cookies arrive on its own client). */
        async checkLogin(key) {
          const pending = pendingQR.get(key);
          if (!pending) return { status: 'expired' };
          const json = await eapi('/login/qrcode/client/login', { key: key, type: 3 },
            { context: isolated(pending.cookies, pending.cookies), raw: true });
          if (!pendingQR.has(key)) return { status: 'expired' };
          const code = int(isObject(json) ? json.code : null);
          if (code === 800) { pendingQR.delete(key); return { status: 'expired' }; }
          if (code === 802) return { status: 'scanned' };
          if (code !== 803) return { status: 'waiting' };
          pendingQR.delete(key);
          const credentials = {};
          for (const name of AUTH_COOKIES) if (pending.cookies[name]) credentials[name] = pending.cookies[name];
          if (!credentials.MUSIC_U) return { status: 'error', message: '登录失败，请重试' };
          try {
            const profile = await account(isolated(credentials));
            if (profile) credentials.userid = String(int(profile.userId));
          } catch (_) { /* the host reads the profile itself */ }
          return { status: 'confirmed', credentials: credentials, nickname: str(json.nickname) };
        },
        async cancelQr(key) { pendingQR.delete(key); },
        async restoreSession(credentials) {
          const cookies = loginCookies(credentials);
          if (!validCredentials(cookies)) throw fail('auth-required', NEED_LOGIN);
          const binding = fingerprint(cookies.MUSIC_U);
          if (!session || session.binding !== binding) {
            let renewed = null;
            try { renewed = JSON.parse(coda.secrets.get('session') || 'null'); } catch (_) { renewed = null; }
            const use = isObject(renewed) && renewed.binding === binding && isObject(renewed.cookies) && renewed.cookies.MUSIC_U
              ? renewed.cookies : cookies;
            session = { binding: binding, cookies: { MUSIC_U: use.MUSIC_U, __csrf: use.__csrf || cookies.__csrf || '' }, credentials: credentials, uid: null };
            revision++;
            if (use === cookies) saveRenewed();
          }
          renewDaily();
        },
        async logout() { session = null; playing = null; revision++; },
        /** Logs the saved credentials out on a client of their own. */
        async revoke(credentials) {
          const cookies = loginCookies(credentials);
          if (!validCredentials(cookies)) return;
          await eapi('/logout', {}, { context: isolated(cookies), absorb: false });
        },
        async getProfile(credentials) {
          const cookies = loginCookies(credentials);
          if (!validCredentials(cookies)) throw fail('auth-required', NEED_LOGIN);
          const profile = await account(isolated(cookies));
          if (!profile) throw fail('auth-required', NEED_LOGIN);
          return profileOf(profile);
        },
        async validate(credentials) {
          const cookies = loginCookies(credentials);
          if (!validCredentials(cookies)) return 'invalid';
          let json;
          try { json = await eapi('/nuser/account/get', {}, { context: isolated(cookies), raw: true }); } catch (error) {
            if (error.code === 'auth-required') return 'invalid';
            throw error;
          }
          if (!isObject(json)) return 'unknown';
          if (int(json.code) === 301) return 'invalid';
          if (int(json.code) !== 200) return 'unknown';
          if (!isObject(json.profile)) return 'invalid';
          const expected = idString(credentials.userid);
          return !expected || String(int(json.profile.userId)) === expected ? 'valid' : 'invalid';
        },
        async getMembership(credentials) {
          const cookies = loginCookies(credentials);
          if (!validCredentials(cookies)) return { name: '会员状态未知' };
          const context = isolated(cookies);
          const profile = await account(context);
          if (!profile) return { name: '会员状态未知' };
          const json = await eapi('/music-vip-membership/client/vip/info', { userId: String(int(profile.userId)) }, { context: context, raw: true });
          const name = membershipName(json);
          const out = { name: name, profile: profileOf(profile) };
          if (name === '非会员') out.isMember = false;
          return out;
        },
      },

      'search@1': {
        async searchSongs(keyword, limit, offset) {
          const result = await searchPage(keyword, 1, limit, offset);
          return { items: songs(result.songs), total: int(result.songCount) == null ? undefined : int(result.songCount) };
        },
        async searchAlbums(keyword, limit, offset) {
          const result = await searchPage(keyword, 10, limit, offset);
          return { items: albums(result.albums), total: int(result.albumCount) == null ? undefined : int(result.albumCount) };
        },
        async searchArtists(keyword, limit, offset) {
          const result = await searchPage(keyword, 100, limit, offset);
          return { items: artists(result.artists), total: int(result.artistCount) == null ? undefined : int(result.artistCount) };
        },
        async searchPlaylists(keyword, limit, offset) {
          const result = await searchPage(keyword, 1000, limit, offset);
          return { items: playlists(result.playlists), total: int(result.playlistCount) == null ? undefined : int(result.playlistCount) };
        },
        /** The default keyword for an empty field, otherwise names from the suggestions. */
        async suggestions(keyword) {
          keyword = str(keyword);
          if (!keyword) {
            const json = await eapi('/search/defaultkeyword/get', {});
            const data = isObject(json.data) ? json.data : {};
            const value = [data.realkeyword, data.showKeyword].map((v) => str(v).trim()).find((v) => v);
            return value ? [value] : [];
          }
          const json = await eapi('/search/suggest/web', { s: keyword });
          const result = isObject(json.result) ? json.result : {};
          return [].concat(list(result.songs), list(result.artists), list(result.albums), list(result.playlists))
            .filter(isObject).map((row) => str(row.name));
        },
      },

      'songs@1': {
        async getSongs(items) {
          const ids = list(items).map((item) => idString(item && item.id)).filter(Boolean);
          const found = await songDetails(ids);
          return ids.map((id) => found.get(id)).filter(Boolean);
        },
      },

      'playback.audio@1': {
        qualities: TIERS.slice(),
        timeoutMs: 30000,
        async getAudioSource(item, quality) {
          const id = songID(item);
          const result = await preferredSongURL(id, quality);
          if (!result || !str(result.url)) {
            throw fail('no-stream', refusal(result ? int(result.code) : null, result ? int(result.fee) || 0 : 0),
              { code: result ? int(result.code) : null });
          }
          if (result.freeTrialInfo) throw fail('no-stream', '仅提供试听片段，当前账号没有完整播放权限');
          const tier = resolvedTier(result);
          const out = { url: secure(result.url) };
          if (tier) {
            out.quality = tier;
            out.title = unifiedTitle(tier, int(result.br) || null, int(result.size) || 0, (int(result.time) || 0) / 1000);
          }
          if ((int(result.br) || 0) > 0) out.bitrate = int(result.br);
          if ((int(result.size) || 0) > 0) out.size = int(result.size);
          if ((int(result.time) || 0) > 0) out.durationMs = int(result.time);
          if (typeof result.type === 'string' && result.type) out.format = result.type;
          return out;
        },
        /** Every tier the song lists, asked for as this account would play it. */
        async qualityOptions(item) {
          const id = songID(item);
          const options = await listedTiers(id);
          const answers = await Promise.all(options.map((option) =>
            songURL(id, option.quality).then((rows) => rows.find((s) => String(int(s.id)) === id) || null, () => null)));
          const checked = options.map((option, index) => checkedOption(option, answers[index]));
          const seen = new Set();
          return checked.sort((a, b) => rank(a.quality) - rank(b.quality)).filter((o) => !seen.has(o.quality) && seen.add(o.quality));
        },
      },

      'reports@1': {
        /** One play-history entry per playback: `_plv` when it starts, `_pld` with the time heard when it ends. */
        async reportPlayback(event) {
          if (!isObject(event) || !isObject(event.song)) return;
          if (event.type === 'start') {
            if (!session) { playing = null; return; }
            const id = idString(event.song.id);
            if (!id) { playing = null; return; }
            const duration = Math.floor(Math.max(0, (Number(event.song.durationMs) || 0) / 1000));
            const data = isObject(event.song.data) ? event.song.data : {};
            playing = {
              id: id, binding: session.binding, duration: duration, fee: int(event.song.fee) || 0,
              quality: typeof event.quality === 'string' ? event.quality : null,
              bitrate: int(data.bitrate) || 0, sourceId: str(data.sourceId) || '0',
            };
            await enqueueReport(playing, '_plv', 0, false);
            return;
          }
          const entry = playing;
          if (!entry || entry.id !== idString(event.song.id)) return;
          playing = null;
          const length = isFinite(event.duration) ? Math.max(0, event.duration) : 0;
          const elapsed = isFinite(event.progress) ? Math.max(0, event.progress) : 0;
          const time = event.completed ? length : length > 0 ? Math.min(elapsed, length) : elapsed;
          const seconds = Math.floor(time);
          if (seconds <= 0) return;
          await enqueueReport(entry, '_pld', seconds, event.completed === true);
        },
      },

      'lyrics@1': {
        /** MeloX's route and fallback; YRC word timing, translation and romanization. */
        async getLyrics(item) {
          const id = Number(songID(item));
          let json;
          try {
            json = await lyricsEAPI('/song/lyric/v1', { id: id, cp: false, tv: 0, lv: 0, rv: 0, kv: 0, yv: 0, ytv: 0, yrv: 0 });
          } catch (_) {
            json = await lyricsEAPI('/song/lyric', { id: id, tv: -1, lv: -1, rv: -1, kv: -1, _nmclfl: 1 });
          }
          const text = (field) => (isObject(json[field]) && typeof json[field].lyric === 'string' ? json[field].lyric : null);
          const out = {};
          const lrc = text('lrc');
          if (lrc) out.lrc = lrc;
          const yrc = text('yrc');
          if (yrc) out.main = { format: 'yrc', text: yrc };
          const translation = text('tlyric');
          if (translation) out.translation = translation;
          const romanization = text('romalrc');
          if (romanization) out.romanization = romanization;
          return out;
        },
      },

      'library@1': {
        playlistSectionTitle: '创建的歌单',
        likedSongsAlwaysAvailable: true,
        async getUserPlaylists() {
          const uid = await currentUID();
          const json = await eapi('/user/playlist', { uid: Number(uid), limit: 2000, offset: 0, includeVideo: true });
          return playlists(json.playlist).map((p) => Object.assign(p, { isOwned: p.ownerId === uid }));
        },
        /** NetEase lists every liked id on its own, beyond what the liked playlist pages. */
        async getLikedSongs() {
          const uid = await currentUID();
          const json = await eapi('/song/like/get', { uid: Number(uid) });
          const ids = list(json.ids).map(idString).filter(Boolean);
          const found = await songDetails(ids);
          return ids.map((id) => found.get(id)).filter(Boolean);
        },
        async getUserAlbums() {
          requireSession();
          return albums(await sublist('/album/sublist'));
        },
        async getFollowedArtists() {
          requireSession();
          return artists(await sublist('/artist/sublist'));
        },
        async getRecentSongs(limit) {
          requireSession();
          const json = await eapi('/play-record/song/list', { limit: limit || 100 });
          const rows = isObject(json.data) ? list(json.data.list) : [];
          return rows.map((row) => {
            const mapped = isObject(row) ? song(row.data) : null;
            if (!mapped) return null;
            let raw = typeof row.playTime === 'number' ? row.playTime : Number(str(row.playTime)) || 0;
            if (raw <= 10000000000) raw *= 1000;
            return { song: mapped, playedAt: raw };
          }).filter(Boolean).sort((a, b) => b.playedAt - a.playedAt);
        },
      },

      'catalog@1': {
        async getPlaylistDetail(item) {
          const id = itemID(item, '歌单');
          const detail = await playlistPage(id, 100000);
          const tracks = await playlistSongs(detail);
          const out = { songs: tracks };
          const mapped = playlist(Object.assign({}, detail, { tracks: undefined }));
          if (mapped) {
            const cover = firstValid([detail.coverImgUrl, firstTrackCover(detail)]);
            if (cover) mapped.coverUrl = cover;
            out.playlist = mapped;
          }
          out.isLiked = int(detail.specialType) === 5;
          if (session && typeof detail.subscribed === 'boolean') out.isSubscribed = detail.subscribed;
          return out;
        },
        async getAlbumDetail(item) {
          const id = itemID(item, '专辑');
          const json = await eapi('/v1/album/' + id, {});
          const info = isObject(json.album) ? json.album : {};
          const mapped = album(Object.assign({}, info, { id: info.id != null ? info.id : id })) || { id: id, title: '' };
          if (typeof info.description === 'string') mapped.description = info.description;
          if (typeof info.company === 'string') mapped.company = info.company;
          return { album: mapped, songs: songs(json.songs) };
        },
        async getArtistDetail(item) {
          const id = itemID(item, '歌手');
          const json = await eapi('/v1/artist/' + id, {});
          return { artist: artist(json.artist) || { id: id, name: str(item.name) }, songs: songs(json.hotSongs) };
        },
        async getArtistAlbums(item, limit, offset) {
          const id = itemID(item, '歌手');
          const json = await eapi('/artist/albums/' + id, { limit: limit, offset: offset, total: true });
          const out = { items: albums(json.hotAlbums) };
          if (typeof json.more === 'boolean') out.hasMore = json.more;
          return out;
        },
        async getArtistTracks(item, limit, offset) {
          const id = itemID(item, '歌手');
          const json = await eapi('/v1/artist/songs', { id: Number(id), private_cloud: 'true', work_type: 1, order: 'hot', offset: offset, limit: limit });
          const items = songs(json.songs);
          const total = int(json.total);
          return { items: items, hasMore: typeof json.more === 'boolean' ? json.more : total != null ? offset + items.length < total : items.length >= limit };
        },
        /** Aliases ("Joe Hisaishi") and the translated name ("久石让"), for lyric matching. */
        async getArtistAliases(item) {
          const id = itemID(item, '歌手');
          const json = await eapi('/v1/artist/' + id, {});
          const a = isObject(json.artist) ? json.artist : {};
          return list(a.alias).map(str).concat(typeof a.trans === 'string' ? [a.trans] : [], list(a.transNames).map(str));
        },
        async getSimilarArtists(item) {
          const id = itemID(item, '歌手');
          return artists((await eapi('/discovery/simiArtist', { artistid: Number(id) })).artists);
        },
        async getSimilarSongs(item, limit) {
          const id = songID(item);
          return songs((await eapi('/v1/discovery/simiSong', { songid: Number(id), limit: limit || 30, offset: 0 })).songs);
        },
        /** List endpoints often omit artwork: the playlist's first entry stands in. */
        async getPlaylistCover(item) {
          return playlistCover(itemID(item, '歌单'));
        },
      },

      'recommendations@1': {
        dailyRefreshNote: '每天 6:00 更新',
        async getDailySongs() {
          requireSession();
          const json = await eapi('/v3/discovery/recommend/songs', {});
          // New accounts with no listening history get `"data": null`.
          return isObject(json.data) ? songs(json.data.dailySongs) : [];
        },
        async getPersonalFm() {
          return songs((await eapi('/v1/radio/get', {})).data);
        },
        async getRecommendedCollections(limit) {
          return playlists((await eapi('/personalized/playlist', { limit: limit || 30, total: true, n: 1000 })).result);
        },
        async dislikeSong(item, from) {
          const id = songID(item);
          if (from === 'fm') {
            await eapi('/radio/trash/add', { alg: 'RT', songId: id, time: '25' });
            return null;
          }
          const json = await eapi('/v2/discovery/recommend/dislike', { resId: Number(id), resType: 4, sceneType: 1 });
          const replacement = song(json.data);
          if (!replacement || !replacement.title.trim()) throw fail('invalid-response', DECODING);
          return replacement;
        },
        /** 心动模式: a heartbeat-mode queue from a seed song in a playlist. */
        async getIntelligenceList(item, list_) {
          const id = Number(songID(item));
          const playlistID = Number(idString(list_ && list_.id) || 0);
          const json = await eapi('/playmode/intelligence/list', {
            songId: id, type: 'fromPlayOne', playlistId: playlistID, startMusicId: id, count: 1,
          });
          return list(json.data).map((row) => (isObject(row) ? song(row.songInfo) : null)).filter(Boolean);
        },
      },

      'explore@1': {
        shelves: [
          { id: 'recommended', title: '推荐歌单', tier: 'recommended' },
          { id: 'category:全部', title: '热门歌单', tier: 'popular' },
          { id: 'highQuality', title: '精品歌单', tier: 'curated' },
          { id: 'category:官方', title: '官方', tier: 'curated' },
        ].concat(STYLES.map((name) => ({ id: 'category:' + name, title: name, tier: 'styles' }))),
        async getSectionItems(id, offset, limit) {
          if (id === 'recommended') {
            if (offset > 0) return { items: [], hasMore: false };
            const json = await eapi('/personalized/playlist', { limit: 100, total: true, n: 1000 });
            return { items: playlists(json.result), hasMore: false };
          }
          if (id === 'highQuality') {
            const before = offset > 0 ? highQualityCursors.get(offset) : 0;
            if (before == null) return { items: [], hasMore: false };
            const page = await highQuality('全部', limit, before);
            if (page.hasMore) highQualityCursors.set(offset + limit, page.before);
            return { items: page.items, hasMore: page.hasMore && page.before !== before };
          }
          const category = id.indexOf('category:') === 0 ? id.slice('category:'.length) : id;
          const page = await categoryPlaylists(category, 'hot', limit, offset);
          return { items: page.items, hasMore: page.hasMore === true && offset + limit < 500 };
        },
      },

      'mutations@1': {
        async likeSong(item, liked) {
          requireSession();
          const id = songID(item);
          await eapi('/radio/like', { alg: 'itembased', trackId: id, like: liked ? 'true' : 'false', time: '3' });
        },
        async createPlaylist(name, isPrivate) {
          requireSession();
          const json = await eapi('/playlist/create', { name: str(name), privacy: isPrivate ? 10 : 0, type: 'NORMAL' });
          const id = idString(json.id) || (isObject(json.playlist) ? idString(json.playlist.id) : null);
          if (!id) throw fail('invalid-response', '新建的歌单没有返回 ID');
          const out = { id: id, title: str(name), trackCount: 0, isOwned: true };
          if (session && session.uid) out.ownerId = session.uid;
          return out;
        },
        async deletePlaylist(item) {
          requireSession();
          await eapi('/playlist/remove', { ids: '[' + itemID(item, '歌单') + ']' });
        },
        async renamePlaylist(item, name) {
          requireSession();
          const text = str(name).trim();
          if (!text) throw fail('invalid-argument', '请输入歌单名称');
          await eapi('/playlist/update/name', { id: Number(itemID(item, '歌单')), name: text });
          return text;
        },
        async updatePlaylistTracks(item, items, adding) {
          requireSession();
          const pid = Number(itemID(item, '歌单'));
          const ids = list(items).map((s) => idString(s && s.id)).filter(Boolean);
          if (!ids.length) return;
          const op = adding ? 'add' : 'del';
          const json = await eapi('/playlist/manipulate/tracks', { op: op, pid: pid, trackIds: '[' + ids.join(',') + ']', imme: 'true' }, { raw: true });
          const code = int(isObject(json) ? json.code : null);
          if (code == null || code === 200) return;
          // 512: the already-in-playlist quirk; the reference client retries with doubled ids.
          if (code === 512 && adding) {
            await eapi('/playlist/manipulate/tracks', { op: op, pid: pid, trackIds: '[' + ids.concat(ids).join(',') + ']', imme: 'true' }, { raw: true });
            return;
          }
          check(json);
        },
        async subscribePlaylist(item, subscribed) {
          requireSession();
          await eapi('/playlist/' + (subscribed ? 'subscribe' : 'unsubscribe'), { id: Number(itemID(item, '歌单')) });
        },
        async subscribeAlbum(item, saved) {
          requireSession();
          await eapi('/album/' + (saved ? 'sub' : 'unsub'), { id: Number(itemID(item, '专辑')) });
        },
        async isAlbumSubscribed(item) {
          if (!session) return null;
          const json = await eapi('/album/detail/dynamic', { id: Number(itemID(item, '专辑')) });
          return typeof json.isSub === 'boolean' ? json.isSub : null;
        },
        /** eapi following is rejected with -460: the web form, string-valued. */
        async followArtist(item, followed) {
          requireSession();
          const id = idString(item && item.id);
          if (!id) throw fail('invalid-argument', '歌手信息无效，请重新打开页面');
          await webForm('/artist/' + (followed ? 'sub' : 'unsub'), { artistId: id, artistIds: '[' + id + ']' }, { os: 'web' });
        },
        async isArtistFollowed(item) {
          requireSession();
          const id = itemID(item, '歌手');
          const json = await eapi('/v1/artist/' + id, {});
          if (isObject(json.artist) && json.artist.followed === true) return true;
          const followed = await sublist('/artist/sublist');
          return followed.some((row) => String(int(row.id)) === id);
        },
      },

      'coda.home@1': {
        modules: ['similar', 'trending', 'regional', 'playlists', 'albums', 'artists'],
        blocks: [
          { slot: 'playlists', title: '推荐歌单', layout: 'playlists', optional: false },
          { slot: 'trending', title: '近期热播', layout: 'songs', optional: false },
          { slot: 'regional', title: '分地区热门', layout: 'songs', optional: false },
        ],
        async getHomeFeed(refresh) {
          const json = await eapi('/homepage/block/page', { refresh: refresh === true }, { raw: true });
          return homeDiscovery(json);
        },
        async getHomeSongs(areaId) {
          const json = await eapi('/v1/discovery/new/songs', { areaId: int(areaId) || 0, total: true });
          return songs(json.data);
        },
      },

      'coda.charts@1': {
        async getToplists() {
          const json = await eapi('/toplist', {});
          return list(json.list).map((row) => {
            const mapped = playlist(Object.assign({}, row, { creator: undefined, subscribed: undefined, specialType: undefined }));
            if (!mapped) return null;
            mapped.type = 'chart';
            if (typeof row.updateFrequency === 'string') mapped.data = { updateFrequency: row.updateFrequency };
            return mapped;
          }).filter(Boolean);
        },
        /** The first ten entries in chart order. */
        async getToplistPreview(chart) {
          const id = itemID(chart, '榜单');
          const detail = await playlistPage(id, 10);
          const ids = list(detail.trackIds).slice(0, 10).map((ref) => isObject(ref) ? idString(ref.id) : null).filter(Boolean);
          const tracks = songs(list(detail.tracks).slice(0, 10));
          if (!ids.length) return tracks;
          const byID = new Map(tracks.map((t) => [t.id, t]));
          if (ids.every((i) => byID.has(i))) return ids.map((i) => byID.get(i));
          const full = await songDetails(ids);
          return ids.map((i) => full.get(i)).filter(Boolean);
        },
      },

      'coda.browse@1': {
        async getNewAlbums(limit, offset) {
          return albums((await eapi('/album/new', { area: 'ALL', limit: limit, offset: offset, total: true })).albums);
        },
        async getTopArtists(limit) {
          const json = await eapi('/toplist/artist', { type: 1, limit: limit || 100, offset: 0, total: true });
          return artists(isObject(json.list) ? json.list.artists : null);
        },
        async getCategoryPlaylists(category, order, limit, offset) {
          return categoryPlaylists(category, order, limit, offset);
        },
        async getHighQualityPlaylists(category, limit, before) {
          return highQuality(category, limit, before);
        },
        async getDailyCollections() {
          requireSession();
          return playlists((await eapi('/v1/discovery/recommend/resource', {})).recommend);
        },
        async getRadarPlaylists() {
          return radarPlaylists();
        },
      },

      'coda.comments@1': {
        async getComments(item, sort, offset, limit) {
          const id = songID(item);
          const resource = 'R_SO_4_' + id;
          const hot = sort === 'hot';
          const json = await weapi((hot ? '/v1/resource/hotcomments/' : '/v1/resource/comments/') + resource,
            { rid: Number(id), offset: offset, limit: limit, beforeTime: 0 });
          const hotComments = comments(json.hotComments);
          const out = {
            comments: hot ? hotComments : comments(json.comments),
            hotComments: hotComments,
            hasMore: typeof json.more === 'boolean' ? json.more : json.hasMore === true,
          };
          if (int(json.total) != null) out.total = int(json.total);
          if (!hot) out.hotComments = [];
          return out;
        },
        async postComment(item, content, replyTo) {
          requireSession();
          const id = songID(item);
          const text = str(content).trim();
          if (!text) throw fail('invalid-argument', '请输入评论内容');
          const payload = { threadId: 'R_SO_4_' + id, content: text };
          const reply = idString(replyTo);
          if (reply) payload.commentId = Number(reply);
          await eapi('/resource/comments/' + (reply ? 'reply' : 'add'), payload);
        },
        async likeComment(item, commentId, liked) {
          requireSession();
          const id = songID(item);
          await weapi('/v1/comment/' + (liked ? 'like' : 'unlike'), { threadId: 'R_SO_4_' + id, commentId: Number(commentId) });
        },
        async deleteComment(item, commentId) {
          requireSession();
          const id = songID(item);
          await eapi('/resource/comments/delete', { threadId: 'R_SO_4_' + id, commentId: Number(commentId) });
        },
      },

      'coda.cloud@1': {
        async getCloudTracks() {
          requireSession();
          const json = await eapi('/v1/cloud/get', { limit: 1000, offset: 0 });
          const items = [];
          for (const row of list(json.data)) {
            if (!isObject(row)) continue;
            const nested = isObject(row.privateCloud) ? row.privateCloud : {};
            const simple = isObject(row.simpleSong) ? row.simpleSong : null;
            const mapped = song(simple);
            const cloudID = int(row.songId) != null ? int(row.songId) : int(nested.songId) != null ? int(nested.songId) : simple ? int(simple.id) : null;
            if (!mapped) continue;
            const fileSize = int(row.fileSize) != null ? int(row.fileSize) : int(nested.fileSize) || 0;
            items.push({ song: mapped, cloudId: cloudID, fileSize: fileSize });
          }
          const bytes = (v) => (typeof v === 'number' ? v : /^\d+$/.test(str(v)) ? Number(v) : undefined);
          return { items: items, hasMore: json.hasMore === true, size: bytes(json.size), maxSize: bytes(json.maxSize) };
        },
        async uploadCloudFile(handle) {
          await cloudUpload(String(handle));
        },
        async deleteCloudTrack(item, cloudId) {
          requireSession();
          const id = idString(cloudId) || songID(item);
          await eapi('/cloud/del', { songIds: '[' + id + ']' });
        },
      },

      'coda.stats@1': {
        async getPlayRanking(userId, week) {
          const uid = idString(userId) || await currentUID();
          const json = await eapi('/v1/play/record', { uid: Number(uid), type: week ? 1 : 0 });
          return list(week ? json.weekData : json.allData).map((row) => {
            const mapped = isObject(row) ? song(row.song) : null;
            return mapped ? { song: mapped, playCount: int(row.playCount) || 0 } : null;
          }).filter(Boolean);
        },
        async getProfileStatistics(userId) {
          const uid = idString(userId) || await currentUID();
          const json = await eapi('/v1/user/detail/' + uid, {});
          const profile = isObject(json.profile) ? json.profile : {};
          const out = {};
          if (int(json.level) != null) out.level = int(json.level);
          if (int(json.listenSongs) != null) out.listenSongs = int(json.listenSongs);
          if (int(profile.follows) != null) out.follows = int(profile.follows);
          if (int(profile.followeds) != null) out.followeds = int(profile.followeds);
          if (int(profile.playlistCount) != null) out.playlistCount = int(profile.playlistCount);
          return out;
        },
      },
    },
  });

  // ---------------------------------------------------------------------------
  // Browse helpers used by several capabilities

  const highQualityCursors = new Map();

  async function categoryPlaylists(category, order, limit, offset) {
    const json = await eapi('/playlist/list', { cat: str(category) || '全部', order: str(order) || 'hot', limit: limit, offset: offset, total: true });
    const out = { items: playlists(json.playlists) };
    if (int(json.total) != null) out.total = int(json.total);
    if (typeof json.more === 'boolean') out.hasMore = json.more;
    return out;
  }

  async function highQuality(category, limit, before) {
    const json = await eapi('/playlist/highquality/list', { cat: str(category) || '全部', limit: limit, lasttime: before || 0, total: true });
    const out = { items: playlists(json.playlists) };
    if (int(json.lasttime) != null) out.before = int(json.lasttime);
    if (typeof json.more === 'boolean') out.hasMore = json.more;
    return out;
  }
};
