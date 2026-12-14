
const KEY = 'carmim';
const API = 'https://project-echo-xp36.onrender.com';

const defaults = {
  bots: [],
  chats: {},
  cloudChats: {},
  pending: {},
  prefs: { amoled: false, big: false, save: true, preview: true }
};

let db = structuredClone(defaults);

try {
  const stored = JSON.parse(localStorage.getItem(KEY) || '{}');
  db = {
    ...defaults,
    ...stored,
    chats: stored.chats || {},
    cloudChats: stored.cloudChats || {},
    pending: stored.pending || {},
    prefs: { ...defaults.prefs, ...(stored.prefs || {}) }
  };
} catch {}

const $ = s => document.querySelector(s);
const view = $('#view'), nav = $('#nav');

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const bot = id => db.bots.find(b => b.id === id);

const avatar = b => b.avatar
  ? `<span class="avatar" style="background-image:url('${esc(b.avatar)}')"></span>`
  : `<span class="avatar">${esc((b.name || '?')[0].toUpperCase())}</span>`;

function save() {
  try {
    const data = db.prefs.save
      ? db
      : { ...db, chats: {} };

    localStorage.setItem(KEY, JSON.stringify(data));
    return true;
  } catch {
    toast('Sem espaço para salvar. Remova alguma foto e tente de novo.');
    return false;
  }
}

let toastTimer;

function toast(t) {
  $('#toast').textContent = t;
  $('#toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('show'), 3000);
}

function applyPrefs() {
  const r = document.documentElement;
  r.dataset.amoled = db.prefs.amoled;
  r.style.setProperty('--size', db.prefs.big ? '18px' : '16px');
}

const go = hash => location.hash = hash;
const page = (title, body) =>
  `<header class="top"><h1>${title}</h1></header><div class="scroll">${body}</div>`;

const empty = (title, text, btn = true) =>
  `<div class="empty"><b>${title}</b>${text}${btn ? '<br><button class="btn" data-go="editor">Criar personagem</button>' : ''}</div>`;

// ---------- AUTENTICAÇÃO ----------

function getPassword() {
  return sessionStorage.getItem('echo_password') || '';
}

function askPassword() {
  const password = prompt('Digite a senha de acesso do Project Echo:');

  if (!password) {
    throw new Error('É necessária a senha para conectar ao Echo.');
  }

  sessionStorage.setItem('echo_password', password);
  return password;
}

async function echoFetch(path, options = {}, retry = true) {
  let password = getPassword();

  if (!password) password = askPassword();

  const headers = {
    ...(options.headers || {}),
    'X-Echo-Password': password
  };

  const response = await fetch(API + path, {
    ...options,
    headers
  });

  if (response.status === 401 && retry) {
    sessionStorage.removeItem('echo_password');
    toast('Senha inválida. Tente novamente.');
    askPassword();
    return echoFetch(path, options, false);
  }

  return response;
}

function newClientMessageId() {
  if (crypto.randomUUID) {
    return crypto.randomUUID();
  }

  return 'echo_' + Date.now() + '_' +
    Math.random().toString(36).slice(2, 12);
}

// ---------- RECORTE DE IMAGEM ----------

function cropPhoto(file, width, height, title, done) {
  const url = URL.createObjectURL(file);
  const img = new Image();

  img.onerror = () => {
    URL.revokeObjectURL(url);
    toast('Imagem inválida');
  };

  img.onload = () => {
    view.insertAdjacentHTML('beforeend', `<dialog class="crop" aria-label="${title}">
      <h2>${title}</h2>
      <p>Arraste a foto e ajuste o zoom</p>
      <canvas width="${width}" height="${height}" tabindex="0" aria-label="Área do recorte, use as setas para mover"></canvas>
      <label>Zoom<input type="range" min="1" max="4" step="0.01" value="1"></label>
      <div>
        <button type="button" class="btn alt" value="no">Cancelar</button>
        <button type="button" class="btn" value="ok">Usar foto</button>
      </div>
    </dialog>`);

    const box = view.querySelector('dialog.crop');
    const c = box.querySelector('canvas');
    const zoom = box.querySelector('input');
    const ctx = c.getContext('2d');

    const base = Math.max(width / img.width, height / img.height);

    let x = img.width / 2;
    let y = img.height / 2;

    const clamp = (v, half, max) =>
      Math.min(Math.max(v, half), max - half);

    const draw = () => {
      const k = base * zoom.value;

      x = clamp(x, width / 2 / k, img.width);
      y = clamp(y, height / 2 / k, img.height);

      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, width, height);

      ctx.drawImage(
        img,
        width / 2 - x * k,
        height / 2 - y * k,
        img.width * k,
        img.height * k
      );
    };

    const move = (dx, dy) => {
      const k = base * zoom.value * c.getBoundingClientRect().width / width;
      x -= dx / k;
      y -= dy / k;
      draw();
    };

    const fingers = new Map();

    const spread = () => {
      const [a, b] = [...fingers.values()];
      return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    };

    c.onpointerdown = e => {
      c.setPointerCapture(e.pointerId);
      fingers.set(e.pointerId, e);
    };

    c.onpointermove = e => {
      const old = fingers.get(e.pointerId);
      if (!old) return;

      const before = fingers.size === 2 ? spread() : 0;
      fingers.set(e.pointerId, e);

      if (before) {
        zoom.value = zoom.value * spread() / before;
        draw();
      } else if (fingers.size === 1) {
        move(e.clientX - old.clientX, e.clientY - old.clientY);
      }
    };

    c.onpointerup = c.onpointercancel = e => fingers.delete(e.pointerId);

    c.onkeydown = e => {
      const d = {
        ArrowLeft: [10, 0],
        ArrowRight: [-10, 0],
        ArrowUp: [0, 10],
        ArrowDown: [0, -10]
      }[e.key];

      if (d) {
        e.preventDefault();
        move(...d);
      }
    };

    zoom.oninput = draw;

    box.onclose = () => {
      URL.revokeObjectURL(url);
      box.remove();
    };

    box.onclick = e => {
      if (e.target.tagName !== 'BUTTON') return;

      if (e.target.value === 'ok') {
        done(c.toDataURL('image/jpeg', .8));
      }

      box.close();
    };

    draw();
    box.showModal();
  };

  img.src = url;
}

