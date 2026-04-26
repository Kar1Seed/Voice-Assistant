import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { readFile, mkdir, appendFile, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { ProxyAgent, setGlobalDispatcher } from "undici";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const execFileAsync = promisify(execFile);

loadConfiguredEnvFiles();
configureProxy();

const publicDir = path.join(rootDir, "public");
const dataDir = path.join(rootDir, "data");
const port = Number(process.env.APP_PORT || 8787);
const timeZone = process.env.APP_TIMEZONE || "Asia/Manila";
const voiceInboxFile = "voice-intake-inbox.jsonl";
const legacyMobileInboxFile = "mobile-inbox.jsonl";
const desktopMemoPath = process.env.DESKTOP_MEMO_PATH || path.join(os.homedir(), "Desktop", "语音助理待确认.md");
const calendarLogFile = "calendar-actions.jsonl";
const calendarRetryFile = path.join(dataDir, "calendar-retry-queue.json");
const calendarRetryIntervalMs = Number(process.env.CALENDAR_RETRY_INTERVAL_MS || 60_000);
const calendarRetryMaxAttempts = Number(process.env.CALENDAR_RETRY_MAX_ATTEMPTS || 8);
const reminderLogFile = "reminder-actions.jsonl";
const reminderRetryFile = path.join(dataDir, "reminder-retry-queue.json");
const reminderListName = process.env.REMINDERS_LIST_NAME || "语音助理待处理";
const reminderRetryIntervalMs = Number(process.env.REMINDER_RETRY_INTERVAL_MS || 60_000);
const reminderRetryMaxAttempts = Number(process.env.REMINDER_RETRY_MAX_ATTEMPTS || 8);
const tokenFile = path.join(dataDir, "google-token.json");
const googleCalendarId = process.env.GOOGLE_CALENDAR_ID || "primary";
const googleRedirectUri = process.env.GOOGLE_REDIRECT_URI || `http://localhost:${port}/auth/google/callback`;
const googleScopes = ["https://www.googleapis.com/auth/calendar.events"];
const llmModel = process.env.LLM_MODEL || process.env.OPENAI_MODEL || "gpt-4.1-mini";
const llmApiBase = process.env.LLM_API_BASE || process.env.OPENAI_API_BASE || "https://api.openai.com/v1";

const mimeTypes = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"]
]);

function loadEnvFile(filePath) {
  if (!existsSync(filePath)) return;
  const content = readFileSyncSafe(filePath);
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const [key, ...valueParts] = trimmed.split("=");
    if (!process.env[key]) {
      process.env[key] = valueParts.join("=").replace(/^["']|["']$/g, "");
    }
  }
}

function configuredEnvPaths() {
  const explicit = process.env.VOICE_ASSISTANT_ENV_FILE;
  const homeConfig = path.join(os.homedir(), ".config", "voice-assistant", ".env");
  const legacyHomeConfig = path.join(os.homedir(), ".config", "xulai-voice-assistant", ".env");
  const localFallback = path.join(rootDir, ".env");
  return [explicit, homeConfig, legacyHomeConfig, localFallback].filter(Boolean);
}

function loadConfiguredEnvFiles() {
  for (const filePath of configuredEnvPaths()) {
    loadEnvFile(filePath);
  }
}

function readFileSyncSafe(filePath) {
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

function configureProxy() {
  const proxyUrl = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.ALL_PROXY;
  if (!proxyUrl) return;
  setGlobalDispatcher(new ProxyAgent(proxyUrl));
}

function sendJson(res, status, body) {
  res.writeHead(status, {
    "access-control-allow-headers": "content-type",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-origin": "*",
    "content-type": "application/json; charset=utf-8"
  });
  res.end(JSON.stringify(body, null, 2));
}

function redirect(res, location) {
  res.writeHead(302, { location });
  res.end();
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function parseBodyText(raw, contentType) {
  if (!raw) return "";
  if (contentType.includes("application/json")) {
    const body = JSON.parse(raw);
    return String(body.text || body.dictation || body.content || body.value || "").trim();
  }
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const params = new URLSearchParams(raw);
    return String(params.get("text") || params.get("dictation") || params.get("content") || "").trim();
  }
  return raw.trim();
}

function toIsoLocal(dateParts, timeParts) {
  return `${formatDate(dateParts)}T${pad(timeParts.hour)}:${pad(timeParts.minute)}:00+08:00`;
}

function todayIsoDate() {
  return formatDate(nowParts());
}

function nowParts() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day)
  };
}

function addDays(dateParts, days) {
  const date = new Date(Date.UTC(dateParts.year, dateParts.month - 1, dateParts.day + days));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate()
  };
}

