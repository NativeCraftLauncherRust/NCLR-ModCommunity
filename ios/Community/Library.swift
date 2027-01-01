import CryptoKit

import Foundation

import SwiftUI

func verified(_ url: URL, hash: String, count: Int) async throws {
  try await Task.detached(priority: .utility) {
    let h = try FileHandle(forReadingFrom: url)
    defer { try? h.close() }
    var state = SHA256()
    var size = 0
    while let b = try h.read(upToCount: 262144), !b.isEmpty {
      state.update(data: b)
      size += b.count
    }
    guard size == count && state.finalize().map({ String(format: "%02x", $0) }).joined() == hash
    else { throw AppError("文件大小或 SHA-256 校验失败") }
  }.value
}
extension Store {
  func checkFiles() {
    files.removeAll {
      !FileManager.default.fileExists(atPath: docs.appendingPathComponent($0.str("filename")).path)
    }
    J(files.map(\.raw)).save(records)
  }
  func download(_ version: J, slug: String, name: String) {
    let file = version["file"]
    let sha = file.str("sha256")
    let path = file.str("url")
    let size = file["size"].n
    guard path.range(of: "^/files/[a-fA-F0-9-]{36}$", options: .regularExpression) != nil,
      let url = URL(string: origin + path),
      sha.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil, size > 0
    else {
      problem = "下载地址或校验信息无效"
      return
    }
    checkFiles()
    if files.contains(where: { $0.str("sha") == sha }) || tasks[sha] != nil {
      tab = 2
      return
    }
    let base = (slug + "-" + version.str("version")).replacingOccurrences(
      of: "[^a-zA-Z0-9_-]+", with: "-", options: .regularExpression)
    let filename = String(base.prefix(100)) + "-" + String(sha.prefix(8)) + ".hmod"
    let row = J(
      [
        "name": name.isEmpty ? slug : name, "sha": sha, "slug": slug,
        "version": version.str("version"), "filename": filename, "size": size,
      ] as [String: Any])
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    pending[sha] = row
    progress[sha] = 0
    show("下载已开始，请保持前台")
    tasks[sha] = Task { [self] in
      defer {
        try? FileManager.default.removeItem(at: tmp)
        pending[sha] = nil
        tasks[sha] = nil
        progress[sha] = nil
      }
      do {
        let delegate = ProgressSink(limit: Int64(size)) { [weak self] p in
          Task { @MainActor in if self?.pending[sha] != nil { self?.progress[sha] = p } }
        }
        let (local, response) = try await client.download(
          for: URLRequest(url: url), delegate: delegate)
        guard (response as? HTTPURLResponse)?.statusCode == 200, response.url?.host == rootURL.host
        else { throw AppError("该版本不可用，请刷新列表") }
        try FileManager.default.moveItem(at: local, to: tmp)
        try await verified(tmp, hash: sha, count: size)
        try Task.checkCancellation()
        try FileManager.default.moveItem(at: tmp, to: docs.appendingPathComponent(filename))
        files.insert(row, at: 0)
        checkFiles()
        show("已校验并保存至资料库")
      } catch { if !Task.isCancelled { problem = error.localizedDescription } }
    }
  }
  func export(_ r: J) {
    Task {
      do {
        let url = docs.appendingPathComponent(r.str("filename"))
        try await verified(url, hash: r.str("sha"), count: r["size"].n)
        share = ShareItem(url: url)
      } catch { problem = error.localizedDescription }
    }
  }
}
final class ProgressSink: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
  let limit: Int64, callback: (Double) -> Void
  var last = 0
  init(limit: Int64, callback: @escaping (Double) -> Void) {
    self.limit = limit
    self.callback = callback
  }
  func urlSession(
    _ session: URLSession, downloadTask: URLSessionDownloadTask,
    didFinishDownloadingTo location: URL
  ) {}
  func urlSession(
    _ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64
  ) {
    if totalBytesWritten > limit {
      downloadTask.cancel()
      return
    }
    let p = Int(100 * totalBytesWritten / max(1, limit))
    if p > last {
      last = p
      callback(Double(p) / 100)
    }
  }
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) { completionHandler(nil) }
}
struct Library: View {
  @EnvironmentObject var app: Store
  @State var segment = 0
  @State var updates = [J]()
  @State var deleting: J?
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        LibraryIntro()
        Picker("资料库", selection: $segment) {
          Text(text("下载", "Files")).tag(0)
          Text(text("本机收藏", "Local")).tag(1)
          Text(text("账号收藏", "Cloud")).tag(2)
        }.pickerStyle(.segmented)
        if segment == 0 {
          local
        } else if segment == 1 {
          if app.stars.isEmpty { ContentUnavailableView("尚未收藏", systemImage: "star") }
          ModList(mods: app.stars)
        } else if app.signed {
          Loader("/me/library") { d in
            NavigationLink("管理合集") { Collections() }
            Rows(d["collections"].array) { i in
              NavigationLink(i.str("name")) { CollectionDetail(id: i.id) }
            }
            ModList(mods: d.items)
          }
        } else {
          Button("登录后查看") { app.login = true }
        }
      }.padding()
    }.background(surface).navigationTitle(text("资料库", "Library")).onAppear { app.checkFiles() }
      .onChange(of: app.pending.count) { _, n in if n > 0 { segment = 0 } }
      .confirmationDialog(
        "仅删除本机下载的文件？",
        isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
        presenting: deleting
      ) { r in
        Button("删除", role: .destructive) {
          do {
            try FileManager.default.removeItem(at: docs.appendingPathComponent(r.str("filename")))
            app.checkFiles()
          } catch { app.problem = error.localizedDescription }
        }
      }
  }
  @ViewBuilder var local: some View {
    ForEach(app.pending.keys.sorted(), id: \.self) { k in
      HStack {
        VStack(alignment: .leading) {
          Text(app.pending[k]?.str("name") ?? "")
          ProgressView(value: app.progress[k] ?? 0)
        }
        Button("取消") { app.tasks[k]?.cancel() }
      }.panel()
    }
    if app.files.isEmpty && app.pending.isEmpty {
      ContentUnavailableView(
        "还没有下载", systemImage: "tray.and.arrow.down", description: Text("模组通过校验后会出现在这里。"))
      Button("浏览模组") { app.tab = 0 }.frame(maxWidth: .infinity)
    }
    if !app.files.isEmpty {
      Text("在启动器的模组页导入「文件 → 我的 iPhone / iPad → NCLR 社区」中的 .hmod，或用分享按钮另存。").font(.footnote)
        .foregroundStyle(.secondary)
      Button("检查已下载版本的更新与撤销状态") {
        Task {
          do {
            var result = [J]()
            for i in stride(from: 0, to: app.files.count, by: 100) {
              let chunk = app.files.dropFirst(i).prefix(100).map {
                ["project": $0.str("slug"), "version": $0.str("version")]
              }
              let res = try await app.request("/updates?platform=ios", "POST", ["installed": chunk])
              result += res.items
            }
            updates = result
            app.show("已检查 \(result.count) 个文件")
          } catch { app.problem = error.localizedDescription }
        }
      }
    }
    Rows(app.files) { r in
      let update =
        updates.first {
          $0.str("project") == r.str("slug") && $0.str("version") == r.str("version")
        } ?? J()
      VStack(alignment: .leading, spacing: 9) {
        NavigationLink(r.str("name")) { Project(slug: r.str("slug"), seed: r) }.font(.headline)
        Text(r.str("filename")).font(.caption).foregroundStyle(.secondary)
        if update["revoked"].flag { Text("该版本已撤销，请勿导入。").foregroundStyle(.red) }
        if update["available"].exists {
          Button("下载新版 " + update["available"].str("version")) {
            app.download(update["available"], slug: r.str("slug"), name: r.str("name"))
          }
        }
        HStack {
          Text(bytes(r["size"].n))
          Spacer()
          Button {
            app.export(r)
          } label: {
            Label("分享", systemImage: "square.and.arrow.up")
          }.disabled(update["revoked"].flag)
          Button("删除", role: .destructive) { deleting = r }
        }
      }.panel()
    }
  }
}
