# DecodEbook SEO + GEO 方案(v2,2026-12-01 重设计)

> 取代"之前聊过但未落盘"的方案。基于当前事实:Version I landing 已上 prod;SPA 无路由(I18N 评估定论:不上 SSR/router);worker + public/*.html 静态页模式已被 terms/privacy/about 验证;自媒体营销计划见 MARKETING_PROMOTION_PLAN.md;CF Workers Builds 已停用(纯手动部署)。

## 核心判断

1. **SEO 和 GEO 用同一套弹药**:Google 排名靠"查询匹配的事实页",AI 引擎(ChatGPT/Perplexity/Claude/AI Overviews)引用的也是"陈述清晰、可直接摘录的事实页"。做一次内容,两边收益。
2. **SPA 不可索引是最大窟窿**:landing 的六模块介绍、FAQ、价格全在 React bundle 里,爬虫和 AI 引擎基本读不到。解法不是 SSR(架构定论不动),而是**把关键内容复刻成静态 HTML 页**(public/ 直出,worker 托管,零框架)。
3. **中文市场不走 Baidu**(无 ICP 备案,收录天然残废):中文"搜索"= 小红书/知乎站内搜索 + AI 引擎中文问答。中文 GEO 靠小红书/知乎内容沉淀,不做中文站内 SEO 页(v1)。
4. **Bing 是 GEO 的隐藏入口**:ChatGPT browsing/Copilot 用 Bing 索引。Bing Webmaster 注册 + sitemap 提交是低成本高杠杆动作。

## Phase 0 — 技术卫生(半天,一次部署)

静态文件,全部 public/ 直出:

| 文件 | 内容 |
|---|---|
| `robots.txt` | 全放行;`Sitemap: https://decodebook.app/sitemap.xml`;不屏蔽 AI 爬虫(GPTBot/ClaudeBot/PerplexityBot 明确 Allow —— GEO 的前提) |
| `sitemap.xml` | /、/about、/terms、/privacy + Phase 1 新页;lastmod 用真实日期 |
| `llms.txt` | GEO 核心:产品一句话定义、六模块功能列表、价格三档(Free 500 一次性/Plus $9.99/Pro $29.99)、支持格式(EPUB/PDF/TXT/MD/HTML ≤50MB)、FAQ 精选 —— 纯 markdown 事实,无营销腔 |
| index.html 增补 | `<link rel="canonical">`;JSON-LD ×3:`SoftwareApplication`(含 offers 三档价)、`Organization`、`FAQPage`(复用 landing F_FAQ 的 5 条) |
| 品牌字标 → `<h1>` | 字标本就是真文字(span+bg-clip-text 渐变),仅换标签名 span→h1、去 aria-hidden、内加 sr-only 句:"DecodEbook — turn any EPUB or PDF into an immersive, multimodal AI reading experience";滚屏锚点双选择器命中同元素,布局零变动(Playwright harness 像素回归验证) |
| 埋点 P0:首触归因 | landing 首载抓 {utm_*, referrer, variant} → localStorage 只写一次;注册成功时盖进 user_metadata(复用 consent 盖章模式,零 SQL)。**必须先于社媒首帖上线**,否则首波流量来源永久丢失 |

验收:Google Rich Results Test 三个 JSON-LD 通过;curl robots/sitemap/llms 200。

## Phase 1 — 可引用事实页(2–3 天)

照 about.html 的壳(同一设计系统),每页 <15KB、纯 HTML、页脚互链:

| 页面 | 目标查询/引用场景 | 关键 JSON-LD |
|---|---|---|
| `/features.html` | "ai reader with side-by-side translation"、各模块名 | ItemList |
| `/pricing.html` | "decodebook pricing"、AI 引擎答"多少钱" —— **爬虫读不到 app 内价格弹窗,此页是唯一事实源** | Product+offers |
| `/faq.html` | landing 5 条扩到 ~15 条(格式/隐私/credits/语言/离线/设备/退款) | FAQPage |

另含 **埋点 P1(瘦身版)**:worker `/api/t`(service-role 写 funnel_events 表,RATE_LIMIT KV 限流)+ 5 个漏斗边界事件(landing_view / cta_click / auth_open / auth_submit / signup_success,匿名 id 关联注册)——只埋边界不埋过程;配 `sql/_audit/weekly_funnel.sql` 周报(渠道→注册→激活→付费一张表)。sessions 表 utm 列与 funnel_events 同一次 SQL 迁移。

规则:每页开头 2 句话直接回答页面主题(AI 引擎摘录的就是这 2 句);价格/数字与 app 内实况一致(改价时同步,列入 Stripe 改价 checklist)。

## Phase 2 — 查询匹配内容页(每周 1 篇,与自媒体日历合并)

`/guides/*.html`,每篇绑定一个搜索意图,结构固定:问题一句话 → 步骤 → 截图/短视频 → FAQ 3 条(FAQPage JSON-LD)→ CTA(500 free credits)。

英文首批(按搜索量×意图匹配排序):
1. how to read an epub with side-by-side translation
2. turn any book into a podcast with AI
3. translate a PDF book without breaking figures and footnotes
4. how to finally finish books in a second language(社媒首帖的文字版,canonical 归这里)
5. AI reading comprehension tools for dense nonfiction

与 MARKETING_PROMOTION_PLAN 的联动:每支视频/帖子都有一篇 companion guide 做 canonical 落点,社媒链接一律指向 guide(外链信号集中)。

## 渠道矩阵修订(2026-12-01 决策)
- **YouTube 升为主阵地**(与 X 同级):第二大搜索引擎、长尾永续、AI 引擎引用字幕(GEO)、guides 可内嵌;素材 = TikTok 竖版转 Shorts + landing 六支模块视频剪横版。
- **知乎升为中文内容渠道**:中文 AI 引擎(Kimi/豆包/文心)重度引用知乎 = 中文 GEO 主战场;中文 guides 的 canonical 落点。
- **Substack = founder 个人 IP 大本营**:双周 build-in-public(素材复用),邮件列表是唯一可带走的资产,从第一天攒。
- **Medium = 纯同步位**:guides 发布后 import(canonical 指回 decodebook.app),每篇 15 分钟,不投原创。
- **分层产能**:主力 X + 小红书 + YouTube(原创);TikTok/IG/视频号/Threads/LinkedIn = 转发位。宁三个做深,不八个做浅。

## Phase 3 — GEO 分发信号(与社媒启动同步)

AI 引擎引用权重最高的第三方面:
- **Product Hunt launch**(等社媒 handle 齐)+ Show HN
- **目录站**:alternativeto.net、toolify、theresanaiforthat —— 提交即被 AI 引擎长期引用
- **Reddit**:r/languagelearning、r/ebooks、r/ArtificialIntelligence 真实答题式参与(引用率最高的单一来源)
- 社媒首帖(brand/Social Media/ 五平台版)发出 = 品牌词搜索量的第一波

## 度量

- Google Search Console + **Bing Webmaster** 双注册,提交 sitemap(部署 Phase 0 当天)
- 每月 1 次 GEO 抽测:向 ChatGPT/Perplexity/Claude 问 "best AI ebook reader with translation"、"app to turn books into podcasts",记录是否被引用及引用的是哪一页
- 北极星:非品牌词自然流量 → 注册转化(landing 已有 CTA 埋点)

## 明确不做(v1)

- SSR / 路由改造、URL 多语言 + hreflang(I18N 评估定论)
- 中文站内 SEO 页(无 ICP,Baidu 不值得投入;中文阵地在小红书/知乎)
- 外链购买/交换、关键词堆砌页、AI 批量生成的 thin content(会被 HCU 反噬)
