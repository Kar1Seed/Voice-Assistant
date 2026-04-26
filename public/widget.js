const inboxCount = document.querySelector("#inboxCount");
const memoCount = document.querySelector("#memoCount");
const memoList = document.querySelector("#memoList");
const recentList = document.querySelector("#recentList");
const statusText = document.querySelector("#statusText");
const refreshButton = document.querySelector("#refreshButton");

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function parseMemoItems(content) {
  return content
    .split("\n")
    .map((line) => line.match(/^- \[ \] (.+)$/)?.[1])
    .filter(Boolean)
    .slice(-8)
    .reverse();
}

function renderMemo(items) {
  memoCount.textContent = String(items.length);
  if (!items.length) {
    memoList.innerHTML = '<div class="empty">没有待确认事项。说得清楚的内容会进入执行草稿；说不清楚的会出现在这里。</div>';
    return;
  }

  memoList.innerHTML = items
    .map(
      (item) => `
        <article class="widget-item">
          <p>${escapeHtml(item)}</p>
          <small>来自桌面待确认备忘</small>
        </article>
      `
    )
    .join("");
}

function renderRecent(items) {
  inboxCount.textContent = String(items.length);
  const visible = items.slice(0, 5);
  if (!visible.length) {
    recentList.innerHTML = '<div class="empty">还没有语音记录。用 iPhone 快捷指令说一句，它会出现在这里。</div>';
    return;
  }

  recentList.innerHTML = visible
    .map(
      (item) => `
        <article class="widget-item">
          <time>${new Date(item.createdAt).toLocaleString("zh-CN")}</time>
          <p>${escapeHtml(item.text)}</p>
          <small>${escapeHtml(item.analysis?.summary || "已收到")}</small>
          <small>${escapeHtml(formatActionStatus(item))}</small>
        </article>
      `
    )
    .join("");
}

function formatActionStatus(item) {
  const actions = item.calendarActions || [];
  if (actions.some((action) => action.status === "created")) return "已写入日历";
  if (actions.some((action) => action.status === "duplicate_skipped")) return "日历已有，已跳过";
  if (actions.some((action) => action.status === "auth_required")) return "需要日历授权";
  if (actions.some((action) => action.status === "error")) return "日历写入失败";
  if (item.desktopMemo?.itemCount > 0) return "已进待确认";
  return "已收到";
}

async function fetchJson(url) {
  const response = await fetch(url);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "请求失败");
  return data;
}

async function refresh() {
  refreshButton.disabled = true;
  try {
    const [inbox, memo] = await Promise.all([fetchJson("/api/voice-inbox"), fetchJson("/api/desktop-memo")]);
    renderRecent(inbox.items || []);
    renderMemo(parseMemoItems(memo.content || ""));
    statusText.textContent = `已更新 ${new Date().toLocaleTimeString("zh-CN")}`;
  } catch (error) {
    statusText.textContent = error.message;
  } finally {
    refreshButton.disabled = false;
  }
}

refreshButton.addEventListener("click", refresh);
refresh();
setInterval(refresh, 10000);
