const fs = require('fs');
const path = require('path');
const http = require('http');
const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  AttachmentBuilder,
  MessageFlags
} = require('discord.js');

const {
  connectDB,
  GuildConfig,
  getOrCreateGuildConfig,
  getOrCreateUser
} = require('./db');

const COLORS = {
  GRAY: 0x95a5a6,
  GREEN: 0x57f287,
  RED: 0xed4245,
  GOLD: 0xf1c40f,
  BLUE: 0x3498db,
  WHITE: 0xffffff
};

const BATSMANO_EMOJI = '<:Batsmano:1585144826402185226>';
const OWNER_USERNAME = 'batsmano';
const IDK_KEY = 'Z#xB$A/#eHu';
const SPAWN_TIMEOUT_MS = 2 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 6;
const DEFAULT_COMMENT_SPAWN_CHANCE = 0.005;
const DEFAULT_MIN_SPAWN_MINUTES = 7;
const DEFAULT_MAX_SPAWN_MINUTES = 180;
const DEX_PAGE_SIZE = 15;
const MAX_MASS_PER_SEC = 5;
const MAX_MASS_DURATION_SEC = 120;
const MAX_MASS_TOTAL_SPAWNS = 60;

const DEX_LANGUAGES = [
  { code: 'E', label: '[🇪🇸] Hablantes del Español' },
  { code: 'P', label: '[🇵🇹] Falantes de português' }
];

const dexSessions = new Map();
const contactReports = new Map();
const guildSpawnSettings = new Map();
const activeMassSpawns = new Map();

function normalizeName(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function inferLanguageCode(raw, idStr) {
  const explicit = String(raw?.language || raw?.idioma || '').trim().toUpperCase();
  if (['E', 'P', 'I', 'O'].includes(explicit)) return explicit;
  const match = String(idStr || '').trim().match(/^([EPIO])-/i);
  if (match) return match[1].toUpperCase();
  return 'E';
}

function generateFormattedId(langCode, usedIds = new Set()) {
  const prefix = ['E', 'P', 'I', 'O'].includes(String(langCode).toUpperCase())
    ? String(langCode).toUpperCase()
    : 'E';
  const digits = '0123456789';
  const letters = 'abcdefghijklmnopqrstuvwxyz';

  for (let i = 0; i < 200; i++) {
    const d = digits[Math.floor(Math.random() * digits.length)];
    const l = letters[Math.floor(Math.random() * letters.length)];
    const candidate = `${prefix}-${d}${l}`;
    if (!usedIds.has(candidate)) return candidate;
  }
  return `${prefix}-0a`;
}

function normalizeTuberEntry(raw, idx = 0, usedIds = new Set()) {
  const name =
    raw?.name ||
    raw?.nombre ||
    raw?.title ||
    raw?.label ||
    raw?.creator ||
    `AmongTuber_${idx + 1}`;
  const language = inferLanguageCode(raw, raw?.id || raw?.tubersId);
  const rawId = String(raw?.id || raw?.tubersId || '').trim();
  const idPattern = /^[EPIO]-[0-9][a-z]$/;
  const id = idPattern.test(rawId) ? rawId : generateFormattedId(language, usedIds);
  usedIds.add(id);

  const aliases = Array.isArray(raw?.aliases)
    ? raw.aliases
    : Array.isArray(raw?.alias)
      ? raw.alias
      : Array.isArray(raw?.apodos)
        ? raw.apodos
        : [];
  const sprite = raw?.sprite || raw?.image || raw?.img || '';
  const rarity = raw?.rarity || raw?.rareza || 'Común';
  const emojiRarity = raw?.emojiRarity || raw?.emojiRareza || '';
  const emoji = raw?.emoji || '';
  const rawValue = raw?.value ?? raw?.frijolesBase ?? raw?.precio ?? 25;
  const value = Number(rawValue);
  const rawWeight = raw?.spawnWeight ?? raw?.pesoSpawn ?? raw?.probabilidad ?? 1;
  const spawnWeight = Number(rawWeight);

  return {
    id,
    language,
    name: String(name),
    aliases: aliases.map((a) => String(a)).filter(Boolean),
    rarity: String(rarity),
    emojiRarity: String(emojiRarity),
    emoji: String(emoji),
    spawnWeight: Number.isFinite(spawnWeight) && spawnWeight > 0 ? spawnWeight : 1,
    value: Number.isFinite(value) && value > 0 ? value : 25,
    sprite: String(sprite)
  };
}

function extractRawTubersList(raw) {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.tubers)) return raw.tubers;
  if (raw && typeof raw === 'object') {
    return Object.entries(raw).map(([key, val]) => {
      if (val && typeof val === 'object') {
        return { id: val.id || key, name: val.name || key, ...val };
      }
      return { id: key, name: key, sprite: String(val || '') };
    });
  }
  return [];
}

function loadTubersData() {
  const dataPath = path.join(__dirname, 'data.json');
  const usedIds = new Set();
  if (!fs.existsSync(dataPath)) {
    return [
      normalizeTuberEntry(
        {
          id: 'E-3f',
          language: 'E',
          nombre: 'Fillpilita',
          alias: ['Fillpila'],
          rareza: 'Legendario',
          emojiRareza: '💛',
          emoji: '<:Fillpila:1585144816348434613>',
          pesoSpawn: 5,
          frijolesBase: 120,
          sprite: 'Fillpila.jpg'
        },
        0,
        usedIds
      )
    ];
  }
  const raw = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
  const list = extractRawTubersList(raw);
  return list.map((item, i) => normalizeTuberEntry(item, i, usedIds));
}

function getGuildSpawnSettings(guildId) {
  if (!guildSpawnSettings.has(guildId)) {
    guildSpawnSettings.set(guildId, {
      minMinutes: DEFAULT_MIN_SPAWN_MINUTES,
      maxMinutes: DEFAULT_MAX_SPAWN_MINUTES,
      commentChance: DEFAULT_COMMENT_SPAWN_CHANCE
    });
  }
  return guildSpawnSettings.get(guildId);
}

function stopMassSpawn(guildId, reason = 'manual') {
  const current = activeMassSpawns.get(guildId);
  if (!current) return false;

  current.stopped = true;
  if (current.interval) clearInterval(current.interval);
  if (current.stopTimer) clearTimeout(current.stopTimer);
  activeMassSpawns.delete(guildId);
  console.log(`[MASS SPAWN] Detenido en ${guildId} (${reason}, enviados: ${current.sentCount})`);
  return true;
}

function buildIdkPanelPayload(guildId) {
  const settings = getGuildSpawnSettings(guildId);
  const mass = activeMassSpawns.get(guildId);
  const massStatus = mass && !mass.stopped
    ? `Activa (${mass.sentCount}/${mass.maxSpawns} enviados)`
    : 'Inactiva';

  const embed = new EmbedBuilder()
    .setTitle('Panel /idk')
    .setDescription(
      [
        'Elige una acción para este servidor:',
        `• Oleada actual: **${massStatus}**`,
        `• Mínimo actual: **${settings.minMinutes} min**`,
        `• Máximo actual: **${settings.maxMinutes} min**`,
        `• Probabilidad por mensaje: **${(settings.commentChance * 100).toFixed(2)}%**`
      ].join('\n')
    )
    .setColor(COLORS.GOLD)
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('idk_btn:mass')
      .setLabel('Spawn Masivo')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('idk_btn:stop_mass')
      .setLabel('Parar Oleada')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!mass || mass.stopped),
    new ButtonBuilder()
      .setCustomId('idk_btn:settings')
      .setLabel('Cambios de Spawn')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('idk_btn:close')
      .setLabel('Cerrar')
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row] };
}

