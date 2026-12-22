# Dola Work 订阅 → magpie 模型（纯 HTTP，不唤起 App）

把 Dola Work（Dola，原 Cici）的订阅额度变成 magpie 网关上的一组模型。登录一次之后，
Claude Code、Codex、OpenCode 或任何走 OpenAI 兼容接口的客户端都能直接调用。

**不用装客户端、不用开 App。** 模型调用、模型菜单全部走 HTTP（额度接口海外版不提供，见下）。
登录用浏览器扫码或粘贴 Cookie 即可。

改造自 [miaocell/magpie-doubao-work-auth](https://github.com/miaocell/magpie-doubao-work-auth)（MIT）。

## 与上游的差异

- 域名：`www.dola.com`（上游是 `www.doubao.com`）。
- `aid`：`495671`（上游 `497858`），Dola 的对话应用。
- 客户端数据目录：`Cici` / `Dola`（上游 `Doubao` / `DoubaoWork`）。
- 浏览器登录：打开 `www.dola.com/chat/`，按 `dola.com` 抓 Cookie。
- `maxConcurrency`：5（上游 1）。插件内部对同一账号仍有 `ConversationLease` 保护，
  并发不会直接打到上游会话上。
- 对 `region` / `sys_region` 不再透传 `launch.country`（实测会与出口 IP 冲突）。

## 安装与登录

```sh
git clone https://github.com/gpboyer2/magpie-dola-http.git
magpie plugin add ./magpie-dola-http
magpie plugin login dola
magpie provider test dola
```

登录选「用浏览器登录 Dola（自动抓取）」，在弹出的窗口里登录一次即可。

## 已知问题

- 额度：`/alice/commerce/sale/subscription/quota/summary/` 在 dola.com 返回 404，海外版没有
  订阅额度接口，卡片显示「无额度接口」而不是「稍后重试」；模型调用不受影响。
- 对话请求目前会被上游回「当前服务访问频繁，请稍后重试」；登录、模型列表（19 个）正常。
  `/chat/completion` 的路径和 SSE 形态与豆包一致，卡在请求参数的最后一层，待对齐。

## 许可

MITNC-1.0（MIT + NO CLAUDE），保留上游版权。
