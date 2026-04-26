# iPhone 语音入口设计

目标：你在 iPhone 上说一段碎片化内容，系统把文本送到助理的 Inbox，稍后在电脑或手机上核对计划。

## MVP 快捷指令

1. 打开 iPhone 的“快捷指令”。
2. 新建快捷指令，例如命名为“记录给语音助理”。
3. 添加“听写文本”动作，语言选择中文。
4. 添加“获取 URL 内容”动作。
5. URL 填助理的手机收集入口。
6. 方法选择 `POST`，请求体选择 JSON。
7. JSON 字段使用：

```json
{
  "text": "听写文本"
}
```

## 现在本地试用

确保 iPhone 和电脑连接同一个 Wi-Fi。优先使用这台 Mac 的本地域名：

```text
http://MacBook-Pro-k1-8.local:8787/api/mobile-intake
```

`/api/mobile-intake` 是当前快捷指令已使用的兼容入口。这个底层能力的通用入口也可以写成：

```text
http://MacBook-Pro-k1-8.local:8787/api/voice-intake
```

iPhone 不能访问电脑自己的 `localhost`，所以不要在手机快捷指令里填 `http://localhost:8787`。如果 `.local` 地址在某个网络里不可用，可以改用当前局域网 IP；电脑启动脚本窗口会打印这个地址，也可以在电脑终端运行：

```bash
ipconfig getifaddr en0
```

然后把 URL 换成：

```text
http://192.168.31.129:8787/api/mobile-intake
```

## 快捷指令字段设置

在“获取 URL 内容”里：

- 方法：`POST`
- 请求体：`JSON`
- 新增字段：`text`
- `text` 的值：选择前一步的“听写文本”

发送成功后，快捷指令会收到类似结果：

```json
{
  "ok": true,
  "message": "已收到语音录入，稍后可在助理页面核对。",
  "summary": "识别到 2 条内容，其中 1 条带有明确时间。"
}
```

电脑端打开 `http://localhost:8787`，在“手机录入记录”区域点“刷新”，就能看到 iPhone 发来的内容。

## 推荐确认方式

快捷指令只负责把听写文本交给本地服务。服务会先做语义识别：明确能成为日历的直接写 Google Calendar；不能稳定成为日历的写入 Apple Reminders 的“语音助理待处理”清单。
