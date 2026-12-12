import CommonCrypto
import Compression
import CryptoKit
import Foundation
import JavaScriptCore
import os.log
import Security

/// Generic host for bundled `.codaplugin` packages (plugin.json + index.js,
/// CommonJS `module.exports.activate(coda)`). One JSContext per plugin on a
/// serial queue; capability calls cross back as JSON dictionaries.
///
/// The five bundled plugins (bodian/kugou/netease/qishui/qq) all load and
/// register here. Native providers remain the default for the four platforms
/// the app already implements; bodian is served through this host.
final class PluginHost: @unchecked Sendable {
    static let bundledIDs = ["bodian", "kugou", "netease", "qishui", "qq"]
    private static let hosts: [String: PluginHost] = Dictionary(
        uniqueKeysWithValues: bundledIDs.map { ($0, PluginHost(id: $0)) })
    static func host(for id: String) -> PluginHost? { hosts[id] }

    /// Loads and registers every bundled plugin in the background so
    /// activation failures surface in logs early; native providers stay
    /// the default for platforms the app already implements.
    static func preloadAll() {
        DispatchQueue.global(qos: .utility).async {
            for id in bundledIDs { _ = hosts[id]?.isReady }
        }
    }

    let id: String
    private init(id: String) { self.id = id }

    private let queue = DispatchQueue(label: "wow.caicai.coda.plugin")
    private let log = Logger(subsystem: "wow.caicai.coda", category: "plugin")
    private var context: JSContext?
    private var capabilities: JSValue?
    private var timers: [Int: DispatchWorkItem] = [:]
    private var nextTimerID = 0
    private var loadAttempted = false
    private(set) var registeredSourceID: String?

    var isReady: Bool { queue.sync { loadIfNeededLocked(); return capabilities != nil } }

    enum PluginError: LocalizedError {
        case unavailable(String)
        case rejected(String)
        var errorDescription: String? {
            switch self {
            case .unavailable(let id): return "插件 \(id) 加载失败"
            case .rejected(let message): return message
            }
        }
    }

    /// Calls `capabilities[capability][method](...args)`; args/result are
    /// JSON-shaped values. Returns nil for undefined/null results.
    func call(capability: String, method: String, args: [Any] = [],
              timeout: TimeInterval = 30) async throws -> Any? {
        try await withCheckedThrowingContinuation { continuation in
            let once = OnceResumeThrowing(continuation)
            queue.async {
                self.loadIfNeededLocked()
                guard let capabilities = self.capabilities,
                      let cap = capabilities.forProperty(capability),
                      !cap.isUndefined, !cap.isNull,
                      let fn = cap.forProperty(method), !fn.isUndefined, !fn.isNull else {
                    once.resume(throwing: PluginError.unavailable(self.id))
                    return
                }
                let deadline = DispatchWorkItem {
                    once.resume(throwing: PluginError.rejected("插件请求超时"))
                }
                self.queue.asyncAfter(deadline: .now() + timeout, execute: deadline)
                guard let result = fn.call(withArguments: args) else {
                    deadline.cancel()
                    once.resume(throwing: PluginError.rejected("插件调用失败"))
                    return
                }
                if result.isUndefined || result.isNull {
                    deadline.cancel()
                    once.resume(returning: nil)
                    return
                }
                // Promise or plain value: normalize through Promise.resolve in JS.
                guard let promise = self.context?.evaluateScript("Promise.resolve"),
                      let wrapped = promise.call(withArguments: [result]) else {
                    deadline.cancel()
                    once.resume(returning: result.toObject())
                    return
                }
                let onFulfilled: @convention(block) (JSValue?) -> Void = { value in
                    deadline.cancel()
                    if let value, !value.isUndefined, !value.isNull {
                        once.resume(returning: value.toObject())
                    } else {
                        once.resume(returning: nil)
                    }
                }
                let onRejected: @convention(block) (JSValue?) -> Void = { value in
                    deadline.cancel()
                    let message = value?.forProperty("message")?.toString()
                        ?? value?.toString() ?? "插件请求失败"
                    once.resume(throwing: PluginError.rejected(message))
                }
                wrapped.invokeMethod("then", withArguments: [
                    unsafeBitCast(onFulfilled, to: AnyObject.self),
                    unsafeBitCast(onRejected, to: AnyObject.self),
                ])
            }
        }
    }

