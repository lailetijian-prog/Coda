import Foundation

/// Bodian （波点音乐） served through the bundled codaplugin via PluginHost.
/// Maps plugin dictionaries onto the app's ProviderSong/ProviderPlaylist
/// models so PlatformMusicAPI dispatch stays uniform.
final class BodianPluginAPI: @unchecked Sendable {
    static let shared = BodianPluginAPI()
    private init() {}

    private var host: PluginHost? { PluginHost.host(for: "bodian") }
    private let credentialsKey = "bodian.credentials.v1"
    private let lock = NSLock()
    private var cachedCredentials: [String: String]?

    var credentials: [String: String] {
        lock.lock(); defer { lock.unlock() }
        if let cachedCredentials { return cachedCredentials }
        let saved = ProviderCredentialDefaults.shared.dictionary(forKey: credentialsKey)?
            .compactMapValues { $0 as? String } ?? [:]
        cachedCredentials = saved
        return saved
    }
    var isLoggedIn: Bool {
        let creds = credentials
        return !(creds["userid"] ?? "").isEmpty && !(creds["token"] ?? "").isEmpty
    }
    var userID: String { credentials["userid"] ?? "" }
    var nickname: String { credentials["nickname"] ?? "" }
    var avatarURL: String? { credentials["avatar"] }

    func restore(_ credentials: [String: String]) {
        lock.lock(); cachedCredentials = credentials; lock.unlock()
        ProviderCredentialDefaults.shared.set(credentials, forKey: credentialsKey)
        Task { await restoreSession() }
    }

    func logout() {
        lock.lock(); cachedCredentials = [:]; lock.unlock()
        ProviderCredentialDefaults.shared.removeObject(forKey: credentialsKey)
        Task { _ = try? await host?.call(capability: "auth@1", method: "logout") }
    }

    private func restoreSession() async {
        guard isLoggedIn else { return }
        _ = try? await host?.call(capability: "auth@1", method: "restoreSession",
                                  args: [credentials])
    }

    private func requireHost() throws -> PluginHost {
        guard let host else { throw PluginHost.PluginError.unavailable("bodian") }
        return host
    }

    // MARK: - Auth

    func qrCode() async throws -> (key: String, url: String) {
        let result = try await requireHost().callDict(capability: "auth@1", method: "createQr")
        guard let key = result["key"] as? String, let url = result["url"] as? String else {
            throw MusicProviderError.missingTrack
        }
        return (key, url)
    }

    enum QRPoll {
        case waiting, scanned, expired
        case confirmed([String: String], String)
    }

    func pollQR(key: String) async throws -> QRPoll {
        let result = try await requireHost().callDict(
            capability: "auth@1", method: "checkLogin", args: [key])
        switch result["status"] as? String {
        case "waiting": return .waiting
        case "scanned": return .scanned
        case "confirmed":
            let raw = result["credentials"] as? [String: Any] ?? [:]
            var credentials = raw.compactMapValues { $0 as? String }
            if credentials["nickname"] == nil, let nickname = result["nickname"] as? String {
                credentials["nickname"] = nickname
            }
            return .confirmed(credentials, result["nickname"] as? String ?? "波点音乐用户")
        default: return .expired
        }
    }

    func profile(credentials: [String: String]) async throws -> [String: Any] {
        try await requireHost().callDict(capability: "auth@1", method: "getProfile",
                                         args: [credentials])
    }

    func membershipName(credentials: [String: String]) async throws -> String {
        let result = try await requireHost().callDict(
            capability: "auth@1", method: "getMembership", args: [credentials])
        return result["name"] as? String ?? "会员状态未知"
    }

    // MARK: - Mapping

    static func song(_ item: [String: Any]) -> ProviderSong? {
        guard let idText = item["id"] as? String ?? (item["id"] as? NSNumber)?.stringValue,
              let id = Int(idText) else { return nil }
        let artists: String
        if let credits = item["artists"] as? [[String: Any]] {
            artists = credits.compactMap { $0["name"] as? String }.joined(separator: " / ")
        } else {
            artists = item["artists"] as? String ?? ""
        }
        let album: String
        if let albumDict = item["album"] as? [String: Any] {
            album = albumDict["name"] as? String ?? ""
        } else {
            album = item["album"] as? String ?? ""
        }
        let durationMS = (item["durationMs"] as? NSNumber)?.doubleValue ?? 0
        let data = item["data"] as? [String: Any] ?? [:]
        return ProviderSong(
            id: id,
            name: item["title"] as? String ?? "",
            artists: artists,
            album: album,
            coverURL: (item["coverUrl"] as? String).flatMap(URL.init(string:)),
            duration: durationMS / 1000,
            source: .bodian,
            bodianID: idText,
            bodianFreeSign: data["freeSign"] as? String,
            fee: (item["fee"] as? NSNumber)?.intValue ?? 0)
    }

    static func songs(_ items: [[String: Any]]) -> [ProviderSong] {
        items.compactMap(song)
    }

