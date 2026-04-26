# Google Calendar 同步设计

## 数据映射

确认后的计划项会映射成 Google Calendar 事件：

```json
{
  "summary": "事项标题",
  "description": "原始语音内容、助理分析备注、创建来源",
  "start": {
    "dateTime": "2026-04-24T15:00:00+08:00",
    "timeZone": "Asia/Manila"
  },
  "end": {
    "dateTime": "2026-04-24T15:30:00+08:00",
    "timeZone": "Asia/Manila"
  },
  "reminders": {
    "useDefault": false,
    "overrides": [
      {
        "method": "popup",
        "minutes": 10
      }
    ]
  }
}
```

重复日程会额外写入 Google Calendar `recurrence` 字段，例如“每天早上 8 点半练 15 分钟的口语”会生成一个 15 分钟事件，并带上类似 `RRULE:FREQ=DAILY` 的重复规则；如果语音里说明“接下来一个月”，会附加 `COUNT` 限制次数。

全天事项会使用 Google Calendar 的 `date` 字段，而不是 `dateTime`。例如“今天是我妈的生日”会生成今天的全天事件，不要求补充具体几点。

## OAuth 权限

第一版只需要创建用户自己的日历事件，使用较窄的 Calendar Events 权限。配置项放在 `.env`：

```text
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_REDIRECT_URI=http://localhost:8787/auth/google/callback
GOOGLE_CALENDAR_ID=primary
OPENAI_API_KEY=
OPENAI_API_BASE=https://openrouter.ai/api/v1
OPENAI_MODEL=deepseek/deepseek-v3.2
```

配置后打开：

```text
http://localhost:8787/auth/google/start
```

完成授权后，语音入口会自动把明确日期和时间的事项写入 Google Calendar；配置 `OPENAI_API_KEY` 后会优先由模型做语义识别。不明确或不适合直接写日历的事项会进入 Apple Reminders 的 `语音助理待处理` 清单，而不是硬塞进日历。

## 写入失败重试

如果 Google Calendar 写入时遇到网络超时、`fetch failed`、429 或 5xx 这类临时错误，事项会进入本地重试队列：

```text
data/calendar-retry-queue.json
```

服务启动后会自动扫描历史失败日志并定时重试。也可以手动触发：

```text
POST http://localhost:8787/api/calendar/retry-now
GET  http://localhost:8787/api/calendar/retry-queue
```

可通过环境变量调整重试行为：

```text
CALENDAR_RETRY_INTERVAL_MS=60000
CALENDAR_RETRY_MAX_ATTEMPTS=8
```

## 非日历分支

语义解析后，如果事项没有可执行的 ISO 日期时间，例如“下周找一天看李总”，或只是想法/问题，例如“我在思考如何把口播稿转成克隆声音的 GPS 语音文件”，系统会创建 Apple Reminders：

```text
语音助理待处理
```

标题会被压缩成可处理短标题，例如：

```text
待确认：看李总
待整理：口播稿转克隆声音GPS语音文件
```

Reminders 写入失败会进入：

```text
data/reminder-retry-queue.json
```

也可以手动查看或重试：

```text
POST http://localhost:8787/api/reminders/retry-now
GET  http://localhost:8787/api/reminders/retry-queue
```

可通过环境变量调整清单名和重试行为：

```text
REMINDERS_LIST_NAME=语音助理待处理
REMINDER_RETRY_INTERVAL_MS=60000
REMINDER_RETRY_MAX_ATTEMPTS=8
```

## iPhone Calendar 同步

iPhone 设置中添加 Google 日历账号后，Apple Calendar 会显示 Google Calendar 事件。项目只写 Google Calendar，不单独写 iCloud Calendar，这样可以减少双写冲突。

## 后续实现清单

- `/auth/google/start`：跳转 Google OAuth。
- `/auth/google/callback`：保存 refresh token。
- `/api/calendars`：读取可写日历列表。
- `/api/confirm`：对每个确认项调用 Google Calendar `events.insert()`。
- 本地保存 Google event id，支持修改、撤销和避免重复创建。
