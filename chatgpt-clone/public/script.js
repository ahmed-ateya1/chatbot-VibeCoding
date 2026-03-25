// ============================================================
// script.js — NeuralChat Frontend
// Features: Streaming SSE, Vision, TTS, STT, Image Gen,
//           History, Multi-provider, Edit/Delete/Regenerate
// ============================================================

'use strict';

// ── DOM References ────────────────────────────────────────────
const messagesContainer = document.getElementById('messagesContainer');
const welcomeScreen = document.getElementById('welcomeScreen');
const messageInput = document.getElementById('messageInput');
const btnSend = document.getElementById('btnSend');
const btnNewChat = document.getElementById('btnNewChat');
const btnToggleSidebar = document.getElementById('btnToggleSidebar');
const btnClearChat = document.getElementById('btnClearChat');
const btnRegenerate = document.getElementById('btnRegenerate');
const btnEditLast = document.getElementById('btnEditLast');
const btnDeleteLast = document.getElementById('btnDeleteLast');
const btnAttach = document.getElementById('btnAttach');
const fileInput = document.getElementById('fileInput');
const btnMic = document.getElementById('btnMic');
const btnImageGen = document.getElementById('btnImageGen');
const btnFinetune = document.getElementById('btnFinetune');
const historyList = document.getElementById('historyList');
const searchHistory = document.getElementById('searchHistory');
const providerSelect = document.getElementById('providerSelect');
const modelSelect = document.getElementById('modelSelect');
const chatControls = document.getElementById('chatControls');
const attachmentPreview = document.getElementById('attachmentPreview');
const tokenCount = document.getElementById('tokenCount');
const sidebar = document.getElementById('sidebar');

// Modals
const imageGenModal = document.getElementById('imageGenModal');
const finetuneModal = document.getElementById('finetuneModal');
const closeImageModal = document.getElementById('closeImageModal');
const closeFinetuneModal = document.getElementById('closeFinetuneModal');
const imagePrompt = document.getElementById('imagePrompt');
const imageProvider = document.getElementById('imageProvider');
const imageSize = document.getElementById('imageSize');
const btnGenerateImage = document.getElementById('btnGenerateImage');
const imageResult = document.getElementById('imageResult');
const ftModel = document.getElementById('ftModel');
const ftFile = document.getElementById('ftFile');
const ftSuffix = document.getElementById('ftSuffix');
const ftEpochs = document.getElementById('ftEpochs');
const btnSubmitFinetune = document.getElementById('btnSubmitFinetune');
const ftResult = document.getElementById('ftResult');
const ttsPlayer = document.getElementById('ttsPlayer');

// ── State ─────────────────────────────────────────────────────
let state = {
    conversationId: null,       // current conversation UUID
    messages: [],               // full message history [{role, content}]
    isStreaming: false,         // are we currently streaming?
    pendingFile: null,          // { file: File, preview: string, type: 'image'|'file' }
    mediaRecorder: null,        // for STT recording
    audioChunks: [],
    allModels: {}               // { openai: [...], huggingface: [...] }
};

// ── Init ──────────────────────────────────────────────────────
(async function init() {
    await loadModels();
    await renderHistoryList();
    setupEventListeners();
    autoResizeTextarea();
})();

// ── Load models from server ───────────────────────────────────
async function loadModels() {
    try {
        const res = await fetch('/api/models');
        state.allModels = await res.json();
        updateModelDropdown();
    } catch (e) {
        console.error('Could not load models:', e);
    }
}

function updateModelDropdown() {
    const provider = providerSelect.value;
    const models = state.allModels[provider] || [];
    modelSelect.innerHTML = models.map(m =>
        `<option value="${m.id}">${m.name}</option>`
    ).join('');
}