    func callDict(capability: String, method: String, args: [Any] = [],
                  timeout: TimeInterval = 30) async throws -> [String: Any] {
        let value = try await call(capability: capability, method: method, args: args, timeout: timeout)
        return value as? [String: Any] ?? [:]
    }

    func callList(capability: String, method: String, args: [Any] = [],
                  timeout: TimeInterval = 30) async throws -> [[String: Any]] {
        let value = try await call(capability: capability, method: method, args: args, timeout: timeout)
        return (value as? [Any])?.compactMap { $0 as? [String: Any] } ?? []
    }

    // MARK: - Loading (queue only)

    private func loadIfNeededLocked() {
        guard !loadAttempted else { return }
        loadAttempted = true
        guard let script = bundledScript() else {
            log.error("plugin \(self.id, privacy: .public) index.js not found in bundle")
            return
        }
        let context = JSContext()!
        context.exceptionHandler = { [weak self] _, exception in
            self?.log.error("plugin JS exception: \(exception?.toString() ?? "unknown", privacy: .public)")
        }
        self.context = context
        installBridge(in: context)
        context.evaluateScript(Self.bootstrap)
        context.setObject(script, forKeyedSubscript: "__pluginScript" as NSString)
        context.evaluateScript("__pluginLoad(__pluginScript)")
        if capabilities != nil {
            log.info("plugin \(self.id, privacy: .public) registered \(self.registeredSourceID ?? "?", privacy: .public)")
        } else {
            log.error("plugin \(self.id, privacy: .public) did not register")
        }
    }

    private func bundledScript() -> String? {
        let bundle = Bundle.main.url(forResource: "Coda_CodaCore", withExtension: "bundle")
            .flatMap(Bundle.init(url:)) ?? .module
        let url = bundle.url(forResource: "index", withExtension: "js", subdirectory: "Plugins/\(id)")
            ?? bundle.url(forResource: "index", withExtension: "js", subdirectory: id)
        return url.flatMap { try? String(contentsOf: $0, encoding: .utf8) }
    }

    // MARK: - Bridge (queue only)

