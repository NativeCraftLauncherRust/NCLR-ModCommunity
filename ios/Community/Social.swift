import SwiftUI

struct Social: View {
  @EnvironmentObject var app: Store
  @State var mode = 0
  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 16) {
        Picker("社区", selection: $mode) {
          Text(text("动态", "Feed")).tag(0)
          Text(text("关注", "Following")).tag(1)
          Text(text("合集", "Collections")).tag(2)
          Text(text("推荐", "Featured")).tag(3)
        }.pickerStyle(.segmented)
        if mode == 2 {
          Collections()
        } else if mode == 3 {
          Loader("/collections?featured=1") { d in
            if !d.items.isEmpty {
              Text("精选合集").font(.title3.bold())
              Rows(d.items) { c in NavigationLink(c.str("name")) { CollectionDetail(id: c.id) } }
            }
          }
          Loader("/home") { d in
            ForEach(["featured", "official", "newest", "recent"], id: \.self) { key in
              if !d[key].array.isEmpty {
                Text(
                  ["featured": "精选", "official": "官方", "newest": "最新发布", "recent": "最近更新"][key]
                    ?? key
                ).font(.title3.bold())
                ModList(mods: d[key].array)
              }
            }
          }
        } else if mode == 1 && !app.signed {
          Button("登录后查看") { app.login = true }
        } else {
          Loader(mode == 1 ? "/feed?following=1" : "/feed") { d in
            if d.items.isEmpty { ContentUnavailableView("暂无动态", systemImage: "bubble.left") }
            Rows(d.items) { p in PostCard(p: p) }
          }.id(mode)
        }

      }.frame(maxWidth: 820).padding()
    }.background(surface)
      .navigationTitle(text("社区", "Community")).toolbar {
        ToolbarItemGroup(placement: .topBarTrailing) {
          NavigationLink {
            Announcements()
          } label: {
            Image(systemName: "megaphone")
          }
          if app.signed {
            NavigationLink {
              Compose()
            } label: {
              Image(systemName: "square.and.pencil")
            }
          } else {
            Button("登录") { app.login = true }
          }
        }
      }.refreshable {
        app.revision += 1
        await app.refresh()
      }
  }
}
struct Author: View {
  let p: J
  var body: some View {
    NavigationLink {
      Profile(username: p.str("username"))
    } label: {
      HStack {
        Artwork(hash: p.str("avatar"), size: 36)
        VStack(alignment: .leading) {
          Text(p.first("displayName", "username")).font(.subheadline.bold())
          Text(String(p.str("createdAt").prefix(10))).font(.caption).foregroundStyle(.secondary)
        }
      }
    }
  }
}
struct PostCard: View {
  var p: J
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Author(p: p)
        Spacer()
        Text(
          [
            "share": "分享", "release": "版本发布", "version": "版本更新", "announcement": "公告",
            "development": "开发动态", "admin": "站务",
          ][p.str("kind")] ?? p.str("kind")
        ).font(.caption).foregroundStyle(.secondary)
      }
      Text(p.str("body")).textSelection(.enabled)
      if !p.str("slug").isEmpty {
        NavigationLink {
          Project(slug: p.str("slug"))
        } label: {
          Label(p.str("projectName") + "  " + p.str("version"), systemImage: "shippingbox")
        }
      }
      HStack {
        Reaction(kind: "post", target: p.id, count: p["likes"].n)
        Spacer()
        NavigationLink {
          ScrollView { Conversation(path: "/feed/" + p.id + "/comments").padding() }
            .navigationTitle("评论")
        } label: {
          Label("评论", systemImage: "bubble.left")
        }
        Spacer()
        NavigationLink {
          Report(kind: "post", target: p.id)
        } label: {
          Image(systemName: "flag")
        }
      }.font(.subheadline)
    }.panel()
  }
}
struct Reaction: View {
  @EnvironmentObject var app: Store
  var kind: String, target: String, count: Int
  var body: some View {
    let on = app.interactions["reactions"].array.contains {
      $0.str("target") == target && $0.str("kind") == kind
    }
    Button {
      if app.require() { app.perform("/reactions/" + kind + "/" + target, "PUT", ["enabled": !on]) }
    } label: {
      Label("\(count)", systemImage: on ? "hand.thumbsup.fill" : "hand.thumbsup")
    }
  }
}
struct Compose: View {
  @EnvironmentObject var app: Store
  @Environment(\.dismiss) var dismiss
  @State var kind = "share"
  @State var message = ""
  @State var slug = ""
  var body: some View {
    Form {
      Picker("类型", selection: $kind) {
        Text("分享").tag("share")
        if app.creator {
          Text("开发动态").tag("development")
          Text("公告").tag("announcement")
        }
        if app.admin { Text("站务").tag("admin") }
      }
      TextField("关联项目标识", text: $slug).textInputAutocapitalization(.never)
      TextField("分享你的新发现…", text: $message, axis: .vertical).lineLimit(6...20)
      Button("发布动态") {
        var d = ["kind": kind, "body": message]
        if !slug.isEmpty { d["project"] = slug }
        app.perform("/feed", "POST", d, message: "已发布") { dismiss() }
      }.disabled(message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }.navigationTitle("发布动态")
  }
}
struct Conversation: View {
  @EnvironmentObject var app: Store
  var path: String
  @State var message = ""
  @State var mode = ""
  @State var target = ""
  @State var name = ""
  @State var removing = ""
  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      if !mode.isEmpty {
        HStack {
          Text((mode == "edit" ? "编辑 " : "回复 ") + name)
          Button("取消") { reset() }
        }
      }
      HStack(alignment: .bottom) {
        TextField("写下评论…", text: $message, axis: .vertical).lineLimit(1...8).textFieldStyle(
          .roundedBorder)
        Button(mode == "edit" ? "保存" : "发送") {
          guard app.require() else { return }
          var d = ["body": message]
          if mode == "reply" { d["parent"] = target }
          app.perform(
            mode == "edit" ? "/comments/" + target : path, mode == "edit" ? "PATCH" : "POST", d
          ) { reset() }
        }.disabled(message.isEmpty)
      }
      Loader(path) { d in
        if d.items.isEmpty {
          Text(d["disabled"].flag ? "评论已关闭" : "暂无评论").foregroundStyle(.secondary)
        }
        Rows(d.items) { x in
          VStack(alignment: .leading, spacing: 8) {
            Author(p: x)
            if x["parent"].exists {
              Text("回复 " + (d.items.first { $0.id == x.str("parent") }?.str("username") ?? "评论"))
                .font(.caption).foregroundStyle(.secondary)
            }
            Text(x.str("body")).textSelection(.enabled)
            HStack {
              Reaction(kind: "comment", target: x.id, count: x["likes"].n)
              Button("回复") {
                mode = "reply"
                name = x.str("username")
                target = x.id
                message = ""
              }
              Spacer()
              Menu("更多") {
                NavigationLink("举报") { Report(kind: "comment", target: x.id) }
                if app.user.str("username") == x.str("username") {
                  Button("编辑") {
                    mode = "edit"
                    target = x.id
                    message = x.str("body")
                    name = x.str("username")
                  }
                  Button("删除", role: .destructive) { removing = x.id }
                }
              }
            }.font(.subheadline)
            Divider()
          }
        }
      }
    }.confirmationDialog(
      "删除评论？", isPresented: Binding(get: { !removing.isEmpty }, set: { if !$0 { removing = "" } }),
      presenting: removing
    ) { id in Button("删除", role: .destructive) { app.perform("/comments/" + id, "DELETE") } }
  }
  func reset() {
    message = ""
    mode = ""
    target = ""
    name = ""
  }
}
struct Report: View {
  @EnvironmentObject var app: Store
  @Environment(\.dismiss) var dismiss
  var kind: String, target: String
  @State var reason = ""
  var body: some View {
    Form {
      TextField("说明举报原因，至少 4 个字", text: $reason, axis: .vertical).lineLimit(4...20)
      Button("提交举报") {
        if app.require() {
          app.perform(
            "/reports", "POST", ["kind": kind, "target": target, "reason": reason], message: "举报已提交"
          ) { dismiss() }
        }
      }.disabled(reason.count < 4)
    }.navigationTitle("举报")
  }
}
struct Feedback: View {
  @EnvironmentObject var app: Store
  var path: String
  @State var bodyText = ""
  @State var category = "bug"
  var body: some View {
    if !app.signed {
      Button("登录后反馈") { app.login = true }
    } else {
      Picker("分类", selection: $category) {
        Text("故障").tag("bug")
        Text("建议").tag("request")
        Text("兼容性").tag("compatibility")
        Text("其他").tag("other")
      }.pickerStyle(.segmented)
      TextField("模组版本、复现步骤和预期结果", text: $bodyText, axis: .vertical).lineLimit(3...10)
        .textFieldStyle(.roundedBorder)
      Button("提交反馈") {
        app.perform(path, "POST", ["category": category, "body": bodyText]) { bodyText = "" }
      }.disabled(bodyText.isEmpty)
      Loader(path) { d in
        Rows(d.items) { f in
          NavigationLink {
            FeedbackThread(item: f)
          } label: {
            VStack(alignment: .leading) {
              Text(f.str("body")).lineLimit(3)
              Text(f.str("status")).font(.caption)
            }
          }
        }
      }
    }
  }
}
struct FeedbackThread: View {
  @EnvironmentObject var app: Store
  let item: J
  @State var msg = ""
  @State var status = ""
  var body: some View {
    let path = "/feedback/" + item.id
    List {
      Text(item.str("body"))
      Loader(path) { d in
        Rows(d.items) { x in
          VStack(alignment: .leading) {
            Text(x.str("username")).font(.caption)
            Text(x.str("body"))
          }
        }
        if d["canManage"].flag {
          Picker("状态", selection: $status) {
            Text("保留").tag("")
            ForEach(["open", "in_progress", "resolved", "closed"], id: \.self) { Text($0).tag($0) }
          }
        }
      }
      TextField("回复", text: $msg, axis: .vertical)
      Button("提交") {
        app.perform(path, "POST", ["status": status, "body": msg].filter { !$0.value.isEmpty }) {
          msg = ""
          status = ""
        }
      }.disabled(msg.isEmpty && status.isEmpty)
    }.navigationTitle("反馈记录")
  }
}
struct Profile: View {
  @EnvironmentObject var app: Store
  let username: String
  var body: some View {
    let path = "/users/" + escape(username)
    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        Loader(path) { u in
          if !u.str("background").isEmpty {
            AsyncImage(url: URL(string: origin + "/media/" + u.str("background") + ".webp")) {
              img in
              img.resizable().scaledToFill()
            } placeholder: {
              surface
            }
            .frame(maxWidth: .infinity).frame(height: 146).clipShape(
              RoundedRectangle(cornerRadius: 20))
          }
          HStack {
            Artwork(hash: u.str("avatar"), size: 64)
            VStack(alignment: .leading) {
              Text(u.str("displayName")).font(.title2.bold())
              Text("@" + username).foregroundStyle(.secondary)
            }
          }
          if u["private"].flag {
            Text("该用户隐藏了个人资料")
          } else {
            Text(u.str("bio"))
            if username != app.user.str("username") {
              let on = app.interactions["following"].strs.contains(username)
              HStack {
                Button(on ? "取消关注" : "关注") {
                  if app.require() { app.perform(path + "/follow", "PUT", ["enabled": !on]) }
                }.buttonStyle(.borderedProminent)
                NavigationLink("举报") { Report(kind: "user", target: username) }
              }
            }
            HStack {
              ForEach(["following", "followers"], id: \.self) { k in
                NavigationLink((k == "following" ? "关注 " : "粉丝 ") + u.str(k)) {
                  People(path: path + "/" + k)
                }
              }
            }
            ModList(mods: u["projects"].array)
            Rows(u["collections"].array) { i in
              NavigationLink(i.str("name")) { CollectionDetail(id: i.id) }
            }
            Rows(u["activity"].array) { p in PostCard(p: p) }
          }
        }

      }.padding()
    }.navigationTitle(username).navigationBarTitleDisplayMode(.inline)
  }
}
struct People: View {
  var path: String
  var body: some View {
    List {
      Loader(path) { d in
        Rows(d.items) { u in
          NavigationLink(u.first("displayName", "username")) {
            Profile(username: u.str("username"))
          }
        }
      }
    }.navigationTitle("用户")
  }
}
struct Collections: View {
  @EnvironmentObject var app: Store
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      if app.signed { NavigationLink("新建合集") { CollectionEditor() } }
      Loader("/collections") { d in
        Rows(d.items) { c in
          NavigationLink {
            CollectionDetail(id: c.id)
          } label: {
            HStack {
              Artwork(hash: c.str("cover"))
              VStack(alignment: .leading) {
                Text(c.str("name")).font(.headline)
                Text(c.str("username")).font(.caption)
              }
            }.frame(maxWidth: .infinity, alignment: .leading).panel()
          }
        }
      }

    }
  }
}
struct CollectionEditor: View {
  @EnvironmentObject var app: Store
  @Environment(\.dismiss) var dismiss
  var item = J()
  @State var name = ""
  @State var desc = ""
  @State var visible = true
  @State var cover = ""
  var body: some View {
    Form {
      TextField("合集名称", text: $name)
      TextField("介绍", text: $desc, axis: .vertical)
      Toggle("公开", isOn: $visible)
      PictureUpload(title: "封面", hash: $cover)
      Button("保存") {
        var payload: [String: Any] = ["name": name, "description": desc, "public": visible]
        payload["cover"] = cover.isEmpty ? NSNull() as Any : cover
        app.perform(
          item.exists ? "/collections/" + item.id : "/collections", item.exists ? "PATCH" : "POST",
          payload
        ) { dismiss() }
      }.disabled(name.isEmpty)
    }.onAppear {
      name = item.str("name")
      desc = item.str("description")
      visible = !item.exists || item["public"].flag
      cover = item.str("cover")
    }.navigationTitle("编辑合集")
  }
}
struct CollectionDetail: View {
  @EnvironmentObject var app: Store
  @Environment(\.dismiss) var dismiss
  let id: String
  @State var slug = ""
  @State var deleting = false
  var body: some View {
    let path = "/collections/" + id
    ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        Loader(path) { c in
          let mine = app.signed && c.str("username") == app.user.str("username")
          Text(c.str("name")).font(.title.bold())
          Text(c.str("description"))
          if mine {
            NavigationLink("编辑合集") { CollectionEditor(item: c) }
            HStack {
              TextField("模组项目标识", text: $slug).textInputAutocapitalization(.never)
              Button("添加") {
                app.perform(path + "/projects/" + escape(slug), "PUT", ["enabled": true]) {
                  slug = ""
                }
              }.disabled(slug.isEmpty)
            }
            Button("删除合集", role: .destructive) { deleting = true }
          }
          Rows(c.items) { m in
            ModRow(m: m)
            if mine {
              Button("移出合集") {
                app.perform(path + "/projects/" + escape(m.str("slug")), "PUT", ["enabled": false])
              }
            }
          }
        }

      }.padding()
    }.confirmationDialog("确认删除合集？", isPresented: $deleting) {
      Button("删除", role: .destructive) { app.perform(path, "DELETE") { dismiss() } }
    }
  }
}
struct AddToCollection: View {
  @EnvironmentObject var app: Store
  let slug: String, project: String
  @Environment(\.dismiss) private var dismiss
  var body: some View {
    List {
      if app.signed {
        NavigationLink("新建合集") { CollectionEditor() }
        Loader("/me/library") { d in
          Rows(d["collections"].array) { row in
            Button(row.str("name")) {
              app.perform(
                "/collections/" + row.id + "/projects/" + escape(slug), "PUT", ["enabled": true],
                message: "已添加到合集"
              ) { dismiss() }
            }
          }
        }
      } else {
        Button("请先登录") { app.login = true }
      }
    }.navigationTitle("添加到合集")
  }
}