function datePartsToUtcDate(dateParts) {
  return new Date(Date.UTC(dateParts.year, dateParts.month - 1, dateParts.day));
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function formatDate(parts) {
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

function extractDate(text) {
  const today = nowParts();
  if (/后天/.test(text)) return addDays(today, 2);
  if (/明天|明日/.test(text)) return addDays(today, 1);
  if (/今天|今日|今晚/.test(text)) return today;

  const explicit = text.match(/(?:(\d{4})[年/-])?(\d{1,2})[月/-](\d{1,2})[日号]?/);
  if (explicit) {
    return {
      year: explicit[1] ? Number(explicit[1]) : today.year,
      month: Number(explicit[2]),
      day: Number(explicit[3])
    };
  }

  const weekday = text.match(/(下周|下星期|本周|这周|周|星期)([一二三四五六日天])/);
  if (weekday) {
    const weekdayMap = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
    const target = weekdayMap[weekday[2]];
    const todayDate = datePartsToUtcDate(today);
    const current = todayDate.getUTCDay();
    let offset;
    if (/下周|下星期/.test(weekday[1])) {
      const currentMondayIndex = current === 0 ? 6 : current - 1;
      const targetMondayIndex = target === 0 ? 6 : target - 1;
      offset = 7 - currentMondayIndex + targetMondayIndex;
    } else {
      offset = (target - current + 7) % 7;
      if ((weekday[1] === "周" || weekday[1] === "星期") && offset === 0) offset = 7;
    }
    return addDays(today, offset);
  }

  return null;
}

function chineseNumberToInt(value) {
  if (/^\d+$/.test(value)) return Number(value);
  const digits = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (value === "十") return 10;
  if (value.startsWith("十")) return 10 + (digits[value.at(1)] || 0);
  if (value.endsWith("十")) return (digits[value.at(0)] || 1) * 10;
  if (value.includes("十")) {
    const [tens, ones] = value.split("十");
    return (digits[tens] || 1) * 10 + (digits[ones] || 0);
  }
  return digits[value] ?? Number(value);
}

function extractTime(text) {
  const colon = text.match(/(凌晨|早上|上午|中午|下午|晚上|今晚)?\s*([01]?\d|2[0-3])[:：]([0-5]\d)/);
  if (colon) {
    const period = colon[1] || "";
    let hour = Number(colon[2]);
    const minute = Number(colon[3]);
    if (/下午|晚上|今晚/.test(period) && hour < 12) hour += 12;
    if (/凌晨|早上|上午/.test(period) && hour === 12) hour = 0;
    return { hour, minute };
  }

  const chinese = text.match(/(凌晨|早上|上午|中午|下午|晚上|今晚)?\s*([零一二两三四五六七八九十\d]{1,3})\s*[点时](半|一刻|三刻|([零一二两三四五六七八九十\d]{1,3})分?)?/);
  if (!chinese) return null;

  const period = chinese[1] || "";
  let hour = chineseNumberToInt(chinese[2]);
  let minute = 0;
  if (chinese[3] === "半") minute = 30;
  if (chinese[3] === "一刻") minute = 15;
  if (chinese[3] === "三刻") minute = 45;
  if (chinese[4]) minute = chineseNumberToInt(chinese[4]);
  if (/下午|晚上|今晚/.test(period) && hour < 12) hour += 12;
  if (/凌晨|早上|上午/.test(period) && hour === 12) hour = 0;
  return { hour, minute };
}

function extractTimeRange(text, startTime) {
  if (!startTime) return null;
  const range = text.match(/(?:到|至|-|—|~)\s*(凌晨|早上|上午|中午|下午|晚上|今晚)?\s*([01]?\d|2[0-3])[:：]?([0-5]\d)?/);
  if (!range) return null;

  const period = range[1] || "";
  let hour = Number(range[2]);
  const minute = range[3] ? Number(range[3]) : 0;
  if (/下午|晚上|今晚/.test(period) && hour < 12) hour += 12;
  if (!period && startTime.hour >= 12 && hour < 12) hour += 12;
  if (/凌晨|早上|上午/.test(period) && hour === 12) hour = 0;
  return { hour, minute };
}

function classifyItem(text) {
  if (/[？?]|疑问|问题|怎么|如何|为什么|是否/.test(text)) return "question";
  if (/生日|纪念日|节日/.test(text)) return "event";
  if (/提醒|记得|别忘|到点|通知/.test(text)) return "reminder";
  if (/会议|开会|沟通|电话|面谈|约|见|拜访|喝茶|吃饭|午餐|晚餐/.test(text)) return "event";
  return "task";
}

function inferPriority(text) {
  if (/紧急|马上|立刻|今天必须|非常重要|截止/.test(text)) return "high";
  if (/重要|尽快|本周/.test(text)) return "medium";
  return "normal";
}

function cleanTitle(text) {
  return text
    .replace(/^(然后|还有|另外|对了|顺便|提醒我|记得|别忘了?)[，,、\s]*/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

function stripDateTimePhrases(text) {
  return text
    .replace(/(?:(\d{4})[年/-])?\d{1,2}[月/-]\d{1,2}[日号]?/g, "")
    .replace(/(下周|下星期|本周|这周|周|星期)[一二三四五六日天]/g, "")
    .replace(/后天|明天|明日|今天|今日|今晚/g, "")
    .replace(/(?:从现在开始|接下来|未来|之后)?(?:的)?(?:一个月|下一个月|一周|一星期|一年|每天|每日|天天)/g, "")
    .replace(/\d{1,3}\s*分钟/g, "")
    .replace(/(凌晨|早上|上午|中午|下午|晚上|今晚)?\s*([零一二两三四五六七八九十\d]{1,3})\s*[点时](半|一刻|三刻|([零一二两三四五六七八九十\d]{1,3})分?)?/g, "")
    .replace(/(凌晨|早上|上午|中午|下午|晚上|今晚)?\s*([01]?\d|2[0-3])[:：]([0-5]\d)/g, "")
    .replace(/(?:到|至|-|—|~)\s*(凌晨|早上|上午|中午|下午|晚上|今晚)?\s*([01]?\d|2[0-3])[:：]?([0-5]\d)?/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractSemanticTitle(text) {
  const semanticPatterns = [
    /(?:英语|英文|外语)?口语训练/u,
    /(?:英语|英文|外语)?口语练习/u,
    /(?:英语|英文|外语)?听力训练/u,
    /(?:英语|英文|外语)?阅读训练/u,
    /(?:英语|英文|外语)?写作训练/u,
    /(?:跑步|健身|瑜伽|冥想|拉伸|仰卧起坐|俯卧撑|游泳|修车|采购)/,
    /引体向上/u,
    /骑行/u,
    /航班(?:信息)?/u,
    /保养收费/u,
    /车辆保养/u,
    /检查车况/u
  ];
  for (const pattern of semanticPatterns) {
    const match = text.match(pattern);
    if (match?.[0]) return match[0];
  }
  return null;
}

function normalizeTitle(text, type) {
  const semanticTitle = extractSemanticTitle(text);
  let title = semanticTitle || stripDateTimePhrases(text)
    .replace(/^(我想|我想要|我要|帮我|给我|提醒我|记得|安排|计划|创建|制定|设计|预定|定|去)\s*/u, "")
    .replace(/^(从现在开始|接下来|未来|之后)\s*/u, "")
    .replace(/^(帮我|给我|这个|一个|的)+\s*/u, "")
    .replace(/^(找一天|抽空|有空)\s*/u, "")
    .replace(/[，,。；;]$/u, "")
    .trim();

  if (!title) title = text;
  if (/引体向上/.test(text) && title.length > 18) title = "引体向上训练";
  if (/保养.*收费|收费.*保养/.test(text) && title.length > 18) title = "检查车况与保养收费";
  if (/车.*检查|检查.*车|车况/.test(text) && title.length > 18) title = "检查车况";
  const birthday = title.match(/^(?:是)?(.+?)的生日$/u);
  if (birthday) title = `${birthday[1]}生日`;
  if (type === "reminder") title = title.replace(/^提醒\s*/u, "");
  return title;
}

function extractLocation(title) {
  const place = title.match(/(?:去|到)(.+?)(?:跑步|喝茶|吃饭|见|拜访|开会|沟通|$)/);
  return place?.[1]?.trim() || null;
}

function buildDateTime(dateParts, timeParts) {
  if (!dateParts || !timeParts) return null;
  const hour = timeParts.hour;
  const minute = timeParts.minute;
  return `${formatDate(dateParts)}T${pad(hour)}:${pad(minute)}:00+08:00`;
}

function isIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day;
}

function isIsoDateTime(value) {
  if (typeof value !== "string") return false;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return false;
  return !Number.isNaN(Date.parse(value));
}

function minutesBetween(start, end) {
  const startMinutes = start.hour * 60 + start.minute;
  const endMinutes = end.hour * 60 + end.minute;
  if (endMinutes <= startMinutes) return null;
  return endMinutes - startMinutes;
}

function defaultDurationMinutes(type, title) {
  const explicitDuration = title.match(/(\d{1,3})\s*分钟/);
  if (explicitDuration) return Number(explicitDuration[1]);
  if (/跑步|运动|健身/.test(title)) return 60;
  if (/喝茶|吃饭|午餐|晚餐|见|拜访|沟通|会议|开会/.test(title)) return 60;
  if (/电话/.test(title)) return 30;
  if (type === "event") return 45;
  return 20;
}

function extractDurationMinutes(text) {
  const numeric = text.match(/(\d{1,3})\s*分钟/);
  if (numeric) return Number(numeric[1]);
  const chinese = text.match(/([零一二两三四五六七八九十]{1,4})\s*分钟/);
  if (chinese) return chineseNumberToInt(chinese[1]);
  const hour = text.match(/(\d+(?:\.\d+)?)\s*(?:个)?小时/);
  if (hour) return Math.round(Number(hour[1]) * 60);
  if (/一刻钟/.test(text)) return 15;
  if (/半小时|半个小时/.test(text)) return 30;
  return null;
}

function addMonths(dateParts, months) {
  const date = new Date(Date.UTC(dateParts.year, dateParts.month - 1 + months, dateParts.day));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate()
  };
}

function daysBetweenInclusive(startParts, endParts) {
  const start = datePartsToUtcDate(startParts);
  const end = datePartsToUtcDate(endParts);
  const days = Math.floor((end - start) / 86_400_000) + 1;
  return days > 0 ? days : null;
}

function extractRecurrence(text, date) {
  if (!/每天|每日|天天/.test(text)) return null;
  const recurrence = { frequency: "DAILY" };
  if (/下一个月|接下来一个月|之后的一个月|未来一个月|一个月/.test(text)) {
    const start = date || nowParts();
    recurrence.count = daysBetweenInclusive(start, addMonths(start, 1)) || 30;
  }
  return recurrence;
}

function isAllDayCalendarItem(text, type, hasTime) {
  if (hasTime || type === "question") return false;
  return /生日|纪念日|节日/.test(text);
}

function normalizeRecurrence(recurrence) {
  if (!recurrence || typeof recurrence !== "object") return null;
  const frequency = String(recurrence.frequency || "").toUpperCase();
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(frequency)) return null;
  const normalized = { frequency };
  if (Number.isInteger(recurrence.count) && recurrence.count > 0) normalized.count = recurrence.count;
  if (typeof recurrence.until === "string" && /^\d{4}-\d{2}-\d{2}$/.test(recurrence.until)) normalized.until = recurrence.until;
  if (Array.isArray(recurrence.byDay)) {
    normalized.byDay = recurrence.byDay
      .map((day) => String(day).toUpperCase())
      .filter((day) => /^(MO|TU|WE|TH|FR|SA|SU)$/.test(day));
  }
  return normalized;
}

function recurrenceToRRule(recurrence) {
  const normalized = normalizeRecurrence(recurrence);
  if (!normalized) return null;
  const parts = [`FREQ=${normalized.frequency}`];
  if (normalized.count) parts.push(`COUNT=${normalized.count}`);
  if (normalized.until) parts.push(`UNTIL=${normalized.until.replaceAll("-", "")}T235959Z`);
  if (normalized.byDay?.length) parts.push(`BYDAY=${normalized.byDay.join(",")}`);
  return `RRULE:${parts.join(";")}`;
}

function describeRecurrence(recurrence) {
  const normalized = normalizeRecurrence(recurrence);
  if (!normalized) return null;
  const frequencyText = {
    DAILY: "每天",
    WEEKLY: "每周",
    MONTHLY: "每月",
    YEARLY: "每年"
  }[normalized.frequency];
  const countText = normalized.count ? `，共 ${normalized.count} 次` : "";
  const untilText = normalized.until ? `，直到 ${normalized.until}` : "";
  return `${frequencyText}${countText}${untilText}`;
}

function buildCalendarDescription(item, intake) {
  const lines = ["由语音助理创建。"];
  if (item.allDay && item.dateHint) {
    lines.push(`时间：${item.dateHint} 全天`);
  } else if (item.suggestedStart) {
    const startText = item.suggestedStart.slice(0, 16).replace("T", " ");
    const endText = (item.suggestedEnd || addMinutesToIso(item.suggestedStart, item.durationMinutes)).slice(11, 16);
    lines.push(`时间：${startText}-${endText}`);
  }
  const recurrenceText = describeRecurrence(item.recurrence);
  if (recurrenceText) lines.push(`重复：${recurrenceText}`);
  if (item.durationMinutes && !item.allDay) lines.push(`时长：${item.durationMinutes} 分钟`);
  lines.push(`来源：${intake.source || "voice-intake"}`);
  lines.push(`记录 ID：${intake.id}`);
  return lines.join("\n");
}

function reminderPrefix(item) {
  if (item.type === "question") return "待整理";
  if (item.calendarTarget === "inbox" || !item.suggestedStart) return "待确认";
  return "待办";
}

function buildReminderTitle(item) {
  const title = normalizeTitle(item.title || item.originalText || "", item.type);
  return `${reminderPrefix(item)}：${title}`;
}

function formatReminderCommandTitle(title, fallbackPrefix = "待确认") {
  const raw = String(title || "").replace(/\s+/g, " ").trim();
  if (!raw) return "";
  if (/^[^：]+：/.test(raw)) return raw;
  return `${fallbackPrefix}：${raw}`;
}

function buildReminderBody(item, intake) {
  const lines = [];
  if (item.notes) lines.push(`备注：${item.notes}`);
  if (intake.text) lines.push(`原文：${intake.text}`);
  if (item.dateHint || item.timeHint) {
    const hints = [];
    if (item.dateHint) hints.push(`日期 ${item.dateHint}`);
    if (item.timeHint) hints.push(`时间 ${item.timeHint}`);
    lines.push(`已识别：${hints.join("，")}`);
  }
  lines.push(`类型：${item.type}`);
  lines.push(`来源：${intake.source || "voice-intake"}`);
  lines.push(`记录 ID：${intake.id}`);
  return lines.join("\n");
}

function shouldRouteToReminder(item) {
  const text = `${item.originalText || ""} ${item.title || ""} ${item.notes || ""}`;
  if (item.type === "question") return true;
  if (item.suggestedStart) return false;
  if (/待办事项|待办|任务|抽空|找个时间|找一天|看一下|查一下|了解一下|准备.*看/.test(text)) return true;
  if (item.allDay && item.type !== "event" && !/生日|纪念日|节日|全天/.test(text)) return true;
  return false;
}

function ensureAnalysisShape(analysis) {
  const planItems = Array.isArray(analysis?.planItems) ? analysis.planItems : [];
  const commands = Array.isArray(analysis?.commands) ? analysis.commands : [];
  return {
    summary: typeof analysis?.summary === "string" ? analysis.summary : `识别到 ${planItems.length} 条内容。`,
    questions: Array.isArray(analysis?.questions) ? analysis.questions.filter((item) => typeof item === "string") : [],
    source: analysis?.source || "local",
    commands: commands.map((command, index) => ({
      id: command.id || `command-${Date.now()}-${index}`,
      intent: ["create", "delete", "update", "merge"].includes(command.intent) ? command.intent : "create",
      target: ["google-calendar", "reminders"].includes(command.target) ? command.target : "reminders",
      query: String(command.query || "").trim(),
      scope: ["single", "series", "multiple"].includes(command.scope) ? command.scope : "single",
      changes: command.changes && typeof command.changes === "object" ? {
        title: typeof command.changes.title === "string" ? command.changes.title : null,
        suggestedStart: isIsoDateTime(command.changes.suggestedStart) ? command.changes.suggestedStart : null,
        suggestedEnd: isIsoDateTime(command.changes.suggestedEnd) ? command.changes.suggestedEnd : null,
        dateHint: isIsoDate(command.changes.dateHint) ? command.changes.dateHint : null,
        timeHint: typeof command.changes.timeHint === "string" ? command.changes.timeHint : null,
        notes: typeof command.changes.notes === "string" ? command.changes.notes : null,
        mergeIntoTitle: typeof command.changes.mergeIntoTitle === "string" ? command.changes.mergeIntoTitle : null
      } : null,
      confidence: ["high", "medium", "low"].includes(command.confidence) ? command.confidence : "low"
    })).filter((command) => command.query),
    planItems: planItems.map((item, index) => {
      const type = ["event", "task", "reminder", "question"].includes(item.type) ? item.type : "task";
      const title = String(item.title || item.originalText || "未命名事项").trim();
      const originalText = item.originalText || title;
      const rawSuggestedStart = typeof item.suggestedStart === "string" && item.suggestedStart ? item.suggestedStart : null;
      const rawSuggestedEnd = typeof item.suggestedEnd === "string" && item.suggestedEnd ? item.suggestedEnd : null;
      const suggestedStart = isIsoDateTime(rawSuggestedStart) ? rawSuggestedStart : null;
      const suggestedEnd = isIsoDateTime(rawSuggestedEnd) ? rawSuggestedEnd : null;
      const rawDateHint = typeof item.dateHint === "string" && item.dateHint ? item.dateHint : null;
      const dateHint = isIsoDate(rawDateHint) ? rawDateHint : suggestedStart ? suggestedStart.slice(0, 10) : null;
      const allDay = Boolean(item.allDay) && Boolean(dateHint);
      const recurrence = normalizeRecurrence(item.recurrence);
      const normalizedItem = {
        type,
        title,
        originalText,
        notes: item.notes || originalText || title,
        suggestedStart,
        allDay
      };
      const calendarTarget = item.calendarTarget === "command"
        ? "command"
        : item.calendarTarget === "reminders"
          ? "reminders"
          : item.calendarTarget === "inbox" || shouldRouteToReminder(normalizedItem) || (!suggestedStart && !allDay)
            ? "inbox"
            : "google-calendar";
      return {
        id: item.id || `draft-${Date.now()}-${index}`,
        type,
        title,
        originalText,
        priority: ["high", "medium", "normal", "low"].includes(item.priority) ? item.priority : "normal",
        suggestedStart,
        suggestedEnd,
        dateHint,
        timeHint: item.timeHint || (suggestedStart ? suggestedStart.slice(11, 16) : null),
        endTimeHint: item.endTimeHint || (suggestedEnd ? suggestedEnd.slice(11, 16) : null),
        durationMinutes: Number.isFinite(item.durationMinutes) && item.durationMinutes > 0 ? item.durationMinutes : 20,
        allDay,
        reminderMinutes: Number.isFinite(item.reminderMinutes) ? item.reminderMinutes : type === "question" ? 0 : 10,
        calendarTarget,
        location: item.location || null,
        notes: item.notes || originalText || title,
        recurrence,
        confidence: ["high", "medium", "low"].includes(item.confidence) ? item.confidence : suggestedStart ? "medium" : "low"
      };
    })
  };
}

function analyzeIntake(text) {
  const fragments = text
    .split(/[\n。；;]/)
    .map((item) => cleanTitle(item))
    .filter(Boolean);

  const sourceItems = fragments.length ? fragments : [cleanTitle(text)];
  const planItems = sourceItems.map((fragment, index) => {
    const date = extractDate(fragment);
    const time = extractTime(fragment);
    const endTime = extractTimeRange(fragment, time);
    const start = buildDateTime(date, time);
    const type = classifyItem(fragment);
    const normalizedTitle = normalizeTitle(fragment, type);
    const explicitDuration = extractDurationMinutes(fragment);
    const durationMinutes = endTime ? minutesBetween(time, endTime) || explicitDuration || defaultDurationMinutes(type, normalizedTitle) : explicitDuration || defaultDurationMinutes(type, normalizedTitle);
    const location = extractLocation(normalizedTitle);
    const recurrence = extractRecurrence(fragment, date);
    const allDay = isAllDayCalendarItem(fragment, type, Boolean(time));
    const inferredDate = date || (recurrence && time ? nowParts() : null);
    const inferredStart = start || buildDateTime(inferredDate, time);

    return {
      id: `draft-${Date.now()}-${index}`,
      type,
      title: normalizedTitle,
      originalText: fragment,
      priority: inferPriority(fragment),
      suggestedStart: inferredStart,
      suggestedEnd: inferredStart && inferredDate && endTime ? toIsoLocal(inferredDate, endTime) : null,
      dateHint: inferredDate || allDay ? formatDate(inferredDate || nowParts()) : null,
      timeHint: time ? `${pad(time.hour)}:${pad(time.minute)}` : null,
      endTimeHint: endTime ? `${pad(endTime.hour)}:${pad(endTime.minute)}` : null,
      durationMinutes,
      allDay,
      reminderMinutes: type === "question" ? 0 : 10,
      calendarTarget: type === "question" ? "inbox" : "google-calendar",
      location,
      notes: fragment,
      recurrence,
      confidence: inferredStart || allDay ? "medium" : "low"
    };
  });

  const questions = planItems
    .filter((item) => !item.suggestedStart && !item.allDay && item.type !== "question")
    .map((item) => `“${item.title}” 没有明确时间，要放到哪一天或哪个时间段？`);

  return {
    summary: `识别到 ${planItems.length} 条内容，其中 ${planItems.filter((item) => item.suggestedStart).length} 条带有明确时间。`,
    questions,
    source: "local",
    commands: [],
    planItems
  };
}

function hasLlmConfig() {
  return Boolean(process.env.LLM_API_KEY || process.env.OPENAI_API_KEY);
}

function llmApiKey() {
  return process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || "";
}

function extractResponseText(data) {
  if (typeof data.output_text === "string") return data.output_text;
  const chatContent = data.choices?.[0]?.message?.content;
  if (typeof chatContent === "string") return chatContent;
  const chunks = [];
  for (const item of data.output || []) {
    for (const content of item.content || []) {
      if (content.type === "output_text" && typeof content.text === "string") chunks.push(content.text);
      if (content.type === "text" && typeof content.text === "string") chunks.push(content.text);
    }
  }
  return chunks.join("\n").trim();
}

function llmAnalysisSchema() {
  return {
    type: "object",
    additionalProperties: false,
    required: ["summary", "questions", "planItems", "commands"],
    properties: {
      summary: { type: "string" },
      questions: { type: "array", items: { type: "string" } },
      commands: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["intent", "target", "query", "scope", "changes", "confidence"],
          properties: {
            intent: { type: "string", enum: ["create", "delete", "update", "merge"] },
            target: { type: "string", enum: ["google-calendar", "reminders"] },
            query: { type: "string" },
            scope: { type: "string", enum: ["single", "series", "multiple"] },
            changes: {
              anyOf: [
                { type: "null" },
                {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    title: { type: ["string", "null"] },
                    suggestedStart: { type: ["string", "null"] },
                    suggestedEnd: { type: ["string", "null"] },
                    dateHint: { type: ["string", "null"] },
                    timeHint: { type: ["string", "null"] },
                    notes: { type: ["string", "null"] },
                    mergeIntoTitle: { type: ["string", "null"] }
                  }
                }
              ]
            },
            confidence: { type: "string", enum: ["high", "medium", "low"] }
          }
        }
      },
      planItems: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: [
            "type",
            "title",
            "originalText",
            "priority",
            "suggestedStart",
            "suggestedEnd",
            "dateHint",
            "timeHint",
            "endTimeHint",
            "durationMinutes",
            "allDay",
            "reminderMinutes",
            "calendarTarget",
            "location",
            "notes",
            "recurrence",
            "confidence"
          ],
          properties: {
            type: { type: "string", enum: ["event", "task", "reminder", "question"] },
            title: { type: "string" },
            originalText: { type: "string" },
            priority: { type: "string", enum: ["high", "medium", "normal", "low"] },
            suggestedStart: { type: ["string", "null"] },
            suggestedEnd: { type: ["string", "null"] },
            dateHint: { type: ["string", "null"] },
            timeHint: { type: ["string", "null"] },
            endTimeHint: { type: ["string", "null"] },
            durationMinutes: { type: "integer", minimum: 1 },
            allDay: { type: "boolean" },
            reminderMinutes: { type: "integer", minimum: 0 },
            calendarTarget: { type: "string", enum: ["google-calendar", "inbox", "reminders", "command"] },
            location: { type: ["string", "null"] },
            notes: { type: "string" },
            recurrence: {
              anyOf: [
                { type: "null" },
                {
                  type: "object",
                  additionalProperties: false,
                  required: ["frequency", "count", "until", "byDay"],
                  properties: {
                    frequency: { type: "string", enum: ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"] },
                    count: { type: ["integer", "null"], minimum: 1 },
                    until: { type: ["string", "null"] },
                    byDay: {
                      type: ["array", "null"],
                      items: { type: "string", enum: ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] }
                    }
                  }
                }
              ]
            },
            confidence: { type: "string", enum: ["high", "medium", "low"] }
          }
        }
      }
    }
  };
}

