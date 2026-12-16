    let detailTarget = null;
    let detailActiveTab = "notes";
    let detailChecklist = [];
    let editingChecklistIdx = null;
    let detailChecklistOrdered = false;
    let detailTags = [];
    let detailBlockersCount = 0;

    function renderDetailTags() {
      const box = document.getElementById("d-tag-chips");
      if (!box) return;
      box.innerHTML = detailTags.map((slug) => `
        <span class="tag-chip">#${escapeHtml(slug)}<button type="button" onclick="event.stopPropagation(); removeDetailTag('${escapeHtml(slug)}')" aria-label="Remove tag ${escapeHtml(slug)}">×</button></span>
      `).join("");
    }

    function addDetailTag(raw) {
      const parts = String(raw || "").split(/[,\s]+/).map(normalizeTagSlug).filter(Boolean);
      let changed = false;
      for (const slug of parts) {
        if (!detailTags.includes(slug)) {
          detailTags.push(slug);
          changed = true;
        }
      }
      if (changed) renderDetailTags();
      renderTagSuggestions(true);
    }

    function removeDetailTag(slug) {
      detailTags = detailTags.filter((t) => t !== slug);
      renderDetailTags();
      renderTagSuggestions(false);
    }

    function commitPendingTagInput() {
      const inp = document.getElementById("d-tag-input");
      if (!inp) return;
      const raw = inp.value.trim();
      if (raw) {
        addDetailTag(raw);
        inp.value = "";
      }
    }

    function handleTagInputKeydown(e) {
      const inp = e.target;
      if (e.key === "Enter" || e.key === "," || e.key === " ") {
        if (inp.value.trim()) {
          e.preventDefault();
          commitPendingTagInput();
        } else if (e.key === "Enter") {
          e.preventDefault();
        }
      } else if (e.key === "Backspace" && !inp.value && detailTags.length) {
        detailTags.pop();
        renderDetailTags();
        renderTagSuggestions(true);
      }
    }

    function renderTagSuggestions(show = false) {
      const box = document.getElementById("d-tag-suggestions");
      const inp = document.getElementById("d-tag-input");
      if (!box || !inp) return;
      const q = normalizeTagSlug(inp.value);
      const candidates = collectKnownTags()
        .filter((x) => !detailTags.includes(x.tag) && (!q || x.tag.includes(q)))
        .slice(0, 8);
      if (!candidates.length || (!show && !box.classList.contains("open"))) {
        box.classList.remove("open");
        box.innerHTML = "";
        return;
      }
      box.innerHTML = candidates.map((x) => `
        <button type="button" class="tag-sug-btn" onmousedown="event.preventDefault(); addDetailTag('${escapeHtml(x.tag)}'); document.getElementById('d-tag-input').value = ''; document.getElementById('d-tag-input').focus();">#${escapeHtml(x.tag)}</button>
      `).join("");
      box.classList.add("open");
    }

    function hideTagSuggestions() {
      const box = document.getElementById("d-tag-suggestions");
      if (box) box.classList.remove("open");
    }

    function setDetailTab(tabName) {
      detailActiveTab = tabName;
      document.querySelectorAll("#d-tabs .detail-tab").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.dtab === tabName);
      });
      ["notes", "checklist", "blockers", "schedule"].forEach((name) => {
        const pane = document.getElementById(`d-pane-${name}`);
        if (pane) pane.classList.toggle("active", name === tabName);
      });
      const body = document.getElementById("detail-body");
      if (body) body.scrollTop = 0;
    }

    function updateDetailTabBadges() {
      const notesBtn = document.querySelector('#d-tabs .detail-tab[data-dtab="notes"]');
      const checkBtn = document.querySelector('#d-tabs .detail-tab[data-dtab="checklist"]');
      const blockBtn = document.querySelector('#d-tabs .detail-tab[data-dtab="blockers"]');
      const schedBtn = document.querySelector('#d-tabs .detail-tab[data-dtab="schedule"]');

      if (notesBtn) {
        const hasNotes = Boolean((document.getElementById("d-notes").value || "").trim());
        notesBtn.innerHTML = hasNotes ? `Notes<span class="tab-dot"></span>` : "Notes";
      }
      if (checkBtn) {
        if (detailChecklist.length) {
          const doneCount = detailChecklist.filter((i) => i.done).length;
          checkBtn.textContent = `List ${doneCount}/${detailChecklist.length}`;
        } else {
          checkBtn.textContent = "Checklist";
        }
      }
      if (blockBtn) {
        blockBtn.textContent = detailBlockersCount > 0 ? `Blockers (${detailBlockersCount})` : "Blockers";
      }
      if (schedBtn) {
        const hasSched = Boolean(
          document.getElementById("d-defer").value ||
          document.getElementById("d-remind").value ||
          (document.getElementById("d-repeat-freq").value && document.getElementById("d-repeat-freq").value !== "none")
        );
        schedBtn.innerHTML = hasSched ? `Schedule<span class="tab-dot"></span>` : "Schedule";
      }
    }

    function makeChecklistId() {
      return `${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 6)}`;
    }

    function _syncLocalChecklistCache(taskId, list, ordered = detailChecklistOrdered) {
      for (const arr of [stateCache.allTasks, stateCache.nextActions, stateCache.blockedTasks, stateCache.completedTasks]) {
        if (!Array.isArray(arr)) continue;
        const found = arr.find((t) => t.id === taskId);
        if (found) {
          found.metadata = { ...(found.metadata || {}), checklist: list, checklist_ordered: Boolean(ordered) };
        }
      }
      saveCache();
      render();
    }

    async function persistChecklistOps(ops) {
      if (!ops || !ops.length) return;
      if (!detailTarget || detailTarget.mode !== "edit" || detailTarget.kind !== "task" || !detailTarget.id) {
        return;
      }
      const taskId = detailTarget.id;
      const cleanList = detailChecklist.map((i) => ({ id: i.id || "", text: i.text, done: i.done }));
      if (detailTarget.isQueuedCreate) {
        const entry = outbox.find((o) => o.id === taskId && o.kind === "create_task");
        if (entry) {
          entry.payload.metadata = {
            ...(entry.payload.metadata || {}),
            checklist: cleanList,
            checklist_ordered: detailChecklistOrdered,
          };
          saveOutbox();
          render();
        }
        return;
      }
      const payload = {
        ops,
        actor: activeUser,
      };
      // Optimistically update local cache so badges stay in sync immediately
      _syncLocalChecklistCache(taskId, cleanList, detailChecklistOrdered);
      if (isOffline) {
        enqueueAction({ kind: "checklist_ops", taskId, payload });
        return;
      }
      try {
        const updated = await api(`/api/tasks/${encodeURIComponent(taskId)}/checklist`, {
          method: "POST",
          body: JSON.stringify(payload),
        });
        if (updated && updated.metadata) {
          const serverList = Array.isArray(updated.metadata.checklist)
            ? updated.metadata.checklist
                .map((i) => ({ id: String(i.id || ""), text: String(i.text || ""), done: Boolean(i.done) }))
                .filter((i) => i.text)
            : cleanList;
          const serverOrdered = Boolean(updated.metadata.checklist_ordered);
          if (detailTarget && detailTarget.id === taskId) {
            detailChecklist = serverList;
            detailChecklistOrdered = serverOrdered;
            if (updated.updated_at) detailTarget.loadedUpdatedAt = updated.updated_at;
            renderDetailChecklist();
          }
          _syncLocalChecklistCache(taskId, serverList, serverOrdered);
        }
      } catch (err) {
        if (isConnectivityError(err)) {
          setOffline(true);
          enqueueAction({ kind: "checklist_ops", taskId, payload });
        } else {
          toast(`Error saving checklist: ${err.message}`);
        }
      }
    }

    function renderDetailChecklist() {
      const box = document.getElementById("d-checklist-items");
      const footer = document.getElementById("d-checklist-footer");
      const clearBtn = document.getElementById("d-clear-checked-btn");
      document.querySelectorAll("#d-checklist-mode-seg .detail-tab").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.cmode === (detailChecklistOrdered ? "ordered" : "unordered"));
      });
      const newInp = document.getElementById("d-checklist-new");
      if (newInp) {
        newInp.placeholder = detailChecklistOrdered
          ? "Add step(s), comma-separated..."
          : "Add item(s), comma-separated...";
      }
      const doneCount = detailChecklist.filter((i) => i.done).length;
      updateDetailTabBadges();
      if (footer && clearBtn) {
        footer.style.display = !detailChecklistOrdered && doneCount > 0 ? "block" : "none";
        clearBtn.textContent = `Clear checked (${doneCount})`;
      }
      if (!detailChecklist.length) {
        box.innerHTML = `<div style="font-size:13px;color:var(--muted);padding:6px 0;">No checklist items yet. Type above to add one (or comma-separate several).</div>`;
        return;
      }
      const indexed = detailChecklist.map((item, idx) => ({ item, idx }));
      const renderRowText = (item, idx) => {
        if (editingChecklistIdx === idx) {
          return `<input id="checklist-edit-input" class="checklist-edit-input" type="text" value="${escapeHtml(item.text)}" onkeydown="handleChecklistEditKey(event, ${idx})" onblur="commitChecklistEdit(${idx})" />`;
        }
        return `<span onclick="toggleChecklistItem(${idx})" style="cursor:pointer;">${escapeHtml(item.text)}</span>`;
      };
      const renderEditBtn = (idx) =>
        editingChecklistIdx === idx
          ? ""
          : `<button type="button" class="mini-btn" style="padding:2px 6px;" onclick="startEditChecklistItem(${idx})" aria-label="Edit item" title="Edit">✎</button>`;
      if (detailChecklistOrdered) {
        // Ordered steps: preserve exact 1, 2, 3 order even when checked, with compact reorder controls
        const lastIdx = detailChecklist.length - 1;
        box.innerHTML = indexed.map(({ item, idx }) => `
          <div class="checklist-row ${item.done ? "done" : ""}">
            <div class="checklist-step-num">${idx + 1}.</div>
            <input type="checkbox" ${item.done ? "checked" : ""} onchange="toggleChecklistItem(${idx})" />
            ${renderRowText(item, idx)}
            ${renderEditBtn(idx)}
            <button type="button" class="mini-btn checklist-move-btn" ${idx === 0 ? "disabled" : ""} onclick="moveChecklistItem(${idx}, -1)" aria-label="Move up" title="Move up">↑</button>
            <button type="button" class="mini-btn checklist-move-btn" ${idx === lastIdx ? "disabled" : ""} onclick="moveChecklistItem(${idx}, 1)" aria-label="Move down" title="Move down">↓</button>
            <button type="button" class="mini-btn" style="padding:2px 7px;" onclick="removeChecklistItem(${idx})" aria-label="Remove">×</button>
          </div>
        `).join("");
        return;
      }
      // Unordered: unchecked items first, checked items sink cleanly to the bottom
      const ordered = [
        ...indexed.filter((x) => !x.item.done),
        ...indexed.filter((x) => x.item.done),
      ];
      box.innerHTML = ordered.map(({ item, idx }) => `
        <div class="checklist-row ${item.done ? "done" : ""}">
          <input type="checkbox" ${item.done ? "checked" : ""} onchange="toggleChecklistItem(${idx})" />
          ${renderRowText(item, idx)}
          ${renderEditBtn(idx)}
          <button type="button" class="mini-btn" style="padding:2px 7px;" onclick="removeChecklistItem(${idx})" aria-label="Remove">×</button>
        </div>
      `).join("");
    }

    function startEditChecklistItem(idx) {
      if (!detailChecklist[idx]) return;
      editingChecklistIdx = idx;
      renderDetailChecklist();
      const inp = document.getElementById("checklist-edit-input");
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    }

    function handleChecklistEditKey(event, idx) {
      if (event.key === "Enter") {
        event.preventDefault();
        commitChecklistEdit(idx);
      } else if (event.key === "Escape") {
        event.preventDefault();
        cancelChecklistEdit();
      }
    }

    function cancelChecklistEdit() {
      if (editingChecklistIdx === null) return;
      editingChecklistIdx = null;
      renderDetailChecklist();
    }

    function commitChecklistEdit(idx) {
      if (editingChecklistIdx !== idx) return;
      const item = detailChecklist[idx];
      const inp = document.getElementById("checklist-edit-input");
      const nextText = inp ? inp.value.trim() : "";
      editingChecklistIdx = null;
      if (item && nextText && nextText !== item.text) {
        const oldText = item.text;
        item.text = nextText;
        renderDetailChecklist();
        persistChecklistOps([{ op: "rename", id: item.id || undefined, text: oldText, new_text: nextText }]);
      } else {
        renderDetailChecklist();
      }
    }

    function toggleChecklistOrdered(ordered) {
      const next = Boolean(ordered);
      if (next === detailChecklistOrdered) return;
      detailChecklistOrdered = next;
      renderDetailChecklist();
      persistChecklistOps([{ op: "set_ordered", ordered: detailChecklistOrdered }]);
    }

    function moveChecklistItem(idx, delta) {
      const newIdx = idx + delta;
      if (newIdx < 0 || newIdx >= detailChecklist.length) return;
      editingChecklistIdx = null;
      const item = detailChecklist[idx];
      detailChecklist.splice(idx, 1);
      detailChecklist.splice(newIdx, 0, item);
      renderDetailChecklist();
      persistChecklistOps([{ op: "move", id: item.id || undefined, text: item.text, delta }]);
    }

    function addChecklistItem() {
      const inp = document.getElementById("d-checklist-new");
      const raw = inp.value.trim();
      if (!raw) return;
      const parts = raw.split(/[,\n]+/).map((s) => s.trim()).filter(Boolean);
      const ops = [];
      for (const text of parts) {
        const existing = detailChecklist.find((i) => i.text.toLowerCase() === text.toLowerCase());
        if (existing) {
          if (existing.done) {
            existing.done = false; // re-add checked item back to top!
            ops.push({ op: "add", id: existing.id || undefined, text });
          }
        } else {
          const cid = makeChecklistId();
          detailChecklist.push({ id: cid, text, done: false });
          ops.push({ op: "add", id: cid, text });
        }
      }
      inp.value = "";
      if (ops.length) {
        renderDetailChecklist();
        persistChecklistOps(ops);
      }
      inp.focus();
    }

    function toggleChecklistItem(idx) {
      const item = detailChecklist[idx];
      if (!item) return;
      editingChecklistIdx = null;
      item.done = !item.done;
      renderDetailChecklist();
      persistChecklistOps([{ op: "set_done", id: item.id || undefined, text: item.text, done: item.done }]);
    }

    function removeChecklistItem(idx) {
      const item = detailChecklist[idx];
      if (!item) return;
      editingChecklistIdx = null;
      detailChecklist.splice(idx, 1);
      renderDetailChecklist();
      persistChecklistOps([{ op: "remove", id: item.id || undefined, text: item.text }]);
    }

    function clearCheckedItems() {
      const checkedIds = detailChecklist.filter((i) => i.done && i.id).map((i) => i.id);
      const before = detailChecklist.length;
      detailChecklist = detailChecklist.filter((i) => !i.done);
      if (detailChecklist.length !== before) {
        renderDetailChecklist();
        persistChecklistOps([{ op: "clear_checked", ids: checkedIds.length ? checkedIds : undefined }]);
        toast("Cleared checked items");
      }
    }

    let selectedBlockerTaskId = null;
    let selectedBlockerTaskTitle = "";
    let detailBlockers = [];
    let detailPendingBlockers = [];

    function setBlockerType(type) {
      const t = type || "task";
      document.getElementById("b-type").value = t;
      document.querySelectorAll("#b-type-seg .detail-tab").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.btype === t);
      });
      document.getElementById("b-task-wrap").style.display = t === "task" ? "block" : "none";
      document.getElementById("b-date-wrap").style.display = t === "date" ? "block" : "none";
      document.getElementById("b-email-wrap").style.display = t === "email" ? "block" : "none";
    }

    function resetBlockerInputs() {
      selectedBlockerTaskId = null;
      selectedBlockerTaskTitle = "";
      document.getElementById("b-task-search").value = "";
      document.getElementById("b-task-selected").style.display = "none";
      document.getElementById("b-task-picker").style.display = "none";
      document.getElementById("b-date").value = "";
      document.getElementById("b-email-desc").value = "";
      document.getElementById("b-email-query").value = "";
      const testBox = document.getElementById("b-email-test-result");
      if (testBox) { testBox.style.display = "none"; testBox.innerHTML = ""; }
    }

    async function testEmailBlockerQuery(explicitQuery = null) {
      const q = (explicitQuery !== null ? explicitQuery : document.getElementById("b-email-query").value).trim();
      const box = document.getElementById("b-email-test-result");
      if (!q) {
        toast("Enter a Gmail query to test");
        return;
      }
      if (box) {
        box.style.display = "block";
        box.textContent = `Testing Gmail query: ${q} …`;
      }
      try {
        const memberParam = activeUser ? `&member=${encodeURIComponent(activeUser)}` : "";
        const res = await api(`/api/gmail/test-query?q=${encodeURIComponent(q)}&max_results=3${memberParam}`, {}, 15000);
        const matches = res.matches || [];
        if (box) {
          if (!matches.length) {
            box.innerHTML = `<strong>0 recent matches</strong> for <code>${escapeHtml(res.effective_query || q)}</code>`;
          } else {
            const lines = matches.map(
              (m) => `<div style="margin-top:3px;">• <strong>${escapeHtml(m.subject)}</strong> <span style="opacity:0.8;">(${escapeHtml(m.from)})</span></div>`
            ).join("");
            box.innerHTML = `<strong>${matches.length} recent match${matches.length === 1 ? "" : "es"}</strong> for <code>${escapeHtml(res.effective_query || q)}</code>${lines}`;
          }
        }
      } catch (err) {
        if (box) {
          box.innerHTML = `<span style="color:var(--danger);">Test failed: ${escapeHtml(err.message)}</span>`;
        } else {
          toast(`Test failed: ${err.message}`);
        }
      }
    }

    async function editEmailBlockerQuery(depId) {
      const b = detailBlockers.find((x) => x.id === depId);
      if (!b) return;
      const next = prompt("Edit Gmail query for this email blocker:", b.source_query || "");
      if (next === null) return;
      try {
        const updated = await api(`/api/dependencies/${encodeURIComponent(depId)}`, {
          method: "PATCH",
          body: JSON.stringify({ source_query: next.trim(), actor: activeUser }),
        });
        b.source_query = updated.source_query || "";
        renderDetailBlockersRows();
        refresh();
        toast("Updated Gmail query");
      } catch (err) {
        toast(`Error updating query: ${err.message}`);
      }
    }

    function toggleDownstreamPanel(forceOpen = null) {
      const panel = document.getElementById("d-downstream-panel");
      if (!panel) return;
      const open = forceOpen !== null ? forceOpen : !panel.classList.contains("open");
      panel.classList.toggle("open", open);
    }

    function renderDetailBlockersRows() {
      const listEl = document.getElementById("d-blockers-list");
      const total = detailBlockers.length + detailPendingBlockers.length;
      detailBlockersCount = total;
      updateDetailTabBadges();

      if (!total) {
        listEl.innerHTML = `<div style="font-size:13px;color:var(--muted);padding:6px 0;">No active blockers.</div>`;
        return;
      }
      const savedHtml = detailBlockers.map((b) => {
        const isEmail = b.dep_type === "email";
        const queryLine = isEmail
          ? `<div style="margin-top:3px;font-size:12px;color:var(--muted);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all;">Query: ${b.source_query ? escapeHtml(b.source_query) : "(none)"}</div>`
          : "";
        const emailBtns = isEmail && b.id
          ? `<button type="button" class="mini-btn" style="padding:2px 7px;font-size:11px;" onclick="editEmailBlockerQuery('${escapeHtml(b.id)}')">Edit</button>` +
            (b.source_query ? `<button type="button" class="mini-btn" style="padding:2px 7px;font-size:11px;" onclick="testEmailBlockerQuery('${escapeHtml(b.source_query).replace(/'/g, "\\'")}')">Test</button>` : "")
          : "";
        return `
        <div class="checklist-row" style="align-items:flex-start;">
          <span style="flex:1;min-width:0;">${blockerTypeIcon(b.dep_type)}${idTag(b.id)} ${escapeHtml(b.description)}${blockerStateNoteHtml(b)}${queryLine}</span>
          <div style="display:flex;gap:4px;flex-shrink:0;">
            ${emailBtns}
            ${b.id ? `<button type="button" class="mini-btn" style="padding:2px 7px;" onclick="openClearBlockerConfirm('${escapeHtml(b.id)}', '${escapeHtml(b.dep_type)}', '${escapeHtml(b.description).replace(/'/g, "\\'")}')" aria-label="Clear blocker">×</button>` : ""}
          </div>
        </div>`;
      }).join("");
      const pendingHtml = detailPendingBlockers.map((p, idx) => `
        <div class="checklist-row">
          <span>${blockerTypeIcon(p.payload.dep_type)} ${escapeHtml(p.label)}</span>
          <button type="button" class="mini-btn" style="padding:2px 7px;" onclick="removePendingBlocker(${idx})" aria-label="Remove blocker">×</button>
        </div>
      `).join("");
      listEl.innerHTML = savedHtml + pendingHtml;
    }

    function removePendingBlocker(idx) {
      detailPendingBlockers.splice(idx, 1);
      if (detailTarget && detailTarget.isQueuedCreate) {
        const entry = outbox.find((o) => o.id === detailTarget.id && o.kind === "create_task");
        if (entry) {
          entry.pendingBlockers = detailPendingBlockers.slice();
          saveOutbox();
        }
      }
      renderDetailBlockersRows();
    }

    function renderDetailBlockersList(item) {
      const downstreamBtn = document.getElementById("d-downstream-btn");
      const downstreamPanel = document.getElementById("d-downstream-panel");
      const unblocksListEl = document.getElementById("d-unblocks-list");
      detailBlockers = ((item && item.blockers) || []).slice();
      const downstream = item && item.id
        ? (stateCache.allTasks || []).filter(
            (t) =>
              (t.status === "todo" || t.status === "in_progress") &&
              (t.blockers || []).some((b) => b.dep_type === "task" && b.target_task_id === item.id)
          )
        : [];

      renderDetailBlockersRows();

      if (downstreamPanel) downstreamPanel.classList.remove("open");
      if (downstream.length) {
        if (downstreamBtn) {
          downstreamBtn.textContent = `🔓 ${downstream.length}`;
          downstreamBtn.title = `Needed by ${downstream.length} task(s) — tap to view`;
          downstreamBtn.style.display = "inline-block";
        }
        unblocksListEl.innerHTML = downstream.map((t) => `
          <div class="blocker-item" style="margin-bottom:6px;">
            <span onclick="openDetailModal('task', '${escapeHtml(t.id)}')" style="cursor:pointer;color:var(--accent-text);font-weight:600;">→ ${escapeHtml(t.title)}${idTag(t.id)}</span>
            ${scopeBadge(t.scope)}
          </div>
        `).join("");
      } else {
        if (downstreamBtn) downstreamBtn.style.display = "none";
        unblocksListEl.innerHTML = "";
      }
    }

    function renderBlockerTaskPicker() {
      const picker = document.getElementById("b-task-picker");
      const raw = (document.getElementById("b-task-search").value || "").trim();
      const tokens = raw.toLowerCase().split(/\s+/).filter(Boolean);
      const { nextList, blockedList } = applyOutboxToView(
        stateCache.projects || [],
        stateCache.nextActions || [],
        stateCache.blockedTasks || [],
        stateCache.completedTasks || []
      );
      const me = activeUser.toLowerCase();
      const seen = new Set();
      const candidates = [];
      for (const t of [...nextList, ...blockedList]) {
        if (seen.has(t.id)) continue;
        seen.add(t.id);
        if (detailTarget && t.id === detailTarget.id) continue;
        if (t._queued) continue;
        const s = (t.scope || "").toLowerCase();
        if (s !== me && s !== "shared") continue;
        if (!tokens.length) {
          candidates.push({ t, score: 1 });
        } else {
          const res = scoreItemSearch(tokens, [
            { text: t.title, weight: 100, isTitle: true },
            { text: t.project_title || "", weight: 40, isTitle: false },
          ]);
          if (res) candidates.push({ t, score: res.score });
        }
      }
      candidates.sort((a, b) => b.score - a.score);
      if (!raw && !candidates.length) {
        picker.style.display = "none";
        return;
      }
      if (!candidates.length) {
        picker.style.display = "block";
        picker.innerHTML = `<div class="picker-item" style="color:var(--muted);">No matching open tasks</div>`;
        return;
      }
      picker.style.display = "block";
      picker.innerHTML = candidates.slice(0, 12).map(({ t }) => `
        <div class="picker-item ${selectedBlockerTaskId === t.id ? "selected" : ""}" onclick="selectBlockerTask('${escapeHtml(t.id)}', '${escapeHtml(t.title).replace(/'/g, "\\'")}')">
          ${escapeHtml(t.title)}${idTag(t.id)}${t.project_title ? ` <span style="color:var(--muted);">(${escapeHtml(t.project_title)})</span>` : ""}
        </div>
      `).join("");
    }

    function selectBlockerTask(taskId, title) {
      selectedBlockerTaskId = taskId;
      selectedBlockerTaskTitle = title;
      const sel = document.getElementById("b-task-selected");
      sel.textContent = `Selected: ${title}`;
      sel.style.display = "block";
      document.getElementById("b-task-picker").style.display = "none";
    }

    function autoGrow(el, maxPx = 140) {
      if (!el) return;
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, maxPx)}px`;
    }

    function resizeDetailHeaderFields() {
      requestAnimationFrame(() => {
        autoGrow(document.getElementById("d-title"), 220);
        autoGrow(document.getElementById("d-desc"), 180);
      });
    }

    function handleChatKeydown(e, inputId) {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        sendAgentMessage(e, inputId);
      }
    }

    function askOpenClawForEmailBlocker() {
      if (!detailTarget || detailTarget.kind !== "task") return;
      const title = document.getElementById("d-title").value.trim() || detailTarget.id;
      const taskId = detailTarget.id;
      closeDetailModal();
      openChatSheet();
      const chatInput = document.getElementById("chat-input");
      chatInput.value = `Block task "${title}" (${taskId}) until `;
      autoGrow(chatInput);
      setTimeout(() => {
        autoGrow(chatInput);
        chatInput.focus();
        chatInput.setSelectionRange(chatInput.value.length, chatInput.value.length);
      }, 60);
    }

    function buildPendingBlockerPayload() {
      const depType = document.getElementById("b-type").value;
      if (!depType) return null;
      const payload = { dep_type: depType, actor: activeUser };
      if (depType === "task") {
        if (!selectedBlockerTaskId) return null;
        payload.target_task_id = selectedBlockerTaskId;
        return payload;
      }
      if (depType === "date") {
        const d = document.getElementById("b-date").value;
        if (!d) return null;
        payload.unlock_at = d;
        return payload;
      }
      if (depType === "email") {
        const desc = document.getElementById("b-email-desc").value.trim();
        const q = document.getElementById("b-email-query").value.trim();
        if (!desc && !q) return null;
        payload.description = desc || `Waiting on email (${q})`;
        payload.source_query = q;
        return payload;
      }
      return null;
    }

    let isSubmittingBlocker = false;

    function blockerPreviewLabel(payload) {
      if (payload.dep_type === "task") {
        return selectedBlockerTaskTitle || payload.target_task_id || "Task";
      }
      if (payload.dep_type === "date") {
        return `Until ${payload.unlock_at}`;
      }
      return payload.description || payload.source_query || "Email";
    }

    async function submitAddBlocker() {
      if (isSubmittingBlocker) return;
      if (!detailTarget || detailTarget.kind !== "task") return;
      const depType = document.getElementById("b-type").value;
      const payload = buildPendingBlockerPayload();
      if (!payload) {
        if (depType === "task") toast("Select a prerequisite task first");
        else if (depType === "date") toast("Pick a date first");
        else toast("Enter a description or Gmail query, or tap Ask Agent");
        return;
      }

      const label = blockerPreviewLabel(payload);

      // In Create mode or editing a locally queued create_task, stage locally just like Checklist items
      if (detailTarget.mode === "create" || detailTarget.isQueuedCreate || !detailTarget.id) {
        detailPendingBlockers.push({ payload, label });
        if (detailTarget.isQueuedCreate) {
          const entry = outbox.find((o) => o.id === detailTarget.id && o.kind === "create_task");
          if (entry) {
            entry.pendingBlockers = detailPendingBlockers.slice();
            saveOutbox();
          }
        }
        resetBlockerInputs();
        renderDetailBlockersRows();
        return;
      }

      const taskId = detailTarget.id;
      if (isOffline) {
        enqueueAction({ kind: "add_dependency", taskId, payload });
        detailPendingBlockers.push({ payload, label: `${label} (queued)` });
        resetBlockerInputs();
        renderDetailBlockersRows();
        toast("Blocker queued offline");
        render();
        return;
      }

      const btn = document.getElementById(`b-add-${depType}-btn`);
      isSubmittingBlocker = true;
      if (btn) { btn.disabled = true; btn.textContent = "…"; }
      try {
        const created = await api(`/api/tasks/${encodeURIComponent(taskId)}/dependencies`, {
          method: "POST",
          body: JSON.stringify(payload),
        });
        detailBlockers.push({
          id: created && created.id ? created.id : "",
          dep_type: payload.dep_type,
          description: (created && created.description) || label,
        });
        resetBlockerInputs();
        renderDetailBlockersRows();
        toast("Blocker added");
        refresh();
      } catch (err) {
        if (isConnectivityError(err)) {
          setOffline(true);
          enqueueAction({ kind: "add_dependency", taskId, payload });
          detailPendingBlockers.push({ payload, label: `${label} (queued)` });
          resetBlockerInputs();
          renderDetailBlockersRows();
          toast("Blocker queued offline");
          render();
        } else {
          toast(`Error: ${err.message}`);
        }
      } finally {
        isSubmittingBlocker = false;
        if (btn) { btn.disabled = false; btn.textContent = "+ Add"; }
      }
    }

