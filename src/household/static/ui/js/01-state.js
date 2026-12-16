    const CACHE_KEY = "hh_cache_v1";
    const OUTBOX_KEY = "hh_outbox_v1";
    const AGENT_OUTBOX_KEY = "hh_agent_outbox_v1";

    const CONFIG_KEY = "hh_config_v1";
    let householdConfig = loadJson(CONFIG_KEY, {
      members: [],
      shared_scope: "Shared",
      scopes: ["Shared"],
      admin: "",
    });

    function getConfiguredMembers() {
      return Array.isArray(householdConfig.members) ? householdConfig.members : [];
    }

    function getConfiguredScopes() {
      return Array.isArray(householdConfig.scopes) && householdConfig.scopes.length
        ? householdConfig.scopes
        : [...getConfiguredMembers(), "Shared"];
    }

    function getSharedScopeName() {
      return "Shared";
    }

    function scopeOptionsHtml(selectedScope) {
      const scopes = getConfiguredScopes().slice();
      if (selectedScope && !scopes.some((s) => s.toLowerCase() === selectedScope.toLowerCase())) {
        scopes.push(selectedScope);
      }
      return scopes.map((s) => `<option value="${escapeHtml(s)}" ${selectedScope && s.toLowerCase() === selectedScope.toLowerCase() ? "selected" : ""}>${escapeHtml(s)}</option>`).join("");
    }

    function applyHouseholdConfig() {
      const members = getConfiguredMembers();
      if (!members.length) return;
      const userField = document.getElementById("prefs-user-field");
      const userToggle = document.getElementById("prefs-user-toggle");
      if (userField) userField.style.display = members.length > 1 ? "block" : "none";
      if (userToggle) {
        userToggle.innerHTML = members.map((m) =>
          `<button type="button" data-member="${escapeHtml(m)}" style="flex:1;padding:9px;" onclick="setActiveUser('${escapeHtml(m).replace(/'/g, "\\'")}')">${escapeHtml(m)}</button>`
        ).join("");
      }
      const dScope = document.getElementById("d-scope");
      if (dScope) {
        const cur = dScope.value;
        dScope.innerHTML = scopeOptionsHtml(cur || activeUser);
      }
      const dpScope = document.getElementById("dp-scope");
      if (dpScope) {
        const cur = dpScope.value;
        dpScope.innerHTML = scopeOptionsHtml(cur || activeUser);
      }
      if (!members.some((m) => m.toLowerCase() === (activeUser || "").toLowerCase())) {
        activeUser = members[0];
        localStorage.setItem("hh_active_user", activeUser);
      }
      document.querySelectorAll("#prefs-user-toggle button").forEach((btn) => {
        btn.classList.toggle("active", (btn.dataset.member || "").toLowerCase() === activeUser.toLowerCase());
      });
      const hdrUser = document.getElementById("header-user-label");
      if (hdrUser) hdrUser.textContent = activeUser || "Household";
    }

    async function loadHouseholdConfig() {
      try {
        const cfg = await api("/api/config");
        if (cfg && Array.isArray(cfg.members) && cfg.members.length) {
          householdConfig = cfg;
          localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
          applyHouseholdConfig();
          render();
        }
      } catch (_) {}
    }

    let activeUser = localStorage.getItem("hh_active_user") || (getConfiguredMembers()[0] || "");
    let activeTab = "next";
    let compactMode = localStorage.getItem("hh_compact_mode") === "true";
    let showIds = localStorage.getItem("hh_show_ids") === "true";
    function defaultFilterState() {
      return { open: false, projectId: null, tags: [], query: "", includeDone: false, blockedOnly: false, upcoming: false, showLater: false };
    }
    let filterState = defaultFilterState();

    function hasActiveFilter() {
      return Boolean(
        filterState.projectId ||
        filterState.tags.length ||
        filterState.query.trim() ||
        filterState.upcoming ||
        filterState.blockedOnly ||
        filterState.includeDone
      );
    }
    let isOffline = false;
    let isSyncing = false;
    let isAgentSyncing = false;
    let agentStatus = "ok"; // "ok" | "error"
    let agentLastError = "";

    let stateCache = loadJson(CACHE_KEY, {
      projects: [],
      allTasks: [],
      nextActions: [],
      blockedTasks: [],
      completedTasks: [],
      lastSyncedAt: null,
    });
    let outbox = loadJson(OUTBOX_KEY, []);
    let agentOutbox = loadJson(AGENT_OUTBOX_KEY, []);
    // One-time migration: move any legacy agent_message entries out of the task outbox
    if (outbox.some((item) => item && item.kind === "agent_message")) {
      const legacyAgent = outbox.filter((item) => item && item.kind === "agent_message");
      outbox = outbox.filter((item) => !item || item.kind !== "agent_message");
      agentOutbox = [...agentOutbox, ...legacyAgent];
      try {
        localStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox));
        localStorage.setItem(AGENT_OUTBOX_KEY, JSON.stringify(agentOutbox));
      } catch (_) {}
    }
    let chatHistory = loadJson("hh_chat_v1", {});

    function saveChatHistory() {
      try { localStorage.setItem("hh_chat_v1", JSON.stringify(chatHistory)); } catch (_) {}
    }

    function appendChatMessage(user, role, text) {
      if (!chatHistory[user]) chatHistory[user] = [];
      chatHistory[user].push({ role, text, ts: new Date().toISOString() });
      if (chatHistory[user].length > 60) chatHistory[user] = chatHistory[user].slice(-60);
      saveChatHistory();
      renderChatMessages();
    }

    function renderChatMessages() {
      const box = document.getElementById("chat-messages");
      const msgs = chatHistory[activeUser] || [];
      document.getElementById("chat-session-label").textContent = `${activeUser}'s session`;
      if (!msgs.length) {
        box.innerHTML = `<div class="empty">Start a conversation with the Agent as ${escapeHtml(activeUser)}.<br/>Your session stays active even when you close this screen.</div>`;
        return;
      }
      box.innerHTML = msgs.map((m) => {
        if (m.role === "agent") {
          return `<div class="chat-bubble agent md-content">${renderMarkdown(m.text)}</div>`;
        }
        return `<div class="chat-bubble ${escapeHtml(m.role)}">${escapeHtml(m.text)}</div>`;
      }).join("");
      box.scrollTop = box.scrollHeight;
    }

    function openChatSheet() {
      renderChatMessages();
      document.getElementById("chat-sheet").classList.add("open");
      const inp = document.getElementById("chat-input");
      if (inp) inp.focus();
      setTimeout(() => {
        const box = document.getElementById("chat-messages");
        box.scrollTop = box.scrollHeight;
        if (inp) inp.focus();
      }, 30);
    }

    function closeChatSheet() {
      document.getElementById("chat-sheet").classList.remove("open");
    }

    async function clearChatDisplay() {
      chatHistory[activeUser] = [];
      saveChatHistory();
      renderChatMessages();
      try {
        await api("/api/agent/reset", {
          method: "POST",
          body: JSON.stringify({ sender: activeUser }),
        }, 15000);
        toast(`Cleared chat & reset ${activeUser}'s Agent session`);
      } catch (err) {
        if (err && err.isNetworkError) {
          toast("Cleared local chat (offline — session will reset when online)");
        } else {
          toast(`Cleared local chat (session reset warning: ${err.message})`);
        }
      }
    }

    function loadJson(key, fallback) {
      try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
      } catch (_) {
        return fallback;
      }
    }

    function saveCache() {
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(stateCache)); } catch (_) {}
    }

    function saveOutbox() {
      try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox)); } catch (_) {}
      updateConnectionUI();
    }

    function saveAgentOutbox() {
      try { localStorage.setItem(AGENT_OUTBOX_KEY, JSON.stringify(agentOutbox)); } catch (_) {}
      updateConnectionUI();
    }

    let toastTimer = null;
    let toastActionHandler = null;

    function runToastAction() {
      const fn = toastActionHandler;
      toastActionHandler = null;
      const el = document.getElementById("toast");
      if (el) el.classList.remove("show", "has-action");
      if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
      if (typeof fn === "function") fn();
    }

    function toast(msg, opts = null) {
      const el = document.getElementById("toast");
      if (!el) return;
      if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
      toastActionHandler = opts && typeof opts.onAction === "function" ? opts.onAction : null;
      if (opts && opts.actionLabel && toastActionHandler) {
        el.innerHTML = `<span>${escapeHtml(msg)}</span><button type="button" class="toast-action-btn" onclick="runToastAction()">${escapeHtml(opts.actionLabel)}</button>`;
        el.classList.add("has-action");
      } else {
        el.textContent = msg;
        el.classList.remove("has-action");
      }
      el.classList.add("show");
      const dur = (opts && opts.duration) || (toastActionHandler ? 4500 : 2800);
      toastTimer = setTimeout(() => {
        el.classList.remove("show", "has-action");
        toastActionHandler = null;
        toastTimer = null;
      }, dur);
    }

