import SwiftUI

func releaseList() async throws -> [J] {
  let (d, _) = try await URLSession.shared.data(from: URL(string: origin + "/changelog/")!)
  let html = String(decoding: d, as: UTF8.self) as NSString
  let re = try NSRegularExpression(
    pattern:
      #"<time [^>]*>(.*?)</time>.*?<h2[^>]*>(.*?)</h2><p>(.*?)</p>.*?<a href="(https://github.com/NativeCraftLauncherRust/NCLR/releases/[^"]+)""#,
    options: .dotMatchesLineSeparators)
  let matches = re.matches(in: html as String, range: NSRange(location: 0, length: html.length))
  guard !matches.isEmpty else { throw AppError("没有可用的更新记录") }
  return matches.map { r in
    J([
      "date": html.substring(with: r.range(at: 1)), "version": html.substring(with: r.range(at: 2)),
      "body": html.substring(with: r.range(at: 3)), "link": html.substring(with: r.range(at: 4)),
    ])
  }
}
struct NativeDownloads: View {
  @State var files = [J]()
  @State var failure = false
  @State var attempt = 0
  var body: some View {
    Section("启动器安装包") {
      if failure { Button("未能获取安装包校验信息，轻点重试") { attempt += 1 }.font(.footnote) }
      if let current = files.first {
        item(current)
        DisclosureGroup("历史版本") { Rows(Array(files.dropFirst())) { old in item(old) } }
      } else if !failure {
        ProgressView()
      }
    }.task(id: attempt) {
      failure = false
      do {
        let (data, _) = try await URLSession.shared.data(from: URL(string: origin + "/download/")!)
        let html = String(decoding: data, as: UTF8.self) as NSString
        let re = try NSRegularExpression(
          pattern:
            #"href="(https://github.com/NativeCraftLauncherRust/NCLR/releases/download/([^/"]+)/[^/"]+\.ipa)"(?:(?!\.ipa").)*?<code class="checksum[^"]*">(?:SHA-256: )?([a-f0-9]{64})</code>"#,
          options: .dotMatchesLineSeparators)
        let matches = re.matches(
          in: html as String, range: NSRange(location: 0, length: html.length))
        files = matches.map { m in
          J([
            "url": html.substring(with: m.range(at: 1)),
            "version": html.substring(with: m.range(at: 2)),
            "hash": html.substring(with: m.range(at: 3)),
          ])
        }
        failure = files.isEmpty
      } catch { failure = true }
    }
  }
  func item(_ x: J) -> some View { LauncherFile(item: x) }
}
struct Releases: View {
  @State var entries = read(resource("releases.json")).array
  @State var offline = false
  var body: some View {
    List {
      NativeDownloads()
      Section { NavigationLink("安装包校验说明") { Article(path: "/download/") } }
      NavigationLink("离线安装说明") { Article(path: "/docs/") }
      if offline { Text("无法刷新，正在显示离线记录").foregroundStyle(.secondary) }
      Rows(entries) { r in
        VStack(alignment: .leading, spacing: 10) {
          HStack {
            Text(r.str("version")).font(.title3.bold())
            Spacer()
            Text(r.str("date")).font(.caption)
          }
          Text(r.str("body").replacingOccurrences(of: "。；", with: "。\n")).font(.subheadline)
            .textSelection(.enabled)
          DestinationLink("完整发布记录", r.str("link"))
        }.padding(.vertical, 8)
      }
    }.navigationTitle("版本更新").task { await refresh() }.refreshable { await refresh() }
  }
  func refresh() async {
    do {
      entries = try await releaseList()
      offline = false
    } catch { offline = true }
  }
}
struct Site: View {
  @AppStorage("language") var language = "zh"
  @State var q = ""
  let pages = [
    ["/", "/technology/", "/download/", "/changelog/", "/blog/"],
    [
      "/docs/", "/docs/sdk/", "/docs/sdk/quickstart/", "/docs/sdk/compatibility/",
      "/docs/sdk/releases/", "/docs/community/publish/",
    ], ["/support/", "/feedback/", "/about/", "/contribute/", "/brand/", "/legal/"],
  ]
  var body: some View {
    List {
      if q.isEmpty {
        Section {
          NavigationLink {
            Article(path: "/docs/")
          } label: {
            WelcomeCard(
              icon: "book.fill", title: text("使用指南", "Guides"),
              subtitle: text("从安装启动器到发布首个模组。", "From installation to your first mod."))
          }.buttonStyle(.plain).listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
        }
      }
      Section {
        NavigationLink {
          Releases()
        } label: {
          LabelRow("arrow.down.circle", text("下载与更新", "Downloads & updates"))
        }
        NavigationLink {
          Notices()
        } label: {
          LabelRow("megaphone", text("启动器公告", "Launcher notices"))
        }
        NavigationLink {
          Supporters()
        } label: {
          LabelRow("heart", text("支持者排行榜", "Supporters"))
        }
        NavigationLink {
          IssueComposer()
        } label: {
          LabelRow("bubble.left", "问题反馈")
        }
        NavigationLink {
          DeveloperDocs()
        } label: {
          LabelRow("chevron.left.forwardslash.chevron.right", "社区开发文档")
        }
      }
      ForEach(pages.indices, id: \.self) { i in
        Section([text("项目", "Project"), text("文档", "Documentation"), text("关于", "About")][i]) {
          ForEach(pages[i], id: \.self) { p in
            let key = (language == "en" ? "/en" : "") + p
            let doc = bundled[key]
            if q.isEmpty || doc.pretty.localizedCaseInsensitiveContains(q) {
              NavigationLink(doc.str("title")) {
                if p == "/support/" {
                  Supporters()
                } else if p == "/feedback/" {
                  IssueComposer()
                } else if p == "/changelog/" {
                  Releases()
                } else {
                  Article(path: p)
                }
              }
            }
          }
        }
      }
      Section {
        DestinationLink("GitHub", repo)
        DestinationLink("Horizon", "https://playhorizon.dev/")
      }
    }.navigationTitle(text("官网与文档", "Website & guides")).searchable(text: $q, prompt: "搜索文档全文")
  }
}
struct Article: View {
  var path: String
  @AppStorage("language") var language = "zh"
  @EnvironmentObject var app: Store
  var key: String { (language == "en" ? "/en" : "") + path }
  var body: some View {
    let d = bundled[key]
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 14) {

        Text(text("随应用保存的离线版本", "Offline edition")).font(.caption).foregroundStyle(.secondary)
        if path == "/support/" { NavigationLink("支持者排行榜") { Supporters() } }
        if path == "/download/" || path == "/changelog/" { NavigationLink("下载最新版本") { Releases() } }
        Rows(d["blocks"].array) { b in
          let s = b.str("text")
          let kind = b.str("kind")
          let u = b.str("url")
          if kind == "link" {
            if [
              "/download/", "/changelog/", "/feedback/", "/support/", "/en/download/",
              "/en/changelog/", "/en/feedback/", "/en/support/",
            ].contains(u) {
              DestinationLink(s, u)
            } else if u.hasPrefix(repo + "/releases/download/") && u.hasSuffix(".ipa") {
              NavigationLink(s) { Releases() }
            } else if bundled[u].exists && u != key {
              NavigationLink(s) { Article(path: u.hasPrefix("/en/") ? String(u.dropFirst(3)) : u) }
            } else if u.hasPrefix("/media/") {
              Button(s) {
                Task {
                  do {
                    let (file, r) = try await URLSession.shared.download(
                      from: URL(string: origin + u)!)
                    guard (r as? HTTPURLResponse)?.statusCode == 200 else { throw AppError("下载失败") }
                    let dest = FileManager.default.temporaryDirectory.appendingPathComponent(
                      UUID().uuidString + ".png")
                    try FileManager.default.moveItem(at: file, to: dest)
                    app.share = ShareItem(url: dest)
                  } catch { app.problem = error.localizedDescription }
                }
              }
            } else {
              DestinationLink(s, u, "arrow.up.right")
            }
          } else if kind.hasPrefix("h") {
            Text(s).font(kind == "h1" ? .title.bold() : .title3.bold()).padding(.top, 6)
          } else if kind == "pre" {
            ScrollView(.horizontal) {
              Text(s).font(.footnote.monospaced()).textSelection(.enabled).padding()
            }.background(surface, in: RoundedRectangle(cornerRadius: 12))
          } else {
            Text((kind == "li" ? "• " : "") + s).textSelection(.enabled)
          }
        }
      }.padding().frame(maxWidth: 800, alignment: .leading)
    }
    .navigationTitle(d.str("title")).navigationBarTitleDisplayMode(.inline)
    .toolbar { ShareLink(item: URL(string: origin + key)!) }
  }
}
struct Supporters: View {
  @State var list = [J]()
  @State var more = true
  @State var error = ""
  @State var busy = false
  var body: some View {
    List {
      DestinationLink("前往爱发电", "https://afdian.com/a/nclauncher", "heart")
      Rows(list) { x in
        HStack {
          Text(x.str("rank")).foregroundStyle(.secondary)
          Text(x.str("name"))
        }
      }
      ErrorText(error)
      if more { Button(busy ? "载入中…" : "查看更多") { Task { await load() } }.disabled(busy) }

    }.navigationTitle("支持者").task { if list.isEmpty { await load() } }
  }
  func load() async {
    busy = true
    error = ""
    defer { busy = false }
    do {
      let (d, r) = try await URLSession.shared.data(
        from: URL(
          string:
            "https://support-api.nclr.cc.cd/api/v1/supporters?limit=20&offset=\(list.count)&schema=2"
        )!)
      guard (r as? HTTPURLResponse)?.statusCode == 200 else { throw AppError("加载失败") }
      let data = J.decode(d)
      list += data.items
      more = data["hasMore"].flag
    } catch { self.error = error.localizedDescription }
  }
}
struct Notices: View {
  var body: some View {
    List {
      Loader("/launcher/notices") { x in
        let items = x.items.isEmpty ? x["notices"].array : x.items
        if items.isEmpty { Text("暂无公告") }
        Rows(items) { n in
          VStack(alignment: .leading, spacing: 10) {
            Text(n.str("title")).font(.headline)
            Text(n.str("body"))
            if !n["action"].str("url").isEmpty {
              DestinationLink(n["action"].str("label"), n["action"].str("url"))
            }
            Rows(n["images"].array) { img in
              AsyncImage(url: URL(string: img.str("url"), relativeTo: rootURL)) { i in
                i.resizable().scaledToFit()
              } placeholder: {
                ProgressView()
              }
            }
          }
        }
      }
    }.navigationTitle("启动器公告")
  }
}
struct Announcements: View {
  var body: some View {
    List {
      Loader("/home") { d in
        Rows(d["announcements"].array) { x in
          VStack(alignment: .leading) {
            Text(x.str("title")).font(.headline)
            Text(x.str("body"))
          }
        }
      }
    }.navigationTitle("社区公告")
  }
}