    static func playlist(_ item: [String: Any]) -> ProviderPlaylist? {
        guard let idText = item["id"] as? String ?? (item["id"] as? NSNumber)?.stringValue,
              let id = Int(idText) else { return nil }
        var playlist = ProviderPlaylist(
            id: id,
            name: item["title"] as? String ?? "",
            coverURL: (item["coverUrl"] as? String).flatMap(URL.init(string:)),
            trackCount: (item["trackCount"] as? NSNumber)?.intValue ?? 0,
            source: .bodian)
        playlist.ownerID = item["ownerId"] as? String
        playlist.isOwned = item["isOwned"] as? Bool
        playlist.isSubscribed = item["isSubscribed"] as? Bool
        playlist.bodianSource = ((item["data"] as? [String: Any])?["source"] as? NSNumber)?.intValue
        playlist.bodianLiked = item["isLiked"] as? Bool
        return playlist
    }

    private static func songItem(_ song: ProviderSong) -> [String: Any] {
        var data: [String: Any] = [:]
        if let freeSign = song.bodianFreeSign { data["freeSign"] = freeSign }
        return ["id": song.bodianID ?? String(song.id), "title": song.name,
                "artists": song.artists, "album": song.album, "data": data]
    }

    private static func playlistItem(_ playlist: ProviderPlaylist) -> [String: Any] {
        var item: [String: Any] = ["id": String(playlist.id), "title": playlist.name,
                                   "data": ["source": playlist.bodianSource ?? 4]]
        if let ownerID = playlist.ownerID { item["ownerId"] = ownerID }
        if let liked = playlist.bodianLiked { item["isLiked"] = liked }
        return item
    }

    // MARK: - Catalog / library

    func searchSongs(keyword: String, limit: Int, offset: Int) async throws -> [ProviderSong] {
        await restoreSession()
        let result = try await requireHost().callDict(
            capability: "search@1", method: "searchSongs", args: [keyword, limit, offset])
        return Self.songs(result["items"] as? [[String: Any]] ?? [])
    }

    func suggestions(keyword: String, limit: Int) async throws -> [String] {
        await restoreSession()
        let value = try await requireHost().call(
            capability: "search@1", method: "suggestions", args: [keyword])
        let words = (value as? [Any])?.compactMap { $0 as? String } ?? []
        return Array(words.prefix(limit))
    }

    func searchPlaylists(keyword: String, limit: Int, offset: Int) async throws -> [ProviderPlaylist] {
        await restoreSession()
        let result = try await requireHost().callDict(
            capability: "search@1", method: "searchPlaylists", args: [keyword, limit, offset])
        return (result["items"] as? [[String: Any]] ?? []).compactMap(Self.playlist)
    }

    func userPlaylists() async throws -> [ProviderPlaylist] {
        await restoreSession()
        let items = try await requireHost().callList(
            capability: "library@1", method: "getUserPlaylists", timeout: 60)
        return items.compactMap(Self.playlist)
    }

    func likedSongs() async throws -> [ProviderSong] {
        await restoreSession()
        let items = try await requireHost().callList(
            capability: "library@1", method: "getLikedSongs", timeout: 60)
        return Self.songs(items)
    }

    func playlistSongs(_ playlist: ProviderPlaylist) async throws -> [ProviderSong] {
        await restoreSession()
        let result = try await requireHost().callDict(
            capability: "catalog@1", method: "getPlaylistDetail",
            args: [Self.playlistItem(playlist)], timeout: 60)
        return Self.songs(result["songs"] as? [[String: Any]] ?? [])
    }

    func recommendedPlaylists(limit: Int) async throws -> [ProviderPlaylist] {
        await restoreSession()
        let items = try await requireHost().callList(
            capability: "recommendations@1", method: "getRecommendedCollections",
            args: [limit], timeout: 60)
        return items.compactMap(Self.playlist)
    }

    func recommendedSongs() async throws -> [ProviderSong] {
        await restoreSession()
        let items = try await requireHost().callList(
            capability: "recommendations@1", method: "getRecommendedSongs", timeout: 60)
        return Self.songs(items)
    }

    func recentSongs(limit: Int) async throws -> [ProviderSong] {
        await restoreSession()
        let items = try await requireHost().callList(
            capability: "library@1", method: "getRecentSongs", args: [limit], timeout: 60)
        return items.compactMap { ($0["song"] as? [String: Any]).flatMap(Self.song) }
    }

    func like(song: ProviderSong, liked: Bool) async throws {
        await restoreSession()
        _ = try await requireHost().call(capability: "mutations@1", method: "likeSong",
                                         args: [Self.songItem(song), liked])
    }

    // MARK: - Playback / lyrics

    /// Highest unencrypted tier first: bodian master/sky/jyeffect streams are
    /// QMC-encrypted (mflac) and the player cannot decode them, so cap at
    /// hires and let the plugin ladder step down.
    func songURL(song: ProviderSong) async throws -> (url: String, level: String)? {
        await restoreSession()
        let result = try await requireHost().callDict(
            capability: "playback.audio@1", method: "getAudioSource",
            args: [Self.songItem(song), "hires"], timeout: 60)
        guard let url = result["url"] as? String, !url.isEmpty,
              result["encryption"] == nil else { return nil }
        return (url, result["quality"] as? String ?? "hires")
    }

    func lyric(song: ProviderSong) async throws -> String {
        await restoreSession()
        let result = try await requireHost().callDict(
            capability: "lyrics@1", method: "getLyrics", args: [Self.songItem(song)])
        let main = result["main"] as? [String: Any] ?? [:]
        return main["text"] as? String ?? ""
    }
}