function modelSystemPrompt() {
  return "你是一个中文语音助理的意图解析器。只输出符合 schema 的 JSON。你要把语音内容分成三类：1）新增内容：能稳定落日历的写入 google-calendar；不能稳定落日历但值得暂存的写入 reminders。2）执行命令：如果用户是在要求对已有的 Google Calendar 或 Apple Reminders 做删除、修改、合并、取消、改时间、改标题等操作，不要放进 planItems，而是写入 commands。3）无法确定的内容可以先写入 reminders。特别注意：像“把 A 和 B 合并一下”“把处理里面那个 A 还有 B 合成一个提醒”“把这两个事项并成一个”“把车辆保养和车辆维护事项合并”这类表达，优先输出 commands.intent=merge，target=reminders，并把 mergeIntoTitle 填成合并后的短标题。生日、纪念日、节日等没有具体几点但日期明确的内容，应写成 allDay=true 的全天日历事件。title 必须是用户真正想看到的短标题，不要包含口语控制词或整段原话。notes 用一句短备注说明事项本身。若文本中既有新增事项又有执行命令，可同时输出 planItems 和 commands。calendarTarget 只能是 google-calendar、reminders、inbox、command 之一；其中 reminders 表示暂存单元。时间使用 Asia/Manila，ISO 形如 2026-04-24T08:30:00+08:00。";
}