// ── Event Listeners ───────────────────────────────────────────
function setupEventListeners() {
    // Send
    btnSend.addEventListener('click', sendMessage);
    messageInput.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            sendMessage();
        }
    });

    // Input auto-resize + char count
    messageInput.addEventListener('input', () => {
        autoResizeTextarea();
        tokenCount.textContent = `${messageInput.value.length} chars`;
    });

    // Provider change
    providerSelect.addEventListener('change', updateModelDropdown);

    // Sidebar toggle
    btnToggleSidebar.addEventListener('click', () => sidebar.classList.toggle('open'));

    // New chat
    btnNewChat.addEventListener('click', startNewChat);

    // Clear
    btnClearChat.addEventListener('click', () => {
        if (confirm('Clear this conversation?')) {
            state.messages = [];
            state.conversationId = null;
            clearMessages();
            showWelcome();
            updateChatControls();
        }
    });

    // Chat controls
    btnRegenerate.addEventListener('click', regenerateLast);
    btnEditLast.addEventListener('click', editLastMessage);
    btnDeleteLast.addEventListener('click', deleteLastExchange);

    // File attach
    btnAttach.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', handleFileSelect);

    // Mic (STT)
    btnMic.addEventListener('click', toggleRecording);

    // Welcome chips
    document.querySelectorAll('.chip').forEach(chip => {
        chip.addEventListener('click', () => {
            messageInput.value = chip.dataset.prompt;
            messageInput.dispatchEvent(new Event('input'));
            sendMessage();
        });
    });

    // History search
    searchHistory.addEventListener('input', () => renderHistoryList(searchHistory.value));

    // Image gen modal
    btnImageGen.addEventListener('click', () => imageGenModal.classList.remove('hidden'));
    closeImageModal.addEventListener('click', () => imageGenModal.classList.add('hidden'));
    imageGenModal.querySelector('.modal-backdrop').addEventListener('click', () => imageGenModal.classList.add('hidden'));
    btnGenerateImage.addEventListener('click', generateImage);

    // Fine-tune modal
    btnFinetune.addEventListener('click', () => finetuneModal.classList.remove('hidden'));
    closeFinetuneModal.addEventListener('click', () => finetuneModal.classList.add('hidden'));
    finetuneModal.querySelector('.modal-backdrop').addEventListener('click', () => finetuneModal.classList.add('hidden'));
    btnSubmitFinetune.addEventListener('click', submitFinetune);
}

// ── Auto-resize textarea ──────────────────────────────────────
function autoResizeTextarea() {
    messageInput.style.height = 'auto';
    messageInput.style.height = Math.min(messageInput.scrollHeight, 200) + 'px';
}

// ── Send Message ──────────────────────────────────────────────
async function sendMessage() {
    const text = messageInput.value.trim();
    if (!text && !state.pendingFile) return;
    if (state.isStreaming) return;

    // Build user message
    const userMessage = { role: 'user', content: text };
    state.messages.push(userMessage);

    // Display user bubble
    appendMessage('user', text, state.pendingFile);

    // Clear input
    messageInput.value = '';
    messageInput.style.height = 'auto';
    tokenCount.textContent = '0 chars';
    clearAttachment();
    hideWelcome();
    updateChatControls();

    // Stream AI response
    await streamResponse();
}

