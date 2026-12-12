import CommonCrypto
import CryptoKit
import Foundation
import JavaScriptCore
import os.log

/// Runs a bundled LX Music custom-source script (椰子音源) in JavaScriptCore
/// and exposes it as an unblock source. Only the LX API surface the script
/// actually uses is bridged: `request`, `on`/`send` with EVENT_NAMES,
/// `utils.crypto.md5`, `utils.crypto.aesEncrypt`, `utils.buffer.bufToString`,
/// `currentScriptInfo.rawScript`, `env`, `version`, plus `console.*` and
/// `setTimeout`/`clearTimeout`.
struct LXCustomSource: UnblockSource {
    let id: AudioSourceID
    let engine: LXScriptEngine

    init(id: AudioSourceID = .coconut) {
        self.id = id
        self.engine = LXScriptEngine.engine(for: id)
    }

    func isAvailable() async -> Bool { engine.isReady }
    func isSignedIn() async -> Bool { false }

    static func lxQuality(for quality: AudioQuality) -> String {
        switch quality {
        case .standard: return "128k"
        case .higher, .exhigh: return "320k"
        case .lossless: return "flac"
        case .hires, .jyeffect, .sky: return "flac24bit"
        case .jymaster: return "master"
        }
    }

    func resolve(_ query: UnblockQuery, quality: AudioQuality) async throws -> UnblockStream? {
        var attempts: [(String, [String: Any])] = []
        if let primary = await Self.request(for: query) { attempts.append(primary) }
        // Cross-platform fallbacks: NetEase ID lookup, then Migu name search.
        if attempts.first?.0 != "wy",
           let songID = (try? await NeteaseSongLookup.shared.songID(for: query)) ?? nil {
            var info = attempts.first?.1 ?? ["name": query.title,
                "singer": query.artists.joined(separator: "、"), "albumName": query.album]
            info["songmid"] = String(songID); info["id"] = String(songID); info["source"] = "wy"
            attempts.append(("wy", info))
        }
        if attempts.first?.0 != "mg" {
            var info = attempts.first?.1 ?? ["name": query.title,
                "singer": query.artists.joined(separator: "、"), "albumName": query.album]
            info["source"] = "mg"
            attempts.append(("mg", info))
        }
        // Highest first, stepping down when a tier is unavailable (VIP songs
        // often have no master/flac24bit in these sources).
        let ladder = ["master", "flac24bit", "flac", "320k", "128k"]
        let start = ladder.firstIndex(of: Self.lxQuality(for: quality)) ?? 0
        for (source, musicInfo) in attempts {
            for type in ladder[start...] {
                guard let address = await engine.musicURL(
                    source: source, musicInfo: musicInfo, type: type),
                      let url = URL(string: address),
                      url.scheme == "http" || url.scheme == "https"
                else { continue }
                let served: AudioQuality = url.pathExtension.lowercased() == "flac"
                    ? max(quality, .lossless) : min(quality, .exhigh)
                return UnblockStream(url: url, quality: served,
                                     title: AudioQualityOption.unifiedTitle(quality: served))
            }
        }
        return nil
    }

    func qualityOptions(_ query: UnblockQuery) async throws -> [AudioQualityOption] {
        // Probe one tier first; the script caches URLs, so menu picks are cheap.
        guard try await resolve(query, quality: .lossless) != nil else { return [] }
        return [.standard, .exhigh, .lossless, .hires].map {
            AudioQualityOption(quality: $0, title: AudioQualityOption.unifiedTitle(quality: $0))
        }
    }

    /// LX platform code + musicInfo for the track's own platform. Qishui has
    /// no LX code, so it goes through NetEase ID lookup, then Migu search.
    private static func request(for query: UnblockQuery) async -> (String, [String: Any])? {
        var info: [String: Any] = [
            "name": query.title,
            "singer": query.artists.joined(separator: "、"),
            "albumName": query.album,
            "interval": Self.interval(query.durationMS),
            "source": "",
        ]
        switch query.origin {
        case .netease:
            guard let songID = (try? await NeteaseSongLookup.shared.songID(for: query)) ?? nil else { return nil }
            info["songmid"] = String(songID)
            info["id"] = String(songID)
            info["source"] = "wy"
            return ("wy", info)
        case .qq:
            guard let mid = query.qqMid ?? query.qqMediaMid else { return nil }
            info["songmid"] = mid
            if let mediaMid = query.qqMediaMid { info["strMediaMid"] = mediaMid }
            info["source"] = "tx"
            return ("tx", info)
        case .kugou:
            guard let hash = query.kugouHash else { return nil }
            info["hash"] = hash
            info["songmid"] = hash
            if let albumAudioID = query.kugouAlbumAudioID { info["albumAudioId"] = albumAudioID }
            info["source"] = "kg"
            return ("kg", info)
        case .qishui, .bodian:
            if let songID = (try? await NeteaseSongLookup.shared.songID(for: query)) ?? nil {
                info["songmid"] = String(songID)
                info["id"] = String(songID)
                info["source"] = "wy"
                return ("wy", info)
            }
            // No ID: the script's Migu backend searches by name + singer.
            info["source"] = "mg"
            return ("mg", info)
        }
    }