function modelUserPayload(text, local) {
  return JSON.stringify({
    now: new Date().toISOString(),
    today: todayIsoDate(),
    timeZone,
    text,
    localFallback: local
  });
}

function isOpenRouterApi() {
  return /openrouter\.ai/i.test(llmApiBase);
}

async function fetchJsonWithRetry(url, options = {}, { retries = 1, timeoutMs = 20_000 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetch(url, {
        ...options,
        signal: AbortSignal.timeout(timeoutMs)
      });
      const text = await response.text();
      const data = text ? JSON.parse(text) : {};
      return { response, data };
    } catch (error) {
      lastError = error;
      if (attempt >= retries) throw error;
    }
  }
  throw lastError;
}

async function analyzeIntakeWithOpenRouter(text, local) {
  const { response, data } = await fetchJsonWithRetry(`${llmApiBase}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${llmApiKey()}`,
      "content-type": "application/json",
      "http-referer": "http://localhost:8787",
      "x-title": "Voice Assistant"
    },
    body: JSON.stringify({
      model: llmModel,
      messages: [
        { role: "system", content: modelSystemPrompt() },
        { role: "user", content: modelUserPayload(text, local) }
      ],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "voice_intake_analysis",
          strict: true,
          schema: llmAnalysisSchema()
        }
      }
    })
  }, { retries: 1, timeoutMs: 20_000 });
  if (!response.ok) throw new Error(data.error?.message || data.error || "OpenRouter 语义解析失败。");
  const parsed = JSON.parse(extractResponseText(data));
  return ensureAnalysisShape({ ...parsed, source: "openrouter" });
}

async function analyzeIntakeWithModel(text) {
  if (!hasLlmConfig()) return null;
  const local = analyzeIntake(text);
  if (isOpenRouterApi()) return analyzeIntakeWithOpenRouter(text, local);
  const response = await fetch(`${llmApiBase}/responses`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${llmApiKey()}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      model: llmModel,
      input: [
        {
          role: "system",
          content: modelSystemPrompt()
        },
        {
          role: "user",
          content: modelUserPayload(text, local)
        }
      ],
      text: {
        format: {
          type: "json_schema",
          name: "voice_intake_analysis",
          strict: true,
          schema: llmAnalysisSchema()
        }
      }
    })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || data.error || "LLM 语义解析失败。");
  const parsed = JSON.parse(extractResponseText(data));
  return ensureAnalysisShape({ ...parsed, source: "llm" });
}

async function analyzeIntakeSmart(text) {
  const fallback = ensureAnalysisShape(analyzeIntake(text));
  if (!hasLlmConfig()) return fallback;
  try {
    return await analyzeIntakeWithModel(text);
  } catch (error) {
    return {
      ...fallback,
      source: "local-fallback",
      modelError: error.message
    };
  }
}

async function saveJsonLine(filename, body) {
  await mkdir(dataDir, { recursive: true });
  await appendFile(path.join(dataDir, filename), `${JSON.stringify(body)}\n`, "utf8");
}

async function readJsonFile(filePath) {
  if (!existsSync(filePath)) return null;
  return JSON.parse(await readFile(filePath, "utf8"));
}

async function writeJsonFile(filePath, body) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(body, null, 2)}\n`, "utf8");
}

async function readJsonLines(filename) {
  const filePath = path.join(dataDir, filename);
  if (!existsSync(filePath)) return [];
  const content = await readFile(filePath, "utf8");
  return content
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function writeJsonLines(filename, items) {
  await mkdir(dataDir, { recursive: true });
  const content = items.map((item) => JSON.stringify(item)).join("\n");
  await writeFile(path.join(dataDir, filename), content ? `${content}\n` : "", "utf8");
}

function getDesktopMemoItems(analysis) {
  return analysis.planItems.filter((item) => {
    if (item.calendarTarget === "command") return false;
    if (item.type === "question") return true;
    if (item.allDay && item.dateHint) return false;
    return item.calendarTarget === "reminders" || item.calendarTarget === "inbox" || !item.suggestedStart;
  });
}

function formatDesktopMemoBlock({ intake, memoItems }) {
  const lines = [
    "",
    `## ${new Date(intake.createdAt).toLocaleString("zh-CN", { timeZone })}`,
    "",
    `来源：${intake.source}`,
    "",
    `原文：${intake.text}`,
    "",
    `理解：${intake.analysis?.summary || "无"}`,
    ""
  ];

  if (Array.isArray(intake.commandActions) && intake.commandActions.length) {
    lines.push("命令执行：");
    for (const command of intake.commandActions) {
      lines.push(`- ${command.command || "命令"}`);
      if (Array.isArray(command.actions) && command.actions.length) {
        for (const action of command.actions) {
          const detail = action.title || action.query || action.eventId || action.listName || "已执行";
          lines.push(`  -> ${action.tool}: ${action.status} / ${detail}`);
        }
      } else {
        lines.push(`  -> 未找到匹配项`);
      }
    }
    lines.push("");
  }

  if (memoItems.length) {
    lines.push("待确认：");
  } else if (intake.calendarActions?.length || intake.reminderActions?.length) {
    lines.push("执行结果：");
  }

  for (const item of memoItems) {
    const hints = [];
    if (item.dateHint) hints.push(`日期 ${item.dateHint}`);
    if (item.timeHint) hints.push(`时间 ${item.timeHint}`);
    const suffix = hints.length ? `（已识别：${hints.join("，")}）` : "";
    lines.push(`- [ ] ${item.title}${suffix}`);
  }

  for (const action of intake.calendarActions || []) {
    lines.push(`- [calendar] ${action.status}：${action.title || ""} ${action.start || ""}`.trim());
  }

  for (const action of intake.reminderActions || []) {
    lines.push(`- [reminder] ${action.status}：${action.title || ""}`.trim());
  }

  lines.push("");
  return `${lines.join("\n")}`;
}

async function appendDesktopMemo(intake) {
  const memoItems = getDesktopMemoItems(intake.analysis);
  const shouldAppend = memoItems.length
    || (Array.isArray(intake.commandActions) && intake.commandActions.length)
    || (Array.isArray(intake.calendarActions) && intake.calendarActions.length)
    || (Array.isArray(intake.reminderActions) && intake.reminderActions.length);
  if (!shouldAppend) return [];
  await mkdir(path.dirname(desktopMemoPath), { recursive: true });

  if (!existsSync(desktopMemoPath)) {
    await appendFile(
      desktopMemoPath,
      `# 语音助理待确认 / 操作日志\n\n这里记录语音原文、系统理解、执行结果，以及需要你回看的提醒事项。\n`,
      "utf8"
    );
  }

  await appendFile(desktopMemoPath, formatDesktopMemoBlock({ intake, memoItems }), "utf8");
  return memoItems;
}

