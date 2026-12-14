
const express = require("express");
const cors = require("cors");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: "32kb" }));

app.get("/", (req, res) => {
  res.json({
    projeto: "Project Echo",
    status: "online"
  });
});

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

app.post("/chat", async (req, res) => {
  const apiKey = process.env.OPENROUTER_API_KEY;

  if (!apiKey) {
    return res.status(503).json({
      error: "Chave do OpenRouter não configurada."
    });
  }

  const incoming = req.body?.messages;
  const character = req.body?.character || {};

  if (!Array.isArray(incoming) || incoming.length === 0 || incoming.length > 12) {
    return res.status(400).json({
      error: "Envie entre 1 e 12 mensagens."
    });
  }

  const fields = ["name", "description", "personality", "background"];

  for (const field of fields) {
    if (
      character[field] !== undefined &&
      (typeof character[field] !== "string" || character[field].length > 2000)
    ) {
      return res.status(400).json({
        error: "Dados do personagem inválidos."
      });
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
      return res.status(400).json({
        error: "Mensagem inválida."
      });
    }

    messages.push({
      role: item.role,
      content: item.content.trim()
    });
  }

  if (!messages.some(m => m.role === "user")) {
    return res.status(400).json({
      error: "É necessária uma mensagem do usuário."
    });
  }

  const systemPrompt = [
    "Você é um personagem de conversa do Project Echo.",
    "Interprete o personagem usando as informações abaixo.",
    "Não invente detalhes que contradigam esse perfil.",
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
    const response = await fetch(
      "https://openrouter.ai/api/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "Authorization": "Bearer " + apiKey,
          "Content-Type": "application/json",
          "X-OpenRouter-Title": "Project Echo"
        },
        body: JSON.stringify({
          model: process.env.OPENROUTER_MODEL || "openrouter/free",
          messages: [
            { role: "system", content: systemPrompt },
            ...messages
          ],
          temperature: 0.8,
          max_tokens: 500
        }),
        signal: controller.signal
      }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok || data.error || data.choices?.[0]?.error) {
      console.error("Erro OpenRouter:", response.status, data.error);

      return res.status(response.status === 429 ? 429 : 502).json({
        error: response.status === 429
          ? "Limite do modelo atingido. Tente novamente mais tarde."
          : "O OpenRouter não conseguiu responder."
      });
    }

    const reply = data.choices?.[0]?.message?.content;

    if (typeof reply !== "string" || !reply.trim()) {
      return res.status(502).json({
        error: "A IA retornou uma resposta vazia."
      });
    }

    return res.json({
      reply: reply.trim(),
      model: data.model || "openrouter/free"
    });

  } catch (error) {
    console.error("Erro no servidor:", error.message);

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
