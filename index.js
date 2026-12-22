const http = require('http');
const fs = require('fs');
const path = require('path');
const {
  Client,
  GatewayIntentBits,
  EmbedBuilder,
  AttachmentBuilder,
  SlashCommandBuilder,
  REST,
  Routes,
  MessageFlags
} = require('discord.js');

// --- Servidor HTTP ligero para Render y UptimeRobot ---
const PORT = process.env.PORT || 3000;
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('AmongTubers Dex OK');
});

server.listen(PORT, () => {
  console.log(`[HTTP] Escuchando en puerto ${PORT}`);
});

// --- Estabilidad global ---
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err);
});

// --- Cliente Discord ---
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

client.on('error', (err) => {
  console.error('[Client Error]', err);
});

// --- Helper seguro para interacciones ---
async function safeRespond(interaction, method, payload) {
  try {
    if (method === 'reply') return await interaction.reply(payload);
    if (method === 'deferReply') return await interaction.deferReply(payload);
    if (method === 'editReply') return await interaction.editReply(payload);
    if (method === 'update') return await interaction.update(payload);
  } catch (err) {
    if (err.code === 10062 || err.code === 40060) return null;
    console.error(`[safeRespond:${method}]`, err);
    return null;
  }
}

// --- Normalizacion flexible: ignora ., ,, espacios, guiones, mayusculas y tildes ---
function normalizeName(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[.,_\-\s]+/g, '')
    .trim();
}

// --- Carga de data/tubers.json ---
function loadTubers() {
  const jsonPath = path.join(__dirname, 'data', 'tubers.json');
  if (!fs.existsSync(jsonPath)) return [];
  try {
    const raw = fs.readFileSync(jsonPath, 'utf8');
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data : [];
  } catch (err) {
    console.error('[DATA] Error leyendo data/tubers.json:', err);
    return [];
  }
}

// --- Busqueda tolerante por nombre, alias o id ---
function findTuber(tubers, query) {
  const cleanQuery = normalizeName(query);
  if (!cleanQuery) return null;

  if (/^\d+$/.test(cleanQuery)) {
    const byId = tubers.find((t) => String(t.id) === cleanQuery);
    if (byId) return byId;
  }

  const exact = tubers.find((t) => {
    const pool = [t.nombre, ...(t.alias || [])];
    return pool.some((entry) => normalizeName(entry) === cleanQuery);
  });
  if (exact) return exact;

  return (
    tubers.find((t) => {
      const pool = [t.nombre, ...(t.alias || [])];
      return pool.some((entry) => normalizeName(entry).includes(cleanQuery));
    }) || null
  );
}

// --- Comandos Slash ---
const commands = [
  new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Comprueba latencia de AmongTubers Dex'),
  new SlashCommandBuilder()
    .setName('embedprueba')
    .setDescription('Envia un embed de prueba'),
  new SlashCommandBuilder()
    .setName('dex')
    .setDescription('Consulta un Among Tuber de la v1.00')
    .addStringOption((opt) =>
      opt
        .setName('nombre')
        .setDescription('Nombre, alias o ID (ej: El.VegEtal, Ma,r pSus)')
        .setRequired(true)
    )
].map((cmd) => cmd.toJSON());

async function registerCommands() {
  const token = process.env.DISCORD_TOKEN;
  const clientId = process.env.CLIENT_ID;
  if (!token || !clientId) {
    console.warn('[REST] Faltan DISCORD_TOKEN o CLIENT_ID.');
    return;
  }

  const rest = new REST({ version: '10' }).setToken(token);
  try {
    await rest.put(Routes.applicationCommands(clientId), { body: commands });
    console.log('[REST] Comandos registrados.');
  } catch (err) {
    console.error('[REST] Error al registrar comandos:', err);
  }
}

client.once('ready', async () => {
  const tubers = loadTubers();
  console.log(`[BOT] Conectado como ${client.user.tag} | v1.00 cargados: ${tubers.length}`);
  await registerCommands();
});

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  if (interaction.commandName === 'ping') {
    await safeRespond(interaction, 'reply', {
      content: `Pong: ${client.ws.ping}ms`,
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  if (interaction.commandName === 'embedprueba') {
    const embed = new EmbedBuilder()
      .setColor(0xe74c3c)
      .setTitle('AmongTubers Dex - Embed de prueba')
      .setDescription('Si ves esto, los embeds funcionan.')
      .setTimestamp();

    await safeRespond(interaction, 'reply', { embeds: [embed] });
    return;
  }

  if (interaction.commandName === 'dex') {
    const rawQuery = interaction.options.getString('nombre', true).trim();
    const tubers = loadTubers();

    if (tubers.length === 0) {
      await safeRespond(interaction, 'reply', {
        content: 'Aun no hay data/tubers.json en el repo.',
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    const found = findTuber(tubers, rawQuery);

    if (!found) {
      await safeRespond(interaction, 'reply', {
        content: `No encontre "${rawQuery}" en la v1.00.`,
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    const embed = new EmbedBuilder()
      .setColor(0x3498db)
      .setTitle(`#${found.id} ${found.nombre}`)
      .addFields(
        { name: 'Rareza', value: found.rareza || 'Comun', inline: true },
        { name: 'ATK', value: String(found.atkBase ?? 10), inline: true },
        { name: 'HP', value: String(found.hpBase ?? 100), inline: true }
      )
      .setFooter({ text: 'AmongTubers Dex v1.00' });

    const files = [];
    if (found.sprite) {
      const spritePath = path.join(__dirname, 'assets', found.sprite);
      if (fs.existsSync(spritePath)) {
        files.push(new AttachmentBuilder(spritePath, { name: found.sprite }));
        embed.setImage(`attachment://${found.sprite}`);
      }
    }

    await safeRespond(interaction, 'reply', { embeds: [embed], files });
  }
});

const TOKEN = process.env.DISCORD_TOKEN;
if (!TOKEN) {
  console.error('[FATAL] Falta DISCORD_TOKEN.');
} else {
  client.login(TOKEN).catch((err) => console.error('[FATAL] Login:', err));
}