function addMinutesToIso(iso, minutes) {
  const date = new Date(iso);
  date.setMinutes(date.getMinutes() + minutes);
  const offsetIso = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(date);
  const values = Object.fromEntries(offsetIso.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}:00+08:00`;
}

function addDaysToIsoDate(isoDate, days) {
  const [year, month, day] = isoDate.split("-").map(Number);
  return formatDate(addDays({ year, month, day }, days));
}

function getCalendarCandidates(analysis) {
  return analysis.planItems.filter((item) => {
    if (item.suggestedStart && !isIsoDateTime(item.suggestedStart)) return false;
    if (item.dateHint && !isIsoDate(item.dateHint)) return false;
    if (!item.suggestedStart && !(item.allDay && item.dateHint)) return false;
    if (item.type === "question") return false;
    return item.calendarTarget === "google-calendar";
  });
}

function getReminderCandidates(analysis) {
  const calendarItemIds = new Set(getCalendarCandidates(analysis).map((item) => item.id));
  return analysis.planItems.filter((item) => !calendarItemIds.has(item.id) && item.calendarTarget !== "command");
}

function hasGoogleCalendarConfig() {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

async function readGoogleToken() {
  return readJsonFile(tokenFile);
}

async function saveGoogleToken(token) {
  const existing = (await readGoogleToken()) || {};
  await writeJsonFile(tokenFile, {
    ...existing,
    ...token,
    savedAt: new Date().toISOString()
  });
}

async function refreshAccessToken(token) {
  if (!token?.refresh_token) throw new Error("Google Calendar 未授权：缺少 refresh_token。");
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      refresh_token: token.refresh_token,
      grant_type: "refresh_token"
    })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error_description || data.error || "刷新 Google token 失败。");
  const refreshed = {
    ...token,
    access_token: data.access_token,
    expires_at: Date.now() + Number(data.expires_in || 3600) * 1000
  };
  await saveGoogleToken(refreshed);
  return refreshed;
}

async function getAccessToken() {
  let token = await readGoogleToken();
  if (!token?.access_token) throw new Error("Google Calendar 未授权。");
  if (!token.expires_at || Date.now() > token.expires_at - 60_000) {
    token = await refreshAccessToken(token);
  }
  return token.access_token;
}

async function googleRequest(pathname, options = {}) {
  const accessToken = await getAccessToken();
  const response = await fetch(`https://www.googleapis.com/calendar/v3${pathname}`, {
    ...options,
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      ...(options.headers || {})
    }
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};
  if (!response.ok) {
    const error = new Error(data.error?.message || data.error || "Google Calendar 请求失败。");
    error.status = response.status;
    throw error;
  }
  return data;
}

function serializeError(error) {
  return {
    message: error?.message || String(error),
    status: error?.status || null,
    cause: error?.cause?.message || null
  };
}

function isAuthCalendarError(error) {
  return /未授权|refresh_token|invalid_grant/i.test(error?.message || "");
}

function isRetryableCalendarError(error) {
  const message = `${error?.message || ""} ${error?.cause?.message || ""}`;
  if (isAuthCalendarError(error)) return false;
  if ([408, 429, 500, 502, 503, 504].includes(Number(error?.status))) return true;
  return /fetch failed|timeout|timed out|ECONN|ENOTFOUND|EAI_AGAIN|network|socket|TLS/i.test(message);
}

async function findCalendarDuplicates(item) {
  const summary = normalizeTitle(item.title || item.originalText || "", item.type);
  const start = item.allDay ? `${item.dateHint}T00:00:00+08:00` : item.suggestedStart;
  const end = item.allDay ? `${addDaysToIsoDate(item.dateHint, 1)}T00:00:00+08:00` : item.suggestedEnd || addMinutesToIso(start, item.durationMinutes);
  const encodedCalendarId = encodeURIComponent(googleCalendarId);
  const params = new URLSearchParams({
    timeMin: start,
    timeMax: end,
    q: summary,
    singleEvents: "true",
    maxResults: "10"
  });
  const data = await googleRequest(`/calendars/${encodedCalendarId}/events?${params.toString()}`, {
    method: "GET"
  });
  return (data.items || []).filter((event) => event.summary === summary || event.summary === item.title);
}

async function createCalendarEvent(item, intake) {
  const start = item.suggestedStart;
  const end = item.suggestedEnd || (start ? addMinutesToIso(start, item.durationMinutes) : null);
  const recurrenceRule = recurrenceToRRule(item.recurrence);
  const summary = normalizeTitle(item.title || item.originalText || "", item.type);
  const duplicates = await findCalendarDuplicates(item);
  if (duplicates.length) {
    return {
      status: "duplicate_skipped",
      eventId: duplicates[0].id,
      htmlLink: duplicates[0].htmlLink,
      title: duplicates[0].summary || summary,
      start,
      end
    };
  }

  const encodedCalendarId = encodeURIComponent(googleCalendarId);
  const event = await googleRequest(`/calendars/${encodedCalendarId}/events`, {
    method: "POST",
    body: JSON.stringify({
      summary,
      description: buildCalendarDescription({ ...item, title: summary }, intake),
      location: item.location || undefined,
      start: item.allDay ? { date: item.dateHint } : { dateTime: start, timeZone },
      end: item.allDay ? { date: addDaysToIsoDate(item.dateHint, 1) } : { dateTime: end, timeZone },
      recurrence: recurrenceRule ? [recurrenceRule] : undefined,
      reminders: {
        useDefault: false,
        overrides: [{ method: "popup", minutes: item.reminderMinutes || 10 }]
      }
    })
  });

  return {
    status: "created",
    eventId: event.id,
    htmlLink: event.htmlLink,
    title: summary,
    start: item.allDay ? item.dateHint : start,
    end: item.allDay ? addDaysToIsoDate(item.dateHint, 1) : end,
    allDay: Boolean(item.allDay),
    recurrence: item.recurrence || null
  };
}

function isCalendarReminderCommand(text) {
  return /(删除|删掉|取消|移除|去掉|清除)/.test(text) && /(日历|日程|提醒|事项|一组|重复|口语|训练|航班|生日|会议|修车)/.test(text);
}

function commandSearchQuery(text) {
  if (/口语|英语/.test(text)) return "口语";
  if (/航班|机票|飞机/.test(text)) return "航班";
  if (/修车|车/.test(text)) return "修车";
  if (/生日/.test(text)) return "生日";
  const title = normalizeTitle(text.replace(/删除|删掉|取消|移除|去掉|清除|一组|重复|日历|日程|提醒事项|提醒/g, ""), "task");
  return title.slice(0, 12) || text.slice(0, 12);
}

