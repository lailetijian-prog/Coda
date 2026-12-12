// Qishui Music (汽水音乐) for Coda.
//
// Ported from Coda's Swift adapter (Sources/Coda/Core/API/Qishui), whose
// protocol references are guowenye/qishui-api (MIT), libresoda (AGPL-3.0) and
// SodaM (its public request signer). Requests, parameters and the mapping of
// every response follow the Swift code so that what Coda shows, and every id
// it saves, stays the same.
//
// Ids are the ones the Swift adapter used (track id, playlist id, album id,
// artist id, chart id, radio id), so songs, playlists and accounts saved
// before carry on. Items saved by the Swift adapter arrive with their fields
// under `data.qishui` (trackID / albumID / artists, or playlistID / type /
// radio), and the old charts with no data at all.
//
// Playback supports both plain streams and Qishui's AES-CTR encrypted MP4
// streams: encrypted streams carry their play_auth / spade_a key via
// `encryption: { scheme: 'qishui', key }`, decrypted natively by Coda.

'use strict';

const PC = 'https://api.qishui.com';
const APP = 'https://beta-luna.douyin.com';
const SIGNER = 'http://103.236.75.83:8899/sign';
// SodaM f43a22b's public default signer (crates/sodam-core/src/config.rs).
const SIGNER_TOKEN = 'b356ad402bc31ee9e5a99cfdbf41eaa39961a562251c3359';
const SOURCE = 'qishui';

const PC_AGENT = 'LunaPC/3.0.0(290101097)';
const PC33_AGENT = 'LunaPC/3.3.0(359450208)';
const APP_AGENT = 'Luna/19.1.0 Android';
const BROWSER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const PASSPORT_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) SodaMusic/3.5.2 Chrome/136.0.7103.59 Electron/36.4.0 Safari/537.36';

const CHART_QUERY = { aid: '386088', app_name: 'luna_pc', device_platform: 'windows', version_code: '30030000', region: 'cn' };
const KNOWN_CHARTS = [
  ['7036274230471712007', '热歌榜', 'tos-cn-i-b829550vbb/discover-mix-tophits'],
  ['7060812597884869927', '新歌榜', 'tos-cn-i-b829550vbb/discover-mix-newcharts'],
  ['7061475546400005410', '欧美榜', 'tos-cn-i-b829550vbb/discover-mix-ushits'],
  ['7415959718721494311', '音乐人歌曲榜', 'tos-cn-v-2774c002/o8FQKiQQBxHWa2hzsBNAgYOX6iEHEAibADAbfB'],
].map((c) => ({ id: c[0], title: c[1], coverUrl: 'https://p3-luna.douyinpic.com/img/' + c[2] + '~tplv-b829550vbb-resize:960:960.png' }));

const MEDIA_HOSTS = ['douyin.com', 'qishui.com', 'douyinvod.com', 'bytedance.com', 'bytedance.net', 'bytecdn.cn',
  'bytecdntp.com', 'snssdk.com', 'byted.org', 'bytevcloud.com'];

// Coda's unified tiers, lowest first (AudioQuality.allCases).
const TIERS = ['standard', 'higher', 'exhigh', 'lossless', 'hires', 'jyeffect', 'sky', 'jymaster'];
const TIER_NAMES = { standard: '标准', higher: '较高', exhigh: '极高', lossless: '无损', hires: 'Hi-Res', sky: '全景声' };
const LOSSLESS = ['flac', 'alac', 'wav', 'wave', 'pcm', 'lpcm', 'ape'];
const LOSSY = ['aac', 'mp4a', 'he-aac', 'mp3', 'mpeg', 'opus', 'vorbis', 'ogg'];

const MESSAGES = {
  expired: '汽水音乐登录已失效，请使用汽水音乐 App 重新扫码',
  invalid: '汽水音乐返回了无法识别的数据，请稍后重试',
  signer: '汽水音乐请求签名失败，请检查签名服务、访问令牌和设备参数',
  preview: '汽水音乐当前仅返回试听片段，暂时无法播放完整歌曲',
  unavailable: '汽水音乐当前未提供可用的完整音频',
  encrypted: '汽水音乐仅提供加密音频，插件不支持播放此歌曲',
  name: '汽水歌单名称须为 1 到 30 个字符',
};

