    function isConnectivityError(err) {
      if (!err) return false;
      if (err.isNetworkError) return true;
      const status = err.status;
      return status === 502 || status === 503 || status === 504 || status === 0;
    }

    function shortAgentError(msg) {
      const s = String(msg || "Agent unavailable");
      if (/spending cap|spend cap|429|too_many_requests|rate_limit/i.test(s)) {
        return "AI spend cap / rate limit reached";
      }
      return s.length > 110 ? s.slice(0, 107) + "..." : s;
    }

    function updateConnectionUI() {
      const dot = document.getElementById("conn-dot");
      const banner = document.getElementById("conn-banner");
      const bannerText = document.getElementById("conn-banner-text");
      const agentDot = document.getElementById("agent-dot");
      const chatBtnLabel = document.getElementById("chat-btn-label");
      const agentBanner = document.getElementById("agent-banner");
      const agentBannerText = document.getElementById("agent-banner-text");
      const chatSend = document.getElementById("chat-send");
      const chatInput = document.getElementById("chat-input");
      const qCount = outbox.length;
      const aCount = agentOutbox.length;

      // 1. Backend / Task sync status (independent of Agent errors)
      dot.classList.remove("offline", "syncing");
      banner.classList.remove("visible", "syncing");

      if (isSyncing && qCount > 0) {
        dot.classList.add("syncing");
        dot.title = "Syncing tasks";
        banner.classList.add("visible", "syncing");
        bannerText.textContent = `Reconnected — syncing ${qCount} queued task change(s)...`;
      } else if (isOffline) {
        dot.classList.add("offline");
        dot.title = "Backend offline";
        banner.classList.add("visible");
        const suffix = qCount ? ` (${qCount} task change${qCount === 1 ? "" : "s"} queued)` : "";
        bannerText.textContent = `Offline — Mac unreachable${suffix}. Changes are saved locally and will sync automatically when reconnected.`;
      } else {
        dot.title = "Backend connected";
        if (qCount > 0) {
          banner.classList.add("visible", "syncing");
          bannerText.textContent = `${qCount} queued task change(s) waiting to sync.`;
        }
      }

      // 2. Agent status (distinct dot on Agent button + banner inside Agent chat)
      agentDot.classList.remove("syncing", "queued", "error");
      agentBanner.classList.remove("visible", "syncing");
      chatSend.classList.remove("offline-mode");
      chatBtnLabel.textContent = aCount > 0 ? `Agent · ${aCount}` : "Agent";

      if (isAgentSyncing) {
        agentDot.classList.add("syncing");
        agentDot.title = "Agent syncing";
        agentBanner.classList.add("visible", "syncing");
        agentBannerText.textContent = `Sending ${aCount} queued Agent message(s)...`;
      } else if (agentStatus === "error") {
        agentDot.classList.add("error");
        agentDot.title = `Agent error: ${shortAgentError(agentLastError)}`;
        agentBanner.classList.add("visible");
        const qSuffix = aCount ? ` · ${aCount} queued` : "";
        agentBannerText.textContent = `Agent unavailable: ${shortAgentError(agentLastError)}${qSuffix}.`;
        if (!chatSend.disabled) chatSend.textContent = "Queue";
        chatSend.classList.add("offline-mode");
        chatInput.placeholder = "Agent unavailable — queue a message...";
      } else if (isOffline || aCount > 0) {
        agentDot.classList.add("queued");
        agentDot.title = isOffline ? "Agent offline" : `${aCount} Agent message(s) queued`;
        if (isOffline || aCount > 0) {
          agentBanner.classList.add("visible", ...(isOffline ? [] : ["syncing"]));
          agentBannerText.textContent = isOffline
            ? `Offline — ${aCount ? `${aCount} Agent message(s) queued` : "messages will queue until reconnected"}.`
            : `${aCount} queued Agent message(s) waiting to send.`;
        }
        if (isOffline) {
          if (!chatSend.disabled) chatSend.textContent = "Queue";
          chatSend.classList.add("offline-mode");
          chatInput.placeholder = "Offline — queue a message for Agent...";
        } else {
          if (!chatSend.disabled) chatSend.textContent = "Send";
          chatInput.placeholder = "Message Agent...";
        }
      } else {
        agentDot.title = "Agent ready";
        if (!chatSend.disabled) chatSend.textContent = "Send";
        chatInput.placeholder = "Message Agent...";
      }
    }

    function setOffline(offline) {
      const changed = isOffline !== offline;
      isOffline = offline;
      updateConnectionUI();
      if (changed && !offline) {
        if (outbox.length > 0) flushOutbox();
        if (agentOutbox.length > 0 && agentStatus !== "error") flushAgentOutbox();
      }
    }

    async function reloadApp() {
      try {
        if ("serviceWorker" in navigator) {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg) await reg.update().catch(() => {});
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        const res = await fetch(`/?_reload=${Date.now()}`, { cache: "no-store", signal: controller.signal });
        clearTimeout(timer);
        if (res && res.ok && "caches" in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.open(k).then((c) => c.put("/", res.clone()))));
        }
      } catch (_) {}
      window.location.reload();
    }

    async function api(path, opts = {}, timeoutMs = 2500) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(path, {
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          ...opts,
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({ detail: res.statusText }));
          const err = new Error(errBody.detail || `HTTP ${res.status}`);
          err.status = res.status;
          throw err;
        }
        return await res.json();
      } catch (err) {
        if (err.name === "AbortError" || err instanceof TypeError) {
          const netErr = new Error("Backend unreachable");
          netErr.isNetworkError = true;
          throw netErr;
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    }

    function outboxDedupeKey(item) {
      const k = item.kind;
      if (k === "create_task" || k === "create_project") {
        return `${k}:${JSON.stringify(item.payload || {})}`;
      }
      if (k === "complete_task" || k === "reopen_task" || k === "delete_task") {
        return `${k}:${item.taskId || ""}`;
      }
      if (k === "delete_project") {
        return `${k}:${item.projectId || ""}`;
      }
      if (k === "resolve_dep") {
        return `${k}:${item.depId || ""}`;
      }
      if (k === "add_dependency") {
        return `${k}:${item.taskId || ""}:${JSON.stringify(item.payload || {})}`;
      }
      return null;
    }

    function enqueueAction(item) {
      const key = outboxDedupeKey(item);
      if (key && outbox.some((existing) => outboxDedupeKey(existing) === key)) {
        return false;
      }
      outbox.push({
        id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        createdAt: new Date().toISOString(),
        ...item,
      });
      saveOutbox();
      return true;
    }

    function enqueueAgentMessage(payload) {
      agentOutbox.push({
        id: `aq-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        createdAt: new Date().toISOString(),
        kind: "agent_message",
        payload,
      });
      saveAgentOutbox();
      return true;
    }

    async function flushAgentOutbox({ force = false } = {}) {
      if (isAgentSyncing || agentOutbox.length === 0) return false;
      if (!force && (isOffline || agentStatus === "error")) return false;
      isAgentSyncing = true;
      updateConnectionUI();
      let sentAny = false;
      const agentReplies = [];

      while (agentOutbox.length > 0) {
        const item = agentOutbox[0];
        try {
          const res = await api(
            "/api/agent",
            { method: "POST", body: JSON.stringify(item.payload) },
            120000
          );
          agentReplies.push({ sender: item.payload.sender, reply: res.reply });
          agentOutbox.shift();
          agentStatus = "ok";
          agentLastError = "";
          saveAgentOutbox();
          sentAny = true;
        } catch (err) {
          if (err && err.isNetworkError) {
            isOffline = true;
            break;
          }
          // Backend is reachable, but Agent (OpenClaw/LLM) failed (e.g., 502 / 429 spend cap)
          agentStatus = "error";
          agentLastError = err.message || "Agent unavailable";
          break;
        }
      }

      isAgentSyncing = false;
      updateConnectionUI();

      if (agentReplies.length > 0) {
        for (const r of agentReplies) {
          appendChatMessage(r.sender, "agent", r.reply);
        }
        toast("Agent replied to queued message — tap Agent to view");
        refresh();
      }
      return sentAny;
    }

    async function retryAgentQueue() {
      agentStatus = "ok";
      agentLastError = "";
      updateConnectionUI();
      if (agentOutbox.length > 0) {
        const ok = await flushAgentOutbox({ force: true });
        if (!ok && agentStatus === "error") {
          toast(`Agent still unavailable: ${shortAgentError(agentLastError)}`);
        }
      } else {
        toast("Agent status reset");
      }
    }

    function clearAgentQueue() {
      const n = agentOutbox.length;
      agentOutbox = [];
      agentStatus = "ok";
      agentLastError = "";
      saveAgentOutbox();
      toast(n ? `Cleared ${n} queued Agent message(s)` : "Agent queue cleared");
    }

    async function flushOutbox() {
      if (isSyncing || outbox.length === 0) return false;
      isSyncing = true;
      updateConnectionUI();
      let syncedAny = false;

      while (outbox.length > 0) {
        const item = outbox[0];
        try {
          if (item.kind === "create_task") {
            const created = await api("/api/tasks", { method: "POST", body: JSON.stringify(item.payload) });
            if (created && created.id && Array.isArray(item.pendingBlockers)) {
              for (const bp of item.pendingBlockers) {
                await api(`/api/tasks/${encodeURIComponent(created.id)}/dependencies`, {
                  method: "POST",
                  body: JSON.stringify(bp.payload || bp),
                });
              }
            }
          } else if (item.kind === "create_project") {
            await api("/api/projects", { method: "POST", body: JSON.stringify(item.payload) });
          } else if (item.kind === "complete_task") {
            await api(`/api/tasks/${encodeURIComponent(item.taskId)}/complete`, {
              method: "POST",
              body: JSON.stringify(item.payload),
            });
          } else if (item.kind === "resolve_dep") {
            await api(`/api/dependencies/${encodeURIComponent(item.depId)}/resolve`, {
              method: "POST",
              body: JSON.stringify(item.payload),
            });
          } else if (item.kind === "move_project") {
            await api(`/api/projects/${encodeURIComponent(item.projectId)}/move`, {
              method: "POST",
              body: JSON.stringify(item.payload),
            });
          } else if (item.kind === "update_project") {
            await api(`/api/projects/${encodeURIComponent(item.projectId)}`, {
              method: "PATCH",
              body: JSON.stringify(item.payload),
            });
          } else if (item.kind === "update_task") {
            await api(`/api/tasks/${encodeURIComponent(item.taskId)}`, {
              method: "PATCH",
              body: JSON.stringify(item.payload),
            });
          } else if (item.kind === "checklist_ops") {
            await api(`/api/tasks/${encodeURIComponent(item.taskId)}/checklist`, {
              method: "POST",
              body: JSON.stringify(item.payload),
            });
          } else if (item.kind === "reopen_task") {
            await api(`/api/tasks/${encodeURIComponent(item.taskId)}/reopen`, {
              method: "POST",
              body: JSON.stringify(item.payload),
            });
          } else if (item.kind === "delete_task") {
            const q = new URLSearchParams({
              delete_downstream: item.deleteDownstream ? "true" : "false",
              actor: item.actor || "Shared",
            });
            await api(`/api/tasks/${encodeURIComponent(item.taskId)}?${q.toString()}`, {
              method: "DELETE",
            });
          } else if (item.kind === "add_dependency") {
            await api(`/api/tasks/${encodeURIComponent(item.taskId)}/dependencies`, {
              method: "POST",
              body: JSON.stringify(item.payload),
            });
          } else if (item.kind === "delete_project") {
            const q = new URLSearchParams({
              delete_tasks: item.deleteTasks ? "true" : "false",
              actor: item.actor || "Shared",
            });
            await api(`/api/projects/${encodeURIComponent(item.projectId)}?${q.toString()}`, {
              method: "DELETE",
            });
          }
          outbox.shift();
          saveOutbox();
          syncedAny = true;
        } catch (err) {
          if (isConnectivityError(err)) {
            isOffline = true;
            break;
          }
          // Non-connectivity error (e.g., already completed 404): drop item so queue doesn't jam
          outbox.shift();
          saveOutbox();
        }
      }

      isSyncing = false;
      if (outbox.length === 0) isOffline = false;
      updateConnectionUI();

      if (syncedAny) {
        toast("Synced queued offline changes!");
      }
      return syncedAny;
    }

    function applyOutboxToView(projects, nextActions, blockedTasks, completedTasks = []) {
      let projList = projects.map((p) => ({ ...p }));
      let nextList = nextActions.map((t) => ({ ...t }));
      let blockedList = blockedTasks.map((t) => ({ ...t, blockers: [...(t.blockers || [])] }));
      let doneList = completedTasks.map((t) => ({ ...t }));

      for (const item of outbox) {
        if (item.kind === "create_project") {
          projList.unshift({
            id: item.id,
            title: item.payload.title,
            description: item.payload.description || "",
            scope: item.payload.scope || item.payload.actor || "Shared",
            status: "active",
            priority: item.payload.priority || "medium",
            metadata: item.payload.metadata || {},
            _queued: true,
          });
        } else if (item.kind === "create_task") {
          const proj = projList.find((p) => p.id === item.payload.project_id);
          const ownPrio = item.payload.priority || "inherit";
          const effPrio = ownPrio === "inherit" ? (proj ? proj.priority || "medium" : "medium") : ownPrio;
          nextList.unshift({
            id: item.id,
            title: item.payload.title,
            description: item.payload.description || "",
            scope: item.payload.scope || item.payload.actor || "Shared",
            project_id: item.payload.project_id || null,
            project_title: proj ? proj.title : null,
            priority: ownPrio,
            effective_priority: effPrio,
            due_escalated: false,
            due_at: item.payload.due_at || null,
            defer_until: item.payload.defer_until || null,
            recurrence: item.payload.recurrence || null,
            remind_at: item.payload.remind_at || null,
            reminded_at: null,
            metadata: item.payload.metadata || {},
            unblocks_count: 0,
            _queued: true,
          });
        } else if (item.kind === "complete_task") {
          const found = nextList.find((t) => t.id === item.taskId);
          nextList = nextList.filter((t) => t.id !== item.taskId);
          if (found) doneList.unshift({ ...found, status: "done", _queued: true });
        } else if (item.kind === "reopen_task") {
          const found = doneList.find((t) => t.id === item.taskId);
          doneList = doneList.filter((t) => t.id !== item.taskId);
          if (found) nextList.unshift({ ...found, status: "todo", _queued: true });
        } else if (item.kind === "resolve_dep") {
          blockedList = blockedList
            .map((t) => ({ ...t, blockers: (t.blockers || []).filter((b) => b.id !== item.depId) }))
            .filter((t) => t.blockers.length > 0);
        } else if (item.kind === "move_project") {
          projList = projList.map((p) =>
            p.id === item.projectId ? { ...p, scope: item.payload.new_scope, _queued: true } : p
          );
        } else if (item.kind === "update_project") {
          projList = projList.map((p) =>
            p.id === item.projectId
              ? {
                  ...p,
                  title: item.payload.title ?? p.title,
                  description: item.payload.description ?? p.description,
                  status: item.payload.status || p.status,
                  priority: item.payload.priority || p.priority,
                  metadata: { ...(p.metadata || {}), ...(item.payload.metadata || {}) },
                  _queued: true,
                }
              : p
          );
          if (item.payload.status && item.payload.status !== "active") {
            nextList = nextList.filter((t) => t.project_id !== item.projectId);
          }
        } else if (item.kind === "update_task") {
          const patchTask = (t) =>
            t.id === item.taskId
              ? {
                  ...t,
                  title: item.payload.title ?? t.title,
                  description: item.payload.description ?? t.description,
                  project_id: item.payload.clear_project ? null : (item.payload.project_id ?? t.project_id),
                  project_title: item.payload.clear_project
                    ? null
                    : item.payload.project_id
                      ? ((projList.find((p) => p.id === item.payload.project_id) || {}).title || t.project_title)
                      : t.project_title,
                  scope: item.payload.scope || t.scope,
                  priority: item.payload.priority || t.priority,
                  due_at: item.payload.clear_due_at ? null : (item.payload.due_at ?? t.due_at),
                  defer_until: item.payload.clear_defer_until ? null : (item.payload.defer_until ?? t.defer_until),
                  recurrence: item.payload.clear_recurrence ? null : (item.payload.recurrence !== undefined ? item.payload.recurrence : t.recurrence),
                  remind_at: item.payload.clear_remind_at ? null : (item.payload.remind_at !== undefined ? item.payload.remind_at : t.remind_at),
                  reminded_at: item.payload.clear_remind_at || item.payload.remind_at ? null : t.reminded_at,
                  metadata: { ...(t.metadata || {}), ...(item.payload.metadata || {}) },
                  _queued: true,
                }
              : t;
          nextList = nextList.map(patchTask);
          blockedList = blockedList.map(patchTask);
        } else if (item.kind === "delete_task") {
          nextList = nextList.filter((t) => t.id !== item.taskId);
          blockedList = blockedList.filter((t) => t.id !== item.taskId);
        } else if (item.kind === "delete_project") {
          projList = projList.filter((p) => p.id !== item.projectId);
          if (item.deleteTasks) {
            nextList = nextList.filter((t) => t.project_id !== item.projectId);
            blockedList = blockedList.filter((t) => t.project_id !== item.projectId);
          } else {
            const unlink = (t) =>
              t.project_id === item.projectId ? { ...t, project_id: null, project_title: null } : t;
            nextList = nextList.map(unlink);
            blockedList = blockedList.map(unlink);
          }
        }
      }
      return { projList, nextList, blockedList, doneList };
    }