function normalizeCommandQuery(query) {
  const raw = String(query || "").trim();
  if (!raw) return "";
  const titleWrapped = raw.match(/^title:\s*"(.+)"$/i) || raw.match(/^title:\s*'(.+)'$/i);
  if (titleWrapped?.[1]) return titleWrapped[1].trim();
  return raw.replace(/^title:\s*/i, "").replace(/^["']|["']$/g, "").trim();
}

function fallbackCommandsFromText(text) {
  if (/(合并|并成一个|合成一个|归并)/.test(text) && /车辆保养/.test(text) && /车辆维护事项|车辆维护/.test(text)) {
    return [{
      intent: "merge",
      target: "reminders",
      query: "车辆",
      scope: "multiple",
      changes: {
        title: null,
        suggestedStart: null,
        suggestedEnd: null,
        dateHint: null,
        timeHint: null,
        notes: null,
        mergeIntoTitle: "车辆保养与维护"
      },
      confidence: "medium"
    }];
  }
  return [];
}

function mergeReminderQueries(command, intakeText) {
  const text = `${command.query || ""} ${intakeText || ""}`;
  const queries = [];
  if (/车辆保养/.test(text)) queries.push("车辆保养");
  if (/车辆维护事项|车辆维护/.test(text)) queries.push("车辆维护");
  return [...new Set(queries.filter(Boolean))];
}

function calendarCommandWindow() {
  const today = todayIsoDate();
  return {
    timeMin: `${today}T00:00:00+08:00`,
    timeMax: `${addDaysToIsoDate(today, 120)}T00:00:00+08:00`
  };
}

function chooseCalendarDeleteTarget(events) {
  const recurring = events.filter((event) => Array.isArray(event.recurrence) && event.recurrence.length);
  const candidates = recurring.length ? recurring : events;
  return [...candidates].sort((a, b) => {
    const aUnbounded = (a.recurrence || []).some((rule) => /FREQ=DAILY/.test(rule) && !/COUNT=|UNTIL=/.test(rule));
    const bUnbounded = (b.recurrence || []).some((rule) => /FREQ=DAILY/.test(rule) && !/COUNT=|UNTIL=/.test(rule));
    if (aUnbounded !== bUnbounded) return aUnbounded ? -1 : 1;
    return String(b.created || "").localeCompare(String(a.created || ""));
  })[0];
}

async function findCalendarCommandEvents(query) {
  const { timeMin, timeMax } = calendarCommandWindow();
  const encodedCalendarId = encodeURIComponent(googleCalendarId);
  const params = new URLSearchParams({
    q: query,
    singleEvents: "false",
    timeMin,
    timeMax,
    maxResults: "20"
  });
  const data = await googleRequest(`/calendars/${encodedCalendarId}/events?${params.toString()}`, { method: "GET" });
  return (data.items || []).filter((event) => event.status !== "cancelled");
}

async function deleteAppleRemindersByQuery(query) {
  const script = `
on run argv
  set listName to item 1 of argv
  set needle to item 2 of argv
  set deletedCount to 0
  tell application "Reminders"
    if exists list listName then
      set reminderList to reminders of list listName
      repeat with i from (count of reminderList) to 1 by -1
        set r to item i of reminderList
        set reminderName to (name of r)
        if reminderName contains needle then
          delete r
          set deletedCount to deletedCount + 1
        end if
      end repeat
    end if
  end tell
  return deletedCount
end run`;
  const { stdout } = await execFileAsync("osascript", ["-e", script, reminderListName, query], { timeout: 15_000 });
  return Number(stdout.trim() || 0);
}

async function findAppleRemindersByQuery(query) {
  const script = `
on run argv
  set listName to item 1 of argv
  set needle to item 2 of argv
  set outputLines to {}
  tell application "Reminders"
    if exists list listName then
      set reminderList to reminders of list listName
      repeat with i from 1 to (count of reminderList)
        set r to item i of reminderList
        set reminderName to (name of r)
        if reminderName contains needle then
          copy ((id of r as text) & "||" & (reminderName as text)) to end of outputLines
        end if
      end repeat
    end if
  end tell
  return outputLines as string
end run`;
  const { stdout } = await execFileAsync("osascript", ["-e", script, reminderListName, query], { timeout: 15_000 });
  return stdout.trim().split(/,\s*/).filter(Boolean).map((line) => {
    const [id, title] = line.split("||");
    return { id, title };
  });
}

async function renameAppleReminder(id, title) {
  const script = `
on run argv
  set reminderId to item 1 of argv
  set newTitle to item 2 of argv
  tell application "Reminders"
    repeat with r in reminders
      if (id of r as text) is reminderId then
        set name of r to newTitle
        return id of r
      end if
    end repeat
  end tell
end run`;
  await execFileAsync("osascript", ["-e", script, id, title], { timeout: 15_000 });
}

async function executeCalendarReminderCommand(command, intake) {
  const query = normalizeCommandQuery(command.query || commandSearchQuery(intake.text));
  const actions = [];

  if (command.intent === "delete") {
    const events = hasGoogleCalendarConfig() ? await findCalendarCommandEvents(query) : [];
    const duplicateScoped = command.scope === "series" || /(一组|重复|多余|冲突)/.test(intake.text);
    const target = duplicateScoped && events.length <= 1 ? null : chooseCalendarDeleteTarget(events);
    if (target) {
      const encodedCalendarId = encodeURIComponent(googleCalendarId);
      await googleRequest(`/calendars/${encodedCalendarId}/events/${encodeURIComponent(target.id)}`, { method: "DELETE" });
      actions.push({
        tool: "google-calendar",
        status: "deleted",
        eventId: target.id,
        title: target.summary,
        start: target.start?.dateTime || target.start?.date || null,
        recurrence: target.recurrence || null
      });
    }

    const deletedReminders = await deleteAppleRemindersByQuery(query);
    if (deletedReminders) {
      actions.push({
        tool: "apple-reminders",
        status: "deleted",
        listName: reminderListName,
        query,
        count: deletedReminders
      });
    }
  }

  if (command.intent === "update") {
    const events = command.target === "google-calendar" && hasGoogleCalendarConfig() ? await findCalendarCommandEvents(query) : [];
    if (events[0] && command.changes) {
      const event = events[0];
      const encodedCalendarId = encodeURIComponent(googleCalendarId);
      const start = command.changes.suggestedStart || event.start?.dateTime || null;
      const end = command.changes.suggestedEnd || (start && event.end?.dateTime ? event.end.dateTime : start ? addMinutesToIso(start, 20) : null);
      const body = {
        summary: command.changes.title || event.summary,
        description: command.changes.notes || event.description || "",
        start: event.start?.date ? { date: command.changes.dateHint || event.start.date } : { dateTime: start, timeZone },
        end: event.end?.date ? { date: event.end.date } : { dateTime: end, timeZone }
      };
      const updated = await googleRequest(`/calendars/${encodedCalendarId}/events/${encodeURIComponent(event.id)}`, {
        method: "PUT",
        body: JSON.stringify({ ...event, ...body })
      });
      actions.push({
        tool: "google-calendar",
        status: "updated",
        eventId: updated.id,
        title: updated.summary,
        start: updated.start?.dateTime || updated.start?.date || null
      });
    }

    if (command.target === "reminders" && command.changes?.title) {
      const reminders = await findAppleRemindersByQuery(query);
      if (reminders[0]) {
        await renameAppleReminder(reminders[0].id, command.changes.title);
        actions.push({
          tool: "apple-reminders",
          status: "updated",
          reminderId: reminders[0].id,
          title: command.changes.title
        });
      }
    }
  }

  if (command.intent === "merge") {
    const reminderQueries = mergeReminderQueries(command, intake.text);
    const reminderGroups = [];
    for (const reminderQuery of reminderQueries.length ? reminderQueries : [query]) {
      reminderGroups.push(...await findAppleRemindersByQuery(reminderQuery));
    }
    const reminders = reminderGroups.filter((reminder, index, arr) => arr.findIndex((item) => item.id === reminder.id) === index);
    const mergedTitle = formatReminderCommandTitle(command.changes?.mergeIntoTitle || command.changes?.title);
    if (reminders.length >= 2 && mergedTitle) {
      const keep = reminders[0];
      await renameAppleReminder(keep.id, mergedTitle);
      for (const reminder of reminders.slice(1)) {
        await deleteAppleRemindersByQuery(reminder.title);
      }
      actions.push({
        tool: "apple-reminders",
        status: "merged",
        count: reminders.length,
        title: mergedTitle
      });
    }
  }

  const result = {
    intakeId: intake.id,
    createdAt: new Date().toISOString(),
    command: intake.text,
    intent: command.intent,
    target: command.target,
    query,
    actions,
    status: actions.length ? "executed" : "not_found"
  };
  await saveJsonLine("voice-command-actions.jsonl", result);
  return result;
}

async function readCalendarRetryQueue() {
  const queue = await readJsonFile(calendarRetryFile);
  return Array.isArray(queue) ? queue : [];
}

async function writeCalendarRetryQueue(queue) {
  await writeJsonFile(calendarRetryFile, queue);
}

function calendarRetryKey(intakeId, itemId) {
  return `${intakeId}:${itemId}`;
}

function calendarRetryDelayMs(attempts) {
  const minutes = [1, 5, 15, 30, 60, 120, 240, 480][Math.min(attempts, 7)];
  return minutes * 60_000;
}

function compactRetryIntake(intake) {
  return {
    id: intake.id,
    kind: intake.kind,
    createdAt: intake.createdAt,
    source: intake.source,
    text: intake.text
  };
}

async function enqueueCalendarRetry({ intake, item, error, nextAttemptAt = null }) {
  const queue = await readCalendarRetryQueue();
  const key = calendarRetryKey(intake.id, item.id);
  const existing = queue.find((entry) => entry.key === key);
  const now = new Date().toISOString();
  const retryAt = nextAttemptAt || new Date(Date.now() + calendarRetryDelayMs(existing?.attempts || 0)).toISOString();
  const entry = {
    key,
    intake: compactRetryIntake(intake),
    item,
    attempts: existing?.attempts || 0,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    nextAttemptAt: retryAt,
    lastError: serializeError(error)
  };

  if (existing) {
    Object.assign(existing, entry);
  } else {
    queue.push(entry);
  }
  await writeCalendarRetryQueue(queue);
  return entry;
}

let calendarRetryRunning = false;

async function processCalendarRetryQueue({ force = false } = {}) {
  if (calendarRetryRunning) return { processed: 0, created: 0, failed: 0, skipped: 0, running: true };
  calendarRetryRunning = true;
  const now = Date.now();
  const queue = await readCalendarRetryQueue();
  const remaining = [];
  const summary = { processed: 0, created: 0, failed: 0, skipped: 0, running: false };

  try {
    for (const entry of queue) {
      if (entry.stopped) {
        summary.skipped += 1;
        remaining.push(entry);
        continue;
      }
      const due = force || !entry.nextAttemptAt || new Date(entry.nextAttemptAt).getTime() <= now;
      if (!due) {
        remaining.push(entry);
        continue;
      }

      if (entry.attempts >= calendarRetryMaxAttempts) {
        summary.skipped += 1;
        remaining.push(entry);
        continue;
      }

      summary.processed += 1;
      try {
        const result = await createCalendarEvent(entry.item, entry.intake);
        summary.created += 1;
        await saveJsonLine(calendarLogFile, {
          intakeId: entry.intake.id,
          itemId: entry.item.id,
          retryKey: entry.key,
          retryAttempt: entry.attempts + 1,
          createdAt: new Date().toISOString(),
          ...result,
          status: result.status === "duplicate_skipped" ? result.status : "retry_created"
        });
      } catch (error) {
        summary.failed += 1;
        const attempts = entry.attempts + 1;
        const retryable = isRetryableCalendarError(error) && attempts < calendarRetryMaxAttempts;
        const nextAttemptAt = retryable ? new Date(Date.now() + calendarRetryDelayMs(attempts)).toISOString() : null;
        const updated = {
          ...entry,
          attempts,
          updatedAt: new Date().toISOString(),
          stopped: !retryable,
          nextAttemptAt,
          lastError: serializeError(error)
        };
        remaining.push(updated);
        await saveJsonLine(calendarLogFile, {
          intakeId: entry.intake.id,
          itemId: entry.item.id,
          retryKey: entry.key,
          retryAttempt: attempts,
          createdAt: new Date().toISOString(),
          status: retryable ? "retry_failed" : "retry_stopped",
          reason: error.message,
          title: entry.item.title,
          start: entry.item.allDay ? entry.item.dateHint : entry.item.suggestedStart,
          nextAttemptAt
        });
      }
    }

    await writeCalendarRetryQueue(remaining);
    return summary;
  } finally {
    calendarRetryRunning = false;
  }
}

async function seedCalendarRetryQueueFromLogs() {
  const actions = await readJsonLines(calendarLogFile);
  const inbox = await readVoiceInbox();
  const intakes = new Map(inbox.map((intake) => [intake.id, intake]));
  const queue = await readCalendarRetryQueue();
  const queuedKeys = new Set(queue.map((entry) => entry.key));
  const completedKeys = new Set(
    actions
      .filter((action) => ["created", "retry_created", "duplicate_skipped"].includes(action.status))
      .map((action) => calendarRetryKey(action.intakeId, action.itemId))
  );

  let added = 0;
  for (const action of actions) {
    if (action.status !== "error" || !/fetch failed|timeout|network/i.test(action.reason || "")) continue;
    const key = calendarRetryKey(action.intakeId, action.itemId);
    if (queuedKeys.has(key) || completedKeys.has(key)) continue;
    const intake = intakes.get(action.intakeId);
    const item = intake?.analysis?.planItems?.find((planItem) => planItem.id === action.itemId);
    if (!intake || !item) continue;
    await enqueueCalendarRetry({
      intake,
      item,
      error: new Error(action.reason || "历史日历写入失败"),
      nextAttemptAt: new Date().toISOString()
    });
    queuedKeys.add(key);
    added += 1;
  }
  return added;
}

async function readReminderRetryQueue() {
  const queue = await readJsonFile(reminderRetryFile);
  return Array.isArray(queue) ? queue : [];
}

async function writeReminderRetryQueue(queue) {
  await writeJsonFile(reminderRetryFile, queue);
}

function reminderRetryKey(intakeId, itemId) {
  return `${intakeId}:${itemId}`;
}

function reminderRetryDelayMs(attempts) {
  const minutes = [1, 5, 15, 30, 60, 120, 240, 480][Math.min(attempts, 7)];
  return minutes * 60_000;
}

async function createAppleReminder(item, intake) {
  const title = buildReminderTitle(item);
  const body = buildReminderBody(item, intake);
  const script = `
on run argv
  set listName to item 1 of argv
  set reminderTitle to item 2 of argv
  set reminderBody to item 3 of argv
  tell application "Reminders"
    if not (exists list listName) then
      make new list with properties {name:listName}
    end if
    set targetList to list listName
    set newReminder to make new reminder at end of reminders of targetList with properties {name:reminderTitle, body:reminderBody}
    return id of newReminder
  end tell
end run`;
  const { stdout } = await execFileAsync("osascript", ["-e", script, reminderListName, title, body], { timeout: 15_000 });
  return {
    status: "created",
    reminderId: stdout.trim(),
    listName: reminderListName,
    title
  };
}

async function enqueueReminderRetry({ intake, item, error, nextAttemptAt = null }) {
  const queue = await readReminderRetryQueue();
  const key = reminderRetryKey(intake.id, item.id);
  const existing = queue.find((entry) => entry.key === key);
  const now = new Date().toISOString();
  const retryAt = nextAttemptAt || new Date(Date.now() + reminderRetryDelayMs(existing?.attempts || 0)).toISOString();
  const entry = {
    key,
    intake: compactRetryIntake(intake),
    item,
    attempts: existing?.attempts || 0,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    nextAttemptAt: retryAt,
    lastError: serializeError(error)
  };

  if (existing) Object.assign(existing, entry);
  else queue.push(entry);
  await writeReminderRetryQueue(queue);
  return entry;
}

let reminderRetryRunning = false;

async function processReminderRetryQueue({ force = false } = {}) {
  if (reminderRetryRunning) return { processed: 0, created: 0, failed: 0, skipped: 0, running: true };
  reminderRetryRunning = true;
  const now = Date.now();
  const queue = await readReminderRetryQueue();
  const remaining = [];
  const summary = { processed: 0, created: 0, failed: 0, skipped: 0, running: false };

  try {
    for (const entry of queue) {
      if (entry.stopped) {
        summary.skipped += 1;
        remaining.push(entry);
        continue;
      }
      const due = force || !entry.nextAttemptAt || new Date(entry.nextAttemptAt).getTime() <= now;
      if (!due) {
        remaining.push(entry);
        continue;
      }
      if (entry.attempts >= reminderRetryMaxAttempts) {
        summary.skipped += 1;
        remaining.push(entry);
        continue;
      }

      summary.processed += 1;
      try {
        const result = await createAppleReminder(entry.item, entry.intake);
        summary.created += 1;
        await saveJsonLine(reminderLogFile, {
          intakeId: entry.intake.id,
          itemId: entry.item.id,
          retryKey: entry.key,
          retryAttempt: entry.attempts + 1,
          createdAt: new Date().toISOString(),
          ...result,
          status: "retry_created"
        });
      } catch (error) {
        summary.failed += 1;
        const attempts = entry.attempts + 1;
        const retryable = attempts < reminderRetryMaxAttempts;
        const nextAttemptAt = retryable ? new Date(Date.now() + reminderRetryDelayMs(attempts)).toISOString() : null;
        remaining.push({
          ...entry,
          attempts,
          updatedAt: new Date().toISOString(),
          stopped: !retryable,
          nextAttemptAt,
          lastError: serializeError(error)
        });
        await saveJsonLine(reminderLogFile, {
          intakeId: entry.intake.id,
          itemId: entry.item.id,
          retryKey: entry.key,
          retryAttempt: attempts,
          createdAt: new Date().toISOString(),
          status: retryable ? "retry_failed" : "retry_stopped",
          reason: error.message,
          title: buildReminderTitle(entry.item),
          nextAttemptAt
        });
      }
    }

    await writeReminderRetryQueue(remaining);
    return summary;
  } finally {
    reminderRetryRunning = false;
  }
}

async function processReminderActions(intake) {
  const candidates = getReminderCandidates(intake.analysis);
  if (!candidates.length) return [];

  const results = [];
  for (const item of candidates) {
    try {
      const result = await createAppleReminder(item, intake);
      results.push(result);
      await saveJsonLine(reminderLogFile, { intakeId: intake.id, itemId: item.id, createdAt: new Date().toISOString(), ...result });
    } catch (error) {
      await enqueueReminderRetry({ intake, item, error });
      const result = {
        status: "error",
        reason: error.message,
        retryQueued: true,
        title: buildReminderTitle(item)
      };
      results.push(result);
      await saveJsonLine(reminderLogFile, { intakeId: intake.id, itemId: item.id, createdAt: new Date().toISOString(), ...result });
    }
  }
  return results;
}

async function processCalendarActions(intake) {
  const candidates = getCalendarCandidates(intake.analysis);
  if (!candidates.length) return [];

  if (!hasGoogleCalendarConfig()) {
    return candidates.map((item) => ({
      status: "auth_required",
      reason: "缺少 GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET",
      title: item.title,
      start: item.suggestedStart
    }));
  }

  const results = [];
  for (const item of candidates) {
    try {
      const result = await createCalendarEvent(item, intake);
      results.push(result);
      await saveJsonLine(calendarLogFile, { intakeId: intake.id, itemId: item.id, createdAt: new Date().toISOString(), ...result });
    } catch (error) {
      const retryable = isRetryableCalendarError(error);
      if (retryable) await enqueueCalendarRetry({ intake, item, error });
      const result = {
        status: isAuthCalendarError(error) ? "auth_required" : "error",
        reason: error.message,
        retryQueued: retryable,
        title: item.title,
        start: item.allDay ? item.dateHint : item.suggestedStart
      };
      results.push(result);
      await saveJsonLine(calendarLogFile, { intakeId: intake.id, itemId: item.id, createdAt: new Date().toISOString(), ...result });
    }
  }
  return results;
}

function getNetworkUrls() {
  const urls = [`http://localhost:${port}`];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === "IPv4" && !entry.internal) {
        urls.push(`http://${entry.address}:${port}`);
      }
    }
  }
  return urls;
}