// ---------- TELAS ----------

const screens = {
  home() {
    view.innerHTML = `<header class="top">
      <label class="search">
        <svg viewBox="0 0 24 24">
          <circle cx="11" cy="11" r="7"/>
          <path d="M16 16l5 5"/>
        </svg>
        <input id="q" type="search" placeholder="Buscar personagens" aria-label="Buscar personagens">
      </label>
    </header>
    <div class="scroll" id="list"></div>`;

    const list = () => {
      const q = $('#q').value.trim().toLowerCase();

      const found = db.bots.filter(b =>
        `${b.name} ${b.description}`.toLowerCase().includes(q)
      );

      $('#list').innerHTML = found.length
        ? `<div class="grid">${found.map(b =>
            `<button class="card" data-go="chat/${b.id}">
              ${avatar(b)}
              <span><b>${esc(b.name)}</b><small>${esc(b.description)}</small></span>
            </button>`
          ).join('')}</div>`
        : db.bots.length
          ? empty('Nada encontrado', 'Tente outro nome.', false)
          : empty('Nenhum personagem ainda', 'Crie o primeiro para começar a conversar.');
    };

    $('#q').oninput = list;
    list();
  },

  history() {
    const items = db.bots.filter(b =>
      db.chats[b.id]?.length || db.cloudChats[b.id]
    ).sort((a, b) => {
      const aa = db.chats[a.id]?.at(-1)?.at || 0;
      const bb = db.chats[b.id]?.at(-1)?.at || 0;
      return bb - aa;
    });

    view.innerHTML = page('Conversas',
      items.map(b =>
        `<button class="row" data-go="chat/${b.id}">
          ${avatar(b)}
          <span>
            <b>${esc(b.name)}</b>
            <small>${db.prefs.preview
              ? esc(db.chats[b.id]?.at(-1)?.text || 'Conversa salva na nuvem')
              : 'Prévia oculta'}</small>
          </span>
        </button>`
      ).join('') ||
      empty('Sem conversas', 'Elas aparecem aqui depois que você abrir um personagem.', false)
    );
  },

  editor(id) {
    const b = bot(id) || {};

    let picture = b.avatar || '';
    let wallpaper = b.bg || '';

    const area = (name, label, hint, rows = 3) =>
      `<label class="field">${label}
        <textarea name="${name}" rows="${rows}" maxlength="2000" placeholder="${hint}">${esc(b[name])}</textarea>
      </label>`;

    view.innerHTML = page(b.id ? 'Editar personagem' : 'Novo personagem', `<form id="form">
      <label class="pick">
        <span id="pic">${avatar(b)}</span>
        Escolher avatar
        <input type="file" accept="image/*" id="file">
      </label>

      <div class="wall">
        <label class="btn alt">
          <span>Escolher fundo da conversa</span>
          <input type="file" accept="image/*" id="bgfile">
        </label>
        <div id="bgpic"></div>
        <button type="button" id="nobg">Remover fundo</button>
      </div>

      <label class="field">Nome
        <input name="name" required maxlength="40" value="${esc(b.name)}">
      </label>

      ${area('description', 'Descrição', 'Quem é, em poucas palavras', 2)}
      ${area('personality', 'Personalidade', 'Calmo, sarcástico, protetor…')}
      ${area('background', 'Background', 'História, mundo e relações', 4)}
      ${area('greeting', 'Saudação inicial', 'A primeira mensagem da conversa')}

      <button class="btn full">${b.id ? 'Salvar alterações' : 'Criar personagem'}</button>

      ${b.id ? '<button type="button" class="btn alt full" id="del">Excluir personagem</button>' : ''}
    </form>`);

    const showWall = () => {
      $('#bgpic').style.backgroundImage = wallpaper ? `url('${wallpaper}')` : '';
      $('#bgpic').hidden = $('#nobg').hidden = !wallpaper;
    };

    const pick = (input, width, height, title, done) => {
      $(input).onchange = e => {
        const file = e.target.files[0];
        e.target.value = '';
        if (file) cropPhoto(file, width, height, title, done);
      };
    };

    pick('#file', 320, 320, 'Foto do ícone', data => {
      picture = data;
      $('#pic').innerHTML = avatar({ avatar: picture });
    });

    const ratio = Math.min(
      Math.max((innerHeight - 140) / Math.min(innerWidth, 720), .7),
      2.2
    );

    pick('#bgfile', 720, Math.round(720 * ratio), 'Fundo da conversa', data => {
      wallpaper = data;
      showWall();
    });

    $('#nobg').onclick = () => {
      wallpaper = '';
      showWall();
    };

    showWall();

    $('#form').onsubmit = e => {
      e.preventDefault();

      const data = Object.fromEntries(
        [...new FormData(e.target)].map(([k, v]) => [k, v.trim()])
      );

      if (!data.name) return toast('Dê um nome ao personagem');

      const saved = {
        ...data,
        id: b.id || Date.now().toString(36),
        avatar: picture,
        bg: wallpaper
      };

      if (b.id) Object.assign(b, saved);
      else db.bots.unshift(saved);

      if (save()) toast(b.id ? 'Alterações salvas' : 'Personagem criado');

      go(b.id ? `chat/${b.id}` : 'home');
    };

    if (b.id) {
      $('#del').onclick = () => {
        if (!confirm(`Excluir ${b.name} e a conversa?`)) return;

        db.bots = db.bots.filter(x => x.id !== b.id);
        delete db.chats[b.id];
        delete db.cloudChats[b.id];
        delete db.pending[b.id];

        save();
        go('home');
      };
    }
  },

  chat(id) {
    const b = bot(id);
    if (!b) return go('home');

    let msgs = db.chats[id] ||= [];
    let loadingHistory = false;

    if (!msgs.length && b.greeting) {
      msgs.push({ me: false, text: b.greeting, at: Date.now() });
      save();
    }

    view.innerHTML = `<header class="top">
      <button class="icon" data-go="home" aria-label="Voltar">
        <svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>
      </button>
      ${avatar(b)}
      <h1>${esc(b.name)}</h1>
      <button class="icon" id="reset" aria-label="Reiniciar conversa">
        <svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 108-8H5m3-3L5 4l3 3"/></svg>
      </button>
      <button class="icon" data-go="editor/${b.id}" aria-label="Editar personagem">
        <svg viewBox="0 0 24 24"><path d="M4 20l1-5L16 4l4 4L9 19z"/></svg>
      </button>
    </header>

    <div class="scroll" id="log" aria-live="polite"></div>

    <form class="composer" id="send">
      <textarea id="text" placeholder="Enviar mensagem…" aria-label="Mensagem" maxlength="4000"></textarea>
      <button aria-label="Enviar">
        <svg viewBox="0 0 24 24"><path d="M4 12l16-8-6 16-3-6z"/></svg>
      </button>
    </form>`;

    if (b.bg) {
      $('#log').classList.add('wallpaper');
      $('#log').style.backgroundImage = `linear-gradient(#0006, #0006), url('${b.bg}')`;
    }

    const draw = typing => {
      const log = $('#log');

      log.innerHTML = [
        ...msgs,
        ...(typing ? [{ text: 'digitando…' }] : [])
      ].map(m =>
        `<div class="msg ${m.me ? 'me' : ''}">
          ${m.me ? '' : avatar(b)}
          <p>${esc(m.text)}</p>
        </div>`
      ).join('');

      log.scrollTop = log.scrollHeight;
    };

    draw();

    // Recupera o histórico em nuvem quando existe uma conversa vinculada.
    const loadHistory = async () => {
      const cloudId = db.cloudChats[id];
      if (!cloudId) return;

      loadingHistory = true;
      $('#send button').disabled = true;

      try {
        const response = await echoFetch(
          `/history?conversationId=${encodeURIComponent(cloudId)}`
        );

        const data = await response.json();

        if (!response.ok) {
          throw new Error(data.error || 'Não foi possível carregar o histórico.');
        }

        if (db.chats[id] !== msgs || location.hash !== `#chat/${id}`) return;

        if (Array.isArray(data.messages) && data.messages.length) {
          const cloudMessages = data.messages.map(m => ({
            me: m.role === 'user',
            text: m.content,
            at: Date.parse(m.createdAt) || Date.now()
          }));

          msgs.splice(0, msgs.length, ...cloudMessages);
          save();
          draw();
        }
      } catch (error) {
        toast(error.message || 'Erro ao recuperar histórico.');
      } finally {
        loadingHistory = false;

        if (location.hash === `#chat/${id}`) {
          $('#send button').disabled = false;
        }
      }
    };

    $('#reset').onclick = () => {
      if (!confirm('Iniciar uma nova conversa? A conversa antiga continuará salva na nuvem.')) return;

      db.chats[id] = [];
      delete db.cloudChats[id];
      delete db.pending[id];

      save();
      render();
    };

    $('#send').onsubmit = async e => {
      e.preventDefault();

      const input = $('#text');
      const button = $('#send button');
      const message = input.value.trim();

      if (!message || button.disabled || loadingHistory) return;

      // Se a mesma mensagem for reenviada, reutiliza seu identificador.
      let pending = db.pending[id];

      if (!pending || pending.text !== message) {
        pending = {
          text: message,
          clientMessageId: newClientMessageId()
        };

        db.pending[id] = pending;
      }

      const clientMessageId = pending.clientMessageId;

      msgs.push({ me: true, text: message, at: Date.now() });

      input.value = '';
      button.disabled = true;

      save();
      draw(true);

      try {
        const history = msgs.slice(-12).map(m => ({
          role: m.me ? 'user' : 'assistant',
          content: m.text
        }));

        const response = await echoFetch('/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            character: {
              name: b.name || '',
              description: b.description || '',
              personality: b.personality || '',
              background: b.background || '',
              greeting: b.greeting || ''
            },
            messages: history,
            conversationId: db.cloudChats[id] || null,
            clientMessageId
          })
        });

        const data = await response.json();

        if (!response.ok) {
          throw new Error(data.error || 'Erro ao conversar com a IA.');
        }

        if (typeof data.reply !== 'string' || !data.reply.trim()) {
          throw new Error('A IA retornou uma resposta vazia.');
        }

        if (db.chats[id] !== msgs) return;

        if (data.conversationId) {
          db.cloudChats[id] = data.conversationId;
        }

        msgs.push({
          me: false,
          text: data.reply.trim(),
          at: Date.now()
        });

        if (data.memorySaved) {
          delete db.pending[id];
          toast(data.duplicate
            ? 'Resposta recuperada da conversa salva.'
            : 'Resposta recebida e salva na nuvem.');
        } else {
          toast(data.warning || 'Resposta recebida, mas não foi salva na nuvem.');
        }

        save();

      } catch (error) {
        toast(error.message || 'Não foi possível conectar à IA.');

      } finally {
        button.disabled = false;

        if (db.chats[id] === msgs && location.hash === `#chat/${id}`) {
          draw();
        }
      }
    };

    loadHistory();
  },

  settings() {
    const toggle = (key, title, text) =>
      `<label class="row">
        <span>${title}<small>${text}</small></span>
        <input type="checkbox" data-pref="${key}" ${db.prefs[key] ? 'checked' : ''}>
      </label>`;

    view.innerHTML = page('Perfil e ajustes', `<h2>Aparência</h2>
      ${toggle('amoled', 'Preto puro', 'Ideal para telas AMOLED')}
      ${toggle('big', 'Texto maior', 'Facilita a leitura')}
      <h2>Privacidade</h2>
      ${toggle('save', 'Salvar histórico', 'Desligado, as conversas locais somem ao fechar')}
      ${toggle('preview', 'Mostrar prévias', 'Última mensagem na lista de conversas')}
      <button class="btn alt full" id="wipe">Apagar conversas locais</button>
      <button class="btn alt full" id="logout">Desconectar do servidor</button>`);

    view.querySelectorAll('[data-pref]').forEach(i => {
      i.onchange = () => {
        db.prefs[i.dataset.pref] = i.checked;
        applyPrefs();
        save();
      };
    });

    $('#wipe').onclick = () => {
      if (confirm('Apagar as conversas locais? As conversas em nuvem não serão apagadas.')) {
        db.chats = {};
        save();
        toast('Conversas locais apagadas');
      }
    };

    $('#logout').onclick = () => {
      sessionStorage.removeItem('echo_password');
      toast('Senha removida desta sessão.');
    };
  }
};

// ---------- NAVEGAÇÃO ----------

function render() {
  const [name, id] = location.hash.slice(1).split('/');
  const screen = screens[name] ? name : 'home';

  nav.hidden = screen === 'chat';
  nav.style.display = nav.hidden ? 'none' : '';

  nav.querySelectorAll('button').forEach(x =>
    x.classList.toggle('on', x.dataset.go === screen)
  );

  screens[screen](id);
}

document.addEventListener('click', e => {
  const el = e.target.closest('[data-go]');
  if (el) go(el.dataset.go);
});

addEventListener('hashchange', render);

applyPrefs();
render();
             
