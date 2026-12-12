// Bodian Music (波点音乐) for Coda.
//
// Ported from Coda's former Swift adapter (Sources/Coda/Core/API/Bodian),
// itself ported from bodian-music-api 0.1.2 (Mintcolour, AGPL-3.0, extracted
// from chthollyphile/folia-major); catalog, home, collection and comment
// endpoints follow the notes of ldm0715/bowen_music (GPL-3.0).
//
// Ids are the ones the Swift adapter used (musicId, playlist id, albumId,
// artistId), so songs, playlists and accounts saved before carry on. Items
// saved by the Swift adapter arrive with their fields under `data.bodian`.

'use strict';

const API = 'https://bd-api.kuwo.cn';
const LYRIC = 'https://mlyric.kuwo.cn';
const SOURCE = 'bodian';
const QR_LIFETIME = 5 * 60 * 1000;
const COMMENT_PAGE = 30;

const CATEGORIES = [
  ['流行', 88], ['网红', 77], ['动漫', 84], ['古风', 79], ['金曲', 86], ['民谣', 90],
  ['摇滚', 89], ['电音', 122], ['嘻哈', 91], ['老歌', 85],
];

// Home module types → Coda home slots.
const HOME_SLOTS = { 3: 'encounterSongs', 4: 'personalPlaylists', 5: 'treasurePlaylists', 10: 'similarSongs', 11: 'themePlaylists' };

