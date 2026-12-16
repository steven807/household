    function render() {
      const content = document.getElementById("content");
      const { projList, nextList, blockedList, doneList } = applyOutboxToView(
        stateCache.projects || [],
        stateCache.nextActions || [],
        stateCache.blockedTasks || [],
        stateCache.completedTasks || []
      );
      const matchScope = (item) => {
        const s = (item.scope || "").toLowerCase();
        const me = activeUser.toLowerCase();
        return s === me || s === "shared";
      };

      function renderTaskCard(t, state, { hideProject = false } = {}) {
        if (state === "done") {
          return `
            <div class="card">
              <div class="card-body" onclick="openDetailModal('task', '${escapeHtml(t.id)}')">
                <div class="card-title" style="text-decoration:line-through;color:var(--muted);">${escapeHtml(t.title)}${idTag(t.id)}${sharedTitleIcon(t.scope)}</div>
                <div class="meta-row">
                  ${otherScopeBadge(t.scope)}
                  ${!hideProject && t.project_title ? `<span class="badge badge-neutral">${escapeHtml(t.project_title)}</span>` : ""}
                  ${t.completed_at ? `<span class="badge badge-neutral">Done ${escapeHtml(t.completed_at.slice(0, 10))}</span>` : ""}
                  ${repeatBadge(t.recurrence)}
                  ${tagBadgesHtml(t)}
                  ${t._queued ? `<span class="badge badge-queued">Queued</span>` : ""}
                </div>
              </div>
              ${t._queued ? "" : `<button type="button" class="check-btn is-done" onclick="reopenTask('${escapeHtml(t.id)}', this)" aria-label="Reopen task" title="Reopen task" aria-pressed="true"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg></button>`}
            </div>
          `;
        }
        if (state === "blocked") {
          return `
            <div class="card ${cardPriorityClass(t.effective_priority)}">
              <div class="card-body" onclick="openDetailModal('task', '${escapeHtml(t.id)}')">
                <div class="card-title">${escapeHtml(t.title)}${idTag(t.id)}${sharedTitleIcon(t.scope)}${checklistBadge(t.metadata, "compact-only")}${unblocksBadge(t.unblocks_count, t.id)}</div>
                <div class="meta-row">
                  ${priorityBadge(t.effective_priority, t.due_escalated)}
                  ${otherScopeBadge(t.scope)}
                  ${!hideProject && t.project_title ? `<span class="badge badge-neutral">${escapeHtml(t.project_title)}</span>` : ""}
                  ${t.due_at ? `<span class="badge badge-due">Due ${escapeHtml(t.due_at)}</span>` : ""}
                  ${constraintWarningBadge(t.constraint_warnings)}
                  ${checklistBadge(t.metadata)}
                  ${reminderBadge(t.remind_at, t.reminded_at)}
                  ${repeatBadge(t.recurrence)}
                  ${t.metadata && t.metadata.notes ? `<span class="badge badge-notes">Notes</span>` : ""}
                  ${tagBadgesHtml(t)}
                </div>
                <div class="blocker-list">
                  ${(t.blockers || []).map((b) => `
                    <div class="blocker-item">
                      <span>${blockerTypeIcon(b.dep_type)}${idTag(b.id)} ${escapeHtml(b.description)}${blockerStateNoteHtml(b)}</span>
                      ${blockerDeadEndWaiveBtn(b)}
                    </div>
                  `).join("")}
                </div>
              </div>
            </div>
          `;
        }
        return `
          <div class="card ${cardPriorityClass(t.effective_priority)}">
            <div class="card-body" onclick="openDetailModal('task', '${escapeHtml(t.id)}')">
              <div class="card-title">${escapeHtml(t.title)}${idTag(t.id)}${sharedTitleIcon(t.scope)}${checklistBadge(t.metadata, "compact-only")}${unblocksBadge(t.unblocks_count, t.id)}</div>
              ${t.description ? `<div class="card-desc">${escapeHtml(t.description)}</div>` : ""}
              <div class="meta-row">
                ${priorityBadge(t.effective_priority, t.due_escalated)}
                ${otherScopeBadge(t.scope)}
                ${!hideProject && t.project_title ? `<span class="badge badge-neutral">${escapeHtml(t.project_title)}</span>` : ""}
                ${t.due_at ? `<span class="badge badge-due">Due ${escapeHtml(t.due_at)}</span>` : ""}
                ${constraintWarningBadge(t.constraint_warnings)}
                ${checklistBadge(t.metadata)}
                ${reminderBadge(t.remind_at, t.reminded_at)}
                ${repeatBadge(t.recurrence)}
                ${t.metadata && t.metadata.notes ? `<span class="badge badge-notes">Notes</span>` : ""}
                ${tagBadgesHtml(t)}
                ${t._queued ? `<span class="badge badge-queued">Queued</span>` : ""}
              </div>
            </div>
            ${t._queued ? "" : `<button type="button" class="check-btn" onclick="completeTask('${escapeHtml(t.id)}', this)" aria-label="Mark done" title="Mark done" aria-pressed="false"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg></button>`}
          </div>
        `;
      }

      function renderGroupedTaskList({ next = [], blocked = [], done = [], hideProject = false, emptyText = "No tasks." }) {
        const groups = [
          { title: "Next", state: "next", items: next },
          { title: "Blocked", state: "blocked", items: blocked },
          { title: "Completed", state: "done", items: done },
        ].filter((g) => g.items.length > 0);
        if (!groups.length) {
          return `<div class="empty">${emptyText}</div>`;
        }
        if (groups.length === 1) {
          const g = groups[0];
          return g.items.map((t) => renderTaskCard(t, g.state, { hideProject })).join("");
        }
        return groups.map((g) =>
          `<div class="proj-section-title">${g.title} (${g.items.length})</div>` +
          g.items.map((t) => renderTaskCard(t, g.state, { hideProject })).join("")
        ).join("");
      }

      function renderUpcomingTaskList({ next = [], blocked = [], done = [], hideProject = false }) {
        const now = new Date();
        const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const todayYear = now.getFullYear();
        const prioRank = { high: 0, medium: 1, low: 2 };
        const stateRank = { next: 0, blocked: 1, done: 2 };

        const parseDue = (raw) => {
          if (!raw) return null;
          const ymd = String(raw).trim().slice(0, 10);
          const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
          if (!m) return null;
          const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
          const dayDiff = Math.round((dt.getTime() - todayStart.getTime()) / 86400000);
          return { ymd, dt, dayDiff };
        };

        const entries = [];
        for (const [state, list] of [["next", next], ["blocked", blocked], ["done", done]]) {
          for (const t of list) {
            const due = parseDue(t.due_at);
            if (!due) continue;
            entries.push({ task: t, state, due });
          }
        }

        const sortEntries = (arr) => arr.sort((a, b) => {
          if (a.due.ymd !== b.due.ymd) return a.due.ymd.localeCompare(b.due.ymd);
          if (stateRank[a.state] !== stateRank[b.state]) return stateRank[a.state] - stateRank[b.state];
          const pa = prioRank[a.task.effective_priority || a.task.priority || "medium"] ?? 1;
          const pb = prioRank[b.task.effective_priority || b.task.priority || "medium"] ?? 1;
          if (pa !== pb) return pa - pb;
          const wa = a.task.priority_warning ? 0 : 1;
          const wb = b.task.priority_warning ? 0 : 1;
          if (wa !== wb) return wa - wb;
          return (a.task.title || "").localeCompare(b.task.title || "");
        });

        const fmtDayLabel = (due) => {
          if (due.dayDiff === 0) return "Today";
          if (due.dayDiff === 1) return "Tomorrow";
          const opts = due.dt.getFullYear() === todayYear
            ? { weekday: "short", month: "short", day: "numeric" }
            : { weekday: "short", month: "short", day: "numeric", year: "numeric" };
          return due.dt.toLocaleDateString(undefined, opts);
        };

        const groupByDay = (list) => {
          const map = new Map();
          for (const entry of sortEntries(list)) {
            if (!map.has(entry.due.ymd)) {
              map.set(entry.due.ymd, { label: fmtDayLabel(entry.due), items: [] });
            }
            map.get(entry.due.ymd).items.push(entry);
          }
          return Array.from(map.values());
        };

        const overdue = sortEntries(entries.filter((e) => e.due.dayDiff < 0));
        const within7 = entries.filter((e) => e.due.dayDiff >= 0 && e.due.dayDiff <= 7);
        const later = entries.filter((e) => e.due.dayDiff > 7);

        const sections = [];
        if (overdue.length) {
          sections.push(
            `<div class="proj-section-title overdue">Overdue (${overdue.length})</div>` +
            overdue.map((e) => renderTaskCard(e.task, e.state, { hideProject })).join("")
          );
        }
        for (const g of groupByDay(within7)) {
          sections.push(
            `<div class="proj-section-title">${escapeHtml(g.label)} (${g.items.length})</div>` +
            g.items.map((e) => renderTaskCard(e.task, e.state, { hideProject })).join("")
          );
        }

        let html = sections.length
          ? sections.join("")
          : `<div class="empty">Nothing due in the next 7 days.</div>`;

        if (later.length) {
          const caret = filterState.showLater ? "▾" : "▸";
          html += `<button type="button" class="later-toggle-btn" onclick="toggleFilterShowLater()">${caret} Later (${later.length})</button>`;
          if (filterState.showLater) {
            html += groupByDay(later).map((g) =>
              `<div class="proj-section-title">${escapeHtml(g.label)} (${g.items.length})</div>` +
              g.items.map((e) => renderTaskCard(e.task, e.state, { hideProject })).join("")
            ).join("");
          }
        }
        return html;
      }

      const rawQuery = filterState.query.trim();
      const rawTokens = rawQuery.toLowerCase().split(/\s+/).filter(Boolean);
      const searchTokens = rawTokens.filter((tok) => tok !== "#");
      const activeProj = filterState.projectId ? projList.find((p) => p.id === filterState.projectId) : null;
      if (filterState.projectId && !activeProj) {
        filterState.projectId = null;
      }

      const taskMatches = (t) => {
        if (!activeProj && !matchScope(t)) return false;
        if (activeProj && t.project_id !== activeProj.id) return false;
        if (filterState.tags.length) {
          const tTags = getTaskTags(t);
          if (!filterState.tags.every((slug) => tTags.includes(slug))) return false;
        }
        if (searchTokens.length) {
          const notes = (t.metadata && t.metadata.notes) || "";
          const blockerText = (t.blockers || []).map((b) => b.description || "").join(" ");
          const tagText = getTaskTags(t).map((x) => `#${x}`).join(" ");
          const res = scoreItemSearch(searchTokens, [
            { text: t.title, weight: 100, isTitle: true },
            { text: tagText, weight: 95, isTitle: false },
            { text: t.project_title || "", weight: 45, isTitle: false },
            { text: t.description, weight: 50, isTitle: false },
            { text: notes, weight: 35, isTitle: false },
            { text: blockerText, weight: 30, isTitle: false },
          ]);
          if (!res) return false;
        }
        return true;
      };

      const baseBlockedPool = activeProj
        ? (stateCache.allTasks || []).filter((t) => (t.status === "todo" || t.status === "in_progress") && (t.blockers || []).length > 0 && taskMatches(t))
        : blockedList.filter(taskMatches);
      const baseDonePool = doneList.filter(taskMatches);
      const visibleBlockedCount = baseBlockedPool.length;
      const visibleDoneCount = baseDonePool.length;

      const inViewScope = (t) => (activeProj ? t.project_id === activeProj.id : matchScope(t));
      const tagPool = filterState.includeDone
        ? doneList.filter(inViewScope)
        : (filterState.blockedOnly
            ? (activeProj
                ? (stateCache.allTasks || []).filter((t) => t.project_id === activeProj.id && (t.status === "todo" || t.status === "in_progress") && (t.blockers || []).length > 0)
                : blockedList.filter(matchScope))
            : (activeProj
                ? (stateCache.allTasks || []).filter((t) => t.project_id === activeProj.id && (t.status === "todo" || t.status === "in_progress"))
                : (filterState.upcoming
                    ? [...nextList.filter(matchScope), ...blockedList.filter(matchScope)]
                    : nextList.filter(matchScope))));
      const viewTags = collectTagsFromTasks(tagPool);
      syncFilterBarUI(projList, visibleBlockedCount, visibleDoneCount, viewTags);
      const visibleLists = projList.filter((p) => p.status === "list" && matchScope(p));
      const tabListsBtn = document.getElementById("tab-lists");
      if (tabListsBtn) {
        tabListsBtn.style.display = (visibleLists.length > 0 || activeTab === "lists") ? "" : "none";
      }

      if (hasActiveFilter()) {
        // If the user only typed "#" to browse tags with no other filters, keep showing the current tab underneath
        if (
          !filterState.projectId &&
          !filterState.tags.length &&
          !filterState.upcoming &&
          !filterState.blockedOnly &&
          !filterState.includeDone &&
          rawTokens.length === 1 &&
          rawTokens[0] === "#"
        ) {
          // Fall through to current tab while tag picker is shown in filter bar
        } else {
          const proj = activeProj;

          const allSource = proj ? (stateCache.allTasks || []) : null;
          const fNext = (filterState.includeDone || filterState.blockedOnly)
            ? []
            : (proj
                ? allSource.filter((t) => (t.status === "todo" || t.status === "in_progress") && !(t.blockers || []).length && taskMatches(t))
                : nextList.filter(taskMatches));
          const fBlocked = filterState.includeDone ? [] : baseBlockedPool;
          const fDone = filterState.includeDone ? baseDonePool : [];

          // When searching free text without a project, tag, or active view, also include matching Projects
          let matchingProjHtml = "";
          if (!proj && !filterState.tags.length && !filterState.upcoming && !filterState.blockedOnly && !filterState.includeDone && searchTokens.length) {
            const matchedProjs = projList.filter((p) => {
              if (!matchScope(p)) return false;
              const notes = (p.metadata && p.metadata.notes) || "";
              return Boolean(scoreItemSearch(searchTokens, [
                { text: p.title, weight: 100, isTitle: true },
                { text: p.description, weight: 50, isTitle: false },
                { text: notes, weight: 35, isTitle: false },
              ]));
            });
            if (matchedProjs.length) {
              matchingProjHtml =
                `<div class="proj-section-title">Projects (${matchedProjs.length})</div>` +
                matchedProjs.map((p) => `
                  <div class="card card-project ${cardPriorityClass(p.priority)}" style="cursor:pointer;" onclick="openProjectTasks('${escapeHtml(p.id)}')">
                    <div class="card-body">
                      <div class="card-title">${escapeHtml(p.title)}${idTag(p.id)}${sharedTitleIcon(p.scope)}</div>
                      ${p.description ? `<div class="card-desc">${escapeHtml(p.description)}</div>` : ""}
                      <div class="meta-row">
                        <span class="badge" style="background:var(--accent-soft);color:var(--accent-text);">${p.status === "list" ? "List" : "Project"}</span>
                        ${priorityBadge(p.priority)}
                        ${otherScopeBadge(p.scope)}
                      </div>
                    </div>
                  </div>
                `).join("");
            }
          }

          const emptyMsg = filterState.includeDone
            ? (proj || filterState.tags.length || searchTokens.length ? "No matching completed tasks." : "No completed tasks yet.")
            : (filterState.blockedOnly && !proj && !filterState.tags.length && !searchTokens.length
                ? "Nothing is currently blocked."
                : "No matching open tasks.");

          syncInlineQuickAdd(proj);

          const taskHtml = filterState.upcoming
            ? renderUpcomingTaskList({
                next: fNext,
                blocked: fBlocked,
                done: fDone,
                hideProject: Boolean(proj),
              })
            : renderGroupedTaskList({
                next: fNext,
                blocked: fBlocked,
                done: fDone,
                hideProject: Boolean(proj),
                emptyText: matchingProjHtml ? "" : emptyMsg,
              });
          content.innerHTML = matchingProjHtml + (matchingProjHtml && !fNext.length && !fBlocked.length && !fDone.length ? "" : taskHtml);
          return;
        }
      }

      syncInlineQuickAdd(null);

      if (activeTab === "next") {
        content.innerHTML = renderGroupedTaskList({
          next: nextList.filter(matchScope),
          emptyText: isOffline ? "Offline (no cached tasks here)." : "All clear! No unblocked tasks right now.",
        });
      } else {
        const items = projList.filter(matchScope);
        if (!items.length) {
          content.innerHTML = `<div class="empty">No projects yet. Tap "+ Add" to create one.</div>`;
          return;
        }
        const renderProjectCard = (p) => {
          const allProjTasks = (stateCache.allTasks || []).filter((t) => t.project_id === p.id);
          const nNext = allProjTasks.filter((t) => (t.status === "todo" || t.status === "in_progress") && !(t.blockers || []).length).length;
          const nBlocked = allProjTasks.filter((t) => (t.status === "todo" || t.status === "in_progress") && (t.blockers || []).length > 0).length;
          const nDone = allProjTasks.filter((t) => t.status === "done").length;
          const openTotal = nNext + nBlocked;
          const isList = p.status === "list";
          const countParts = [];
          if (nNext) countParts.push(`${nNext} ${isList ? (nNext === 1 ? "item" : "items") : (p.status === "active" ? "next" : "open")}`);
          if (nBlocked) countParts.push(`${nBlocked} blocked`);
          if (!countParts.length && nDone) countParts.push(`${nDone} done`);
          if (!countParts.length) countParts.push(isList ? "0 items" : "0 tasks");
          const cardClick = p._queued
            ? `openDetailModal('project', '${escapeHtml(p.id)}')`
            : `openProjectTasks('${escapeHtml(p.id)}')`;
          return `
          <div class="card card-project ${cardPriorityClass(p.priority)}">
            <div class="proj-header-row">
              <div class="card-body" onclick="${cardClick}">
                <div class="card-title">${escapeHtml(p.title)}${idTag(p.id)}${sharedTitleIcon(p.scope)}<span class="badge badge-neutral compact-only">${escapeHtml(countParts.join(" · "))}</span></div>
                ${p.description ? `<div class="card-desc">${escapeHtml(p.description)}</div>` : ""}
                <div class="meta-row">
                  ${isList ? `<span class="badge" style="background:var(--accent-soft);color:var(--accent-text);">List</span>` : ""}
                  ${isList && p.priority === "medium" ? "" : priorityBadge(p.priority)}
                  ${otherScopeBadge(p.scope)}
                  <span class="badge badge-neutral">${escapeHtml(countParts.join(" · "))}</span>
                  ${p.metadata && p.metadata.notes ? `<span class="badge badge-notes">Notes</span>` : ""}
                  ${p._queued ? `<span class="badge badge-queued">Queued</span>` : ""}
                </div>
              </div>
              <button class="icon-btn" type="button" style="flex-shrink:0;width:34px;height:34px;padding:0;display:inline-flex;align-items:center;justify-content:center;color:var(--muted);" onclick="event.stopPropagation(); openDetailModal('project', '${escapeHtml(p.id)}')" aria-label="Edit ${isList ? "list" : "project"}" title="Edit ${isList ? "list" : "project"}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg></button>
            </div>
          </div>
        `;
        };

        const activeProjs = items.filter((p) => p.status === "active");
        const listProjs = items.filter((p) => p.status === "list");
        const otherProjs = items.filter((p) => p.status !== "active" && p.status !== "list");
        if (activeTab === "lists") {
          if (!listProjs.length) {
            content.innerHTML = `<div class="empty">No lists yet. Tap "+ Add" to create one.</div>`;
            return;
          }
          content.innerHTML = listProjs.map(renderProjectCard).join("");
          return;
        }
        const sections = [];
        if (activeProjs.length) {
          sections.push(
            (otherProjs.length ? `<div class="proj-section-title">Active Projects (${activeProjs.length})</div>` : "") +
            activeProjs.map(renderProjectCard).join("")
          );
        }
        if (otherProjs.length) {
          sections.push(
            `<div class="proj-section-title">On Hold / Completed (${otherProjs.length})</div>` +
            otherProjs.map(renderProjectCard).join("")
          );
        }
        content.innerHTML = sections.length
          ? sections.join("")
          : `<div class="empty">No projects yet. Tap "+ Add" to create one.</div>`;
      }
    }

    function syncFilterBarUI(projList = stateCache.projects || [], blockedCount = 0, doneCount = 0, viewTags = []) {
      const bar = document.getElementById("filter-bar");
      const chips = document.getElementById("filter-chips");
      const inp = document.getElementById("filter-input");
      const actionsRow = bar ? bar.querySelector(".filter-bar-actions") : null;
      const upcomingBtn = document.getElementById("filter-upcoming-btn");
      const blockedBtn = document.getElementById("filter-blocked-btn");
      const doneBtn = document.getElementById("filter-done-btn");
      const picker = document.getElementById("filter-tag-picker");
      if (!bar) return;

      const visible = filterState.open || hasActiveFilter();
      bar.classList.toggle("active", visible);
      const searchBtn = document.getElementById("search-btn");
      if (searchBtn) searchBtn.classList.toggle("active", visible);
      if (!visible) return;

      const chipHtml = [];
      if (filterState.projectId) {
        const proj = projList.find((p) => p.id === filterState.projectId);
        const label = proj ? proj.title : filterState.projectId;
        chipHtml.push(
          `<button type="button" class="filter-chip" onclick="event.stopPropagation(); removeProjectFilter()" aria-label="Remove project filter" title="Tap to remove"><span>${escapeHtml(label)}${proj ? idTag(proj.id) : ""}</span><span class="filter-chip-close" aria-hidden="true">×</span></button>`
        );
      }
      for (const slug of filterState.tags) {
        chipHtml.push(
          `<button type="button" class="filter-chip" onclick="event.stopPropagation(); removeTagFilter('${escapeHtml(slug)}')" aria-label="Remove #${escapeHtml(slug)}" title="Tap to remove"><span>#${escapeHtml(slug)}</span><span class="filter-chip-close" aria-hidden="true">×</span></button>`
        );
      }
      if (chips) chips.innerHTML = chipHtml.join("");
      if (inp && document.activeElement !== inp && inp.value !== filterState.query) {
        inp.value = filterState.query;
      }
      if (upcomingBtn) {
        upcomingBtn.style.display = "";
        upcomingBtn.classList.toggle("active", Boolean(filterState.upcoming));
      }
      if (blockedBtn) {
        blockedBtn.textContent = blockedCount ? `Blocked (${blockedCount})` : "Blocked";
        blockedBtn.style.display = "";
        blockedBtn.classList.toggle("active", Boolean(filterState.blockedOnly));
      }
      if (doneBtn) {
        doneBtn.textContent = doneCount ? `Done (${doneCount})` : "Done";
        doneBtn.style.display = "";
        doneBtn.classList.toggle("active", Boolean(filterState.includeDone));
      }
      if (actionsRow) actionsRow.style.display = "";

      // Show #tag pills matching the current view (count > 0), keeping selected tags highlighted in-place
      if (picker) {
        const tokens = filterState.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
        const hashTok = tokens.find((tok) => tok.startsWith("#"));
        const countByTag = new Map(viewTags.map((x) => [x.tag, x.count]));
        const combined = viewTags.slice();
        for (const selected of filterState.tags) {
          if (!countByTag.has(selected)) {
            combined.push({ tag: selected, count: 0 });
          }
        }
        let showTags = [];
        if (hashTok !== undefined) {
          const prefix = normalizeTagSlug(hashTok);
          showTags = combined.filter((x) => !prefix || x.tag.includes(prefix));
        } else {
          showTags = combined.slice(0, 12);
        }
        if (showTags.length) {
          picker.innerHTML =
            `<span style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--muted);margin-right:2px;">Tags</span>` +
            showTags.map((x) => {
              const active = filterState.tags.includes(x.tag);
              return `<button type="button" class="tag-sug-btn${active ? " active" : ""}" onclick="toggleTagFilter('${escapeHtml(x.tag)}')">#${escapeHtml(x.tag)} (${x.count})</button>`;
            }).join("");
          picker.classList.add("open");
        } else {
          picker.classList.remove("open");
          picker.innerHTML = "";
        }
      }
    }

    function toggleFilterBar() {
      if (filterState.open && !hasActiveFilter()) {
        filterState.open = false;
        syncTabHighlights();
        render();
        return;
      }
      filterState.open = true;
      syncTabHighlights();
      render();
      const inp = document.getElementById("filter-input");
      if (inp) setTimeout(() => { inp.focus(); inp.select(); }, 30);
    }

    function onFilterInput(val) {
      filterState.query = val;
      filterState.open = true;
      syncTabHighlights();
      render();
    }

    function handleFilterInputKeydown(e) {
      if (e.key === "Escape") {
        e.preventDefault();
        clearAllFilters();
      } else if (e.key === "Backspace" && !e.target.value) {
        if (filterState.tags.length) {
          filterState.tags.pop();
          syncTabHighlights();
          render();
        } else if (filterState.projectId) {
          filterState.projectId = null;
          syncTabHighlights();
          render();
        } else if (filterState.includeDone) {
          filterState.includeDone = false;
          syncTabHighlights();
          render();
        } else if (filterState.blockedOnly) {
          filterState.blockedOnly = false;
          syncTabHighlights();
          render();
        } else if (filterState.upcoming) {
          filterState.upcoming = false;
          filterState.showLater = false;
          syncTabHighlights();
          render();
        }
      }
    }

    function toggleFilterBlocked() {
      const next = !filterState.blockedOnly;
      filterState.blockedOnly = next;
      if (next) {
        filterState.upcoming = false;
        filterState.showLater = false;
        filterState.includeDone = false;
        filterState.open = true;
      }
      syncTabHighlights();
      render();
    }

    function toggleFilterDone() {
      const next = !filterState.includeDone;
      filterState.includeDone = next;
      if (next) {
        filterState.upcoming = false;
        filterState.showLater = false;
        filterState.blockedOnly = false;
        filterState.open = true;
      }
      syncTabHighlights();
      render();
    }

    function toggleFilterUpcoming() {
      const next = !filterState.upcoming;
      filterState.upcoming = next;
      if (!next) {
        filterState.showLater = false;
      } else {
        filterState.blockedOnly = false;
        filterState.includeDone = false;
        filterState.open = true;
      }
      syncTabHighlights();
      render();
    }

    function removeUpcomingFilter() {
      filterState.upcoming = false;
      filterState.showLater = false;
      if (!hasActiveFilter()) filterState.open = false;
      syncTabHighlights();
      render();
    }

    function toggleFilterShowLater() {
      filterState.showLater = !filterState.showLater;
      render();
    }

    function removeProjectFilter() {
      filterState.projectId = null;
      if (!hasActiveFilter()) filterState.open = false;
      syncTabHighlights();
      render();
    }

    function removeTagFilter(slug) {
      filterState.tags = filterState.tags.filter((t) => t !== slug);
      if (!hasActiveFilter()) filterState.open = false;
      syncTabHighlights();
      render();
    }

    function clearAllFilters() {
      filterState = defaultFilterState();
      const inp = document.getElementById("filter-input");
      if (inp) inp.value = "";
      syncTabHighlights();
      render();
    }

    function fuzzySubseqMatch(haystack, needle) {
      let hi = 0;
      for (let ni = 0; ni < needle.length; ni++) {
        const ch = needle[ni];
        hi = haystack.indexOf(ch, hi);
        if (hi === -1) return false;
        hi++;
      }
      return true;
    }

    function scoreItemSearch(tokens, fields) {
      // fields: [{ text, weight, isTitle }]
      let total = 0;
      let matchedSnippet = "";
      for (const tok of tokens) {
        let best = 0;
        for (const f of fields) {
          const lower = (f.text || "").toLowerCase();
          if (!lower) continue;
          const idx = lower.indexOf(tok);
          if (idx !== -1) {
            const pts = f.weight + (idx === 0 ? 15 : 0);
            if (pts > best) {
              best = pts;
              if (!f.isTitle && !matchedSnippet) {
                const start = Math.max(0, idx - 24);
                const end = Math.min(f.text.length, idx + tok.length + 56);
                matchedSnippet = (start > 0 ? "…" : "") + f.text.slice(start, end).replace(/\s+/g, " ").trim() + (end < f.text.length ? "…" : "");
              }
            }
          } else if (f.isTitle && tok.length >= 2 && fuzzySubseqMatch(lower, tok)) {
            const pts = Math.floor(f.weight * 0.4);
            if (pts > best) best = pts;
          }
        }
        if (best === 0) return null;
        total += best;
      }
      return { score: total, snippet: matchedSnippet };
    }

    function syncTabHighlights() {
      const filtering = hasActiveFilter() && !(
        !filterState.projectId &&
        !filterState.tags.length &&
        !filterState.upcoming &&
        !filterState.blockedOnly &&
        !filterState.includeDone &&
        filterState.query.trim() === "#"
      );
      ["next", "projects", "lists"].forEach((t) => {
        const el = document.getElementById(`tab-${t}`);
        if (el) el.classList.toggle("active", !filtering && t === activeTab);
      });
    }

    function openProjectTasks(projectId) {
      filterState.open = true;
      filterState.projectId = projectId;
      filterState.query = "";
      const inp = document.getElementById("filter-input");
      if (inp) inp.value = "";
      syncTabHighlights();
      render();
      const sa = document.getElementById("scroll-area");
      if (sa) sa.scrollTop = 0;
    }

    function toggleFilterIncludeDone(checked) {
      filterState.includeDone = Boolean(checked);
      render();
    }