    private func installBridge(in context: JSContext) {
        let pluginID = id
        let native: [String: Any] = [
            "log": unsafeBitCast({ [weak self] (message: String) in
                self?.log.info("\(message, privacy: .public)")
            } as @convention(block) (String) -> Void, to: AnyObject.self),
            "register": unsafeBitCast({ [weak self] (sourceID: String, caps: JSValue) in
                self?.registeredSourceID = sourceID
                self?.capabilities = caps
            } as @convention(block) (String, JSValue) -> Void, to: AnyObject.self),
            "setTimeout": unsafeBitCast({ [weak self] (callback: JSValue, ms: Double) -> Int in
                guard let self else { return 0 }
                self.nextTimerID += 1
                let timerID = self.nextTimerID
                let item = DispatchWorkItem { [weak self] in
                    self?.timers[timerID] = nil
                    callback.call(withArguments: [])
                }
                self.timers[timerID] = item
                self.queue.asyncAfter(deadline: .now() + max(0, ms) / 1000, execute: item)
                return timerID
            } as @convention(block) (JSValue, Double) -> Int, to: AnyObject.self),
            "clearTimeout": unsafeBitCast({ [weak self] (timerID: Int) in
                self?.timers[timerID]?.cancel()
                self?.timers[timerID] = nil
            } as @convention(block) (Int) -> Void, to: AnyObject.self),
            "fetch": unsafeBitCast({ [weak self] (url: String, optionsJSON: String, callback: JSValue) in
                self?.performFetch(url: url, optionsJSON: optionsJSON, callback: callback)
            } as @convention(block) (String, String, JSValue) -> Void, to: AnyObject.self),
            "hash": unsafeBitCast({ (algo: String, dataB64: String) -> String in
                Self.hash(algo: algo, data: Data(base64Encoded: dataB64) ?? Data())
                    .base64EncodedString()
            } as @convention(block) (String, String) -> String, to: AnyObject.self),
            "aes": unsafeBitCast({ (encrypt: Bool, dataB64: String, keyB64: String,
                                     mode: String, ivB64: String, padding: Bool) -> String in
                Self.aes(encrypt: encrypt,
                         data: Data(base64Encoded: dataB64) ?? Data(),
                         key: Data(base64Encoded: keyB64) ?? Data(),
                         mode: mode,
                         iv: Data(base64Encoded: ivB64) ?? Data(),
                         padding: padding)?.base64EncodedString() ?? ""
            } as @convention(block) (Bool, String, String, String, String, Bool) -> String, to: AnyObject.self),
            "rsa": unsafeBitCast({ (dataB64: String, key: String, padding: String) -> String in
                Self.rsaEncrypt(data: Data(base64Encoded: dataB64) ?? Data(),
                                key: key, padding: padding)?.base64EncodedString() ?? ""
            } as @convention(block) (String, String, String) -> String, to: AnyObject.self),
            "zlibDeflate": unsafeBitCast({ (dataB64: String, format: String) -> String in
                Self.zlibDeflate(Data(base64Encoded: dataB64) ?? Data(), format: format)
                    .base64EncodedString()
            } as @convention(block) (String, String) -> String, to: AnyObject.self),
            "randomBytes": unsafeBitCast({ (count: Int) -> String in
                Data((0..<max(0, count)).map { _ in UInt8.random(in: 0...255) }).base64EncodedString()
            } as @convention(block) (Int) -> String, to: AnyObject.self),
            "uuid": unsafeBitCast({ UUID().uuidString.lowercased() } as @convention(block) () -> String,
                                   to: AnyObject.self),
            "storageGet": unsafeBitCast({ (key: String) -> String in
                UserDefaults.standard.string(forKey: "plugin.\(pluginID).\(key)") ?? ""
            } as @convention(block) (String) -> String, to: AnyObject.self),
            "storageSet": unsafeBitCast({ (key: String, json: String) in
                if json.isEmpty {
                    UserDefaults.standard.removeObject(forKey: "plugin.\(pluginID).\(key)")
                } else {
                    UserDefaults.standard.set(json, forKey: "plugin.\(pluginID).\(key)")
                }
            } as @convention(block) (String, String) -> Void, to: AnyObject.self),
            "secretGet": unsafeBitCast({ (key: String) -> String in
                ProviderCredentialDefaults.shared.string(forKey: "plugin.\(pluginID).\(key)") ?? ""
            } as @convention(block) (String) -> String, to: AnyObject.self),
            "secretSet": unsafeBitCast({ (key: String, value: String) in
                if value.isEmpty {
                    ProviderCredentialDefaults.shared.removeObject(forKey: "plugin.\(pluginID).\(key)")
                } else {
                    ProviderCredentialDefaults.shared.set(value, forKey: "plugin.\(pluginID).\(key)")
                }
            } as @convention(block) (String, String) -> Void, to: AnyObject.self),
            "legacySecret": unsafeBitCast({ (key: String) -> String in
                ProviderCredentialDefaults.shared.string(forKey: key) ?? ""
            } as @convention(block) (String) -> String, to: AnyObject.self),
            "cookiesList": unsafeBitCast({ (domain: String) -> String in
                let cookies = (HTTPCookieStorage.shared.cookies ?? [])
                    .filter { domain.isEmpty || $0.domain.hasSuffix(domain) || domain.hasSuffix($0.domain) }
                    .map { ["name": $0.name, "value": $0.value, "domain": $0.domain, "path": $0.path] }
                let data = (try? JSONSerialization.data(withJSONObject: cookies)) ?? Data("[]".utf8)
                return String(decoding: data, as: UTF8.self)
            } as @convention(block) (String) -> String, to: AnyObject.self),
            "cookiesClear": unsafeBitCast({ (domain: String) in
                for cookie in HTTPCookieStorage.shared.cookies ?? []
                where domain.isEmpty || cookie.domain.hasSuffix(domain) || domain.hasSuffix(cookie.domain) {
                    HTTPCookieStorage.shared.deleteCookie(cookie)
                }
            } as @convention(block) (String) -> Void, to: AnyObject.self),
            // KRC/QRC lyric decryption is not ported; native kugou/qq providers
            // remain the default paths, so plugin lyric calls just yield "".
            "decryptLyrics": unsafeBitCast({ (_: String, _: String) -> String in "" }
                as @convention(block) (String, String) -> String, to: AnyObject.self),
        ]
        context.setObject(native, forKeyedSubscript: "__pluginNative" as NSString)
        #if os(macOS)
        context.setObject("macos", forKeyedSubscript: "__pluginPlatform" as NSString)
        #else
        context.setObject("ios", forKeyedSubscript: "__pluginPlatform" as NSString)
        #endif
    }