    private static func interval(_ durationMS: Int) -> String {
        let seconds = max(0, durationMS / 1000)
        return String(format: "%02d:%02d", seconds / 60, seconds % 60)
    }
}

extension AudioQuality: Comparable {
    private var rank: Int { Self.allCases.firstIndex(of: self) ?? 0 }
    static func < (lhs: AudioQuality, rhs: AudioQuality) -> Bool { lhs.rank < rhs.rank }
}

/// Owns the JSContext. Every JS touch happens on `queue`; URLSession and
/// timer completions hop back onto it before calling into JS.
final class LXScriptEngine: @unchecked Sendable {
    private static let engines: [AudioSourceID: LXScriptEngine] = [
        .coconut: LXScriptEngine(name: "椰子音源", file: "coconut"),
        .dujia: LXScriptEngine(name: "独家音源", file: "dujia"),
        .fish: LXScriptEngine(name: "fish音源", file: "fish"),
    ]
    static func engine(for id: AudioSourceID) -> LXScriptEngine {
        engines[id] ?? engines[.coconut]!
    }

    private let scriptName: String
    private let scriptFile: String
    init(name: String, file: String) {
        scriptName = name
        scriptFile = file
    }

    private let queue = DispatchQueue(label: "wow.caicai.coda.lx-script")
    private let log = Logger(subsystem: "wow.caicai.coda", category: "lx-script")
    private var context: JSContext?
    private var requestHandler: JSValue?
    private var timers: [Int: DispatchWorkItem] = [:]
    private var nextTimerID = 0
    private var ready = false
    private var loadAttempted = false

    var isReady: Bool {
        queue.sync { loadIfNeededLocked(); return ready }
    }

    /// One musicUrl call; nil on script error or after `timeout` seconds.
    func musicURL(source: String, musicInfo: [String: Any], type: String,
                  timeout: TimeInterval = 10) async -> String? {
        await withCheckedContinuation { continuation in
            let once = OnceResume(continuation)
            queue.async {
                self.loadIfNeededLocked()
                guard self.ready, let handler = self.requestHandler else {
                    once.resume(nil)
                    return
                }
                let deadline = DispatchWorkItem { once.resume(nil) }
                self.queue.asyncAfter(deadline: .now() + timeout, execute: deadline)
                let payload: [String: Any] = [
                    "action": "musicUrl",
                    "source": source,
                    "info": ["type": type, "musicInfo": musicInfo],
                ]
                guard let result = handler.call(withArguments: [payload]),
                      !result.isUndefined, !result.isNull else {
                    deadline.cancel()
                    once.resume(nil)
                    return
                }
                if result.isString {
                    deadline.cancel()
                    once.resume(result.toString())
                    return
                }
                let onFulfilled: @convention(block) (JSValue?) -> Void = { value in
                    deadline.cancel()
                    once.resume(value?.isString == true ? value?.toString() : nil)
                }
                let onRejected: @convention(block) (JSValue?) -> Void = { [weak self] value in
                    deadline.cancel()
                    self?.log.error("musicUrl rejected: \(value?.toString() ?? "unknown", privacy: .public)")
                    once.resume(nil)
                }
                result.invokeMethod("then", withArguments: [
                    unsafeBitCast(onFulfilled, to: AnyObject.self),
                    unsafeBitCast(onRejected, to: AnyObject.self),
                ])
            }
        }
    }

    // MARK: - Loading (queue only)

    private func loadIfNeededLocked() {
        guard !loadAttempted else { return }
        loadAttempted = true
        guard let script = bundledScript() else {
            log.error("\(self.scriptFile, privacy: .public).js not found in bundle")
            return
        }
        let context = JSContext()!
        context.exceptionHandler = { [weak self] _, exception in
            self?.log.error("JS exception: \(exception?.toString() ?? "unknown", privacy: .public)")
        }
        self.context = context
        installBridge(in: context, script: script)

        // The script sends `inited` synchronously during evaluation.
        context.evaluateScript(script)
        if ready {
            log.info("LX script ready")
        } else {
            log.error("LX script did not send inited")
        }
    }

