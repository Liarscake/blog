# 回响 / Echo

「回响」是博客的私人收藏墙：电影、剧集、ACG（番剧、漫画、游戏）、书籍和音乐共用一面墙，分别保留海报、封面与唱片封套的自然比例。页面地址是 `/echo/`，顶部导航名称是「回响」。

日常维护使用「一件作品一个 Markdown 文件」：在 `data/echo/sources/` 下按媒介类型分目录，文件的 front matter 保存媒介类型、外部编号、状态与手动简介，正文保存「我的评价」。标题、封面、简介、发行日期、评分、类型与主创信息由同步脚本按需抓取、整理并缓存到仓库。Hugo 构建时只读取生成的目录数据，不会在访客打开页面时请求第三方接口。

## 添加或替换回声

每件作品单独放在 `data/echo/sources/` 下的一个 `.md` 文件中，并按类型放入对应目录：

| 类型目录 | `type` | 代表的作品 |
| --- | --- | --- |
| `movies/` | `movie` | 电影 |
| `series/` | `series` | 剧集 |
| `anime/` | `anime` | 番剧 |
| `manga/` | `manga` | 漫画 |
| `games/` | `game` | 游戏 |
| `books/` | `book` | 书籍 |
| `albums/` | `album` | 音乐专辑 |

文件名可以用作品英文名、原名或编号，只要以 `.md` 结尾即可。脚本会递归读取 `data/echo/sources/` 下的全部 Markdown 文件，其他扩展名会被忽略。文件结构如下，例如 `data/echo/sources/books/call-me-by-your-name.md`：

```markdown
+++
type = "book"
id = "9781250169440"
overview = "我手动补充的简介"
status = "回响"
+++

这里的内容会解析为「我的评价」。

空行和段落都会保留；如果没有内容，就不会生成评价入口。
```

`+++` 包起来的部分使用 TOML 风格的 `key = value` 写法，支持 `#` 注释、空行、双引号字符串（支持 `\n`、`\t`、`\"`、`\uXXXX` 等转义）和单引号字面量字符串；元数据中的字符串需写在同一行。字段如下：

| 字段 | 是否必填 | 作用 |
| --- | --- | --- |
| `type` | 必填 | 媒介类型，值为 `movie`、`series`、`anime`、`manga`、`game`、`book` 或 `album` |
| `id` | 必填 | 对应数据源的编号，见下表；建议使用字符串 |
| `status` | 可选 | 个人状态，省略或填写 `none` 时不显示状态标签；其余接受 `want` / 想要、`in_progress` / 进行中、`done` / 回响（也兼容「看过」） |
| `overview` | 可选 | 手动补充或覆盖的纯文本简介；在双引号字符串中用 `\n` 分段。留空时使用网络简介 |
| `demo` | 可选 | 设为 `true` 时在卡片和详情顶部显示「示例」标记 |

个人完成时间不记录，front matter 不接受 `date` 字段；若旧文件仍保留这一行，同步会将其作为未知字段报错。抓取接口返回的作品上映、首播、出版或发行日期仅作为作品资料展示，不由来源文件的作者填写。`+++` 结束行之后、文件末尾之前的全部非空内容都会作为 `review` 解析；纯空白正文等价于没有评价。Markdown 正文按纯文本显示，不会作为 HTML 执行。

