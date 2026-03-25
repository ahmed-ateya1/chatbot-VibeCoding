// ============================================================
// server.js — ChatGPT Clone Backend
// Multi-provider: OpenAI, HuggingFace
// Features: Streaming SSE, TTS, STT, Image Gen, History
// ============================================================

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');

const app = express();
const PORT = process.env.PORT || 3000;

// ── Middleware ────────────────────────────────────────────────
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Multer for file/image uploads (stored in memory as Buffer)
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 20 * 1024 * 1024 } // 20 MB
});

// ── Data Persistence (local JSON file) ───────────────────────
const HISTORY_FILE = path.join(__dirname, 'chat_history.json');

function loadHistory() {
    try {
        if (fs.existsSync(HISTORY_FILE)) {
            return JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
        }
    } catch (e) { console.error('History load error:', e); }
    return {};
}

function saveHistory(data) {
    try {
        fs.writeFileSync(HISTORY_FILE, JSON.stringify(data, null, 2));
    } catch (e) { console.error('History save error:', e); }
}

// ── Provider Helpers ──────────────────────────────────────────

// ---- OpenAI (gpt-4o-mini, gpt-4o, etc.) ---------------------
function getOpenAIClient() {
    const { OpenAI } = require('openai');
    return new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
}

// ---- HuggingFace (via OpenAI-compatible API) ----------------
async function streamHuggingFace(model, messages, res) {
    // Use HuggingFace's OpenAI-compatible chat completions API
    const apiUrl = 'https://router.huggingface.co/v1/chat/completions';

    // Format messages for chat completions
    const chatMessages = messages.map(m => ({
        role: m.role,
        content: typeof m.content === 'string' ? m.content : m.content.map(c => c.text || '').join('')
    }));

    const hfRes = await fetch(apiUrl, {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${process.env.HUGGINGFACE_API_KEY}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            model: model,
            messages: chatMessages,
            max_tokens: 1024,
            temperature: 0.7,
            stream: false
        })
    });

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    if (!hfRes.ok) {
        const err = await hfRes.text();
        res.write(`data: ${JSON.stringify({ delta: `[HuggingFace Error: ${err}]` })}\n\n`);
        res.write(`data: ${JSON.stringify({ done: true, full: '' })}\n\n`);
        res.end();
        return '';
    }

    const data = await hfRes.json();
    const text = data.choices?.[0]?.message?.content || JSON.stringify(data);

    // Simulate streaming by chunking the response
    const words = text.split(' ');
    let full = '';
    for (let i = 0; i < words.length; i++) {
        const chunk = (i === 0 ? '' : ' ') + words[i];
        full += chunk;
        res.write(`data: ${JSON.stringify({ delta: chunk })}\n\n`);
        await new Promise(r => setTimeout(r, 20));
    }
    res.write(`data: ${JSON.stringify({ done: true, full })}\n\n`);
    res.end();
    return full;
}

// ── Routes ────────────────────────────────────────────────────

// GET /api/models — list available models per provider
app.get('/api/models', (req, res) => {
    res.json({
        openai: [
            { id: 'gpt-4o-mini', name: 'GPT-4o Mini' },
            { id: 'gpt-4o', name: 'GPT-4o' },
            { id: 'gpt-4-turbo', name: 'GPT-4 Turbo' },
            { id: 'gpt-3.5-turbo', name: 'GPT-3.5 Turbo' }
        ],
        huggingface: [
            { id: 'Qwen/Qwen2.5-72B-Instruct', name: 'Qwen 2.5 72B (Free)' },
            { id: 'meta-llama/Llama-3.3-70B-Instruct', name: 'Llama 3.3 70B (Free)' },
            { id: 'mistralai/Mistral-Small-24B-Instruct-2501', name: 'Mistral Small 24B (Free)' },
            { id: 'microsoft/Phi-3-mini-4k-instruct', name: 'Phi-3 Mini (Free)' }
        ]
    });
});

// POST /api/chat/stream — main streaming chat endpoint
app.post('/api/chat/stream', upload.single('file'), async (req, res) => {
    try {
        let body = req.body;
        // multer puts JSON fields as strings if multipart
        let messages = typeof body.messages === 'string' ? JSON.parse(body.messages) : body.messages;
        const model = body.model || 'Qwen/Qwen2.5-72B-Instruct';
        const provider = body.provider || 'huggingface';
        const conversationId = body.conversationId || uuidv4();

        // Handle attached file / image
        if (req.file) {
            const lastMsg = messages[messages.length - 1];
            const base64 = req.file.buffer.toString('base64');
            const mime = req.file.mimetype;
            const isImage = mime.startsWith('image/');

            if (isImage) {
                // Add image to last user message as multimodal content
                if (typeof lastMsg.content === 'string') {
                    lastMsg.content = [
                        { type: 'text', text: lastMsg.content },
                        { type: 'image_url', image_url: { url: `data:${mime};base64,${base64}` } }
                    ];
                } else {
                    lastMsg.content.push({ type: 'image_url', image_url: { url: `data:${mime};base64,${base64}` } });
                }
            } else {
                // For non-image files, extract text if possible and append
                const fileInfo = `\n\n[Attached file: ${req.file.originalname}, size: ${req.file.size} bytes, type: ${mime}]`;
                if (typeof lastMsg.content === 'string') {
                    lastMsg.content += fileInfo;
                }
            }
        }

        // ── Route to provider ────────────────────────────────────
        if (provider === 'huggingface') {
            await streamHuggingFace(model, messages, res);
            return;
        }

        // Default: OpenAI-compatible
        const openai = getOpenAIClient();
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');

        const stream = await openai.chat.completions.create({
            model,
            messages,
            stream: true
        });

        let full = '';
        for await (const chunk of stream) {
            const delta = chunk.choices[0]?.delta?.content || '';
            if (delta) {
                full += delta;
                res.write(`data: ${JSON.stringify({ delta })}\n\n`);
            }
        }
        res.write(`data: ${JSON.stringify({ done: true, full })}\n\n`);
        res.end();

    } catch (err) {
        console.error('Chat error:', err);
        if (!res.headersSent) {
            res.setHeader('Content-Type', 'text/event-stream');
        }
        res.write(`data: ${JSON.stringify({ error: err.message || 'Unknown error' })}\n\n`);
        res.end();
    }
});

