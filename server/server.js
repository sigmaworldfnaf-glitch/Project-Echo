const crypto = require("crypto");
const express = require("express");
const cors = require("cors");

const app = express();
const PORT = process.env.PORT || 3000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

app.use(cors({ allowedHeaders: ["Content-Type", "X-Echo-Password"] }));
app.use(express.json({ limit: "128kb" }));

// ---------- Autenticação ----------

const sha256 = s => crypto.createHash("sha256").update(String(s)).digest();

// Compara hashes de tamanho fixo, para o tempo de resposta não revelar a senha.
function requireAuth(req, res, next) {
  const secret = process.env.ECHO_ACCESS_PASSWORD;
  if (!secret) {
    return res.status(503).json({ error: "Servidor sem senha configurada." });
  }
  const given = req.get("X-Echo-Password") || "";
  if (!crypto.timingSafeEqual(sha256(given), sha256(secret))) {
    return res.status(401).json({ error: "Senha incorreta." });
  }
  next();
}

// ---------- Supabase ----------

async function supabase(path, { method = "GET", body, prefer } = {}) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) {
    throw new Error("Supabase não configurado no servidor.");
  }

  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json"
  };
  if (prefer) headers.Prefer = prefer;

  const response = await fetch(`${url}/rest/v1/${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });

  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }

  if (!response.ok) {
    // Loga só o status e o código do erro, nunca a chave.
    console.error("Erro Supabase:", response.status, data?.code || "", data?.message || "");
    const error = new Error("Falha no Supabase.");
    error.code = data?.code;
    throw error;
  }

  return data;
}

// ---------- Rotas públicas ----------

app.get("/", (req, res) => {
  res.json({ projeto: "Project Echo", status: "online" });
});

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

// ---------- Histórico (protegido) ----------

app.get("/history", requireAuth, async (req, res) => {
  const conversationId = req.query.conversationId;

  if (typeof conversationId !== "string" || !UUID_RE.test(conversationId)) {
    return res.status(400).json({ error: "ID da conversa inválido." });
  }

  try {
    const found = await supabase(`conversations?id=eq.${conversationId}&select=id`);
    if (!found || found.length === 0) {
      return res.status(404).json({ error: "Conversa não encontrada." });
    }

    // Pega as 500 mensagens mais recentes e devolve em ordem crescente.
    const rows = await supabase(
      `messages?conversation_id=eq.${conversationId}&select=role,content,created_at&order=created_at.desc&limit=500`
    );

    const messages = (rows || []).reverse().map(m => ({
      role: m.role,
      content: m.content,
      createdAt: m.created_at
    }));

    return res.json({ conversationId, messages });
  } catch (error) {
    console.error("Erro ao ler histórico:", error.message);
    return res.status(500).json({ error: "Não foi possível carregar o histórico." });
  }
});

// ---------- Chat (protegido) ----------

app.post("/chat", requireAuth, async (req, res) => {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: "Chave do OpenRouter não configurada." });
  }

  const body = req.body || {};
  const incoming = body.messages;
  const character = body.character || {};
  const conversationIdInput = body.conversationId ?? null;
  const clientMessageId = body.clientMessageId ?? null;

  // Validações feitas antes de qualquer chamada paga ou escrita no banco.
  if (!Array.isArray(incoming) || incoming.length === 0 || incoming.length > 12) {
    return res.status(400).json({ error: "Envie entre 1 e 12 mensagens." });
  }

  if (typeof character !== "object" || Array.isArray(character)) {
    return res.status(400).json({ error: "Dados do personagem inválidos." });
  }

  if (conversationIdInput !== null &&
      (typeof conversationIdInput !== "string" || !UUID_RE.test(conversationIdInput))) {
    return res.status(400).json({ error: "ID da conversa inválido." });
  }

  if (clientMessageId !== null &&
      (typeof clientMessageId !== "string" || !CLIENT_ID_RE.test(clientMessageId))) {
    return res.status(400).json({ error: "ID da mensagem inválido." });
  }

  for (const field of ["name", "description", "personality", "background", "greeting"]) {
    if (character[field] !== undefined &&
        (typeof character[field] !== "string" || character[field].length > 2000)) {
      return res.status(400).json({ error: "Dados do personagem inválidos." });
    }
  }

  const messages = [];
  for (const item of incoming) {
    if (
      !item ||
      !["user", "assistant"].includes(item.role) ||
      typeof item.content !== "string" ||
      !item.content.trim() ||
      item.content.length > 5000
    ) {
      return res.status(400).json({ error: "Mensagem inválida." });
    }
    messages.push({ role: item.role, content: item.content.trim() });
  }

  // A última mensagem precisa ser a do usuário, porque é ela que será salva.
  const latestUser = messages.at(-1);
  if (latestUser.role !== "user") {
    return res.status(400).json({ error: "A última mensagem precisa ser do usuário." });
  }

  let conversationId = conversationIdInput;
  let userAlreadySaved = false;

  // Confere a conversa e possíveis duplicatas antes de chamar a IA.
  try {
    if (conversationId) {
      const found = await supabase(`conversations?id=eq.${conversationId}&select=id`);
      if (!found || found.length === 0) {
        return res.status(404).json({ error: "Conversa não encontrada." });
      }
    }

    if (conversationId && clientMessageId) {
      const existing = await supabase(
        `messages?conversation_id=eq.${conversationId}&client_message_id=eq.${clientMessageId}&select=role,content,model`
      );
      const savedReply = (existing || []).find(m => m.role === "assistant");
      if (savedReply) {
        // Mensagem já respondida: devolve a resposta salva sem gastar outra chamada.
        return res.json({
          reply: savedReply.content,
          model: savedReply.model || "",
          conversationId,
          memorySaved: true,
          duplicate: true
        });
      }
      userAlreadySaved = (existing || []).some(m => m.role === "user");
    }
  } catch (error) {
    console.error("Erro ao verificar conversa:", error.message);
    return res.status(500).json({ error: "Não foi possível acessar o banco de dados." });
  }

  const systemPrompt = [
    "Você é um personagem de conversa do Project Echo.",
    "Interprete o personagem usando as informações abaixo.",
    "Respeite a personalidade, a descrição e a história do personagem.",
    "Não invente detalhes que contradigam esse perfil nem acontecimentos anteriores.",
    "Em roleplay, nunca controle o personagem do usuário.",
    "Não invente falas, ações, pensamentos ou sentimentos do usuário.",
    "Mantenha a continuidade da conversa.",
    character.name ? "Nome: " + character.name : "",
    character.description ? "Descrição: " + character.description : "",
    character.personality ? "Personalidade: " + character.personality : "",
    character.background ? "História: " + character.background : ""
  ].filter(Boolean).join("\n\n");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45000);

  try {
    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + apiKey,
        "Content-Type": "application/json",
        "X-OpenRouter-Title": "Project Echo"
      },
      body: JSON.stringify({
        model: process.env.OPENROUTER_MODEL || "openrouter/free",
        messages: [{ role: "system", content: systemPrompt }, ...messages],
        temperature: 0.8,
        max_tokens: 500
      }),
      signal: controller.signal
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok || data.error || data.choices?.[0]?.error) {
      console.error("Erro OpenRouter:", response.status);
      return res.status(response.status === 429 ? 429 : 502).json({
        error: response.status === 429
          ? "Limite do modelo atingido. Tente novamente mais tarde."
          : "O OpenRouter não conseguiu responder."
      });
    }

    const reply = data.choices?.[0]?.message?.content;
    if (typeof reply !== "string" || !reply.trim()) {
      return res.status(502).json({ error: "A IA retornou uma resposta vazia." });
    }

    const finalReply = reply.trim();
    const model = data.model || "openrouter/free";
    const createdHere = !conversationId;

    // Salva só depois de a IA responder. Se o banco falhar, avisa em vez de fingir.
    let memorySaved = false;
    try {
      if (!conversationId) {
        const [createdCharacter] = await supabase("characters", {
          method: "POST",
          prefer: "return=representation",
          body: {
            name: character.name || "Personagem sem nome",
            description: character.description || "",
            personality: character.personality || "",
            background: character.background || "",
            greeting: character.greeting || ""
          }
        });

        const [createdConversation] = await supabase("conversations", {
          method: "POST",
          prefer: "return=representation",
          body: {
            character_id: createdCharacter.id,
            title: character.name || "Nova conversa"
          }
        });

        conversationId = createdConversation.id;
      }

      const rows = [];
      const tag = clientMessageId ? { client_message_id: clientMessageId } : {};

      if (!userAlreadySaved) {
        rows.push({ conversation_id: conversationId, role: "user", content: latestUser.content, ...tag });
      }
      rows.push({ conversation_id: conversationId, role: "assistant", content: finalReply, model, ...tag });

      await supabase("messages", { method: "POST", body: rows });
      memorySaved = true;
    } catch (dbError) {
      console.error("Falha ao salvar mensagens:", dbError.message);
    }

    if (memorySaved) {
      try {
        await supabase(`conversations?id=eq.${conversationId}`, {
          method: "PATCH",
          body: { updated_at: new Date().toISOString() }
        });
      } catch (dbError) {
        console.error("Falha ao atualizar a conversa:", dbError.message);
      }
    }

    // Se a conversa foi criada aqui e nada foi salvo, não devolve um ID vazio.
    const returnedId = memorySaved || !createdHere ? conversationId : null;

    return res.json({
      reply: finalReply,
      model,
      conversationId: returnedId,
      memorySaved,
      ...(memorySaved ? {} : { warning: "A resposta não foi salva na nuvem." })
    });

  } catch (error) {
    console.error("Erro no servidor:", error.name === "AbortError" ? "timeout" : error.message);
    return res.status(error.name === "AbortError" ? 504 : 500).json({
      error: error.name === "AbortError"
        ? "A IA demorou demais para responder."
        : "Erro interno no servidor."
    });
  } finally {
    clearTimeout(timeout);
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Project Echo rodando na porta ${PORT}`);
});
    
