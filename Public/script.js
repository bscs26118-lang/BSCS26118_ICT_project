(() => {
  "use strict";

  const STORAGE_KEY = "recall.conversations.v1";

  // DOM references
  const sidebar = document.getElementById("sidebar");
  const sidebarBackdrop = document.getElementById("sidebar-backdrop");
  const sidebarToggleBtn = document.getElementById("sidebar-toggle-btn");
  const sidebarCloseBtn = document.getElementById("sidebar-close-btn");
  const brandHome = document.getElementById("brand-home");

  const newChatBtn = document.getElementById("new-chat-btn");
  const searchInput = document.getElementById("search-input");
  const clearSearchBtn = document.getElementById("clear-search-btn");
  const conversationList = document.getElementById("conversation-list");
  const historyCount = document.getElementById("history-count");
  const historyEmpty = document.getElementById("history-empty");
  const clearHistoryBtn = document.getElementById("clear-history-btn");

  const activeChatTitle = document.getElementById("active-chat-title");
  const sessionLabel = document.getElementById("session-label");
  const chatViewport = document.getElementById("chat-viewport");
  const welcomeState = document.getElementById("welcome-state");
  const messagesStream = document.getElementById("messages-stream");

  const composerForm = document.getElementById("composer-form");
  const messageInput = document.getElementById("message-input");
  const sendBtn = document.getElementById("send-btn");

  const confirmModal = document.getElementById("confirm-modal");
  const cancelClearBtn = document.getElementById("cancel-clear-btn");
  const confirmClearBtn = document.getElementById("confirm-clear-btn");

  // Application state
  let conversations = loadConversations();
  let activeSessionId = generateId();
  let searchQuery = "";
  let pendingSessions = new Set();
  let sessionErrors = new Map(); // sessionId -> { message, failedPrompt }

  function generateId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return `recall-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function loadConversations() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((item) => item && typeof item.sessionId === "string" && Array.isArray(item.messages))
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    } catch {
      return [];
    }
  }

  function saveConversations() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(conversations));
    } catch {
      // Ignore storage errors (e.g. private browsing quota)
    }
  }

  function getConversation(sessionId) {
    return conversations.find((c) => c.sessionId === sessionId) || null;
  }

  function deriveTitle(text) {
    const clean = text.replace(/\s+/g, " ").trim();
    if (!clean) return "New conversation";
    return clean.length > 46 ? `${clean.slice(0, 45).trimEnd()}…` : clean;
  }

  function formatTime(ts) {
    if (!ts) return "";
    try {
      return new Intl.DateTimeFormat(undefined, {
        hour: "numeric",
        minute: "2-digit",
      }).format(new Date(ts));
    } catch {
      return "";
    }
  }

  // Safely render formatted assistant text (paragraphs, lists, bold, italic, inline code)
  function appendInlineNodes(parent, text) {
    const tokenRegex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
    let lastIndex = 0;
    let match;

    while ((match = tokenRegex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        parent.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
      }
      const token = match[0];
      if (token.startsWith("`") && token.endsWith("`") && token.length > 2) {
        const code = document.createElement("code");
        code.textContent = token.slice(1, -1);
        parent.appendChild(code);
      } else if (token.startsWith("**") && token.endsWith("**") && token.length > 4) {
        const strong = document.createElement("strong");
        strong.textContent = token.slice(2, -2);
        parent.appendChild(strong);
      } else if (token.startsWith("*") && token.endsWith("*") && token.length > 2) {
        const em = document.createElement("em");
        em.textContent = token.slice(1, -1);
        parent.appendChild(em);
      } else {
        parent.appendChild(document.createTextNode(token));
      }
      lastIndex = tokenRegex.lastIndex;
    }

    if (lastIndex < text.length) {
      parent.appendChild(document.createTextNode(text.slice(lastIndex)));
    }
  }

  function renderFormattedAssistantText(container, rawText) {
    const lines = String(rawText || "").replace(/\r\n/g, "\n").split("\n");
    let listEl = null;
    let listType = null;
    let paragraphLines = [];

    function flushParagraph() {
      if (paragraphLines.length === 0) return;
      const p = document.createElement("p");
      paragraphLines.forEach((line, idx) => {
        if (idx > 0) p.appendChild(document.createElement("br"));
        appendInlineNodes(p, line);
      });
      container.appendChild(p);
      paragraphLines = [];
    }

    function flushList() {
      if (!listEl) return;
      container.appendChild(listEl);
      listEl = null;
      listType = null;
    }

    for (const line of lines) {
      const trimmed = line.trim();
      const bulletMatch = trimmed.match(/^[-*•]\s+(.*)$/);
      const orderedMatch = trimmed.match(/^\d+\.\s+(.*)$/);

      if (trimmed === "") {
        flushParagraph();
        flushList();
        continue;
      }

      if (bulletMatch) {
        flushParagraph();
        if (listType !== "ul") {
          flushList();
          listEl = document.createElement("ul");
          listType = "ul";
        }
        const li = document.createElement("li");
        appendInlineNodes(li, bulletMatch[1]);
        listEl.appendChild(li);
        continue;
      }

      if (orderedMatch) {
        flushParagraph();
        if (listType !== "ol") {
          flushList();
          listEl = document.createElement("ol");
          listType = "ol";
        }
        const li = document.createElement("li");
        appendInlineNodes(li, orderedMatch[1]);
        listEl.appendChild(li);
        continue;
      }

      flushList();
      paragraphLines.push(line);
    }

    flushParagraph();
    flushList();

    if (!container.hasChildNodes()) {
      container.textContent = rawText;
    }
  }

  // Search matching & snippet preview
  function getFilteredConversations() {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return conversations.map((conv) => ({
        conv,
        preview: conv.messages.length
          ? conv.messages[conv.messages.length - 1].content.replace(/\s+/g, " ").trim()
          : "",
      }));
    }

    const results = [];
    for (const conv of conversations) {
      const titleMatch = (conv.title || "").toLowerCase().includes(q);
      const matchedMessage = conv.messages.find((m) =>
        (m.content || "").toLowerCase().includes(q)
      );

      if (titleMatch || matchedMessage) {
        let preview = "";
        if (matchedMessage) {
          const flat = matchedMessage.content.replace(/\s+/g, " ").trim();
          const idx = flat.toLowerCase().indexOf(q);
          if (idx > 24) {
            preview = `…${flat.slice(idx - 20)}`;
          } else {
            preview = flat;
          }
        } else if (conv.messages.length) {
          preview = conv.messages[conv.messages.length - 1].content.replace(/\s+/g, " ").trim();
        }
        results.push({ conv, preview });
      }
    }
    return results;
  }

  function renderSidebar() {
    const filtered = getFilteredConversations();
    conversationList.innerHTML = "";

    clearHistoryBtn.disabled = conversations.length === 0;
    historyCount.textContent = conversations.length > 0 ? String(conversations.length) : "";

    if (filtered.length === 0) {
      historyEmpty.hidden = false;
      historyEmpty.textContent =
        conversations.length === 0
          ? "No saved conversations yet."
          : "No matching conversations.";
      return;
    }

    historyEmpty.hidden = true;

    for (const { conv, preview } of filtered) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "conversation-item";
      if (conv.sessionId === activeSessionId) {
        btn.classList.add("is-active");
        btn.setAttribute("aria-current", "page");
      }

      const titleEl = document.createElement("span");
      titleEl.className = "conversation-item-title";
      titleEl.textContent = conv.title || "New conversation";

      const previewEl = document.createElement("span");
      previewEl.className = "conversation-item-preview";
      previewEl.textContent = preview || "Empty conversation";

      btn.appendChild(titleEl);
      btn.appendChild(previewEl);

      btn.addEventListener("click", () => {
        selectConversation(conv.sessionId);
        closeMobileSidebar();
      });

      conversationList.appendChild(btn);
    }
  }

  function createMessageNode(msg) {
    const isUser = msg.role === "user";
    const row = document.createElement("div");
    row.className = `message-row ${isUser ? "message-row--user" : "message-row--assistant"}`;

    const column = document.createElement("div");
    column.className = "message-column";

    const meta = document.createElement("div");
    meta.className = "message-meta";

    const sender = document.createElement("span");
    sender.className = isUser ? "message-sender--user" : "message-sender--assistant";
    sender.textContent = isUser ? "You" : "Recall";
    meta.appendChild(sender);

    if (msg.timestamp) {
      const time = document.createElement("span");
      time.textContent = formatTime(msg.timestamp);
      meta.appendChild(time);
    }

    const bubble = document.createElement("div");
    bubble.className = `message-bubble ${isUser ? "message-bubble--user" : "message-bubble--assistant"}`;

    if (isUser) {
      bubble.textContent = msg.content;
    } else {
      renderFormattedAssistantText(bubble, msg.content);
    }

    column.appendChild(meta);
    column.appendChild(bubble);
    row.appendChild(column);
    return row;
  }

  function createThinkingNode() {
    const row = document.createElement("div");
    row.className = "message-row message-row--assistant";

    const column = document.createElement("div");
    column.className = "message-column";

    const meta = document.createElement("div");
    meta.className = "message-meta";
    const sender = document.createElement("span");
    sender.className = "message-sender--assistant";
    sender.textContent = "Recall";
    meta.appendChild(sender);

    const bubble = document.createElement("div");
    bubble.className = "message-bubble message-bubble--assistant message-bubble--thinking";
    bubble.setAttribute("role", "status");
    bubble.setAttribute("aria-label", "Recall is thinking");

    const dots = document.createElement("span");
    dots.className = "thinking-dots";
    dots.setAttribute("aria-hidden", "true");
    dots.appendChild(document.createElement("span"));
    dots.appendChild(document.createElement("span"));
    dots.appendChild(document.createElement("span"));

    const label = document.createElement("span");
    label.className = "thinking-text";
    label.textContent = "Recalling…";

    bubble.appendChild(dots);
    bubble.appendChild(label);

    column.appendChild(meta);
    column.appendChild(bubble);
    row.appendChild(column);
    return row;
  }

  function createErrorNode(errorState, sessionId) {
    const row = document.createElement("div");
    row.className = "message-row message-row--assistant";

    const column = document.createElement("div");
    column.className = "message-column";

    const meta = document.createElement("div");
    meta.className = "message-meta";
    const sender = document.createElement("span");
    sender.className = "message-sender--assistant";
    sender.textContent = "Recall";
    meta.appendChild(sender);

    const bubble = document.createElement("div");
    bubble.className = "message-bubble message-bubble--assistant message-bubble--error";
    bubble.setAttribute("role", "alert");

    const wrap = document.createElement("div");
    wrap.className = "error-content";

    const title = document.createElement("span");
    title.className = "error-title";
    title.textContent = "Unable to reach Recall";

    const detail = document.createElement("span");
    detail.className = "error-detail";
    detail.textContent = errorState.message || "An unexpected error occurred while processing your request.";

    wrap.appendChild(title);
    wrap.appendChild(detail);

    if (errorState.failedPrompt) {
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "retry-btn";
      retryBtn.textContent = "Retry";
      retryBtn.addEventListener("click", () => {
        if (pendingSessions.has(sessionId)) return;
        sessionErrors.delete(sessionId);
        requestAssistantReply(sessionId, errorState.failedPrompt);
      });
      wrap.appendChild(retryBtn);
    }

    bubble.appendChild(wrap);
    column.appendChild(meta);
    column.appendChild(bubble);
    row.appendChild(column);
    return row;
  }

  function scrollToBottom() {
    requestAnimationFrame(() => {
      chatViewport.scrollTop = chatViewport.scrollHeight;
    });
  }

  function renderActiveChat() {
    const conv = getConversation(activeSessionId);
    const messages = conv ? conv.messages : [];
    const isThinking = pendingSessions.has(activeSessionId);
    const errorState = sessionErrors.get(activeSessionId) || null;

    activeChatTitle.textContent = conv ? conv.title : "New conversation";
    sessionLabel.textContent = isThinking ? "Thinking…" : `Session ${activeSessionId.slice(0, 6)}`;

    messagesStream.innerHTML = "";

    const hasContent = messages.length > 0 || isThinking || Boolean(errorState);
    welcomeState.hidden = hasContent;
    messagesStream.hidden = !hasContent;

    if (hasContent) {
      for (const msg of messages) {
        messagesStream.appendChild(createMessageNode(msg));
      }
      if (isThinking) {
        messagesStream.appendChild(createThinkingNode());
      } else if (errorState) {
        messagesStream.appendChild(createErrorNode(errorState, activeSessionId));
      }
      scrollToBottom();
    }

    updateComposerState();
  }

  function updateComposerState() {
    const hasText = messageInput.value.trim().length > 0;
    const isThinking = pendingSessions.has(activeSessionId);
    sendBtn.disabled = !hasText || isThinking;
  }

  function resizeTextarea() {
    messageInput.style.height = "auto";
    messageInput.style.height = `${Math.min(messageInput.scrollHeight, 170)}px`;
  }

  function selectConversation(sessionId) {
    activeSessionId = sessionId;
    renderSidebar();
    renderActiveChat();
    messageInput.focus();
  }

  function startNewChat() {
    const currentConv = getConversation(activeSessionId);
    if (currentConv || pendingSessions.has(activeSessionId) || sessionErrors.has(activeSessionId)) {
      activeSessionId = generateId();
    } else {
      // Already on an empty new conversation; rotate sessionId cleanly
      activeSessionId = generateId();
    }
    renderSidebar();
    renderActiveChat();
    closeMobileSidebar();
    messageInput.focus();
  }

  function appendMessageToConversation(sessionId, role, content) {
    const now = Date.now();
    let conv = getConversation(sessionId);

    if (!conv) {
      conv = {
        sessionId,
        title: role === "user" ? deriveTitle(content) : "New conversation",
        createdAt: now,
        updatedAt: now,
        messages: [],
      };
      conversations.unshift(conv);
    }

    conv.messages.push({
      id: generateId(),
      role,
      content,
      timestamp: now,
    });
    conv.updatedAt = now;

    // Move updated conversation to top
    conversations.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    saveConversations();
  }

  async function requestAssistantReply(sessionId, promptText) {
    pendingSessions.add(sessionId);
    sessionErrors.delete(sessionId);

    if (sessionId === activeSessionId) {
      renderActiveChat();
    }

    try {
      const response = await fetch("/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: promptText,
          session_id: sessionId,
        }),
      });

      if (!response.ok) {
        let serverDetail = `Server responded with status ${response.status}.`;
        try {
          const errBody = await response.json();
          if (errBody && typeof errBody.detail === "string") {
            serverDetail = errBody.detail;
          }
        } catch {
          // Keep default status error
        }
        throw new Error(serverDetail);
      }

      const data = await response.json();
      if (!data || typeof data.answer !== "string") {
        throw new Error("Received an invalid response format from the server.");
      }

      appendMessageToConversation(sessionId, "assistant", data.answer);
    } catch (err) {
      sessionErrors.set(sessionId, {
        message: err && err.message ? err.message : "Network request failed. Please check your connection.",
        failedPrompt: promptText,
      });
    } finally {
      pendingSessions.delete(sessionId);
      renderSidebar();
      if (sessionId === activeSessionId) {
        renderActiveChat();
        messageInput.focus();
      }
    }
  }

  async function handleSend() {
    const text = messageInput.value.trim();
    if (!text) return;

    const targetSessionId = activeSessionId;
    if (pendingSessions.has(targetSessionId)) return;

    messageInput.value = "";
    resizeTextarea();
    sessionErrors.delete(targetSessionId);

    appendMessageToConversation(targetSessionId, "user", text);
    renderSidebar();
    renderActiveChat();

    await requestAssistantReply(targetSessionId, text);
  }

  // Mobile sidebar drawer helpers
  function openMobileSidebar() {
    sidebar.classList.add("is-open");
    sidebarBackdrop.classList.add("is-visible");
    sidebarToggleBtn.setAttribute("aria-expanded", "true");
  }

  function closeMobileSidebar() {
    sidebar.classList.remove("is-open");
    sidebarBackdrop.classList.remove("is-visible");
    sidebarToggleBtn.setAttribute("aria-expanded", "false");
  }

  // Confirmation modal helpers
  function openClearModal() {
    if (conversations.length === 0) return;
    confirmModal.hidden = false;
    cancelClearBtn.focus();
  }

  function closeClearModal() {
    confirmModal.hidden = true;
    clearHistoryBtn.focus();
  }

  function clearLocalHistory() {
    conversations = [];
    sessionErrors.clear();
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage error
    }
    activeSessionId = generateId();
    confirmModal.hidden = true;
    renderSidebar();
    renderActiveChat();
    closeMobileSidebar();
    messageInput.focus();
  }

  // Event listeners
  composerForm.addEventListener("submit", (e) => {
    e.preventDefault();
    handleSend();
  });

  messageInput.addEventListener("input", () => {
    resizeTextarea();
    updateComposerState();
  });

  messageInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      handleSend();
    }
  });

  newChatBtn.addEventListener("click", startNewChat);

  brandHome.addEventListener("click", (e) => {
    e.preventDefault();
    startNewChat();
  });

  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value;
    clearSearchBtn.hidden = searchQuery.length === 0;
    renderSidebar();
  });

  clearSearchBtn.addEventListener("click", () => {
    searchInput.value = "";
    searchQuery = "";
    clearSearchBtn.hidden = true;
    renderSidebar();
    searchInput.focus();
  });

  clearHistoryBtn.addEventListener("click", openClearModal);
  cancelClearBtn.addEventListener("click", closeClearModal);
  confirmClearBtn.addEventListener("click", clearLocalHistory);

  confirmModal.addEventListener("click", (e) => {
    if (e.target === confirmModal) {
      closeClearModal();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!confirmModal.hidden) {
        closeClearModal();
      } else if (sidebar.classList.contains("is-open")) {
        closeMobileSidebar();
      }
    }
  });

  sidebarToggleBtn.addEventListener("click", openMobileSidebar);
  sidebarCloseBtn.addEventListener("click", closeMobileSidebar);
  sidebarBackdrop.addEventListener("click", closeMobileSidebar);

  // Initial render
  renderSidebar();
  renderActiveChat();
  resizeTextarea();
})();