| `type` | 需要填写的 `id` | 从哪里找到 |
| --- | --- | --- |
| `movie` | TMDB 电影编号，纯数字 | 电影页面网址 `themoviedb.org/movie/129` 里的 `129` |
| `series` | TMDB 剧集编号，纯数字 | 剧集页面网址 `themoviedb.org/tv/89905` 里的 `89905` |
| `anime` | Bangumi 动画条目 ID，纯数字 | 番剧页面网址 `bgm.tv/subject/400602` 里的 `400602`；条目的 Bangumi 类型必须为「动画」 |
| `manga` | Bangumi 漫画条目 ID，纯数字 | 漫画页面网址 `bgm.tv/subject/305429` 里的 `305429`；必须是 Bangumi 书籍类型中 `platform=漫画` 的条目 |
| `game` | RAWG 游戏 ID，纯数字 | RAWG API 返回的游戏 `id`；可带自己的 Key 请求 `https://api.rawg.io/api/games?search=游戏名&key=你的Key`，在结果的 `id` 字段找到对应游戏，例如 Hades 为 `274755` |
| `book` | ISBN-10 或 ISBN-13，可带连字符 | 图书版权页、封底条形码或书店的 ISBN 信息 |
| `album` | Discogs release 编号，正整数 | 专辑版本页面网址 `discogs.com/release/6665216` 里的 `6665216`；不同压盘的评分可能略有差别 |

脚本按相对路径稳定排序读取文件后生成 `catalog.json`，页面每次加载仍会在浏览器端随机重排。`status` 还兼容 `watching`、`watched`、`completed` 等旧别名；同步后目录只保存 `none`、`want`、`in_progress`、`done` 这些规范值。`none` 不会显示在任何卡片或详情面板中，也不会进入搜索索引；其他状态显示对应中文标记。同一个 `type + id` 若出现在多个文件中（即使 ISBN 一个带连字符、一个不带）会在任何网络请求前报错并指出冲突文件；缺少 front matter、未知字段或无效编号也会直接提示，不会写入半成品。

`overview` 是纯文本，开头与结尾空白会被清理，双引号中的 `\n` 会变成真实换行；其中的 HTML 标记只作为文字显示。填写后，它会覆盖该作品自动抓取的简介，详情面板只展示简介正文，不显示来源署名或外链。最近一次 API 抓取的原始简介会缓存在 `catalog.json` 中，因此删除该字段、留空并运行默认同步即可恢复网络简介；若从未缓存过网络简介，请使用 `-f` 抓取。若来源本来没有简介，该区域会继续隐藏。手动简介也会进入页面搜索索引。

「我的评价」完全来自 Markdown 正文，不从网络抓取。正文开头与结尾的空白会被清理，段落之间的换行会保留。没有正文时，卡片不显示评价标识，详情面板也不会显示评价入口；有内容时卡片会在类型与状态旁显示带对话气泡图标的「评价」标识，主卡片保持原尺寸，点击「阅读」会在同一张面板内打开独立的评价阅读视图，并在正文上方固定显示「剧透警告」。`demo` 同样属于个人收藏信息，不会由网络数据源覆盖。

## 同步网络数据

同步脚本使用 Node.js 22 或更新版本的内置 `fetch`，不需要安装 npm 依赖。


默认命令不会调用任何 API，也不会下载封面：

```bash
node scripts/echo/sync.mjs
```

它只读取全部来源 Markdown，把 `status`、正文评价、`demo`、`overview` 等个人属性合并进已有的 `catalog.json`，同时保留上次抓取的标题、简介、评分、发行日期、封面引用与 `fetchedAt`。如果新增的作品在目录中没有缓存，会提示先执行 API 抓取并以非零状态退出。

只有显式传入 `--fetch-with-api` 或其短选项 `-f`，才会请求 TMDB、Bangumi、RAWG、Open Library／Hardcover／Google Books 与 Discogs，刷新作品元数据和封面，并同样合并最新个人属性：

```bash
node scripts/echo/sync.mjs --fetch-with-api
node scripts/echo/sync.mjs -f
```

