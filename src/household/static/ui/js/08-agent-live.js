    async function sendAgentMessage(e, inputId = "chat-input") {
      e.preventDefault();
      const input = document.getElementById(inputId);
      const chatBtn = document.getElementById("chat-send");
      const message = input.value.trim();
      if (!message) return;

      const payload = { message, sender: activeUser };
      input.value = "";
      autoGrow(input);
      appendChatMessage(activeUser, "user", message);
      openChatSheet();

      if (isOffline || agentStatus === "error") {
        enqueueAgentMessage(payload);
        appendChatMessage(
          activeUser,
          "queued",
          isOffline
            ? "Saved offline — Agent will reply automatically once reconnected."
            : `Agent unavailable (${shortAgentError(agentLastError)}) — message queued. Tap Retry when ready.`
        );
        toast("Question queued for Agent");
        return;
      }

      chatBtn.disabled = true;
      chatBtn.textContent = "...";
      appendChatMessage(activeUser, "agent", "Thinking...");
      const thinkingIdx = (chatHistory[activeUser] || []).length - 1;

      try {
        const res = await api("/api/agent", { method: "POST", body: JSON.stringify(payload) }, 120000);
        agentStatus = "ok";
        agentLastError = "";
        chatHistory[activeUser][thinkingIdx] = { role: "agent", text: res.reply, ts: new Date().toISOString() };
        saveChatHistory();
        renderChatMessages();
        refresh();
      } catch (err) {
        if (err && err.isNetworkError) {
          setOffline(true);
          enqueueAgentMessage(payload);
          chatHistory[activeUser][thinkingIdx] = {
            role: "queued",
            text: "Connection lost — saved offline and will send automatically when reconnected.",
            ts: new Date().toISOString(),
          };
        } else {
          // Backend is reachable, but Agent (OpenClaw/LLM) failed (e.g., 502 / 429 spend cap)
          agentStatus = "error";
          agentLastError = err.message || "Agent unavailable";
          enqueueAgentMessage(payload);
          chatHistory[activeUser][thinkingIdx] = {
            role: "queued",
            text: `Agent unavailable (${shortAgentError(agentLastError)}) — message queued. Tap Retry when ready.`,
            ts: new Date().toISOString(),
          };
        }
        saveChatHistory();
        renderChatMessages();
      } finally {
        chatBtn.disabled = false;
        updateConnectionUI();
      }
    }

    // --- Pull-to-refresh (native-feeling iPhone PWA gesture on scrollable list) ---
    (function initPullToRefresh() {
      const scroller = document.getElementById("scroll-area");
      const ptr = document.getElementById("ptr-indicator");
      let startY = 0;
      let pulling = false;
      let dist = 0;
      const THRESHOLD = 68;

      scroller.addEventListener("touchstart", (e) => {
        if (scroller.scrollTop <= 0 && e.touches.length === 1) {
          startY = e.touches[0].clientY;
          pulling = true;
          dist = 0;
        }
      }, { passive: true });

      scroller.addEventListener("touchmove", (e) => {
        if (!pulling) return;
        const dy = e.touches[0].clientY - startY;
        if (dy > 6 && scroller.scrollTop <= 0) {
          dist = Math.min(dy * 0.55, 96);
          ptr.style.transition = "none";
          ptr.style.height = `${dist}px`;
          ptr.textContent = dist >= THRESHOLD ? "Release to refresh" : "Pull down to refresh";
        } else {
          pulling = false;
          ptr.style.height = "0px";
        }
      }, { passive: true });

      scroller.addEventListener("touchend", async () => {
        if (!pulling) return;
        pulling = false;
        ptr.style.transition = "height 0.18s ease";
        if (dist >= THRESHOLD) {
          ptr.style.height = "40px";
          ptr.textContent = "Refreshing...";
          await syncAndRefresh(false);
          setTimeout(() => { ptr.style.height = "0px"; }, 220);
        } else {
          ptr.style.height = "0px";
        }
        dist = 0;
      });
    })();

    // --- Live updates via Server-Sent Events (SSE) + event-driven connectivity probe ---
    let eventSource = null;
    let isProbing = false;

    async function probeConnection() {
      if (isProbing || document.visibilityState === "hidden") return;
      isProbing = true;
      try {
        await api("/api/health", {}, 1500);
        if (isOffline) {
          setOffline(false);
          await syncAndRefresh(false);
          connectLiveUpdates();
        }
      } catch (err) {
        if (isConnectivityError(err)) {
          setOffline(true);
        }
      } finally {
        isProbing = false;
      }
    }

    function connectLiveUpdates() {
      if (eventSource || !("EventSource" in window)) return;
      if (document.visibilityState === "hidden") return;
      eventSource = new EventSource("/api/events");
      eventSource.addEventListener("connected", () => {
        if (isOffline) {
          setOffline(false);
          syncAndRefresh(false);
        }
      });
      eventSource.addEventListener("update", () => {
        if (!isSyncing) refresh();
      });
      eventSource.onerror = () => {
        if (eventSource && eventSource.readyState === EventSource.CLOSED) {
          eventSource = null;
        }
        if (document.visibilityState === "visible") {
          probeConnection();
        }
      };
    }

    function disconnectLiveUpdates() {
      if (eventSource) {
        eventSource.close();
        eventSource = null;
      }
    }

    // --- Background reconnect heartbeat while offline or with queued items ---
    setInterval(async () => {
      if (document.visibilityState === "hidden") return;
      if (!isOffline && outbox.length === 0) return;
      await probeConnection();
    }, 15000);

    window.addEventListener("offline", () => {
      setOffline(true);
    });
    window.addEventListener("online", () => {
      probeConnection();
      connectLiveUpdates();
      syncAndRefresh(false);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        probeConnection();
        connectLiveUpdates();
        syncAndRefresh(false);
      } else {
        disconnectLiveUpdates();
      }
    });

    // --- Native iOS PWA Web Push ---
    function urlBase64ToUint8Array(base64String) {
      const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
      const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
      const raw = atob(base64);
      return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
    }

    async function updateAlertButtonState() {
      const btn = document.getElementById("alerts-btn");
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
        btn.textContent = "Alerts (PWA)";
        return;
      }
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        btn.textContent = "Alerts On — Tap to Send Test";
        btn.classList.add("enabled");
      } else {
        btn.textContent = "Enable Alerts";
        btn.classList.remove("enabled");
      }
    }

    async function handleAlertsClick() {
      if (isOffline) {
        toast("Cannot configure alerts while offline");
        return;
      }
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
        toast("On iPhone: tap Share → Add to Home Screen first");
        return;
      }
      try {
        const reg = await navigator.serviceWorker.register("/sw.js");
        let sub = await reg.pushManager.getSubscription();
        if (sub) {
          await api("/api/push/subscribe", {
            method: "POST",
            body: JSON.stringify({ scope: activeUser, subscription: sub.toJSON() }),
          });
          const res = await api("/api/push/test", {
            method: "POST",
            body: JSON.stringify({ scope: activeUser }),
          });
          if (res.sent > 0) {
            toast(`Sent test alert to ${activeUser} (${res.sent} device)`);
          } else if (res.errors && res.errors.length) {
            toast(`Alert failed: ${res.errors[0]}`);
          } else {
            toast(`No subscribed devices for ${activeUser}`);
          }
          return;
        }
        const perm = await Notification.requestPermission();
        if (perm !== "granted") {
          toast("Notifications permission denied");
          return;
        }
        const { publicKey } = await api("/api/push/vapid-public-key");
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
        await api("/api/push/subscribe", {
          method: "POST",
          body: JSON.stringify({ scope: activeUser, subscription: sub.toJSON() }),
        });
        await updateAlertButtonState();
        toast(`iPhone alerts enabled for ${activeUser}!`);
      } catch (err) {
        toast(`Alerts error: ${err.message}`);
      }
    }

    // --- Keep full-screen sheets & focused inputs visible above the iOS keyboard ---
    function scrollFocusedInputIntoView() {
      const active = document.activeElement;
      if (!active || active.id === "chat-input") return;
      const isTextInput =
        active.tagName === "TEXTAREA" ||
        (active.tagName === "INPUT" && !["checkbox", "radio", "button", "submit"].includes(active.type));
      if (!isTextInput) return;
      try {
        active.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
      } catch (_) {
        try { active.scrollIntoView(false); } catch (__) {}
      }
    }

    function syncVisualViewport(scrollActive = false) {
      const vv = window.visualViewport;
      const active = document.activeElement;
      const inputFocused = Boolean(
        active && (active.tagName === "TEXTAREA" || (active.tagName === "INPUT" && !["checkbox", "radio", "button", "submit"].includes(active.type)))
      );
      if (vv) {
        const kbOpen = inputFocused || (window.innerHeight - vv.height > 120);
        document.body.classList.toggle("keyboard-open", kbOpen);
        if (kbOpen) {
          document.documentElement.style.setProperty("--vvh", `${vv.height}px`);
          document.documentElement.style.setProperty("--vvt", `${vv.offsetTop}px`);
        } else {
          document.documentElement.style.setProperty("--vvh", "100dvh");
          document.documentElement.style.setProperty("--vvt", "0px");
          if (window.scrollY !== 0) window.scrollTo(0, 0);
        }
      } else {
        document.body.classList.toggle("keyboard-open", inputFocused);
      }
      if (document.getElementById("chat-sheet").classList.contains("open")) {
        const box = document.getElementById("chat-messages");
        if (box) box.scrollTop = box.scrollHeight;
      } else if (scrollActive && inputFocused) {
        requestAnimationFrame(scrollFocusedInputIntoView);
      }
    }
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", () => syncVisualViewport(true));
      window.visualViewport.addEventListener("scroll", () => syncVisualViewport(false));
    }
    document.addEventListener("focusin", () => {
      setTimeout(() => syncVisualViewport(true), 60);
      setTimeout(() => syncVisualViewport(true), 320);
    });
    document.addEventListener("focusout", () => setTimeout(() => syncVisualViewport(false), 140));
    syncVisualViewport(false);

    // Boot: render cached view immediately, then sync + fetch fresh data + live SSE
    applyHouseholdConfig();
    setActiveUser(activeUser);
    applyCompactMode();
    applyShowIds();
    updateConnectionUI();
    render();
    loadHouseholdConfig();
    syncAndRefresh(false);
    connectLiveUpdates();
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").then(updateAlertButtonState).catch(() => {});
    }