    private func bundledScript() -> String? {
        let bundle = Bundle.main.url(forResource: "Coda_CodaCore", withExtension: "bundle")
            .flatMap(Bundle.init(url:)) ?? .module
        let url = bundle.url(forResource: scriptFile, withExtension: "js", subdirectory: "LXScripts")
            ?? bundle.url(forResource: scriptFile, withExtension: "js")
        return url.flatMap { try? String(contentsOf: $0, encoding: .utf8) }
    }

    // MARK: - Bridge (queue only)

    private func installBridge(in context: JSContext, script: String) {
        let native: [String: Any] = [
            "log": unsafeBitCast({ [weak self] (message: String) in
                self?.log.info("\(message, privacy: .public)")
            } as @convention(block) (String) -> Void, to: AnyObject.self),
            "md5": unsafeBitCast({ (text: String) -> String in
                Insecure.MD5.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
            } as @convention(block) (String) -> String, to: AnyObject.self),
            "aesEncryptHex": unsafeBitCast({ (data: String, mode: String, key: String, iv: String) -> String in
                Self.aesCryptHex(dataHex: nil, dataText: data, mode: mode, key: key, iv: iv, encrypt: true) ?? ""
            } as @convention(block) (String, String, String, String) -> String, to: AnyObject.self),
            "aesDecryptHex": unsafeBitCast({ (dataHex: String, mode: String, key: String, iv: String) -> String in
                Self.aesCryptHex(dataHex: dataHex, dataText: nil, mode: mode, key: key, iv: iv, encrypt: false) ?? ""
            } as @convention(block) (String, String, String, String) -> String, to: AnyObject.self),
            "randomBytesHex": unsafeBitCast({ (count: Int) -> String in
                (0..<max(0, count)).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
            } as @convention(block) (Int) -> String, to: AnyObject.self),
            "setTimeout": unsafeBitCast({ [weak self] (callback: JSValue, ms: Double) -> Int in
                guard let self else { return 0 }
                self.nextTimerID += 1
                let id = self.nextTimerID
                let item = DispatchWorkItem { [weak self] in
                    self?.timers[id] = nil
                    callback.call(withArguments: [])
                }
                self.timers[id] = item
                self.queue.asyncAfter(deadline: .now() + max(0, ms) / 1000, execute: item)
                return id
            } as @convention(block) (JSValue, Double) -> Int, to: AnyObject.self),
            "clearTimeout": unsafeBitCast({ [weak self] (id: Int) in
                self?.timers[id]?.cancel()
                self?.timers[id] = nil
            } as @convention(block) (Int) -> Void, to: AnyObject.self),
            "request": unsafeBitCast({ [weak self] (url: String, options: JSValue, callback: JSValue) in
                self?.performRequest(url: url, options: options, callback: callback)
            } as @convention(block) (String, JSValue, JSValue) -> Void, to: AnyObject.self),
            "on": unsafeBitCast({ [weak self] (event: String, handler: JSValue) in
                if event == "request" { self?.requestHandler = handler }
            } as @convention(block) (String, JSValue) -> Void, to: AnyObject.self),
            "send": unsafeBitCast({ [weak self] (event: String, _: JSValue) in
                if event == "inited" { self?.ready = true }
            } as @convention(block) (String, JSValue) -> Void, to: AnyObject.self),
        ]
        context.setObject(native, forKeyedSubscript: "__lxNative" as NSString)
        context.setObject(script, forKeyedSubscript: "__lxRawScript" as NSString)
        context.setObject(scriptName, forKeyedSubscript: "__lxScriptName" as NSString)
        context.evaluateScript(Self.bootstrap)
    }