电影和剧集通过 TMDB 官方 API 获取，需要一个免费令牌；ACG 中的番剧与漫画通过 Bangumi 公共 v0 API 获取，不需要令牌；游戏通过 RAWG API 获取，需要 RAWG API Key；音乐通过 Discogs API 获取，需要 Discogs 个人访问令牌。脚本会发送描述性的 `User-Agent`，游戏请求则按 RAWG 的要求在查询参数中携带 `key`。TMDB 推荐在设置中申请 **API Read Access Token (v4)**；Discogs Token 可在 `discogs.com/settings/developers` 生成；RAWG API Key 可在 `rawg.io/apidocs` 注册并查看。把凭据放在仓库根目录的 `ENVIRONMENT` 文件中，脚本以 `RAWG_API_TOKEN` 读取它；该文件已列入 `.gitignore`，不要强制加入 Git，也不要写进来源 Markdown、`hugo.toml` 或其他会提交的文件。

```dotenv
GOOGLE_BOOKS_API_KEY=你的 Google Books API Key
HARDCOVER_TOKEN="你的 Hardcover API Token"
TMDB_READ_ACCESS_TOKEN="你的 TMDB v4 Read Access Token"
DISCOGS_TOKEN="你的 Discogs Personal Access Token"
RAWG_API_TOKEN="你的 RAWG API Key"
```

每次运行 `node scripts/echo/sync.mjs` 都会重新读取 `ENVIRONMENT`；只有 API 抓取模式会实际使用其中的数据源凭据。支持不带引号、单引号或双引号的值、`export KEY=value` 写法、空行与 `#` 注释；解析器不会执行文件内容，也不会在报错中回显值。终端中已经存在的同名环境变量优先于文件值，因此临时覆盖某个配置时可以直接运行 `TMDB_LANGUAGE=en-US node scripts/echo/sync.mjs -f`。

两种模式都会重新生成 `data/echo/catalog.json`。只有 API 抓取模式会把新封面写入 `static/echo/covers/`；把这些内容一起提交，Vercel、Netlify 或其他静态托管就能直接构建。部署环境没有 `ENVIRONMENT` 文件时，脚本会继续读取平台配置的真实环境变量；也支持旧的 `TMDB_API_KEY`（v3 API Key）。

### 每个来源提供什么

| 媒介 | 数据来源 | 获取的字段 | 说明 |
| --- | --- | --- | --- |
| 电影 | TMDB 官方 API | 标题、原名、导演、简介、上映日期、海报、均分与评分人数、类型、片长 | 默认请求简体中文；简体简介为空时自动补英文简介；不接受其他影片数据源 |
| 剧集 | TMDB 官方 API | 标题、原名、主创、简介、首播日期、海报、均分与评分人数、类型、季数与集数 | 与电影共用同一个令牌，同样只使用 TMDB 数据与 TMDB 图片 CDN |
| 番剧 | Bangumi 公共 API | 中文标题、原名、导演、简介、首播日期、封面、0–10 均分与评分人数、排名、形式、集数、动画制作与标签 | 只接受 Bangumi `type=2` 的动画条目；评分来自 `/v0/subjects/{id}` 的 `rating.score`、`rating.total` 与 `rating.rank` |
| 漫画 | Bangumi 公共 API | 中文标题、原名、原作/作画、简介、连载日期、封面、0–10 均分与评分人数、排名、出版社、连载杂志、册数、话数与标签 | 只接受 Bangumi `type=1` 且 `platform=漫画`（或带漫画标签）的条目；与番剧共用同一提供方 |
| 游戏 | RAWG API | 名称、原名、简介、发行日期、横版背景封面、0–5 社区评分与评分人数、Metacritic 0–100 专业评分（如有）、类型/标签、开发商或发行商、平台与 RAWG 页面链接 | 使用 `GET /api/games/{id}`；优先取纯文本 `description_raw`，为空时清洗 HTML 格式的 `description`；`rating` 直接保留为 5 分制，`metacritic` 单独列在详情中 |
| 书籍 | Open Library；Hardcover 评分；Google Books 增强 | Open Library 提供标题、作者、简介、出版日期、封面、页数、出版社、相关主题；Hardcover 按 ISBN 查找版本及父级书目，提供 0–5 均分与评分人数；Google Books 补充评分或兜底书目 | 评分优先使用 Hardcover，未配置令牌、未收录该 ISBN 或无评分时回退 Google Books；都不可用时留空，不影响 Open Library 书目数据 |
| 音乐 | Discogs API | 专辑名、艺人、发行日期、封面、风格与流派、社区 0–5 均分与评分人数、release notes、版本与厂牌 | 使用 `GET /releases/{id}`；封面图片请求同样携带 Discogs 鉴权头。release notes 可能是特定压盘的说明，可用手写 `overview` 覆盖；没有评分或图片时对应字段省略 |

