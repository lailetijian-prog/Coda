import SwiftUI
import UniformTypeIdentifiers

/// The detail page for a local playlist (an imported Apple Music playlist).
/// Its tracks can come from several platforms, so each row shows the platform
/// the song came from, and playback resolves each song through its own
/// platform — one playlist, no switching.
struct LocalPlaylistDetailView: View {
    let playlistID: UUID

    @StateObject private var store = LocalPlaylistStore.shared
    private let player = PlayerService.shared
    @StateObject private var filePicker = FilePicker()
    @State private var confirmDelete = false
    @State private var showsMerge = false
    @State private var importResult: LocalMusicImportResult?
    @Environment(\.dismiss) private var dismiss

    private var playlist: LocalPlaylist? { store.playlist(id: playlistID) }

    var body: some View {
        Group {
            if let playlist {
                ScenePreservingScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        header(playlist)
                        MusicTrackPanel(
                            tracks: playlist.tracks,
                            source: .none,
                            trailingText: { shortProviderName(for: $0) }
                        )
                    }
                    .padding(.horizontal, Theme.Spacing.component)
                }
                .navigationTitle(playlist.name)
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                #endif
                .toolbar {
                    ToolbarItem {
                        Button(role: .destructive) { confirmDelete = true } label: {
                            Label("删除歌单", systemImage: "trash")
                        }
                    }
                }
                .confirmationDialog("删除这个本地歌单？", isPresented: $confirmDelete) {
                    Button("删除", role: .destructive) {
                        store.delete(id: playlist.id)
                        dismiss()
                    }
                    Button("取消", role: .cancel) {}
                } message: {
                    Text("只删 App 里的这份本地歌单，各平台上的歌单不受影响。")
                }
                .sheet(isPresented: $showsMerge) {
                    LocalPlaylistMergeSheet(playlist: playlist)
                }
                .alert("添加本地音乐",
                       isPresented: Binding(get: { importResult != nil }, set: { if !$0 { importResult = nil } }),
                       presenting: importResult) { _ in
                    Button("好", role: .cancel) {}
                } message: { result in
                    Text(result.message)
                }
                .filePickerHost(filePicker)
            } else {
                Text("这个本地歌单已经删掉了")
                    .foregroundStyle(.secondary)
                    .navigationTitle("本地歌单")
            }
        }
    }

    private func header(_ playlist: LocalPlaylist) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("\(playlist.tracks.count) 首 · 本地歌单")
                .font(Theme.Typography.secondary)
                .foregroundStyle(.secondary)
            if !playlist.tracks.isEmpty {
                Text(providerBreakdown(for: playlist))
                    .font(Theme.Typography.secondary)
                    .foregroundStyle(.secondary)
            }
            HStack(spacing: Theme.Spacing.control) {
                Button {
                    player.play(tracks: playlist.tracks, source: .none)
                } label: {
                    Label("全部播放", systemImage: "play.fill")
                }
                .buttonStyle(.borderedProminent)
                .disabled(playlist.tracks.isEmpty)
                Button {
                    addLocalMusic()
                } label: {
                    Label("添加本地音乐", systemImage: "folder.badge.plus")
                }
                .buttonStyle(.bordered)
                Button {
                    showsMerge = true
                } label: {
                    Label("合并到平台歌单", systemImage: "arrow.triangle.merge")
                }
                .buttonStyle(.bordered)
                .disabled(playlist.tracks.isEmpty)
            }
        }
        .padding(.top, 8)
    }

    /// Opens the Files picker for audio files. Each picked file is copied
    /// into the app's local music folder and appended to this playlist.
    private func addLocalMusic() {
        filePicker.present([.audio], asCopy: true, allowsMultipleSelection: true) { result in
            Task { @MainActor in await self.importPickedFiles(result) }
        }
    }

    /// Copies each picked file into the app's local music folder, reads its
    /// tags, and appends the new songs to this playlist (songs already in
    /// the playlist are skipped). One alert reports what happened.
    private func importPickedFiles(_ result: Result<[URL], Error>) async {
        guard let playlist else { return }
        switch result {
        case .failure:
            importResult = LocalMusicImportResult(added: 0, skipped: 0, failed: 1)
        case .success(let urls):
            guard !urls.isEmpty else { return }
            var tracks: [Track] = []
            var failed = 0
            for url in urls {
                do {
                    let storedName = try LocalMusicStore.storeCopy(of: url)
                    let metadata = await LocalMusicStore.metadata(
                        for: LocalMusicStore.directory.appendingPathComponent(storedName))
                    tracks.append(LocalMusicStore.makeTrack(storedName: storedName, metadata: metadata))
                } catch {
                    failed += 1
                }
            }
            let added = store.appendTracks(id: playlist.id, tracks: tracks)
            importResult = LocalMusicImportResult(added: added, skipped: tracks.count - added, failed: failed)
        }
    }

    /// "网易云 31 首 · QQ 180 首 · 酷狗 20 首 · 本地 5 首", only sources that supplied songs.
    private func providerBreakdown(for playlist: LocalPlaylist) -> String {
        var parts: [String] = []
        for provider in MusicProvider.allCases {
            guard let count = playlist.countsByProvider[provider], count > 0 else { continue }
            let shortName: String
            switch provider {
            case .netease: shortName = "网易云"
            case .qq: shortName = "QQ"
            case .kugou: shortName = "酷狗"
            case .qishui: shortName = "汽水"
            case .bodian: shortName = "波点"
            }
            parts.append("\(shortName) \(count) 首")
        }
        if playlist.localTrackCount > 0 {
            parts.append("本地 \(playlist.localTrackCount) 首")
        }
        return parts.joined(separator: " · ")
    }

    private func shortProviderName(for track: Track) -> String? {
        if track.isLocalMusic { return "本地" }
        switch track.platformSong?.source {
        case .netease: return "网易云"
        case .qq: return "QQ"
        case .kugou: return "酷狗"
        case .qishui: return "汽水"
        case .bodian: return "波点"
        case nil: return nil
        }
    }
}

/// What adding local files to a playlist produced, shown in one alert.
private struct LocalMusicImportResult {
    let added: Int
    let skipped: Int
    let failed: Int

    var message: String {
        var parts: [String] = []
        if added > 0 { parts.append("已加入 \(added) 首") }
        if skipped > 0 { parts.append("\(skipped) 首已在歌单里") }
        if failed > 0 { parts.append("\(failed) 首没加上") }
        if parts.isEmpty { parts.append("没有选到能加的歌") }
        return parts.joined(separator: "，") + "。"
    }
}