/** @param {import('../../Coda/PluginSDK/coda').Coda} coda */
module.exports.activate = function (coda) {
  const fail = (code, message, details) => coda.sources.error(code, message, details);

  // ---------------------------------------------------------------------------
  // Values

  const str = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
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
  const validSession = (c) =>
    !!c && !!idString(c.userid) && typeof c.token === 'string' && c.token.length > 0 &&
    c.token.length <= 4096 && !/[\s\x00-\x1f\x7f]/.test(c.token);

  /** Single-level *.kuwo.cn hosts serve the same image over HTTPS. */
  function cover(v) {
    let text = str(v);
    if (!text) return undefined;
    if (/^http:\/\/[\w-]+\.kuwo\.cn\//.test(text)) text = 'https://' + text.slice('http://'.length);
    return text;
  }

  /** "yyyy-MM-dd[ HH:mm:ss]" in China time → milliseconds. */
  function chinaTime(text) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2}))?$/.exec(str(text).trim());
    if (!m) return null;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) - 8 * 3600 * 1000;
  }

  // ---------------------------------------------------------------------------
  // Mapping (mirrors BodianMusicAPI.song / playlist / album / artist)

  function credits(item) {
    const rows = Array.isArray(item.artists) ? item.artists : [{ id: item.artistId, name: item.artist }];
    const list = [];
    for (const row of rows) {
      const name = str(row && row.name);
      if (!name) continue;
      const id = idString(row.id);
      list.push(id ? { id: id, name: name } : { name: name });
    }
    return list;
  }

  function song(item) {
    if (!item) return null;
    const id = idString(item.id);
    if (!id) return null;
    const artists = credits(item);
    const freeSign = str(item.freeSign) || str(item.fsig);
    const albumID = idString(item.albumId);
    const out = {
      id: id,
      title: str(item.songName) || str(item.name),
      artists: artists.length ? artists : str(item.artist),
      album: albumID ? { id: albumID, name: str(item.album) } : str(item.album),
      durationMs: Math.max(0, int(item.duration) || 0) * 1000,
      fee: item.payInfo && typeof item.payInfo === 'object' ? int(item.payInfo.paytype) || 0 : 0,
      data: {},
    };
    const coverUrl = cover(item.albumPic);
    if (coverUrl) out.coverUrl = coverUrl;
    if (freeSign) out.data.freeSign = freeSign;
    return out;
  }
  const songs = (rows) => (Array.isArray(rows) ? rows.map(song).filter(Boolean) : []);

  function playlist(item, source, ownerID) {
    if (!item) return null;
    const id = idString(item.id);
    if (!id) return null;
    const resolved = source != null ? source : int(item.sourceType) != null ? int(item.sourceType) : 4;
    const out = {
      id: id,
      title: str(item.name),
      trackCount: int(item.musicCount) != null ? int(item.musicCount) : int(item.musicCnt) || 0,
      data: { source: resolved },
    };
    const coverUrl = cover(item.pic);
    if (coverUrl) out.coverUrl = coverUrl;
    const owner = ownerID || idString(item.creatorId);
    if (owner) out.ownerId = owner;
    return out;
  }

  function album(item) {
    if (!item) return null;
    const id = idString(item.albumId) || idString(item.id);
    if (!id) return null;
    const artists = credits(item);
    const out = { id: id, title: str(item.name), artists: artists.length ? artists : str(item.artist) };
    const coverUrl = cover(item.pic);
    if (coverUrl) out.coverUrl = coverUrl;
    if (int(item.musicCount) != null) out.trackCount = int(item.musicCount);
    const date = chinaTime(item.showtime);
    if (date != null) out.releaseDate = date;
    return out;
  }

  function artist(item, idKey) {
    if (!item) return null;
    const id = idString(idKey ? item[idKey] || item.id : item.id);
    if (!id) return null;
    const out = { id: id, name: str(item.name) };
    const coverUrl = cover(item.pic);
    if (coverUrl) out.coverUrl = coverUrl;
    return out;
  }

  function aiPlaylists(groups) {
    const list = [];
    (Array.isArray(groups) ? groups : []).forEach(function (group, position) {
      const preview = songs(group.songs);
      const title = str(group.title) || str(group.passRecName);
      if (!preview.length || !title) return;
      const passRecName = str(group.passRecName);
      const item = {
        id: 'ai:' + position + ':' + passRecName, title: title, coverUrl: preview[0].coverUrl, trackCount: 30,
        subscribable: false, data: { source: 0, aiIndex: position, passRecName: passRecName },
      };
      if (position === 0) item.isDaily = true;
      list.push(item);
    });
    return list;
  }

  /** A song's music id and free sign, from this plugin or the old adapter. */
  function songRef(item) {
    const data = (item && item.data) || {};
    const old = data.bodian || {};
    const musicID = idString(old.musicID) || idString(item && item.id);
    if (!musicID) throw fail('not-found', '歌曲来源信息已失效，请重新加载歌单或搜索');
    return { musicID: musicID, freeSign: str(data.freeSign || old.freeSign).slice(0, 4096) };
  }

  /** A playlist's reference, from this plugin or the old adapter. */
  function listRef(item) {
    const data = (item && item.data) || {};
    const old = data.bodian || {};
    const id = str(old.playlistID) || str(item && item.id);
    return {
      id: id,
      source: int(data.source) != null ? int(data.source) : int(old.source) != null ? int(old.source) : 4,
      aiIndex: data.aiIndex != null ? int(data.aiIndex) : old.aiIndex != null ? int(old.aiIndex) : null,
      passRecName: str(data.passRecName || old.passRecName),
      isChart: data.chart === true || old.isChart === true || data._kind === 'chart',
    };
  }

  // ---------------------------------------------------------------------------
  // Session

  let session = null;
  let favoritesID = null;
  let revision = 0;
  const pendingQR = new Map();

  function deviceID() {
    let id = coda.storage.get('deviceId');
    if (typeof id === 'string' && /^[0-9a-f]{32}$/.test(id)) return id;
    try {
      const saved = coda.secrets.legacy('bodian.device.v1');
      const parsed = saved ? JSON.parse(saved) : null;
      if (parsed && typeof parsed.id === 'string' && /^[0-9a-f]{32}$/.test(parsed.id)) id = parsed.id;
    } catch (_) { /* not handed over */ }
    if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) id = coda.codec.hex.encode(coda.crypto.randomBytes(16));
    coda.storage.set('deviceId', id);
    return id;
  }
  const device = deviceID();

  const loggedIn = () => validSession(session);
  function requireAccount() {
    if (!loggedIn()) throw fail('auth-required', '波点音乐登录已失效，请使用波点音乐 App 重新扫码');
    return session.userid;
  }

  // ---------------------------------------------------------------------------
  // Transport

  /** URLSearchParams encoding, which the signature covers. */
  function encode(value) {
    return encodeURIComponent(value).replace(/[!'()~]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()).replace(/%20/g, '+');
  }
  const formEncode = (pairs) => pairs.map((p) => encode(p[0]) + '=' + encode(p[1])).join('&');

  /** JSON with sorted keys, as the desktop client signs it. */
  function sortedJSON(value) {
    if (Array.isArray(value)) return '[' + value.map(sortedJSON).join(',') + ']';
    if (value && typeof value === 'object') {
      return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + sortedJSON(value[k])).join(',') + '}';
    }
    return JSON.stringify(value);
  }

  const md5 = (text) => coda.crypto.md5(text);
  function sign(path, query, body) {
    let seed = 'kuwotest' + query.replace(/[^A-Za-z0-9]/g, '').split('').sort().join('');
    if (body) seed += md5(body + 'kuwotest');
    return md5(seed + path);
  }

  function headers(account, platform) {
    const h = {
      plat: platform || 'win', channel: 'W1', ver: '1.1.7', svrver: '13', 'api-ver': 'application/json',
      brand: 'Windows', net: 'wifi', devid: device, qimei36: device, 'Content-Type': 'application/json',
    };
    if (account) { h.uid = account.userid; h.token = account.token; }
    return h;
  }

  function check(json) {
    const code = int(json && json.code);
    if (code === 200) return;
    if (code === 407) {
      const message = str(json.msg || json.message).trim();
      throw fail('region-blocked', (message || '由于版权保护，该资源仅限中国大陆地区使用') + '，请检查网络环境');
    }
    if (code === 11012) throw fail('auth-required', '波点音乐登录已失效，请使用波点音乐 App 重新扫码');
    if (code === 20018) throw fail('no-stream', '波点音乐暂无此歌曲的播放权限');
    throw fail('rejected', '波点音乐请求被拒绝（' + (code == null ? -1 : code) + '），请稍后重试', { code: code });
  }

  /**
   * One request. Options: params, body, method, signed, anonymous, lyric,
   * account (explicit credentials), platform (the `plat` header).
   */
  async function call(path, options) {
    options = options || {};
    if (path.charAt(0) !== '/' || path.indexOf('..') >= 0) throw fail('invalid', 'bad path');
    const method = options.method || 'GET';
    const account = options.anonymous ? null : options.account || (loggedIn() ? session : null);
    const used = account ? { userid: account.userid, token: account.token } : null;
    const query = (options.params || []).concat([['uid', used ? used.userid : '-1'], ['token', used ? used.token : '']]);
    const body = options.body && method !== 'GET' ? sortedJSON(options.body) : '';
    if (options.signed) {
      query.push(['timestamp', String(Date.now())]);
      query.push(['sign', sign(path, formEncode(query), body)]);
    }
    const url = (options.lyric ? LYRIC : API) + path + '?' + formEncode(query);
    const init = {
      method: method, headers: headers(used, options.platform), userAgent: 'Dart/3.3 (dart:io)',
      cookies: false, timeout: 8000,
    };
    if (body) init.body = body;
    let response;
    try {
      response = await coda.net.fetch(url, init);
    } catch (error) {
      // The service drops idle keep-alive connections silently; one retry on
      // a fresh connection covers it. Writes name their target state.
      init.timeout = 15000;
      response = await coda.net.fetch(url, init);
    }
    if (response.status === 401) {
      expire(used, options.account);
      throw fail('auth-required', '波点音乐登录已失效，请使用波点音乐 App 重新扫码');
    }
    if (!response.ok) throw fail('network', '服务器响应异常（' + response.status + '）');
    let json;
    try { json = await response.json(); } catch (_) { throw fail('invalid-response', '波点音乐返回了无法识别的数据，请稍后重试'); }
    if (!json || typeof json !== 'object') throw fail('invalid-response', '波点音乐返回了无法识别的数据，请稍后重试');
    try { check(json); } catch (error) {
      if (error.code === 'auth-required') expire(used, options.account);
      throw error;
    }
    return json;
  }

  /** Drops a session the server rejected, unless it changed meanwhile. */
  function expire(used, explicit) {
    if (explicit || !used || !session) return;
    if (used.userid === session.userid && used.token === session.token) {
      session = null; favoritesID = null; revision++;
    }
  }

  async function data(path, params, options) {
    const json = await call('/api/' + path, Object.assign({ params: params || [] }, options || {}));
    return json.data && typeof json.data === 'object' && !Array.isArray(json.data) ? json.data : {};
  }

  function page(limit, offset, first) {
    const size = Math.min(Math.max(limit, 1), 100);
    return [['pn', String(Math.floor(offset / size) + first)], ['rn', String(size)]];
  }

  /** Pages follow the requested boundaries and stop on the reported total. */
  async function allPages(path, extra, field, first, maxItems) {
    maxItems = maxItems || 2000;
    let rows = [];
    let pn = first;
    while (rows.length < maxItems) {
      const d = await data(path, (extra || []).concat([['pn', String(pn)], ['rn', '100']]));
      const batch = Array.isArray(d.resultList) ? d.resultList : Array.isArray(d[field]) ? d[field] : [];
      rows = rows.concat(batch);
      const total = int(d.total);
      const fetched = (pn - first + 1) * 100;
      if (!batch.length || !(total != null ? fetched < total : batch.length === 100)) break;
      pn += 1;
    }
    return rows;
  }

  // ---------------------------------------------------------------------------
  // Account

  async function favorites(account) {
    const owner = account || session;
    if (!validSession(owner)) throw fail('auth-required', '波点音乐登录已失效，请使用波点音乐 App 重新扫码');
    const uid = owner.userid;
    const d = await data('service/playlist/fond', [['userId', uid], ['fromUid', uid]], { account: account });
    if (d.id == null) return null;
    const item = playlist(d, 5, uid);
    if (!item) return null;
    item.isOwned = true;
    item.isLiked = true;
    if (!account || (session && account.token === session.token)) favoritesID = item.id;
    return item;
  }

  function membership(payInfo) {
    if (!payInfo || typeof payInfo !== 'object') return null;
    const number = (k) => int(payInfo[k]) || 0;
    const flag = (k) => payInfo[k] === true;
    const member = flag('isVipBoolean') || number('isVip') > 0 || flag('isPayVipBoolean') || flag('isBigVipBoolean') ||
      flag('isActVipBoolean') || flag('isBigPayVipBoolean') || flag('isCtVipBoolean') ||
      number('vipType') > 0 || number('payVipType') > 0 || number('actVipType') > 0;
    if (!member) return '非会员';
    const expiries = ['expireDate', 'payExpireDate', 'bigExpireDate', 'bigPayExpireDate', 'ctExpireDate', 'ctPayExpireDate', 'actExpireDate']
      .map(number).filter((v) => v > 0 && v < 4102444800000);
    if (expiries.length && Math.max.apply(null, expiries) <= Date.now()) return '非会员';
    if (number('vipType') === 1 && number('payVipType') === 2) return '波点会员';
    return '波点大会员';
  }

  function loginCredentials(login) {
    const user = (login && (login.userInfo || login.user)) || {};
    const ids = [login.id, login.uid, user.id, user.uid].filter((v) => v != null).map(idString);
    const uid = ids[0];
    if (!uid || ids.some((v) => v !== uid) || typeof login.token !== 'string' || !login.token.trim()) {
      throw fail('invalid-response', '波点音乐返回了无法识别的数据，请稍后重试');
    }
    const credentials = { userid: uid, token: login.token };
    const nickname = str(user.nickname);
    if (nickname) credentials.nickname = nickname;
    const avatar = cover(user.headImg || user.avatarUrl);
    if (avatar) credentials.avatar = avatar;
    if (!validSession(credentials)) throw fail('invalid-response', '波点音乐返回了无法识别的数据，请稍后重试');
    return credentials;
  }

  // ---------------------------------------------------------------------------
  // Catalog helpers

  async function searchPage(path, keyword, limit, offset, extra) {
    keyword = str(keyword).trim();
    if (!keyword || keyword.length > 500) return { rows: [], total: 0 };
    const d = await data(path, [['keyword', keyword]].concat(extra || [], page(limit, offset, 0)));
    const rows = Array.isArray(d.resultList) ? d.resultList : [];
    return { rows: rows.slice(offset % Math.min(Math.max(limit, 1), 100)), total: int(d.total) };
  }

  function hasMore(rows, d, limit, offset) {
    const size = Math.min(Math.max(limit, 1), 100);
    const end = (Math.floor(offset / size) + 1) * size;
    const total = int(d.total);
    return rows.length > 0 && (total != null ? end < total : rows.length === limit);
  }

  async function aiPlaylist(index, passRecName) {
    const d = await data('service/home/aiPlaylistDetail', [['index', String(index)], ['passRecName', passRecName || '']]);
    return { title: str(d.title), songs: songs(d.musicList) };
  }

  const chartPreviews = new Map();

  async function ownedListIDs(uid) {
    const own = await data('service/playlist/userCreate', [['userId', uid], ['fromUid', uid]]);
    return (Array.isArray(own.playLists) ? own.playLists : []).map((row) => idString(row.id)).filter(Boolean);
  }

  async function updatePlaylist(id, musicIDs, remove) {
    const account = session;
    if (!validSession(account)) throw fail('auth-required', '波点音乐登录已失效，请使用波点音乐 App 重新扫码');
    const tracks = Array.from(new Set(musicIDs.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))).sort((a, b) => a - b);
    const list = Number(id);
    if (!Number.isSafeInteger(list) || !tracks.length || tracks.length > 100) throw fail('invalid-response', '波点音乐返回了无法识别的数据，请稍后重试');
    await call('/api/service/playlist/music' + (remove ? '/delete' : ''), {
      body: { playListId: list, musicIdList: tracks }, method: 'POST', signed: true, account: account,
    });
  }

  async function setCollected(kind, id, source, saved) {
    const uid = requireAccount();
    const target = Number(id);
    if (!Number.isSafeInteger(target)) throw fail('invalid-response', '波点音乐返回了无法识别的数据，请稍后重试');
    const body = { source: source != null ? source : kind, sourceId: [target], op: saved ? 1 : 2, uid: Number(uid) };
    if (kind === 7) body.token = session.token;
    await call('/api/service/collect', { body: body, method: 'POST', signed: true });
  }

  // ---------------------------------------------------------------------------
  // Capabilities

  coda.sources.register({
    id: SOURCE,
    capabilities: {
      'auth@1': {
        async createQr() {
          for (const [key, value] of pendingQR) if (value.expiresAt <= Date.now()) pendingQR.delete(key);
          const json = await call('/api/ucenter/login/qrCode', { signed: true, anonymous: true });
          const key = json.data && str(json.data.qrCode);
          if (!key) throw fail('invalid-response', '波点音乐返回了无法识别的数据，请稍后重试');
          pendingQR.set(key, { expiresAt: Date.now() + QR_LIFETIME, revision: revision });
          const url = 'https://bodian-oia.kuwo.cn/bodian/download.html?pageName=login_pc&pt=3&id=' + encodeURIComponent(key);
          return { key: key, url: url, prompt: '请使用波点音乐 App 扫码并确认登录' };
        },
        async checkLogin(key) {
          const pending = pendingQR.get(key);
          if (!pending || pending.expiresAt <= Date.now()) { pendingQR.delete(key); return { status: 'expired' }; }
          const json = await call('/api/ucenter/login/qrCodeStatus', { params: [['qrCode', key]], signed: true, anonymous: true });
          if (!pendingQR.has(key)) return { status: 'expired' };
          const status = int(json.data && json.data.status);
          if (status === 1) return { status: 'waiting' };
          if (status === 2) { pendingQR.delete(key); return { status: 'expired' }; }
          if (status !== 3) throw fail('invalid-response', '波点音乐返回了无法识别的数据，请稍后重试');
          let login;
          try {
            login = (await call('/api/ucenter/users/login', {
              body: { authType: 10, qrCode: key }, method: 'POST', signed: true, anonymous: true,
            })).data || {};
          } catch (error) {
            if (error.details && error.details.code === 11027) return { status: 'scanned' };
            throw error;
          }
          if (!pendingQR.has(key)) return { status: 'expired' };
          const credentials = loginCredentials(login);
          pendingQR.clear();
          return { status: 'confirmed', credentials: credentials, nickname: credentials.nickname || '波点音乐用户' };
        },
        async cancelQr(key) { pendingQR.delete(key); },
        async restoreSession(credentials) {
          if (!validSession(credentials)) throw fail('auth-required', '波点音乐登录已失效，请使用波点音乐 App 重新扫码');
          if (!session || session.userid !== credentials.userid || session.token !== credentials.token) {
            revision++; favoritesID = null;
          }
          session = { userid: credentials.userid, token: credentials.token, nickname: credentials.nickname || '', avatar: credentials.avatar || '' };
        },
        async logout() { session = null; favoritesID = null; pendingQR.clear(); revision++; },
        /** Proves the credentials with an authenticated read. */
        async getProfile(credentials) {
          if (!validSession(credentials)) throw fail('auth-required', '波点音乐登录已失效，请使用波点音乐 App 重新扫码');
          await favorites(credentials);
          const profile = { userId: credentials.userid, nickname: credentials.nickname || '' };
          if (credentials.avatar) profile.avatarUrl = credentials.avatar;
          return profile;
        },
        async validate(credentials) {
          if (!validSession(credentials)) return 'invalid';
          try { await favorites(credentials); return 'valid'; } catch (error) {
            if (error.code === 'auth-required') return 'invalid';
            throw error;
          }
        },
        async getMembership(credentials) {
          if (!validSession(credentials)) return { name: '会员状态未知' };
          const d = await data('ucenter/users/pub/' + credentials.userid, [], { account: credentials, signed: true });
          return { name: membership(d.payInfo) || '会员状态未知' };
        },
      },

      'search@1': {
        async searchSongs(keyword, limit, offset) {
          const result = await searchPage('search/music/list', keyword, limit, offset, [['correct', '1']]);
          return { items: songs(result.rows), total: result.total };
        },
        async searchAlbums(keyword, limit, offset) {
          const result = await searchPage('search/album/list', keyword, limit, offset);
          return { items: result.rows.map(album).filter(Boolean), total: result.total };
        },
        async searchArtists(keyword, limit, offset) {
          const result = await searchPage('search/artist/list', keyword, limit, offset);
          return { items: result.rows.map((row) => artist(row, 'artistId')).filter(Boolean), total: result.total };
        },
        /** Search rows are snake_case and name their track count `musicnum`. */
        async searchPlaylists(keyword, limit, offset) {
          const result = await searchPage('search/playlist/list', keyword, limit, offset);
          const items = result.rows.map((row) => {
            const item = Object.assign({}, row, { musicCount: row.musicnum, creatorId: row.creator_id });
            return playlist(item, int(row.source) != null ? int(row.source) : 4);
          }).filter(Boolean);
          return { items: items, total: result.total };
        },
        async suggestions(keyword) {
          if (!str(keyword)) {
            const d = await data('search/topic/word/list');
            return (Array.isArray(d.hotWord) ? d.hotWord : [])
              .slice().sort((a, b) => (int(a.sort) || 0) - (int(b.sort) || 0)).map((row) => str(row.key));
          }
          const d = await data('search/tip/v2/list', [['keyword', keyword]]);
          return (Array.isArray(d.resultList) ? d.resultList : []).map((row) => str(row.relword));
        },
      },

      // Song details come with every list; Coda keeps them.
      'songs@1': {
        async getSongs(list) { return list; },
      },

      'playback.audio@1': {
        qualities: ['standard', 'exhigh', 'lossless', 'hires', 'jyeffect', 'sky', 'jymaster'],
        async getAudioSource(item, quality) {
          const ref = songRef(item);
          const right = (await call('/api/play/music/v2/checkRight', {
            params: [['musicId', ref.musicID], ['freeSign', ref.freeSign]], signed: true,
          })).data;
          const status = int(right && right.status);
          if (status === 3) throw fail('membership-required', '当前波点账号仅可试听此歌曲');
          if (status === 7 || status == null) {
            throw loggedIn() ? fail('no-stream', '波点音乐暂无此歌曲的播放权限')
              : fail('auth-required', '波点音乐登录已失效，请使用波点音乐 App 重新扫码');
          }
          const TIER_NAMES = {
            standard: '标准', higher: '较高', exhigh: '极高', lossless: '无损', hires: 'Hi-Res',
            jyeffect: '高清臻音（臻品音质）', sky: '全景声（臻品全景声）', jymaster: '母带（臻品母带）',
          };
          const ladder = [];
          const push = (fmt, br, enc) => {
            if (enc && !loggedIn()) return;
            if (!ladder.some((c) => c[0] === fmt && c[1] === br)) ladder.push([fmt, br, !!enc]);
          };
          if (quality === 'jymaster') {
            push('mflac', '20900kmflac', true); push('flac', '4000kflac', false); push('flac', '2000kflac', false);
            push('mp3', '320kmp3', false); push('mp3', '128kmp3', false);
          } else if (quality === 'sky') {
            push('mflac', '20501kmflac', true); push('flac', '4000kflac', false); push('flac', '2000kflac', false);
            push('mp3', '320kmp3', false); push('mp3', '128kmp3', false);
          } else if (quality === 'jyeffect') {
            push('mflac', '20201kmflac', true); push('flac', '4000kflac', false); push('flac', '2000kflac', false);
            push('mp3', '320kmp3', false); push('mp3', '128kmp3', false);
          } else if (quality === 'hires') {
            push('flac', '4000kflac', false); push('flac', '2000kflac', false);
            push('mp3', '320kmp3', false); push('mp3', '128kmp3', false);
          } else if (quality === 'lossless') {
            push('flac', '2000kflac', false); push('mp3', '320kmp3', false); push('mp3', '128kmp3', false);
          } else if (quality === 'higher' || quality === 'exhigh') {
            // No 192k file: 较高 steps up to 320k.
            push('mp3', '320kmp3', false); push('mp3', '128kmp3', false);
          } else {
            push('mp3', '128kmp3', false);
          }
          let lastError = null;
          for (const [reqFormat, reqBr, reqEnc] of ladder) {
            let audio;
            try {
              audio = (await call('/api/play/music/v2/audioUrl', {
                params: [['devId', device], ['musicId', ref.musicID], ['format', reqFormat], ['br', reqBr], ['freeSign', ref.freeSign]],
                signed: true,
              })).data || {};
            } catch (error) {
              if (error && error.code === 'auth-required') throw error;
              lastError = error;
              continue;
            }
            const address = str(audio.audioHttpsUrl) || str(audio.audioUrl);
            if (!/^https?:\/\/[^@/]+\//.test(address)) {
              lastError = fail('invalid-response', '波点音乐返回了无法识别的数据，请稍后重试');
              continue;
            }
            const format = str(audio.format).toLowerCase();
            // Apple CoreAudio cannot decode Ogg Vorbis; skip mgg/ogg and fall back.
            if (format === 'mgg' || format === 'ogg' || /\.(mgg\d?|ogg)(?:[?#]|$)/i.test(address)) {
              continue;
            }
            const bitrate = int(audio.bitrate) || 0;
            const ekey = str(audio.ekey || audio.eKey || audio.key).trim();
            const isMflac = format === 'mflac' || /\.mflac\d?(?:[?#]|$)/i.test(address) || (reqEnc && !!ekey);
            // The server falls back silently; report what it served.
            let served;
            if (bitrate >= 20900) served = 'jymaster';
            else if (bitrate >= 20500) served = 'sky';
            else if (bitrate >= 20200) served = 'jyeffect';
            else if (bitrate >= 4000) served = 'hires';
            else if (format === 'flac' || isMflac) served = 'lossless';
            else if (bitrate >= 320) served = 'exhigh';
            else served = 'standard';
            const out = {
              url: address,
              format: isMflac ? 'flac' : format,
              quality: served,
              title: TIER_NAMES[served] || served,
              durationMs: (int(audio.duration) || 0) * 1000,
            };
            if (bitrate > 0 && bitrate <= 10000) out.bitrate = bitrate * 1000;
            if (isMflac) out.encryption = { scheme: 'qmc', key: ekey };
            return out;
          }
          if (lastError) throw lastError;
          throw fail('no-stream', '波点音乐暂无此歌曲的可播放音频');
        },
      },

      'reports@1': {
        /** The mobile app's 最近播放, recorded as each song starts. */
        async recentPlay(item) {
          const account = session;
          const id = Number(songRef(item).musicID);
          if (!validSession(account) || !Number.isSafeInteger(id)) throw fail('auth-required', '波点音乐登录已失效，请使用波点音乐 App 重新扫码');
          await call('/api/playlist/history/add', {
            body: { sourceType: 1, items: [{ sourceId: id }] }, method: 'POST', signed: true, account: account,
          });
        },
      },

      'lyrics@1': {
        async getLyrics(item) {
          const ref = songRef(item);
          const query = 'type=lyric&req=2&lrcx=1&rid=' + ref.musicID + '&songname=&artist=&corp=kuwo&fromchannel=bodian';
          const json = await call('/mobi.s', {
            params: [['f', 'bodian'], ['q', coda.codec.base64.encode(query)]], anonymous: true, lyric: true,
          });
          const content = json.data && json.data.content;
          if (typeof content !== 'string') throw fail('invalid-response', '波点音乐返回了无法识别的数据，请稍后重试');
          let text = '';
          try { text = coda.codec.utf8.decode(coda.codec.base64.decode(content)); } catch (_) { text = ''; }
          return { main: { format: 'lrcx', text: text } };
        },
      },

      'library@1': {
        async getUserPlaylists() {
          const uid = requireAccount();
          const user = [['userId', uid], ['fromUid', uid]];
          const [own, liked, collected] = await Promise.all([
            data('service/playlist/userCreate', user),
            favorites(),
            allPages('service/collect/4/list', user, 'playLists', 1, 1000),
          ]);
          const lists = [];
          if (liked) lists.push(liked);
          for (const row of Array.isArray(own.playLists) ? own.playLists : []) {
            const item = playlist(row, 5, uid);
            if (item) { item.isOwned = true; lists.push(item); }
          }
          const ownIDs = new Set(lists.map((p) => p.id));
          for (const row of collected) {
            if (int(row.sourceType) === 6) continue;
            const item = playlist(row);
            if (!item || ownIDs.has(item.id)) continue;
            item.isSubscribed = true;
            lists.push(item);
          }
          return lists;
        },
        async getLikedSongs() {
          requireAccount();
          const liked = await favorites();
          if (!liked) return [];
          return songs(await allPages('service/playlist/' + liked.id + '/musicList', [['source', '5']], 'list', 1));
        },
        async getUserAlbums() {
          const uid = requireAccount();
          const rows = await allPages('service/collect/4/list', [['userId', uid], ['fromUid', uid]], 'playLists', 1, 1000);
          return rows.filter((row) => int(row.sourceType) === 6).map(album).filter(Boolean);
        },
        async getFollowedArtists() {
          const uid = requireAccount();
          const rows = await allPages('service/collect/7/list', [['userId', uid], ['fromUid', uid]], 'artistList', 1, 1000);
          return rows.map((row) => artist(row)).filter(Boolean);
        },
        /** No play times; the server keeps the newest 500. */
        async getRecentSongs(limit) {
          requireAccount();
          limit = limit || 500;
          let list = [];
          let pn = 1;
          while (list.length < limit) {
            const d = await data('playlist/history/page', [['sourceType', '1'], ['pn', String(pn)], ['rn', '200']], { signed: true });
            const rows = Array.isArray(d.list) ? d.list : [];
            list = list.concat(songs(rows));
            if (rows.length !== 200 || pn * 200 >= (int(d.total) || 0)) break;
            pn += 1;
          }
          return list.slice(0, limit).map((s) => ({ song: s }));
        },
      },

      'catalog@1': {
        async getPlaylistDetail(item) {
          const ref = listRef(item);
          if (ref.aiIndex != null) {
            const detail = await aiPlaylist(ref.aiIndex, ref.passRecName);
            const out = { songs: detail.songs };
            const patch = {};
            if (detail.title) patch.title = detail.title;
            if (!item.coverUrl && detail.songs[0] && detail.songs[0].coverUrl) patch.coverUrl = detail.songs[0].coverUrl;
            if (Object.keys(patch).length) out.playlist = Object.assign({ id: ref.id, subscribable: false }, patch);
            return out;
          }
          if (ref.isChart) {
            return { songs: songs(await allPages('service/bang/' + ref.id + '/musics', [], 'musics', 1, 300)) };
          }
          const [info, rows] = await Promise.all([
            data('service/playlist/info/' + ref.id, [['source', String(ref.source)]]).catch(() => null),
            allPages('service/playlist/' + ref.id + '/musicList', [['source', String(ref.source)]], 'list', 1),
          ]);
          const out = { songs: songs(rows) };
          const metadata = info && playlist(info, ref.source);
          if (metadata && metadata.title) out.playlist = metadata;
          const owner = (metadata && metadata.ownerId) || item.ownerId;
          const liked = !!(favoritesID && ref.id === favoritesID && ref.source === 5) || item.isLiked === true;
          out.isLiked = liked;
          out.isOwned = loggedIn() && (liked || owner === session.userid);
          return out;
        },
        async getAlbumDetail(item) {
          const id = str(item.id);
          const [info, rows] = await Promise.all([
            data('service/album/' + id).catch(() => null),
            allPages('service/album/music/' + id, [], 'resultList', 0),
          ]);
          const meta = (info && (info.albumInfo || info)) || null;
          const mapped = (meta && album(meta)) || { id: id, title: str(item.title || item.name) };
          if (meta) {
            mapped.description = str(meta.info);
            const artistID = idString(meta.artistId);
            const name = str(meta.artist);
            if (artistID && name) {
              const credit = { id: artistID, name: name };
              const pic = cover(meta.artistPic);
              if (pic) credit.coverUrl = pic;
              mapped.artists = [credit];
            }
          }
          return { album: mapped, songs: songs(rows) };
        },
        async getArtistDetail(item) {
          const id = str(item.id);
          const [info, list] = await Promise.all([
            data('service/artist/' + id).catch(() => null),
            data('service/artist/music/' + id, page(100, 0, 0)),
          ]);
          const meta = info && info.artistInfo;
          const mapped = (meta && artist(meta)) || { id: id, name: str(item.name) };
          if (meta) mapped.description = str(meta.desc);
          return { artist: mapped, songs: songs(list.resultList) };
        },
        async getArtistAlbums(item, limit, offset) {
          const d = await data('service/artist/album/' + str(item.id), page(limit, offset, 0));
          const rows = Array.isArray(d.resultList) ? d.resultList : [];
          return { items: rows.map(album).filter(Boolean), hasMore: hasMore(rows, d, limit, offset) };
        },
      },

      'recommendations@1': {
        async getRecommendedCollections(limit) {
          const d = await data('service/finds/playlist');
          const rows = [];
          for (const group of Array.isArray(d.lists) ? d.lists : []) {
            for (const row of Array.isArray(group.playLists) ? group.playLists : []) rows.push(row);
          }
          const seen = new Set();
          return rows.map((row) => playlist(row)).filter((p) => p && !seen.has(p.id) && seen.add(p.id)).slice(0, limit || 30);
        },
        /** 「潮趣日推」, the first home AI playlist, is Bodian's daily picks. */
        async getRecommendedSongs() { return (await aiPlaylist(0, '')).songs; },
        async getDailySongs() { return (await aiPlaylist(0, '')).songs; },
        async getPersonalFm() { return songs((await data('service/music/recommendList')).musicList); },
      },

      'explore@1': {
        shelves: [{ id: 'recommended', title: '推荐歌单', tier: 'recommended' }]
          .concat(CATEGORIES.map((c) => ({ id: String(c[1]), title: c[0], tier: 'styles' }))),
        async getSectionItems(id, offset, limit) {
          if (id === 'recommended') {
            const d = await data('service/finds/playlist');
            const seen = new Set();
            const rows = [];
            for (const group of Array.isArray(d.lists) ? d.lists : []) {
              for (const row of Array.isArray(group.playLists) ? group.playLists : []) rows.push(row);
            }
            const items = rows.map((row) => playlist(row)).filter((p) => p && !seen.has(p.id) && seen.add(p.id));
            return { items: offset ? [] : items, hasMore: false };
          }
          const size = Math.min(Math.max(limit, 1), 100);
          const d = await data('service/category/' + id + '/playlist', page(size, offset, 1));
          const rows = Array.isArray(d.playLists) ? d.playLists : [];
          return { items: rows.map((row) => playlist(row)).filter(Boolean), hasMore: hasMore(rows, d, size, offset) };
        },
      },

      'mutations@1': {
        async likeSong(item, liked) {
          const list = await favorites();
          if (!list) throw fail('not-found', '未找到波点音乐「我喜欢」歌单，请刷新音乐库后重试');
          await updatePlaylist(list.id, [songRef(item).musicID], !liked);
        },
        async createPlaylist(name, isPrivate) {
          const uid = requireAccount();
          const trimmed = str(name).trim();
          if (!trimmed) throw fail('invalid', '歌单名称不能为空');
          const json = await call('/api/service/playlist', { body: { name: trimmed, private: !!isPrivate }, method: 'POST', signed: true });
          const id = idString(json.data && json.data.id);
          if (!id) throw fail('invalid-response', '波点音乐返回了无法识别的数据，请稍后重试');
          return { id: id, title: trimmed, ownerId: uid, isOwned: true, trackCount: 0, data: { source: 5 } };
        },
        async deletePlaylist(item) {
          requireAccount();
          const ref = listRef(item);
          await ownedOnly(ref);
          const number = Number(ref.id);
          if (!Number.isSafeInteger(number)) throw fail('invalid-response', '波点音乐返回了无法识别的数据，请稍后重试');
          await call('/api/service/playlist', { body: { playlistIds: [number] }, method: 'DELETE', signed: true });
        },
        /** The edit rewrites every field: description, cover and tags go back unchanged. */
        async renamePlaylist(item, name) {
          requireAccount();
          const ref = listRef(item);
          await ownedOnly(ref);
          const trimmed = str(name).trim();
          const number = Number(ref.id);
          if (!trimmed || !Number.isSafeInteger(number)) throw fail('invalid', '歌单名称不能为空');
          const info = await data('service/playlist/info/' + ref.id, [['source', '5']], { signed: true });
          if (idString(info.id) !== ref.id) throw fail('not-found', '歌单已不存在');
          const tags = (Array.isArray(info.categories) ? info.categories : []).map((c) => int(c.id)).filter((v) => v != null);
          await call('/api/service/playlist', {
            body: { id: number, name: trimmed, description: str(info.description), pic: str(info.pic), categoryList: tags },
            method: 'PUT', signed: true,
          });
          return trimmed;
        },
        /** Only the account's own lists and 「我喜欢」 accept edits. */
        async updatePlaylistTracks(item, list, adding) {
          const uid = requireAccount();
          const ref = listRef(item);
          if (ref.aiIndex != null || ref.isChart) throw fail('unsupported');
          const owned = (await ownedListIDs(uid)).indexOf(ref.id) >= 0;
          if (!owned) {
            const liked = await favorites();
            if (!liked || liked.id !== ref.id) throw fail('unsupported');
          }
          await updatePlaylist(ref.id, list.map((s) => songRef(s).musicID), !adding);
        },
        async subscribePlaylist(item, subscribed) {
          const ref = listRef(item);
          if (ref.aiIndex != null || ref.isChart || ref.id === favoritesID) throw fail('unsupported');
          if (loggedIn() && item.ownerId === session.userid) throw fail('unsupported');
          await setCollected(4, ref.id, ref.source, subscribed);
        },
        async subscribeAlbum(item, saved) { await setCollected(6, str(item.id), null, saved); },
        async isAlbumSubscribed(item) {
          if (!loggedIn()) return null;
          const id = str(item.id);
          const d = await data('service/collect/multipleState', [['source', '6'], ['sourceIds', id]], { signed: true });
          const match = (Array.isArray(d.result) ? d.result : []).find((r) => idString(r.id) === id);
          return match ? match.collect === true || int(match.collect) === 1 : null;
        },
        async followArtist(item, followed) { await setCollected(7, str(item.id), null, followed); },
      },

      'coda.home@1': {
        dailyTitle: '潮趣日推',
        modules: ['encounterSongs', 'similarSongs', 'personalPlaylists', 'treasurePlaylists', 'themePlaylists'],
        blocks: [
          { slot: 'personalPlaylists', title: '个性化歌单', layout: 'playlists', optional: true },
          { slot: 'encounterSongs', title: '偶遇心动单曲', layout: 'songs', optional: true },
          { slot: 'treasurePlaylists', title: '宝藏歌单库', layout: 'playlists', optional: true },
          { slot: 'similarSongs', title: '心动收藏相似推荐', layout: 'songs', requiresLogin: true, optional: true },
          { slot: 'themePlaylists', title: '你的主题歌单', layout: 'playlists', optional: true },
        ],
        /** `service/home/index` lists modules; each module's shape follows its type. */
        async getHomeFeed() {
          const index = await data('service/home/index');
          const modules = (Array.isArray(index.moduleList) ? index.moduleList : [])
            .map((row) => ({ id: int(row.id), type: int(row.type) }))
            .filter((m) => m.id != null && HOME_SLOTS[m.type]);
          const results = await Promise.all(modules.map((m) =>
            data('service/home/module', [['moduleId', String(m.id)]]).then((d) => ({ m: m, d: d }), () => null)));
          const feed = {};
          for (const result of results) {
            if (!result) continue;
            const slot = HOME_SLOTS[result.m.type];
            if (feed[slot]) continue;
            let content;
            if (result.m.type === 3 || result.m.type === 10) content = songs(result.d.musicList);
            else if (result.m.type === 5) content = (Array.isArray(result.d.songList) ? result.d.songList : []).map((r) => playlist(r)).filter(Boolean);
            else content = aiPlaylists(result.d.songList);
            if (content.length) feed[slot] = content;
          }
          if (!Object.keys(feed).length) throw fail('network', '网络连接失败，请检查网络');
          return feed;
        },
      },

      'coda.charts@1': {
        /** 22 public charts in groups; the H5 group links out and carries no id. */
        async getToplists() {
          const json = await call('/api/service/home/bangNew');
          const groups = Array.isArray(json.data) ? json.data : [];
          const seen = new Set();
          const charts = [];
          for (const group of groups) {
            for (const row of Array.isArray(group.bangList) ? group.bangList : []) {
              const id = idString(row.id);
              if (!id || seen.has(id)) continue;
              seen.add(id);
              chartPreviews.set(id, songs(row.musics));
              const item = { id: id, title: str(row.name), trackCount: int(row.total) || 0, type: 'chart', subscribable: false, data: { source: 0, chart: true } };
              const pic = cover(row.pic);
              if (pic) item.coverUrl = pic;
              charts.push(item);
            }
          }
          return charts;
        },
        async getToplistPreview(item) {
          const ref = listRef(item);
          let list = [];
          try {
            const d = await data('service/bang/' + ref.id + '/musics', [['pn', '1'], ['rn', '10']]);
            list = songs(Array.isArray(d.resultList) ? d.resultList : d.musics).slice(0, 10);
          } catch (_) { list = []; }
          const preview = chartPreviews.get(ref.id) || [];
          return list.length < preview.length ? preview : list;
        },
      },

      'coda.comments@1': {
        /** Served to the Android client headers; pages are fixed at 30. */
        async getComments(item, sort, offset) {
          const ref = songRef(item);
          const path = sort === 'hot' ? 'comments/v3/hot' : 'comments/v3/new';
          const pn = Math.max(1, Math.floor((offset || 0) / COMMENT_PAGE) + 1);
          const d = await data(path, [['moduleType', '2'], ['moduleId', ref.musicID], ['pn', String(pn)], ['rn', String(COMMENT_PAGE)]],
            { platform: 'android' });
          const comments = (Array.isArray(d.comment_list) ? d.comment_list : []).map((row) => {
            const id = int(row.id);
            if (id == null) return null;
            const user = row.userInfo || {};
            const avatar = cover(row.headImg || user.headImg);
            const comment = {
              id: String(id), content: str(row.content), time: chinaTime(row.createTime) || 0,
              likedCount: int(row.likeCount) || 0, user: { nickname: str(row.nickname) || str(user.nickname) },
            };
            if (avatar) comment.user.avatarUrl = avatar;
            return comment;
          }).filter(Boolean);
          return { comments: comments, hotComments: comments, total: int(d.comment_total) != null ? int(d.comment_total) : comments.length, hasMore: d.more === true };
        },
      },
    },
  });

  /** The account's own lists other than 「我喜欢」. */
  async function ownedOnly(ref) {
    const uid = requireAccount();
    if (ref.aiIndex != null || ref.isChart || ref.id === favoritesID) throw fail('unsupported');
    if ((await ownedListIDs(uid)).indexOf(ref.id) < 0) throw fail('unsupported');
  }
};