评分保留各自来源的量表：TMDB、Bangumi 满分 10，RAWG、Discogs、Hardcover 与 Google Books 满分 5；页面不会把它们混成同一种分数，并会标明当前评分来自哪个来源。RAWG 的 `rating` 是社区 0–5 分制，`metacritic` 是媒体评测的 0–100 分制，后者只作为独立条目显示。数据源没有提供的字段会省略；如果 Google Books 配额不可用，图书仍会保留 Open Library 的信息，只把评分留空。

### 可选配置

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `TMDB_READ_ACCESS_TOKEN` / `TMDB_API_KEY` | 空 | TMDB 官方 API 凭据，推荐使用 v4 Token；可从 `ENVIRONMENT` 自动读取 |
| `TMDB_LANGUAGE` | `zh-CN` | TMDB 标题与简介语言 |
| `GOOGLE_BOOKS_API_KEY` | 空 | Google Books API 密钥，用于补充评分；可从 `ENVIRONMENT` 自动读取 |
| `HARDCOVER_TOKEN` / `HARDCOVER_API_KEY` | 空 | Hardcover API Token；优先提供图书评分。可在 Hardcover 账户设置中创建，至少需要 `read:catalog` 权限；可从 `ENVIRONMENT` 自动读取 |
| `DISCOGS_TOKEN` / `DISCOGS_API_TOKEN` | 空 | Discogs 个人访问令牌，也可直接填写带 `Discogs token=` 前缀的值；音乐同步必填 |
| `RAWG_API_TOKEN` / `RAWG_API_KEY` / `RAWG_KEY` | 空 | RAWG API Key，游戏同步必填；可从 `ENVIRONMENT` 自动读取 |
| `ECHO_USER_AGENT` | `EchoShelf/1.0 (https://www.liarscake.com)` | 可选，发送给 Bangumi、Discogs 与 RAWG 的 User-Agent，建议包含稳定网址或联系方式 |

### 更新与容错

- 默认同步只更新个人属性并保留作品元数据；要刷新元数据，请使用 `--fetch-with-api` 或 `-f`。API 模式会复用已经下载的封面，需要强制重新下载时同时加 `--force-covers`（单独使用 `--force-covers` 会报错）。
- 某个来源暂时不可用时，已有条目会沿用 `catalog.json` 中上一次成功的数据；新条目失败时会报告原因并以非零状态退出，方便发现漏项。
- Hardcover 评分属于可选增强：未配置令牌、令牌无 `read:catalog` 权限、请求失败或没有匹配评分时不会中断图书同步，而是提示原因并尝试 Google Books。Hardcover API 目前仍处于 beta，查询结构可能随官方调整。
- Discogs 缺少令牌或令牌失效时，已有音乐条目会沿用 `catalog.json` 中上一次成功的数据，新音乐条目会报告错误；封面下载同样使用令牌。Discogs 的评分对应所选 release 版本，如果更想采用另一压盘的数据，把 `albums/*.md` 中的数字编号换成该 release 页面里的编号即可。如果终端设置了 `HTTPS_PROXY` 或 `HTTP_PROXY`，脚本会自动启用 Node 的环境代理支持。
- RAWG 游戏条目必须提供 `RAWG_API_TOKEN`（也兼容 `RAWG_API_KEY` 与 `RAWG_KEY`）。Key 只随本次请求的查询参数发送，不写入 `catalog.json`、日志或错误信息。源数据暂时不可用时，已有条目会沿用上次缓存。
- `scripts/echo/sync.mjs --help` 可以随时查看参数说明。

