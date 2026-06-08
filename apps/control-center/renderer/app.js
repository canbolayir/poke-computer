const api = window.pokeGate;

const state = {
  status: null,
  activeView: "setup",
  selectedMode: "full",
  logs: [],
  toolActivity: [],
};

const elements = {
  progress: document.getElementById("progress"),
  stepLabel: document.getElementById("stepLabel"),
  headline: document.getElementById("headline"),
  message: document.getElementById("message"),
  focusLine: document.getElementById("focusLine"),
  primaryActions: document.getElementById("primaryActions"),
  modePicker: document.getElementById("modePicker"),
  toolChecks: document.getElementById("toolChecks"),
  settingsPanel: document.getElementById("settingsPanel"),
  modeButtons: Array.from(document.querySelectorAll(".mode-option")),
  setupButton: document.getElementById("setupButton"),
  refreshButton: document.getElementById("refreshButton"),
  settingsButton: document.getElementById("settingsButton"),
  minimizeButton: document.getElementById("minimizeButton"),
  closeButton: document.getElementById("closeButton"),
  themeSelect: document.getElementById("themeSelect"),
  trayToggle: document.getElementById("trayToggle"),
  logs: document.getElementById("logs"),
  toolActivity: document.getElementById("toolActivity"),
  toolActivityCount: document.getElementById("toolActivityCount"),
};

const stepOrder = ["prepare", "access", "connect", "ready"];

function requireBridge() {
  if (!api) {
    throw new Error("electron bridge is not available. start the gui with npm run gui.");
  }
  return api;
}

function applyTheme(theme) {
  const resolved = theme === "system"
    ? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
    : theme;
  document.body.classList.toggle("theme-dark", resolved === "dark");
}

