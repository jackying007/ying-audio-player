# 项目指引

## 项目与入口

Bun workspace + Turborepo，包含 Tauri 桌面/Android/iOS 播放器和 Cloudflare 音乐服务。本地播放独立可用；网络功能提供文件夹同步、增量上传和播放。功能与启动说明统一维护在本文件。

- `apps/app`：Tauri 2、React 19、React Compiler、TypeScript、Vite、TanStack Router、Zustand、Tailwind CSS 4、shadcn/Radix。
- 本地索引：`apps/app/src-tauri/src/local_audio.rs`；IPC：`src/lib/local-audio.ts`；文件夹与扫描：`src/store/app-store.ts`、`local-audio-store.ts`。
- 播放：`src/store/audio-store.ts`、`src/store/native-playback.ts`、`src-tauri/src/native_playback`、`src/layout/audio-player`；共用歌曲列表：`src/routes/-shared/audio-list.tsx`。
- 网络：`src/lib/network-audio.ts`、`file-hash.ts`、`src/store/network-audio-store.ts`、`network-settings.ts`；网络资源加载与缓存：`src-tauri/src/native_playback/resources.rs`、`src-tauri/src/network_cache.rs`；页面：`src/routes/local`、`network`、`settings.tsx`。
- `apps/server`：Workers + Hono + Drizzle + D1 + 私有 R2。入口 `src/main.ts` 管理鉴权、CORS、中间件和定时任务；`src/business/index.ts` 定义接口，`metadata.ts` 校验元数据，`cleanup.ts` 清理文件。

## 组件放置约定

- App 开发和生产构建都在 `vite.config.ts` 中通过 `react({ compiler: true })` 启用 Oxc 版 React Compiler（`oxc-transform-react`）。优先直接写计算和回调，避免例行添加 `memo`、`useMemo`、`useCallback`。Effect 依赖尽量使用实际业务值，避免依赖编译器缓存的对象引用。
- 新增业务组件放在 `apps/app/src/routes` 下，与对应页面就近维护；页面专用组件放在对应路由的 `-` 前缀目录中，跨页面共用的业务组件放在 `src/routes/-shared`，避免被 TanStack Router 识别为路由。
- `apps/app/src/components` 仅放与业务无关的通用组件和 UI 基础组件，不放业务组件；歌曲列表 `audio-list`、歌曲封面 `audio-cover` 等属于业务组件。
- 业务界面优先复用 `apps/app/src/components/ui` 中已有的 UI 组件及其样式变体，例如按钮使用 `Button`；已有组件能满足需求时，不直接使用原生 HTML 元素手写同类控件及交互样式。缺少通用能力时先扩展 UI 基础组件，再由业务组件组合使用。

## App 端 API 编写约定

- 服务端 HTTP 请求统一使用 `@jying/http`，业务调用从 `@/api` 导入。音乐服务接口集中在 `apps/app/src/api/business/network.ts`，统一导出 `networkApi`。Windows、macOS、Android 和 iOS 的原生播放是例外，Rust 下载音频、歌词和封面，校验服务端路径、鉴权和 hash，并拒绝重定向。歌曲列表和系统媒体面板共用封面缓存。
- GitHub 接口单独放在 `api/business/github.ts`，通过 `githubApi.latestRelease()` 检查更新。使用 `api/github-client.ts` 的独立请求实例，禁止附带音乐服务密钥。原生更新模块只从固定仓库下载本机匹配的安装包，限制 HTTPS 重定向，不向前端开放任意路径执行能力。
- 沿用现有工厂格式，业务文件默认导出接收 `HttpRequest` 的函数，返回接口方法对象。`api/index.ts` 通过动态导入加载工厂并分别注入音乐服务和 GitHub 的请求实例。请求与响应类型统一放在 `api/types.ts`。
- 接口方法按行为命名，如 `listFolders`、`createFolder`、`createUpload`、`commitUpload`。网络媒体下载集中在原生播放器的 HTTP 模块中。
- 业务方法使用相对 API 路径（如 `/folder/list`）；`http-client.ts` 统一从当前 App 设置读取服务端地址和密钥，拼接服务端地址及 `/api`，通过 `query.authToken` 传递原始密钥鉴权（不带 Bearer 前缀）。共享请求钩子将 URL 已有查询参数合并到 `query`，并以当前设置覆盖 `authToken`。
- JSON 请求体使用库的 `data`，查询参数使用 `query`，二进制上传使用 `body`。
- 服务端错误统一为文本；`afterError` 使用 `Response.text()` 读取错误消息，空内容使用带状态码的默认提示，构造保留 `status`、`statusText` 的 `HttpError`。业务按需检查 `HttpError.status`。
- `signal` 仅在调用方实际需要取消请求时添加并透传，如文件夹同步；`listFolders`、`listAudios` 保持无 `signal` 参数。连接级取消统一由 `http-client.ts` 维护，与调用方信号合并；地址或密钥变化时取消旧连接请求。
- Store 和组件负责业务编排、状态与缓存，接口路径、请求发送及响应解析集中在 API 层；新增或调整接口时同步更新调用处及相关网络测试，测试中的错误响应也使用文本。

