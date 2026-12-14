
const express = require("express");
const cors = require("cors");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: "32kb" }));

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY;

async function supabaseRequest(path, options = {}) {
  if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) {
    throw new Error("Supabase não configurado no servidor.");
  }

  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      "apikey": SUPABASE_SECRET_KEY,
      "Authorization": `Bearer ${SUPABASE_SECRET_KEY}`,
      "Content-Type": "application/json",
      "Prefer": "return=representation",
      ...options.headers
    }
  });

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    console.error("Erro Supabase:", response.status, data);
    throw new Error("Falha ao salvar dados no Supabase.");
  }

  return data;
}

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
  let conversationId = req.body?.conversationId || null;
  let characterId = null;

  if (!Array.isArray(incoming) || incoming.length === 0 || incoming.length > 12) {
    return res.status(400).json({
      error: "Envie entre 1 e 12 mensagens."
    });
  }

  const fields = [
    "name",
    "description",
    "personality",
    "background",
    "greeting"
  ];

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

  const latestUserMessage = [...messages]
    .reverse()
    .find(message => message.role === "user");

  if (!latestUserMessage) {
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

    const finalReply = reply.trim();
    const model = data.model || "openrouter/free";

    // Salva a conversa e as mensagens no Supabase.
    let memorySaved = false;

    try {
      if (conversationId) {
        if (
          typeof conversationId !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(conversationId)
        ) {
          return res.status(400).json({
            error: "ID da conversa inválido."
          });
        }

        const conversations = await supabaseRequest(
          `conversations?id=eq.${conversationId}&select=id,character_id`
        );

        if (!conversations || conversations.length === 0) {
          return res.status(404).json({
            error: "Conversa não encontrada."
          });
        }

        characterId = conversations[0].character_id;

      } else {
        const createdCharacters = await supabaseRequest(
          "characters",
          {
            method: "POST",
            body: JSON.stringify({
              name: character.name || "Personagem sem nome",
              description: character.description || "",
              personality: character.personality || "",
              background: character.background || "",
              greeting: character.greeting || ""
            })
          }
        );

        characterId = createdCharacters[0].id;

        const createdConversations = await supabaseRequest(
          "conversations",
          {
            method: "POST",
            body: JSON.stringify({
              character_id: characterId,
              title: character.name || "Nova conversa"
            })
          }
        );

        conversationId = createdConversations[0].id;
      }

      await supabaseRequest("messages", {
        method: "POST",
        body: JSON.stringify([
          {
            conversation_id: conversationId,
            role: "user",
            content: latestUserMessage.content
          },
          {
            conversation_id: conversationId,
            role: "assistant",
            content: finalReply,
            model
          }
        ])
      });

      await supabaseRequest(
        `conversations?id=eq.${conversationId}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            updated_at: new Date().toISOString()
          })
        }
      );

      memorySaved = true;

    } catch (dbError) {
      console.error("Falha ao salvar conversa:", dbError.message);
    }

    return res.json({
      reply: finalReply,
      model,
      conversationId,
      memorySaved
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
      