// ── Stream Response ───────────────────────────────────────────
async function streamResponse() {
    state.isStreaming = true;
    btnSend.disabled = true;

    const provider = providerSelect.value;
    const model = modelSelect.value;

    // Add typing indicator
    const typingEl = appendTypingIndicator();

    try {
        const formData = new FormData();
        formData.append('messages', JSON.stringify(state.messages));
        formData.append('model', model);
        formData.append('provider', provider);
        if (state.conversationId) formData.append('conversationId', state.conversationId);
        if (state.pendingFile?.file) formData.append('file', state.pendingFile.file);

        const response = await fetch('/api/chat/stream', {
            method: 'POST',
            body: formData
        });

        if (!response.ok) throw new Error(`Server error: ${response.status}`);

        // Remove typing indicator and create AI bubble
        typingEl.remove();
        const { el: aiBubble, bodyEl } = appendStreamingBubble();

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let fullText = '';

        // Read SSE stream
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop(); // keep incomplete line

            for (const line of lines) {
                if (!line.startsWith('data: ')) continue;
                const raw = line.slice(6).trim();
                if (!raw) continue;

                let parsed;
                try { parsed = JSON.parse(raw); } catch { continue; }

                if (parsed.error) {
                    bodyEl.innerHTML = `<div class="error-msg">⚠️ ${escapeHtml(parsed.error)}</div>`;
                    break;
                }

                if (parsed.delta) {
                    fullText += parsed.delta;
                    bodyEl.innerHTML = renderMarkdown(fullText) + '<span class="cursor"></span>';
                    scrollToBottom();
                }

                if (parsed.done) {
                    fullText = parsed.full || fullText;
                    bodyEl.innerHTML = renderMarkdown(fullText);
                    // Add TTS button for AI messages
                    addMessageActions(aiBubble, fullText);
                }
            }
        }

        // Save assistant message to state
        state.messages.push({ role: 'assistant', content: fullText });
        await saveConversation();

    } catch (err) {
        typingEl?.remove();
        console.error('Stream error:', err);
        appendErrorMessage(err.message);
    } finally {
        state.isStreaming = false;
        btnSend.disabled = false;
        scrollToBottom();
    }
}

// ── DOM Helpers ───────────────────────────────────────────────

function appendMessage(role, text, attachment = null) {
    const wrap = document.createElement('div');
    wrap.className = `message-wrap message-wrap--${role}`;
    wrap.dataset.index = state.messages.length - 1;

    const isUser = role === 'user';
    const avatarLetter = isUser ? 'U' : '◈';
    const roleLabel = isUser ? 'You' : modelSelect.options[modelSelect.selectedIndex]?.text || 'Assistant';

    let attachHtml = '';
    if (attachment && attachment.type === 'image') {
        attachHtml = `<img class="msg-img" src="${attachment.preview}" alt="attachment" />`;
    } else if (attachment && attachment.type === 'file') {
        attachHtml = `<div class="attach-chip" style="margin-top:6px">📎 ${escapeHtml(attachment.file.name)}</div>`;
    }

    wrap.innerHTML = `
    <div class="message-inner">
      <div class="msg-avatar msg-avatar--${isUser ? 'user' : 'ai'}">${avatarLetter}</div>
      <div class="msg-content-wrap">
        <div class="msg-role ${isUser ? '' : 'msg-role--ai'}">${escapeHtml(roleLabel)}</div>
        <div class="msg-body">${isUser ? escapeHtml(text) : renderMarkdown(text)}${attachHtml}</div>
        <div class="msg-actions"></div>
      </div>
    </div>`;

    if (!isUser) addMessageActions(wrap, text);

    messagesContainer.appendChild(wrap);
    scrollToBottom();
    return wrap;
}

function appendStreamingBubble() {
    const wrap = document.createElement('div');
    wrap.className = 'message-wrap message-wrap--ai';

    const roleLabel = modelSelect.options[modelSelect.selectedIndex]?.text || 'Assistant';
    wrap.innerHTML = `
    <div class="message-inner">
      <div class="msg-avatar msg-avatar--ai">◈</div>
      <div class="msg-content-wrap">
        <div class="msg-role msg-role--ai">${escapeHtml(roleLabel)}</div>
        <div class="msg-body"></div>
        <div class="msg-actions"></div>
      </div>
    </div>`;

    messagesContainer.appendChild(wrap);
    scrollToBottom();

    return {
        el: wrap,
        bodyEl: wrap.querySelector('.msg-body')
    };
}

function appendTypingIndicator() {
    const wrap = document.createElement('div');
    wrap.className = 'message-wrap message-wrap--ai';
    wrap.innerHTML = `
    <div class="message-inner">
      <div class="msg-avatar msg-avatar--ai">◈</div>
      <div class="msg-content-wrap">
        <div class="msg-role msg-role--ai">Thinking…</div>
        <div class="msg-body">
          <div class="typing-indicator">
            <div class="typing-dot"></div>
            <div class="typing-dot"></div>
            <div class="typing-dot"></div>
          </div>
        </div>
      </div>
    </div>`;
    messagesContainer.appendChild(wrap);
    scrollToBottom();
    return wrap;
}