## 安装与启动

根目录执行 `bun install`，使用 `package.json` 指定的 Bun 和 `bun.lock`。桌面开发需 Rust/Cargo。Windows 使用 MSVC C++ 构建工具及 WebView2，macOS 使用 Xcode 命令行工具。首次构建需要下载 Rust 依赖。

**终端一：服务端**（仅本地播放可省略）：

```powershell
cd apps/server
if (!(Test-Path .env)) { Copy-Item .env.example .env }
# 编辑 .env，设置自己的 API_TOKEN，保留已有配置。
bunx wrangler d1 migrations apply D1 --local
bun run dev
```

Wrangler 默认地址为 `http://localhost:8787`，以终端输出为准。本地 D1/R2 数据位于 `apps/server/.wrangler/state`；本地启动和迁移不操作线上资源。更新数据库结构后先应用迁移，再重启服务端。

**终端二：桌面应用**：

```powershell
cd apps/app
bun run dev:desktop
```

Tauri 自动启动 Vite 并打开窗口。Vite 固定使用 `http://localhost:1420`，端口占用会失败；不要再同时启动 app 的 `dev`。`TAURI_DEV_HOST` 可改变开发地址，HMR 使用 1421。根目录 `bun run dev` 只启动 Vite + Wrangler，不打开桌面窗口；仅查看前端可运行 `bun run --filter @ying/app dev`，文件选择、读取及完整播放验证使用 Tauri 窗口。

**使用流程**：在「App 设置」填写服务端根地址（不带 `/api`）和与 `API_TOKEN` 相同的密钥 → 导入本地 MP3 文件夹 → 点击列表「同步」 → 展开左侧「网络」，选择文件夹并双击歌曲。网络列表与本地共用布局，展示名称、封面、歌手、时长和大小。

本地和网络歌曲列表统一双击播放。iOS 和 Android 连续轻点同一首歌两次，桌面端双击歌曲。

### 应用更新

