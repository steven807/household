    async function refresh() {
      try {
        const [projects, allTasks] = await Promise.all([
          api("/api/projects"),
          api("/api/tasks"),
        ]);
        const nextActions = allTasks.filter((t) => t.is_actionable);
        const blockedTasks = allTasks.filter(
          (t) =>
            (t.status === "todo" || t.status === "in_progress") &&
            (t.project_id == null || t.project_status === "active") &&
            (t.blockers || []).length > 0
        );
        const completedTasks = allTasks
          .filter((t) => t.status === "done")
          .sort((a, b) => (b.completed_at || b.updated_at || "").localeCompare(a.completed_at || a.updated_at || ""));
        stateCache = {
          projects,
          allTasks,
          nextActions,
          blockedTasks,
          completedTasks,
          lastSyncedAt: new Date().toISOString(),
        };
        saveCache();
        setOffline(false);
        // Live-sync open checklist if another device updated it (unless local checklist ops are pending sync)
        if (detailTarget && detailTarget.mode === "edit" && detailTarget.kind === "task" && detailTarget.id) {
          const hasPendingChecklistOps = outbox.some((o) => o.kind === "checklist_ops" && o.taskId === detailTarget.id);
          const liveTask = (stateCache.allTasks || []).find((t) => t.id === detailTarget.id);
          if (!hasPendingChecklistOps && liveTask && liveTask.metadata) {
            if (Array.isArray(liveTask.metadata.checklist)) {
              detailChecklist = liveTask.metadata.checklist
                .map((i) => ({ id: String(i.id || ""), text: String(i.text || ""), done: Boolean(i.done) }))
                .filter((i) => i.text);
            }
            detailChecklistOrdered = Boolean(liveTask.metadata.checklist_ordered);
            renderDetailChecklist();
          }
        }
      } catch (err) {
        if (isConnectivityError(err)) {
          setOffline(true);
        } else {
          toast(`Error: ${err.message}`);
        }
      }
      render();
    }

    async function syncAndRefresh(showFeedback = false) {
      if (outbox.length > 0) {
        await flushOutbox();
      }
      await refresh();
      if (!isOffline && agentOutbox.length > 0 && agentStatus !== "error") {
        flushAgentOutbox();
      }
      if (showFeedback) {
        toast(isOffline ? "Still offline — Mac unreachable" : "Refreshed");
      }
    }

    async function syncSubscriptionScope(user) {
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
      try {
        const reg = await navigator.serviceWorker.getRegistration();
        const sub = reg ? await reg.pushManager.getSubscription() : null;
        if (sub) {
          await api("/api/push/subscribe", {
            method: "POST",
            body: JSON.stringify({ scope: user, subscription: sub.toJSON() }),
          });
        }
      } catch (_) {}
    }

    async function syncDeviceTimezone(user) {
      try {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (!tz) return;
        await api("/api/settings/timezone", {
          method: "POST",
          body: JSON.stringify({
            timezone: tz,
            scope: user || activeUser,
            set_default_if_unset: true,
            actor: user || activeUser,
          }),
        });
      } catch (_) {}
    }

    function setActiveUser(user) {
      activeUser = user;
      localStorage.setItem("hh_active_user", user);
      const hdrUser = document.getElementById("header-user-label");
      if (hdrUser) hdrUser.textContent = user || "Household";
      document.querySelectorAll("#prefs-user-toggle button").forEach((btn) => {
        btn.classList.toggle("active", (btn.dataset.member || "").toLowerCase() === user.toLowerCase());
      });
      syncSubscriptionScope(user);
      syncDeviceTimezone(user);
      if (document.getElementById("prefs-modal").classList.contains("open")) {
        loadDigestPrefs(user);
      }
      render();
    }

    async function loadDigestPrefs(user = activeUser) {
      const labelEl = document.getElementById("prefs-digest-user");
      const cb = document.getElementById("prefs-digest-enabled");
      const timeEl = document.getElementById("prefs-digest-time");
      if (labelEl) labelEl.textContent = user;
      if (!cb || !timeEl) return;
      try {
        const cfg = await api(`/api/settings/digest?scope=${encodeURIComponent(user)}`);
        cb.checked = Boolean(cfg.enabled);
        timeEl.value = cfg.time || "08:00";
        timeEl.disabled = !cb.checked;
      } catch (_) {}
    }

    async function saveDigestPrefs() {
      const cb = document.getElementById("prefs-digest-enabled");
      const timeEl = document.getElementById("prefs-digest-time");
      if (!cb || !timeEl) return;
      const enabled = Boolean(cb.checked);
      const time = timeEl.value || "08:00";
      timeEl.disabled = !enabled;
      try {
        const saved = await api("/api/settings/digest", {
          method: "POST",
          body: JSON.stringify({ scope: activeUser, enabled, time, actor: activeUser }),
        });
        toast(saved.enabled ? `Morning Briefing on (${saved.time})` : "Morning Briefing off");
      } catch (err) {
        toast(`Could not save briefing setting: ${err.message}`);
      }
    }

    function openPrefsModal() {
      updateAlertButtonState();
      loadDigestPrefs(activeUser);
      const syncInfo = document.getElementById("prefs-sync-info");
      const last = stateCache.lastSyncedAt
        ? new Date(stateCache.lastSyncedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
        : "Never";
      const agentStateLabel = agentStatus === "error" ? "Unavailable" : (isOffline ? "Offline" : "Ready");
      const localTz = (Intl.DateTimeFormat().resolvedOptions().timeZone) || "UTC";
      syncInfo.textContent = `Backend: ${isOffline ? "Offline" : "Connected"} (${outbox.length} queued) · Agent: ${agentStateLabel} (${agentOutbox.length} queued) · TZ: ${localTz} · Last sync: ${last}`;
      document.getElementById("prefs-modal").classList.add("open");
    }

    function closePrefsModal() {
      document.getElementById("prefs-modal").classList.remove("open");
    }

    let activityFilter = "all";
    let activityRows = [];
    let activityHasMore = false;
    const ACTIVITY_PAGE_SIZE = 25;

    async function openActivitySheet() {
      closePrefsModal();
      applyShowIds();
      document.getElementById("activity-sheet").classList.add("open");
      await loadActivitySheet(false);
    }

    function closeActivitySheet() {
      document.getElementById("activity-sheet").classList.remove("open");
    }

    function setActivityFilter(filter) {
      activityFilter = filter;
      ["all", "auto", "dependency", "task"].forEach((k) => {
        const btn = document.getElementById(`act-filter-${k === "dependency" ? "dep" : k}`);
        if (btn) btn.classList.toggle("active", k === filter);
      });
      loadActivitySheet(false);
    }

    function formatActivityTime(iso) {
      if (!iso) return "";
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return String(iso);
      return d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    }

    function formatActivitySummary(ev) {
      const d = ev.details || {};
      if (ev.entity_type === "notification") {
        const parts = [];
        if (d.title || d.body) parts.push(`${d.title || "Notification"}: ${d.body || ""}`.trim());
        if (typeof d.sent === "number") parts.push(`sent ${d.sent}/${d.matched_devices ?? d.sent}`);
        if (Array.isArray(d.errors) && d.errors.length) parts.push(`err: ${d.errors[0]}`);
        return parts.join(" · ");
      }
      const parts = [];
      if (d.note) parts.push(String(d.note));
      if (d.title) parts.push(`"${d.title}"`);
      if (d.source_query) parts.push(`query: ${d.source_query}`);
      if (d.error) parts.push(`Error: ${d.error}`);
      if (d.timezone) parts.push(`TZ: ${d.timezone}`);
      if (typeof d.ops_count === "number") parts.push(`${d.ops_count} checklist op(s)`);
      if (d.from_scope && d.to_scope) parts.push(`${d.from_scope} → ${d.to_scope}`);
      return parts.join(" · ");
    }

    function renderActivityRows() {
      const box = document.getElementById("activity-content");
      if (!activityRows.length) {
        box.innerHTML = `<div class="empty">No matching activity events yet.</div>`;
        return;
      }
      const cards = activityRows.map((ev) => {
        const when = formatActivityTime(ev.created_at);
        const summary = formatActivitySummary(ev);
        const isAuto = ["gmail-monitor", "reminder-monitor", "notifications", "system"].includes(String(ev.actor || "").toLowerCase());
        const actorStyle = isAuto ? "background:var(--accent-soft);color:var(--accent-text);border-color:var(--accent-border);" : "";
        return `
          <div class="card" style="padding:10px 12px;">
            <div class="card-main">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                <div style="font-size:13px;font-weight:700;">
                  ${escapeHtml(ev.entity_type)}:${escapeHtml(ev.entity_id)} · ${escapeHtml(ev.action)}
                </div>
                <span style="font-size:11px;color:var(--muted);">${escapeHtml(when)}</span>
              </div>
              ${summary ? `<div style="margin-top:4px;font-size:13px;color:var(--text);word-break:break-word;">${escapeHtml(summary)}</div>` : ""}
              <div class="meta-row" style="margin-top:5px;">
                <span class="pill" style="${actorStyle}">${escapeHtml(ev.actor)}</span>
              </div>
            </div>
          </div>
        `;
      }).join("");
      const moreBtn = activityHasMore
        ? `<button type="button" class="mini-btn" style="width:100%;padding:10px;margin-top:4px;" onclick="loadActivitySheet(true)">Load older events…</button>`
        : `<div style="text-align:center;font-size:12px;color:var(--muted);padding:8px 0;">Showing ${activityRows.length} event${activityRows.length === 1 ? "" : "s"} (end of log)</div>`;
      box.innerHTML = cards + moreBtn;
    }

    async function loadActivitySheet(append = false) {
      const box = document.getElementById("activity-content");
      if (!append) {
        activityRows = [];
        activityHasMore = false;
        box.innerHTML = `<div class="empty">Loading activity…</div>`;
      }
      try {
        const params = new URLSearchParams({ limit: String(ACTIVITY_PAGE_SIZE) });
        if (append && activityRows.length) {
          params.set("before_id", String(activityRows[activityRows.length - 1].id));
        }
        if (activityFilter === "auto") {
          params.set("automations_only", "true");
        } else if (activityFilter === "dependency" || activityFilter === "task") {
          params.set("entity_type", activityFilter);
        }
        const rows = await api(`/api/activity?${params.toString()}`);
        activityHasMore = Array.isArray(rows) && rows.length === ACTIVITY_PAGE_SIZE;
        activityRows = append ? [...activityRows, ...(rows || [])] : (rows || []);
        renderActivityRows();
      } catch (err) {
        if (!append) {
          box.innerHTML = `<div class="empty">Could not load activity: ${escapeHtml(err.message)}</div>`;
        } else {
          toast(`Could not load more: ${err.message}`);
        }
      }
    }

    async function openTrashSheet() {
      closePrefsModal();
      document.getElementById("trash-sheet").classList.add("open");
      await loadTrashSheet();
    }

    function closeTrashSheet() {
      document.getElementById("trash-sheet").classList.remove("open");
    }

    function formatTrashDate(iso) {
      if (!iso) return "";
      const d = new Date(iso);
      return Number.isNaN(d.getTime())
        ? String(iso).slice(0, 10)
        : d.toLocaleDateString([], { month: "short", day: "numeric" });
    }

    async function loadTrashSheet() {
      const box = document.getElementById("trash-content");
      const emptyBtn = document.getElementById("empty-trash-btn");
      box.innerHTML = `<div class="empty">Loading Trash...</div>`;
      try {
        const data = await api("/api/trash");
        const projects = data.projects || [];
        const tasks = data.tasks || [];
        const total = projects.length + tasks.length;
        if (emptyBtn) emptyBtn.style.display = total > 0 ? "inline-flex" : "none";
        if (total === 0) {
          box.innerHTML = `<div class="empty">Trash is empty.</div>`;
          return;
        }
        const parts = [];
        if (projects.length) {
          parts.push(`<div class="section-title">Trashed Projects (${projects.length})</div>`);
          for (const p of projects) {
            const when = formatTrashDate(p.deleted_at);
            parts.push(`
              <div class="card">
                <div class="card-main">
                  <div class="card-title">${escapeHtml(p.title)}${idTag(p.id)}</div>
                  <div class="meta-row">
                    <span class="pill">${escapeHtml(p.scope)}</span>
                    ${when ? `<span class="pill">Deleted ${escapeHtml(when)}</span>` : ""}
                  </div>
                </div>
                <div style="display:flex;gap:6px;flex-shrink:0;">
                  <button type="button" class="mini-btn" onclick="restoreFromTrash('project','${escapeHtml(p.id)}')">Restore</button>
                  <button type="button" class="mini-btn" style="color:var(--danger);" onclick="purgeFromTrash('project','${escapeHtml(p.id)}')" aria-label="Delete forever">×</button>
                </div>
              </div>
            `);
          }
        }
        if (tasks.length) {
          parts.push(`<div class="section-title">Trashed Tasks (${tasks.length})</div>`);
          for (const t of tasks) {
            const when = formatTrashDate(t.deleted_at);
            parts.push(`
              <div class="card">
                <div class="card-main">
                  <div class="card-title">${escapeHtml(t.title)}${idTag(t.id)}</div>
                  <div class="meta-row">
                    <span class="pill">${escapeHtml(t.scope)}</span>
                    ${t.project_title ? `<span class="pill">${escapeHtml(t.project_title)}</span>` : ""}
                    ${when ? `<span class="pill">Deleted ${escapeHtml(when)}</span>` : ""}
                  </div>
                </div>
                <div style="display:flex;gap:6px;flex-shrink:0;">
                  <button type="button" class="mini-btn" onclick="restoreFromTrash('task','${escapeHtml(t.id)}')">Restore</button>
                  <button type="button" class="mini-btn" style="color:var(--danger);" onclick="purgeFromTrash('task','${escapeHtml(t.id)}')" aria-label="Delete forever">×</button>
                </div>
              </div>
            `);
          }
        }
        box.innerHTML = parts.join("");
      } catch (err) {
        box.innerHTML = `<div class="empty">Could not load Trash: ${escapeHtml(err.message)}</div>`;
      }
    }

    async function restoreFromTrash(kind, id) {
      try {
        if (kind === "project") {
          await api(`/api/projects/${encodeURIComponent(id)}/restore?actor=${encodeURIComponent(activeUser)}`, {
            method: "POST",
          });
        } else {
          await api(`/api/tasks/${encodeURIComponent(id)}/restore`, {
            method: "POST",
            body: JSON.stringify({ actor: activeUser }),
          });
        }
        toast(kind === "project" ? "Project restored" : "Task restored");
        await loadTrashSheet();
        refresh();
      } catch (err) {
        toast(`Error restoring: ${err.message}`);
      }
    }

    async function purgeFromTrash(kind, id) {
      if (!confirm("Permanently delete this item? This cannot be undone.")) return;
      try {
        if (kind === "project") {
          await api(`/api/projects/${encodeURIComponent(id)}?delete_tasks=true&permanent=true&actor=${encodeURIComponent(activeUser)}`, {
            method: "DELETE",
          });
        } else {
          await api(`/api/tasks/${encodeURIComponent(id)}?permanent=true&actor=${encodeURIComponent(activeUser)}`, {
            method: "DELETE",
          });
        }
        toast("Permanently deleted");
        await loadTrashSheet();
      } catch (err) {
        toast(`Error deleting: ${err.message}`);
      }
    }

    async function emptyTrashFromUI() {
      if (!confirm("Permanently delete everything in Trash? This cannot be undone.")) return;
      try {
        await api("/api/trash/empty", {
          method: "POST",
          body: JSON.stringify({ actor: activeUser }),
        });
        toast("Trash emptied");
        await loadTrashSheet();
      } catch (err) {
        toast(`Error emptying Trash: ${err.message}`);
      }
    }

    function setTab(tab) {
      filterState = defaultFilterState();
      const inp = document.getElementById("filter-input");
      if (inp) inp.value = "";
      activeTab = tab;
      syncTabHighlights();
      render();
      const stale =
        !stateCache.lastSyncedAt ||
        Date.now() - new Date(stateCache.lastSyncedAt).getTime() > 30000;
      if (!isOffline && stale) refresh();
    }

    function applyCompactMode() {
      document.body.classList.toggle("compact", compactMode);
      const det = document.getElementById("density-detailed");
      const cmp = document.getElementById("density-compact");
      if (det) det.classList.toggle("active", !compactMode);
      if (cmp) cmp.classList.toggle("active", compactMode);
    }

    function setCompactMode(flag) {
      compactMode = !!flag;
      localStorage.setItem("hh_compact_mode", compactMode ? "true" : "false");
      applyCompactMode();
    }

    function applyShowIds() {
      document.body.classList.toggle("show-ids", showIds);
      const cb = document.getElementById("dev-show-ids");
      if (cb) cb.checked = showIds;
    }

    function setShowIds(flag) {
      showIds = !!flag;
      localStorage.setItem("hh_show_ids", showIds ? "true" : "false");
      applyShowIds();
    }

    const inFlightCompletions = new Set();

    async function completeTask(taskId, btnEl = null) {
      if (inFlightCompletions.has(taskId)) return;
      const existing =
        (stateCache.nextActions || []).find((t) => t.id === taskId) ||
        (stateCache.allTasks || []).find((t) => t.id === taskId);
      const payload = { actor: activeUser };
      if (existing && existing.recurrence) {
        payload.expected_due_at = existing.due_at || null;
      }
      if (isOffline) {
        enqueueAction({ kind: "complete_task", taskId, payload });
        toast("Saved offline — will mark done when reconnected");
        render();
        return;
      }
      inFlightCompletions.add(taskId);
      if (btnEl) {
        btnEl.classList.add("is-done");
        btnEl.setAttribute("aria-pressed", "true");
      }
      try {
        const res = await api(`/api/tasks/${encodeURIComponent(taskId)}/complete`, {
          method: "POST",
          body: JSON.stringify(payload),
        });
        const unblocked = (res.newly_unblocked || []).length;
        const nxt = res.next_occurrence;
        const undoOpts = res.already_rolled
          ? null
          : { actionLabel: "Undo", duration: 4500, onAction: () => reopenTask(taskId) };
        if (res.already_rolled) {
          toast(nxt && nxt.due_at ? `Already completed (next: ${nxt.due_at})` : "Already completed");
        } else if (nxt && unblocked) {
          toast(`Done! Next: ${nxt.due_at} · Unblocked ${unblocked}`, undoOpts);
        } else if (nxt) {
          toast(`Done! Next occurrence: ${nxt.due_at}`, undoOpts);
        } else if (unblocked) {
          toast(`Done! Unblocked ${unblocked} task(s)`, undoOpts);
        } else {
          toast("Marked done", undoOpts);
        }
        refresh();
      } catch (err) {
        if (isConnectivityError(err)) {
          setOffline(true);
          enqueueAction({ kind: "complete_task", taskId, payload });
          toast("Saved offline — will mark done when reconnected");
          render();
        } else {
          if (btnEl) {
            btnEl.classList.remove("is-done");
            btnEl.setAttribute("aria-pressed", "false");
          }
          toast(`Error: ${err.message}`);
        }
      } finally {
        inFlightCompletions.delete(taskId);
      }
    }

    let quickAddTagCandidates = [];
    let quickAddTagActiveIdx = -1;

    function parseQuickAddInput(raw) {
      const titleParts = [];
      const tags = [];
      for (const tok of String(raw || "").trim().split(/\s+/)) {
        if (!tok) continue;
        if (tok.startsWith("#")) {
          const slug = normalizeTagSlug(tok);
          if (slug) {
            if (!tags.includes(slug)) tags.push(slug);
            continue;
          }
        }
        titleParts.push(tok);
      }
      return { title: titleParts.join(" "), tags };
    }

    function getActiveQuickAddHashToken(inp) {
      const val = inp.value || "";
      const pos = typeof inp.selectionStart === "number" ? inp.selectionStart : val.length;
      const before = val.slice(0, pos);
      const m = /(?:^|\s)(#[^\s]*)$/.exec(before);
      if (!m) return null;
      const token = m[1];
      return {
        start: pos - token.length,
        end: pos,
        token,
        query: normalizeTagSlug(token),
      };
    }

    function collectQuickAddTagCandidates(projectId, query, alreadyTags) {
      const seen = new Set(alreadyTags || []);
      const ordered = [];
      const projTasks = projectId
        ? (stateCache.allTasks || []).filter((t) => t.project_id === projectId)
        : [];
      for (const entry of collectTagsFromTasks(projTasks)) {
        if (!seen.has(entry.tag)) {
          seen.add(entry.tag);
          ordered.push(entry.tag);
        }
      }
      for (const entry of collectKnownTags()) {
        if (!seen.has(entry.tag)) {
          seen.add(entry.tag);
          ordered.push(entry.tag);
        }
      }
      if (!query) return ordered.slice(0, 10);
      const prefixMatches = ordered.filter((tag) => tag.startsWith(query));
      const substrMatches = ordered.filter((tag) => !tag.startsWith(query) && tag.includes(query));
      return [...prefixMatches, ...substrMatches].slice(0, 10);
    }

    function hideQuickAddTagPicker() {
      const picker = document.getElementById("quick-add-tag-picker");
      quickAddTagCandidates = [];
      quickAddTagActiveIdx = -1;
      if (picker) {
        picker.classList.remove("open");
        picker.innerHTML = "";
      }
    }

    function updateQuickAddTagPickerHighlight() {
      const picker = document.getElementById("quick-add-tag-picker");
      if (!picker) return;
      const btns = picker.querySelectorAll(".tag-sug-btn");
      btns.forEach((btn, idx) => {
        btn.classList.toggle("active", idx === quickAddTagActiveIdx);
      });
    }

    function renderQuickAddTagPicker() {
      const form = document.getElementById("inline-quick-add-form");
      const inp = document.getElementById("inline-quick-add");
      const picker = document.getElementById("quick-add-tag-picker");
      if (!form || !inp || !picker) return;
      const active = getActiveQuickAddHashToken(inp);
      if (!active) {
        hideQuickAddTagPicker();
        return;
      }
      const otherText = inp.value.slice(0, active.start) + " " + inp.value.slice(active.end);
      const alreadyTags = parseQuickAddInput(otherText).tags;
      const candidates = collectQuickAddTagCandidates(form.dataset.projectId || "", active.query, alreadyTags);
      if (!candidates.length) {
        hideQuickAddTagPicker();
        return;
      }
      quickAddTagCandidates = candidates;
      if (quickAddTagActiveIdx >= candidates.length) quickAddTagActiveIdx = -1;
      picker.innerHTML =
        `<span style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--muted);margin-right:2px;">Tags</span>` +
        candidates
          .map((tag, idx) => `<button type="button" class="tag-sug-btn${idx === quickAddTagActiveIdx ? " active" : ""}" role="option" onmousedown="event.preventDefault()" onclick="applyQuickAddTagSuggestion('${escapeHtml(tag)}')">#${escapeHtml(tag)}</button>`)
          .join("");
      picker.classList.add("open");
    }

    function applyQuickAddTagSuggestion(slug) {
      const inp = document.getElementById("inline-quick-add");
      if (!inp) return;
      const active = getActiveQuickAddHashToken(inp);
      if (!active) {
        hideQuickAddTagPicker();
        return;
      }
      const val = inp.value || "";
      const before = val.slice(0, active.start);
      const after = val.slice(active.end);
      const needsSpace = !after || !/^\s/.test(after);
      const inserted = `#${slug}${needsSpace ? " " : ""}`;
      inp.value = before + inserted + after;
      const nextPos = before.length + inserted.length;
      inp.focus();
      if (typeof inp.setSelectionRange === "function") {
        inp.setSelectionRange(nextPos, nextPos);
      }
      hideQuickAddTagPicker();
    }

    function handleQuickAddKeydown(e) {
      const picker = document.getElementById("quick-add-tag-picker");
      const open = Boolean(picker && picker.classList.contains("open") && quickAddTagCandidates.length);
      if (!open) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        quickAddTagActiveIdx = (quickAddTagActiveIdx + 1) % quickAddTagCandidates.length;
        updateQuickAddTagPickerHighlight();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        quickAddTagActiveIdx = quickAddTagActiveIdx <= 0 ? quickAddTagCandidates.length - 1 : quickAddTagActiveIdx - 1;
        updateQuickAddTagPickerHighlight();
      } else if (e.key === "Tab") {
        e.preventDefault();
        const pick = quickAddTagCandidates[quickAddTagActiveIdx >= 0 ? quickAddTagActiveIdx : 0];
        if (pick) applyQuickAddTagSuggestion(pick);
      } else if (e.key === "Enter" && quickAddTagActiveIdx >= 0) {
        e.preventDefault();
        const pick = quickAddTagCandidates[quickAddTagActiveIdx];
        if (pick) applyQuickAddTagSuggestion(pick);
      } else if (e.key === "Escape") {
        e.preventDefault();
        hideQuickAddTagPicker();
      }
    }

    function syncInlineQuickAdd(proj) {
      const form = document.getElementById("inline-quick-add-form");
      const inp = document.getElementById("inline-quick-add");
      if (!form || !inp) return;
      if (proj && !filterState.includeDone && !filterState.blockedOnly && !proj._queued) {
        const prevProjId = form.dataset.projectId || "";
        form.dataset.projectId = proj.id;
        inp.placeholder = `+ Add ${proj.status === "list" ? "item" : "task"} to ${proj.title} (#tag)...`;
        if (prevProjId !== proj.id) {
          inp.value = "";
          hideQuickAddTagPicker();
        }
        form.style.display = "";
      } else {
        form.style.display = "none";
        form.dataset.projectId = "";
        hideQuickAddTagPicker();
      }
    }

    async function submitInlineQuickAdd() {
      const form = document.getElementById("inline-quick-add-form");
      const inp = document.getElementById("inline-quick-add");
      if (!form || !inp) return;
      const projectId = form.dataset.projectId || "";
      if (!projectId) return;
      const parsed = parseQuickAddInput(inp.value);
      const title = parsed.title;
      if (!title) {
        if (parsed.tags.length) toast("Enter a title in addition to #tags");
        inp.focus();
        return;
      }
      const scope = defaultScopeForProject(projectId);
      const tags = Array.from(new Set([...filterState.tags, ...parsed.tags]));
      const payload = {
        title,
        project_id: projectId,
        scope,
        priority: "inherit",
        tags: tags.length ? tags : undefined,
        actor: activeUser,
      };
      inp.value = "";
      hideQuickAddTagPicker();
      inp.focus();
      if (isOffline) {
        enqueueAction({ kind: "create_task", payload });
        toast("Queued offline — will sync when reconnected");
        render();
        return;
      }
      try {
        await api("/api/tasks", { method: "POST", body: JSON.stringify(payload) });
        const tagNote = parsed.tags.length ? ` (${parsed.tags.map((t) => `#${t}`).join(" ")})` : "";
        toast(`Added "${title}"${tagNote}`);
        await refresh();
      } catch (err) {
        if (isConnectivityError(err)) {
          setOffline(true);
          enqueueAction({ kind: "create_task", payload });
          toast("Queued offline — will sync when reconnected");
          render();
        } else {
          toast(`Error: ${err.message}`);
        }
      }
    }

    async function reopenTask(taskId, btnEl = null) {
      const payload = { actor: activeUser };
      if (btnEl) {
        btnEl.classList.remove("is-done");
        btnEl.setAttribute("aria-pressed", "false");
      }
      try {
        const res = await api(`/api/tasks/${encodeURIComponent(taskId)}/reopen`, {
          method: "POST",
          body: JSON.stringify(payload),
        });
        const removed = (res.removed_spawned_task_ids || []).length;
        if (res.rolled_back) {
          toast("Undid last completion — restored previous dates");
        } else {
          toast(removed ? "Reopened (removed next scheduled repeat)" : "Task reopened");
        }
        refresh();
      } catch (err) {
        if (isConnectivityError(err)) {
          setOffline(true);
          enqueueAction({ kind: "reopen_task", taskId, payload });
          toast("Saved offline — will reopen when reconnected");
          render();
        } else {
          if (btnEl) {
            btnEl.classList.add("is-done");
            btnEl.setAttribute("aria-pressed", "true");
          }
          toast(`Error: ${err.message}`);
        }
      }
    }

    async function clearBlocker(depId) {
      const payload = { status: "satisfied", satisfied_by: activeUser };
      try {
        const res = await api(`/api/dependencies/${encodeURIComponent(depId)}/resolve`, {
          method: "POST",
          body: JSON.stringify(payload),
        });
        toast(res.task_now_actionable ? "Blocker cleared — task is now Next Action!" : "Blocker cleared");
        refresh();
      } catch (err) {
        if (isConnectivityError(err)) {
          setOffline(true);
          enqueueAction({ kind: "resolve_dep", depId, payload });
          toast("Saved offline — will clear blocker when reconnected");
          render();
        } else {
          toast(`Error: ${err.message}`);
        }
      }
    }

    async function moveProject(projectId, newScope) {
      const payload = { new_scope: newScope, cascade_tasks: "none", actor: activeUser };
      try {
        await api(`/api/projects/${encodeURIComponent(projectId)}/move`, {
          method: "POST",
          body: JSON.stringify(payload),
        });
        toast(`Moved project to ${newScope}`);
        refresh();
      } catch (err) {
        if (isConnectivityError(err)) {
          setOffline(true);
          enqueueAction({ kind: "move_project", projectId, payload });
          toast("Saved offline — will move project when reconnected");
          render();
        } else {
          toast(`Error: ${err.message}`);
        }
      }
    }

    function handleProjectStatusChange(projectId, newStatus, selectEl) {
      if (newStatus === "completed") {
        const openCount = (stateCache.allTasks || []).filter(
          (t) => t.project_id === projectId && (t.status === "todo" || t.status === "in_progress")
        ).length;
        if (openCount > 0) {
          const proj = (stateCache.projects || []).find((p) => p.id === projectId);
          pendingConfirmAction = {
            type: "complete_project",
            projectId,
            selectEl,
            prevStatus: proj ? proj.status : "active",
          };
          document.getElementById("confirm-title").textContent = "Complete Project?";
          document.getElementById("confirm-title").style.color = "var(--text)";
          document.getElementById("confirm-message").textContent =
            `"${proj ? proj.title : projectId}" still has ${openCount} open task(s).`;
          const cascadeWrap = document.getElementById("confirm-cascade-wrap");
          const cascadeBox = document.getElementById("confirm-cascade");
          cascadeBox.checked = false;
          cascadeWrap.lastChild.textContent = ` Also mark its ${openCount} open task(s) Done`;
          cascadeWrap.style.display = "flex";
          const btn = document.querySelector("#confirm-modal .danger-solid-btn");
          btn.textContent = "Complete Project";
          btn.style.background = "var(--accent)";
          document.getElementById("confirm-modal").classList.add("open");
          return;
        }
      }
      updateProjectField(projectId, { status: newStatus });
    }

    async function updateProjectField(projectId, fields) {
      const payload = { ...fields, actor: activeUser };
      try {
        await api(`/api/projects/${encodeURIComponent(projectId)}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        toast("Project updated");
        refresh();
      } catch (err) {
        if (isConnectivityError(err)) {
          setOffline(true);
          enqueueAction({ kind: "update_project", projectId, payload });
          toast("Saved offline — will update project when reconnected");
          render();
        } else {
          toast(`Error: ${err.message}`);
        }
      }
    }

