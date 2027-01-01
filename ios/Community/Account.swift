import SwiftUI
import PhotosUI
import WebKit

struct PictureUpload:View {
    @EnvironmentObject var app:Store
    let title:String
    @Binding var hash:String
    var path="/media"
    @State var photo:PhotosPickerItem?
    @State var busy=false
    @State var error=""
    var body:some View{
        VStack(alignment:.leading){
            HStack{
                if !hash.isEmpty{Artwork(hash:hash,size:48,authenticated:true)}
                PhotosPicker(selection:$photo,matching:.images){Label(title,systemImage:"photo")}.disabled(busy).buttonStyle(.borderless)
                if busy{ProgressView()}
                if !hash.isEmpty{Spacer();Button("移除"){hash="";photo=nil}.buttonStyle(.borderless)}
            }
            ErrorText(error)
        }.onChange(of:photo){_,value in
            guard let value else{return}
            Task{busy=true;error="";defer{busy=false}
                do{
                    guard let raw=try await value.loadTransferable(type:Data.self),let img=UIImage(data:raw) else{throw AppError("无法读取图片")}
                    let side:CGFloat=path.hasSuffix("avatar") ? 512:1600
                    let factor=min(1,side/max(1,max(img.size.width,img.size.height)))
                    let sz=CGSize(width:img.size.width*factor,height:img.size.height*factor)
                    let fmt=UIGraphicsImageRendererFormat();fmt.scale=1
                    let rendered=UIGraphicsImageRenderer(size:sz,format:fmt).image{_ in img.draw(in:CGRect(origin:.zero,size:sz))}
                    var jpeg=Data()
                    for q in [0.84,0.70,0.54,0.40,0.25]{
                        jpeg=rendered.jpegData(compressionQuality:CGFloat(q)) ?? Data()
                        if jpeg.count <= (path.hasSuffix("avatar") ? 150*1024:5*1024*1024){break}
                    }
                    guard !jpeg.isEmpty else{throw AppError("图片压缩失败")}
                    let file=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString+".jpg")
                    try jpeg.write(to:file);defer{try? FileManager.default.removeItem(at:file)}
                    let res=try await app.request(path,"POST",upload:file,headers:["Content-Type":"image/jpeg","Content-Length":String(jpeg.count)])
                    hash=res.str("hash")
                }catch{self.error=error.localizedDescription}
            }
        }
    }
}
struct Account:View {
    @EnvironmentObject var app:Store
    @AppStorage("theme") var theme="system"
    @AppStorage("language") var lang="zh"
    @State var quit=false
    var body:some View{
        List{
            if app.signed{
                Section{
                    NavigationLink{Profile(username:app.user.str("username"))}label:{HStack{Artwork(hash:app.user.str("avatar"));VStack(alignment:.leading){Text(app.user.first("displayName","username")).font(.headline);Text("@"+app.user.str("username")).foregroundStyle(.secondary)}}}
                    if !app.user["emailVerified"].flag{NavigationLink("验证邮箱以使用社区功能"){Security()}}
                    NavigationLink{Notifications()}label:{LabelRow("bell","通知 · \(app.unread)")}
                    NavigationLink{People(path:"/me/following")}label:{LabelRow("person.2","我的关注")}
                    NavigationLink{EditProfile()}label:{LabelRow("person.crop.circle","编辑资料与偏好")}
                    NavigationLink{Security()}label:{LabelRow("lock","账号与安全")}
                }
                Section("创作与管理"){
                    NavigationLink{Developer()}label:{LabelRow("hammer","开发者中心")}
                    if app.creator{NavigationLink{Workspace()}label:{LabelRow("shippingbox","创作者工作台")}}
                    if app.moderator{NavigationLink{Admin()}label:{LabelRow("checkmark.shield","管理后台")}}
                }
            }else{
                Section{
                    Button{app.login=true}label:{LabelRow("person.crop.circle","登录或注册 NCLR")}
                    WebLink("官网登录与账号恢复","/mods/login")
                }
            }
            Section{
                Picker("外观",selection:$theme){Text("跟随系统").tag("system");Text("浅色").tag("light");Text("深色").tag("dark")}
                Picker("文档与导航语言",selection:$lang){Text("简体中文").tag("zh");Text("English").tag("en")}
                WebLink("社区首页","/mods/","globe")
                WebLink("问题反馈","/feedback/","bubble.left")
                WebLink("使用条款","/mods/terms");WebLink("隐私政策","/mods/privacy");WebLink("社区准则","/mods/guidelines")
            }
            if app.signed{Button("退出登录",role:.destructive){quit=true}}
            Text("NCLR 社区 2.0.0").font(.caption).foregroundStyle(.secondary)
        }.navigationTitle(text("我的","Profile")).refreshable{await app.refresh()}
        .confirmationDialog("退出当前账号？",isPresented:$quit){Button("退出登录",role:.destructive){app.perform("/api/auth/logout",message:"已退出")}}
    }
}
struct AuthForm:View{
    @EnvironmentObject var app:Store
    @Environment(\.dismiss) var dismiss
    @State var mode=0
    @State var name=""
    @State var password=""
    @State var email=""
    @State var code=""
    @State var error=""
    @State var busy=false
    @State var codes=[String]()
    @State var success=""
    @State var browser:Destination?
    var body:some View{
        Form{
            if !codes.isEmpty{
                Section("请立即妥善保存恢复码，关闭后不再显示"){Text(codes.joined(separator:"\n")).font(.body.monospaced()).textSelection(.enabled);Button("已保存，继续验证邮箱"){dismiss()}}
            }else{
                Picker("方式",selection:$mode){Text("登录").tag(0);Text("注册").tag(1);Text("找回").tag(2)}.pickerStyle(.segmented)
                if mode==1 && app.caps["turnstile"].exists{Text("注册需要网站验证，请使用下方官网入口。")}
                else{
                    TextField("用户名",text:$name).textContentType(.username).textInputAutocapitalization(.never).autocorrectionDisabled()
                    if mode==1{TextField("邮箱",text:$email).keyboardType(.emailAddress).textContentType(.emailAddress).textInputAutocapitalization(.never)}
                    if mode==2{TextField("恢复码",text:$code).textInputAutocapitalization(.never).autocorrectionDisabled()}
                    SecureField(mode==0 ? "密码":"新密码，至少 8 位",text:$password).textContentType(mode==0 ? .password:.newPassword)
                    ErrorText(error);if !success.isEmpty{Text(success)}
                    Button(busy ? "提交中…":["登录","注册","重置密码"][mode]){Task{await submit()}}.disabled(busy || name.isEmpty || password.isEmpty || (mode==1 && email.isEmpty))
                }
                Button("通过官网继续"){browser=Destination(path:origin+"/mods/"+["login","register","recover"][mode])}
            }
        }.navigationTitle("NCLR 账号").interactiveDismissDisabled(!codes.isEmpty || busy)
        .toolbar{if codes.isEmpty{ToolbarItem(placement:.cancellationAction){Button("取消"){dismiss()}}}}
        .sheet(item:$browser,onDismiss:{Task{await app.refresh();if app.signed{dismiss()}}}){d in Browser(path:d.path)}
    }
    func submit() async{
        let action=mode;busy=true;error="";success="";defer{busy=false}
        do{
            var payload=["username":name,"password":password]
            if action==1{payload["email"]=email}
            if action==2{payload["code"]=code}
            let res=try await app.request("/api/auth/"+["login","register","recover"][action],"POST",payload)
            password="";code=""
            if action==2{success="密码已更新，请重新登录";mode=0;return}
            codes=res["recoveryCodes"].strs
            await app.refresh()
            if codes.isEmpty{if app.signed{dismiss()}else{error="无法确认登录状态，请检查网络后重试。"}}
        }catch{self.error=error.localizedDescription}
    }
}
struct EditProfile:View{
    @EnvironmentObject var app:Store
    @Environment(\.dismiss) var dismiss
    @State var name=""
    @State var bio=""
    @State var avatar=""
    @State var cover=""
    @State var hidden=false
    @State var prefs=[String:Bool]()
    let options=["review_result":"审核结果","published":"发布成功","version_update":"版本更新","comment_reply":"评论回复","new_follower":"新关注者","feedback_result":"反馈结果","feedback_received":"新反馈","version_revoked":"版本撤销"]
    var body:some View{
        Form{
            Section("个人资料"){
                TextField("昵称",text:$name);TextField("简介",text:$bio,axis:.vertical)
                PictureUpload(title:"头像",hash:$avatar,path:"/media/avatar")
                ForEach(["pendingAvatar","pendingBackground"],id:\.self){k in
                    if !app.user.str(k).isEmpty{HStack{Artwork(hash:app.user.str(k));Text(k=="pendingAvatar" ? "头像审核中":"背景审核中")}}
                }
                PictureUpload(title:"背景",hash:$cover)
                Toggle("隐藏主页资料与活动",isOn:$hidden)
            }
            Section("通知偏好"){ForEach(options.keys.sorted(),id:\.self){key in Toggle(options[key]!,isOn:Binding(get:{prefs[key] ?? true},set:{prefs[key]=$0}))}}
            Button("保存"){
                var d:[String:Any]=["displayName":name,"bio":bio,"private":hidden,"preferences":prefs]
                if avatar != app.user.str("avatar"){d["avatar"]=avatar.isEmpty ? NSNull() as Any:avatar}
                if cover != app.user.str("background"){d["background"]=cover.isEmpty ? NSNull() as Any:cover}
                app.perform("/api/auth/profile","PATCH",d){dismiss()}
            }.disabled(name.isEmpty)
            WebLink("官网账号设置","/mods/settings")
        }.navigationTitle("编辑资料").onAppear{
            let u=app.user;name=u.str("displayName");bio=u.str("bio");hidden=u["private"].flag;avatar=u.str("avatar");cover=u.str("background");prefs=u["preferences"].dict as? [String:Bool] ?? [:]
        }
    }
}
struct Security:View{
    @EnvironmentObject var app:Store
    @State var email=""
    @State var code=""
    @State var password=""
    @State var current=""
    @State var codes=[String]()
    @State var error=""
    @State var close=""
    @Environment(\.dismiss) var dismiss
    var body:some View{
        Form{
            Section(app.user["emailVerified"].flag ? "邮箱已验证":"邮箱验证"){
                TextField("邮箱",text:$email).textInputAutocapitalization(.never).keyboardType(.emailAddress)
                Button("发送验证码"){app.perform("/api/auth/email","POST",["email":email],message:"请查收邮箱")}
                TextField("六位验证码",text:$code).keyboardType(.numberPad)
                Button("验证邮箱"){app.perform("/api/auth/email/verify","POST",["code":code]){code=""}}
            }
            Section("密码与恢复码"){
                SecureField("当前密码",text:$current);SecureField("新密码",text:$password)
                Button("修改密码"){app.perform("/api/auth/password","PATCH",["current":current,"password":password]){current="";password=""}}.disabled(password.count<8)
                Button("重新生成恢复码"){close="recovery"}.disabled(current.isEmpty)
                if !codes.isEmpty{Text(codes.joined(separator:"\n")).font(.body.monospaced()).textSelection(.enabled)}
                ErrorText(error)
            }
            Section("登录设备"){
                Loader("/api/auth/sessions"){d in Rows(d.items){s in
                    HStack{Text(s.str("label"));Spacer();if s.id==app.session.str("sessionId"){Text("当前设备")}else{Button("退出"){app.perform("/api/auth/sessions/"+s.id,"DELETE")}}}
                }}
                Button("退出其他设备"){close="others"}
            }
            WebLink("绑定与管理第三方登录","/mods/settings")
            Section("账号管理"){Button("停用账号",role:.destructive){close="disable"};Button("申请删除账号",role:.destructive){close="request-deletion"}}
        }.onAppear{email=app.user.str("email")}.navigationTitle("账号与安全")
        .confirmationDialog("确认执行此操作？",isPresented:Binding(get:{!close.isEmpty},set:{if !$0{close=""}}),titleVisibility:.visible,presenting:close){op in
            Button(["recovery":"重新生成并使旧恢复码失效","others":"退出其他设备","disable":"确认停用账号","request-deletion":"提交删除申请"][op] ?? "确认",role:.destructive){
                if op=="others"{app.perform("/api/auth/sessions","DELETE")}
                else if op=="recovery"{Task{do{codes=try await app.request("/api/auth/recovery-codes","POST",["password":current])["recoveryCodes"].strs;current=""}catch{self.error=error.localizedDescription}}}
                else{app.perform("/api/auth/close-account","POST",["action":op,"confirm":true]){dismiss()}}
            }
        }
    }
}
struct Notifications:View{
    @EnvironmentObject var app:Store
    var body:some View{
        List{
            Button("全部标为已读"){app.perform("/notifications/read","POST",["all":true])}
            Loader("/notifications"){d in
                if d.items.isEmpty{Text("暂无通知")}
                Rows(d.items){n in
                    let x=n["data"]
                    VStack(alignment:.leading,spacing:6){
                        Text(n.str("kind")+" · "+String(n.str("createdAt").prefix(10))).font(.caption)
                        Text(["username","project","version","message","note","reason","status"].map{x.str($0)}.filter{!$0.isEmpty}.joined(separator:" · "))
                        if !x.str("project").isEmpty{NavigationLink("查看项目"){Project(slug:x.str("project"))}}
                        if !n["readAt"].exists{Button("标为已读"){app.perform("/notifications/read","POST",["id":n.id])}.buttonStyle(.borderless)}
                    }
                }
            }
        }.navigationTitle("通知")
    }
}