/** @param {import('../../Coda/PluginSDK/coda').Coda} coda */
module.exports.activate = function (coda) {
  const fail = (code, message, details) => coda.sources.error(code, message, details);
  const invalid = () => fail('invalid-response', MESSAGES.invalid);
  const expired = () => fail('auth-required', MESSAGES.expired);

  // ---------------------------------------------------------------------------
  // Values (QishuiMusicAPI.string / number / boolean / imageURL)

  /** Strings as they are; numbers and booleans as NSNumber prints them. */
  const str = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : typeof v === 'boolean' ? (v ? '1' : '0') : '');
  const num = (v) => {
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'string' && v.trim() !== '' && isFinite(Number(v))) return Number(v);
    return 0;
  };
  const bool = (v) => ['1', 'true'].indexOf(str(v).toLowerCase()) >= 0;
  /** Int(Double): 0 for anything not positive and finite. */
  const integer = (v) => (v > 0 && isFinite(v) ? Math.trunc(v) : 0);
  /** Swift's `a ?? b ?? c` over dictionary lookups: the first key present. */
  function pick() {
    for (let i = 0; i < arguments.length; i++) if (arguments[i] !== undefined) return arguments[i];
    return undefined;
  }
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
  const list = (v) => (Array.isArray(v) ? v.filter((e) => obj(e)) : []);
  const digits = (v) => /^\d+$/.test(v);

  function imageURL(value) {
    if (typeof value === 'string') return value;
    const object = obj(value);
    if (!object) return Array.isArray(value) && value.every((e) => typeof e === 'string') ? value[0] || '' : '';
    const uri = str(object.uri);
    const template = str(object.template_prefix);
    if (uri && template && uri.indexOf('://') < 0) return 'https://p3-luna.douyinpic.com/img/' + uri + '~' + template + '-resize:960:960.png';
    if (Array.isArray(object.urls) && object.urls.every((e) => typeof e === 'string')) {
      const first = object.urls.find((u) => u !== '');
      if (first) return !uri || first.indexOf(uri) >= 0 || first.charAt(first.length - 1) !== '/' ? first : first + uri;
    }
    return str(pick(object.url, object.uri));
  }
  /** Only addresses Foundation's URL(string:) accepts. */
  const cover = (text) => (text && !/[\s"<>\\^`{|}]/.test(text) ? text : undefined);

  // ---------------------------------------------------------------------------
  // URL encoding the way URLComponents writes query items

  function queryEncode(value) {
    return encodeURIComponent(value).replace(/%(24|2B|2C|3B|3A|40|2F|3F)/g, (m) => decodeURIComponent(m));
  }
  /** Sorted by name, as `parameters.sorted { $0.key < $1.key }`. */
  function queryString(params) {
    return Object.keys(params).sort().map((k) => queryEncode(k) + '=' + queryEncode(params[k])).join('&');
  }
  /** A URL's query items (URLComponents: percent-decoded, `+` kept). */
  function queryItems(address) {
    const text = str(address);
    const start = text.indexOf('?');
    if (start < 0) return {};
    const end = text.indexOf('#', start);
    const items = {};
    for (const part of text.slice(start + 1, end < 0 ? undefined : end).split('&')) {
      if (!part) continue;
      const eq = part.indexOf('=');
      const decode = (s) => { try { return decodeURIComponent(s); } catch (_) { return s; } };
      const name = decode(eq < 0 ? part : part.slice(0, eq));
      if (!(name in items)) items[name] = eq < 0 ? '' : decode(part.slice(eq + 1));
    }
    return items;
  }

  /** JSON with sorted keys, as `.sortedKeys, .withoutEscapingSlashes`. */
  function sortedJSON(value) {
    if (Array.isArray(value)) return '[' + value.map(sortedJSON).join(',') + ']';
    if (value && typeof value === 'object') {
      return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + sortedJSON(value[k])).join(',') + '}';
    }
    return JSON.stringify(value);
  }
  const stub = (body) => coda.crypto.md5(body).toUpperCase();

  // ---------------------------------------------------------------------------
  // Mapping (QishuiMusicAPI.song / playlist / albumMetadata / artistMetadata)

  const artistName = (a) => str(pick(a.name, a.simple_display_name, obj(a.user_info) ? a.user_info.nickname : undefined));

  function artist(object) {
    if (!obj(object)) return null;
    const id = str(object.id);
    const name = artistName(object);
    if (!id || !name) return null;
    const out = { id: id, name: name };
    const image = cover(imageURL(pick(object.url_avatar, object.avatar_url)));
    if (image) out.coverUrl = image;
    return out;
  }

  /** `albumMetadata`; the id may be empty, as the Swift adapter allowed. */
  function albumInfo(object) {
    if (!obj(object)) return null;
    const names = list(object.artists).map(artistName).filter(Boolean);
    const release = num(object.release_date);
    const ms = release < 10000000000 ? release * 1000 : release;
    return {
      id: str(object.id), name: str(object.name), artists: list(object.artists),
      artistName: names.join(' / '), coverUrl: cover(imageURL(pick(object.url_cover, object.cover_url))),
      trackCount: integer(num(object.count_tracks)), releaseDate: ms > 0 && ms < Number.MAX_SAFE_INTEGER ? Math.trunc(ms) : null,
    };
  }

  function album(object) {
    const info = albumInfo(object);
    if (!info || !info.id) return null;
    // Identified artists keep their avatar: the album page links the first one.
    const credited = info.artists.map((a) => artist(a) || (artistName(a) ? { name: artistName(a) } : null)).filter(Boolean);
    const out = { id: info.id, title: info.name, artists: credited.length ? credited : info.artistName, trackCount: info.trackCount };
    if (info.coverUrl) out.coverUrl = info.coverUrl;
    if (info.releaseDate != null) out.releaseDate = info.releaseDate;
    return out;
  }

  function song(object) {
    if (!obj(object)) return null;
    const id = str(object.id);
    if (!id) return null;
    const info = albumInfo(obj(object.album));
    const credited = list(object.artists).map((a) => {
      const name = artistName(a);
      if (!name) return null;
      const artistID = str(a.id);
      return artistID ? { id: artistID, name: name } : { name: name };
    }).filter(Boolean);
    const out = {
      id: id,
      title: str(object.name),
      artists: credited,
      album: info && info.id ? { id: info.id, name: info.name } : info ? info.name : '',
      durationMs: num(pick(object.duration, object.duration_ms)),
      data: {},
    };
    const image = (info && info.coverUrl) || cover(imageURL(pick(object.url_cover, object.cover_url)));
    if (image) out.coverUrl = image;
    return out;
  }

  /** Songs, each id once. */
  function uniqueSongs(objects) {
    const seen = new Set();
    const out = [];
    for (const object of objects) {
      const item = song(object);
      if (item && !seen.has(item.id)) { seen.add(item.id); out.push(item); }
    }
    return out;
  }

  function playlist(object) {
    if (!obj(object)) return null;
    const id = str(object.id);
    if (!id) return null;
    const type = Math.trunc(num(pick(object.type, object.playlist_type)));
    const out = {
      id: id,
      title: ['public_title', 'title', 'name'].map((k) => str(object[k])).find(Boolean) || '',
      trackCount: integer(num(pick(object.count_tracks, object.track_count))),
      data: { type: type },
    };
    const image = cover(imageURL(pick(object.url_cover, object.cover_url)));
    if (image) out.coverUrl = image;
    if (obj(object.owner)) out.ownerId = str(object.owner.id);
    if (type === 1) out.isLiked = true;
    return out;
  }

  function trackEntity(resource) {
    const entity = obj(resource.entity) || resource;
    return (obj(entity.track_wrapper) && obj(entity.track_wrapper.track)) || obj(entity.track);
  }

  function radioCard(resource) {
    if (!obj(resource) || str(resource.type) !== 'radio' || !obj(resource.style)) return null;
    const style = resource.style;
    const query = queryItems(str(style.link));
    const id = str(resource.resource_id) || query.queue_id || '';
    const title = str(style.title);
    if (!id || !title) return null;
    const flow = /^-?\d+$/.test(query.flow_type || '') ? parseInt(query.flow_type, 10) : 2;
    const out = { id: id, title: title, type: 'radio', trackCount: 0, data: { type: 0, radio: { flowType: flow, triggerInfo: query.trigger_info || '' } } };
    const image = cover(imageURL(Array.isArray(style.cover_url_list) ? style.cover_url_list[0] : undefined));
    if (image) out.coverUrl = image;
    return out;
  }

  /** A song's track id, from this plugin or the old adapter. */
  function trackID(item) {
    const data = (item && item.data) || {};
    const old = obj(data.qishui) || {};
    const id = str(old.trackID) || str(item && item.id);
    if (!id) throw fail('not-found', '歌曲来源信息已失效，请重新加载歌单或搜索');
    return id;
  }

  /** A playlist's handles, from this plugin or the old adapter. */
  function listRef(item) {
    const data = (item && item.data) || {};
    const old = obj(data.qishui);
    const id = str(old && old.playlistID) || str(item && item.id);
    const radio = obj(data.radio) || (old && obj(old.radio));
    const type = data.type != null ? Math.trunc(num(data.type)) : old ? Math.trunc(num(old.type)) : 0;
    // The old adapter kept charts with no Qishui reference at all.
    const isChart = (item && item.type === 'chart') || data._kind === 'chart' || (!data._id && !old && !data.type && !radio);
    return { id: id, type: type, isChart: !radio && isChart, radio: radio ? { flowType: Math.trunc(num(radio.flowType)), triggerInfo: str(radio.triggerInfo) } : null };
  }

  // ---------------------------------------------------------------------------
  // Session

  let session = null;
  let revision = 0;

  function validSessionID(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[\s;\x00-\x1f\x7f]/.test(value);
  }
  const loggedIn = () => !!session && !!session.userid && validSessionID(session.sessionid);
  const userID = () => (session && session.userid) || '';

  function cookieDictionary(header) {
    const out = {};
    for (const part of str(header).split(';')) {
      const eq = part.indexOf('=');
      if (eq < 0) continue;
      const name = part.slice(0, eq).trim();
      const value = part.slice(eq + 1).trim();
      if (name) out[name] = value;
    }
    return out;
  }
  const cookieHeader = (cookies) => Object.keys(cookies).sort().map((k) => k + '=' + cookies[k]).join('; ');
  const ACCOUNT_COOKIES = ['sessionid', 'sessionid_ss', 'sid_guard', 'sid_tt', 'uid_tt', 'uid_tt_ss', 'ssid_ucp_v1', 'session_tlb_tag', 'passport_csrf_token', 'passport_csrf_token_default'];
  function accountCookies(values) {
    const out = {};
    for (const k of Object.keys(values)) if (ACCOUNT_COOKIES.indexOf(k) >= 0 && validSessionID(values[k])) out[k] = values[k];
    return out;
  }
  function accountCookie(credentials) {
    const stored = accountCookies(cookieDictionary(credentials && credentials.cookie));
    if (Object.keys(stored).length) return cookieHeader(stored);
    return credentials && validSessionID(credentials.sessionid) ? 'sessionid=' + credentials.sessionid + ';' : '';
  }
  /** The fields that authenticate; a nickname change leaves work valid. */
  const sessionKey = (c) => (c ? [c.userid || '', c.sessionid || '', c.cookie || ''].join('\n') : '');
  function requireCurrent(account) {
    if (sessionKey(account) !== sessionKey(session)) throw fail('cancelled', '账号已切换');
  }
  function requireAccount() {
    if (!loggedIn()) throw expired();
    return session;
  }

  // ---------------------------------------------------------------------------
  // Transport

  function validate(body) {
    for (const name of ['status_code', 'error_code']) {
      if (body[name] !== undefined && num(body[name]) !== 0) throw business(num(body[name]));
    }
    if (obj(body.data) && body.data.error_code !== undefined && num(body.data.error_code) !== 0) throw business(num(body.data.error_code));
  }
  function business(code) {
    return fail('rejected', '汽水音乐请求被拒绝（' + Math.trunc(code) + '），请检查登录状态或稍后重试', { code: Math.trunc(code) });
  }
  const businessCode = (error) => (error && error.details && typeof error.details.code === 'number' ? error.details.code : null);

  async function parse(response) {
    let body;
    try { body = await response.json(); } catch (_) { throw invalid(); }
    if (!obj(body)) throw invalid();
    return body;
  }

  /**
   * `QishuiMusicAPI.send`. Options: query, payload (JSON body), bodyText (a
   * prepared JSON body), cookie (null: the account's when signed in),
   * agent, timeout, protects (no redirects, X-SS-STUB), validates.
   */
  async function send(base, path, options) {
    options = options || {};
    const url = base + path + '?' + queryString(options.query || {});
    const headers = { Accept: 'application/json' };
    const cookie = options.cookie != null ? options.cookie : loggedIn() ? accountCookie(session) : '';
    headers.Cookie = cookie;
    let body = null;
    if (options.bodyText != null || options.payload !== undefined) {
      body = options.bodyText != null ? options.bodyText : JSON.stringify(options.payload);
      headers['Content-Type'] = 'application/json; charset=utf-8';
      if (options.protects) headers['X-SS-STUB'] = stub(body);
    }
    const init = {
      method: body != null ? 'POST' : 'GET', headers: headers, cookies: false,
      userAgent: options.agent || (base === PC ? PC_AGENT : APP_AGENT), timeout: options.timeout || 20000,
    };
    if (options.protects) init.redirect = 'manual';
    if (body != null) init.body = body;
    const response = await coda.net.fetch(url, init);
    if (response.status === 401 || response.status === 403) throw expired();
    if (response.status < 200 || response.status >= 300) throw business(response.status);
    const json = await parse(response);
    if (options.validates !== false) validate(json);
    return json;
  }

  /**
   * `signedPCRequest`: SodaM's signer adds X-Helios / X-Medusa (and msToken /
   * a_bogus) to a LunaPC request. A null payload sends a GET.
   */
  async function signed(path, parameters, payload, account) {
    if (account === undefined) account = session;
    const timestamp = Date.now();
    const device = String(timestamp);
    const query = Object.assign({
      aid: '386088', app_name: 'luna_pc', region: 'cn', geo_region: 'cn', os_region: 'cn',
      sim_region: '', device_id: device, cdid: '', iid: String(timestamp + 1),
      version_name: '3.3.0', version_code: '30030000', channel: 'official', build_mode: 'master',
      network_carrier: '', ac: 'wifi', tz_name: 'Asia/Shanghai', resolution: '',
      device_platform: 'windows', device_type: 'Windows', os_version: 'Windows 11', fp: device,
    }, parameters || {});
    let url = PC + path + '?' + queryString(query);
    const body = payload != null ? sortedJSON(payload) : null;
    const method = body == null ? 'GET' : 'POST';
    const headers = {
      'User-Agent': PC33_AGENT, 'x-luna-background-type': 'foreground',
      'x-luna-is-background-req': '0', 'x-luna-is-local-user': '1',
    };
    // The signer rejects an empty Cookie header, so anonymous requests omit it.
    const cookie = account ? accountCookie(account) : '';
    if (cookie) headers.Cookie = cookie;
    if (body != null) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      headers['X-SS-STUB'] = stub(body);
    }
    let signature;
    try {
      const response = await coda.net.fetch(SIGNER, {
        method: 'POST', cookies: false, redirect: 'manual', timeout: 10000,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + SIGNER_TOKEN },
        body: JSON.stringify({ url: url, method: method, body: body || '', headers: headers, ts_ms: timestamp }),
      });
      if (response.status < 200 || response.status >= 300) throw new Error('status');
      signature = await response.json();
    } catch (_) {
      throw fail('signer', MESSAGES.signer);
    }
    if (!obj(signature) || signature.ok === false) throw fail('signer', MESSAGES.signer);
    const returned = Object.assign({}, signature, obj(signature.headers) || {});
    for (const key of ['x-helios', 'x-medusa']) {
      const name = Object.keys(returned).find((k) => k.toLowerCase() === key);
      const value = name ? returned[name] : null;
      if (typeof value !== 'string' || !value || /[\r\n]/.test(value)) throw fail('signer', MESSAGES.signer);
      headers[key] = value;
    }
    for (const pair of [['ms_token', 'msToken'], ['a_bogus', 'a_bogus']]) {
      const value = signature[pair[0]];
      if (typeof value === 'string' && value) url += '&' + queryEncode(pair[1]) + '=' + queryEncode(value);
    }
    if (account) requireCurrent(account);
    const init = { method: method, headers: headers, cookies: false, redirect: 'manual', userAgent: PC33_AGENT };
    if (body != null) init.body = body;
    const response = await coda.net.fetch(url, init);
    if (account) requireCurrent(account);
    if (response.status < 200 || response.status >= 300) throw fail('signer', MESSAGES.signer);
    const bytes = await response.bytes();
    if (!bytes || !bytes.length) throw fail('signer', MESSAGES.signer);
    let json;
    try { json = JSON.parse(coda.codec.utf8.decode(bytes)); } catch (_) { throw invalid(); }
    if (!obj(json)) throw invalid();
    validate(json);
    return json;
  }

  /** `signedPCPost`: account writes and feeds. */
  async function signedPost(path, payload) {
    const account = requireAccount();
    return signed(path, {}, payload, account);
  }

  /** Successful PC writes may omit `status_code` and only return `status_info`. */
  function succeeded(body) {
    if (body.status_code !== undefined) return str(body.status_code) === '0';
    return !!obj(body.status_info);
  }
  async function mutate(path, payload) {
    const body = await signedPost(path, payload);
    if (!succeeded(body)) throw invalid();
    return body;
  }

  // ---------------------------------------------------------------------------
  // Catalog

  async function profile(sessionID, cookie) {
    if (!validSessionID(sessionID)) throw expired();
    const body = await send(PC, '/luna/pc/me', { query: { aid: '386088' }, cookie: cookie || 'sessionid=' + sessionID + ';' });
    const info = obj(body.my_info) || obj(body.user) || body;
    if (!str(info.id)) throw expired();
    return info;
  }
  const profileOf = (credentials) => profile(str(credentials && credentials.sessionid), accountCookie(credentials));

  function profileAvatar(info) {
    const preferred = ['medium_avatar_url', 'large_avatar_url', 'avatar_url', 'avatar_medium', 'avatar_larger', 'avatar_large',
      'thumb_avatar_url', 'avatar_thumb', 'url_avatar', 'avatar'];
    const others = Object.keys(info).filter((k) => k.toLowerCase().indexOf('avatar') >= 0 && preferred.indexOf(k) < 0).sort();
    for (const key of preferred.concat(others)) {
      const url = imageURL(info[key]);
      if (/^https?:\/\//.test(url)) return url;
    }
    return '';
  }

  async function charts() {
    let body = null;
    try { body = await send(PC, '/luna/pc/discover', { query: CHART_QUERY, payload: {}, cookie: '' }); } catch (_) { body = null; }
    const blocks = list(body && body.blocks).filter((b) => str(b.type) === 'discover_top_song_list');
    const found = [];
    for (const block of blocks.reduce((all, b) => all.concat(list(b.inner_block)), [])) {
      const id = str(block.inner_block_id);
      if (str(block.type) !== 'discover_track_top_list' || !/^\d+$/.test(id) || /^0+$/.test(id)) continue;
      if (typeof block.title !== 'string' || !block.title) continue;
      const resources = list(block.resources);
      const known = KNOWN_CHARTS.find((c) => c.id === id);
      let image = known && known.coverUrl;
      if (!image) {
        for (const resource of resources) {
          const ranked = obj(resource.entity) && obj(resource.entity.ranked_track);
          const item = song(ranked && ranked.track);
          if (item && item.coverUrl) { image = item.coverUrl; break; }
        }
      }
      const chart = { id: id.replace(/^0+/, ''), title: block.title, trackCount: resources.length, type: 'chart' };
      if (image) chart.coverUrl = image;
      found.push(chart);
    }
    const seen = new Set();
    return found.concat(KNOWN_CHARTS.map((c) => ({ id: c.id, title: c.title, coverUrl: c.coverUrl, trackCount: 0, type: 'chart' })))
      .filter((c) => !seen.has(c.id) && seen.add(c.id));
  }

  async function chartSongs(id) {
    if (!/^\d+$/.test(id)) throw fail('not-found', '榜单不存在');
    const body = await send(PC, '/luna/pc/charts/' + id, { query: CHART_QUERY, cookie: '' });
    const chart = obj(body.chart);
    if (!chart || !Array.isArray(chart.track_ranks)) throw invalid();
    return list(chart.track_ranks).map((row) => song(row.track)).filter(Boolean);
  }

  async function discoveryMix(channel, exposureIDs) {
    const ids = (exposureIDs || []).filter((v) => /^\d{1,20}$/.test(v));
    // Exposure ids exceed 2^53: written into the body as they came.
    const bodyText = '{"block_type":"discover_playlist_mix","exposure_radio_list":[' + ids.join(',') + '],"sub_channel_id":' + channel + '}';
    const body = await send(PC, '/luna/pc/discover/mix', {
      query: { aid: '386088', app_name: 'luna_pc', device_platform: 'windows', version_code: '30030000', region: 'cn' },
      bodyText: bodyText, cookie: '',
    });
    if (!Array.isArray(body.inner_block)) throw invalid();
    return { blocks: list(body.inner_block), hasMore: bool(body.has_more) };
  }

  /** Playlists of resources, each id once. */
  function resourcePlaylists(resources) {
    const seen = new Set();
    return resources.map((r) => playlist(obj(r.entity) && r.entity.playlist)).filter((p) => p && !seen.has(p.id) && seen.add(p.id));
  }

  async function playlistPage(ref, pc, cursor, cookie) {
    if (pc) {
      return send(PC, '/luna/pc/playlist/detail', {
        query: { aid: '386088', playlist_id: ref.id, cursor: cursor, count: '50', app_name: 'luna_pc', device_platform: 'windows', version_code: '30030000' },
        cookie: cookie, agent: PC33_AGENT, protects: true,
      });
    }
    return send(APP, '/luna/playlist/detail', {
      payload: { playlist_id: ref.id, playlist_type: ref.type, cursor: cursor, count: 50 }, cookie: cookie, protects: true,
    });
  }

  /** `loadPlaylist`: every page, on the PC route or the app route. */
  async function loadPlaylist(ref, pc) {
    const account = session;
    const cookie = loggedIn() ? accountCookie(account) : '';
    let cursor = '';
    const visited = new Set();
    const songs = [];
    const seen = new Set();
    let trackCount = null;
    let metadata = null;
    let hasNonTrackMedia = false;
    for (;;) {
      const response = await playlistPage(ref, pc, cursor, cookie);
      requireCurrent(account);
      const body = obj(response.data) || response;
      const info = obj(body.playlist);
      if (info) {
        const raw = str(pick(info.count_tracks, info.track_count));
        const count = /^-?\d+$/.test(raw) ? parseInt(raw, 10) : null;
        const item = playlist(info);
        if (item && item.id === ref.id) {
          metadata = metadata || item;
          trackCount = count != null ? count : trackCount != null ? trackCount : 0;
        } else {
          trackCount = count != null ? count : trackCount;
        }
      }
      const hasMore = bool(body.has_more);
      if (!Array.isArray(body.media_resources)) {
        if (body.media_resources == null && !hasMore && (trackCount === 0 || (cursor && songs.length))) return { playlist: metadata, songs: songs };
        throw invalid();
      }
      const resources = body.media_resources;
      for (const resource of resources) {
        if (!obj(resource)) continue;
        const entity = obj(resource.entity) || resource;
        hasNonTrackMedia = hasNonTrackMedia || !!obj(entity.video) || !!obj(entity.ugc_video);
        const item = song(trackEntity(resource));
        if (item && !seen.has(item.id)) { seen.add(item.id); songs.push(item); }
      }
      if (!hasMore) {
        if (!(songs.length || trackCount === 0 || hasNonTrackMedia || (!resources.length && trackCount == null))) throw invalid();
        return { playlist: metadata, songs: songs };
      }
      const next = str(body.next_cursor);
      if (!next || next === cursor || visited.has(next)) throw invalid();
      visited.add(next);
      cursor = next;
      if (visited.size >= 200) throw invalid();
    }
  }

  async function playlistDetail(ref) {
    try {
      return await loadPlaylist(ref, true);
    } catch (error) {
      // The app route also accepts the playlist's type; restart from its first page.
      if (error.code !== 'invalid-response') throw error;
      return loadPlaylist(ref, false);
    }
  }

  // Feeds: 「连续播放」, listening scenes and radios, which need an account.
  const PREFERENCE_SCENES = [
    { title: '默认推荐', mode: 'default', sceneId: null },
    { title: '熟悉模式', mode: 'familiar', sceneId: null },
    { title: '新鲜模式', mode: 'fresh', sceneId: null },
  ];
  let feed = null;
  function feedSongs(body) {
    if (!Array.isArray(body.items)) throw invalid();
    return uniqueSongs(list(body.items).map(trackEntity));
  }
  async function listeningScenes() {
    const body = await signedPost('/luna/pc/feed/mode', {});
    if (!Array.isArray(body.feed_mode_block)) throw invalid();
    const seen = new Set(PREFERENCE_SCENES.map((s) => s.mode));
    const scenes = [];
    for (const block of body.feed_mode_block) {
      for (const entry of list(block && block.feed_mode)) {
        const entity = obj(entry && entry.entity);
        const scene = obj(entity && entity.feed_scene_mode);
        const mode = str(scene && scene.sub_queue_type);
        const title = str(entry && entry.text);
        const rawID = str(scene && scene.scene_mode_id);
        const id = /^-?\d+$/.test(rawID) ? parseInt(rawID, 10) : null;
        if (id == null || id < 0 || !mode || !title || seen.has(mode)) continue;
        seen.add(mode);
        scenes.push({ title: title, mode: mode, sceneId: id });
      }
    }
    return PREFERENCE_SCENES.concat(scenes);
  }
  async function feedPage(request, state) {
    const payload = { played_media: Array.isArray(request.played) ? request.played : [] };
    const first = state.requestCount === 0;
    const next = Object.assign({}, state, { requestCount: state.requestCount + 1 });
    let path;
    if (request.kind === 'radio' && obj(request.radio)) {
      path = '/luna/pc/feed/radio/tracks';
      payload.radio_id = str(request.radio.id);
      payload.cursor = str(state.cursor);
      payload.flow_type = integer(num(request.radio.flowType)) || 2;
      payload.trigger_info = str(request.radio.triggerInfo);
    } else {
      path = '/luna/pc/feed/song-tab';
      payload.did_first_use_time = next.startedAt;
      payload.is_first_request = first;
      payload.is_did_first_request = first;
      payload.feed_counts = { mix_session_count: next.requestCount };
      const scene = obj(request.scene) || {};
      if (typeof scene.sceneId === 'number' && isFinite(scene.sceneId)) {
        payload.feed_preference = { scene_mode_id: integer(scene.sceneId) };
      } else if (str(scene.mode) && str(scene.mode) !== 'default') {
        payload.feed_preference = { preference_mode: str(scene.mode) };
      }
    }
    const body = await signedPost(path, payload);
    next.hasMore = body.has_more === undefined ? true : bool(body.has_more);
    next.cursor = str(pick(body.next_cursor, body.cursor));
    return { songs: feedSongs(body), state: next };
  }
  async function continueSceneFeed(request) {
    if (!obj(request)) throw invalid();
    const rawState = obj(request.state) || {};
    let next = {
      startedAt: integer(num(rawState.startedAt)) || Math.floor(Date.now() / 1000),
      requestCount: Math.max(0, integer(num(rawState.requestCount))),
      cursor: str(rawState.cursor),
      hasMore: rawState.hasMore !== false,
    };
    const excluded = new Set(list(request.excluding).map(str).filter(Boolean));
    for (let i = 0; i < 3 && next.hasMore; i++) {
      const page = await feedPage(request, next);
      next = page.state;
      const fresh = page.songs.filter((s) => !excluded.has(s.id));
      if (fresh.length) return { songs: fresh, state: next };
    }
    return { songs: [], state: next };
  }
  async function radioSongs(ref) {
    const startedAt = Math.floor(Date.now() / 1000);
    const body = await signedPost('/luna/pc/feed/radio/tracks', {
      played_media: [], radio_id: ref.id, cursor: '', flow_type: ref.radio.flowType, trigger_info: ref.radio.triggerInfo,
    });
    return {
      songs: feedSongs(body),
      qishuiFeed: {
        startedAt: startedAt,
        requestCount: 1,
        cursor: str(pick(body.next_cursor, body.cursor)),
        hasMore: body.has_more === undefined ? true : bool(body.has_more),
        radio: { id: ref.id, flowType: ref.radio.flowType, triggerInfo: ref.radio.triggerInfo },
      },
    };
  }

  // Cursor pages answering Coda's offset / limit.
  const pages = new Map();
  function remember(key, page) {
    if (pages.size > 30) pages.clear();
    pages.set(key, page);
  }

  const SEARCH_TYPES = { songs: 'track', playlists: 'playlist', albums: 'album', artists: 'artist' };
  async function search(keyword, kind, limit, offset) {
    const type = SEARCH_TYPES[kind];
    const key = 'search:' + type + ':' + keyword;
    const page = offset === 0 || !pages.has(key) ? { resources: [], cursor: '0', more: true, seen: new Set(), cursors: new Set() } : pages.get(key);
    while (page.resources.length < offset + limit && page.more) {
      if (page.cursors.size >= 200 || page.cursors.has(page.cursor)) throw invalid();
      page.cursors.add(page.cursor);
      const body = await signed('/luna/pc/search/' + type, { q: keyword, cursor: page.cursor, count: '20' }, null, loggedIn() ? session : null);
      if (!Array.isArray(body.result_groups)) throw invalid();
      const groups = list(body.result_groups);
      for (const resource of groups.reduce((all, g) => all.concat(list(g.data)), [])) {
        const entity = obj(resource.entity) || resource;
        const object = type === 'track' ? trackEntity(resource) : obj(entity[type]);
        const id = object ? str(object.id) : '';
        if (id && !page.seen.has(id)) { page.seen.add(id); page.resources.push(object); }
      }
      const pagination = groups.find((g) => bool(g.has_more)) || groups[0];
      const next = str(pick(pagination && pagination.next_cursor, body.next_cursor, body.cursor));
      page.more = bool(pick(pagination && pagination.has_more, body.has_more)) && !!next && next !== page.cursor;
      page.cursor = next;
    }
    remember(key, page);
    const objects = page.resources.slice(offset, offset + limit);
    const total = page.more ? undefined : page.resources.length;
    const map = { track: song, playlist: playlist, album: album, artist: artist }[type];
    return { items: objects.map(map).filter(Boolean), total: total };
  }

  function keywordTexts(value, excluded) {
    const keys = ['suggestion', 'word', 'query', 'sug', 'text', 'keyword', 'content', 'display_text', 'show_word', 'title'];
    const seen = new Set();
    const result = [];
    const add = (raw) => {
      const text = raw.trim();
      if (!text || text === excluded || Array.from(text).length > 40 || seen.has(text)) return;
      seen.add(text);
      result.push(text);
    };
    const walk = (node, depth) => {
      if (depth >= 6 || node == null) return;
      if (typeof node === 'string') { add(node); return; }
      if (Array.isArray(node)) { node.forEach((n) => walk(n, depth + 1)); return; }
      if (!obj(node)) return;
      const text = keys.map((k) => node[k]).find((v) => typeof v === 'string' && v !== '');
      if (text) { add(text); return; }
      for (const key of Object.keys(node).sort()) {
        const child = node[key];
        if (Array.isArray(child) || (obj(child) && ['status_info', 'log_pb', 'extra'].indexOf(key) < 0)) walk(child, depth + 1);
      }
    };
    walk(value, 0);
    return result;
  }
  const KEYWORD_QUERY = { aid: '386088', app_name: 'luna_pc', device_platform: 'windows', version_code: '30030000' };

  async function artistContent(id, kind, limit, offset) {
    if (!digits(id)) throw fail('no-stream', MESSAGES.unavailable);
    const key = 'artist:' + kind + ':' + id;
    const page = offset === 0 || !pages.has(key) ? { resources: [], cursor: '', more: true, seen: new Set(), cursors: new Set() } : pages.get(key);
    while (page.resources.length < offset + limit && page.more) {
      if (page.cursors.size >= 200 || page.cursors.has(page.cursor)) throw invalid();
      page.cursors.add(page.cursor);
      const body = await send(PC, '/luna/pc/artists/' + id + '/' + kind, {
        query: { aid: '386088', cursor: page.cursor, count: String(Math.min(100, Math.max(1, limit))) }, agent: PC33_AGENT,
      });
      const items = list(body[kind]);
      for (const item of items) {
        const itemID = str(item.id);
        if (itemID && !page.seen.has(itemID)) { page.seen.add(itemID); page.resources.push(item); }
      }
      const next = str(body.next_cursor);
      page.more = items.length > 0 && !!next && !page.cursors.has(next) && (body.has_more === undefined || bool(body.has_more));
      page.cursor = next;
    }
    remember(key, page);
    return { items: page.resources.slice(offset, offset + limit), hasMore: page.more || page.resources.length > offset + limit };
  }

  async function collectionItems(kind, account) {
    const path = kind === 'artist' ? '/luna/me/collection/artist' : '/luna/me/collection/mixed';
    const query = { aid: '386088', app_name: 'luna_pc', device_platform: 'windows', version_code: '30030000', cursor: '', count: '100' };
    if (kind !== 'artist') query.item_types = kind;
    const items = [];
    const ids = new Set();
    const cursors = new Set();
    for (;;) {
      let body;
      try {
        body = await send(PC, path, { query: query, cookie: accountCookie(account), agent: PC33_AGENT, protects: true });
      } catch (error) {
        if (businessCode(error) === 1000016) throw expired();
        throw error;
      }
      requireCurrent(account);
      const hasMore = bool(body.has_more);
      const rows = kind === 'artist' ? pick(body.artists, body.artist_collections) : body.mixed_collections;
      if (Array.isArray(rows)) {
        for (const row of rows) {
          if (!obj(row)) continue;
          const item = obj(row[kind]) || (kind === 'artist' ? row : null);
          if (!item) continue;
          const id = str(item.id);
          if (id && !ids.has(id)) { ids.add(id); items.push(item); }
        }
      } else if (rows !== undefined || hasMore || (body.status_info === undefined && str(body.status_code) !== '0')) {
        throw invalid();
      }
      if (!hasMore) return items;
      const cursor = str(body.next_cursor);
      if (!cursor || cursors.has(cursor) || cursors.size >= 199) throw invalid();
      cursors.add(cursor);
      query.cursor = cursor;
    }
  }

  async function createdPlaylists(account) {
    let cursor = '';
    const cursors = new Set();
    const seen = new Set();
    const lists = [];
    for (;;) {
      const body = await send(PC, '/luna/pc/me/playlist', {
        query: { aid: '386088', iid: '27960026095955', version_code: '30020100', cursor: cursor, count: '50' }, cookie: accountCookie(account),
      });
      requireCurrent(account);
      for (const row of list(body.playlists)) {
        const item = playlist(row);
        if (item && !seen.has(item.id)) {
          seen.add(item.id);
          item.ownerId = account.userid;
          item.isOwned = true;
          lists.push(item);
        }
      }
      if (!bool(body.has_more)) return lists;
      cursor = str(body.next_cursor);
      if (!cursor || cursors.has(cursor) || cursors.size >= 199) throw invalid();
      cursors.add(cursor);
    }
  }

  async function history(account, query, payload) {
    const params = Object.assign({}, query || {});
    for (const [k, v] of [['aid', '386088'], ['iid', '27960026095955'], ['version_code', '30030000'], ['device_platform', 'windows']]) {
      if (!(k in params)) params[k] = v;
    }
    try {
      const options = { query: params, cookie: accountCookie(account), agent: PC33_AGENT, protects: true };
      if (payload) options.payload = payload;
      return await send(PC, '/luna/pc/me/recently-played-media', options);
    } catch (error) {
      if (businessCode(error) === 1000016) throw expired();
      throw error;
    }
  }

  // ---------------------------------------------------------------------------
  // Lyrics (QishuiPlayback.lyric)

  const trackOf = (body) => [body.track, body.track_info, obj(body.seo_track) && body.seo_track.track]
    .find((t) => obj(t) && Object.keys(t).length) || {};

  async function pcWebTrack(id) {
    return send(PC, '/luna/pc/track_v2', {
      query: { track_id: id, media_type: 'track', aid: '386088', device_platform: 'web', channel: 'pc_web' }, agent: BROWSER_AGENT,
    });
  }
  async function seoTrack(id, timeout) {
    return send(APP, '/luna/h5/seo_track', { query: { track_id: id, device_platform: 'web' }, agent: BROWSER_AGENT, timeout: timeout });
  }
  async function webTrack(id) {
    try { return await pcWebTrack(id); } catch (_) { return seoTrack(id); }
  }

  const LRC_LINE = /\[(\d+):(\d+(?:[.:]\d+)?)\]/g;
  /** LyricsParser.parseLRC finds a timed line with text. */
  function hasLRC(text) {
    return str(text).split(/\r\n|\r|\n/).some((line) => {
      let last = null;
      let m;
      LRC_LINE.lastIndex = 0;
      while ((m = LRC_LINE.exec(line))) last = LRC_LINE.lastIndex;
      return last != null && line.slice(last).trim() !== '';
    });
  }
  /** AlternativeLyricsAPI.parseKRC finds a line with timed words. */
  const hasKRC = (text) => str(text).split(/\r\n|\r|\n/).some((line) => {
    const trimmed = line.trim().replace(/﻿/g, '');
    return /^\[\d+,\d+\]/.test(trimmed) && /<\d+,\d+,\d+>/.test(trimmed);
  });

  function lyricsIn(body, preferred) {
    const payloads = [body.lyric, obj(body.seo_track) && body.seo_track.lyric, trackOf(body).lyric].filter(obj);
    let translation = null;
    for (const payload of payloads) {
      const translations = obj(payload.translations);
      const languages = obj(payload.lang_translations);
      const chinese = languages && obj(languages.CHINESE);
      const found = [translations && translations.cn, chinese && chinese.content]
        .filter((t) => typeof t === 'string').find(hasLRC);
      if (found) { translation = found; break; }
    }
    let result = preferred ? Object.assign({}, preferred) : null;
    if (!result) {
      for (const payload of payloads) {
        if (typeof payload.content !== 'string') continue;
        // Qishui's word offsets are relative to the line start, like KRC.
        if (hasKRC(payload.content)) { result = { main: { format: 'krc', text: payload.content } }; break; }
        if (hasLRC(payload.content)) { result = { lrc: payload.content }; break; }
      }
    }
    if (result && translation) result.translation = translation;
    return result;
  }

  async function lyrics(id) {
    let pc = null;
    try { pc = await pcWebTrack(id); } catch (_) { pc = null; }
    const original = pc ? lyricsIn(pc) : null;
    if (original && original.translation) return original;
    try {
      const body = await seoTrack(id, original ? 3000 : undefined);
      const found = lyricsIn(body, original);
      if (found) return found;
      // Qishui marks an instrumental: vocal 1 is sung, 2 is instrumental.
      if (trackOf(body).vocal === 2) return { instrumental: true };
      return {};
    } catch (error) {
      if (original) return original;
      throw error;
    }
  }

  // ---------------------------------------------------------------------------
  // Playback (QishuiPlayback.playbackStreams / playbackResources)

  function mediaURL(address) {
    const m = /^https:\/\/([^/?#@]+)(?:[/?#]|$)/i.exec(str(address));
    if (!m) return null;
    const host = m[1].replace(/:\d+$/, '').toLowerCase();
    return MEDIA_HOSTS.some((h) => host === h || host.endsWith('.' + h)) ? str(address) : null;
  }
  const bitrateBPS = (v) => (v > 0 && isFinite(v) ? (v < 1000 ? v * 1000 : v) : null);
  const rank = (tier) => Math.max(0, TIERS.indexOf(tier));

  function level(stream) {
    const fmt = stream.format.toLowerCase();
    const name = stream.quality.toLowerCase().replace(/[_-]/g, '');
    if (LOSSLESS.indexOf(fmt) >= 0) return stream.sampleRate > 48000 || stream.bitDepth > 16 ? 'hires' : 'lossless';
    if (LOSSY.indexOf(fmt) < 0) {
      if (name.indexOf('spatial') >= 0 || name.indexOf('atmos') >= 0) return 'sky';
      if (name.indexOf('hires') >= 0) return 'hires';
      if (name.indexOf('lossless') >= 0 || name === 'sq') return 'lossless';
    }
    if (name.indexOf('highest') >= 0) return 'exhigh';
    if (name.indexOf('higher') >= 0) return 'higher';
    if (stream.bitrate != null && stream.bitrate >= 256000) return 'exhigh';
    if (stream.bitrate != null && stream.bitrate >= 160000) return 'higher';
    return 'standard';
  }

  function resources(track, player, fullMS) {
    const full = fullMS != null ? fullMS : integer(num(track.duration));
    if (full <= 0) throw fail('no-stream', MESSAGES.unavailable);
    const expiry = num(player.expire_at);
    if (!(expiry <= 0 || expiry > Date.now() / 1000)) throw fail('no-stream', MESSAGES.unavailable);
    let model = player.video_model;
    for (let i = 0; i < 3 && typeof model === 'string'; i++) {
      try { model = JSON.parse(model); } catch (_) { model = null; }
    }
    const candidates = [];
    let preview = false;
    const range = obj(track.playable_range) || {};
    const playableMS = num(range.duration);
    const restricted = num(range.start) !== 0 || (playableMS > 0 && playableMS < full - 1000);
    const addresses = ['main_url', 'main_play_url', 'MainPlayUrl', 'MainUrl', 'url', 'backup_url', 'backup_play_url', 'BackupPlayUrl', 'BackupUrl', 'backup_url_1'];

    function collect(node, durationMS, auth, depth) {
      if (depth >= 12) return;
      if (Array.isArray(node)) { for (const entry of node) collect(entry, durationMS, auth, depth + 1); return; }
      const entry = obj(node);
      if (!entry) return;
      const meta = obj(entry.video_meta) || {};
      const encryption = obj(entry.encrypt_info) || obj(entry.EncryptInfo) || obj(entry.encryptInfo) || {};
      const ownAuth = [entry.play_auth, entry.PlayAuth, entry.spade_a, encryption.spade_a, encryption.SpadeA, encryption.spadeA,
        encryption.PlayAuth, encryption.play_auth].map(str).find(Boolean) || auth;
      const duration = num(pick(entry.video_duration, entry.duration, entry.Duration, meta.duration));
      const ms = duration > 0 ? (duration > 1000 ? duration : duration * 1000) : durationMS;
      const url = addresses.map((k) => mediaURL(str(entry[k]))).find(Boolean);
      if (url) {
        if (restricted || (ms > 0 && ms < full - 1000)) {
          preview = true;
        } else if (ms > 0) {
          const rawRate = [entry.bitrate, entry.Bitrate, entry.BitRate, meta.bitrate, meta.real_bitrate].map(num).find((v) => v > 0) || 0;
          const bitrate = integer(bitrateBPS(rawRate) || 0);
          const formats = [entry.codec_type, meta.codec_type, entry.format, entry.Format, entry.vtype, meta.format].map((v) => str(v).toLowerCase());
          const format = formats.find((f) => LOSSLESS.indexOf(f) >= 0 || LOSSY.indexOf(f) >= 0) || formats.find(Boolean) || '';
          const stream = {
            url: url, durationMs: full, bitrate: bitrate > 0 ? bitrate : null,
            size: integer(num(pick(entry.size, entry.Size, entry.file_size, meta.size))), format: format,
            quality: str(pick(entry.quality, entry.Quality, entry.definition, meta.quality, entry.gear_des_key)),
            encrypted: !!ownAuth,
            playAuth: ownAuth,
            sampleRate: num(pick(entry.sample_rate, meta.sample_rate, entry.SampleRate)),
            bitDepth: integer(num(pick(entry.bit_depth, meta.bit_depth, entry.BitDepth))),
          };
          stream.level = level(stream);
          candidates.push(stream);
        }
      }
      for (const key of Object.keys(entry)) collect(entry[key], ms, ownAuth, depth + 1);
    }
    collect(model, 0, '', 0);
    if (!candidates.length) throw fail('no-stream', preview ? MESSAGES.preview : MESSAGES.unavailable);
    return candidates;
  }

  async function resolveStreams(body, fallbackDuration) {
    const seo = obj(body.seo_track);
    const track = trackOf(body);
    const player = obj(body.track_player) || (seo && obj(seo.track_player)) || {};
    const duration = num(track.duration);
    const fullMS = duration > 0 ? integer(duration) : fallbackDuration;
    try {
      return resources(track, player, fullMS);
    } catch (error) {
      const address = mediaURL(str(player.url_player_info));
      if (!address) throw error;
      let info;
      try {
        const response = await coda.net.fetch(address, { cookies: false, redirect: 'manual', userAgent: BROWSER_AGENT });
        if (response.status !== 200) throw error;
        const json = await response.json();
        const result = obj(json.Result) || obj(json.result) || {};
        info = obj(result.Data) || obj(result.data);
      } catch (_) { info = null; }
      if (!info) throw error;
      return resources(track, { video_model: pick(info.PlayInfoList, info.play_info_list) || [] }, fullMS);
    }
  }

  async function streams(id) {
    const account = loggedIn() ? session : null;
    const fromAccount = account ? signed('/luna/pc/track_v2', {}, {
      track_id: id, media_type: 'track', queue_type: 'favorite_track_playlist', scene_name: 'library',
    }, account).then((body) => ({ body: body }), (error) => ({ error: error })) : null;
    let web = null;
    let webError = null;
    let fullDuration = 0;
    try {
      const body = await webTrack(id);
      fullDuration = integer(num(trackOf(body).duration));
      web = await resolveStreams(body, fullDuration);
    } catch (error) { webError = error; }
    if (account) requireCurrent(account);
    if (fromAccount) {
      const result = await fromAccount;
      try {
        if (result.error) throw result.error;
        const own = await resolveStreams(result.body, fullDuration);
        return own.concat(web || []);
      } catch (error) {
        if (!web) throw error;
      }
    }
    if (!web) throw webError;
    return web;
  }

  /** Plain streams and encrypted streams that carry a usable play_auth / spade_a key. */
  function playable(all) {
    const usable = all.filter((s) => !s.encrypted || !!s.playAuth);
    if (!usable.length) throw fail('no-stream', MESSAGES.encrypted);
    return usable;
  }

  const byQuality = (a, b) => rank(b.level) - rank(a.level) || ((a.encrypted ? 1 : 0) - (b.encrypted ? 1 : 0))
    || (b.bitrate || 0) - (a.bitrate || 0) || b.size - a.size;

  /** "极高 · 258 kbps"; an estimate from size and length reads "约…". */
  function titled(tier, stream) {
    let rate = stream.bitrate;
    let estimated = false;
    if (!(rate > 0) && stream.size > 0 && stream.durationMs > 0) { rate = stream.size * 8 / (stream.durationMs / 1000); estimated = true; }
    const name = TIER_NAMES[tier] || tier;
    if (!(rate > 0)) return { name: name, rate: null };
    const text = (rate / 1000).toFixed(1).replace(/\.0$/, '');
    return { name: name + ' · ' + (estimated ? '约' : '') + text + ' kbps', rate: rate };
  }

  const lossyTier = (bps) => (bps <= 128000 ? 'standard' : bps <= 192000 ? 'higher' : 'exhigh');

  // ---------------------------------------------------------------------------
  // QR sign-in (passport/web/get_qrcode, check_qrconnect)

  const flows = new Map();

  function passportIdentity() {
    let identity = coda.storage.get('passport');
    if (!identity || !/^\d{16}$/.test(identity.deviceID) || !/^\d{15}$/.test(identity.installID) || !/\.login$/.test(str(identity.portraitID))) {
      const randomDigits = (count) => {
        const bytes = coda.crypto.randomBytes(count);
        let text = String(1 + (bytes[0] % 9));
        for (let i = 1; i < count; i++) text += String(bytes[i] % 10);
        return text;
      };
      identity = { deviceID: randomDigits(16), installID: randomDigits(15), portraitID: coda.crypto.uuid() + '.login' };
      coda.storage.set('passport', identity);
    }
    return identity;
  }

  async function passport(path, query, form, cookies) {
    const identity = passportIdentity();
    const trace = coda.crypto.uuid().replace(/-/g, '').toLowerCase();
    const params = Object.assign({}, query, {
      aid: '386088', passport_jssdk_version: '2.4.13', passport_jssdk_type: 'normal', is_from_ttaccountsdk: '1',
      language: 'zh', account_sdk_source: 'web', p_js_v: '2.4.13', p_js_t: 'pro', p_zt: '3.3.5', p_ver: '1.0.29', p_bd: '1.0.0.41',
      is_from_iesaccountsaas: '1', request_host: 'app%3A%2F%2Fresources', is_new_login: '1', device_platform: 'PC', version_code: '3.5.2',
      device_id: identity.deviceID, did: identity.deviceID, install_id: identity.installID, iid: identity.installID,
      biz_trace_id: trace.slice(0, 8),
    });
    const headers = {
      Accept: 'application/json, text/javascript', Referer: 'app://resources/', Cookie: cookieHeader(cookies),
      'X-Tt-Passport-Verify-Portrait': identity.portraitID, 'X-Tt-Passport-Trace-Id': params.biz_trace_id,
      'X-Tt-Trace-Id': '00-' + trace + '-' + trace.slice(0, 16) + '-01',
    };
    const csrf = cookies.passport_csrf_token || cookies.passport_csrf_token_default;
    if (csrf) headers['X-Tt-Passport-Csrf-Token'] = csrf;
    const init = { method: 'GET', headers: headers, cookies: false, userAgent: PASSPORT_AGENT };
    if (form) {
      init.method = 'POST';
      init.body = queryString(form).replace(/\+/g, '%2B');
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      headers['X-Ss-Stub'] = stub(init.body);
    }
    const response = await coda.net.fetch(PC + path + '?' + queryString(params), init);
    if (response.status === 401 || response.status === 403) throw expired();
    if (response.status < 200 || response.status >= 300) throw business(response.status);
    const body = await parse(response);
    return { body: body, cookies: cookieDictionary(response.headers.getSetCookie().join('; ')) };
  }

  /** The PC scan route the mobile scanner recognizes; its token is separate from the polling token. */
  function scanLoginURL(indexURL) {
    const m = /^https:\/\/bff-pc\.qishui\.com(?::443)?(?:[/?#]|$)/.exec(str(indexURL));
    const token = m ? queryItems(indexURL).token : '';
    if (!token) throw invalid();
    return 'https://bff-pc.qishui.com/light/invoke/scan_login?token=' + queryEncode(token).replace(/\+/g, '%2B') + '&os=Windows&computer_name=Coda%20Dev';
  }

  function loginMessage(code, data, secrets) {
    let detail = str(pick(data.description, data.status_msg)).trim();
    for (const secret of secrets.filter((s) => s && s.length >= 4).sort((a, b) => b.length - a.length)) detail = detail.split(secret).join('[已隐藏]');
    detail = detail.replace(/https?:\/\/[^\s]+/g, '[链接已隐藏]')
      .replace(/(sessionid(?:_ss)?|token|cookie|authorization)\s*[=:]\s*[^\s;,]+/gi, '$1=[已隐藏]');
    if (!detail) {
      detail = code === 1049 ? '平台未接受本次登录请求，请刷新二维码；若仍失败，需要继续核对客户端校验'
        : code === 7 ? '平台持续限制登录请求，请稍后刷新二维码'
          : code === 2046 ? '平台要求额外安全验证，插件暂不支持该验证，请稍后刷新二维码重试'
            : '平台拒绝本次登录，请刷新二维码后重试';
    }
    return '汽水音乐登录未完成（' + code + '）：' + Array.from(detail).slice(0, 180).join('');
  }

  function loginCredentials(sessionID, info, cookies) {
    const credentials = { sessionid: sessionID, userid: str(info.id), nickname: str(pick(info.nickname, info.name)), avatar: profileAvatar(info) };
    credentials.cookie = cookieHeader(accountCookies(cookies));
    return credentials;
  }

  // ---------------------------------------------------------------------------
  // Capabilities

  coda.sources.register({
    id: SOURCE,
    capabilities: {
      'auth@1': {
        async createQr() {
          flows.clear();
          const result = await passport('/passport/web/get_qrcode/', {
            aid: '386088', passport_jssdk_version: '2.4.13', passport_jssdk_type: 'normal', is_from_ttaccountsdk: '1',
            next: 'https://api.qishui.com', need_logo: 'false', need_short_url: 'false', is_new_login: '1',
          }, null, {});
          validate(result.body);
          const data = obj(result.body.data) || result.body;
          const token = str(data.token);
          if (!token) throw invalid();
          const url = scanLoginURL(str(data.qrcode_index_url));
          const expiry = num(data.expire_time);
          const expiresAt = expiry > 1000000000 ? expiry * 1000 : Date.now() + (expiry > 0 ? Math.min(expiry, 600) : 180) * 1000;
          flows.set(token, { cookies: result.cookies, expiresAt: expiresAt, scanned: false, failures: 0, nextPollAt: 0 });
          return { key: token, url: url, prompt: '请使用已登录的汽水音乐 App 扫码并确认登录' };
        },
        async checkLogin(key) {
          const flow = flows.get(key);
          if (!flow) return { status: 'expired' };
          if (Date.now() >= flow.expiresAt) { flows.delete(key); return { status: 'expired' }; }
          if (Date.now() < flow.nextPollAt) return { status: flow.scanned ? 'scanned' : 'waiting' };
          const query = { aid: '386088', passport_jssdk_version: '2.4.13', passport_jssdk_type: 'normal', is_from_ttaccountsdk: '1' };
          const form = { token: key, need_logo: 'false', need_short_url: 'false', is_frontier: 'true', is_new_login: '1', next: 'https://api.qishui.com' };
          const result = await passport('/passport/web/check_qrconnect/', query, form, flow.cookies);
          if (flows.get(key) !== flow) return { status: 'expired' };
          const body = result.body;
          const data = obj(body.data) || body;
          const error = Math.trunc(num(pick(data.error_code, body.error_code, body.status_code)));
          const status = str(pick(data.status, data.qr_status, body.status)).toLowerCase();
          if (['expired', 'cancelled', 'canceled', 'timeout', '-1'].indexOf(status) >= 0 || error === 2 || error === 10001) {
            flows.delete(key);
            return { status: 'expired' };
          }
          Object.assign(flow.cookies, result.cookies, cookieDictionary(str(data.session_cookie)));
          flow.scanned = flow.scanned || ['1', 'scanned', 'scaned', 'confirmed', '3', 'success', 'confirm'].indexOf(status) >= 0;
          if (error !== 0) {
            // 2046 asks for the platform's own security check, which needs its web SDK.
            if (error === 7 || (error === 1049 && flow.scanned)) {
              flow.failures += 1;
              if (flow.failures <= 3) { flow.nextPollAt = Date.now() + 5000; return { status: flow.scanned ? 'scanned' : 'waiting' }; }
            }
            flows.delete(key);
            const secrets = [key].concat(Object.keys(flow.cookies).map((k) => flow.cookies[k]));
            return { status: 'error', message: loginMessage(error, data, secrets) };
          }
          flow.failures = 0;
          flow.nextPollAt = 0;
          if (status === 'new' || status === 'unscanned') return { status: 'waiting' };
          if (['1', 'scanned', 'scaned'].indexOf(status) >= 0) return { status: 'scanned' };
          if (['confirmed', '3', 'success', 'confirm'].indexOf(status) < 0) throw invalid();
          // Confirmation may precede the session cookie: keep polling this flow.
          const sessionID = flow.cookies.sessionid || flow.cookies.sessionid_ss;
          if (!validSessionID(sessionID)) return { status: 'scanned' };
          const cookies = accountCookies(flow.cookies);
          const info = await profile(sessionID, cookieHeader(cookies));
          if (flows.get(key) !== flow) return { status: 'expired' };
          flows.clear();
          const credentials = loginCredentials(sessionID, info, flow.cookies);
          return { status: 'confirmed', credentials: credentials, nickname: credentials.nickname || '汽水音乐用户' };
        },
        async cancelQr(key) { flows.delete(key); },
        async restoreSession(credentials) {
          if (!credentials || !validSessionID(credentials.sessionid) || !credentials.userid) throw expired();
          const next = Object.assign({}, credentials);
          if (!next.cookie) {
            // The old adapter kept the account's full cookie set in its own keychain item.
            try {
              const saved = JSON.parse(coda.secrets.legacy('qishui.session.v1') || 'null');
              if (saved && saved.userid === next.userid && saved.sessionid === next.sessionid && typeof saved.cookie === 'string') next.cookie = saved.cookie;
            } catch (_) { /* not handed over */ }
          }
          if (sessionKey(next) !== sessionKey(session)) { revision++; pages.clear(); feed = null; }
          session = next;
        },
        async logout() { session = null; revision++; pages.clear(); flows.clear(); feed = null; },
        async getProfile(credentials) {
          const info = await profileOf(credentials);
          if (str(info.id) !== str(credentials.userid)) throw expired();
          const out = { userId: str(info.id), nickname: str(pick(info.nickname, info.name)) || str(credentials.nickname) };
          const avatar = profileAvatar(info) || str(credentials.avatar);
          if (avatar) out.avatarUrl = avatar;
          return out;
        },
        async validate(credentials) {
          try {
            const info = await profileOf(credentials);
            return str(info.id) === str(credentials.userid) ? 'valid' : 'invalid';
          } catch (error) {
            if (error.code === 'auth-required') return 'invalid';
            throw error;
          }
        },
        async getMembership(credentials) {
          const info = await profileOf(credentials);
          if (str(info.id) !== str(credentials.userid)) throw expired();
          if (info.is_vip === undefined) return { name: '会员状态未知' };
          const value = str(info.is_vip).toLowerCase();
          if (value === 'true' || value === '1') return { name: '汽水会员', isMember: true };
          if (value === 'false' || value === '0') return { name: '非会员', isMember: false };
          return { name: '会员状态未知' };
        },
      },

      'search@1': {
        searchSongs: (keyword, limit, offset) => search(str(keyword), 'songs', limit, offset),
        searchAlbums: (keyword, limit, offset) => search(str(keyword), 'albums', limit, offset),
        searchArtists: (keyword, limit, offset) => search(str(keyword), 'artists', limit, offset),
        searchPlaylists: (keyword, limit, offset) => search(str(keyword), 'playlists', limit, offset),
        /** Hot words for an empty keyword, else `luna/pc/sug`. */
        async suggestions(keyword, limit) {
          const text = str(keyword).trim();
          if (!str(keyword)) {
            const body = await send(PC, '/luna/suggest-words/default', { query: KEYWORD_QUERY, agent: PC33_AGENT });
            return keywordTexts(body, '').slice(0, limit || 8);
          }
          if (!text) return [];
          const query = Object.assign({}, KEYWORD_QUERY, { q: text, sug_scene: 'main', sug_search_id: coda.crypto.uuid() });
          const body = await send(PC, '/luna/pc/sug', { query: query, agent: PC33_AGENT });
          return keywordTexts(pick(body.sugs, body.data) || body, text).slice(0, limit || 8);
        },
      },

      // Every list carries the whole track; Coda keeps it.
      'songs@1': {
        async getSongs(songs) { return songs; },
      },

      'playback.audio@1': {
        namesOwnTiers: true,
        wholeFile: true,
        timeoutMs: 30000,
        async getAudioSource(item, quality) {
          const id = trackID(item);
          const usable = playable(await streams(id));
          const limit = TIERS.indexOf(quality);
          const pool = quality === 'sky' ? usable : usable.filter((s) => s.level !== 'sky');
          const ordered = (pool.length ? pool : usable).slice().sort(byQuality);
          const matching = ordered.filter((s) => limit < 0 || rank(s.level) <= limit);
          const stream = matching.length ? matching[0] : ordered[ordered.length - 1];
          const out = {
            url: stream.url, quality: stream.level, format: stream.format, size: stream.size, durationMs: stream.durationMs,
            title: titled(stream.level, stream).name,
          };
          if (stream.bitrate) out.bitrate = stream.bitrate;
          if (stream.encrypted && stream.playAuth) out.encryption = { scheme: 'qishui', key: stream.playAuth };
          return out;
        },
        /** Qishui names each stream's tier; its bitrate shows whether the file holds it. */
        async qualityOptions(item) {
          let usable;
          try { usable = playable(await streams(trackID(item))); } catch (error) {
            if (error.code === 'no-stream') return [];
            throw error;
          }
          const best = {};
          for (const stream of usable) {
            const current = best[stream.level];
            if (!current || (current.encrypted && !stream.encrypted)
                || (current.encrypted === stream.encrypted && ((stream.bitrate || 0) > (current.bitrate || 0)
                  || ((stream.bitrate || 0) === (current.bitrate || 0) && stream.size > current.size)))) {
              best[stream.level] = stream;
            }
          }
          return Object.keys(best).sort((a, b) => rank(a) - rank(b)).map((tier) => {
            const label = titled(tier, best[tier]);
            const option = { quality: tier, title: label.name };
            const bps = label.rate != null ? bitrateBPS(label.rate) : null;
            if (bps != null && !(rank(tier) >= rank('lossless') && bps >= 360000)) {
              const ceiling = lossyTier(bps);
              if (rank(ceiling) < rank(tier)) option.actual = ceiling;
            }
            return option;
          });
        },
      },

      'reports@1': {
        /** The account's 最近播放, recorded as each song starts. */
        async recentPlay(item) {
          const account = requireAccount();
          const id = trackID(item);
          if (!digits(id)) throw fail('not-found', '歌曲来源信息已失效，请重新加载歌单或搜索');
          const body = await history(account, {}, { media: [{ id: id, type: 'track' }] });
          requireCurrent(account);
          if (!succeeded(body)) throw invalid();
        },
      },

      'lyrics@1': {
        async getLyrics(item) { return lyrics(trackID(item)); },
      },

      'library@1': {
        async getUserPlaylists() {
          const account = requireAccount();
          const [own, rows] = await Promise.all([createdPlaylists(account), collectionItems('playlist', account)]);
          const ownIDs = new Set(own.map((p) => p.id));
          const collected = rows.map(playlist).filter((p) => p && !ownIDs.has(p.id)).map((p) => Object.assign(p, { isSubscribed: true }));
          return own.concat(collected);
        },
        /** 「我喜欢」 is the created list of type 1. */
        async getLikedSongs() {
          const account = requireAccount();
          const liked = (await createdPlaylists(account)).find((p) => p.data.type === 1);
          if (!liked) return [];
          return (await playlistDetail({ id: liked.id, type: 1 })).songs;
        },
        async getUserAlbums() {
          const account = requireAccount();
          return (await collectionItems('album', account)).map(album).filter(Boolean);
        },
        async getFollowedArtists() {
          const account = requireAccount();
          return (await collectionItems('artist', account)).map(artist).filter(Boolean);
        },
        async getRecentSongs(limit) {
          const account = requireAccount();
          if (!(limit > 0)) return [];
          let cursor = '';
          const cursors = new Set();
          const seen = new Set();
          const entries = [];
          for (;;) {
            if (cursors.size >= 20 || cursors.has(cursor)) throw invalid();
            cursors.add(cursor);
            const body = await history(account, { cursor: cursor, count: String(Math.min(50, limit)), media_type: 'track', scene: '' });
            requireCurrent(account);
            if (!Array.isArray(body.media)) {
              // The service omits default-valued fields, including an empty media list.
              if (body.media === undefined && num(body.total_num) === 0 && !str(body.next_cursor) && !bool(body.has_more) &&
                  (obj(body.status_info) || str(body.status_code) === '0')) return entries;
              throw invalid();
            }
            for (const row of list(body.media)) {
              const time = num(row.play_start_timestamp);
              const item = song(trackEntity(row));
              if (!(time > 0 && time < 100000000000000) || !item || seen.has(item.id)) continue;
              seen.add(item.id);
              entries.push({ song: item, playedAt: time > 10000000000 ? time : time * 1000 });
              if (entries.length === limit) return entries;
            }
            if (!bool(body.has_more)) return entries;
            cursor = str(body.next_cursor);
            if (!cursor) throw invalid();
          }
        },
      },

      'catalog@1': {
        async getPlaylistDetail(item) {
          const ref = listRef(item);
          if (ref.isChart) return { songs: await chartSongs(ref.id) };
          if (ref.radio) return radioSongs(ref);
          const detail = await playlistDetail(ref);
          let returned = null;
          if (detail.playlist && detail.playlist.title) {
            returned = detail.playlist;
            if (returned.data.type === 0) returned.data.type = ref.type;
            returned.isLiked = returned.data.type === 1;
            if (!returned.isLiked) delete returned.isLiked;
          }
          const type = returned ? returned.data.type : ref.type;
          const out = { songs: detail.songs, isLiked: type === 1 };
          if (returned) out.playlist = returned;
          return out;
        },
        async getAlbumDetail(item) {
          const id = str(item && item.id);
          if (!digits(id)) throw fail('not-found', '专辑不存在');
          const body = await send(PC, '/luna/pc/albums/' + id, { query: { aid: '386088' }, agent: PC33_AGENT });
          if (!Array.isArray(body.tracks)) throw invalid();
          const info = obj(body.album_info);
          const songs = list(body.tracks).map((track) => song(track.album === undefined ? Object.assign({}, track, { album: info }) : track)).filter(Boolean);
          return { album: album(info) || { id: id, title: str(item.title) }, songs: songs };
        },
        async getArtistDetail(item) {
          const id = str(item && item.id);
          if (!digits(id)) throw fail('no-stream', MESSAGES.unavailable);
          const extra = artistContent(id, 'tracks', 50, 0).then((p) => p.items, () => []);
          const body = await send(PC, '/luna/pc/artists/' + id, { query: { aid: '386088' }, agent: PC33_AGENT });
          const meta = artist(body.artist_info);
          if (!meta && body.hot_tracks === undefined) throw invalid();
          const songs = uniqueSongs(list(body.hot_tracks).concat(await extra)).slice(0, 50);
          return { artist: meta || { id: id, name: str(item.name) }, songs: songs };
        },
        async getArtistAlbums(item, limit, offset) {
          const page = await artistContent(str(item && item.id), 'albums', limit, offset);
          return { items: page.items.map(album).filter(Boolean), hasMore: page.hasMore };
        },
        /** Qishui pages an artist's songs separately from the artist page. */
        async getArtistTracks(item, limit, offset) {
          const page = await artistContent(str(item && item.id), 'tracks', limit, offset);
          return { items: page.items.map(song).filter(Boolean), hasMore: page.hasMore };
        },
      },

      'coda.charts@1': {
        getToplists: charts,
        async getToplistPreview(chart) { return (await chartSongs(listRef(chart).id)).slice(0, 10); },
      },

      'recommendations@1': {
        async getRecommendedCollections(limit) {
          const body = await send(APP, '/luna/discover/mix', { payload: { count: Math.min(50, Math.max(1, limit || 30)) } });
          if (!Array.isArray(body.inner_block)) throw invalid();
          const resources = list(body.inner_block).reduce((all, b) => all.concat(list(b.resources)), []);
          return resourcePlaylists(resources).slice(0, limit || 30);
        },
        /** The default 「连续播放」 feed (luna/pc/feed/song-tab), page after page. */
        async getPersonalFm() {
          const account = requireAccount();
          if (!feed || feed.account !== sessionKey(account)) feed = { account: sessionKey(account), startedAt: Math.floor(Date.now() / 1000), requests: 0 };
          const first = feed.requests === 0;
          feed.requests += 1;
          const body = await signedPost('/luna/pc/feed/song-tab', {
            played_media: [], did_first_use_time: feed.startedAt, is_first_request: first, is_did_first_request: first,
            feed_counts: { mix_session_count: feed.requests },
          });
          return feedSongs(body);
        },
      },

      'explore@1': {
        shelves: [{ id: 'recommended', title: '推荐歌单', tier: 'recommended' }],
        /** Featured playlists, paged by the block ids already shown. */
        async getSectionItems(id, offset) {
          if (id !== 'recommended') return { items: [], hasMore: false };
          const key = 'explore';
          const state = offset === 0 || !pages.has(key) ? { exposure: [] } : pages.get(key);
          const mix = await discoveryMix(0, state.exposure);
          const resources = mix.blocks.reduce((all, b) => all.concat([b], list(b.resources)), []);
          const ids = mix.blocks.map((b) => str(b.inner_block_id)).filter((v) => /^\d{1,20}$/.test(v));
          const known = new Set(state.exposure);
          const fresh = ids.filter((v) => !known.has(v) && known.add(v));
          state.exposure = state.exposure.concat(fresh);
          remember(key, state);
          return { items: resourcePlaylists(resources), hasMore: mix.hasMore && fresh.length > 0 };
        },
      },

      'mutations@1': {
        async likeSong(item, liked) {
          const payload = { media: [{ type: 'track', id: trackID(item) }] };
          if (liked) payload.scene = '';
          await mutate('/luna/pc/me/collection/media' + (liked ? '' : '/delete'), payload);
        },
        async createPlaylist(name, isPrivate) {
          const account = requireAccount();
          const trimmed = str(name).trim();
          if (!trimmed || Array.from(trimmed).length > 30) throw fail('invalid', MESSAGES.name);
          const body = await signedPost('/luna/pc/me/playlist', { name: trimmed, is_private: !!isPrivate });
          const data = obj(body.data) || {};
          const fields = Object.assign({}, obj(pick(data.playlist, body.playlist)) || {});
          const id = [fields.id, data.playlist_id, data.id, body.playlist_id].map((v) => str(v).trim()).find((v) => v && v !== '0');
          if (!id) throw invalid();
          fields.id = id;
          if (!str(fields.name)) fields.name = trimmed;
          const created = playlist(fields);
          if (!created) throw invalid();
          created.ownerId = account.userid;
          created.isOwned = true;
          return created;
        },
        async deletePlaylist(item) {
          const ref = ownedOnly(item);
          await mutate('/luna/pc/me/playlist/delete', { playlist_ids: [ref.id] });
        },
        async renamePlaylist(item, name) {
          const ref = ownedOnly(item);
          const trimmed = str(name).trim();
          if (!trimmed || Array.from(trimmed).length > 30) throw fail('invalid', MESSAGES.name);
          const body = await mutate('/luna/pc/me/playlist/update', { playlist_id: ref.id, name: trimmed });
          const returned = str(obj(body.playlist) && body.playlist.name).trim();
          return returned || trimmed;
        },
        async updatePlaylistTracks(item, songs, adding) {
          const ref = ownedOnly(item);
          const ids = (songs || []).map((s) => trackID(s).trim());
          if (!ref.id || !ids.length || ids.some((v) => !v)) throw fail('not-found', '歌曲来源信息已失效，请重新加载歌单或搜索');
          await mutate('/luna/pc/me/playlist/media/' + (adding ? 'append' : 'delete'), {
            playlist_id: ref.id, media: ids.map((v) => ({ id: v, type: 'track' })),
          });
        },
        async subscribePlaylist(item, subscribed) {
          const ref = listRef(item);
          if (ref.isChart || ref.radio || ref.type === 1 || (loggedIn() && item.ownerId === userID())) throw fail('unsupported');
          await setCollection('playlist', ref.id, subscribed);
        },
        async subscribeAlbum(item, saved) { await setCollection('album', str(item && item.id), saved); },
        async followArtist(item, followed) { await setCollection('artist', str(item && item.id), followed); },
      },

      'coda.home@1': {
        modules: ['scenes', 'radios'],
        continuousMix: 'scenes',
        blocks: [{ slot: 'radios', title: '电台', layout: 'playlists', optional: false }],
        async getHomeFeed() {
          const mix = await discoveryMix(-2, []);
          const seen = new Set();
          const radios = mix.blocks.reduce((all, b) => all.concat(list(b.resources)), []).map(radioCard)
            .filter((r) => r && !seen.has(r.id) && seen.add(r.id));
          return { radios: radios };
        },
        getListeningScenes: listeningScenes,
        getSceneFeed: continueSceneFeed,
      },

      'coda.comments@1': {
        async getComments(item, sort, offset, limit) {
          const id = trackID(item);
          const key = 'comments:' + id + ':' + sort;
          const page = offset === 0 || !pages.has(key) ? { items: [], cursor: '', more: true, seen: new Set(), cursors: new Set(), total: 0 } : pages.get(key);
          while (page.items.length < offset + limit && page.more) {
            if (page.cursors.size >= 200 || page.cursors.has(page.cursor)) throw invalid();
            page.cursors.add(page.cursor);
            const body = await send(PC, '/luna/pc/comments', {
              query: { aid: '386088', group_id: id, group_type: '0', count: '20', cursor: page.cursor,
                sort_type: sort === 'latest' ? 'time' : 'hot', image_strategy: '2' },
            });
            const rawTotal = str(body.count);
            const total = /^-?\d+$/.test(rawTotal) ? parseInt(rawTotal, 10) : null;
            const hasMore = bool(body.has_more);
            let items;
            if (Array.isArray(body.comments)) items = list(body.comments);
            else if (body.comments === undefined && total === 0 && !hasMore) items = [];
            else throw invalid();
            for (const row of items) {
              const commentID = str(row.id);
              if (!commentID || page.seen.has(commentID)) continue;
              page.seen.add(commentID);
              const user = obj(row.user) || {};
              const likes = str(row.count_digged);
              const comment = {
                id: commentID, content: str(row.content), time: num(row.time_created) * 1000,
                likedCount: /^-?\d+$/.test(likes) ? parseInt(likes, 10) : 0, liked: bool(row.user_digged),
                user: { nickname: str(user.nickname) || '汽水音乐用户' },
              };
              const avatar = imageURL(pick(user.thumb_avatar_url, user.medium_avatar_url));
              if (avatar) comment.user.avatarUrl = avatar;
              page.items.push(comment);
            }
            if (total != null) page.total = total;
            const next = str(body.cursor);
            if (hasMore && (!next || page.cursors.has(next))) throw invalid();
            page.more = hasMore;
            page.cursor = next;
          }
          remember(key, page);
          const items = page.items.slice(offset, offset + limit);
          return { comments: items, hotComments: items, total: Math.max(page.total, page.items.length),
            hasMore: page.more || page.items.length > offset + items.length };
        },
      },
    },
  });

  /** Only the account's own lists, not 「我喜欢」, radios or charts, accept edits. */
  function ownedOnly(item) {
    requireAccount();
    const ref = listRef(item);
    if (!ref.id || ref.radio || ref.isChart || ref.type === 1 || (item.ownerId && item.ownerId !== userID())) throw fail('unsupported');
    return ref;
  }

  async function setCollection(kind, id, saved) {
    if (!id) throw fail('not-found', '内容不存在');
    const path = '/luna/pc/me/collection/' + kind + (saved ? '' : '/delete');
    const payload = {};
    payload[kind + '_ids'] = [id];
    await mutate(path, payload);
  }
};