function appendErrorMessage(msg) {
    const wrap = document.createElement('div');
    wrap.className = 'message-wrap';
    wrap.innerHTML = `
    <div class="message-inner">
      <div class="msg-content-wrap">
        <div class="error-msg">⚠️ ${escapeHtml(msg)}</div>
      </div>
    </div>`;
    messagesContainer.appendChild(wrap);
    scrollToBottom();
}

function addMessageActions(wrap, text) {
    const actionsEl = wrap.querySelector('.msg-actions');
    if (!actionsEl) return;
    actionsEl.innerHTML = `
    <button class="msg-action-btn copy-btn" title="Copy">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
        <rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
      </svg>
      Copy
    </button>
    <button class="msg-action-btn tts-btn" title="Read aloud">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
        <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
        <path d="M15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14"/>
      </svg>
      Listen
    </button>`;

    actionsEl.querySelector('.copy-btn').addEventListener('click', () => {
        navigator.clipboard.writeText(text).then(() => {
            const btn = actionsEl.querySelector('.copy-btn');
            btn.textContent = '✓ Copied';
            setTimeout(() => btn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg> Copy`, 1500);
        });
    });

    actionsEl.querySelector('.tts-btn').addEventListener('click', () => speakText(text, actionsEl.querySelector('.tts-btn')));
}

function clearMessages() {
    // Remove all message wraps but not welcome screen
    messagesContainer.querySelectorAll('.message-wrap').forEach(el => el.remove());
}

function showWelcome() { welcomeScreen.style.display = 'flex'; }
function hideWelcome() { welcomeScreen.style.display = 'none'; }

function updateChatControls() {
    if (state.messages.length > 0) {
        chatControls.classList.remove('hidden');
    } else {
        chatControls.classList.add('hidden');
    }
}

function scrollToBottom() {
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
}

// ── Markdown renderer (basic) ─────────────────────────────────
function renderMarkdown(text) {
    // Escape HTML first
    let html = text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

    // Code blocks ```lang\n...\n```
    html = html.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) =>
        `<pre><code class="language-${lang}">${code.trim()}</code></pre>`
    );

    // Inline code `code`
    html = html.replace(/`([^`]+)`/g, '<code>$1</code>');

    // Bold **text**
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

    // Italic *text*
    html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');

    // Headers
    html = html.replace(/^### (.+)$/gm, '<h3 style="margin:10px 0 4px;font-size:15px;font-weight:600">$1</h3>');
    html = html.replace(/^## (.+)$/gm, '<h2 style="margin:12px 0 4px;font-size:17px;font-weight:600">$1</h2>');
    html = html.replace(/^# (.+)$/gm, '<h1 style="margin:14px 0 4px;font-size:19px;font-weight:700">$1</h1>');

    // Unordered lists
    html = html.replace(/^[\-\*] (.+)$/gm, '<li style="margin:3px 0">$1</li>');
    html = html.replace(/(<li[^>]*>.*<\/li>\n?)+/g, m => `<ul style="padding-left:18px;margin:6px 0">${m}</ul>`);

    // Ordered lists
    html = html.replace(/^\d+\. (.+)$/gm, '<li style="margin:3px 0">$1</li>');

    // Blockquote
    html = html.replace(/^&gt; (.+)$/gm, '<blockquote style="border-left:3px solid var(--border2);padding-left:12px;color:var(--text2);margin:8px 0">$1</blockquote>');

    // Horizontal rule
    html = html.replace(/^---$/gm, '<hr style="border:none;border-top:1px solid var(--border);margin:12px 0">');

    // Links [text](url)
    html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener" style="color:var(--accent2);text-decoration:underline">$1</a>');

    // Line breaks — paragraphs
    html = html.replace(/\n\n/g, '</p><p style="margin:8px 0">');
    html = html.replace(/\n/g, '<br>');

    return `<p style="margin:0">${html}</p>`;
}

function escapeHtml(text) {
    if (!text) return '';
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// ── New Chat ──────────────────────────────────────────────────
function startNewChat() {
    state.messages = [];
    state.conversationId = null;
    clearMessages();
    showWelcome();
    updateChatControls();
    document.querySelectorAll('.history-item').forEach(el => el.classList.remove('active'));
}

// ── Chat Controls ─────────────────────────────────────────────

async function regenerateLast() {
    if (state.isStreaming || state.messages.length < 2) return;
    // Remove last assistant message
    if (state.messages[state.messages.length - 1]?.role === 'assistant') {
        state.messages.pop();
        messagesContainer.querySelector('.message-wrap:last-child')?.remove();
    }
    await streamResponse();
}

function editLastMessage() {
    if (state.isStreaming) return;
    // Find last user message
    const lastUserIdx = [...state.messages].reverse().findIndex(m => m.role === 'user');
    if (lastUserIdx === -1) return;
    const idx = state.messages.length - 1 - lastUserIdx;
    const msg = state.messages[idx];
    const text = typeof msg.content === 'string' ? msg.content : msg.content.map(c => c.text || '').join('');

    // Remove from state and DOM from idx onwards
    state.messages.splice(idx);
    let toRemove = messagesContainer.querySelectorAll('.message-wrap');
    // Remove all message wraps from idx onwards
    for (let i = idx; i < toRemove.length; i++) {
        toRemove[i]?.remove();
    }
    // Refresh (all wraps after idx are already gone)

    messageInput.value = text;
    autoResizeTextarea();
    messageInput.focus();
    updateChatControls();
}

function deleteLastExchange() {
    if (state.isStreaming) return;
    // Remove last 2 messages (user + assistant)
    const count = state.messages.length >= 2 ? 2 : state.messages.length;
    state.messages.splice(-count);

    const wraps = messagesContainer.querySelectorAll('.message-wrap');
    for (let i = 0; i < count && wraps.length - 1 - i >= 0; i++) {
        wraps[wraps.length - 1 - i]?.remove();
    }

    if (state.messages.length === 0) showWelcome();
    updateChatControls();
    saveConversation();
}

// ── File Attachment ───────────────────────────────────────────
function handleFileSelect(e) {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = '';

    const isImage = file.type.startsWith('image/');

    if (isImage) {
        const reader = new FileReader();
        reader.onload = ev => {
            state.pendingFile = { file, preview: ev.target.result, type: 'image' };
            showAttachmentPreview(file.name, ev.target.result, isImage);
        };
        reader.readAsDataURL(file);
    } else {
        state.pendingFile = { file, preview: null, type: 'file' };
        showAttachmentPreview(file.name, null, false);
    }
}

function showAttachmentPreview(name, preview, isImage) {
    attachmentPreview.classList.remove('hidden');
    attachmentPreview.innerHTML = `
    <div class="attach-chip">
      ${isImage ? `<img src="${preview}" alt="preview">` : '📎'}
      <span>${escapeHtml(name)}</span>
      <button class="attach-chip-remove" id="removeAttach">✕</button>
    </div>`;
    document.getElementById('removeAttach').addEventListener('click', clearAttachment);
}

function clearAttachment() {
    state.pendingFile = null;
    attachmentPreview.classList.add('hidden');
    attachmentPreview.innerHTML = '';
}

// ── STT (Speech-to-Text) ──────────────────────────────────────
async function toggleRecording() {
    if (state.mediaRecorder && state.mediaRecorder.state === 'recording') {
        state.mediaRecorder.stop();
        btnMic.classList.remove('recording');
        return;
    }

    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        state.audioChunks = [];
        state.mediaRecorder = new MediaRecorder(stream);

        state.mediaRecorder.addEventListener('dataavailable', e => state.audioChunks.push(e.data));
        state.mediaRecorder.addEventListener('stop', async () => {
            const blob = new Blob(state.audioChunks, { type: 'audio/webm' });
            stream.getTracks().forEach(t => t.stop());
            await transcribeAudio(blob);
        });

        state.mediaRecorder.start();
        btnMic.classList.add('recording');
    } catch (err) {
        alert('Microphone access denied: ' + err.message);
    }
}

async function transcribeAudio(blob) {
    try {
        const fd = new FormData();
        fd.append('audio', blob, 'audio.webm');
        const res = await fetch('/api/stt', { method: 'POST', body: fd });
        const data = await res.json();
        if (data.text) {
            messageInput.value += (messageInput.value ? ' ' : '') + data.text;
            autoResizeTextarea();
        } else if (data.error) {
            alert('STT error: ' + data.error);
        }
    } catch (err) {
        console.error('STT error:', err);
    }
}

// ── TTS (Text-to-Speech) ──────────────────────────────────────
async function speakText(text, btn) {
    if (ttsPlayer.src && !ttsPlayer.paused) {
        ttsPlayer.pause();
        btn.classList.remove('playing');
        return;
    }

    btn.classList.add('playing');
    btn.textContent = '⏹ Stop';

    try {
        const res = await fetch('/api/tts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: text.substring(0, 4000) }) // TTS limit
        });
        if (!res.ok) throw new Error('TTS failed');
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        ttsPlayer.src = url;
        ttsPlayer.play();
        ttsPlayer.onended = () => {
            btn.classList.remove('playing');
            btn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14"/></svg> Listen`;
        };
    } catch (err) {
        btn.classList.remove('playing');
        btn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14"/></svg> Listen`;
        console.error('TTS error:', err);
        alert('TTS requires an OpenAI API key. Error: ' + err.message);
    }
}

// ── Image Generation ──────────────────────────────────────────
async function generateImage() {
    const prompt = imagePrompt.value.trim();
    if (!prompt) return;

    btnGenerateImage.disabled = true;
    btnGenerateImage.textContent = 'Generating…';
    imageResult.classList.remove('hidden');
    imageResult.innerHTML = '<div class="loading-text">⏳ Generating your image… this may take up to 30s</div>';

    try {
        const res = await fetch('/api/image-gen', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                prompt,
                provider: imageProvider.value,
                size: imageSize.value
            })
        });
        const data = await res.json();
        if (data.url) {
            imageResult.innerHTML = `<img src="${data.url}" alt="Generated image" style="max-width:100%;border-radius:8px;margin-top:8px">
        <div style="margin-top:8px"><a href="${data.url}" download="generated.jpg" style="color:var(--accent2);font-size:13px">⬇ Download</a></div>`;

            // Also send to chat
            const imgMsgContent = `[Image generated for: "${prompt}"]\n`;
            state.messages.push({ role: 'assistant', content: imgMsgContent });
            const wrap = appendMessage('ai', imgMsgContent);
            const img = document.createElement('img');
            img.src = data.url;
            img.className = 'gen-image';
            wrap.querySelector('.msg-body').appendChild(img);
            hideWelcome();
            updateChatControls();
            await saveConversation();

        } else {
            imageResult.innerHTML = `<div class="error-msg">⚠️ ${escapeHtml(data.error || 'Unknown error')}</div>`;
        }
    } catch (err) {
        imageResult.innerHTML = `<div class="error-msg">⚠️ ${escapeHtml(err.message)}</div>`;
    } finally {
        btnGenerateImage.disabled = false;
        btnGenerateImage.textContent = 'Generate';
    }
}

// ── Fine-tuning stub ──────────────────────────────────────────
async function submitFinetune() {
    btnSubmitFinetune.disabled = true;
    ftResult.classList.remove('hidden');
    ftResult.textContent = 'Submitting…';
    try {
        const res = await fetch('/api/finetune', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: ftModel.value,
                trainingFile: ftFile.value,
                suffix: ftSuffix.value,
                epochs: parseInt(ftEpochs.value)
            })
        });
        const data = await res.json();
        ftResult.textContent = JSON.stringify(data, null, 2);
    } catch (err) {
        ftResult.textContent = 'Error: ' + err.message;
    } finally {
        btnSubmitFinetune.disabled = false;
    }
}

// ── History Persistence ───────────────────────────────────────
async function saveConversation() {
    if (state.messages.length === 0) return;
    try {
        const firstUser = state.messages.find(m => m.role === 'user');
        const titleText = typeof firstUser?.content === 'string'
            ? firstUser.content.substring(0, 50)
            : 'Conversation';

        const res = await fetch('/api/history', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                id: state.conversationId,
                title: titleText,
                messages: state.messages,
                model: modelSelect.value,
                provider: providerSelect.value
            })
        });
        const data = await res.json();
        state.conversationId = data.id;
        await renderHistoryList();
    } catch (err) {
        console.error('Save error:', err);
    }
}