    private func performFetch(url: String, optionsJSON: String, callback: JSValue) {
        let options = (try? JSONSerialization.jsonObject(with: Data(optionsJSON.utf8))) as? [String: Any] ?? [:]
        guard let target = URL(string: url) else {
            callback.call(withArguments: ["invalid url", 0, "{}", "", url])
            return
        }
        var request = URLRequest(url: target)
        request.httpMethod = options["method"] as? String ?? "GET"
        if let headers = options["headers"] as? [String: Any] {
            for (key, value) in headers { request.setValue("\(value)", forHTTPHeaderField: key) }
        }
        if let userAgent = options["userAgent"] as? String {
            request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        }
        if let bodyB64 = options["bodyB64"] as? String, !bodyB64.isEmpty {
            request.httpBody = Data(base64Encoded: bodyB64)
        }
        let timeoutMS = (options["timeout"] as? NSNumber)?.doubleValue ?? 15000
        request.timeoutInterval = max(1, timeoutMS / 1000)
        let useCookies = options["cookies"] as? Bool ?? true
        let manualRedirect = (options["redirect"] as? String) == "manual"
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = useCookies ? .shared : nil
        configuration.httpShouldSetCookies = useCookies
        configuration.httpCookieAcceptPolicy = useCookies ? .always : .never
        let delegate = manualRedirect ? NoRedirectDelegate() : nil
        let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
        session.dataTask(with: request) { [weak self] data, response, error in
            session.finishTasksAndInvalidate()
            guard let self else { return }
            self.queue.async {
                if let error {
                    callback.call(withArguments: [error.localizedDescription, 0, "{}", "", url])
                    return
                }
                let http = response as? HTTPURLResponse
                var headers: [String: String] = [:]
                for (key, value) in http?.allHeaderFields ?? [:] {
                    headers["\(key)"] = "\(value)"
                }
                let headersJSON = (try? JSONSerialization.data(withJSONObject: headers))
                    .map { String(decoding: $0, as: UTF8.self) } ?? "{}"
                callback.call(withArguments: [
                    "", http?.statusCode ?? 0, headersJSON,
                    (data ?? Data()).base64EncodedString(),
                    http?.url?.absoluteString ?? url,
                ])
            }
        }.resume()
    }

    private final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest,
                        completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    // MARK: - Crypto primitives

    private static func hash(algo: String, data: Data) -> Data {
        switch algo.lowercased() {
        case "sha1": return Data(Insecure.SHA1.hash(data: data))
        case "sha256": return Data(SHA256.hash(data: data))
        case "sha512": return Data(SHA512.hash(data: data))
        default: return Data(Insecure.MD5.hash(data: data))
        }
    }