- 在 Windows、macOS、Android 和 iOS 的「App 设置 → 应用更新」点击「检查更新」。仅手动查询 [GitHub 最新正式版](https://github.com/jackying007/ying-audio-player/releases/latest)，无需配置音乐服务。启动或进入设置不请求 GitHub。v0.2.0 需要先手动安装支持该功能的版本。
- 发布使用 `v主版本.次版本.修订号` 标签，保持 Tauri 应用版本一致。沿用 [v0.2.0](https://github.com/jackying007/ying-audio-player/releases/tag/v0.2.0) 的文件名前缀 `ying-audio-player_<不含 v 的版本号>_`。Windows、Android 和 iOS 后缀分别为 `windows-x64-setup.exe`、`android-aarch64.apk`、`ios.ipa`。macOS 同时发布 `macos-<架构>.dmg` 和 `macos-<架构>.app.tar.gz`，Apple 芯片用 `aarch64`，Intel 用 `x64`。无需独立更新清单或 Tauri 更新签名。
- Windows、macOS 和 Android 可查看更新日志、下载进度、取消或重试。应用内下载上限为 512 MiB，按 GitHub 提供的文件大小及 SHA-256 校验，安装前再次核对。缺少匹配文件或校验信息、校验失败时禁止安装，可打开发布页查看。下载成功后由用户确认安装，打开安装程序不代表升级成功。
- Windows、macOS 和 Android 在启动时及下载前清理更新目录中超过 24 小时的临时安装包。启动清理只访问本地文件。
- Windows 安装版点击「安装并重启」后先核对 EXE 内部版本与发布版本，一致才启动 NSIS 并退出播放器。NSIS 最多等待旧进程 30 秒，退出后在原安装目录静默覆盖并启动新版，保留索引和网络缓存。超时或替换失败时保留旧 EXE，安装失败或无法启动新版时显示系统提示。直接双击安装包仍显示安装向导。
- macOS 首次安装使用 DMG。在线更新仅匹配本机架构的 `.app.tar.gz`，只有 DMG 时可前往发布页手动安装。下载后点击「安装并重启」，播放器复核 SHA-256，在当前应用所在目录解压并检查应用标识、版本、架构和已有签名。检查通过后原子交换应用包，停止播放并重启。目录不可写或文件系统不支持交换时保留旧版。系统拒绝启动新版时尝试恢复旧版，并弹窗告知恢复结果或备份位置。新版启动后崩溃不触发回退。
- macOS 与 iOS 一样，将 `local-audio.sqlite3` 和 `network-cache/` 放在同一应用数据目录下。macOS 使用 `~/Library/Application Support/ying.audio.player/`。不读取或迁移旧版 `.app` 内的数据或 `~/Library/Caches/` 下的旧网络缓存。原先将索引保存在 `.app` 内的用户需重新导入音乐文件夹，网络缓存按需重建，原始音乐文件不受影响。
- Android 安装前核对 APK 包名、发布版本和递增的 `versionCode`，签名兼容性由系统安装器检查。如系统要求，请允许播放器安装应用，返回后点击「继续安装」。取消系统安装后可在本次运行中复用 APK，每次重试都重新校验。点击「放弃安装」删除该安装包。
- iOS 仅查看更新说明并打开对应的 GitHub 发布页，由用户自行下载并签名安装 IPA。
- 入口为 `src/routes/-settings/update-settings.tsx`、`src/store/update-store.ts`、`src/lib/app-update.ts`、`src-tauri/src/app_update.rs` 和 Android 的 `plugins/android-files`。

### 原文、音标与纯音标切换

- 桌面和移动端播放本地或网络歌曲时，打开全屏歌词。两份歌词均有可用时间标签时，右上角显示「原文｜音标｜纯音标」。只有音标可用时显示「音标｜纯音标」，只有原文时直接显示原文，两份均不可用时显示「暂无歌词」。首次使用默认原文，在本机记住选择并兼容旧版偏好。自动切换到可用模式时不改变偏好。
- 原文取自 `歌.lrc`，按原样显示。音标取自 `歌.ps.lrc`，将紧跟字词的半角括号 `()` 内容居中显示在字词上方，内容不限，可逐层嵌套。例如 `大人(お(o)と(to)な(na))` 在「大人」上方显示「おとな」，每个假名上方显示对应的罗马音。
- 每层按连续未标注的文字分组，遇到空格、标点、已标注的字词或汉字、假名、韩文与其他文字相互切换时重新分组。全角括号、没有前置字词的括号、空括号和不配对的括号保留原样。超过 32 层嵌套时整行按原样显示。
- 「纯音标」复用 `歌.ps.lrc`，保留原文，在对应字词上方居中显示最后一层标注，省略中间层。相邻读音之间留空。例如 `大人(お(o)と(to)な(na))は(ha)` 在「大人」上方显示 `o to na`，在「は」上方显示 `ha`。`音(おん)` 在「音」上方显示 `おん`，不额外转写。未标注的中文翻译、英文、数字、空格和标点原样保留。
- 原文和音标各自按文件中的时间标签高亮和跳转，纯音标与音标共用时间标签。切换时重新居中当前行，保持播放进度与暂停状态。播放和同步不要求两份歌词内容一致。
- 升级后对已导入的文件夹手动刷新一次，以发现已有的音标文件。外部增删文件后同样需要刷新。若同时存在 `歌.mp3` 和 `歌.ps.mp3`，`歌.ps.lrc` 归后者作为原文。

### 桌面端日语与韩语罗马音标注

1. 在「App 设置 → 罗马音标注 → 标注工具」点击 Codex 或 DeepSeek Harness 标签页切换工具，默认使用 Codex。日语和韩语共用工具和模型，两个工具各自记住上次选择的模型，旧版已保存的型号仍在列表中时继续使用，否则使用对应工具的默认模型。切换工具或模型只影响下一次标注。无需配置音乐服务。未检测到工具或版本不兼容时，点击「官方安装指南」安装或更新，再点「重新检测」。修改 PATH 后可能需要重启播放器。
2. **Codex** 会搜索 PATH、Windows 和 macOS 的 Codex 桌面版及 macOS 的 `/Applications/ChatGPT.app`。已通过 ChatGPT 登录的用户可直接使用。点击「使用 ChatGPT 登录 Codex」由 `codex login` 打开浏览器并管理凭据，播放器通过 `codex login status` 复查。「标注模型」可选 Codex 默认模型或本机列表中的型号。列表优先取自本机模型缓存，缺失时使用 CLI 内置列表，选定的型号通过 `--model` 传给 CLI。
3. **DeepSeek Harness** 请安装[官方桌面版](https://github.com/deepseek-ai/deepseek-harness)并在其中登录 DeepSeek 账号。播放器搜索 PATH 和常见安装目录里的 `dsh`，Windows 还会检查开始菜单快捷方式。设置页仅检测版本和非交互模式兼容性，不调用模型。「已安装」不代表已登录。默认使用 `deepseek-flash`，可切换至 `deepseek-v4-pro`，实际可用性以账号为准。登录失效时回到 Harness 登录，模型不可用时更换型号。不会使用 API Key 或自动切换工具。标注使用低推理强度。Harness 在响应流连续 5 分钟无数据时中止请求，播放器对整个标注进程另设 15 分钟上限。超时不覆盖已有歌词。
4. 在 Windows、macOS 或 Linux 右键单首本地歌曲，选择「日语罗马音标注」或「韩语罗马音标注」。同一首歌一次只能运行一个标注任务。两种语言共用一份 `原名.ps.lrc`，已有文件时先确认覆盖。确认后从原始 `.lrc` 重新生成，成功后替换整份标注，包括其他语言和手工标注。播放器在独立临时目录运行 `codex exec` 或 `dsh --profile headless`，经标准输入把完整 UTF-8 LRC（含译文和元数据）交给所选工具发送给模型，使用对应账号额度。Harness 通过临时配置使用桌面登录，禁用工具和搜索，播放器不读取密钥。提示词位于 `apps/app/src-tauri/src/local_audio/annotation/` 下，日语使用 `japanese-prompt.txt`，韩语使用 `korean-prompt.txt`。
5. AI 直接返回整份歌词，日语汉字优先逐字标注，特殊词整词标注。韩语只标注韩文音节，根据上下文处理连音、鼻音化、紧音化等音变，逐音节添加小写罗马音，例如 `한(han)국(gu)어(geo)`。其他语言和数字保留原文。韩语为单层标注，在「音标」和「纯音标」中读音相同。模型仅根据文本推断读音，可能与歌手的唱法不同。
6. 前端检查时间标签、原文和标注结构后，在原目录另存为 `原名.ps.lrc`。保留原歌词，保存成功后更新本地索引和歌词显示。下次手动同步时上传标注。模型可能误判读音或语种。没有可标注的目标语言、输出截断、校验失败、文件变化或目标与另一首 MP3 的歌词冲突时停止，不自动重试。

在 `apps/app/src-tauri` 执行 `cargo test annotation::dsh` 测试模拟进程。安装 Harness 后可运行 `cargo test local_harness_without_credentials -- --ignored`，使用临时空凭据测试发现、登录提示和目录清理，不使用真实账号。

Windows、macOS 和 Linux 桌面应用中，右键单击本地歌曲行，选择「打开文件所在位置」，系统文件管理器会打开所在文件夹并尽量选中该 MP3。按 Esc 或点击菜单外部可关闭菜单。文件移动或删除后请刷新本地列表。

iOS 和 Android 在主界面单指右滑展开侧边栏、左滑关闭，松手后切换。窄屏可从抽屉内或遮罩上左滑关闭，宽屏展开或收起常驻侧边栏。全屏歌词暂停侧栏手势；输入、滑块、横向滚动区域和其他弹层优先处理各自的交互。

### Windows / macOS 原生播放

- Windows 使用 WinRT MediaPlayer 和系统媒体控件，macOS 使用 AVPlayer 和系统「正在播放」。系统面板与键盘媒体键共用 Rust 队列，支持播放、暂停、切歌和进度调整，并显示歌曲信息与封面。
- Windows 启动时在当前用户的开始菜单创建或更新「嘤嘤播放器」快捷方式，系统媒体控件用它解析应用名称和图标。开发版使用独立的「嘤嘤播放器 (Dev)」快捷方式。
- 最小化、切换应用或锁屏时继续播放。点击主窗口 `X` 会隐藏窗口并继续播放。Windows 使用系统托盘，macOS 隐藏 Dock 中的运行图标并使用菜单栏图标。左键点击托盘或菜单栏图标，或从右键菜单选择「显示主窗口」，可恢复窗口。macOS 恢复窗口时重新显示 Dock 图标。右键选择「退出」会停止播放、清理系统媒体信息与播放临时文件。托盘初始化失败时，点击 `X` 直接退出。
- 输出设备变化时暂停，重新连接后可手动继续。系统休眠期间由操作系统管理音频，唤醒后同步状态。
- 本地歌曲按索引 ID 读取原文件，播放不复制音乐目录。Linux 和浏览器预览不提供播放功能。
- Windows 上运行 `cargo check` 和 `cargo test`，系统媒体面板与媒体键使用 Release 安装版人工验证。macOS 上用同样的 Rust 命令检查 AVPlayer 适配，系统媒体控件另做人工验收。

### Android

- 安装 Android Studio 的 JDK、SDK Platform 37、Platform Tools 和 NDK，设置 `JAVA_HOME`、`ANDROID_HOME`、`NDK_HOME`，并安装 `aarch64-linux-android` Rust target。Windows 的 Tauri 打包需要启用系统开发者模式以创建符号链接。
- 工程已在 `apps/app/src-tauri/gen/android`，首次重新生成时在 `apps/app` 执行 `bun run tauri android init`；已有工程不要重复初始化，以免覆盖原生定制。`bun run dev:android` 启动开发，`bun run build:android` 构建 ARM64 APK；本地调试包使用 `bun run build:android --debug --ci`。最低 Android 7.0/API 24，系统 WebView 需保持更新。
- 交付安装包使用 Release（`build:android` 默认），Debug 包仅供开发调试。交付前检查 APK 实际大小与内容，避免交付含大量调试符号或增量打包残留的产物。
- 真机开发通过 USB 调试连接，执行 `adb reverse tcp:1420 tcp:1420`、`adb reverse tcp:1421 tcp:1421`；访问本机 Worker 时再执行 `adb reverse tcp:8787 tcp:8787`，App 内填写 `http://localhost:8787`。`dev:android` 固定使用 `127.0.0.1`，保持开发页面处于安全上下文，并匹配服务端 CORS；Vite 由 Tauri 启动，不另起一个前端开发服务。发布版继续支持用户填写 HTTP/HTTPS 根地址。
- Android 原生目录访问位于 `src-tauri/plugins/android-files`。通过系统目录选择器持久授权，只扫描所选目录直接子文件；Android 系统限制选择存储根目录、Download 根目录等位置时，应选择其下的音乐文件夹。取消选择不改索引；撤销授权后重新导入原文件夹恢复访问，授权失效的刷新保留旧索引。
- URI 是不透明标识；文件夹名和原始 `filename` 来自文档提供者。播放和同步都按歌曲 ID 查询索引，禁止解析 URI 拼接文件名。同步通过 `localAudio.readAudio/readLyrics` 读取，播放将临时文件交给原生播放器。读取结束或播放器释放文件后清理临时副本，不永久复制导入目录。
- Android 包名统一为 `ying.audio.player`。SQLite 与 `network-cache` 直接位于 `Android/data/ying.audio.player/`；原生层通过 `getExternalFilesDir(null)` 取得系统创建目录的父目录，不硬编码存储盘路径，不申请全盘权限。外部存储不可写时报错，不回退内部目录；卸载仍清除这些数据。更换包名视为新应用，旧包私有数据、设置及目录授权不自动迁移，需重新配置和导入。Windows 和 Linux 使用可执行文件同目录。
- 移动端原生播放直接读取和写入磁盘缓存。音频和缓存文件不经前端 IPC 传输。
- 使用 Media3 原生播放服务，支持切后台或锁屏后连续播放，以及通知栏、锁屏和耳机的播放控制。从最近任务划掉 App 时停止播放并清理通知。返回键先关闭弹层与侧栏，再收起全屏歌词，再返回历史页面，无历史时退出 App。
- 原生代码测试：完成一次 Tauri Android 构建生成依赖配置后，在 `src-tauri/gen/android` 执行 `./gradlew.bat :tauri-plugin-android-files:testDebugUnitTest`；这些 JVM 单元测试不启动 App 或模拟器。改动 Kotlin、Rust、IPC 后同步检查两端类型和 capabilities。

### iOS

- 支持 iOS 16.4 及以上的 iPhone、iPad。使用 macOS 完整 Xcode（含 iOS SDK 和模拟器）、XcodeGen、CocoaPods、libimobiledevice，并安装 `aarch64-apple-ios` 与 `aarch64-apple-ios-sim` Rust targets（Intel Mac 的模拟器使用 `x86_64-apple-ios`）。在 `apps/app` 运行 `bun run tauri ios init` 初始化缺失的工程，`bun run dev:ios` 开发，`bun run build:ios` 打包。真机签名在本地配置 Xcode 开发团队或设置 `APPLE_DEVELOPMENT_TEAM`。
- 模拟器可用 `http://localhost:8787` 访问本机 Worker。真机 Vite 热更新使用 `bun run dev:ios --host`（Vite 读取 Tauri 提供的 `TAURI_DEV_HOST`）；联调默认 CORS 的 Worker 时使用模拟器 localhost 或安装已构建的 App。真机访问局域网 Worker 时使 Worker 监听局域网地址，App 填写 Mac 的局域网地址及端口，并允许 iOS 的局域网访问提示。内置 WebView 允许用户配置 HTTP 或 HTTPS；发布版 Tauri 来源已由 Worker 放行。
- 通过系统「文件」选择音乐文件夹，仅扫描直接子文件。Swift 插件 `src-tauri/plugins/ios-files` 保存目录授权书签并协调读取，Rust 负责索引。授权失效后重新选择原文件夹恢复访问；刷新失败保留旧索引；移除导入记录释放授权书签并保留原文件。
- SQLite、授权书签和 `network-cache` 位于应用沙盒的 `Library/Application Support/YingAudioPlayer`，缓存目录排除系统备份。通过 AVPlayer 和后台音频会话连续播放，可在锁屏、控制中心和耳机上操作。强制退出 App 停止播放。锁屏期间加载未缓存歌曲若超过系统允许的后台准备时间，暂停并显示可重试错误。
- 书签和文件扫描逻辑可用 macOS 主机上的 Swift 测试验证。在 `apps/app` 执行 `ios_plugin=src-tauri/plugins/ios-files/ios; swiftc "$ios_plugin/Sources/FolderAccess.swift" "$ios_plugin/Tests/FolderAccessTests.swift" -o /tmp/ying-ios-folder-access-tests && /tmp/ying-ios-folder-access-tests`。系统选择器与实际安全作用域由 iOS 真机验证。

## 音乐与同步约定

- 侧栏「本地」展开后可删除文件夹，确认后仅移除导入记录和本地歌曲索引，保留磁盘原文件及云端歌曲，可随时重新导入。移除当前播放歌曲所在文件夹会停止播放，并从队列清除该文件夹歌曲；同步或刷新期间不可移除。
- 侧栏「网络」展开后可删除整个云端文件夹，确认后删除其中全部歌曲、音频、歌词、封面及上传暂存资源，不可恢复；保留本地原始文件与已下载的磁盘缓存。同名本地文件夹同步与网络删除互斥。删除成功后停止该文件夹的播放、清除队列条目和内存缓存；当前位于该文件夹时返回网络首页。以后主动同步同名本地文件夹可重新创建云端文件夹。
- 只扫描目录直接子文件中的 MP3，扩展名不区分大小写；不递归。同名 LRC 为歌词，封面取自音频内嵌图片。
- Windows 和 Linux 的本地 SQLite 为**可执行文件同目录**的 `local-audio.sqlite3`，开发时通常在 `apps/app/src-tauri/target/debug`；目录需可写，移动程序或清理构建目录会影响索引。
- 查询、重复导入和同步都使用已有索引，不隐式扫描；文件增删或标签变化后先手动刷新。刷新事务保留仍存在歌曲的 ID，失败保留旧索引；元数据读取失败仍可入库并显示警告。
- 同步按文件夹名称精确合并、按「文件夹 + 去掉末尾 .mp3 的文件名」匹配歌曲（扩展名忽略大小写）；同名覆盖，云端独有歌曲保留。上传音频、原文歌词、音标、封面和本地歌曲元数据，不提交本地数据库 ID、绝对路径、`scanError` 或整个 SQLite 文件。
- 保存音频 `hash`、可空的原文 `lyricsHash` 和音标 `psLyricsHash`，分别为文件原始内容的 SHA-256；服务端不保存封面 hash。封面取自音频内嵌图片，随音频 hash 更新。创建上传返回 `requiredFiles` 和 `unchanged`；音频、原文和音标分别去重并补传缺失文件，完全一致时跳过；仅元数据变化复用对象。上传及提交时核对 R2 实际音频、原文和音标摘要。
- 同步逐首执行并显示成功、跳过及失败数量；普通文件失败继续，鉴权失败停止。同一文件夹同步期间禁用重复同步和刷新。索引声明有歌词却读取失败时，该歌曲同步失败；无原文或封面时覆盖会清除相应旧关联。本地无音标或旧客户端未提供音标时保留云端标注。索引中有音标但读取失败时该曲同步失败。新版客户端向旧服务端同步音标时会提示升级。
- Windows、macOS、Android 和 iOS 统一通过 Rust 原生播放器播放。网络资源先读磁盘，未命中时通过查询参数 `authToken` 下载。音频上限 50 MiB、原文和音标各 1 MiB、封面 10 MiB。原生播放器读取独立的播放临时文件，释放后清理。引擎就绪后后台保存 MP3。原文、音标和封面分别异步加载，失败不阻塞音频播放或缓存。切歌或更换连接时取消过期任务，刷新当前歌词保留播放进度和暂停状态。
- 每首歌的文件放在 `network-cache/<歌曲文件夹名>/`。例如 `歌名.MP3` 对应 `歌名.lrc`、`歌名.ps.lrc`、`歌名.MP3.cover`（原始图片）和 `歌名.MP3.json`。保留中文、空格和扩展名大小写，仅处理文件系统非法名称。Windows 开发缓存通常位于 `apps/app/src-tauri/target/debug/network-cache`。
- 第 2 版 JSON 清单记录连接摘要、文件夹 ID、歌曲 ID 及已保存的资源，不含明文密钥。四项资源可以分别存在。音频和封面使用列表的音频 `hash`，原文和音标使用各自的 `lyricsHash` 和 `psLyricsHash`。不同连接的同路径文件覆盖保存，仅匹配当前连接的清单。仅使用第 2 版清单中已登记的资源。旧版缓存不迁移，浏览或播放时按需重新下载。
- 音频和两种歌词下载时按原始字节校验 SHA-256。读取检查版本和大小，音频修改时间变化或缺失时重新校验内容，两种歌词每次读盘均校验内容。封面下载后在本地计算原始字节的 SHA-256，保存到清单的 `cover.contentHash`，每次读盘时核对。`cover.hash` 仍使用音频版本。旧版第 2 版清单中缺少 `contentHash` 的封面按需重新下载，其他资源继续复用。缺失、版本不符或损坏时只重新下载对应资源。无原文时清除旧原文缓存。缓存保存失败不影响本次播放。文件夹和歌曲列表仍需联网，可手动删除 `network-cache` 清理缓存。
- 同一首歌同一版本的并发资源请求合并。先写临时文件，再按歌曲路径加锁，复核任务有效性并合并最新清单，分别原子替换资源和清单。
- 网络列表和系统媒体面板共用原生封面缓存。WebView 和系统媒体组件负责解码封面。本地摘要只能检测缓存内容变化，无法判断下载时的图片能否解码。当前歌曲更换或移除封面时清除系统面板旧图。本地封面没有版本链接，刷新文件夹时重新读取。前端另保留 16 MiB 的网络封面内存缓存，删除云端文件夹后释放对应封面。
- 本地和网络共用暂停、上一首/下一首、顺序/随机/单曲循环、进度、音量及歌词。Rust 维护队列和会话版本，忽略已取消的媒体加载。覆盖当前歌曲后同步更新当前条目及队列 hash。
- 地址和密钥保存在 localStorage 的 `ying-audio-player-network`；音量、播放模式和歌词偏好保存在 `ying-audio-player-settings`。修改连接配置时终止旧网络请求、停止网络播放并释放网络缓存，本地播放不受影响。

- 同步先计算 hash，再通过 `POST /api/upload/check` 每批最多 100 首批量比较 hash、元数据、未完成上传和 R2 文件存在状态；只对需要更新的歌曲创建上传会话。上传前重新读取并校验文件未变化，批量比较失败终止同步。计算 hash 和上传时在当前歌曲行底部显示加载条。

## 服务端数据与接口

- API 基础路径为 `/api`：`GET /folder/list`、`POST /folder`、`DELETE /folder/:id`、`GET /audio/list?folderId=<id>`、`POST /upload/check`、`POST /upload`、`PUT /upload/:id/{audio,lyrics,cover,psLyrics}`、`POST /upload/:id/commit`、`GET /audio/:id?kind=<audio|lyrics|cover|psLyrics>`。文件夹删除幂等返回 `{ ok: true }`，D1 原子登记全部资源清理并删除文件夹、歌曲及上传记录，随后立即后台尝试清理 R2；失败保留队列，由每小时任务重试。
- D1/R2 绑定名为 `D1`、`R2`；schema 位于 `apps/server/src/db/schema.ts`，SQL 表名使用单数，导出变量加 `Table` 后缀。歌曲通过表达式唯一索引按「folderId + filename 去掉末尾 .mp3」匹配，保留其余大小写，不额外存储歌曲匹配名称。
- `folder` 保存文件夹；`audio` 保存已发布的元数据、R2 引用和音频、原文和音标摘要。R2 固定路径为 `文件夹名/去扩展名文件名/audio|lyrics|cover`。音标使用同前缀下的 `psLyrics/<psLyricsHash>`，提交后将旧版加入清理队列。仅更新音标时旧版在提交前仍可读取。音频/封面 URL 使用音频 `hash`，原文和音标 URL 分别使用 `lyricsHash`、`psLyricsHash` 作为 `hash` 查询参数，区分缓存并拒绝过期请求。
- 创建上传会话时在 JSON 请求体中传入 `folderId`。`audioUpload` 保存待发布元数据、hash 和复用/新上传的对象引用；其 hash 用于本次上传校验，`audio` 的 hash 用于下次比较。上传 hash 必填；同曲最多一个未过期待提交会话。上传记录保存必需文件及完成状态，旧对象存在不能代替本次上传完成。
- D1 与 R2 不共享事务：文件齐全后通过 Drizzle `db.batch` 原子更新歌曲、旧文件清理队列及提交标记。保留幂等、过期和并发检查；固定路径覆盖前设置 `updating` 并阻止媒体读取，提交后恢复；失败不回滚旧文件，释放失败会话以便立即重试；失败或过期后的下一次同步强制重传。D1 限制正常同曲并发，删除/过期和在途请求的极端交错仍可能冲突。
- 上传会话从 `createdAt` 起超过 5 分钟即过期；再次同步会清理所在文件夹的过期未提交会话并重新上传，包括残留 `writing_audio` 等写入标记的会话。
- `audioGarbage` 仅保存待删除 R2 key。每小时清理替换的旧文件及超过 5 分钟的上传记录/暂存对象；删除前检查当前歌曲和未过期待提交上传的引用，删除失败保留队列重试。R2 桶保持私有。
- 数据库访问由 `src/db/middleware.ts` 配置的 Drizzle 实例提供；接口通过 `c.get('db')` 获取，定时任务通过 `createDb` 初始化。
- `business/dto.ts` 集中定义请求校验，数值 ID 为正安全整数，上传 ID 由服务端生成 UUID。`app.error.handler.ts` 统一处理 HTTP 异常。
- 服务端请求的 Zod schema 校验统一使用 `business/base.validator.ts` 导出的 `zValidator` 中间件，通过 `c.req.valid(...)` 获取校验后的数据；不要在路由中手写 `safeParse` / `parse` 及校验错误处理。
- 服务端通过 `API_TOKEN` 对查询参数 `authToken` 的原始值做时序安全比较，仅接受 query 鉴权。本地配置位于 `.env`，示例为 `.env.example`。鉴权与 CORS 在 `main.ts`，放行开发浏览器/Tauri 来源的预检；实际密钥不写入文档、日志或提交。

## 验证与维护

- Git 提交信息（标题和正文）统一使用英文。
- 每次执行完计划模式的计划后，仅进行代码测试，不启动 App 的 E2E 测试，不自动提交代码。

| 目的                             | 工作目录             | 命令                                                |
| -------------------------------- | -------------------- | --------------------------------------------------- |
| workspace 类型检查 / lint / 构建 | 根目录               | `bun run check` / `bun run lint` / `bun run build`  |
| 播放队列、网络同步及播放测试     | 根目录               | `bun test apps/app/tests`                           |
| 前端测试类型检查                 | 根目录               | `bunx tsc --noEmit -p apps/app/tests/tsconfig.json` |
| 服务端测试及其类型检查           | `apps/server`        | `bun run test` / `bun run test:check`               |
| Rust 扫描/索引测试               | `apps/app/src-tauri` | `cargo test`                                        |
| Windows NSIS 安装包              | `apps/app`           | `bun run build:windows`                             |
| macOS DMG 和在线更新包           | `apps/app`           | `bun run build:mac`                                 |
| Android ARM64 APK                | `apps/app`           | `bun run build:android`                             |
| iOS 未签名 IPA                   | `apps/app`           | `bun run build:ios`                                 |

普通前端 `check` 不含测试；Rust 检查不由 Turbo 执行；根目录 `build` 不打桌面包或部署 Worker。缺少 `.git` 导致 Turbo 失败时，可用 `bun run --filter '*' check`（或 `lint` / `build`）。

- 在对应平台的构建环境中运行上表的命令。`apps/app/scripts/build-release.ts` 从 `src-tauri/tauri.conf.json` 读取版本和产品名，构建成功后按「应用更新」的命名规则复制到 `apps/app/release/<版本号>/`，例如 `apps/app/release/0.2.0/ying-audio-player_0.2.0_windows-x64-setup.exe`。保留原始产物，重复构建仅覆盖同名发布文件。将各平台输出的文件上传到同一 GitHub Release。
- 构建失败、产物缺失或无法唯一匹配时，脚本报错退出。Android 依据 Gradle 的 `output-metadata.json` 核对版本和 APK 文件名。发布目录可能保留之前成功构建的文件，以本次命令成功后打印的路径为准。
- 可追加 `--ci` 等常规参数。指定 `--debug`、`--no-bundle`、`--split-per-abi`、`--target` 或 `--config` 时仅执行对应的 Tauri 命令，跳过发布目录复制。
- Windows 默认构建 Release NSIS 安装包，原始文件位于 `apps/app/src-tauri/target/release/bundle/nsis/`。安装向导和安装包文件属性显示「Ying Audio Player」，安装后的播放器、快捷方式和卸载项沿用 `tauri.conf.json` 中的产品名「嘤嘤播放器」。`src-tauri/windows/installer.nsi` 将默认安装目录设为 `%LOCALAPPDATA%\Ying Audio Player`。升级 Tauri CLI 时需核对上游 NSIS 模板的变化。
- macOS 一次构建生成当前架构的 DMG 和在线更新包，原始文件位于 `src-tauri/target/release/bundle/` 下的 `dmg/*.dmg` 和 `macos/嘤嘤播放器.app.tar.gz`。发布时同时上传两份已命名的副本。首次安装时先将应用拖到可写目录，再启动播放器。
- macOS 默认使用 Tauri 的临时签名（`bundle.macOS.signingIdentity` 为 `-`）签署完整的 `.app`，发布脚本在归档前执行 `codesign --verify --deep --strict`。临时签名不验证开发者身份。首次打开时若提示无法验证开发者，确认来源和文件完整性后可在「系统设置 → 隐私与安全性」中点「仍要打开」。若提示「已损坏」，应检查安装包和应用签名。公开分发要通过 Gatekeeper 的开发者验证，需按 [Tauri 的 macOS 签名说明](https://v2.tauri.app/distribute/sign/macos/) 配置 Developer ID Application 证书和 Apple 公证。

- 桌面回归：导入、刷新及重启恢复；本地/网络播放控制、三种播放模式和歌词；重复同步跳过、只改歌词、仅元数据变化、覆盖正在播放的歌曲、缺失文件、断网及错误密钥。
- Worker 联调使用独立本地库：在 `apps/server` 执行 `bunx wrangler d1 migrations apply D1 --local --persist-to .wrangler/music-smoke`，再运行 `bunx wrangler dev --ip 127.0.0.1 --port 8788 --persist-to .wrangler/music-smoke --var API_TOKEN:local-smoke-key --test-scheduled`；另开终端在同目录执行 `bun run test:worker`。脚本默认本机 8788 和上述测试密钥，覆盖 hash 去重、校验、发布及清理；本地定时任务需 `--test-scheduled` 后调用 `/__scheduled` 触发。
- 在 `apps/server` 执行 `bunx drizzle-kit generate` 生成迁移、`bunx wrangler types` 更新绑定类型；修改 schema 时检查 `src/db/relations.ts`。已有数据库结构演进使用显式迁移并保留歌曲与文件引用，本地 SQLite 也不能仅改建表语句。
- 线上变更单独执行：确认 D1/R2 资源和绑定正确，再运行 `bunx wrangler d1 migrations apply D1 --remote`、`bunx wrangler secret put API_TOKEN`、`bunx wrangler deploy`。客户端配置 Worker HTTPS 根地址及同一密钥；这些操作不属于本地启动步骤。
- IPC 字段变化同步检查 Rust、`local-audio.ts` 与 `AudioInfo`；新增命令/文件能力检查 `src-tauri/src/lib.rs`、`src-tauri/capabilities/default.json`。扫描成功不保证播放器能解码音频。
- 文件路由由 Vite/TanStack Router 更新 `routeTree.gen.ts`；Tauri schemas 和 `worker-configuration.d.ts` 按生成流程维护。两个 workspace 的 `@/*` 各指向自己的 `src/*`。
- 格式以根 `.oxfmtrc.json` 为准，局部修改仅格式化目标文件。`.husky/pre-commit` 运行 `bun lint-staged`，不能代替类型检查、测试和桌面行为验证。

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