async function renderHistoryList(filter = '') {
    try {
        const res = await fetch('/api/history');
        const history = await res.json();

        const filtered = filter
            ? history.filter(h => h.title.toLowerCase().includes(filter.toLowerCase()))
            : history;

        if (filtered.length === 0) {
            historyList.innerHTML = '<div class="history-empty">No conversations yet</div>';
            return;
        }

        historyList.innerHTML = filtered.map(item => `
      <div class="history-item ${item.id === state.conversationId ? 'active' : ''}" data-id="${item.id}">
        <div class="history-item-text">
          <div class="history-item-title">${escapeHtml(item.title)}</div>
          <div class="history-item-meta">${item.provider || ''} · ${formatDate(item.updatedAt)}</div>
        </div>
        <button class="history-item-del" data-del="${item.id}" title="Delete">✕</button>
      </div>`).join('');

        // Click to load
        historyList.querySelectorAll('.history-item').forEach(el => {
            el.addEventListener('click', (e) => {
                if (e.target.closest('[data-del]')) return;
                loadConversation(el.dataset.id);
            });
        });

        // Delete buttons
        historyList.querySelectorAll('[data-del]').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const id = btn.dataset.del;
                await fetch(`/api/history/${id}`, { method: 'DELETE' });
                if (id === state.conversationId) startNewChat();
                await renderHistoryList(searchHistory.value);
            });
        });

    } catch (err) {
        console.error('History render error:', err);
    }
}