function getUniqueNamesParts(tuber) {
  const seen = new Set();
  const parts = [];
  for (const rawPart of [tuber.name, ...(tuber.aliases || [])]) {
    const clean = String(rawPart || '').trim();
    if (!clean) continue;
    const key = normalizeName(clean);
    if (!seen.has(key)) {
      seen.add(key);
      parts.push(clean);
    }
  }
  return parts;
}

function formatTuberChoiceLabel(tuber) {
  const parts = getUniqueNamesParts(tuber);
  const label = `${parts.join('/')} (ID: ${tuber.id})`;
  return label.length > 100 ? `${label.slice(0, 97)}...` : label;
}

function formatDexLine(tuber) {
  const parts = getUniqueNamesParts(tuber);
  const emojiPart = tuber.emoji ? ` ${tuber.emoji}` : '';
  return `${parts.join('/')} - ID: ${tuber.id}${emojiPart}`;
}

function formatInventoryLine(entry, catalogEntry) {
  const merged = catalogEntry || normalizeTuberEntry({ id: entry.tubersId, name: entry.name });
  const parts = getUniqueNamesParts(merged);
  const emojiPart = merged.emoji ? ` ${merged.emoji}` : '';
  const rarity = entry.rarity || merged.rarity || 'Común';
  const id = merged.id || entry.tubersId || 'E-0a';
  return `(${entry.count}) ${parts.join('/')}${emojiPart} (${rarity}) - ID: ${id}`;
}

function buildDexCatalogPayload(sessionId, tubersList, langIndex, page) {
  const langObj = DEX_LANGUAGES[langIndex] || DEX_LANGUAGES[0];
  const filtered = tubersList.filter((t) => t.language === langObj.code);
  const totalPages = Math.max(1, Math.ceil(filtered.length / DEX_PAGE_SIZE));
  const safePage = Math.min(Math.max(0, page), totalPages - 1);

  const slice = filtered.slice(safePage * DEX_PAGE_SIZE, (safePage + 1) * DEX_PAGE_SIZE);
  const lines = slice.map((tuber) => formatDexLine(tuber));
  const description = lines.length
    ? `${langObj.label} — Página ${safePage + 1}/${totalPages}\n\n${lines.join('\n')}`.slice(0, 4096)
    : `${langObj.label}\n\nNo hay AmongTubers registrados en este idioma.`;

  const embed = new EmbedBuilder()
    .setTitle('AmongTubers disponibles:')
    .setDescription(description)
    .setColor(COLORS.BLUE)
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`dex_prev:${sessionId}`)
      .setLabel('◀')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(safePage <= 0),
    new ButtonBuilder()
      .setCustomId(`dex_lang:${sessionId}`)
      .setLabel('Tipo de AmongTubers')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`dex_next:${sessionId}`)
      .setLabel('▶')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(safePage >= totalPages - 1),
    new ButtonBuilder()
      .setCustomId(`dex_close:${sessionId}`)
      .setLabel('Cerrar')
      .setStyle(ButtonStyle.Danger)
  );

  return {
    embeds: [embed],
    components: [row],
    safePage
  };
}

function buildContactOwnerEmbed(report) {
  const meta = {
    tuber: {
      title: '🟦 Nuevo AmongTuber sugerido',
      color: COLORS.BLUE,
      label: 'Nuevo AmongTuber'
    },
    bug: {
      title: '🟥 Reporte de Bug',
      color: COLORS.RED,
      label: 'Bug'
    },
    sugerencia: {
      title: '🟩 Nueva Sugerencia',
      color: COLORS.GREEN,
      label: 'Sugerencias'
    },
    otros: {
      title: '🔳 Mensaje (Otros)',
      color: COLORS.GRAY,
      label: 'Otros'
    }
  }[report.type] || {
    title: '📩 Contacto',
    color: COLORS.GRAY,
    label: 'Otros'
  };

  return new EmbedBuilder()
    .setTitle(meta.title)
    .setDescription(
      `Hola **Batsmano**, **${report.senderUsername}** (\`${report.senderId}\`) envió un comunicado de tipo **${meta.label}**.`
    )
    .addFields(report.fields)
    .setColor(meta.color)
    .setTimestamp();
}

function buildContactModerationRow(reportId, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`mod_accept:${reportId}`)
      .setLabel('Aceptar')
      .setStyle(ButtonStyle.Success)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId(`mod_reject:${reportId}`)
      .setLabel('Rechazar')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId(`mod_close:${reportId}`)
      .setLabel('Cerrar')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled)
  );
}

let TUBERS = loadTubersData();
const activeSpawns = new Map();

function pickWeightedTuber(list) {
  if (!list.length) return null;
  const totalWeight = list.reduce(
    (acc, item) => acc + (Number.isFinite(item.spawnWeight) && item.spawnWeight > 0 ? item.spawnWeight : 1),
    0
  );
  let roll = Math.random() * totalWeight;
  for (const item of list) {
    const w = Number.isFinite(item.spawnWeight) && item.spawnWeight > 0 ? item.spawnWeight : 1;
    roll -= w;
    if (roll <= 0) return item;
  }
  return list[list.length - 1];
}

