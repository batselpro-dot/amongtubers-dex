const http = require('http');
const fs = require('fs');
const path = require('path');
const {
  Client,
  GatewayIntentBits,
  SlashCommandBuilder,
  REST,
  Routes,
  EmbedBuilder,
  MessageFlags,
} = require('discord.js');
const {
  connectDB,
  getOrCreatePlayer,
  addFrijoles,
  addCharacterToCollection,
} = require('./db');

const PORT = process.env.PORT || 3000;
const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;

const dataPath = path.join(__dirname, 'data.json');
let catalog = [];

function loadCatalog() {
  if (!fs.existsSync(dataPath)) {
    console.warn('[CATALOG] No se encontró data.json en la raíz.');
    return [];
  }
  try {
    const raw = fs.readFileSync(dataPath, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : Object.values(parsed || {});
  } catch (err) {
    console.error('[CATALOG] Error al leer data.json:', err.message);
    return [];
  }
}

catalog = loadCatalog();

http
  .createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('OK');
  })
  .listen(PORT, () => {
    console.log(`[HTTP] Escuchando en puerto ${PORT}`);
  });

const client = new Client({
  intents: [GatewayIntentBits.Guilds],
});

client.on('error', (err) => {
  console.error('[DISCORD ERROR]', err.message);
});

process.on('unhandledRejection', (err) => {
  console.error('[UNHANDLED REJECTION]', err);
});

process.on('uncaughtException', (err) => {
  console.error('[UNCAUGHT EXCEPTION]', err);
});

async function safeDefer(interaction, ephemeral = false) {
  try {
    if (interaction.deferred || interaction.replied) return;
    await interaction.deferReply(ephemeral ? { flags: MessageFlags.Ephemeral } : {});
  } catch (err) {
    if (err?.code === 10062 || err?.code === 40060) return;
    throw err;
  }
}

async function safeReply(interaction, payload) {
  try {
    if (interaction.deferred || interaction.replied) {
      return await interaction.editReply(payload);
    }
    return await interaction.reply(payload);
  } catch (err) {
    if (err?.code === 10062 || err?.code === 40060) return;
    throw err;
  }
}

const commands = [
  new SlashCommandBuilder()
    .setName('dex')
    .setDescription('Muestra tu colección de AmongTubers Dex y tus Frijoles.'),
  new SlashCommandBuilder()
    .setName('frijoles')
    .setDescription('Reclama o consulta tus Frijoles.'),
  new SlashCommandBuilder()
    .setName('reclamar')
    .setDescription('Agrega un personaje por su ID (ejemplo: 3f, 1s) a tu colección.')
    .addStringOption((opt) =>
      opt
        .setName('id')
        .setDescription('ID del personaje en data.json')
        .setRequired(true)
    ),
].map((cmd) => cmd.toJSON());

async function registerSlashCommands() {
  if (!TOKEN || !CLIENT_ID) {
    console.warn('[SLASH] Falta DISCORD_TOKEN o CLIENT_ID; se omite registro REST.');
    return;
  }
  const rest = new REST({ version: '10' }).setToken(TOKEN);
  await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });
  console.log('[SLASH] Comandos globales registrados.');
}

function findCharacterById(id) {
  const clean = String(id || '').trim().toLowerCase();
  return catalog.find((item) => String(item?.id || '').toLowerCase() === clean) || null;
}

function resolveSpriteFile(character) {
  const candidates = [
    character?.sprite,
    character?.image,
    character?.id ? `${character.id}.png` : null,
  ].filter(Boolean);

  for (const name of candidates) {
    const fullPath = path.join(__dirname, path.basename(name));
    if (fs.existsSync(fullPath)) return fullPath;
  }
  return null;
}

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  try {
    if (interaction.commandName === 'dex') {
      await safeDefer(interaction, false);
      const player = await getOrCreatePlayer(interaction.user.id);
      const list =
        player.coleccion.length > 0
          ? player.coleccion.map((id) => `\`${id}\``).join(', ')
          : 'Sin personajes aún.';

      const embed = new EmbedBuilder()
        .setTitle(`AmongTubers Dex — ${interaction.user.username}`)
        .setColor(0x00a8ff)
        .addFields(
          { name: 'Frijoles', value: `${player.frijoles} 🫘`, inline: true },
          { name: 'Total', value: `${player.coleccion.length}/${catalog.length || 25}`, inline: true },
          { name: 'Colección', value: list }
        );

      await safeReply(interaction, { embeds: [embed] });
      return;
    }

    if (interaction.commandName === 'frijoles') {
      await safeDefer(interaction, false);
      const reward = 25;
      const player = await addFrijoles(interaction.user.id, reward);
      await safeReply(
        interaction,
        `Recibiste **+${reward} Frijoles 🫘**. Saldo actual: **${player.frijoles} 🫘**.`
      );
      return;
    }

    if (interaction.commandName === 'reclamar') {
      await safeDefer(interaction, false);
      const rawId = interaction.options.getString('id', true);
      const character = findCharacterById(rawId);

      if (!character) {
        await safeReply(interaction, {
          content: `No encontré el ID \`${rawId}\` en \`data.json\`.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const player = await addCharacterToCollection(interaction.user.id, String(character.id));
      const spritePath = resolveSpriteFile(character);
      const embed = new EmbedBuilder()
        .setTitle(`${character.name || character.id} (\`${character.id}\`)`)
        .setDescription(`Agregado a la colección de **${interaction.user.username}**.`)
        .setColor(0xff9f1a);

      const payload = { embeds: [embed] };
      if (spritePath) {
        const fileName = path.basename(spritePath);
        embed.setImage(`attachment://${fileName}`);
        payload.files = [{ attachment: spritePath, name: fileName }];
      }

      await safeReply(interaction, payload);
    }
  } catch (err) {
    console.error('[INTERACTION ERROR]', err);
    await safeReply(interaction, {
      content: 'Ocurrió un error al procesar el comando.',
      flags: MessageFlags.Ephemeral,
    });
  }
});

async function startBot() {
  if (!TOKEN) {
    throw new Error('Falta DISCORD_TOKEN en variables de entorno.');
  }
  await connectDB();
  await registerSlashCommands();

  client.once('clientReady', () => {
    console.log(`[BOT] Conectado como ${client.user.tag}`);
  });

  await client.login(TOKEN);
}

startBot().catch((err) => {
  console.error('[STARTUP ERROR]', err.message);
  process.exit(1);
});