// POST /api/tts — Text-to-Speech (OpenAI TTS)
app.post('/api/tts', async (req, res) => {
    try {
        const { text, voice = 'alloy' } = req.body;
        const openai = getOpenAIClient();
        const mp3 = await openai.audio.speech.create({
            model: 'tts-1',
            voice,
            input: text
        });
        const buffer = Buffer.from(await mp3.arrayBuffer());
        res.setHeader('Content-Type', 'audio/mpeg');
        res.send(buffer);
    } catch (err) {
        console.error('TTS error:', err);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/stt — Speech-to-Text (HuggingFace Whisper - Free)
app.post('/api/stt', upload.single('audio'), async (req, res) => {
    try {
        // Use HuggingFace's free Whisper model for STT
        const hfRes = await fetch('https://router.huggingface.co/hf-inference/models/openai/whisper-large-v3', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${process.env.HUGGINGFACE_API_KEY}`,
                'Content-Type': req.file.mimetype
            },
            body: req.file.buffer
        });

        if (!hfRes.ok) {
            const err = await hfRes.text();
            throw new Error(`HuggingFace STT Error: ${err}`);
        }

        const data = await hfRes.json();
        const text = data.text || '';
        res.json({ text });
    } catch (err) {
        console.error('STT error:', err);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/image-gen — Image generation (OpenAI DALL-E or HuggingFace)
app.post('/api/image-gen', async (req, res) => {
    try {
        const { prompt, provider = 'openai', size = '1024x1024' } = req.body;

        if (provider === 'huggingface') {
            // Use HuggingFace Stable Diffusion
            const hfRes = await fetch('https://router.huggingface.co/hf-inference/models/stabilityai/stable-diffusion-xl-base-1.0', {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${process.env.HUGGINGFACE_API_KEY}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ inputs: prompt })
            });
            if (!hfRes.ok) throw new Error(await hfRes.text());
            const blob = await hfRes.blob();
            const buffer = Buffer.from(await blob.arrayBuffer());
            const base64 = buffer.toString('base64');
            res.json({ url: `data:image/jpeg;base64,${base64}` });
        } else {
            // OpenAI DALL-E
            const openai = getOpenAIClient();
            const response = await openai.images.generate({
                model: 'dall-e-3',
                prompt,
                n: 1,
                size
            });
            res.json({ url: response.data[0].url });
        }
    } catch (err) {
        console.error('Image gen error:', err);
        res.status(500).json({ error: err.message });
    }
});

// ── Chat History API ──────────────────────────────────────────

// GET /api/history — list all conversations
app.get('/api/history', (req, res) => {
    const history = loadHistory();
    const list = Object.entries(history).map(([id, conv]) => ({
        id,
        title: conv.title || 'Untitled',
        updatedAt: conv.updatedAt,
        model: conv.model,
        provider: conv.provider
    }));
    list.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    res.json(list);
});

// GET /api/history/:id — get a specific conversation
app.get('/api/history/:id', (req, res) => {
    const history = loadHistory();
    const conv = history[req.params.id];
    if (!conv) return res.status(404).json({ error: 'Not found' });
    res.json(conv);
});

// POST /api/history — save/update a conversation
app.post('/api/history', (req, res) => {
    const history = loadHistory();
    const { id, title, messages, model, provider } = req.body;
    const convId = id || uuidv4();
    history[convId] = {
        id: convId,
        title: title || messages[0]?.content?.substring?.(0, 40) || 'New Chat',
        messages,
        model,
        provider,
        updatedAt: new Date().toISOString()
    };
    saveHistory(history);
    res.json({ id: convId, success: true });
});

// DELETE /api/history/:id — delete a conversation
app.delete('/api/history/:id', (req, res) => {
    const history = loadHistory();
    delete history[req.params.id];
    saveHistory(history);
    res.json({ success: true });
});

// ── Fine-tuning Stub ──────────────────────────────────────────
app.post('/api/finetune', async (req, res) => {
    // Stub — returns config structure for reference
    const { trainingFile, model = 'gpt-3.5-turbo', suffix = 'my-model' } = req.body;
    res.json({
        status: 'stub',
        message: 'Fine-tuning endpoint stub. Provide a valid JSONL training file and OpenAI API key.',
        config: { model, suffix, training_file: trainingFile, n_epochs: 3 },
        docs: 'https://platform.openai.com/docs/guides/fine-tuning'
    });
});

// ── Start ─────────────────────────────────────────────────────
app.listen(PORT, () => {
    console.log(`\n🚀 ChatGPT Clone running at http://localhost:${PORT}\n`);
    console.log(`   HuggingFace Key: ${process.env.HUGGINGFACE_API_KEY ? '✅ Set' : '❌ Missing'}`);
    console.log(`   OpenAI Key: ${process.env.OPENAI_API_KEY ? '✅ Set' : '❌ Missing'}\n`);
});