## 页面行为

- 每次刷新页面、通过 LoveIt PJAX 重新进入回响，或从浏览器后退缓存恢复页面时，作品都会用 Fisher–Yates 重新随机排列；DOM 顺序与视觉顺序同步变化，因此键盘 Tab 和屏幕阅读器顺序一致。每个标签页用 `sessionStorage` 记住上一轮排列，条目不少于两件时保证新一轮不同于上一轮；同一页面内的筛选、搜索、排序后的错落布局与详情打开保持稳定。禁用 JavaScript 时仍按目录原顺序显示。
- 宽屏为四列、平板为三列、手机为两列错落封面墙；电影、剧集、ACG、书籍与专辑各自保持原始宽高比，不裁切画面。RAWG 提供的游戏背景图通常为横版，会按实际宽高比以横版卡片呈现。
- 分段控件在「全部 / 电影 / 剧集 / ACG / 书籍 / 音乐」之间单选；选择 ACG 时统一显示番剧、漫画与游戏，每张卡片仍以独立图标和中文标签标明子类型。也可以在桌面按 Tab、方向键操作。搜索会即时匹配标题、原名、作者或艺人、年份、类型、状态、简介与标签，输入 ACG 可找到全部三种子类型。
- 每件作品可标记为「想要 / 进行中 / 回响」，也可设为 `none` 或省略状态：想要使用中性胶囊，进行中使用系统强调色，回响带绿色勾选和文字说明，不依靠颜色单独传达状态；`none` 完全省略状态标签，卡片与详情面板均不占位。轻点封面或标题打开的详情面板也会显示同一标记，桌面端是居中面板，窄屏是底部面板。可查看完整简介、数据来源、评分人数、页数、片长、动画制作与排名等，并可前往原始条目。按 `Esc`、点关闭按钮或点面板外的遮罩都能退出，关闭后焦点回到刚才的封面。
- 详情卡片按内容量在「自然高度」与「最大高度」之间自适应：简介较短、全部元素能自然排下时，卡片会收缩以去掉多余空白；内容较多时最多使用当前 `832px` 的卡片上限（较矮视口仍按可用高度收缩）。封面、标题、事实信息、标签、评价入口和底部「前往……」操作栏一次完整展示，卡片和主体都不滚动。长简介默认折叠为能放入最大卡片的普通文本预览并以省略号收尾，省略号会接在完整单词之后并替换末尾重复标点；简介标题右侧提供「展开全文 / 收起全文」按钮。折叠预览与展开正文使用完全相同的普通段落排版和字体设置，不切换 `line-clamp` 或其他字体会发生变化的显示模式。简介阅读区从打开卡片起就始终保留独立的合成层，卡片入场动画结束后也不会残留 `transform`，因此浏览器不会在展开时把文字从一种抗锯齿路径切换到另一种。展开或收起都不会改变已达最大高度的卡片、简介阅读区或其他元素的大小与位置，只有简介正文在自己的区域内滚动。阅读区在折叠与展开时都预留相同的右侧间距和滚动条槽位，因此展开前后每个词的换行位置保持一致，不会因滚动条出现而跳动。正文区域可通过键盘聚焦并用方向键、Page Up、Page Down 等方式阅读；短简介完整展示、不显示按钮。窗口尺寸或字体变化后会重新测量，重新打开作品时恢复折叠状态。窄屏下封面会以紧凑缩略图与标题并列；事实信息采用紧凑的行内标签与值布局，较长的平台、杂志等值独占整行，较矮的视口会进一步收紧间距与字号，保证简介始终有独立可读区域，标签固定排在简介之后而不会重叠。
- 有 `review` 的作品会在详情面板中显示「我的评价 · 阅读」入口。点击后不会展开主卡片，也不会叠放第二个模态框，而是在同一张面板内切换到二级阅读视图：卡片尺寸、底层内容与滚动位置全部保持不变。阅读视图提供单一的「返回作品」路径，顶部保留关闭详情按钮；`Esc` 会先返回作品，再次按下才关闭详情，返回后焦点回到「我的评价」入口。评价页进入时轻移淡入，点击返回或第一次按 Esc 时会以对称的 0.24 秒动画向右轻移淡出，再恢复焦点并解除底层 inert；系统开启减少动态效果时则立即返回。橙色的「剧透警告：以下内容可能涉及剧情」固定在评价正文上方，只有评价文字区域会独立滚动，长评不会撑高卡片；正文区域支持键盘聚焦、Page Up、Page Down 与屏幕阅读器。打开评价时会暂时让底层主内容 `inert`，避免键盘或读屏误入被覆盖的控件；关闭详情时会恢复底层并重置评价视图。
- 自动抓取的简介仍在正文下方显示可点击的来源链接；站主手动填写的 `overview` 只显示简介正文，不显示来源署名。
- 外观跟随 LoveIt 的 `auto / light / dark` 设置，页面另外定义了完整的浅色与深色语义色。系统开启「减少动态效果」时会关闭位移动画与缩放。
- 页面已接入站点现有的 LoveIt PJAX：从其他页面切回 `/echo/` 时会重新绑定筛选、搜索与详情；离开页面时会关闭面板并释放监听。
- 未启用 JavaScript 时，封面墙仍由 Hugo 完整输出，封面与标题直接链接到原始数据源。
- 页面底部设有独立的「FILM & TV · 致谢」区域：展示 TMDB 官方原始短标志及完整声明。标志保存在站内、链接到 TMDB 官网，不改色、不拉伸；背景只使用官方主色深蓝，视觉尺寸明显小于「回响」和站点品牌。

