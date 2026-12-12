import Foundation

/// Where a gray track's replacement audio can come from: the pyncmd mirror of
/// NetEase, the LX Music parsing services, or one of the app's own platforms
/// other than the track's own.
enum AudioSourceID: String, CaseIterable, Hashable, Sendable {
    case coconut
    case dujia
    case fish
    case pyncmd
    case lxMusic = "lxmusic"
    case netease
    case qq
    case kugou
    case qishui
    case bodian

    init(platform: MusicProvider) {
        switch platform {
        case .netease: self = .netease
        case .qq: self = .qq
        case .kugou: self = .kugou
        case .qishui: self = .qishui
        case .bodian: self = .bodian
        }
    }

    var platform: MusicProvider? {
        switch self {
        case .coconut, .dujia, .fish, .pyncmd, .lxMusic: return nil
        case .netease: return .netease
        case .qq: return .qq
        case .kugou: return .kugou
        case .qishui: return .qishui
        case .bodian: return .bodian
        }
    }

    var displayName: String {
        switch self {
        case .coconut: return "椰子音源"
        case .dujia: return "独家音源"
        case .fish: return "fish音源"
        case .pyncmd: return "pyncmd"
        case .lxMusic: return "洛雪音源"
        default: return platform?.name ?? rawValue
        }
    }

    /// Mirrors and parsing services: no account, tried before the platforms.
    var isMirror: Bool { platform == nil }
}

/// A playable stream and the tier it actually serves, when known.
struct UnblockStream: Sendable, Equatable {
    let url: URL
    let quality: AudioQuality?
    /// Bits per second, when the source reports it.
    var bitrate: Int? = nil
    /// The unified quality title, with the reported or estimated bitrate.
    var title: String? = nil
}

struct ResolvedAudioSource: Sendable {
    let id: AudioSourceID
    let url: URL
    let quality: AudioQuality?
    /// Bits per second, when the source reports it.
    let bitrate: Int?
    /// The unified quality title, with the reported or estimated bitrate.
    let title: String?

    var displayName: String { id.displayName }
}

/// The platform-neutral description of the song being looked for.
struct UnblockQuery: Sendable, Hashable {
    let origin: MusicProvider
    let title: String
    let artists: [String]
    let album: String
    let durationMS: Int
    /// The NetEase song ID when the track itself comes from NetEase.
    let neteaseID: Int?
    /// QQ songmid / media_mid when the track itself comes from QQ.
    let qqMid: String?
    let qqMediaMid: String?
    /// KuGou file hash / album audio ID when the track itself comes from KuGou.
    let kugouHash: String?
    let kugouAlbumAudioID: String?

    init(track: Track) {
        let platform = track.platformSong.map { MusicProvider(rawValue: $0.source.rawValue) ?? .netease } ?? .netease
        origin = platform
        title = track.name
        artists = track.artists.map(\.name).filter { !$0.isEmpty }
        album = track.album.name
        durationMS = track.durationMS
        neteaseID = platform == .netease && track.id > 0 ? track.id : nil
        qqMid = track.platformSong?.qqMid
        qqMediaMid = track.platformSong?.qqMediaMid
        kugouHash = track.platformSong?.kugouHash
        kugouAlbumAudioID = track.platformSong?.kugouAlbumAudioId
    }

    init(origin: MusicProvider, title: String, artists: [String], album: String, durationMS: Int, neteaseID: Int? = nil,
         qqMid: String? = nil, qqMediaMid: String? = nil, kugouHash: String? = nil, kugouAlbumAudioID: String? = nil) {
        self.origin = origin
        self.title = title
        self.artists = artists
        self.album = album
        self.durationMS = durationMS
        self.neteaseID = neteaseID
        self.qqMid = qqMid
        self.qqMediaMid = qqMediaMid
        self.kugouHash = kugouHash
        self.kugouAlbumAudioID = kugouAlbumAudioID
    }

    var keyword: String {
        "\(title) \(artists.first ?? "")".trimmingCharacters(in: .whitespaces)
    }
}

/// One search hit on another platform, reduced to what matching needs.
struct UnblockCandidate<Payload> {
    let title: String
    let artist: String
    let album: String
    let durationMS: Int
    let payload: Payload
}

protocol UnblockSource: Sendable {
    var id: AudioSourceID { get }
    /// Whether the source can be tried at all right now (e.g. has an account).
    func isAvailable() async -> Bool
    /// Whether a signed-in account backs this source; signed-in sources go first.
    func isSignedIn() async -> Bool
    /// A full-length stream of the same recording, or nil when there is none.
    func resolve(_ query: UnblockQuery, quality: AudioQuality) async throws -> UnblockStream?
    /// Every tier this source serves for the recording, titled like the platform menus.
    func qualityOptions(_ query: UnblockQuery) async throws -> [AudioQualityOption]
}

enum AudioSourceProviderError: LocalizedError {
    case invalidResponse
    case invalidURL
    case missingBitrate
    case missingStreamURL

    var errorDescription: String? {
        switch self {
        case .invalidResponse: return "Invalid audio-source response"
        case .invalidURL: return "Invalid audio-source URL"
        case .missingBitrate: return "Audio-source response has no bitrate"
        case .missingStreamURL: return "Audio-source response has no stream URL"
        }
    }
}