function getRandomSpawnDelayMs(guildId = null) {
  const settings = guildId ? getGuildSpawnSettings(guildId) : null;
  const minMin = settings?.minMinutes ?? DEFAULT_MIN_SPAWN_MINUTES;
  const maxMin = Math.max(minMin, settings?.maxMinutes ?? DEFAULT_MAX_SPAWN_MINUTES);
  const minMs = minMin * 60 * 1000;
  const maxMs = maxMin * 60 * 1000;
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

function isValidTuberGuess(guess, tuber) {
  const normalizedGuess = normalizeName(guess);
  if (!normalizedGuess) return false;

  const candidates = new Set();
  if (tuber?.name) candidates.add(normalizeName(tuber.name));
  if (tuber?.id) candidates.add(normalizeName(tuber.id));
  if (Array.isArray(tuber?.aliases)) {
    for (const alias of tuber.aliases) {
      if (alias) candidates.add(normalizeName(alias));
    }
  }
  return candidates.has(normalizedGuess);
}

function findTuberByQuery(query) {
  TUBERS = loadTubersData();
  const norm = normalizeName(query);
  if (!norm) return null;

  const exact = TUBERS.find((t) => {
    if (normalizeName(t.name) === norm) return true;
    if (normalizeName(t.id) === norm) return true;
    if (Array.isArray(t.aliases) && t.aliases.some((a) => normalizeName(a) === norm)) {
      return true;
    }
    return false;
  });
  if (exact) return exact;

  return (
    TUBERS.find(
      (t) =>
        normalizeName(t.name).includes(norm) ||
        normalizeName(t.id).includes(norm) ||
        (Array.isArray(t.aliases) && t.aliases.some((a) => normalizeName(a).includes(norm)))
    ) || null
  );
}

async function resolveBatsmanoUser(client, guild) {
  if (process.env.OWNER_ID) {
    const byEnv = await client.users.fetch(process.env.OWNER_ID).catch(() => null);
    if (byEnv) return byEnv;
  }

  const cachedUser = client.users.cache.find(
    (u) => normalizeName(u.username) === OWNER_USERNAME
  );
  if (cachedUser) return cachedUser;

  if (guild) {
    const cachedMember = guild.members.cache.find(
      (m) => normalizeName(m.user?.username) === OWNER_USERNAME
    );
    if (cachedMember?.user) return cachedMember.user;

    const searched = await guild.members.search({ query: OWNER_USERNAME, limit: 5 }).catch(() => null);
    const matched = searched?.find(
      (m) => normalizeName(m.user?.username) === OWNER_USERNAME
    );
    if (matched?.user) return matched.user;
  }

  return null;
}

function buildSpawnEmbed(tuber, status, extraText = '') {
  const color =
    status === 'CLAIMED' ? COLORS.GREEN : status === 'EXPIRED' ? COLORS.RED : COLORS.GRAY;

  const description =
    status === 'ACTIVE'
      ? '¡Un **AmongTuber** salvaje ha aparecido! Pulsa **Reclamar** y escribe su nombre exacto.\nTienes **2 minutos** y máximo **6 intentos**.'
      : extraText;

  const embed = new EmbedBuilder()
    .setTitle('¿Quién es este AmongTuber?')
    .setDescription(description)
    .setColor(color)
    .setTimestamp();

  const files = [];
  if (tuber?.sprite) {
    const spritePath = path.join(__dirname, tuber.sprite);
    if (fs.existsSync(spritePath)) {
      const fileName = path.basename(spritePath);
      embed.setImage(`attachment://${fileName}`);
      files.push(new AttachmentBuilder(spritePath, { name: fileName }));
    }
  }

  return { embed, files };
}

function buildClaimRow(spawnId, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`claim_btn:${spawnId}`)
      .setLabel(disabled ? 'Reclamo cerrado' : 'Reclamar')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(disabled)
  );
}

async function scheduleNextSpawn(client, guildId, delayMs = null) {
  const actualDelay = delayMs ?? getRandomSpawnDelayMs(guildId);
  const current = activeSpawns.get(guildId);
  if (current?.timer) clearTimeout(current.timer);

  const nextSpawnAt = Date.now() + actualDelay;
  await GuildConfig.findOneAndUpdate(
    { guildId },
    { $set: { hasActiveSpawn: false, nextSpawnAt } },
    { upsert: true }
  );

  const timer = setTimeout(async () => {
    try {
      await trySpawnInGuild(client, guildId, 'timer');
    } catch (err) {
      console.error('[SPAWN TIMER ERROR]', err);
    }
  }, actualDelay);

  activeSpawns.set(guildId, { ...(current || {}), timer, active: false });
}

async function finishSpawn(client, guildId, outcome, claimerMention = null, customFinalText = null) {
  const state = activeSpawns.get(guildId);
  if (!state || !state.active) return;

  state.active = false;
  if (state.timeoutHandle) clearTimeout(state.timeoutHandle);

  const isClaimed = outcome === 'CLAIMED';
  const emojiPart = state.tuber.emoji ? ` ${state.tuber.emoji}` : '';
  const finalText =
    customFinalText ||
    (isClaimed
      ? `¡${claimerMention} reclamó a **${state.tuber.name}**${emojiPart}!`
      : `Nadie logró reclamar a **${state.tuber.name}**${emojiPart} a tiempo o se agotaron los ${MAX_FAILED_ATTEMPTS} intentos.`);

  const { embed } = buildSpawnEmbed(
    state.tuber,
    isClaimed ? 'CLAIMED' : 'EXPIRED',
    finalText
  );

  try {
    if (state.message && typeof state.message.edit === 'function') {
      await state.message.edit({
        embeds: [embed],
        components: [buildClaimRow(state.spawnId, true)]
      });
    }
  } catch (err) {
    console.error('[SPAWN EDIT ERROR]', err);
  }

  activeSpawns.delete(guildId);
  await scheduleNextSpawn(client, guildId).catch((err) => {
    console.error('[SCHEDULE SPAWN ERROR]', err);
  });
}

async function trySpawnInGuild(client, guildId, trigger = 'timer', forcedTuber = null) {
  const existing = activeSpawns.get(guildId);
  if (existing?.active && trigger !== 'admin') return false;

  const config = await getOrCreateGuildConfig(guildId);
  if (!config.spawnChannelId) return false;
  if (trigger !== 'admin' && config.hasActiveSpawn) return false;
  if (trigger === 'timer' && Date.now() < config.nextSpawnAt) return false;

  TUBERS = loadTubersData();
  if (!TUBERS.length) return false;

  if (trigger === 'admin' && existing?.active) {
    if (existing.timeoutHandle) clearTimeout(existing.timeoutHandle);
    existing.active = false;
    activeSpawns.delete(guildId);
  }

  const rawTuber = forcedTuber || pickWeightedTuber(TUBERS);
  const tuber = normalizeTuberEntry(rawTuber);

  const channel = await client.channels.fetch(config.spawnChannelId).catch(() => null);
  if (!channel || !channel.isTextBased()) return false;

  const spawnId = `${guildId}_${Date.now()}`;
  const { embed, files } = buildSpawnEmbed(tuber, 'ACTIVE');

  const message = await channel.send({
    embeds: [embed],
    files,
    components: [buildClaimRow(spawnId, false)]
  });

  await GuildConfig.findOneAndUpdate(
    { guildId },
    { $set: { hasActiveSpawn: true } }
  );

  const prevTimer = existing?.timer;
  if (prevTimer) clearTimeout(prevTimer);

  const timeoutHandle = setTimeout(() => {
    finishSpawn(client, guildId, 'EXPIRED').catch(console.error);
  }, SPAWN_TIMEOUT_MS);

  activeSpawns.set(guildId, {
    spawnId,
    guildId,
    tuber,
    message,
    active: true,
    failedAttempts: 0,
    timeoutHandle,
    timer: null
  });

  return true;
}

async function sendStandaloneMassSpawn(client, channel, guildId, runState) {
  if (!runState || runState.stopped) return;
  if (Date.now() >= runState.endsAt || runState.sentCount >= runState.maxSpawns) {
    stopMassSpawn(guildId, 'completed');
    return;
  }

  TUBERS = loadTubersData();
  if (!TUBERS.length) return;

  runState.sentCount += 1;
  const tuber = normalizeTuberEntry(pickWeightedTuber(TUBERS));
  const spawnId = `mass_${guildId}_${runState.runId}_${runState.sentCount}`;
  const { embed, files } = buildSpawnEmbed(tuber, 'ACTIVE');

  const message = await channel.send({
    embeds: [embed],
    files,
    components: [buildClaimRow(spawnId, false)]
  });

  const timeoutHandle = setTimeout(() => {
    const entry = activeSpawns.get(spawnId);
    if (!entry || !entry.active) return;
    entry.active = false;
    activeSpawns.delete(spawnId);
    const { embed: expEmbed } = buildSpawnEmbed(
      tuber,
      'EXPIRED',
      `Nadie logró reclamar a **${tuber.name}**${tuber.emoji ? ` ${tuber.emoji}` : ''} a tiempo.`
    );
    message.edit({ embeds: [expEmbed], components: [buildClaimRow(spawnId, true)] }).catch(() => {});
  }, SPAWN_TIMEOUT_MS);

  activeSpawns.set(spawnId, {
    spawnId,
    guildId,
    tuber,
    message,
    active: true,
    failedAttempts: 0,
    timeoutHandle,
    isMass: true
  });
}