async function loadConversation(id) {
    try {
        const res = await fetch(`/api/history/${id}`);
        const conv = await res.json();

        state.messages = conv.messages;
        state.conversationId = id;

        // Set provider & model
        if (conv.provider) providerSelect.value = conv.provider;
        updateModelDropdown();
        if (conv.model) {
            // Wait a tick for dropdown to populate
            setTimeout(() => { modelSelect.value = conv.model; }, 50);
        }

        // Render messages
        clearMessages();
        hideWelcome();

        for (const msg of state.messages) {
            const text = typeof msg.content === 'string' ? msg.content : msg.content.map(c => c.text || '').join('');
            const wrap = appendMessage(msg.role === 'user' ? 'user' : 'ai', text);
            if (msg.role !== 'user') {
                const bodyEl = wrap.querySelector('.msg-body');
                bodyEl.innerHTML = renderMarkdown(text);
                addMessageActions(wrap, text);
            }
        }

        updateChatControls();
        // Mark active in sidebar
        document.querySelectorAll('.history-item').forEach(el => el.classList.remove('active'));
        document.querySelector(`.history-item[data-id="${id}"]`)?.classList.add('active');

    } catch (err) {
        console.error('Load conversation error:', err);
    }
}

// ── Utilities ─────────────────────────────────────────────────
function formatDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    const now = new Date();
    const diff = now - d;
    if (diff < 60000) return 'just now';
    if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
    if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
    return d.toLocaleDateString();
}