function toolDetail(tool) {
  if (!tool) return "not checked";
  if (!tool.ok) return "missing";
  return [tool.version, tool.path, tool.source].filter(Boolean).join(" - ").toLowerCase();
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function nextMissingTool(tools = {}) {
  if (!tools.node?.ok) return { key: "node", label: "node.js", installable: false };
  if (!tools.ffmpeg?.ok) return { key: "ffmpeg", label: "ffmpeg", installable: true };
  if (!tools.cloudflared?.ok) return { key: "cloudflared", label: "cloudflared", installable: true };
  return null;
}

function setupRows(tools = {}) {
  return [
    {
      key: "node",
      label: "node.js",
      detail: tools.node?.version ? `${tools.node.version} - ${tools.node.path}`.toLowerCase() : "required runtime",
      ok: Boolean(tools.node?.ok),
      installable: false,
    },
    {
      key: "winget",
      label: "winget",
      detail: tools.winget?.path ? tools.winget.path.toLowerCase() : "used for one-click installs",
      ok: Boolean(tools.winget?.ok),
      installable: false,
    },
    {
      key: "ffmpeg",
      label: "ffmpeg",
      detail: toolDetail(tools.ffmpeg),
      ok: Boolean(tools.ffmpeg?.ok),
      installable: true,
    },
    {
      key: "cloudflared",
      label: "cloudflared",
      detail: toolDetail(tools.cloudflared),
      ok: Boolean(tools.cloudflared?.ok),
      installable: true,
    },
  ];
}

function setupReady(tools = {}) {
  return setupRows(tools).every((row) => row.ok);
}

function gateStatus() {
  return state.status?.gate?.status || "stopped";
}

function currentScreen() {
  if (!api) {
    return {
      step: "prepare",
      label: "needs restart",
      headline: "gui bridge is not loaded",
      message: "start the app with npm run gui. if it is already open, close and reopen it.",
      focus: "electron preload did not expose window.pokegate.",
      actions: [{ id: "refresh", label: "refresh", variant: "secondary" }],
    };
  }

  const tools = state.status?.tools || {};
  const missing = nextMissingTool(tools);
  const gate = state.status?.gate || {};
  const status = gate.status || "stopped";

  if (state.activeView === "settings") {
    return {
      step: "prepare",
      label: "settings",
      headline: "preferences",
      message: "these settings apply to the local control center.",
      showSettings: true,
      actions: [{ id: "back", label: "back", variant: "secondary" }],
    };
  }

  if (state.activeView === "setup" || missing) {
    const ready = setupReady(tools);
    return {
      step: "prepare",
      label: "step 1 of 4",
      headline: ready ? "setup is ready" : "prepare this pc",
      message: ready
        ? "all required local tools are available."
        : "review the local tools required for recording, sharing, and setup.",
      showChecks: true,
      actions: ready
        ? [{ id: "continue", label: "continue", variant: "primary" }]
        : [{ id: "refresh", label: "refresh", variant: "secondary" }],
    };
  }

  if (status === "stopped") {
    return {
      step: "access",
      label: "step 2 of 4",
      headline: "choose access",
      message: "full mode lets poke use the pc with this windows user's permissions.",
      focus: "use limited only when you want read-oriented tools.",
      showMode: true,
      actions: [{ id: "start", label: "start poke computer", variant: "primary" }],
    };
  }

  if (status === "auth") {
    return {
      step: "connect",
      label: "step 3 of 4",
      headline: "approve in browser",
      message: "poke computer is waiting for poke authorization.",
      focus: "complete the browser permission screen, then this window will continue.",
      busy: true,
      actions: [{ id: "stop", label: "cancel", variant: "secondary" }],
    };
  }

  if (["starting", "connecting", "connected", "reconnecting"].includes(status)) {
    return {
      step: "connect",
      label: "step 3 of 4",
      headline: status === "reconnecting" ? "reconnecting" : "connecting",
      message: gate.mcpPort ? `mcp server is listening on ${gate.mcpPort}.` : "starting the local mcp server.",
      focus: gate.connectionId ? `tunnel ${gate.connectionId}` : null,
      busy: true,
      actions: [{ id: "stop", label: "stop poke computer", variant: "secondary" }],
    };
  }

  if (status === "error") {
    return {
      step: "connect",
      label: "needs attention",
      headline: "connection failed",
      message: "open details for the last poke computer log, then retry.",
      focus: latestLogLine() || null,
      actions: [
        { id: "start", label: "retry", variant: "primary" },
        { id: "stop", label: "stop poke computer", variant: "secondary" },
      ],
    };
  }

  return {
    step: "ready",
    label: "step 4 of 4",
    headline: "connected",
    message: "poke can now use this windows pc through the available tools.",
    focus: gate.connectionId ? `tunnel ${gate.connectionId}` : "ready",
    actions: [
      { id: "copy", label: "copy test prompt", variant: "primary" },
      { id: "stop", label: "stop poke computer", variant: "secondary" },
    ],
  };
}

function latestLogLine() {
  const latest = state.logs[state.logs.length - 1];
  return latest ? `${latest.source}: ${latest.message}` : null;
}

function renderProgress(step) {
  const current = stepOrder.indexOf(step);
  elements.progress.innerHTML = stepOrder.map((item, index) => {
    const className = [
      "progress-dot",
      index <= current ? "is-done" : "",
      index === current ? "is-current" : "",
    ].filter(Boolean).join(" ");
    return `<span class="${className}" aria-label="${item}"></span>`;
  }).join("");
}

function renderActions(actions) {
  elements.primaryActions.innerHTML = actions.map((action) => `
    <button class="${action.variant}" type="button" data-action="${action.id}" ${action.tool ? `data-tool="${action.tool}"` : ""}>
      ${action.label}
    </button>
  `).join("");

  for (const button of elements.primaryActions.querySelectorAll("[data-action]")) {
    button.addEventListener("click", () => handleAction(button));
  }
}

function renderSetupChecks(tools = {}) {
  const wingetReady = Boolean(tools.winget?.ok);
  elements.toolChecks.innerHTML = setupRows(tools).map((row) => {
    const canInstall = row.installable && !row.ok && wingetReady;
    const hint = row.installable && !row.ok && !wingetReady ? "install winget first" : row.detail;
    return `
      <article class="tool-row">
        <div>
          <strong>${escapeHtml(row.label)}</strong>
          <span>${escapeHtml(hint)}</span>
        </div>
        ${canInstall
          ? `<button class="mini-action" type="button" data-action="install" data-tool="${escapeHtml(row.key)}">install</button>`
          : `<em class="${row.ok ? "is-ready" : "is-missing"}">${row.ok ? "ready" : "missing"}</em>`}
      </article>
    `;
  }).join("");

  for (const button of elements.toolChecks.querySelectorAll("[data-action]")) {
    button.addEventListener("click", () => handleAction(button));
  }
}

function renderLogs(logs) {
  elements.logs.textContent = logs.map((entry) => {
    const time = new Date(entry.time).toLocaleTimeString([], { hour12: false });
    return `[${time}] ${entry.source}: ${entry.message}`;
  }).join("\n");
  elements.logs.scrollTop = elements.logs.scrollHeight;
}

function renderToolActivity(activity = []) {
  const calls = Array.isArray(activity) ? activity : [];
  elements.toolActivityCount.textContent = `${calls.length} ${calls.length === 1 ? "call" : "calls"}`;

  if (calls.length === 0) {
    elements.toolActivity.innerHTML = '<p class="empty-activity">no tool calls yet.</p>';
    return;
  }

  elements.toolActivity.innerHTML = calls.slice(-40).reverse().map((entry) => {
    const time = new Date(entry.time).toLocaleTimeString([], { hour12: false });
    const status = entry.status === "error" ? "error" : "called";
    const detail = entry.detail || "no extra detail";
    return `
      <article class="tool-event ${status === "error" ? "is-error" : ""}">
        <time>${escapeHtml(time)}</time>
        <strong>${escapeHtml(entry.tool)}</strong>
        <span>${escapeHtml(detail)}</span>
        <em>${escapeHtml(status)}</em>
      </article>
    `;
  }).join("");
}

function renderMode() {
  for (const button of elements.modeButtons) {
    button.classList.toggle("is-active", button.dataset.mode === state.selectedMode);
  }
}

function renderAll() {
  const settings = state.status?.settings || {};
  state.selectedMode = settings.mode || state.selectedMode;
  elements.themeSelect.value = settings.theme || "system";
  elements.trayToggle.checked = settings.minimizeToTray !== false;
  applyTheme(elements.themeSelect.value);
  renderMode();
  renderLogs(state.status?.logs || state.logs);
  renderToolActivity(state.status?.toolActivity || state.toolActivity);

  const screen = currentScreen();
  document.body.dataset.gate = gateStatus();
  renderProgress(screen.step);
  elements.stepLabel.textContent = screen.label;
  elements.headline.textContent = screen.headline;
  elements.message.textContent = screen.message;
  elements.modePicker.hidden = !screen.showMode;
  elements.toolChecks.hidden = !screen.showChecks;
  elements.settingsPanel.hidden = !screen.showSettings;
  elements.focusLine.hidden = !screen.focus;
  elements.focusLine.textContent = screen.focus || "";
  elements.focusLine.classList.toggle("is-busy", Boolean(screen.busy));
  if (screen.showChecks) renderSetupChecks(state.status?.tools || {});
  renderActions(screen.actions);
}

function showError(error) {
  const message = error instanceof Error ? error.message : String(error);
  state.logs = [
    ...state.logs,
    { time: new Date().toISOString(), source: "ui", message: message.toLowerCase() },
  ].slice(-200);
  renderLogs(state.logs);
}

async function refresh() {
  elements.refreshButton.disabled = true;
  try {
    state.status = await requireBridge().getStatus();
    state.logs = state.status.logs || state.logs;
    state.toolActivity = state.status.toolActivity || state.toolActivity;
    renderAll();
  } catch (error) {
    showError(error);
    renderAll();
  } finally {
    elements.refreshButton.disabled = false;
  }
}

async function handleAction(button) {
  const action = button.dataset.action;
  button.disabled = true;

  try {
    if (action === "install") {
      button.textContent = "installing";
      state.status = await requireBridge().installDependency(button.dataset.tool);
    } else if (action === "start") {
      await requireBridge().startGate({ mode: state.selectedMode });
      state.status = await requireBridge().getStatus();
    } else if (action === "stop") {
      await requireBridge().stopGate();
      state.status = await requireBridge().getStatus();
    } else if (action === "refresh") {
      state.status = await requireBridge().getStatus();
    } else if (action === "copy") {
      await requireBridge().writeClipboard(testPrompt());
    } else if (action === "continue") {
      state.activeView = "auto";
    } else if (action === "back") {
      state.activeView = "auto";
    }
    await refresh();
  } catch (error) {
    showError(error);
    renderAll();
  }
}

function testPrompt() {
  return [
    "please run a comprehensive poke computer tool validation on my windows pc.",
    "",
    "important rules:",
    "- reply with exactly one final message when the whole suite is done.",
    "- in that one message, use a compact pass / partial / fail report for every tool listed below.",
    "- do not send progress updates unless a tool requires explicit user approval.",
    "- keep the test safe: only use temporary files under %temp%, notepad as the disposable desktop app, example.com for browser tests, and the recording/share file created during this test.",
    "- restore the clipboard after clipboard/type tests if possible.",
    "- do not close or kill unrelated user apps. if you need process_kill, only use it on the notepad process you launched for this test.",
    "- if one tool cannot be tested because a dependency is missing, mark it partial or fail and explain the dependency.",
    "",
    "suite:",
    "",
    "a. system, command, files, image, network",
    "1. system_info: verify platform, arch, hostname, homedir, nodeversion.",
    "2. run_command: run a safe powershell echo command and report stdout.",
    "3. list_directory: list %temp% or the user's home directory.",
    "4. write_file: create a temp folder and write a text file.",
    "5. read_file: read the text file and verify content.",
    "6. read_image: read a png screenshot produced later, or another generated binary file if screenshot is not available.",
    "7. network_speed: run a download-only or short speed test and report mbps.",
    "",
    "b. temporary sharing",
    "8. file_share_create: create a temporary share for a small temp text file or the recording file. prefer provider=cloudflared if available.",
    "9. file_share_list: confirm the share appears.",
    "10. file_share_stop: stop the share you created.",
    "",
    "c. scheduled task runner",
    "11. run_agent: create a temporary scheduled task file in ~/.config/poke-computer/agents named pc_tool_validation.10m.js using write_file. it should only console.log a validation line. run run_agent with name pc_tool_validation. clean up the file afterward with run_command or write_file if possible.",
    "",
    "d. desktop screenshot and app/process/window control",
    "12. take_screenshot: capture the desktop and confirm image/path.",
    "13. desktop_screenshot: capture the desktop and confirm image/path.",
    "14. app_search: search for notepad.",
    "15. app_launch: launch notepad.",
    "16. process_list: find the launched notepad process.",
    "17. window_list: find the notepad window.",
    "18. window_active: report the foreground window and mouse position.",
    "19. window_focus: focus notepad.",
    "20. window_action: restore/maximize or move_resize the notepad test window, then restore a reasonable size.",
    "",
    "e. clipboard, keyboard, text, mouse",
    "21. clipboard_read: save current clipboard text if available.",
    "22. clipboard_write: write a test string.",
    "23. type_text: type/paste a validation line into notepad.",
    "24. hotkey: use ctrl+a in notepad.",
    "25. key_press: press end or enter in notepad.",
    "26. mouse_position: report current cursor position.",
    "27. mouse_move: move to a safe coordinate inside the notepad window.",
    "28. mouse_click: click safely inside the notepad text area.",
    "29. window_click: click a safe window-relative coordinate inside notepad.",
    "30. mouse_drag: perform a tiny safe drag inside the notepad text area.",
    "31. mouse_scroll: scroll a small amount in notepad.",
    "",
    "f. desktop region and recording",
    "32. desktop_capture_region: capture a window-relative or small screen region and confirm image/path.",
    "33. desktop_record_start: start a 3 second recording of a small region or desktop.",
    "34. desktop_record_status: confirm recording is running.",
    "35. desktop_record_stop: stop recording with sharing enabled and cloudflared as provider if available. report path, bytes, duration in ms, and share url if created.",
    "",
    "g. windows ui automation",
    "36. ui_wait: wait for the notepad window/control.",
    "37. ui_tree: read the notepad ui tree.",
    "38. ui_find: find the document/text control.",
    "39. ui_click: click the document/text control.",
    "40. ui_type: type a short uia validation string if the control supports it. if it fails on modern notepad, mark partial and mention type_text fallback.",
    "41. ui_read_text: read back text if supported.",
    "42. process_kill: close only the notepad process launched for this test.",
    "",
    "h. browser automation",
    "43. browser_list_installed: list detected chromium-family browsers.",
    "44. browser_open: open a controlled browser session.",
    "45. browser_new_tab: create a new page/tab.",
    "46. browser_list_pages: list open pages.",
    "47. browser_navigate: navigate to https://example.com.",
    "48. browser_read_text: confirm example domain text.",
    "49. browser_click: click a safe link or the page body if no safe link is suitable.",
    "50. browser_type: type into a temporary input created by browser_eval.",
    "51. browser_wait: wait for a selector or short timeout condition.",
    "52. browser_screenshot: capture the browser page and report path/bytes.",
    "53. browser_eval: evaluate document.title and create/read a temporary input element if needed.",
    "54. browser_downloads: report current downloads list, even if empty.",
    "55. browser_close: close the controlled browser session.",
    "",
    "final single-message report format:",
    "- environment: platform, hostname, nodeversion.",
    "- tool coverage: x/y tools tested.",
    "- results: one line per tool in the exact form `tool_name: pass/partial/fail - short detail`.",
    "- artifacts: temp folder path, screenshot path(s), recording path, recording bytes, share url if any.",
    "- cleanup: say what temporary files/processes/shares were cleaned up and what remains, if anything.",
  ].join("\n");
}

for (const button of elements.modeButtons) {
  button.addEventListener("click", async () => {
    state.selectedMode = button.dataset.mode;
    renderMode();
    await requireBridge().updateSettings({ mode: state.selectedMode }).catch(showError);
  });
}

elements.refreshButton.addEventListener("click", refresh);

elements.setupButton.addEventListener("click", async () => {
  state.activeView = "setup";
  await refresh();
});

elements.settingsButton.addEventListener("click", () => {
  state.activeView = state.activeView === "settings" ? "auto" : "settings";
  renderAll();
});

elements.themeSelect.addEventListener("change", async () => {
  applyTheme(elements.themeSelect.value);
  await requireBridge().updateSettings({ theme: elements.themeSelect.value }).catch(showError);
});

elements.trayToggle.addEventListener("change", async () => {
  await requireBridge().updateSettings({ minimizeToTray: elements.trayToggle.checked }).catch(showError);
});

elements.minimizeButton.addEventListener("click", () => {
  requireBridge().minimizeWindow().catch(showError);
});

elements.closeButton.addEventListener("click", () => {
  requireBridge().closeWindow().catch(showError);
});

if (api) {
  api.onLogs((logs) => {
    state.logs = logs;
    if (!state.status) state.status = {};
    state.status.logs = logs;
    renderLogs(logs);
  });

  api.onToolActivity((activity) => {
    state.toolActivity = activity;
    if (!state.status) state.status = {};
    state.status.toolActivity = activity;
    renderToolActivity(activity);
  });

  api.onGate((gate) => {
    if (!state.status) state.status = {};
    state.status.gate = gate;
    renderAll();
  });
}

window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if (elements.themeSelect.value === "system") applyTheme("system");
});

refresh();
