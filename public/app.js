const intakeText = document.querySelector("#intakeText");
const analyzeButton = document.querySelector("#analyzeButton");
const sampleButton = document.querySelector("#sampleButton");
const voiceButton = document.querySelector("#voiceButton");
const planList = document.querySelector("#planList");
const questionList = document.querySelector("#questionList");
const summaryText = document.querySelector("#summaryText");
const confirmButton = document.querySelector("#confirmButton");
const syncStatus = document.querySelector("#syncStatus");
const refreshInboxButton = document.querySelector("#refreshInboxButton");
const phoneInboxList = document.querySelector("#phoneInboxList");

let drafts = [];

const sampleText = [
  "明天下午三点提醒我给客户发方案",
  "周五上午十点和设计师开会讨论首页改版",
  "今天晚上八点整理一下下周工作计划",
  "还有一个问题：Google Calendar 和 iPhone Calendar 怎么保持提醒一致？"
].join("。");

function renderEmpty() {
  planList.innerHTML = '<div class="empty-state">还没有计划草稿。先把今天脑子里的碎片倒进来。</div>';
}

function formatLocalInput(value) {
  if (!value) return "";
  return value.slice(0, 16);
}

function renderQuestions(questions) {
  questionList.innerHTML = "";
  const items = questions.length ? questions : ["没有发现明显缺口。你可以检查标题、时间和提醒提前量后确认。"];
  for (const question of items) {
    const li = document.createElement("li");
    li.textContent = question;
    questionList.append(li);
  }
}

function renderDrafts() {
  planList.innerHTML = "";
  if (!drafts.length) {
    renderEmpty();
    return;
  }

  for (const draft of drafts) {
    const card = document.createElement("article");
    card.className = "plan-card";
    card.dataset.id = draft.id;
    card.innerHTML = `
      <div class="field">
        <label>事项</label>
        <input data-field="title" value="${escapeHtml(draft.title)}" />
      </div>
      <div class="field">
        <label>类型</label>
        <select data-field="type">
          ${option("task", "待办", draft.type)}
          ${option("event", "日程", draft.type)}
          ${option("reminder", "提醒", draft.type)}
          ${option("question", "问题", draft.type)}
        </select>
      </div>
      <div class="field">
        <label>时间</label>
        <input data-field="suggestedStart" type="datetime-local" value="${formatLocalInput(draft.suggestedStart)}" />
      </div>
      <div class="field">
        <label>提前提醒</label>
        <select data-field="reminderMinutes">
          ${option("0", "准点", String(draft.reminderMinutes))}
          ${option("5", "5 分钟", String(draft.reminderMinutes))}
          ${option("10", "10 分钟", String(draft.reminderMinutes))}
          ${option("30", "30 分钟", String(draft.reminderMinutes))}
          ${option("1440", "1 天", String(draft.reminderMinutes))}
        </select>
      </div>
    `;
    planList.append(card);
  }
}

function renderPhoneInbox(items) {
  phoneInboxList.innerHTML = "";
  if (!items.length) {
    phoneInboxList.innerHTML = '<div class="empty-state">还没有手机录入。用 iPhone 快捷指令发一条后，点刷新查看。</div>';
    return;
  }

  for (const item of items) {
    const entry = document.createElement("article");
    entry.className = "phone-entry";
    const actionText = formatActionStatus(item);
    entry.innerHTML = `
      <time>${new Date(item.createdAt).toLocaleString("zh-CN")}</time>
      <p>${escapeHtml(item.text)}</p>
      <small>${escapeHtml(item.analysis?.summary || "已收到")}</small>
      <small>${escapeHtml(actionText)}</small>
    `;
    phoneInboxList.append(entry);
  }
}

function formatActionStatus(item) {
  const actions = item.calendarActions || [];
  if (actions.some((action) => action.status === "created")) return "已自动写入 Google Calendar";
  if (actions.some((action) => action.status === "duplicate_skipped")) return "日历中已有相同事项，已跳过重复创建";
  if (actions.some((action) => action.status === "auth_required")) return "需要完成 Google Calendar API 授权";
  if (actions.some((action) => action.status === "error")) return `日历写入失败：${actions.find((action) => action.status === "error")?.reason || ""}`;
  if (item.desktopMemo?.itemCount > 0) return "已放入桌面待确认";
  return "已收到，等待分类";
}

function option(value, label, current) {
  return `<option value="${value}" ${value === current ? "selected" : ""}>${label}</option>`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function collectDraftsFromDom() {
  return [...document.querySelectorAll(".plan-card")].map((card) => {
    const original = drafts.find((item) => item.id === card.dataset.id) || {};
    const values = { ...original };
    for (const field of card.querySelectorAll("[data-field]")) {
      values[field.dataset.field] = field.value;
    }
    values.reminderMinutes = Number(values.reminderMinutes || 0);
    return values;
  });
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "请求失败");
  return data;
}

async function loadPhoneInbox() {
  try {
    const response = await fetch("/api/mobile-inbox");
    const data = await response.json();
    renderPhoneInbox(data.items || []);
  } catch {
    renderPhoneInbox([]);
  }
}

analyzeButton.addEventListener("click", async () => {
  analyzeButton.disabled = true;
  syncStatus.textContent = "正在分析";
  try {
    const result = await postJson("/api/intake", { text: intakeText.value });
    drafts = result.planItems;
    summaryText.textContent = result.summary;
    renderQuestions(result.questions);
    renderDrafts();
    confirmButton.disabled = drafts.length === 0;
    syncStatus.textContent = "等待确认";
  } catch (error) {
    summaryText.textContent = error.message;
    syncStatus.textContent = "需要处理";
  } finally {
    analyzeButton.disabled = false;
  }
});

confirmButton.addEventListener("click", async () => {
  confirmButton.disabled = true;
  syncStatus.textContent = "正在保存";
  try {
    const payload = {
      sourceText: intakeText.value,
      items: collectDraftsFromDom()
    };
    const result = await postJson("/api/confirm", payload);
    syncStatus.textContent = "已保存";
    summaryText.textContent = result.message;
  } catch (error) {
    syncStatus.textContent = "保存失败";
    summaryText.textContent = error.message;
    confirmButton.disabled = false;
  }
});

sampleButton.addEventListener("click", () => {
  intakeText.value = sampleText;
  intakeText.focus();
});

refreshInboxButton.addEventListener("click", loadPhoneInbox);

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (SpeechRecognition) {
  const recognition = new SpeechRecognition();
  recognition.lang = "zh-CN";
  recognition.continuous = true;
  recognition.interimResults = true;

  let listening = false;
  recognition.addEventListener("result", (event) => {
    const text = [...event.results]
      .slice(event.resultIndex)
      .map((result) => result[0].transcript)
      .join("");
    intakeText.value = `${intakeText.value.replace(/\s*$/, "")}${text}`;
  });
  recognition.addEventListener("end", () => {
    listening = false;
    voiceButton.classList.remove("recording");
  });
  voiceButton.addEventListener("click", () => {
    if (listening) {
      recognition.stop();
      return;
    }
    listening = true;
    voiceButton.classList.add("recording");
    recognition.start();
  });
} else {
  voiceButton.disabled = true;
  voiceButton.title = "当前浏览器不支持网页语音识别，可使用 iPhone 键盘听写输入。";
}

renderEmpty();
loadPhoneInbox();
