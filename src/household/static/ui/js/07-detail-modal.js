    let detailScopeTouched = false;

    function defaultScopeForProject(projectId) {
      if (projectId) {
        const proj = (stateCache.projects || []).find((p) => p.id === projectId);
        if (proj && (proj.scope || "").toLowerCase() === getSharedScopeName().toLowerCase()) {
          return getSharedScopeName();
        }
      }
      return activeUser;
    }

    function onDetailProjectChange() {
      syncPriorityInheritLabel();
      if (detailTarget && detailTarget.mode === "create") {
        const projId = document.getElementById("d-project").value;
        if (!detailScopeTouched) {
          document.getElementById("d-scope").value = defaultScopeForProject(projId);
        }
        if (detailTarget.kind === "task") {
          const inList = isListProject(projId);
          document.getElementById("detail-heading").textContent = inList ? "Add Item" : "Add Task";
          document.getElementById("d-title").placeholder = inList ? "Item name" : "What needs to happen?";
        }
      }
    }

    function setDetailPriority(val) {
      document.getElementById("d-priority").value = val || "inherit";
      syncPriorityInheritLabel();
    }

    function syncPriorityInheritLabel() {
      const projId = document.getElementById("d-project").value;
      const cur = document.getElementById("d-priority").value || "inherit";
      const projBtn = document.getElementById("d-prio-project-btn");
      let projPrio = "medium";
      if (projId) {
        const proj = (stateCache.projects || []).find((p) => p.id === projId);
        projPrio = (proj && proj.priority ? proj.priority : "medium").toLowerCase();
      }
      if (projBtn) {
        if (projId) {
          const shortLabel = projPrio === "high" ? "High" : projPrio === "low" ? "Low" : "Med";
          projBtn.textContent = `Project (${shortLabel})`;
          projBtn.style.display = "block";
          projBtn.classList.remove("prio-low", "prio-medium", "prio-high");
          projBtn.classList.add(`prio-${projPrio}`);
        } else {
          projBtn.style.display = "none";
        }
      }
      // When there is no project, an 'inherit' value evaluates to Medium -> highlight Medium cleanly
      const visualVal = !projId && cur === "inherit" ? "medium" : cur;
      document.querySelectorAll("#d-prio-seg .prio-btn").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.prio === visualVal);
      });
    }

    let notesEditing = true;

    function toggleNotesEdit(forceEdit = null) {
      const textarea = document.getElementById("d-notes");
      const preview = document.getElementById("d-notes-preview");
      const btn = document.getElementById("d-notes-toggle");
      const hasNotes = Boolean(textarea.value.trim());

      notesEditing = forceEdit !== null ? forceEdit : !notesEditing;
      if (!hasNotes) notesEditing = true;

      if (notesEditing) {
        preview.style.display = "none";
        textarea.style.display = "block";
        btn.style.display = hasNotes ? "inline-block" : "none";
        btn.textContent = "Preview";
      } else {
        preview.innerHTML = renderMarkdown(textarea.value);
        preview.style.display = "block";
        textarea.style.display = "none";
        btn.style.display = "inline-block";
        btn.textContent = "Edit";
      }
    }

    function visibleProjectsForUser(includeProjectId = null) {
      const me = activeUser.toLowerCase();
      return (stateCache.projects || []).filter((p) => {
        const s = (p.scope || "").toLowerCase();
        return s === me || s === "shared" || (includeProjectId && p.id === includeProjectId);
      });
    }

    function isListProject(projectId) {
      if (!projectId) return false;
      const proj = (stateCache.projects || []).find((p) => p.id === projectId);
      return Boolean(proj && proj.status === "list");
    }

    function syncUnifiedKind() {
      if (!detailTarget || detailTarget.mode !== "create") return;
      const uiKind = document.getElementById("d-kind").value;
      const isProjLike = uiKind === "project" || uiKind === "list";
      detailTarget.kind = isProjLike ? "project" : "task";
      if (uiKind === "list") {
        document.getElementById("dp-status").value = "list";
        document.getElementById("detail-heading").textContent = "Add List";
        document.getElementById("d-title").placeholder = "List name";
      } else if (uiKind === "project") {
        document.getElementById("dp-status").value = "active";
        document.getElementById("detail-heading").textContent = "Add Project";
        document.getElementById("d-title").placeholder = "Project name";
      } else {
        const inList = isListProject(document.getElementById("d-project").value);
        document.getElementById("detail-heading").textContent = inList ? "Add Item" : "Add Task";
        document.getElementById("d-title").placeholder = inList ? "Item name" : "What needs to happen?";
      }
      document.getElementById("d-task-quick-props").style.display = isProjLike ? "none" : "block";
      document.getElementById("d-project-meta-fields").style.display = isProjLike ? "grid" : "none";
      document.getElementById("dp-status-wrap").style.display = "none";
      if (isProjLike) setDetailTab("notes");
    }

    async function undoLastRepeatCompletion() {
      if (!detailTarget || detailTarget.mode !== "edit" || detailTarget.kind !== "task" || !detailTarget.id) return;
      const taskId = detailTarget.id;
      closeDetailModal();
      await reopenTask(taskId);
    }

    function openAddModal(forcedKind = null, preselectedProjectId = null) {
      const inferredProjectId =
        preselectedProjectId || (!forcedKind && filterState.projectId ? filterState.projectId : null);
      const inferredTags =
        !forcedKind && filterState.tags.length ? filterState.tags.slice() : [];
      const uiKind = forcedKind || (hasActiveFilter() ? "task" : (activeTab === "lists" ? "list" : (activeTab === "projects" ? "project" : "task")));
      const kind = (uiKind === "project" || uiKind === "list") ? "project" : "task";
      detailTarget = { mode: "create", kind, id: null };
      document.getElementById("d-kind-wrap").style.display = "block";
      document.getElementById("d-kind").value = uiKind;
      document.getElementById("d-delete-btn").style.display = "none";
      const dpTasksBtn = document.getElementById("dp-tasks-btn");
      if (dpTasksBtn) dpTasksBtn.style.display = "none";
      document.getElementById("detail-heading").textContent = uiKind === "list" ? "Add List" : (uiKind === "project" ? "Add Project" : "Add Task");
      document.getElementById("d-title").value = "";
      document.getElementById("d-desc").value = "";
      document.getElementById("d-notes").value = "";
      toggleNotesEdit(true);
      const warnBox = document.getElementById("d-warnings");
      warnBox.innerHTML = "";
      warnBox.classList.remove("visible");

      // Project fields
      document.getElementById("dp-scope").value = activeUser;
      document.getElementById("dp-priority").value = "medium";
      document.getElementById("dp-status").value = uiKind === "list" ? "list" : "active";
      document.getElementById("dp-status-wrap").style.display = "none";

      // Task fields
      const projSel = document.getElementById("d-project");
      projSel.innerHTML = `<option value="">No project</option>` + visibleProjectsForUser(inferredProjectId).map(
        (p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.title)} (${escapeHtml(p.scope)})</option>`
      ).join("");
      projSel.value = inferredProjectId || "";
      detailScopeTouched = false;
      document.getElementById("d-scope").value = defaultScopeForProject(inferredProjectId);
      setDetailPriority("inherit");
      document.getElementById("d-defer").value = "";
      document.getElementById("d-due").value = "";
      document.getElementById("d-remind").value = "";
      writeRepeatToForm("d", null);
      const lastDoneRow = document.getElementById("d-last-done-row");
      if (lastDoneRow) lastDoneRow.style.display = "none";
      detailPendingBlockers = [];
      resetBlockerInputs();
      setBlockerType("task");
      renderDetailBlockersList(null);
      detailChecklist = [];
      editingChecklistIdx = null;
      detailChecklistOrdered = false;
      detailTags = inferredTags;
      renderDetailTags();
      const tagAddInp = document.getElementById("d-tag-input");
      if (tagAddInp) tagAddInp.value = "";
      hideTagSuggestions();
      document.getElementById("d-checklist-new").value = "";
      renderDetailChecklist();
      setDetailTab("notes");
      updateDetailTabBadges();
      syncUnifiedKind();

      document.getElementById("detail-modal").classList.add("open");
      resizeDetailHeaderFields();
      setTimeout(() => document.getElementById("d-title").focus(), 40);
    }

    function openDetailModal(kind, id, opts = {}) {
      const { projList, nextList, blockedList, doneList } = applyOutboxToView(
        stateCache.projects || [],
        stateCache.nextActions || [],
        stateCache.blockedTasks || [],
        stateCache.completedTasks || []
      );
      const item =
        kind === "project"
          ? projList.find((p) => p.id === id)
          : nextList.find((t) => t.id === id) ||
            blockedList.find((t) => t.id === id) ||
            doneList.find((t) => t.id === id) ||
            (stateCache.allTasks || []).find((t) => t.id === id);
      if (!item) {
        toast("Item not found");
        return;
      }
      const isQueuedCreate = Boolean(id && String(id).startsWith("q-"));
      detailTarget = {
        mode: "edit",
        kind,
        id,
        isQueuedCreate,
        loadedUpdatedAt: item.updated_at || null,
      };
      document.getElementById("d-kind-wrap").style.display = "none";
      document.getElementById("d-delete-btn").style.display = "inline-block";
      const isEditingList = kind === "project" && item.status === "list";
      const isListTask = kind === "task" && isListProject(item.project_id);
      document.getElementById("detail-heading").innerHTML =
        `${isEditingList ? "List" : (kind === "project" ? "Project" : (isListTask ? "Item" : "Task"))}${idTag(id)}`;
      const dTitleEl = document.getElementById("d-title");
      dTitleEl.placeholder = isEditingList ? "List name" : (kind === "project" ? "Project name" : (isListTask ? "Item name" : "What needs to happen?"));
      dTitleEl.value = item.title || "";
      document.getElementById("d-desc").value = item.description || "";
      const notesText = (item.metadata && item.metadata.notes) || "";
      document.getElementById("d-notes").value = notesText;
      toggleNotesEdit(!notesText.trim());
      const warnBox = document.getElementById("d-warnings");
      const warnings = item.constraint_warnings || [];
      if (warnings.length) {
        warnBox.innerHTML = warnings.map((w) => `<div>⚠ ${escapeHtml(w)}</div>`).join("");
        warnBox.classList.add("visible");
      } else {
        warnBox.innerHTML = "";
        warnBox.classList.remove("visible");
      }
      const taskQuickProps = document.getElementById("d-task-quick-props");
      const projMetaFields = document.getElementById("d-project-meta-fields");
      const dpTasksBtn = document.getElementById("dp-tasks-btn");
      if (kind === "task") {
        if (dpTasksBtn) dpTasksBtn.style.display = "none";
        taskQuickProps.style.display = "block";
        projMetaFields.style.display = "none";
        const projSel = document.getElementById("d-project");
        projSel.innerHTML = `<option value="">No project</option>` + visibleProjectsForUser(item.project_id).map(
          (p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.title)} (${escapeHtml(p.scope)})</option>`
        ).join("");
        projSel.value = item.project_id || "";
        document.getElementById("d-scope").value = item.scope || activeUser;
        setDetailPriority(item.priority || "inherit");
        document.getElementById("d-defer").value = (item.defer_until || "").slice(0, 10);
        document.getElementById("d-due").value = (item.due_at || "").slice(0, 10);
        document.getElementById("d-remind").value = isoToLocalInputValue(item.remind_at);
        writeRepeatToForm("d", item.recurrence);
        const lastDoneRow = document.getElementById("d-last-done-row");
        const lastDoneText = document.getElementById("d-last-done-text");
        const undoRollBtn = document.getElementById("d-undo-roll-btn");
        if (lastDoneRow && lastDoneText && undoRollBtn) {
          if (item.last_completed_at) {
            lastDoneText.textContent = `Last done: ${item.last_completed_at.slice(0, 10)}`;
            undoRollBtn.style.display = item.can_undo_roll ? "inline-block" : "none";
            lastDoneRow.style.display = "flex";
          } else {
            lastDoneRow.style.display = "none";
          }
        }
        const queuedEntry = isQueuedCreate ? outbox.find((o) => o.id === id && o.kind === "create_task") : null;
        detailPendingBlockers = queuedEntry && Array.isArray(queuedEntry.pendingBlockers)
          ? queuedEntry.pendingBlockers.slice()
          : [];
        resetBlockerInputs();
        setBlockerType("task");
        renderDetailBlockersList(item);
        if (opts && opts.expandDownstream) {
          toggleDownstreamPanel(true);
        }
        const rawList = (item.metadata && Array.isArray(item.metadata.checklist)) ? item.metadata.checklist : [];
        detailChecklist = rawList.map((i) => ({ id: String(i.id || ""), text: String(i.text || ""), done: Boolean(i.done) })).filter((i) => i.text);
        detailChecklistOrdered = Boolean(item.metadata && item.metadata.checklist_ordered);
        detailTags = getTaskTags(item);
        renderDetailTags();
        const tagEditInp = document.getElementById("d-tag-input");
        if (tagEditInp) tagEditInp.value = "";
        hideTagSuggestions();
        document.getElementById("d-checklist-new").value = "";
        renderDetailChecklist();
        updateDetailTabBadges();

        // Smart default tab: Checklist for checklist/grocery tasks, Blockers if blocked with no detailed notes, else Notes
        const hasDetailedNotes = Boolean(notesText.trim());
        if (detailChecklist.length > 0) {
          setDetailTab("checklist");
        } else if (!hasDetailedNotes && (item.blockers || []).length > 0) {
          setDetailTab("blockers");
        } else {
          setDetailTab("notes");
        }
      } else {
        taskQuickProps.style.display = "none";
        projMetaFields.style.display = "grid";
        document.getElementById("dp-scope").value = item.scope || activeUser;
        document.getElementById("dp-priority").value = item.priority || "medium";
        document.getElementById("dp-status").value = item.status || "active";
        document.getElementById("dp-status-wrap").style.display = "block";
        if (dpTasksBtn) {
          if (!isQueuedCreate) {
            const openCount = (stateCache.allTasks || []).filter(
              (t) => t.project_id === item.id && (t.status === "todo" || t.status === "in_progress")
            ).length;
            dpTasksBtn.textContent = `${item.status === "list" ? "Items" : "Tasks"} (${openCount})`;
            dpTasksBtn.style.display = "inline-block";
          } else {
            dpTasksBtn.style.display = "none";
          }
        }
        const downstreamBtn = document.getElementById("d-downstream-btn");
        if (downstreamBtn) downstreamBtn.style.display = "none";
        toggleDownstreamPanel(false);
        setDetailTab("notes");
      }
      document.getElementById("detail-modal").classList.add("open");
      resizeDetailHeaderFields();
    }

    function openTasksFromProjectModal() {
      if (!detailTarget || detailTarget.kind !== "project" || !detailTarget.id) return;
      const pid = detailTarget.id;
      closeDetailModal();
      openProjectTasks(pid);
    }

    function closeDetailModal() {
      document.getElementById("detail-modal").classList.remove("open");
      detailTarget = null;
    }

    let pendingConfirmAction = null;

    function openDeleteConfirm() {
      if (!detailTarget) return;
      const title = document.getElementById("d-title").value.trim() || "this item";
      const isProject = detailTarget.kind === "project";
      pendingConfirmAction = { type: "delete" };
      document.getElementById("confirm-title").textContent = isProject ? "Move Project to Trash?" : "Move Task to Trash?";
      document.getElementById("confirm-title").style.color = "var(--danger)";
      const cascadeWrap = document.getElementById("confirm-cascade-wrap");
      const cascadeBox = document.getElementById("confirm-cascade");
      cascadeBox.checked = false;
      if (isProject) {
        const taskCount = (stateCache.allTasks || []).filter((t) => t.project_id === detailTarget.id).length;
        document.getElementById("confirm-message").textContent = taskCount
          ? `Move "${title}" to Trash? Its ${taskCount} task(s) will be kept as standalone tasks unless you check the box below. You can restore it anytime from Preferences → Trash.`
          : `Move the empty project "${title}" to Trash? You can restore it anytime from Preferences → Trash.`;
        cascadeWrap.lastChild.textContent = ` Also move all ${taskCount} task(s) in this project to Trash`;
        cascadeWrap.style.display = taskCount > 0 ? "flex" : "none";
      } else {
        const downstream = (stateCache.allTasks || []).filter(
          (t) =>
            (t.status === "todo" || t.status === "in_progress") &&
            (t.blockers || []).some((b) => b.dep_type === "task" && b.target_task_id === detailTarget.id)
        );
        if (downstream.length > 0) {
          const names = downstream.slice(0, 3).map((t) => `"${t.title}"`).join(", ") +
            (downstream.length > 3 ? ` (+${downstream.length - 3} more)` : "");
          document.getElementById("confirm-message").textContent =
            `Move "${title}" to Trash? ${downstream.length} open task(s) depend on it (${names}) and will automatically unblock unless you also move them to Trash.`;
          cascadeWrap.lastChild.textContent = ` Also move those ${downstream.length} dependent task(s) to Trash`;
          cascadeWrap.style.display = "flex";
        } else {
          document.getElementById("confirm-message").textContent =
            `Move "${title}" to Trash? You can restore it anytime from Preferences → Trash.`;
          cascadeWrap.style.display = "none";
        }
      }
      const btn = document.querySelector("#confirm-modal .danger-solid-btn");
      btn.textContent = "Move to Trash";
      btn.style.background = "var(--danger)";
      document.getElementById("confirm-modal").classList.add("open");
    }

    function openClearBlockerConfirm(depId, depType, description) {
      pendingConfirmAction = { type: "clear_blocker", depId };
      document.getElementById("confirm-title").textContent = "Clear Blocker?";
      document.getElementById("confirm-title").style.color = "var(--danger)";
      document.getElementById("confirm-message").textContent =
        `Are you sure you want to manually clear [${depType}] "${description}"?`;
      document.getElementById("confirm-cascade-wrap").style.display = "none";
      const btn = document.querySelector("#confirm-modal .danger-solid-btn");
      btn.textContent = "Yes, Clear";
      btn.style.background = "var(--danger)";
      document.getElementById("confirm-modal").classList.add("open");
    }

    function closeDeleteConfirm(cancelled = true) {
      if (cancelled && pendingConfirmAction && pendingConfirmAction.type === "complete_project" && pendingConfirmAction.selectEl) {
        pendingConfirmAction.selectEl.value = pendingConfirmAction.prevStatus;
      }
      document.getElementById("confirm-modal").classList.remove("open");
      pendingConfirmAction = null;
    }

    async function confirmDelete() {
      const action = pendingConfirmAction;
      const checked = document.getElementById("confirm-cascade").checked;
      closeDeleteConfirm(false);
      if (!action) return;
      if (action.type === "complete_project") {
        await updateProjectField(action.projectId, {
          status: "completed",
          complete_open_tasks: checked,
        });
        return;
      }
      if (action.type === "complete_project_detail") {
        await saveProjectPatch(action.projectId, {
          ...action.payload,
          complete_open_tasks: checked,
        });
        return;
      }
      if (action.type === "clear_blocker") {
        await clearBlocker(action.depId);
        detailBlockers = detailBlockers.filter((b) => b.id !== action.depId);
        renderDetailBlockersRows();
        return;
      }
      if (!detailTarget) return;
      const { kind, id, isQueuedCreate } = detailTarget;
      const deleteTasks = checked;

      if (isQueuedCreate) {
        outbox = outbox.filter((o) => o.id !== id);
        saveOutbox();
        toast(kind === "project" ? "Removed queued project" : "Removed queued task");
        closeDetailModal();
        render();
        return;
      }

      if (kind === "project") {
        const q = new URLSearchParams({
          delete_tasks: deleteTasks ? "true" : "false",
          actor: activeUser,
        });
        try {
          await api(`/api/projects/${encodeURIComponent(id)}?${q.toString()}`, { method: "DELETE" });
          toast("Project moved to Trash");
          closeDetailModal();
          refresh();
        } catch (err) {
          if (isConnectivityError(err)) {
            setOffline(true);
            enqueueAction({ kind: "delete_project", projectId: id, deleteTasks, actor: activeUser });
            toast("Saved offline — will delete project when reconnected");
            closeDetailModal();
            render();
          } else {
            toast(`Error: ${err.message}`);
          }
        }
      } else {
        const q = new URLSearchParams({
          delete_downstream: deleteTasks ? "true" : "false",
          actor: activeUser,
        });
        try {
          const res = await api(`/api/tasks/${encodeURIComponent(id)}?${q.toString()}`, {
            method: "DELETE",
          });
          const extra = res && Array.isArray(res.downstream_deleted_ids) && res.downstream_deleted_ids.length
            ? ` (+${res.downstream_deleted_ids.length} dependent)`
            : "";
          toast(`Task moved to Trash${extra}`);
          closeDetailModal();
          refresh();
        } catch (err) {
          if (isConnectivityError(err)) {
            setOffline(true);
            enqueueAction({ kind: "delete_task", taskId: id, deleteDownstream: deleteTasks, actor: activeUser });
            toast("Saved offline — will delete task when reconnected");
            closeDetailModal();
            render();
          } else {
            toast(`Error: ${err.message}`);
          }
        }
      }
    }

    async function saveProjectPatch(id, payload) {
      const reqPayload =
        detailTarget && detailTarget.loadedUpdatedAt && !("expected_updated_at" in payload)
          ? { ...payload, expected_updated_at: detailTarget.loadedUpdatedAt }
          : payload;
      try {
        await api(`/api/projects/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify(reqPayload),
        });
        toast("Project saved");
        closeDetailModal();
        refresh();
      } catch (err) {
        if (err && err.status === 409) {
          const overwrite = confirm(
            "This project was updated elsewhere since you opened it.\n\nPress OK to overwrite with your changes, or Cancel to reload the latest version."
          );
          if (overwrite) {
            const { expected_updated_at, ...forcePayload } = reqPayload;
            await api(`/api/projects/${encodeURIComponent(id)}`, {
              method: "PATCH",
              body: JSON.stringify(forcePayload),
            });
            toast("Project saved (overwrote newer changes)");
            closeDetailModal();
            refresh();
          } else {
            await refresh();
            openDetailModal("project", id);
            toast("Reloaded latest project");
          }
          return;
        }
        if (isConnectivityError(err)) {
          setOffline(true);
          const { expected_updated_at, ...offlinePayload } = reqPayload;
          enqueueAction({ kind: "update_project", projectId: id, payload: offlinePayload });
          toast("Saved offline — will sync when reconnected");
          closeDetailModal();
          render();
        } else {
          toast(`Error: ${err.message}`);
        }
      }
    }

    let isSubmittingDetail = false;

    async function submitDetailForm(e) {
      e.preventDefault();
      if (isSubmittingDetail || !detailTarget) return;
      const { mode, kind, id } = detailTarget;
      const title = document.getElementById("d-title").value.trim();
      const description = document.getElementById("d-desc").value.trim();
      const notes = document.getElementById("d-notes").value;
      const saveBtn = document.getElementById("d-save-btn");

      isSubmittingDetail = true;
      if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = "Saving…"; }

      try {
        if (kind === "project") {
          const scope = document.getElementById("dp-scope").value;
          const priority = document.getElementById("dp-priority").value;
          if (mode === "create") {
            const status = document.getElementById("dp-status").value || "active";
            const payload = { title, description, scope, priority, status, metadata: { notes }, actor: activeUser };
            if (isOffline) {
              enqueueAction({ kind: "create_project", payload });
              toast("Project queued offline — will sync when reconnected");
              closeDetailModal();
              render();
              return;
            }
            try {
              await api("/api/projects", { method: "POST", body: JSON.stringify(payload) });
              toast(status === "list" ? "List added" : "Project added");
              closeDetailModal();
              refresh();
            } catch (err) {
              if (isConnectivityError(err)) {
                setOffline(true);
                enqueueAction({ kind: "create_project", payload });
                toast("Project queued offline — will sync when reconnected");
                closeDetailModal();
                render();
              } else {
                toast(`Error: ${err.message}`);
              }
            }
            return;
          }
          if (detailTarget.isQueuedCreate) {
            const entry = outbox.find((o) => o.id === id && o.kind === "create_project");
            if (entry) {
              entry.payload = { ...entry.payload, title, description, scope, priority, metadata: { notes } };
              saveOutbox();
            }
            toast("Updated queued project");
            closeDetailModal();
            render();
            return;
          }
          const status = document.getElementById("dp-status").value;
          const payload = { title, description, scope, priority, status, metadata: { notes }, actor: activeUser };
          const prevProj = (stateCache.projects || []).find((p) => p.id === id);
          if (status === "completed" && (!prevProj || prevProj.status !== "completed")) {
            const openCount = (stateCache.allTasks || []).filter(
              (t) => t.project_id === id && (t.status === "todo" || t.status === "in_progress")
            ).length;
            if (openCount > 0) {
              pendingConfirmAction = { type: "complete_project_detail", projectId: id, payload };
              document.getElementById("confirm-title").textContent = "Complete Project?";
              document.getElementById("confirm-title").style.color = "var(--text)";
              document.getElementById("confirm-message").textContent =
                `"${title || id}" still has ${openCount} open task(s).`;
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
          if (isOffline) {
            enqueueAction({ kind: "update_project", projectId: id, payload });
            toast("Saved offline — will sync when reconnected");
            closeDetailModal();
            render();
            return;
          }
          await saveProjectPatch(id, payload);
          return;
        }

        // Task (create or edit)
        commitPendingTagInput();
        const dueVal = document.getElementById("d-due").value || null;
        const deferVal = document.getElementById("d-defer").value || null;
        const remVal = localInputValueToIso(document.getElementById("d-remind").value);
        const projVal = document.getElementById("d-project").value || null;
        const recVal = readRepeatFromForm("d");
        const draftBlocker = buildPendingBlockerPayload();
        const stagedBlockers = detailPendingBlockers.map((p) => p.payload);
        if (draftBlocker) stagedBlockers.push(draftBlocker);

        if (mode === "create") {
          const payload = {
            title,
            description,
            project_id: projVal,
            scope: document.getElementById("d-scope").value,
            priority: document.getElementById("d-priority").value,
            due_at: dueVal,
            defer_until: deferVal,
            recurrence: recVal,
            remind_at: remVal,
            tags: detailTags.slice(),
            metadata: { notes, checklist: detailChecklist, checklist_ordered: detailChecklistOrdered },
            actor: activeUser,
          };
          if (isOffline) {
            enqueueAction({
              kind: "create_task",
              payload,
              pendingBlockers: stagedBlockers.map((bp) => ({ payload: bp, label: blockerPreviewLabel(bp) })),
            });
            toast("Task queued offline — will sync when reconnected");
            closeDetailModal();
            render();
            return;
          }
          try {
            const created = await api("/api/tasks", { method: "POST", body: JSON.stringify(payload) });
            if (stagedBlockers.length && created && created.id) {
              for (const bp of stagedBlockers) {
                await api(`/api/tasks/${encodeURIComponent(created.id)}/dependencies`, {
                  method: "POST",
                  body: JSON.stringify(bp),
                });
              }
            }
            toast(stagedBlockers.length ? "Task & blocker(s) added" : "Task added");
            closeDetailModal();
            refresh();
          } catch (err) {
            if (isConnectivityError(err)) {
              setOffline(true);
              enqueueAction({
                kind: "create_task",
                payload,
                pendingBlockers: stagedBlockers.map((bp) => ({ payload: bp, label: blockerPreviewLabel(bp) })),
              });
              toast("Task queued offline — will sync when reconnected");
              closeDetailModal();
              render();
            } else {
              toast(`Error: ${err.message}`);
            }
          }
          return;
        }

        if (detailTarget.isQueuedCreate) {
          const entry = outbox.find((o) => o.id === id && o.kind === "create_task");
          if (entry) {
            entry.payload = {
              ...entry.payload,
              title,
              description,
              project_id: projVal,
              scope: document.getElementById("d-scope").value,
              priority: document.getElementById("d-priority").value,
              due_at: dueVal,
              defer_until: deferVal,
              recurrence: recVal,
              remind_at: remVal,
              tags: detailTags.slice(),
              metadata: { ...(entry.payload.metadata || {}), notes, checklist: detailChecklist, checklist_ordered: detailChecklistOrdered },
            };
            entry.pendingBlockers = stagedBlockers.map((bp, i) =>
              detailPendingBlockers[i] ? detailPendingBlockers[i] : { payload: bp, label: blockerPreviewLabel(bp) }
            );
            saveOutbox();
          }
          toast("Updated queued task");
          closeDetailModal();
          render();
          return;
        }

        const payload = {
          title,
          description,
          project_id: projVal,
          clear_project: !projVal,
          scope: document.getElementById("d-scope").value,
          priority: document.getElementById("d-priority").value,
          due_at: dueVal,
          clear_due_at: !dueVal,
          defer_until: deferVal,
          clear_defer_until: !deferVal,
          recurrence: recVal,
          clear_recurrence: !recVal,
          remind_at: remVal,
          clear_remind_at: !remVal,
          tags: detailTags.slice(),
          metadata: { notes },
          actor: activeUser,
        };
        if (isOffline) {
          enqueueAction({ kind: "update_task", taskId: id, payload });
          if (draftBlocker) {
            enqueueAction({ kind: "add_dependency", taskId: id, payload: draftBlocker });
          }
          toast("Saved offline — will sync when reconnected");
          closeDetailModal();
          render();
          return;
        }
        const onlinePayload = detailTarget.loadedUpdatedAt
          ? { ...payload, expected_updated_at: detailTarget.loadedUpdatedAt }
          : payload;
        try {
          await api(`/api/tasks/${encodeURIComponent(id)}`, {
            method: "PATCH",
            body: JSON.stringify(onlinePayload),
          });
          if (draftBlocker) {
            await api(`/api/tasks/${encodeURIComponent(id)}/dependencies`, {
              method: "POST",
              body: JSON.stringify(draftBlocker),
            });
          }
          toast(draftBlocker ? "Task & blocker saved" : "Task saved");
          closeDetailModal();
          refresh();
        } catch (err) {
          if (err && err.status === 409) {
            const overwrite = confirm(
              "This task was updated elsewhere since you opened it.\n\nPress OK to overwrite with your changes, or Cancel to reload the latest version."
            );
            if (overwrite) {
              await api(`/api/tasks/${encodeURIComponent(id)}`, {
                method: "PATCH",
                body: JSON.stringify(payload),
              });
              if (draftBlocker) {
                await api(`/api/tasks/${encodeURIComponent(id)}/dependencies`, {
                  method: "POST",
                  body: JSON.stringify(draftBlocker),
                });
              }
              toast("Task saved (overwrote newer changes)");
              closeDetailModal();
              refresh();
            } else {
              await refresh();
              openDetailModal("task", id);
              toast("Reloaded latest task");
            }
          } else if (isConnectivityError(err)) {
            setOffline(true);
            enqueueAction({ kind: "update_task", taskId: id, payload });
            if (draftBlocker) {
              enqueueAction({ kind: "add_dependency", taskId: id, payload: draftBlocker });
            }
            toast("Saved offline — will sync when reconnected");
            closeDetailModal();
            render();
          } else {
            toast(`Error: ${err.message}`);
          }
        }
      } finally {
        isSubmittingDetail = false;
        if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = "Save"; }
      }
    }