## 文件位置

| 路径 | 作用 |
| --- | --- |
| `data/echo/sources/{movies,series,anime,manga,games,books,albums}/*.md` | 手工维护的作品来源；一个文件一件作品，front matter 存元数据，正文是我的评价 |
| `data/echo/catalog.json` | 同步脚本生成的规范目录，页面读取它 |
| `hugo.toml` | 站点配置；`ignoreFiles` 排除 `data/echo/sources/`，避免 Hugo 将来源 Markdown 当作数据文件解析 |
| `static/echo/covers/` | 已缓存的本地封面 |
| `static/echo/logos/tmdb-short.svg` | TMDB 官方 Logos & Attribution 页面提供的原始短标志，逐字节保存 |
| `scripts/echo/sync.mjs` | Markdown/TOML 解析、跨文件校验、数据抓取、清洗、封面缓存与容错 |
| `scripts/echo/sync.test.mjs` | 数据源适配与输入校验测试 |
| `content/echo.md` | 页面标题、导语与 SEO 描述 |
| `layouts/page.echo.html` | 由 Hugo 服务端渲染的封面、筛选与详情面板结构 |
| `assets/css/echo.css` | Apple 风格语义色、响应式布局、明暗模式与动效 |
| `assets/js/features/echo.js` | 筛选、搜索、错落排布与详情面板 |

运行测试与构建：

```bash
node --test scripts/echo/sync.test.mjs
hugo --gc --minify
```

界面依据安装的 `apple-design` 指南：语义色满足 4.5:1 文本对比度，圆角与控件尺寸沿用其 Web Build 轨道的建议值；交互图标采用 Lucide 的线条语言并内联在页面中，不额外加载图标字体。页面内不写死任何字体名称，标题、正文、控件与详情面板全部继承 `assets/css/custom.css` 中 `--global-font-family` 定义的全局字体栈。
