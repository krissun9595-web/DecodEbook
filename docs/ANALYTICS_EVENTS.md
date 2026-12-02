# 事件契约(Analytics Event Contract)

> 目的:冻结事件名与字段,杜绝 `sign_up`/`signup`/`user_signed_up` 式分叉。
> 规则:**新增/改动任何事件,先改这个文件,再写代码**。命名一律 snake_case、动词在后(`landing_view` 不是 `view_landing`)。
> 改字段含义 = 新字段名 + 文档注明旧字段弃用日期;绝不复用旧名装新义。

## 获客漏斗(`funnel_events` 表,匿名,worker `/api/t` 服务端写入)

| event | 触发时机(恰好一次/次) | props 字段 |
|---|---|---|
| `landing_view` | 落地页每次加载 | `variant`(landing 版本)、`utm_source/medium/campaign`、`referrer` |
| `cta_click` | 落地页 CTA 点击 | `cta`: `enter` \| `signup` \| `signin` |
| `auth_open` | 注册/登录弹窗展示 | — |
| `auth_submit` | 提交注册/登录 | `mode`: `signup` \| `signin` \| `oauth`;`provider`: `email`/`google`/`github`/`x`/`discord` |
| `signup_success` | 用户首次登录成功(与 first_touch 盖章同刻,每用户终身一次) | `uid`(顶层列 `user_id` 同值) |

表级固定列:`anon_id`(浏览器本地 UUID)、`user_id`(仅 signup_success)、`country`(CF geo)、`created_at`。
新事件必须先加入 worker `FUNNEL_EVENTS` 白名单,否则 400。

## 归因(`auth.users.user_metadata.first_touch`,盖章一次永不覆盖)

字段:`utm_source/medium/campaign/content/term`、`referrer`、`landing`(路径+query)、`ts`。
写入点:`utils/firstTouch.ts`(采集)+ `services/supabase.ts onAuthStateChange`(盖章)。

## 会话(`sessions` 表,登录后)

`start_session` RPC:device_type/os/browser/screen/referrer/is_pwa;`end_session` 补 ended_at。

## 站内行为(`events` 表,`utils/analytics.ts trackEvent`)

现有 event_type 域:`auth` `book` `navigation` `playback` `ai` `notebook` `share` `error`。
book actions:`upload_attempt` `upload` `delete` `chapter_navigate`;error actions:`upload_blocked` `upload_failed` `upload_degraded` `uncaught` `module_error`。
新增 action 沿用现有 type 域;新 type 需在此登记。

## 变现(`usage_logs`,worker service-role 写)

每次 AI 调用一行:`action` `model` `input_tokens` `output_tokens` `credits_cost` `cost_cents` `book_title` `session_id` `usage_id`(幂等键)。
action 名 = 代码函数名(translate/chat/podcastScript/generateImage/…),由 `services/pricing.ts` 注册表约束。

## 衍生视图(sql/043)

- `identity_map`:anon_id ↔ user_id(来自 signup_success);
- `user_360`:每用户一行全景(来源/激活/活跃/消费/档位/付费)——只在 SQL editor/service role 可读,已对 anon/authenticated revoke。

## 报表文件

- `sql/_audit/weekly_funnel.sql` — 周度:事件×来源 / 注册×首触 / 激活 / 付费;
- `sql/_audit/cohort_retention.sql` — 注册周队列 × 周活跃留存矩阵。