    private static func aes(encrypt: Bool, data: Data, key: Data, mode: String,
                            iv: Data, padding: Bool) -> Data? {
        if mode.lowercased() == "gcm" {
            guard encrypt, let sealed = try? AES.GCM.seal(
                data, using: SymmetricKey(data: key),
                nonce: AES.GCM.Nonce(data: iv)) else { return nil }
            return sealed.ciphertext + sealed.tag
        }
        var iv = iv
        if mode.lowercased() != "ecb", iv.count < kCCBlockSizeAES128 {
            iv.append(Data(count: kCCBlockSizeAES128 - iv.count))
        }
        let algorithm = CCAlgorithm(kCCAlgorithmAES)
        let options = CCOptions(
            (mode.lowercased() == "ecb" ? kCCOptionECBMode : 0)
                | (padding ? kCCOptionPKCS7Padding : 0))
        var out = Data(count: data.count + kCCBlockSizeAES128)
        var moved = 0
        let status = data.withUnsafeBytes { input in
            key.withUnsafeBytes { keyBytes in
                iv.withUnsafeBytes { ivBytes in
                    out.withUnsafeMutableBytes { output in
                        CCCrypt(CCOperation(encrypt ? kCCEncrypt : kCCDecrypt),
                                algorithm, options,
                                keyBytes.baseAddress, key.count,
                                mode.lowercased() == "ecb" ? nil : ivBytes.baseAddress,
                                input.baseAddress, data.count,
                                output.baseAddress, output.count, &moved)
                    }
                }
            }
        }
        guard status == kCCSuccess else { return nil }
        out.count = moved
        return out
    }