    /// JS side of the bridge: shapes `globalThis.lx`, console and timers
    /// around the native primitives above.
    private static let bootstrap = """
    (() => {
      const N = globalThis.__lxNative
      globalThis.console = {
        log: (...a) => N.log(a.map(String).join(' ')),
        warn: (...a) => N.log('[warn] ' + a.map(String).join(' ')),
        error: (...a) => N.log('[error] ' + a.map(String).join(' ')),
        info: (...a) => N.log(a.map(String).join(' ')),
      }
      globalThis.setTimeout = (fn, ms, ...args) => N.setTimeout(() => fn(...args), ms || 0)
      globalThis.clearTimeout = (id) => N.clearTimeout(id)
      const hexToBytes = (hex) => {
        const bytes = new Uint8Array(hex.length / 2)
        for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.substr(i * 2, 2), 16)
        return bytes
      }
      const utf8Encode = (str) => {
        const bytes = []
        for (let i = 0; i < str.length; i++) {
          let code = str.charCodeAt(i)
          if (code < 0x80) bytes.push(code)
          else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
          else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
            const next = str.charCodeAt(++i)
            code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)
            bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f),
              0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
          } else bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
        }
        return new Uint8Array(bytes)
      }
      const utf8Decode = (bytes) => {
        let out = ''
        for (let i = 0; i < bytes.length;) {
          const b = bytes[i]
          if (b < 0x80) { out += String.fromCharCode(b); i += 1 }
          else if (b < 0xe0) { out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f)); i += 2 }
          else if (b < 0xf0) {
            out += String.fromCharCode(((b & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f)); i += 3
          } else {
            const code = ((b & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) |
              ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f)
            out += String.fromCharCode(0xd800 + ((code - 0x10000) >> 10), 0xdc00 + ((code - 0x10000) & 0x3ff)); i += 4
          }
        }
        return out
      }
      const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
      const b64Encode = (bytes) => {
        let out = ''
        for (let i = 0; i < bytes.length; i += 3) {
          const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2]
          out += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)] +
            (b === undefined ? '=' : B64[((b & 15) << 2) | (c >> 6)]) +
            (c === undefined ? '=' : B64[c & 63])
        }
        return out
      }
      const b64Decode = (str) => {
        const clean = String(str).replace(/=+$/, '')
        const bytes = []
        let bits = 0, acc = 0
        for (const ch of clean) {
          const idx = B64.indexOf(ch)
          if (idx < 0) continue
          acc = (acc << 6) | idx; bits += 6
          if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 0xff) }
        }
        return new Uint8Array(bytes)
      }
      const bytesOf = (buf) => {
        if (typeof buf === 'string') return utf8Encode(buf)
        if (buf instanceof ArrayBuffer) return new Uint8Array(buf)
        if (ArrayBuffer.isView(buf)) return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
        return new Uint8Array(buf || [])
      }
      const buffer = {
        from: (data, encoding) => {
          if (typeof data !== 'string') return bytesOf(data)
          if (encoding === 'hex') return hexToBytes(data)
          if (encoding === 'base64') return b64Decode(data)
          return utf8Encode(data)
        },
        bufToString: (buf, encoding) => {
          const bytes = bytesOf(buf)
          if (encoding === 'hex') return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')
          if (encoding === 'base64') return b64Encode(bytes)
          return utf8Decode(bytes)
        },
      }
      buffer.toString = buffer.bufToString
      globalThis.lx = {
        EVENT_NAMES: { request: 'request', inited: 'inited', updateAlert: 'updateAlert' },
        request: (url, options, callback) => N.request(url, options || {}, callback),
        on: (event, handler) => N.on(event, handler),
        send: (event, data) => N.send(event, data),
        utils: {
          buffer,
          crypto: {
            md5: (str) => N.md5(String(str)),
            aesEncrypt: (data, mode, key, iv) => {
              const text = typeof data === 'string' ? data : buffer.bufToString(data, 'utf8')
              const keyText = typeof key === 'string' ? key : buffer.bufToString(key, 'utf8')
              const ivText = !iv ? '' : (typeof iv === 'string' ? iv : buffer.bufToString(iv, 'utf8'))
              return hexToBytes(N.aesEncryptHex(text, String(mode), keyText, ivText))
            },
            aesDecrypt: (data, mode, key, iv) => {
              const hex = typeof data === 'string' ? buffer.bufToString(buffer.from(data), 'hex') : buffer.bufToString(data, 'hex')
              const keyText = typeof key === 'string' ? key : buffer.bufToString(key, 'utf8')
              const ivText = !iv ? '' : (typeof iv === 'string' ? iv : buffer.bufToString(iv, 'utf8'))
              return hexToBytes(N.aesDecryptHex(hex, String(mode), keyText, ivText))
            },
            randomBytes: (size) => hexToBytes(N.randomBytesHex(size | 0)),
          },
        },
        env: 'ios',
        version: '2.9.0',
        currentScriptInfo: { name: globalThis.__lxScriptName, rawScript: globalThis.__lxRawScript },
      }
    })()
    """