async function saveVoiceIntake({ source, text, analysis, debug }) {
  const intake = {
    id: `voice-${Date.now()}`,
    kind: "voice-intake",
    createdAt: new Date().toISOString(),
    source,
    text,
    analysis,
    debug
  };
  await saveJsonLine(voiceInboxFile, intake);
  intake.calendarActions = await processCalendarActions(intake);
  intake.reminderActions = await processReminderActions(intake);
  const reminderFailed = (intake.reminderActions || []).some((action) => action.status === "error");
  const desktopMemoItems = reminderFailed ? await appendDesktopMemo(intake) : [];
  intake.desktopMemo = {
    path: desktopMemoPath,
    itemCount: desktopMemoItems.length
  };
  return intake;
}

async function updateVoiceIntake(intake) {
  const items = await readJsonLines(voiceInboxFile);
  const index = items.findIndex((item) => item.id === intake.id);
  if (index >= 0) items[index] = intake;
  else items.push(intake);
  await writeJsonLines(voiceInboxFile, items);
}

function createPendingVoiceIntake({ source, text, debug }) {
  return {
    id: `voice-${Date.now()}`,
    kind: "voice-intake",
    createdAt: new Date().toISOString(),
    source,
    text,
    analysis: {
      summary: "已收到，正在后台识别和分流。",
      questions: [],
      source: "pending",
      planItems: []
    },
    debug,
    processing: "pending"
  };
}

async function processPendingVoiceIntake(intake) {
  try {
    const analysis = await analyzeIntakeSmart(intake.text);
    intake.analysis = analysis;
    intake.processing = "processing";
    await updateVoiceIntake(intake);
    const commands = analysis.commands?.length
      ? analysis.commands
      : isCalendarReminderCommand(intake.text)
        ? [{
            intent: "delete",
            target: "google-calendar",
            query: commandSearchQuery(intake.text),
            scope: /(一组|重复|多余|冲突)/.test(intake.text) ? "series" : "single",
            changes: null,
            confidence: "medium"
          }]
        : fallbackCommandsFromText(intake.text);
    if (commands.length) {
      intake.commandActions = [];
      for (const command of commands) {
        intake.commandActions.push(await executeCalendarReminderCommand(command, intake));
      }
    }
    intake.calendarActions = await processCalendarActions(intake);
    intake.reminderActions = await processReminderActions(intake);
    const desktopMemoItems = await appendDesktopMemo(intake);
    intake.desktopMemo = {
      path: desktopMemoPath,
      itemCount: desktopMemoItems.length
    };
    intake.processing = "done";
    intake.processedAt = new Date().toISOString();
    await updateVoiceIntake(intake);
  } catch (error) {
    intake.processing = "error";
    intake.error = serializeError(error);
    intake.processedAt = new Date().toISOString();
    await updateVoiceIntake(intake);
    await saveJsonLine("voice-intake-errors.jsonl", {
      intakeId: intake.id,
      createdAt: new Date().toISOString(),
      error: serializeError(error)
    });
  }
}