    private static func rsaEncrypt(data: Data, key: String, padding: String) -> Data? {
        // Key arrives as base64 DER (SPKI or PKCS#1) or PEM text.
        var der = Data(base64Encoded: key.filter { !$0.isWhitespace })
        if der == nil, let range = key.range(of: "-----BEGIN"),
           let end = key.range(of: "-----END") {
            let body = key[range.upperBound..<end.lowerBound]
                .components(separatedBy: .newlines).dropFirst().joined()
            der = Data(base64Encoded: body.filter { !$0.isWhitespace })
        }
        guard let der else { return nil }
        let attributes: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeRSA,
            kSecAttrKeyClass as String: kSecAttrKeyClassPublic,
        ]
        var keyData = der
        var secKey = SecKeyCreateWithData(keyData as CFData, attributes as CFDictionary, nil)
        if secKey == nil, der.count > 26 {
            // Strip SPKI header heuristically: last BIT STRING payload.
            keyData = der.suffix(from: 26)
            secKey = SecKeyCreateWithData(keyData as CFData, attributes as CFDictionary, nil)
        }
        guard let secKey else { return nil }
        let algorithm: SecKeyAlgorithm = padding.lowercased() == "none"
            ? .rsaEncryptionRaw : .rsaEncryptionPKCS1
        var error: Unmanaged<CFError>?
        guard let encrypted = SecKeyCreateEncryptedData(
            secKey, algorithm, data as CFData, &error) else { return nil }
        return encrypted as Data
    }

    private static func zlibDeflate(_ data: Data, format: String) -> Data {
        guard !data.isEmpty else { return Data() }
        let capacity = data.count + 64
        var out = Data(count: capacity)
        let written = out.withUnsafeMutableBytes { output -> Int in
            data.withUnsafeBytes { input in
                compression_encode_buffer(
                    output.baseAddress!.assumingMemoryBound(to: UInt8.self), capacity,
                    input.baseAddress!.assumingMemoryBound(to: UInt8.self), data.count,
                    nil, COMPRESSION_ZLIB)
            }
        }
        guard written > 0 else { return Data() }
        out.count = written
        if format.lowercased() == "raw" { return out }
        // Wrap raw deflate as zlib: 0x78 0x9C header + Adler-32 trailer.
        var result = Data([0x78, 0x9C])
        result.append(out)
        var a: UInt32 = 1, b: UInt32 = 0
        for byte in data {
            a = (a + UInt32(byte)) % 65521
            b = (b + a) % 65521
        }
        let adler = (b << 16) | a
        result.append(contentsOf: [UInt8(adler >> 24), UInt8(adler >> 16 & 0xFF),
                                   UInt8(adler >> 8 & 0xFF), UInt8(adler & 0xFF)])
        return result
    }

    // MARK: - JS bootstrap

    private static let bootstrap = """
    (() => {
      const N = globalThis.__pluginNative
      globalThis.console = {
        log: (...a) => N.log(a.map(String).join(' ')),
        warn: (...a) => N.log('[warn] ' + a.map(String).join(' ')),
        error: (...a) => N.log('[error] ' + a.map(String).join(' ')),
        info: (...a) => N.log(a.map(String).join(' ')),
      }
      globalThis.setTimeout = (fn, ms, ...args) => N.setTimeout(() => fn(...args), ms || 0)
      globalThis.clearTimeout = (id) => N.clearTimeout(id)
      globalThis.setInterval = (fn, ms, ...args) => {
        let id = 0
        const tick = () => { fn(...args); id = N.setTimeout(tick, ms || 0) }
        id = N.setTimeout(tick, ms || 0)
        return id
      }
      globalThis.clearInterval = (id) => N.clearTimeout(id)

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
        const clean = String(str).replace(/[^A-Za-z0-9+/]/g, '')
        const bytes = []
        let bits = 0, acc = 0
        for (const ch of clean) {
          acc = (acc << 6) | B64.indexOf(ch); bits += 6
          if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 0xff) }
        }
        return new Uint8Array(bytes)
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
      const toBytes = (value) => {
        if (value == null) return new Uint8Array(0)
        if (typeof value === 'string') return utf8Encode(value)
        if (value instanceof Uint8Array) return value
        if (value instanceof ArrayBuffer) return new Uint8Array(value)
        if (Array.isArray(value)) return new Uint8Array(value)
        return utf8Encode(String(value))
      }
      const hexEncode = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
      const hexDecode = (str) => {
        const clean = String(str).replace(/[^0-9a-fA-F]/g, '')
        const bytes = new Uint8Array(Math.floor(clean.length / 2))
        for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(clean.substr(i * 2, 2), 16)
        return bytes
      }
      const outputValue = (bytes, output) => {
        if (output === 'bytes') return bytes
        if (output === 'base64') return b64Encode(bytes)
        if (output === 'utf8' || output === 'text') return utf8Decode(bytes)
        return hexEncode(bytes)
      }
      const hash = (algo) => (data, output) =>
        outputValue(b64Decode(N.hash(algo, b64Encode(toBytes(data)))), output || 'hex')
      const aes = (encrypt) => (data, key, options) => {
        options = options || {}
        const result = N.aes(encrypt, b64Encode(toBytes(data)), b64Encode(toBytes(key)),
          options.mode || 'cbc', b64Encode(toBytes(options.iv || '')),
          options.padding !== false)
        if (!result) throw new Error('aes failed')
        return outputValue(b64Decode(result), options.output || 'bytes')
      }

      const fetchImpl = (url, init) => new Promise((resolve, reject) => {
        init = init || {}
        let bodyB64 = ''
        if (init.body != null) {
          bodyB64 = b64Encode(typeof init.body === 'object' &&
            !(init.body instanceof Uint8Array) && !(init.body instanceof ArrayBuffer)
            ? utf8Encode(JSON.stringify(init.body)) : toBytes(init.body))
        }
        const options = {
          method: init.method || 'GET', headers: init.headers || {},
          bodyB64: bodyB64, timeout: init.timeout || 15000,
          cookies: init.cookies !== false, redirect: init.redirect || 'follow',
          userAgent: init.userAgent || '',
        }
        N.fetch(String(url), JSON.stringify(options), (error, status, headersJSON, dataB64, finalURL) => {
          if (error) { reject(new Error(error)); return }
          const rawHeaders = JSON.parse(headersJSON || '{}')
          const lower = {}
          for (const key of Object.keys(rawHeaders)) lower[key.toLowerCase()] = rawHeaders[key]
          const headers = new Proxy(rawHeaders, {
            get: (target, prop) => {
              if (prop === 'get') return (name) => lower[String(name).toLowerCase()] ?? null
              if (typeof prop === 'string') return target[prop] ?? lower[prop.toLowerCase()]
              return target[prop]
            },
          })
          const bytes = b64Decode(dataB64 || '')
          resolve({
            status: status, ok: status >= 200 && status < 300, url: finalURL,
            headers: headers,
            json: async () => JSON.parse(utf8Decode(bytes)),
            text: async () => utf8Decode(bytes),
            bytes: async () => bytes,
          })
        })
      })

      const coda = {
        sources: {
          register: (source) => N.register(source.id || '', source.capabilities || {}),
          error: (code, message, details) => {
            const error = new Error(message || code || 'plugin error')
            error.code = code
            error.details = details
            return error
          },
        },
        net: {
          fetch: fetchImpl,
          upload: fetchImpl,
          cookies: {
            list: async (domain) => JSON.parse(N.cookiesList(domain || '')),
            get: async (name, domain) => {
              const all = JSON.parse(N.cookiesList(domain || ''))
              const found = all.find((c) => c.name === name)
              return found ? found.value : null
            },
            clear: async (domain) => N.cookiesClear(domain || ''),
          },
        },
        codec: {
          utf8: { encode: utf8Encode, decode: (v) => utf8Decode(toBytes(v)) },
          base64: {
            encode: (v) => b64Encode(toBytes(v)),
            decode: (v) => b64Decode(typeof v === 'string' ? v : utf8Decode(toBytes(v))),
          },
          hex: { encode: (v) => hexEncode(toBytes(v)), decode: hexDecode },
          concat: (...parts) => {
            const list = parts.map(toBytes)
            const total = list.reduce((sum, part) => sum + part.length, 0)
            const out = new Uint8Array(total)
            let offset = 0
            for (const part of list) { out.set(part, offset); offset += part.length }
            return out
          },
          zlib: {
            deflate: (data, format) => b64Decode(N.zlibDeflate(b64Encode(toBytes(data)), format || 'zlib')),
          },
        },
        crypto: {
          md5: hash('md5'), sha1: hash('sha1'), sha256: hash('sha256'), sha512: hash('sha512'),
          uuid: () => N.uuid(),
          randomBytes: (count) => b64Decode(N.randomBytes(count || 16)),
          aes: { encrypt: aes(true), decrypt: aes(false) },
          rsa: {
            encrypt: (data, key, options) => {
              options = options || {}
              const result = N.rsa(b64Encode(toBytes(data)), String(key), options.padding || 'pkcs1')
              if (!result) throw new Error('rsa failed')
              return outputValue(b64Decode(result), options.output || 'hex')
            },
          },
        },
        storage: {
          get: (key, fallback) => {
            const raw = N.storageGet(key)
            if (!raw) return fallback
            try { return JSON.parse(raw) } catch (_) { return fallback }
          },
          set: (key, value) => N.storageSet(key, value === undefined ? '' : JSON.stringify(value)),
        },
        secrets: {
          get: (key) => N.secretGet(key) || null,
          set: (key, value) => N.secretSet(key, value == null ? '' : String(value)),
          legacy: (key) => N.legacySecret(key) || null,
        },
        decrypt: { lyrics: (kind, content) => N.decryptLyrics(kind, String(content || '')) },
        files: {
          describe: async () => { throw new Error('files.pick is not available in this host') },
        },
        device: { platform: globalThis.__pluginPlatform || 'ios' },
        log: {
          warn: (...a) => N.log('[warn] ' + a.map(String).join(' ')),
          info: (...a) => N.log(a.map(String).join(' ')),
          error: (...a) => N.log('[error] ' + a.map(String).join(' ')),
        },
      }

      globalThis.__pluginLoad = (script) => {
        const module = { exports: {} }
        const factory = new Function('module', 'exports', 'require', script)
        factory(module, module.exports, (name) => { throw new Error('require not available: ' + name) })
        if (typeof module.exports.activate === 'function') module.exports.activate(coda)
      }
    })()
    """
}

/// One-shot throwing continuation guard (mirrors OnceResume for LX scripts).
final class OnceResumeThrowing<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<T, Error>?
    init(_ continuation: CheckedContinuation<T, Error>) { self.continuation = continuation }
    func resume(returning value: T) {
        lock.lock(); let pending = continuation; continuation = nil; lock.unlock()
        pending?.resume(returning: value)
    }
    func resume(throwing error: Error) {
        lock.lock(); let pending = continuation; continuation = nil; lock.unlock()
        pending?.resume(throwing: error)
    }
}