const commands = [
  new SlashCommandBuilder()
    .setName('autorizar-canal')
    .setDescription('Autoriza el único canal donde aparecerán los AmongTubers.')
    .addChannelOption((opt) =>
      opt
        .setName('canal')
        .setDescription('Canal de texto para los spawns')
        .setRequired(true)
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  new SlashCommandBuilder()
    .setName('spawnear')
    .setDescription('Fuerza la aparición de un AmongTuber usando la clave secreta.')
    .addStringOption((opt) =>
      opt
        .setName('clave')
        .setDescription('Contraseña de 14 caracteres')
        .setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName('nombre')
        .setDescription('Elige de la lista (o escribe "lista" para ver todos)')
        .setRequired(false)
        .setAutocomplete(true)
    ),

  new SlashCommandBuilder()
    .setName('idk')
    .setDescription('Panel secreto de control de spawns (requiere clave).')
    .addStringOption((opt) =>
      opt
        .setName('clave')
        .setDescription('Clave secreta para /idk')
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('frijoles')
    .setDescription('Consulta tu saldo actual de Frijoles.'),

  new SlashCommandBuilder()
    .setName('vender')
    .setDescription('Vende una unidad de un AmongTuber de tu colección por Frijoles.')
    .addStringOption((opt) =>
      opt
        .setName('nombre')
        .setDescription('Nombre del AmongTuber a vender')
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('dex')
    .setDescription('Muestra todos los AmongTubers disponibles por idioma y página.'),

  new SlashCommandBuilder()
    .setName('inventario')
    .setDescription('Muestra todos los AmongTubers que tienes en tu colección.'),

  new SlashCommandBuilder()
    .setName('creditos')
    .setDescription('Muestra los créditos del creador del bot.'),

  new SlashCommandBuilder()
    .setName('contacto')
    .setDescription('Envía un mensaje, sugerencia, bug o nuevo AmongTuber a Batsmano.'),

  new SlashCommandBuilder()
    .setName('ayuda')
    .setDescription('Muestra la lista completa de comandos del bot.')
].map((c) => c.toJSON());

function startHttpServer() {
  const port = Number(process.env.PORT || 10000);
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('AmongTubers Dex OK');
  });
  server.listen(port, () => {
    console.log(`[HTTP] Escuchando en puerto ${port}`);
  });
}

async function safeReply(interaction, payload) {
  try {
    if (interaction.replied || interaction.deferred) {
      return await interaction.editReply(payload);
    }
    return await interaction.reply(payload);
  } catch (err) {
    if (err.code === 10062 || err.code === 40060) return;
    throw err;
  }
}

async function main() {
  startHttpServer();

  const token = process.env.DISCORD_TOKEN;
  const clientId = process.env.CLIENT_ID;
  const mongoUri = process.env.MONGODB_URI;

  if (!token || !clientId) {
    throw new Error('Faltan DISCORD_TOKEN o CLIENT_ID en el entorno.');
  }

  await connectDB(mongoUri);

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent
    ]
  });

  client.on('error', (err) => {
    console.error('[DISCORD CLIENT ERROR]', err);
  });

  client.once('clientReady', async () => {
    console.log(`[BOT] Conectado como ${client.user.tag}`);

    const rest = new REST({ version: '10' }).setToken(token);
    await rest.put(Routes.applicationCommands(clientId), { body: commands });
    console.log('[SLASH] Comandos globales registrados.');

    const configs = await GuildConfig.find({ spawnChannelId: { $ne: null } });
    for (const cfg of configs) {
      await GuildConfig.updateOne({ _id: cfg._id }, { $set: { hasActiveSpawn: false } });
      const remaining = Math.max(5000, (cfg.nextSpawnAt || 0) - Date.now());
      await scheduleNextSpawn(client, cfg.guildId, remaining);
    }
  });

  client.on('messageCreate', async (message) => {
    if (!message.guild || message.author.bot) return;

    const config = await getOrCreateGuildConfig(message.guild.id);
    if (!config.spawnChannelId || config.hasActiveSpawn) return;
    if (message.channel.id !== config.spawnChannelId) return;

    const settings = getGuildSpawnSettings(message.guild.id);
    if (Math.random() < settings.commentChance) {
      await trySpawnInGuild(client, message.guild.id, 'comment').catch(console.error);
    }
  });

  client.on('interactionCreate', async (interaction) => {
    try {
      if (interaction.isAutocomplete()) {
        if (interaction.commandName === 'spawnear') {
          const focused = interaction.options.getFocused(true);
          if (focused.name === 'nombre') {
            TUBERS = loadTubersData();
            const query = normalizeName(focused.value);
            const matches = TUBERS.filter((tuber) => {
              if (!query) return true;
              const label = normalizeName(formatTuberChoiceLabel(tuber));
              return label.includes(query);
            }).slice(0, 25);

            await interaction.respond(
              matches.map((tuber) => ({
                name: formatTuberChoiceLabel(tuber),
                value: tuber.id
              }))
            );
          }
        }
        return;
      }

      if (interaction.isChatInputCommand()) {
        if (interaction.commandName === 'autorizar-canal') {
          if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
            return safeReply(interaction, {
              content: 'Necesitas el permiso de **Gestionar servidor** para usar este comando.',
              flags: MessageFlags.Ephemeral
            });
          }

          const channel = interaction.options.getChannel('canal', true);
          if (!channel.isTextBased()) {
            return safeReply(interaction, {
              content: 'Selecciona un canal de texto válido.',
              flags: MessageFlags.Ephemeral
            });
          }

          const guildId = interaction.guildId;
          const prev = activeSpawns.get(guildId);
          if (prev?.timeoutHandle) clearTimeout(prev.timeoutHandle);
          if (prev?.timer) clearTimeout(prev.timer);
          activeSpawns.delete(guildId);

          await GuildConfig.findOneAndUpdate(
            { guildId },
            {
              $set: {
                spawnChannelId: channel.id,
                hasActiveSpawn: false,
                nextSpawnAt: Date.now() + getRandomSpawnDelayMs(guildId)
              }
            },
            { upsert: true }
          );

          await scheduleNextSpawn(client, guildId);

          return safeReply(interaction, {
            content: `Canal autorizado para spawns: <#${channel.id}>. Es el único canal activo para este servidor.`,
            flags: MessageFlags.Ephemeral
          });
        }

        if (interaction.commandName === 'spawnear') {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });

          const adminPassword = process.env.SPAWN_PASSWORD;
          if (!adminPassword) {
            return safeReply(interaction, {
              content: 'Falta configurar `SPAWN_PASSWORD` en Render.'
            });
          }

          const clave = interaction.options.getString('clave', true);
          if (clave !== adminPassword) {
            return safeReply(interaction, {
              content: 'Contraseña incorrecta.'
            });
          }

          const requestedName = interaction.options.getString('nombre');
          if (requestedName && normalizeName(requestedName) === 'lista') {
            TUBERS = loadTubersData();
            const allLines = TUBERS.map((t) => formatDexLine(t));
            return safeReply(interaction, {
              content: `**Lista de AmongTubers (${TUBERS.length}):**\n${allLines.join('\n')}`.slice(0, 2000)
            });
          }

          let forcedTuber = null;

          if (requestedName) {
            forcedTuber = findTuberByQuery(requestedName);
            if (!forcedTuber) {
              return safeReply(interaction, {
                content: `No encontré ningún AmongTuber llamado **${requestedName}** en \`data.json\`.`
              });
            }
          }

          const spawned = await trySpawnInGuild(client, interaction.guildId, 'admin', forcedTuber);
          if (!spawned) {
            return safeReply(interaction, {
              content: 'Primero autoriza un canal con `/autorizar-canal` antes de spawnear.'
            });
          }

          return safeReply(interaction, {
            content: forcedTuber
              ? `Spawn forzado de **${formatTuberChoiceLabel(forcedTuber)}** enviado.`
              : 'Spawn aleatorio forzado enviado.'
          });
        }

        if (interaction.commandName === 'idk') {
          const clave = interaction.options.getString('clave', true);
          if (clave !== IDK_KEY) {
            return safeReply(interaction, {
              content: 'Clave incorrecta para `/idk`.',
              flags: MessageFlags.Ephemeral
            });
          }

          const payload = buildIdkPanelPayload(interaction.guildId);
          return safeReply(interaction, {
            ...payload,
            flags: MessageFlags.Ephemeral
          });
        }

        if (interaction.commandName === 'frijoles') {
          const userDoc = await getOrCreateUser(interaction.user.id);
          return safeReply(interaction, {
            content: `🫘 **${interaction.user.username}**, tu saldo actual es de **${userDoc.frijoles}** Frijoles.`
          });
        }

        if (interaction.commandName === 'vender') {
          const targetQuery = normalizeName(interaction.options.getString('nombre', true));
          const userDoc = await getOrCreateUser(interaction.user.id);

          const itemIndex = userDoc.tubers.findIndex(
            (entry) =>
              normalizeName(entry.name) === targetQuery ||
              normalizeName(entry.tubersId) === targetQuery
          );

          if (itemIndex === -1 || userDoc.tubers[itemIndex].count <= 0) {
            return safeReply(interaction, {
              content: 'No tienes ese AmongTuber en tu colección para vender.',
              flags: MessageFlags.Ephemeral
            });
          }

          const item = userDoc.tubers[itemIndex];
          const catalogEntry = findTuberByQuery(item.name) || findTuberByQuery(item.tubersId);
          const payout = Math.max(10, Number(catalogEntry?.value ?? item.value ?? 25));
          const emojiPart = catalogEntry?.emoji ? ` ${catalogEntry.emoji}` : '';

          item.count -= 1;
          if (item.count <= 0) {
            userDoc.tubers.splice(itemIndex, 1);
          }
          userDoc.frijoles += payout;
          await userDoc.save();

          return safeReply(interaction, {
            content: `Vendiste **${item.name}**${emojiPart} por **${payout}** Frijoles 🫘. Saldo actual: **${userDoc.frijoles}**.`
          });
        }

        if (interaction.commandName === 'dex') {
          TUBERS = loadTubersData();
          const sessionId = `${interaction.user.id}_${Date.now()}`;
          const langIndex = 0;
          const payload = buildDexCatalogPayload(sessionId, TUBERS, langIndex, 0);

          dexSessions.set(sessionId, {
            ownerId: interaction.user.id,
            langIndex,
            page: payload.safePage
          });

          return safeReply(interaction, {
            embeds: payload.embeds,
            components: payload.components
          });
        }

        if (interaction.commandName === 'inventario') {
          const userDoc = await getOrCreateUser(interaction.user.id);
          if (!userDoc.tubers.length) {
            return safeReply(interaction, {
              content: 'Tu inventario está vacío. ¡Reclama un AmongTuber cuando aparezca!'
            });
          }

          TUBERS = loadTubersData();
          const lines = userDoc.tubers.map((entry) => {
            const catalogEntry =
              findTuberByQuery(entry.tubersId) || findTuberByQuery(entry.name);
            return formatInventoryLine(entry, catalogEntry);
          });

          const header = `**Inventario de ${interaction.user.username}:**\n`;
          const body = lines.join('\n');
          const content = `${header}${body}`.slice(0, 2000);

          return safeReply(interaction, { content });
        }

        if (interaction.commandName === 'creditos') {
          const embed = new EmbedBuilder()
            .setTitle(`Créditos a Batsmano ${BATSMANO_EMOJI}`)
            .setDescription(
              'Creador de **Among-Tubers Dex** en Discord: diseño de rarezas, sprites, emojis personalizados, economía de Frijoles y mantenimiento de servidores.'
            )
            .setColor(COLORS.GOLD)
            .setTimestamp();

          return safeReply(interaction, {
            embeds: [embed]
          });
        }

        if (interaction.commandName === 'contacto') {
          const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId('contact_btn:tuber')
              .setLabel('Nuevo AmongTuber')
              .setStyle(ButtonStyle.Primary),
            new ButtonBuilder()
              .setCustomId('contact_btn:bug')
              .setLabel('Bug')
              .setStyle(ButtonStyle.Danger),
            new ButtonBuilder()
              .setCustomId('contact_btn:sugerencia')
              .setLabel('Sugerencias')
              .setStyle(ButtonStyle.Success),
            new ButtonBuilder()
              .setCustomId('contact_btn:otros')
              .setLabel('Otros')
              .setStyle(ButtonStyle.Secondary)
          );

          return safeReply(interaction, {
            content: `¡Hola ${interaction.user.username}!, ¿Qué tipo de mensaje quieres envíar al creador del bot?(Batsmano ${BATSMANO_EMOJI})?`,
            components: [row],
            flags: MessageFlags.Ephemeral
          });
        }

        if (interaction.commandName === 'ayuda') {
          const embed = new EmbedBuilder()
            .setTitle('Comandos de Among-Tubers Dex')
            .setDescription(
              [
                '• `/autorizar-canal` — Autoriza el único canal de texto para spawns (requiere **Gestionar servidor**).',
                '• `/spawnear` — Fuerza un spawn con `SPAWN_PASSWORD`; `nombre` tiene autocompletado y acepta `lista`.',
                '• `/idk` — Panel secreto de Spawn Masivo, parar oleada y ajustes de spawn (requiere clave).',
                '• `/frijoles` — Consulta tu saldo actual de Frijoles.',
                '• `/vender` — Vende una unidad de un AmongTuber de tu colección por Frijoles.',
                '• `/dex` — Muestra todos los AmongTubers disponibles por idioma y página.',
                '• `/inventario` — Muestra tu colección con conteo, alias, emoji, rareza e ID.',
                '• `/creditos` — Muestra los créditos de Batsmano.',
                '• `/contacto` — Envía un mensaje, sugerencia, bug o nuevo AmongTuber a `@batsmano`.',
                '• `/ayuda` — Muestra esta lista de comandos.'
              ].join('\n')
            )
            .setColor(COLORS.WHITE)
            .setTimestamp();

          return safeReply(interaction, {
            embeds: [embed]
          });
        }
      }

      if (interaction.isButton()) {
        if (interaction.customId.startsWith('idk_btn:')) {
          const action = interaction.customId.split(':')[1];

          if (action === 'close') {
            return interaction.update({
              content: 'Panel `/idk` cerrado.',
              embeds: [],
              components: []
            });
          }

          if (action === 'stop_mass') {
            const stopped = stopMassSpawn(interaction.guildId, 'button');
            const payload = buildIdkPanelPayload(interaction.guildId);
            return interaction.update({
              content: stopped
                ? 'Oleada de Spawn Masivo detenida.'
                : 'No había ninguna oleada activa en este servidor.',
              ...payload
            });
          }

          if (action === 'mass') {
            const modal = new ModalBuilder()
              .setCustomId('idk_modal:mass')
              .setTitle('Spawn Masivo');

            const perSecInput = new TextInputBuilder()
              .setCustomId('per_sec')
              .setLabel('¿Cuántos AmongTubers por segundo?')
              .setStyle(TextInputStyle.Short)
              .setRequired(true);

            const durationInput = new TextInputBuilder()
              .setCustomId('duration_sec')
              .setLabel('¿Cuánto durará el Spawn Masivo? (seg)')
              .setStyle(TextInputStyle.Short)
              .setRequired(true);

            modal.addComponents(
              new ActionRowBuilder().addComponents(perSecInput),
              new ActionRowBuilder().addComponents(durationInput)
            );
            return interaction.showModal(modal);
          }

          if (action === 'settings') {
            const settings = getGuildSpawnSettings(interaction.guildId);
            const modal = new ModalBuilder()
              .setCustomId('idk_modal:settings')
              .setTitle('Cambios de Spawn');

            const minInput = new TextInputBuilder()
              .setCustomId('min_minutes')
              .setLabel('Tiempo mínimo de spawn (en minutos)')
              .setStyle(TextInputStyle.Short)
              .setValue(String(settings.minMinutes))
              .setRequired(true);

            const maxInput = new TextInputBuilder()
              .setCustomId('max_minutes')
              .setLabel('Tiempo máximo de spawn (en minutos)')
              .setStyle(TextInputStyle.Short)
              .setValue(String(settings.maxMinutes))
              .setRequired(true);

            const chanceInput = new TextInputBuilder()
              .setCustomId('comment_chance')
              .setLabel('Probabilidad por mensaje % (orig. 0.5)')
              .setStyle(TextInputStyle.Short)
              .setValue(String(settings.commentChance * 100))
              .setRequired(true);

            modal.addComponents(
              new ActionRowBuilder().addComponents(minInput),
              new ActionRowBuilder().addComponents(maxInput),
              new ActionRowBuilder().addComponents(chanceInput)
            );
            return interaction.showModal(modal);
          }
        }

        if (
          interaction.customId.startsWith('dex_prev:') ||
          interaction.customId.startsWith('dex_next:') ||
          interaction.customId.startsWith('dex_lang:') ||
          interaction.customId.startsWith('dex_close:')
        ) {
          const [action, sessionId] = interaction.customId.split(':');
          const session = dexSessions.get(sessionId);

          if (!session) {
            return safeReply(interaction, {
              content: 'Esta sesión de `/dex` ya expiró.',
              flags: MessageFlags.Ephemeral
            });
          }

          if (action === 'dex_close') {
            dexSessions.delete(sessionId);
            await interaction.message.delete().catch(() => {});
            return;
          }

          TUBERS = loadTubersData();
          let langIndex = session.langIndex;
          let page = session.page;

          if (action === 'dex_lang') {
            langIndex = (langIndex + 1) % DEX_LANGUAGES.length;
            page = 0;
          } else if (action === 'dex_prev') {
            page = Math.max(0, page - 1);
          } else if (action === 'dex_next') {
            page = page + 1;
          }

          const payload = buildDexCatalogPayload(sessionId, TUBERS, langIndex, page);
          session.langIndex = langIndex;
          session.page = payload.safePage;
          dexSessions.set(sessionId, session);

          return interaction.update({
            embeds: payload.embeds,
            components: payload.components
          });
        }

        if (interaction.customId.startsWith('contact_btn:')) {
          const type = interaction.customId.split(':')[1];

          if (type === 'tuber') {
            const modal = new ModalBuilder()
              .setCustomId('contact_modal:tuber')
              .setTitle('Nuevo AmongTuber');

            const q1 = new TextInputBuilder()
              .setCustomId('tuber_name')
              .setLabel('¿Cuál AmongTuber quieres que agreguen?')
              .setStyle(TextInputStyle.Short)
              .setRequired(true);

            const q2 = new TextInputBuilder()
              .setCustomId('tuber_lang')
              .setLabel('Idioma del AmongTuber')
              .setStyle(TextInputStyle.Short)
              .setRequired(true);

            const q3 = new TextInputBuilder()
              .setCustomId('tuber_link')
              .setLabel('Link de ese AmongTuber (de YouTube)')
              .setStyle(TextInputStyle.Short)
              .setRequired(true);

            modal.addComponents(
              new ActionRowBuilder().addComponents(q1),
              new ActionRowBuilder().addComponents(q2),
              new ActionRowBuilder().addComponents(q3)
            );
            return interaction.showModal(modal);
          }

          if (type === 'bug') {
            const modal = new ModalBuilder()
              .setCustomId('contact_modal:bug')
              .setTitle('Reportar Bug');

            const q1 = new TextInputBuilder()
              .setCustomId('bug_detail')
              .setLabel('¿Cuál es el bug? (Explica a detalle)')
              .setStyle(TextInputStyle.Paragraph)
              .setRequired(true);

            modal.addComponents(new ActionRowBuilder().addComponents(q1));
            return interaction.showModal(modal);
          }

          if (type === 'sugerencia') {
            const modal = new ModalBuilder()
              .setCustomId('contact_modal:sugerencia')
              .setTitle('Enviar Sugerencia');

            const q1 = new TextInputBuilder()
              .setCustomId('suggestion_detail')
              .setLabel('¿Cuál es tu sugerencia? (Explica a detalle)')
              .setStyle(TextInputStyle.Paragraph)
              .setRequired(true);

            modal.addComponents(new ActionRowBuilder().addComponents(q1));
            return interaction.showModal(modal);
          }

          if (type === 'otros') {
            const modal = new ModalBuilder()
              .setCustomId('contact_modal:otros')
              .setTitle('Otros mensajes');

            const q1 = new TextInputBuilder()
              .setCustomId('other_detail')
              .setLabel('¿Qué quieres comunicar con Batsmano?')
              .setStyle(TextInputStyle.Paragraph)
              .setRequired(true);

            modal.addComponents(new ActionRowBuilder().addComponents(q1));
            return interaction.showModal(modal);
          }
        }

        if (
          interaction.customId.startsWith('mod_accept:') ||
          interaction.customId.startsWith('mod_reject:') ||
          interaction.customId.startsWith('mod_close:')
        ) {
          const [action, reportId] = interaction.customId.split(':');
          const report = contactReports.get(reportId);

          if (!report) {
            return safeReply(interaction, {
              content: 'Este comunicado ya no está en memoria (posible reinicio del bot).',
              flags: MessageFlags.Ephemeral
            });
          }

          if (action === 'mod_close') {
            contactReports.delete(reportId);
            await interaction.message.delete().catch(() => {});
            return;
          }

          const decision = action === 'mod_accept' ? 'accept' : 'reject';
          const modal = new ModalBuilder()
            .setCustomId(`mod_reason_modal:${decision}:${reportId}`)
            .setTitle(decision === 'accept' ? 'Aceptar comunicado' : 'Rechazar comunicado');

          const reasonInput = new TextInputBuilder()
            .setCustomId('reason_input')
            .setLabel(
              decision === 'accept'
                ? '¿Por qué razón aceptas el mensaje?'
                : '¿Por qué razón rechazas el mensaje?'
            )
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true);

          modal.addComponents(new ActionRowBuilder().addComponents(reasonInput));
          return interaction.showModal(modal);
        }

        if (interaction.customId.startsWith('claim_btn:')) {
          const spawnId = interaction.customId.split(':')[1];
          const state = activeSpawns.get(spawnId);

          if (!state || !state.active) {
            return safeReply(interaction, {
              content: 'Este spawn ya no está disponible.',
              flags: MessageFlags.Ephemeral
            });
          }

          const modal = new ModalBuilder()
            .setCustomId(`claim_modal:${spawnId}`)
            .setTitle('Reclamar AmongTuber');

          const input = new TextInputBuilder()
            .setCustomId('tuber_name_input')
            .setLabel('Escribe el nombre del AmongTuber')
            .setStyle(TextInputStyle.Short)
            .setRequired(true);

          modal.addComponents(new ActionRowBuilder().addComponents(input));
          return interaction.showModal(modal);
        }
      }

      if (interaction.isModalSubmit()) {
        if (interaction.customId === 'idk_modal:mass') {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });

          const config = await getOrCreateGuildConfig(interaction.guildId);
          if (!config.spawnChannelId) {
            return safeReply(interaction, {
              content: 'Primero autoriza un canal con `/autorizar-canal`.'
            });
          }

          const perSec = Number(interaction.fields.getTextInputValue('per_sec').trim());
          const durationSec = Number(interaction.fields.getTextInputValue('duration_sec').trim());

          if (!Number.isFinite(perSec) || perSec <= 0 || !Number.isFinite(durationSec) || durationSec <= 0) {
            return safeReply(interaction, {
              content: 'Ingresa números válidos mayores a 0 para cantidad por segundo y duración.'
            });
          }

          const cappedPerSec = Math.min(perSec, MAX_MASS_PER_SEC);
          const cappedDurationSec = Math.min(durationSec, MAX_MASS_DURATION_SEC);
          const intervalMs = Math.max(250, Math.floor(1000 / cappedPerSec));
          const maxSpawns = Math.min(
            MAX_MASS_TOTAL_SPAWNS,
            Math.max(1, Math.ceil(cappedDurationSec * cappedPerSec))
          );

          const channel = await client.channels.fetch(config.spawnChannelId).catch(() => null);
          if (!channel || !channel.isTextBased()) {
            return safeReply(interaction, {
              content: 'No pude acceder al canal autorizado.'
            });
          }

          stopMassSpawn(interaction.guildId, 'replaced');

          const runState = {
            runId: Date.now(),
            stopped: false,
            inFlight: false,
            sentCount: 0,
            maxSpawns,
            endsAt: Date.now() + cappedDurationSec * 1000,
            interval: null,
            stopTimer: null
          };

          const tick = async () => {
            if (runState.stopped || runState.inFlight) return;
            if (Date.now() >= runState.endsAt || runState.sentCount >= runState.maxSpawns) {
              stopMassSpawn(interaction.guildId, 'finished');
              return;
            }
            runState.inFlight = true;
            try {
              await sendStandaloneMassSpawn(client, channel, interaction.guildId, runState);
            } catch (err) {
              console.error('[MASS SPAWN ERROR]', err);
            } finally {
              runState.inFlight = false;
            }
          };

          runState.interval = setInterval(tick, intervalMs);
          runState.stopTimer = setTimeout(() => {
            stopMassSpawn(interaction.guildId, 'timeout');
          }, cappedDurationSec * 1000);

          activeMassSpawns.set(interaction.guildId, runState);
          await tick();

          return safeReply(interaction, {
            content:
              `Spawn Masivo iniciado en <#${channel.id}>: **${cappedPerSec}/seg** (tope ${MAX_MASS_PER_SEC}/seg) durante **${cappedDurationSec}s** (máx ${maxSpawns} spawns; los anteriores siguen activos).`
          });
        }

        if (interaction.customId === 'idk_modal:settings') {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });

          const minMinutes = Number(interaction.fields.getTextInputValue('min_minutes').trim());
          const maxMinutes = Number(interaction.fields.getTextInputValue('max_minutes').trim());
          const chancePercent = Number(interaction.fields.getTextInputValue('comment_chance').trim());

          if (
            !Number.isFinite(minMinutes) ||
            !Number.isFinite(maxMinutes) ||
            !Number.isFinite(chancePercent) ||
            minMinutes <= 0 ||
            maxMinutes < minMinutes ||
            chancePercent < 0 ||
            chancePercent > 100
          ) {
            return safeReply(interaction, {
              content: 'Valores inválidos. Verifica que mín > 0, máx >= mín y probabilidad esté entre 0 y 100.'
            });
          }

          const settings = getGuildSpawnSettings(interaction.guildId);
          settings.minMinutes = minMinutes;
          settings.maxMinutes = maxMinutes;
          settings.commentChance = chancePercent / 100;

          await scheduleNextSpawn(client, interaction.guildId).catch(() => {});

          return safeReply(interaction, {
            content: `Ajustes actualizados: mín **${minMinutes} min**, máx **${maxMinutes} min**, probabilidad por mensaje **${chancePercent}%**.`
          });
        }

        if (interaction.customId.startsWith('contact_modal:')) {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });

          const type = interaction.customId.split(':')[1];
          const ownerUser = await resolveBatsmanoUser(client, interaction.guild);

          if (!ownerUser) {
            return safeReply(interaction, {
              content:
                'No pude localizar a **@batsmano** para enviar el DM. Agrega `OWNER_ID` con tu ID numérico de Discord en Render e inténtalo de nuevo.'
            });
          }

          const fields = [];
          if (type === 'tuber') {
            fields.push(
              { name: 'AmongTuber', value: interaction.fields.getTextInputValue('tuber_name').trim().slice(0, 1024) },
              { name: 'Idioma', value: interaction.fields.getTextInputValue('tuber_lang').trim().slice(0, 1024) },
              { name: 'Link de YouTube', value: interaction.fields.getTextInputValue('tuber_link').trim().slice(0, 1024) }
            );
          } else if (type === 'bug') {
            fields.push({
              name: 'Detalle del bug',
              value: interaction.fields.getTextInputValue('bug_detail').trim().slice(0, 1024)
            });
          } else if (type === 'sugerencia') {
            fields.push({
              name: 'Sugerencia',
              value: interaction.fields.getTextInputValue('suggestion_detail').trim().slice(0, 1024)
            });
          } else {
            fields.push({
              name: 'Mensaje',
              value: interaction.fields.getTextInputValue('other_detail').trim().slice(0, 1024)
            });
          }

          const reportId = `${interaction.user.id}_${Date.now()}`;
          const report = {
            reportId,
            type,
            senderId: interaction.user.id,
            senderUsername: interaction.user.username,
            fields
          };
          contactReports.set(reportId, report);

          const embed = buildContactOwnerEmbed(report);

          try {
            await ownerUser.send({
              embeds: [embed],
              components: [buildContactModerationRow(reportId, false)]
            });
          } catch (dmErr) {
            contactReports.delete(reportId);
            console.error('[CONTACT DM ERROR]', dmErr);
            return safeReply(interaction, {
              content:
                'No pude enviar el DM a **@batsmano** (revisa que tengas los mensajes directos abiertos para bots).'
            });
          }

          return safeReply(interaction, {
            content: 'Tu comunicado fue enviado por DM a **Batsmano**.'
          });
        }

        if (interaction.customId.startsWith('mod_reason_modal:')) {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });

          const [, decision, reportId] = interaction.customId.split(':');
          const report = contactReports.get(reportId);
          if (!report) {
            return safeReply(interaction, {
              content: 'Este comunicado ya fue resuelto o expiró.'
            });
          }

          const reason = interaction.fields.getTextInputValue('reason_input').trim();
          const targetUser = await client.users.fetch(report.senderId).catch(() => null);

          const isAccepted = decision === 'accept';
          const userEmbed = new EmbedBuilder()
            .setTitle(isAccepted ? '🟩 Comunicado aceptado' : '🟥 Comunicado rechazado')
            .setDescription(
              isAccepted
                ? `Tu mensaje fue revisado y aceptado por **Batsmano** por esta razón: **${reason}**`
                : `Tu mensaje fue revisado pero fue denegado por **Batsmano** por esta razón: **${reason}**`
            )
            .setColor(isAccepted ? COLORS.GREEN : COLORS.RED)
            .setTimestamp();

          let dmDelivered = false;
          if (targetUser) {
            await targetUser.send({ embeds: [userEmbed] }).then(() => {
              dmDelivered = true;
            }).catch((err) => {
              console.error('[USER MOD DM ERROR]', err);
            });
          }

          const ownerEmbed = buildContactOwnerEmbed(report).addFields({
            name: isAccepted ? 'Estado: Aceptado' : 'Estado: Rechazado',
            value: `Razón: ${reason}`
          });

          if (interaction.message && typeof interaction.message.edit === 'function') {
            await interaction.message.edit({
              embeds: [ownerEmbed],
              components: [buildContactModerationRow(reportId, true)]
            }).catch(() => {});
          }

          contactReports.delete(reportId);

          return safeReply(interaction, {
            content: dmDelivered
              ? `Respuesta enviada por DM a **${report.senderUsername}**.`
              : `No pude enviar el DM a **${report.senderUsername}** (tiene DMs cerrados), pero el comunicado quedó marcado.`
          });
        }

        if (interaction.customId.startsWith('claim_modal:')) {
          const spawnId = interaction.customId.split(':')[1];
          const state = activeSpawns.get(spawnId);

          if (!state || !state.active) {
            return safeReply(interaction, {
              content: 'Este spawn ya cerró.',
              flags: MessageFlags.Ephemeral
            });
          }

          const guess = interaction.fields.getTextInputValue('tuber_name_input');

          if (isValidTuberGuess(guess, state.tuber)) {
            const tuberName = String(state.tuber.name || 'AmongTuber');
            const tuberId = String(state.tuber.id || normalizeName(tuberName) || 'amongtuber');
            const tuberRarity = String(state.tuber.rarity || 'Común');
            const emojiPart = state.tuber.emoji ? ` ${state.tuber.emoji}` : '';
            const expectedKey = normalizeName(tuberName);

            const userDoc = await getOrCreateUser(interaction.user.id);
            const existingEntry = userDoc.tubers.find(
              (e) => normalizeName(e.name) === expectedKey
            );

            if (existingEntry) {
              existingEntry.count += 1;
            } else {
              userDoc.tubers.push({
                tubersId: tuberId,
                name: tuberName,
                rarity: tuberRarity,
                value: state.tuber.value || 25,
                count: 1
              });
            }

            await userDoc.save();

            const totalCaught = userDoc.tubers.reduce(
              (sum, entry) => sum + Number(entry.count || 0),
              0
            );

            const claimMessage =
              `## **¡Felicidades _<@${interaction.user.id}>_!**\n\n` +
              ` ¡Reclamastes a **${tuberName}${emojiPart} (${tuberRarity})**!, este es tu AmongTuber número ${totalCaught}.\n` +
              `-# ¡Sigue coleccionando más! ඩා`;

            state.active = false;
            if (state.timeoutHandle) clearTimeout(state.timeoutHandle);
            activeSpawns.delete(spawnId);

            const { embed } = buildSpawnEmbed(state.tuber, 'CLAIMED', claimMessage);
            await state.message.edit({
              embeds: [embed],
              components: [buildClaimRow(spawnId, true)]
            }).catch(() => {});

            if (!state.isMass) {
              await GuildConfig.findOneAndUpdate(
                { guildId: state.guildId },
                { $set: { hasActiveSpawn: false } }
              ).catch(() => {});
              await scheduleNextSpawn(client, state.guildId).catch(() => {});
            }

            return safeReply(interaction, {
              content: claimMessage
            });
          }

          state.failedAttempts += 1;
          const remaining = MAX_FAILED_ATTEMPTS - state.failedAttempts;

          if (remaining <= 0) {
            state.active = false;
            if (state.timeoutHandle) clearTimeout(state.timeoutHandle);
            activeSpawns.delete(spawnId);

            const { embed } = buildSpawnEmbed(
              state.tuber,
              'EXPIRED',
              `Nadie logró reclamar a **${state.tuber.name}**${state.tuber.emoji ? ` ${state.tuber.emoji}` : ''} a tiempo o se agotaron los ${MAX_FAILED_ATTEMPTS} intentos.`
            );
            await state.message.edit({
              embeds: [embed],
              components: [buildClaimRow(spawnId, true)]
            }).catch(() => {});

            if (!state.isMass) {
              await GuildConfig.findOneAndUpdate(
                { guildId: state.guildId },
                { $set: { hasActiveSpawn: false } }
              ).catch(() => {});
              await scheduleNextSpawn(client, state.guildId).catch(() => {});
            }

            return safeReply(interaction, {
              content: 'Se agotaron los 6 intentos. El AmongTuber se ha escapado.',
              flags: MessageFlags.Ephemeral
            });
          }

          return safeReply(interaction, {
            content: `Nombre incorrecto. Te quedan **${remaining}** intento(s).`,
            flags: MessageFlags.Ephemeral
          });
        }
      }
    } catch (err) {
      if (err.code === 10062 || err.code === 40060) return;
      console.error('[INTERACTION ERROR]', err);
      await safeReply(interaction, {
        content: 'Ocurrió un error al procesar la interacción.',
        flags: MessageFlags.Ephemeral
      }).catch(() => {});
    }
  });

  await client.login(token);
}

process.on('unhandledRejection', (reason) => {
  console.error('[UNHANDLED REJECTION]', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[UNCAUGHT EXCEPTION]', err);
});

main().catch((err) => {
  console.error('[STARTUP ERROR]', err.message || err);
  process.exit(1);
});