async function readVoiceInbox() {
  const current = await readJsonLines(voiceInboxFile);
  const legacy = await readJsonLines(legacyMobileInboxFile);
  return [...current, ...legacy].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

async function handleApi(req, res) {
  try {
    const requestUrl = new URL(req.url, `http://localhost:${port}`);

    if (req.method === "OPTIONS") {
      return sendJson(res, 204, {});
    }

    if (req.method === "GET" && requestUrl.pathname === "/auth/google/start") {
      if (!hasGoogleCalendarConfig()) {
        return sendJson(res, 400, { error: "请先配置 GOOGLE_CLIENT_ID 和 GOOGLE_CLIENT_SECRET。" });
      }
      const state = crypto.randomBytes(16).toString("hex");
      await writeJsonFile(path.join(dataDir, "google-oauth-state.json"), { state, createdAt: new Date().toISOString() });
      const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      authUrl.searchParams.set("client_id", process.env.GOOGLE_CLIENT_ID);
      authUrl.searchParams.set("redirect_uri", googleRedirectUri);
      authUrl.searchParams.set("response_type", "code");
      authUrl.searchParams.set("scope", googleScopes.join(" "));
      authUrl.searchParams.set("access_type", "offline");
      authUrl.searchParams.set("prompt", "consent");
      authUrl.searchParams.set("state", state);
      return redirect(res, authUrl.toString());
    }

    if (req.method === "GET" && requestUrl.pathname === "/auth/google/callback") {
      const code = requestUrl.searchParams.get("code");
      const state = requestUrl.searchParams.get("state");
      const savedState = await readJsonFile(path.join(dataDir, "google-oauth-state.json"));
      if (!code || !state || !savedState || state !== savedState.state) {
        return sendJson(res, 400, { error: "Google OAuth state 校验失败。" });
      }
      const response = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: process.env.GOOGLE_CLIENT_ID,
          client_secret: process.env.GOOGLE_CLIENT_SECRET,
          redirect_uri: googleRedirectUri,
          grant_type: "authorization_code"
        })
      });
      const token = await response.json();
      if (!response.ok) return sendJson(res, 400, { error: token.error_description || token.error || "Google OAuth token 交换失败。" });
      await saveGoogleToken({
        access_token: token.access_token,
        refresh_token: token.refresh_token,
        scope: token.scope,
        token_type: token.token_type,
        expires_at: Date.now() + Number(token.expires_in || 3600) * 1000
      });
      return sendJson(res, 200, { ok: true, message: "Google Calendar 授权完成，可以关闭这个页面。" });
    }

    if (req.method === "GET" && requestUrl.pathname === "/api/calendar/status") {
      const token = await readGoogleToken();
      const retryQueue = await readCalendarRetryQueue();
      const reminderRetryQueue = await readReminderRetryQueue();
      return sendJson(res, 200, {
        configured: hasGoogleCalendarConfig(),
        authorized: Boolean(token?.refresh_token || token?.access_token),
        calendarId: googleCalendarId,
        redirectUri: googleRedirectUri,
        retryQueueCount: retryQueue.length,
        remindersListName: reminderListName,
        reminderRetryQueueCount: reminderRetryQueue.length
      });
    }

    if (req.method === "GET" && requestUrl.pathname === "/api/calendar/retry-queue") {
      return sendJson(res, 200, { items: await readCalendarRetryQueue() });
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/calendar/retry-now") {
      const seeded = await seedCalendarRetryQueueFromLogs();
      const result = await processCalendarRetryQueue({ force: true });
      return sendJson(res, 200, { ok: true, seeded, ...result, items: await readCalendarRetryQueue() });
    }

    if (req.method === "GET" && requestUrl.pathname === "/api/reminders/retry-queue") {
      return sendJson(res, 200, { items: await readReminderRetryQueue() });
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/reminders/retry-now") {
      const result = await processReminderRetryQueue({ force: true });
      return sendJson(res, 200, { ok: true, ...result, items: await readReminderRetryQueue() });
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/intake") {
      const body = await readJson(req);
      const text = String(body.text || "").trim();
      if (!text) return sendJson(res, 400, { error: "请先输入一段语音转写或文字。" });
      return sendJson(res, 200, await analyzeIntakeSmart(text));
    }

    if (requestUrl.pathname === "/api/mobile-intake" || requestUrl.pathname === "/api/voice-intake") {
      if (req.method === "GET") {
        const text = String(requestUrl.searchParams.get("text") || "").trim();
        if (!text) {
          return sendJson(res, 200, {
            ok: true,
            message: "语音输入入口正常。快捷指令请使用 POST，并发送 JSON 字段 text。",
            example: `http://192.168.31.191:${port}/api/mobile-intake?text=测试`
          });
        }
        const analysis = await analyzeIntakeSmart(text);
        const intake = await saveVoiceIntake({
          source: "iphone-safari-get",
          text,
          analysis
        });
        return sendJson(res, 200, {
          ok: true,
          message: "已收到语音入口 GET 测试录入。",
          id: intake.id,
          summary: analysis.summary,
          desktopMemo: intake.desktopMemo,
          calendarActions: intake.calendarActions,
          reminderActions: intake.reminderActions
        });
      }

      if (req.method !== "POST") {
        return sendJson(res, 405, { error: "手机入口只支持 GET 测试和 POST 录入。" });
      }

      const raw = await readBody(req);
      const contentType = req.headers["content-type"] || "";
      const text = parseBodyText(raw, contentType);
      if (!text) return sendJson(res, 400, { error: "没有收到听写文本。" });

      const intake = createPendingVoiceIntake({
        source: "iphone-shortcuts",
        text,
        debug: {
          contentType,
          userAgent: req.headers["user-agent"] || ""
        }
      });
      await saveJsonLine(voiceInboxFile, intake);
      processPendingVoiceIntake(intake);

      return sendJson(res, 200, {
        ok: true,
        message: "已收到语音录入，正在后台识别和分流。",
        id: intake.id,
        processing: intake.processing
      });
    }

    if (req.method === "GET" && requestUrl.pathname === "/api/desktop-memo") {
      const content = existsSync(desktopMemoPath) ? await readFile(desktopMemoPath, "utf8") : "";
      return sendJson(res, 200, { path: desktopMemoPath, content });
    }

    if (req.method === "GET" && (requestUrl.pathname === "/api/mobile-inbox" || requestUrl.pathname === "/api/voice-inbox")) {
      const items = await readVoiceInbox();
      return sendJson(res, 200, { items: items.slice(-20).reverse() });
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/confirm") {
      const body = await readJson(req);
      await saveJsonLine("confirmed-items.jsonl", { createdAt: new Date().toISOString(), ...body });
      return sendJson(res, 200, {
        ok: true,
        message: "已保存确认结果。下一步接入 Google Calendar 后，这里会创建真实事件。"
      });
    }

    return sendJson(res, 404, { error: "API endpoint not found" });
  } catch (error) {
    return sendJson(res, 500, { error: error.message });
  }
}

async function serveStatic(req, res) {
  const url = new URL(req.url, `http://localhost:${port}`);
  const pathname = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
  const filePath = path.normalize(path.join(publicDir, pathname));

  if (!filePath.startsWith(publicDir) || !existsSync(filePath)) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }

  const ext = path.extname(filePath);
  const content = await readFile(filePath);
  res.writeHead(200, { "content-type": mimeTypes.get(ext) || "application/octet-stream" });
  res.end(content);
}

async function startCalendarRetryWorker() {
  try {
    const seeded = await seedCalendarRetryQueueFromLogs();
    if (seeded) console.log(`Calendar retry queue seeded: ${seeded}`);
    const result = await processCalendarRetryQueue();
    if (result.processed) console.log(`Calendar retry processed: ${JSON.stringify(result)}`);
  } catch (error) {
    console.error(`Calendar retry startup failed: ${error.message}`);
  }

  const timer = setInterval(async () => {
    try {
      const result = await processCalendarRetryQueue();
      if (result.processed) console.log(`Calendar retry processed: ${JSON.stringify(result)}`);
    } catch (error) {
      console.error(`Calendar retry failed: ${error.message}`);
    }
  }, calendarRetryIntervalMs);
  timer.unref();
}

async function startReminderRetryWorker() {
  try {
    const result = await processReminderRetryQueue();
    if (result.processed) console.log(`Reminder retry processed: ${JSON.stringify(result)}`);
  } catch (error) {
    console.error(`Reminder retry startup failed: ${error.message}`);
  }

  const timer = setInterval(async () => {
    try {
      const result = await processReminderRetryQueue();
      if (result.processed) console.log(`Reminder retry processed: ${JSON.stringify(result)}`);
    } catch (error) {
      console.error(`Reminder retry failed: ${error.message}`);
    }
  }, reminderRetryIntervalMs);
  timer.unref();
}

createServer((req, res) => {
  if (req.url?.startsWith("/api/") || req.url?.startsWith("/auth/")) {
    handleApi(req, res);
    return;
  }
  serveStatic(req, res);
}).listen(port, () => {
  console.log("Voice assistant running:");
  for (const url of getNetworkUrls()) console.log(`- ${url}`);
  startCalendarRetryWorker();
  startReminderRetryWorker();
});