    private func performRequest(url: String, options: JSValue, callback: JSValue) {
        guard let address = URL(string: url) else {
            callback.call(withArguments: ["invalid url", NSNull(), NSNull()])
            return
        }
        var request = URLRequest(url: address)
        let opts = options.toDictionary() as? [String: Any] ?? [:]
        request.httpMethod = (opts["method"] as? String ?? "GET").uppercased()
        if let headers = opts["headers"] as? [String: Any] {
            for (field, value) in headers {
                request.setValue(String(describing: value), forHTTPHeaderField: field)
            }
        }
        if let body = opts["body"] as? String {
            request.httpBody = Data(body.utf8)
        } else if let form = opts["form"] as? [String: Any] {
            request.httpBody = Data(form.map {
                "\(Self.formEscape($0.key))=\(Self.formEscape(String(describing: $0.value)))"
            }.joined(separator: "&").utf8)
            if request.value(forHTTPHeaderField: "Content-Type") == nil {
                request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
            }
        } else if let body = opts["body"], !(body is NSNull),
                  let data = try? JSONSerialization.data(withJSONObject: body) {
            request.httpBody = data
        }
        let timeoutMS = (opts["timeout"] as? NSNumber)?.doubleValue ?? 10_000
        request.timeoutInterval = max(1, timeoutMS / 1000)

        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = request.timeoutInterval
        let session = URLSession(configuration: config)
        session.dataTask(with: request) { [weak self] data, response, error in
            guard let self else { return }
            self.queue.async {
                if let error {
                    callback.call(withArguments: [error.localizedDescription, NSNull(), NSNull()])
                    return
                }
                let http = response as? HTTPURLResponse
                var headers: [String: String] = [:]
                http?.allHeaderFields.forEach { headers[String(describing: $0.key)] = String(describing: $0.value) }
                let body = data.map { String(decoding: $0, as: UTF8.self) } ?? ""
                let resp: [String: Any] = [
                    "statusCode": http?.statusCode ?? 0,
                    "headers": headers,
                    "body": body,
                ]
                callback.call(withArguments: [NSNull(), resp, body])
            }
            session.finishTasksAndInvalidate()
        }.resume()
    }

    private static func formEscape(_ text: String) -> String {
        text.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? text
    }

    /// AES (ECB/CBC, PKCS7) over UTF-8 text, hex out. Key length picks
    /// AES-128/192/256; an empty IV means ECB-style zero IV.
    private static func aesCryptHex(dataHex: String?, dataText: String?, mode: String, key: String, iv: String, encrypt: Bool) -> String? {
        let keyBytes = [UInt8](key.utf8)
        guard [16, 24, 32].contains(keyBytes.count) else { return nil }
        let dataBytes: [UInt8]
        if let dataHex {
            var bytes: [UInt8] = []
            var index = dataHex.startIndex
            while index < dataHex.endIndex {
                let next = dataHex.index(index, offsetBy: 2, limitedBy: dataHex.endIndex) ?? dataHex.endIndex
                guard let byte = UInt8(dataHex[index..<next], radix: 16) else { return nil }
                bytes.append(byte)
                index = next
            }
            dataBytes = bytes
        } else {
            dataBytes = [UInt8]((dataText ?? "").utf8)
        }
        var ivBytes = [UInt8](iv.utf8)
        if ivBytes.count < 16 { ivBytes += [UInt8](repeating: 0, count: 16 - ivBytes.count) }
        let options = CCOptions(kCCOptionPKCS7Padding)
            | (mode.lowercased().contains("ecb") ? CCOptions(kCCOptionECBMode) : 0)
        var out = [UInt8](repeating: 0, count: dataBytes.count + kCCBlockSizeAES128)
        var moved = 0
        let status = CCCrypt(
            CCOperation(encrypt ? kCCEncrypt : kCCDecrypt), CCAlgorithm(kCCAlgorithmAES), options,
            keyBytes, keyBytes.count, ivBytes,
            dataBytes, dataBytes.count,
            &out, out.count, &moved)
        guard status == kCCSuccess else { return nil }
        return out.prefix(moved).map { String(format: "%02x", $0) }.joined()
    }
}

/// Resumes a continuation at most once, from any thread.
private final class OnceResume: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<String?, Never>?

    init(_ continuation: CheckedContinuation<String?, Never>) {
        self.continuation = continuation
    }

    func resume(_ value: String?) {
        lock.lock()
        let pending = continuation
        continuation = nil
        lock.unlock()
        pending?.resume(returning: value)
    }
}
