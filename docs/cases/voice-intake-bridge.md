# Case: iPhone Voice Intake Bridge

## 定位

这是一个底层输入能力，不属于某一个具体业务功能。它负责把 iPhone/Siri 的语音听写转成文本，并稳定送到本地或云端服务的 Inbox。日历助理、提醒事项助理、问题收集箱、灵感记录、会议纪要入口都可以复用这个能力。

## 已验证链路

```text
iPhone Siri / 快捷指令
-> 听写文本
-> 获取 URL 内容
-> POST JSON
-> 本地 Node 服务
-> JSONL Inbox
-> Web 页面刷新查看
```

本次已实测成功：

```text
下周一下午4:30跟李总喝茶
```

服务端收到了 `iphone-shortcuts` 来源、`application/json` 请求，并成功解析为计划草稿。

## 快捷指令配置

动作 1：

```text
听写文本
语言：中文（中国）
停止聆听：暂停之后
```

动作 2：

```text
获取 URL 内容
URL：http://电脑局域网IP:8787/api/mobile-intake
方法：POST
请求体：JSON
字段：text = 听写的文本
```

当前为了兼容已建好的快捷指令，继续保留 `/api/mobile-intake`。更通用的新名字是：

```text
/api/voice-intake
```

两者行为一致。

## 服务端接口

### POST /api/voice-intake

推荐格式：

```json
{
  "text": "明天下午三点提醒我给客户发方案"
}
```

兼容格式：

- `POST application/json`，字段可为 `text`、`dictation`、`content`、`value`
- `POST application/x-www-form-urlencoded`
- `POST text/plain`
- `GET /api/voice-intake?text=测试`，用于 Safari 连通性测试

### GET /api/voice-inbox

返回最近 20 条语音录入记录。为了兼容旧页面，`/api/mobile-inbox` 也会返回同一份数据。

## 存储

新数据写入：

```text
data/voice-intake-inbox.jsonl
```

旧数据兼容读取：

```text
data/mobile-inbox.jsonl
```

## 设计原则

- 快捷指令只做采集，不做业务判断。
- 语音入口只保证收到原文、记录来源、返回确认。
- 业务分析可以由上层消费者完成，例如日历/提醒功能把文本拆成日程和提醒。
- 不直接写日历，先进入 Inbox，等待用户核对。
- 本地调试用局域网 IP，正式使用应部署到 HTTPS 私有服务。

## 下一步

- 加一个共享密钥，避免局域网内其他设备误写入。
- 支持快捷指令回显“收到：标题 + 时间”。
- 给每条 voice intake 加 `status`：new、reviewed、confirmed、discarded。
- 将语音入口抽成独立模块，供其他项目复用。
