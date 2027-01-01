import SwiftUI
import WebKit
import UIKit

@main
struct NCLRCommunity:App {
    @StateObject private var app=Store()
    @AppStorage("theme") var theme="system"
    @AppStorage("language") var lang="zh"
    @Environment(\.scenePhase) var scene
    var body:some Scene{
        WindowGroup{
            TabView(selection:$app.tab){
                NavigationStack{Discover()}.tabItem{Label(text("发现","Explore"),systemImage:"safari")}.tag(0)
                NavigationStack{Social()}.tabItem{Label(text("社区","Community"),systemImage:"bubble.left.and.bubble.right")}.tag(1)
                NavigationStack{Library()}.tabItem{Label(text("资料库","Library"),systemImage:"folder")}.badge(app.pending.count).tag(2)
                NavigationStack{Site()}.tabItem{Label(text("官网","Website"),systemImage:"book")}.tag(3)
                NavigationStack{Account()}.tabItem{Label(text("我的","Profile"),systemImage:"person.crop.circle")}.badge(app.unread).tag(4)
            }
            .id(lang).tint(green)
            .overlay(alignment:.bottom){if let msg=app.notice{Text(msg).font(.subheadline.bold()).padding().background(.regularMaterial,in:Capsule()).padding(.bottom,85).allowsHitTesting(false)}}
            .alert("NCLR",isPresented:Binding(get:{app.problem != nil},set:{if !$0{app.problem=nil}})){Button("好",role:.cancel){}}message:{Text(app.problem ?? "")}
            .sheet(item:$app.browser,onDismiss:{Task{await app.refresh();app.revision+=1}}){d in Browser(path:d.path)}
            .sheet(isPresented:$app.login){NavigationStack{AuthForm()}}
            .sheet(item:$app.share){s in Sharing(url:s.url)}
            .environmentObject(app)
            .environment(\.locale,Locale(identifier:lang=="zh" ? "zh-Hans":"en"))
            .preferredColorScheme(theme=="system" ? nil : theme=="dark" ? .dark:.light)
            .task{await app.refresh();app.caps=(try? await app.request("/capabilities")) ?? J()}
            .onChange(of:scene){_,s in if s == .active {Task{await app.refresh()};app.checkFiles()}}
        }
    }
}
struct Sharing:UIViewControllerRepresentable {
    var url:URL
    func makeUIViewController(context:Context)->UIActivityViewController{UIActivityViewController(activityItems:[url],applicationActivities:nil)}
    func updateUIViewController(_ controller:UIActivityViewController,context:Context){}
}

struct Browser:View{
    let path:String
    @StateObject private var holder=Portal()
    @Environment(\.dismiss) var dismiss
    var body:some View{
        NavigationStack{
            ZStack{
                PortalView(portal:holder,path:path)
                if let err=holder.error {ContentUnavailableView{Label("无法打开页面",systemImage:"wifi.slash")} description:{Text(err)} actions:{Button("重试"){holder.start(path)}}.background(.background)}
            }
            .navigationTitle(holder.host).navigationBarTitleDisplayMode(.inline)
            .toolbar{
                ToolbarItem(placement:.cancellationAction){Button("完成"){dismiss()}}
                ToolbarItemGroup(placement:.topBarTrailing){
                    Button{holder.web.goBack()}label:{Image(systemName:"chevron.backward")}.disabled(!holder.back)
                    Button{holder.web.reload()}label:{Image(systemName:"arrow.clockwise")}
                    Button{if let u=holder.web.url,u.scheme=="https"{UIApplication.shared.open(u)}}label:{Image(systemName:"safari")}
                }
            }
        }
        .alert(holder.dialog,isPresented:$holder.ask){Button("确认"){holder.reply?(true);holder.reply=nil};if holder.canCancel{Button("取消",role:.cancel){holder.reply?(false);holder.reply=nil}}}
        .onDisappear{holder.reply?(false);holder.reply=nil}
    }
}
@MainActor final class Portal:NSObject,ObservableObject,WKNavigationDelegate,WKUIDelegate{
    let web=WKWebView()
    @Published var error:String?
    @Published var host="nclauncher.top"
    @Published var back=false
    @Published var dialog=""
    @Published var ask=false
    @Published var canCancel=false
    var reply:((Bool)->Void)?
    func start(_ p:String){error=nil;if let u=URL(string:p){web.load(URLRequest(url:u))}}
    func webView(_ webView:WKWebView,didFinish navigation:WKNavigation!){host=web.url?.host ?? "NCLR";back=web.canGoBack;error=nil}
    func webView(_ webView:WKWebView,didFailProvisionalNavigation navigation:WKNavigation!,withError err:Error){
        if (err as NSError).code != NSURLErrorCancelled && (err as NSError).code != 102 {error=err.localizedDescription}
    }
    func webViewWebContentProcessDidTerminate(_ webView:WKWebView){webView.reload()}
    func webView(_ view:WKWebView,decidePolicyFor action:WKNavigationAction,decisionHandler:@escaping(WKNavigationActionPolicy)->Void){
        guard let u=action.request.url else{decisionHandler(.cancel);return}
        if action.targetFrame?.isMainFrame == false{decisionHandler(.allow);return}
        guard u.scheme=="https" else{decisionHandler(.cancel);return}
        let oauth=u.host=="github.com" && (u.path.hasPrefix("/login") || web.url?.host=="github.com")
        if (u.host != "nclauncher.top" && !oauth) || u.path.hasPrefix("/files/") || action.shouldPerformDownload {
            decisionHandler(.cancel);UIApplication.shared.open(u);return
        }
        if action.targetFrame == nil{decisionHandler(.cancel);web.load(action.request);return}
        decisionHandler(.allow)
    }
    func webView(_ w:WKWebView,runJavaScriptConfirmPanelWithMessage m:String,initiatedByFrame frame:WKFrameInfo,completionHandler:@escaping(Bool)->Void){dialog=m;reply=completionHandler;canCancel=true;ask=true}
    func webView(_ w:WKWebView,runJavaScriptAlertPanelWithMessage m:String,initiatedByFrame frame:WKFrameInfo,completionHandler:@escaping()->Void){dialog=m;reply={_ in completionHandler()};canCancel=false;ask=true}
}
struct PortalView:UIViewRepresentable{
    let portal:Portal,path:String
    func makeUIView(context:Context)->WKWebView{portal.web.navigationDelegate=portal;portal.web.uiDelegate=portal;portal.web.allowsBackForwardNavigationGestures=true;portal.start(path);return portal.web}
    func updateUIView(_ uiView:WKWebView,context:Context){}
}

